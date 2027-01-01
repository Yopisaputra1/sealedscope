// SealedScope vault tx verifier (Supabase Edge Function).
//
// The browser asks to sync approve/reject/claim; this function is the
// only path that can move web status to approved/claimed. It verifies,
// server-side, against BSC testnet (chain 97):
//   * canonical receipt, status=1, >=3 confirmations, tx.to = vault
//   * exactly the expected vault event for the on-chain report id
//   * submit tx binding: ReportSubmitted(id, researcher, reportHash)
//   * current getReport(id): same researcher/hash, plausible status
//   * vault config: cUSDCMock token, program/triager/auditor separation,
//     caps equal to the project caps, project wallet fields when set
//   * runtime bytecode = a known locked SealedScopeVault template
//     (immutable address slots masked before hashing)
// then calls apply_verified_vault_transition() with the service role.
// Reputation points count only chain_tx_verifications rows.
//
// Auth: verify_jwt=true (config.toml); the caller's Supabase JWT is
// checked here too, and authorization (assigned Triager for
// approve/reject, report owner for claim) is re-checked in the DB RPC.
// Secrets: none required. Optional BSC_TESTNET_RPC_URLS (comma list;
// every configured endpoint must agree on chain/receipt/code/report).

import { createClient } from "jsr:@supabase/supabase-js@2";

const CHAIN_ID = 97;
const CUSDC = "0xbd875fbc6048461f703691793049da082cef9e78";
const CONFIRMATIONS = 3;
const TOPICS = {
  submitted:
    "0x49235b26ec75361b95d46863051dc6405821668ae42d3e4ba888fa8fbf760983",
  approve:
    "0x09db2cae4b9216f40abe5bc4c57c20e9b64561d58f9be1befc5a36311a09a8e6",
  reject:
    "0x07b31d24351c8882fdfcab8b8e8aeedf1c022c55ea045162f439970d22b19340",
  claim:
    "0x3d22404c1cc25bf89323ad45c5293c2188927fa7850f0f796fefd2deda0f7ba2",
};
const SELECTORS = {
  token: "0xfc0c546a",
  program: "0xc860ebc6",
  triager: "0x515698d1",
  auditor: "0x3ec045a6",
  severityCaps: "0xb4a38335",
  getReport: "0x4e7f9b19",
};
// Masked runtime-bytecode SHA-256 of known locked templates.
// Current template first (pause/refund vault); older templates after
// it (their vaults stay usable, but role separation/self-triage are
// re-checked here).
const TEMPLATES = [
  {
    length: 8666,
    sha256:
      "405305267e08b20f487708c400a0af4694f7eb992dc4576817888dd3fb1b88aa",
    immutableStarts: [
      606, 827, 1112, 1170, 2209, 2294, 2444, 2495, 2605, 2882, 3104,
      3232, 3282, 3406, 3556, 4017, 4168, 4336, 4511, 4571, 4624, 4744,
      5037, 5265, 5663, 5714,
    ],
  },
  {
    length: 6175,
    sha256:
      "e03dd2c855483b76a526b3df00b00e660cf71d33821db5c4a69a00b2d984fdb1",
    immutableStarts: [
      297, 485, 683, 741, 1519, 1604, 1754, 1805, 1978, 2129, 2277,
      2411, 2471, 2524, 2644, 2731, 2882, 3266, 3317,
    ],
  },
  {
    length: 6008,
    sha256:
      "5362a63170ac38df71d3b7ef203f3ef905607cd24fc63f28b0b06119228e16b5",
    immutableStarts: [
      676, 753, 1454, 1539, 1815, 2163, 2297, 2357, 2410, 2530, 3148,
    ],
  },
];

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "content-type": "application/json" },
  });
const fail = (code: string, error: string, status = 400) =>
  json({ ok: false, code, error }, status);

const isAddr = (v: unknown): v is string =>
  typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);
const isHash = (v: unknown): v is string =>
  typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
const lower = (v: string) => v.toLowerCase();
const word = (hex: string, i: number) =>
  hex.replace(/^0x/, "").slice(i * 64, i * 64 + 64);
const wordAddr = (hex: string, i: number) => "0x" + word(hex, i).slice(24);
const wordBig = (hex: string, i: number) => BigInt("0x" + (word(hex, i) || "0"));
const topicBig = (topic: string) => BigInt(topic);
const idTopic = (id: bigint) => "0x" + id.toString(16).padStart(64, "0");
const addrTopic = (addr: string) =>
  "0x" + lower(addr).replace(/^0x/, "").padStart(64, "0");

function rpcUrls(): string[] {
  const raw = Deno.env.get("BSC_TESTNET_RPC_URLS") ||
    Deno.env.get("BSC_TESTNET_RPC_URL") ||
    "https://bsc-testnet-dataseed.bnbchain.org";
  return raw.split(",").map((s: string) => s.trim()).filter(Boolean);
}

