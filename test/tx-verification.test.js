// Server-side tx verification contract tests
// (node test/tx-verification.test.js)
// The gap: approve/claim web sync trusted the UI, so an assigned
// Triager/Hunter could mint approved/claimed status + reputation
// points with a bare RPC call and no on-chain tx at all.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const mig = read("supabase/migration-tx-verification.sql");
const schema = read("supabase/schema.sql");
const fn = read("supabase/functions/verify-vault-transition/index.ts");
const config = read("supabase/config.toml");
const app = read("frontend/supabase-app.js");
const docsApp = read("docs/supabase-app.js");
const vaultJs = read("frontend/vault.js");

for (const [name, sql] of [["migration", mig], ["schema", schema]]) {
  ok(sql.includes("create table if not exists public.chain_tx_verifications"),
     `${name}: verification table`);
  ok(/unique \(tx_hash, action\)/.test(sql) &&
     /unique \(report_id, action\)/.test(sql),
     `${name}: replay guards (tx+action, report+action unique)`);
  ok(/revoke insert, update, delete on public\.chain_tx_verifications/.test(sql),
     `${name}: no API writes to verifications`);
  ok(/guard_sealed_ref_binding[\s\S]*?sealed_ask_ref vault does not match the project vault/.test(sql),
     `${name}: sealed ref bound to project vault`);
  ok(/apply_verified_vault_transition[\s\S]*?request\.jwt\.claim\.role[\s\S]*?service_role/.test(sql),
     `${name}: apply RPC service-role only`);
  ok(/grant execute on function public\.apply_verified_vault_transition[\s\S]*?to service_role/.test(sql) &&
     /revoke all on function public\.apply_verified_vault_transition[\s\S]*?from public, anon, authenticated/.test(sql),
     `${name}: apply RPC grants locked`);
  ok(/sync_report_decision[\s\S]*?raise exception 'approve\/reject sync requires server-side tx verification'/.test(sql),
     `${name}: old sync_report_decision fail-closed`);
  ok(/mark_report_claimed[\s\S]*?raise exception 'claim sync requires server-side tx verification'/.test(sql),
     `${name}: old mark_report_claimed fail-closed`);
  ok(/revoke all on function public\.sync_report_decision\(uuid,text,int,text,text\)\s*\n\s*from public, anon, authenticated/.test(sql) &&
     /revoke all on function public\.mark_report_claimed\(uuid\)\s*\n\s*from public, anon, authenticated/.test(sql),
     `${name}: old sync RPCs revoked from authenticated`);
  // Points only from verifications, flat, duplicate capped.
  ok(/hunter_leaderboard[\s\S]*?from public\.chain_tx_verifications[\s\S]*?action in \('approve', 'claim'\)/.test(sql),
     `${name}: leaderboard counts verified only`);
  ok(!/10 \+ 5 \* coalesce\(r\.approved_tier/.test(sql.split("migration-tx-verification").pop()),
     `${name}: no tier-multiplied points in verified block`);
  ok(/dup_rank <= 3/.test(sql), `${name}: duplicate points capped`);
  ok(/'highest_tier', null/.test(sql),
     `${name}: unverifiable tier not aggregated`);
  ok(/approved_tier = null/.test(sql),
     `${name}: UI tier never stored`);
  ok(/already_verified/.test(sql) && /a different tx already verified/.test(sql),
     `${name}: idempotent retry + replay conflict`);
  ok(/request_retest[\s\S]*?report_has_verified_action\(p_report_id, array\['approve','claim'\]\)/.test(sql),
     `${name}: retest requires verified valid`);
}

// Edge Function verification surface.
ok(/CHAIN_ID = 97/.test(fn) && /eth_chainId/.test(fn), "fn: chain 97 enforced");
ok(/CONFIRMATIONS = 3/.test(fn) && /pending_confirmation/.test(fn),
   "fn: confirmations required");
ok(/receipt\.status !== "0x1"/.test(fn), "fn: receipt status checked");
ok(/tx_target_mismatch/.test(fn) && /actor_mismatch/.test(fn),
   "fn: tx target + actor checked");
ok(/ReportSubmitted|TOPICS\.submitted/.test(fn) && /submit_event_mismatch/.test(fn),
   "fn: submit binding verified");
ok(/templateHash/.test(fn) && /unknown_template/.test(fn) &&
   fn.includes("e03dd2c855483b76a526b3df00b00e660cf71d33821db5c4a69a00b2d984fdb1"),
   "fn: locked template bytecode hash");
ok(/caps_mismatch/.test(fn) && /token_mismatch/.test(fn) &&
   /role_conflict/.test(fn) && /self_triage/.test(fn),
   "fn: vault config + separation checked");
ok(/findEventTx/.test(fn), "fn: idempotent retry locates event tx");
ok(/apply_verified_vault_transition/.test(fn), "fn: applies via service RPC");
ok(!/SUPABASE_SERVICE_ROLE_KEY.*json\(|serviceKey.*return/.test(fn),
   "fn: service key never returned");
ok(/\[functions\.verify-vault-transition\]\s*\nverify_jwt = true/.test(config),
   "config: verify_jwt on");

// Frontend: verifier only, no client-trusted fallback.
for (const [name, js] of [["frontend", app], ["docs", docsApp]]) {
  ok(js.includes('sb.functions.invoke(\n        "verify-vault-transition"') ||
     js.includes('"verify-vault-transition"'),
     `${name}: sync via verifier`);
  ok(!js.includes('sb.rpc("sync_report_decision"') &&
     !js.includes('sb.rpc("mark_report_claimed"'),
     `${name}: old trusted RPCs not called`);
  ok(/NO client fallback/.test(js), `${name}: fail-closed documented`);
  ok(/pending_confirmation/.test(js), `${name}: pending retry handled`);
  ok(/tier === "0"/.test(js), `${name}: tier-0 approve blocked pre-tx`);
}
ok(/alreadyApproved: true/.test(vaultJs) &&
   /alreadyRejected: true/.test(vaultJs) &&
   /alreadyClaimed: true/.test(vaultJs),
   "vault: approve/reject/claim retries send no second tx");

// Simulated points rule: status alone earns nothing.
function points(report, verifications) {
  const verified = verifications.some(v =>
    v.report_id === report.id && ["approve", "claim"].includes(v.action));
  return verified ? 10 : 0;
}
ok(points({ id: "r1", status: "approved" }, []) === 0,
   "web-only approved earns 0");
ok(points({ id: "r1", status: "claimed" }, []) === 0,
   "web-only claimed earns 0");
ok(points({ id: "r1", status: "approved" },
          [{ report_id: "r1", action: "approve" }]) === 10,
   "verified approve earns 10");
ok(points({ id: "r1", status: "claimed" },
          [{ report_id: "r1", action: "claim" }]) === 10,
   "verified claim earns 10");
ok(points({ id: "r1", status: "rejected" },
          [{ report_id: "r1", action: "reject" }]) === 0,
   "verified reject earns 0");

console.log(`tx-verification.test.js: ${n}/${n} PASS`);