async function rpc(url: string, method: string, params: unknown[]) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) {
    throw new Error(
      `RPC ${method}: ${body.error.message || JSON.stringify(body.error)}`,
    );
  }
  return body.result;
}

// Primary endpoint answers; every extra configured endpoint must agree
// on the fields that decide the verdict (compared by caller-provided key).
async function rpcChecked(
  urls: string[],
  method: string,
  params: unknown[],
  key: (v: any) => string,
) {
  const first = await rpc(urls[0], method, params);
  for (const url of urls.slice(1)) {
    const other = await rpc(url, method, params);
    if (key(other) !== key(first)) {
      throw new Error(`RPC endpoints disagree on ${method}`);
    }
  }
  return first;
}

async function ethCall(urls: string[], to: string, data: string) {
  return await rpcChecked(
    urls,
    "eth_call",
    [{ to, data }, "latest"],
    (v) => String(v).toLowerCase(),
  ) as string;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function templateHash(codeHex: string): Promise<string | null> {
  const hex = codeHex.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]*$/.test(hex) || hex.length % 2) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  for (const t of TEMPLATES) {
    if (bytes.length !== t.length) continue;
    const masked = new Uint8Array(bytes);
    for (const start of t.immutableStarts) masked.fill(0, start, start + 32);
    if (await sha256Hex(masked) === t.sha256) return t.sha256;
  }
  return null;
}

function eventLogs(receipt: any, vault: string, topic: string) {
  return (receipt?.logs || []).filter((log: any) =>
    lower(String(log.address || "")) === lower(vault) &&
    lower(String(log.topics?.[0] || "")) === topic
  );
}

async function findEventTx(
  urls: string[],
  vault: string,
  action: string,
  onchainId: bigint,
  researcher: string,
  fromBlock: number,
  latest: number,
): Promise<string | null> {
  // Idempotent retry without a tx hash: locate the action event.
  // Search backwards in adaptive chunks (public nodes cap ranges).
  let chunk = 100_000;
  let end = latest;
  while (end >= fromBlock) {
    const start = Math.max(fromBlock, end - chunk + 1);
    try {
      const logs = await rpc(urls[0], "eth_getLogs", [{
        address: vault,
        topics: action === "claim"
          ? [TOPICS.claim, idTopic(onchainId), addrTopic(researcher)]
          : [TOPICS[action as keyof typeof TOPICS], idTopic(onchainId)],
        fromBlock: "0x" + start.toString(16),
        toBlock: "0x" + end.toString(16),
      }]);
      if (Array.isArray(logs) && logs.length) {
        return logs[logs.length - 1].transactionHash;
      }
      end = start - 1;
    } catch (e) {
      if (chunk <= 1000) throw e;
      chunk = Math.floor(chunk / 4);
    }
  }
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail("method", "POST only", 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !anonKey || !serviceKey) {
    return fail("not_configured", "tx verifier is not configured", 503);
  }
  const auth = req.headers.get("authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) return fail("unauthorized", "sign in first", 401);
  const authClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: userData, error: userError } =
    await authClient.auth.getUser(token);
  const user = userData?.user;
  if (userError || !user) return fail("unauthorized", "sign in first", 401);

  let input: any;
  try {
    input = await req.json();
  } catch {
    return fail("bad_json", "request body must be JSON");
  }
  const reportId = String(input?.report_id || "");
  const action = String(input?.action || "");
  const reason = String(input?.reason || "").trim();
  const expected = input?.expected_status
    ? String(input.expected_status)
    : null;
  let txHash = input?.tx_hash ? String(input.tx_hash) : null;
  if (!/^[0-9a-f-]{36}$/i.test(reportId)) {
    return fail("bad_report", "report_id is required");
  }
  if (!["approve", "reject", "claim"].includes(action)) {
    return fail("bad_action", "action must be approve/reject/claim");
  }
  if (action !== "claim" && reason.length < 3) {
    return fail("reason_required", "a written decision reason is required");
  }
  if (txHash && !isHash(txHash)) return fail("bad_tx", "tx_hash is invalid");

  const sb = createClient(supabaseUrl, serviceKey);
  const { data: report, error: reportError } = await sb.from("reports")
    .select("id,project_id,researcher_id,status,sealed_ask_ref")
    .eq("id", reportId).single();
  if (reportError || !report) return fail("not_found", "report not found", 404);
  const { data: project, error: projectError } = await sb.from("projects")
    .select(
      "id,vault_address,tier_caps,program_wallet,triager_address,auditor_address",
    )
    .eq("id", report.project_id).single();
  if (projectError || !project) {
    return fail("not_found", "project not found", 404);
  }

  if (action === "claim") {
    if (report.researcher_id !== user.id) {
      return fail("forbidden", "only the report owner can sync its claim", 403);
    }
  } else {
    const { data: assignment } = await sb.from("project_admins")
      .select("admin_id").eq("project_id", report.project_id)
      .eq("admin_id", user.id).maybeSingle();
    if (!assignment) {
      return fail(
        "forbidden",
        "only a Triager assigned to this project can sync its decision",
        403,
      );
    }
  }

  const ref = /^vault:(0x[0-9a-fA-F]{40}):id:(\d+):tx:(0x[0-9a-fA-F]{64})$/
    .exec(String(report.sealed_ask_ref || ""));
  if (!ref || !isAddr(project.vault_address)) {
    return fail("no_vault_ref", "report has no sealed on-chain reference", 409);
  }
  const vault = lower(ref[1]);
  const onchainId = BigInt(ref[2]);
  const submitTx = lower(ref[3]);
  if (vault !== lower(project.vault_address)) {
    return fail(
      "vault_mismatch",
      "sealed reference vault does not match the project vault",
      409,
    );
  }

  const urls = rpcUrls();
  try {
    const chainId = Number(BigInt(
      await rpcChecked(urls, "eth_chainId", [], (v) => String(v)),
    ));
    if (chainId !== CHAIN_ID) {
      return fail("wrong_chain", `RPC chain ${chainId}, expected 97`, 502);
    }
    const latest = Number(BigInt(
      await rpc(urls[0], "eth_blockNumber", []),
    ));

    // Vault template + config.
    const code = await rpcChecked(
      urls,
      "eth_getCode",
      [vault, "latest"],
      (v) => String(v).toLowerCase(),
    ) as string;
    const tmpl = await templateHash(code);
    if (!tmpl) {
      return fail(
        "unknown_template",
        "vault bytecode is not a known locked SealedScopeVault template",
        409,
      );
    }
    const [tokenAddr, program, triager, auditor] = await Promise.all([
      ethCall(urls, vault, SELECTORS.token),
      ethCall(urls, vault, SELECTORS.program),
      ethCall(urls, vault, SELECTORS.triager),
      ethCall(urls, vault, SELECTORS.auditor),
    ]);
    const vaultToken = lower(wordAddr(tokenAddr, 0));
    const vaultProgram = lower(wordAddr(program, 0));
    const vaultTriager = lower(wordAddr(triager, 0));
    const vaultAuditor = lower(wordAddr(auditor, 0));
    if (vaultToken !== CUSDC) {
      return fail("token_mismatch", "vault token is not cUSDCMock", 409);
    }
    if (
      vaultProgram === vaultTriager ||
      (vaultAuditor !== "0x" + "0".repeat(40) &&
        (vaultAuditor === vaultProgram || vaultAuditor === vaultTriager))
    ) {
      return fail("role_conflict", "vault roles are not separated", 409);
    }
    const projectWallets: Array<[string, unknown]> = [
      ["program", project.program_wallet],
      ["triager", project.triager_address],
      ["auditor", project.auditor_address],
    ];
    const vaultWallets: Record<string, string> = {
      program: vaultProgram,
      triager: vaultTriager,
      auditor: vaultAuditor,
    };
    for (const [name, value] of projectWallets) {
      if (isAddr(value) && lower(value) !== vaultWallets[name]) {
        return fail(
          "wallet_mismatch",
          `project ${name} wallet does not match the vault`,
          409,
        );
      }
    }
    const caps = Array.isArray(project.tier_caps) ? project.tier_caps : [];
    if (caps.length !== 5) {
      return fail("caps_mismatch", "project tier caps are incomplete", 409);
    }
    for (let i = 0; i < 5; i++) {
      const data = SELECTORS.severityCaps +
        i.toString(16).padStart(64, "0");
      const onchainCap = wordBig(await ethCall(urls, vault, data), 0);
      if (onchainCap !== BigInt(Math.round(Number(caps[i]) * 1e6))) {
        return fail(
          "caps_mismatch",
          "vault caps do not match the project caps",
          409,
        );
      }
    }

    // Submit binding + current on-chain report state.
    const submitReceipt = await rpcChecked(
      urls,
      "eth_getTransactionReceipt",
      [submitTx],
      (v) => v ? `${v.blockHash}:${v.status}` : "null",
    );
    if (!submitReceipt || submitReceipt.status !== "0x1") {
      return fail("submit_not_found", "submit tx is not confirmed", 409);
    }
    const submitLogs = eventLogs(submitReceipt, vault, TOPICS.submitted)
      .filter((log: any) =>
        topicBig(log.topics[1]) === onchainId && log.topics.length >= 3
      );
    if (submitLogs.length !== 1) {
      return fail(
        "submit_event_mismatch",
        "submit tx has no matching ReportSubmitted event",
        409,
      );
    }
    const researcher = lower("0x" + submitLogs[0].topics[2].slice(26));
    const reportHash = lower(String(submitLogs[0].data || ""));
    if (!isHash(reportHash)) {
      return fail("submit_event_mismatch", "submit event hash is invalid", 409);
    }
    if (researcher === vaultTriager || researcher === vaultProgram) {
      return fail(
        "self_triage",
        "researcher wallet is the vault program/triager wallet",
        409,
      );
    }
    const getReportData = SELECTORS.getReport +
      onchainId.toString(16).padStart(64, "0");
    const reportWords = await ethCall(urls, vault, getReportData);
    const currentResearcher = lower(wordAddr(reportWords, 0));
    const currentHash = "0x" + word(reportWords, 1);
    const currentStatus = Number(wordBig(reportWords, 7));
    if (currentResearcher !== researcher || currentHash !== reportHash) {
      return fail(
        "report_mismatch",
        "on-chain report researcher/hash does not match the submit event",
        409,
      );
    }
    const plausible: Record<string, number[]> = {
      approve: [2, 3], // Approved, or already Claimed before web sync
      reject: [4],
      claim: [3],
    };
    if (!plausible[action].includes(currentStatus)) {
      return fail(
        "status_mismatch",
        `on-chain report status ${currentStatus} does not allow ${action} sync`,
        409,
      );
    }

    if (!txHash) {
      txHash = await findEventTx(
        urls,
        vault,
        action,
        onchainId,
        researcher,
        Number(BigInt(submitReceipt.blockNumber)),
        latest,
      );
      if (!txHash) {
        return fail(
          "event_tx_not_found",
          "could not locate the on-chain event tx; retry with its tx hash",
          409,
        );
      }
    }
    txHash = lower(txHash);

    const [tx, receipt] = await Promise.all([
      rpcChecked(
        urls,
        "eth_getTransactionByHash",
        [txHash],
        (v) => v ? `${lower(v.from)}:${lower(v.to || "")}:${v.blockHash}` : "null",
      ),
      rpcChecked(
        urls,
        "eth_getTransactionReceipt",
        [txHash],
        (v) => v ? `${v.blockHash}:${v.status}:${v.logs?.length}` : "null",
      ),
    ]);
    if (!tx || !receipt) {
      return fail("tx_not_found", "tx is not confirmed yet", 409);
    }
    if (receipt.status !== "0x1") {
      return fail("tx_failed", "tx failed on-chain (status 0)", 409);
    }
    const blockNumber = Number(BigInt(receipt.blockNumber));
    if (latest - blockNumber + 1 < CONFIRMATIONS) {
      return fail(
        "pending_confirmation",
        `waiting for ${CONFIRMATIONS} confirmations`,
        409,
      );
    }
    if (lower(String(tx.to || "")) !== vault) {
      return fail("tx_target_mismatch", "tx was not sent to the project vault", 409);
    }
    const actor = lower(String(tx.from || ""));
    const expectedActor = action === "claim" ? researcher : vaultTriager;
    if (actor !== expectedActor) {
      return fail(
        "actor_mismatch",
        action === "claim"
          ? "claim tx sender is not the on-chain researcher"
          : "decision tx sender is not the vault triager",
        409,
      );
    }
    const logs = eventLogs(receipt, vault, TOPICS[action as keyof typeof TOPICS])
      .filter((log: any) => topicBig(log.topics[1]) === onchainId);
    if (logs.length !== 1) {
      return fail(
        "event_mismatch",
        `tx has no single matching ${action} event for this report`,
        409,
      );
    }
    if (
      action === "claim" &&
      lower("0x" + String(logs[0].topics[2] || "").slice(26)) !== researcher
    ) {
      return fail("event_mismatch", "claim event researcher mismatch", 409);
    }

    const { data, error } = await sb.rpc(
      "apply_verified_vault_transition",
      {
        p_report_id: reportId,
        p_actor_id: user.id,
        p_action: action,
        p_tx_hash: txHash,
        p_block_number: blockNumber,
        p_block_hash: lower(String(receipt.blockHash)),
        p_log_index: Number(BigInt(logs[0].logIndex)),
        p_vault_address: vault,
        p_onchain_report_id: Number(onchainId),
        p_actor_wallet: actor,
        p_researcher_wallet: researcher,
        p_report_hash: reportHash,
        p_template_sha256: tmpl,
        p_reason: reason,
        p_expected_status: expected,
      },
    );
    if (error) return fail("apply_failed", error.message, 409);
    return json({ ok: true, verified: true, ...data });
  } catch (e) {
    return fail(
      "verification_failed",
      String((e as Error)?.message || e).slice(0, 300),
      502,
    );
  }
});
