// SealedScope on-chain actions (BSC testnet chain 97, Zama FHE, mock token).
// Every transaction is signed by the user's own injected wallet after an
// explicit click — no server key, no automatic signing, no custody.
// Flow: Project Owner deploys a locked-template vault per project -> funds it
// with cUSDCMock -> Hunter submits sealed severity+ask -> Triager
// approves a tier blind -> Hunter claims once -> Auditor reads receipt.
(function (global) {
  "use strict";
  var CHAIN_ID = 97;
  var RPC = "https://bsc-testnet-dataseed.bnbchain.org";
  var CUSDC = "0xbD875FBC6048461f703691793049Da082CeF9e78"; // cUSDCMock
  var USDC = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";  // USDCMock (faucet/wrap source)
  var STATUS = ["None", "Submitted", "Approved", "Claimed", "Rejected"];
  var TOKEN_ABI = [
    "function mint(address,uint256)",
    "function approve(address,uint256) returns (bool)",
    "function balanceOf(address) view returns (uint256)",
    "function wrap(address,uint256) returns (bytes32)",
    "function setOperator(address,uint48)",
    "function isOperator(address,address) view returns (bool)"
  ];

  // ---- pure helpers (unit-tested in test/vault-helpers.test.js) ----
  function isAddress(a) { return /^0x[0-9a-fA-F]{40}$/.test(String(a || "")); }
  var ZERO = "0x0000000000000000000000000000000000000000";
  // Separation of duties, mirrored from the contract constructor so a bad
  // deploy fails in the browser before any wallet confirmation.
  function validateVaultRoles(program, triager, auditor) {
    if (!isAddress(triager) || triager.toLowerCase() === ZERO) {
      throw new Error("Triager wallet address is invalid (0x…).");
    }
    var aud = auditor ? String(auditor) : ZERO;
    if (!isAddress(aud)) throw new Error("Auditor wallet address is invalid (0x…) — fix it or leave it empty.");
    var t = triager.toLowerCase(), a = aud.toLowerCase();
    if (a !== ZERO && a === t) throw new Error("Auditor must be a different wallet from the Triager.");
    if (program) {
      if (!isAddress(program)) throw new Error("Project Owner wallet address is invalid.");
      var pr = program.toLowerCase();
      if (pr === t) throw new Error("Triager must be a different wallet from the Project Owner — the funder cannot approve its own vault.");
      if (a !== ZERO && a === pr) throw new Error("Auditor must be a different wallet from the Project Owner.");
    }
    return { triager: triager, auditor: aud };
  }
  function capsToBaseUnits(caps) {
    if (!Array.isArray(caps) || caps.length !== 5) throw new Error("Tier caps need exactly 5 numbers.");
    var base = caps.map(function (c) {
      var n = Number(c);
      if (!Number.isFinite(n) || n < 0) throw new Error("Tier caps must be numbers >= 0.");
      return BigInt(Math.round(n * 1e6)); // cUSDCMock has 6 decimals
    });
    if (base[0] !== 0n) throw new Error("Tier 0 cap must be 0 (invalid reports pay nothing).");
    for (var i = 1; i < 5; i++) {
      if (base[i] < base[i - 1]) throw new Error("Tier caps must not decrease: each higher tier pays at least the tier below.");
    }
    return base;
  }
  function amountToBaseUnits(amount) {
    var n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) throw new Error("Amount must be a number above 0.");
    return BigInt(Math.round(n * 1e6));
  }
  function parseSealedRef(ref) {
    var m = /^vault:(0x[0-9a-fA-F]{40}):id:(\d+):tx:(0x[0-9a-fA-F]{64})$/.exec(String(ref || ""));
    return m ? { vault: m[1], reportId: Number(m[2]), tx: m[3] } : null;
  }
  function makeSealedRef(vault, reportId, tx) {
    return "vault:" + vault + ":id:" + reportId + ":tx:" + tx;
  }
  function isZeroHandle(h) { return /^0x0{64}$/.test(String(h || "")); }
  // cUSDCMock base units (6 decimals) -> human string, no float rounding.
  function formatBaseUnits(v) {
    var n = BigInt(v);
    var whole = n / 1000000n, frac = n % 1000000n;
    if (frac === 0n) return whole.toString();
    return whole.toString() + "." + frac.toString().padStart(6, "0").replace(/0+$/, "");
  }
  function friendlyError(e) {
    if (!e) return "Unknown error.";
    if (e.code === 4001 || e.code === "ACTION_REJECTED") return "Rejected in wallet — nothing was sent.";
    var msg = String(e.shortMessage || e.reason || e.message || e);
    if (/insufficient funds/i.test(msg)) return "Not enough tBNB for gas. Get free BSC testnet tBNB from a faucet, then retry.";
    if (/NotProgram/.test(msg)) return "This wallet is not the vault Project Owner wallet. Switch to the wallet that deployed the vault.";
    if (/NotTriager/.test(msg)) return "This wallet is not the vault Triager wallet. Switch to the Triager wallet set at deploy.";
    if (/NotResearcher/.test(msg)) return "This wallet did not submit that report. Switch to the Hunter wallet that submitted it.";
    if (/BadStatus/.test(msg)) return "Wrong on-chain status for this step (already approved/claimed/rejected?). Refresh the on-chain status.";
    if (/Expired/.test(msg)) return "Report deadline passed on-chain.";
    if (/ReportHashReplay/.test(msg)) return "That exact report was already submitted on-chain (replay guard). Change the title/summary and retry.";
    if (/ZeroAddress/.test(msg)) return "A required wallet address is empty or invalid.";
    if (/RoleConflict/.test(msg)) return "Project Owner, Triager and Auditor must be different wallets.";
    if (/BadCaps/.test(msg)) return "Tier caps are invalid: tier 0 must be 0 and caps must not decrease.";
    if (/SelfTriage/.test(msg)) return "The Triager cannot approve or reject their own report.";
    if (/DeadlineTooFar/.test(msg)) return "Report deadline is too far out (max 90 days).";
    if (/VaultIsPaused/.test(msg)) return "This vault is paused by the Project Owner — new submissions and approvals are on hold. Approved payouts can still be claimed.";
    if (/AlreadyPaused/.test(msg)) return "This vault is already paused.";
    if (/NotPaused/.test(msg)) return "This vault is not paused.";
    if (/RefundLocked/.test(msg)) return "Refund is still locked: live reports must pass their deadline (approved hunters get a 30-day claim window) before the remaining balance can be refunded.";
    if (/AlreadyRefunded/.test(msg)) return "This vault was already refunded and is closed — deploy a new vault for a new program round.";
    if (/network|chain/i.test(msg) && /mismatch|wrong|97/i.test(msg)) return "Wrong network — switch the wallet to BSC testnet (97).";
    return msg.length > 240 ? msg.slice(0, 240) + "…" : msg;
  }

  // Pause/refund mirror of the contract gates (pure, unit-tested).
  // Refund is all-or-nothing: entitlement amounts are encrypted, so no
  // plaintext "balance minus reserved" exists. While live reports exist
  // the contract waits out every approval deadline plus the 30-day claim
  // window for approved-unclaimed hunters; with no live reports the
  // remainder is unbound and refundable at once (vault then closes).
  var CLAIM_WINDOW_DAYS = 30;
  function refundState(s) {
    s = s || {};
    if (s.refunded) return { canRefund: false, reason: "Vault already refunded and closed." };
    if (s.paused) return { canRefund: false, reason: "Vault is paused — unpause before refunding." };
    var pending = Number(s.pendingReportCount || 0);
    if (pending === 0) return { canRefund: true, reason: "No live reports — remaining balance is unbound." };
    var unlock = Number(s.refundUnlockAt || 0);
    var now = Number(s.now || Math.floor(Date.now() / 1000));
    if (unlock && now > unlock) return { canRefund: true, reason: "All approval and claim windows have expired." };
    var approved = Number(s.approvedUnclaimedCount || 0);
    return {
      canRefund: false, refundUnlockAt: unlock,
      reason: approved > 0
        ? approved + " approved payout(s) still claimable — refund unlocks after the " +
          CLAIM_WINDOW_DAYS + "-day claim window" +
          (unlock ? " (" + new Date(unlock * 1000).toISOString() + ")" : "") + "."
        : pending + " live report(s) still within deadline — refund unlocks" +
          (unlock ? " after " + new Date(unlock * 1000).toISOString() : " after the latest deadline") + "."
    };
  }

  // ---- wallet plumbing ----
  function eth() {
    var p = global.ethereum;
    if (!p) throw new Error("No injected wallet found. Install MetaMask, then reload.");
    return p;
  }
  function ethersLib() {
    if (!global.ethers) throw new Error("Ethers library failed to load (CDN). Check connection and reload.");
    return global.ethers;
  }
  async function signer() {
    var E = ethersLib();
    var provider = new E.BrowserProvider(eth());
    var net = await provider.getNetwork();
    if (Number(net.chainId) !== CHAIN_ID) {
      try {
        await eth().request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x61" }] });
      } catch (e) {
        if (e && e.code === 4902) {
          await eth().request({ method: "wallet_addEthereumChain", params: [{
            chainId: "0x61", chainName: "BNB Smart Chain Testnet",
            nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
            rpcUrls: [RPC], blockExplorerUrls: ["https://testnet.bscscan.com"]
          }] });
        } else throw e;
      }
      provider = new E.BrowserProvider(eth());
      net = await provider.getNetwork();
      if (Number(net.chainId) !== CHAIN_ID) throw new Error("Wrong network — switch the wallet to BSC testnet (97).");
    }
    var s = await provider.getSigner(); // prompts account access if needed
    return { provider: provider, signer: s, address: await s.getAddress() };
  }
  function readProvider() {
    return new (ethersLib().JsonRpcProvider)(RPC, CHAIN_ID);
  }
  async function waitTx(label, txPromise, onStep) {
    if (onStep) onStep(label + ": confirm in your wallet…");
    var tx = await txPromise;
    if (onStep) onStep(label + ": sent " + tx.hash.slice(0, 10) + "… waiting for confirmation…");
    var rc = await tx.wait();
    if (!rc || rc.status !== 1) throw new Error(label + " transaction failed on-chain (status 0). Tx: " + tx.hash);
    if (onStep) onStep(label + ": confirmed ✓ " + tx.hash);
    return { tx: tx, receipt: rc };
  }

  // FHE via the Zama SDK (browser build, loaded on demand). The SDK is
  // bound to one wallet account (permits are per-account), so the cache
  // is keyed by address: switching wallet rebuilds it instead of
  // decrypting/encrypting under the previous account's permit.
  var sdkCache = { address: null, promise: null };
  async function getSdk(userAddress) {
    var key = String(userAddress || "").toLowerCase();
    if (!sdkCache.promise || sdkCache.address !== key) {
      sdkCache = { address: key, promise: (async function () {
        var viem = await import("https://esm.sh/viem@2.58.18");
        var sdkMod = await import("https://esm.sh/@zama-fhe/sdk@3.10.0?deps=viem@2.58.18");
        var webMod = await import("https://esm.sh/@zama-fhe/sdk@3.10.0/web?deps=viem@2.58.18");
        var viemMod = await import("https://esm.sh/@zama-fhe/sdk@3.10.0/viem?deps=viem@2.58.18");
        var chainsMod = await import("https://esm.sh/@zama-fhe/sdk@3.10.0/chains?deps=viem@2.58.18");
        var chainDef = {
          id: CHAIN_ID, name: "BNB Smart Chain Testnet",
          nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
          rpcUrls: { default: { http: [RPC] } },
          blockExplorers: { default: { name: "BscScan", url: "https://testnet.bscscan.com" } },
          testnet: true
        };
        var publicClient = viem.createPublicClient({ chain: chainDef, transport: viem.http(RPC) });
        var walletClient = viem.createWalletClient({
          account: userAddress, chain: chainDef, transport: viem.custom(eth())
        });
        var fheChain = Object.assign({}, chainsMod.bscTestnet, { network: RPC });
        var config = viemMod.createConfig({
          chains: [fheChain], publicClient: publicClient,
          walletClient: walletClient, relayers: { [CHAIN_ID]: webMod.web() }
        });
        return new sdkMod.ZamaSDK(config);
      })().catch(function (e) {
        sdkCache = { address: null, promise: null };
        throw new Error("Zama FHE SDK failed to load: " + friendlyError(e));
      }) };
    }
    return sdkCache.promise;
  }
  async function encrypt(values, contractAddress, userAddress) {
    var sdk = await getSdk(userAddress);
    return sdk.encrypt({ values: values, contractAddress: contractAddress, userAddress: userAddress });
  }

  function vaultContract(address, runner) {
    var art = global.SEALEDSCOPE_VAULT;
    if (!art) throw new Error("Vault template failed to load. Reload the page.");
    return new (ethersLib().Contract)(address, art.abi, runner);
  }

  // ---- actions (each step = one explicit wallet confirmation) ----
  async function deployVault(opts, onStep) {
    // opts: { caps, triager, auditor } — program = connected wallet (owner binding)
    var roles = validateVaultRoles(null, opts.triager, opts.auditor);
    var auditor = roles.auditor;
    var caps = capsToBaseUnits(opts.caps);
    var w = await signer();
    validateVaultRoles(w.address, opts.triager, auditor);
    var art = global.SEALEDSCOPE_VAULT;
    if (!art) throw new Error("Vault template failed to load. Reload the page.");
    var factory = new (ethersLib().ContractFactory)(art.abi, art.bytecode, w.signer);
    if (onStep) onStep("Deploy vault: confirm in your wallet… (Project Owner = " + w.address + ")");
    var vault = await factory.deploy(CUSDC, w.address, opts.triager, auditor, caps);
    var tx = vault.deploymentTransaction();
    if (onStep) onStep("Deploy vault: sent " + tx.hash.slice(0, 10) + "… waiting…");
    await vault.waitForDeployment();
    var address = await vault.getAddress();
    // Verify the locked template landed with the right owner/caps.
    var onchainCaps = [];
    for (var i = 0; i < 5; i++) onchainCaps.push(await vault.severityCaps(i));
    if (onchainCaps.some(function (c, i) { return c !== caps[i]; })) {
      throw new Error("Deployed vault caps do not match the project caps — do not use " + address);
    }
    if (onStep) onStep("Vault deployed ✓ " + address);
    return { vault: address, tx: tx.hash, program: w.address, triager: opts.triager, auditor: auditor };
  }

  async function fundVault(vaultAddress, amount, onStep) {
    if (!isAddress(vaultAddress)) throw new Error("Project has no vault yet — deploy it first.");
    var base = amountToBaseUnits(amount);
    var w = await signer();
    var E = ethersLib();
    var vault = vaultContract(vaultAddress, w.signer);
    var program = await vault.program();
    if (program.toLowerCase() !== w.address.toLowerCase()) {
      throw new Error("This wallet is not the vault Project Owner wallet (" + program + "). Switch wallet to fund.");
    }
    var usdc = new E.Contract(USDC, TOKEN_ABI, w.signer);
    var cusdc = new E.Contract(CUSDC, TOKEN_ABI, w.signer);
    // Testnet mock flow: mint USDCMock -> approve -> wrap to cUSDCMock ->
    // setOperator(vault) -> vault.fund(encrypted amount). Each is its own
    // wallet confirmation; already-done steps are skipped when detectable.
    var bal = await usdc.balanceOf(w.address);
    if (bal < base) await waitTx("Mint USDCMock (testnet faucet)", usdc.mint(w.address, base - bal), onStep);
    await waitTx("Approve wrap", usdc.approve(CUSDC, base), onStep);
    await waitTx("Wrap to cUSDCMock", cusdc.wrap(w.address, base), onStep);
    var until = Math.floor(Date.now() / 1000) + 86400;
    if (!(await cusdc.isOperator(w.address, vaultAddress))) {
      await waitTx("Allow vault to pull funds (operator, 24h)", cusdc.setOperator(vaultAddress, until), onStep);
    } else if (onStep) onStep("Vault already operator ✓");
    if (onStep) onStep("Encrypting fund amount with Zama FHE…");
    var enc = await encrypt([{ value: base, type: "euint64" }], vaultAddress, w.address);
    var r = await waitTx("Fund vault (encrypted)", vault.fund(enc.encryptedValues[0], enc.inputProof), onStep);
    return { tx: r.tx.hash, amount: amount };
  }

  async function submitOnchain(vaultAddress, reportHash, severity, ask, onStep) {
    if (!isAddress(vaultAddress)) throw new Error("This project has no vault yet — the Project Owner must deploy it first.");
    var sev = Number(severity);
    if (!Number.isInteger(sev) || sev < 0 || sev > 4) throw new Error("Severity must be a tier from 0 to 4.");
    var askBase = amountToBaseUnits(ask);
    var w = await signer();
    var vault = vaultContract(vaultAddress, w.signer);
    if (onStep) onStep("Encrypting severity + ask with Zama FHE (ask never leaves this browser in plain text)…");
    var enc = await encrypt(
      [{ value: BigInt(sev), type: "euint8" }, { value: askBase, type: "euint64" }],
      vaultAddress, w.address);
    var deadline = Math.floor(Date.now() / 1000) + 30 * 86400;
    var r = await waitTx("Submit sealed report",
      vault.submitReport(reportHash, enc.encryptedValues[0], enc.inputProof,
        enc.encryptedValues[1], enc.inputProof, deadline), onStep);
    // Report id from the ReportSubmitted event.
    var id = null;
    r.receipt.logs.forEach(function (log) {
      try {
        var parsed = vault.interface.parseLog(log);
        if (parsed && parsed.name === "ReportSubmitted") id = Number(parsed.args[0]);
      } catch (e) { /* not our event */ }
    });
    if (id === null) throw new Error("Submitted, but the report id was not in the receipt. Tx: " + r.tx.hash);
    return { reportId: id, tx: r.tx.hash, researcher: w.address };
  }

  async function approveOnchain(vaultAddress, reportId, tier, onStep) {
    var t = Number(tier);
    if (!Number.isInteger(t) || t < 0 || t > 4) throw new Error("Pick a tier from 0 (reject) to 4 (critical).");
    var w = await signer();
    var vault = vaultContract(vaultAddress, w.signer);
    var triager = await vault.triager();
    if (triager.toLowerCase() !== w.address.toLowerCase()) {
      throw new Error("This wallet is not the vault Triager wallet (" + triager + "). Switch to the Triager wallet set at deploy.");
    }
    var existing = await vault.getReport(reportId);
    if (Number(existing[7]) === 2 || Number(existing[7]) === 3) {
      return { tx: null, tier: t, alreadyApproved: true };
    }
    if (Number(existing[7]) !== 1) {
      throw new Error("Report is " + STATUS[Number(existing[7])] + " on-chain, not Submitted — nothing to approve.");
    }
    if (onStep) onStep("Encrypting approved tier with Zama FHE (blind — the ask stays sealed)…");
    var enc = await encrypt([{ value: BigInt(t), type: "euint8" }], vaultAddress, w.address);
    var r = await waitTx("Approve blind (tier " + t + ")",
      vault.approve(reportId, enc.encryptedValues[0], enc.inputProof), onStep);
    return { tx: r.tx.hash, tier: t };
  }

  async function rejectOnchain(vaultAddress, reportId, onStep) {
    var w = await signer();
    var vault = vaultContract(vaultAddress, w.signer);
    var existing = await vault.getReport(reportId);
    if (Number(existing[7]) === 4) return { tx: null, alreadyRejected: true };
    if (Number(existing[7]) !== 1) {
      throw new Error("Report is " + STATUS[Number(existing[7])] + " on-chain, not Submitted — nothing to reject.");
    }
    var r = await waitTx("Reject report", vault.reject(reportId), onStep);
    return { tx: r.tx.hash };
  }

  async function claimOnchain(vaultAddress, reportId, onStep) {
    var w = await signer();
    var vault = vaultContract(vaultAddress, w.signer);
    var rep = await vault.getReport(reportId);
    if (rep[0].toLowerCase() !== w.address.toLowerCase()) {
      throw new Error("This wallet did not submit that report (" + rep[0] + "). Switch to the Hunter wallet that submitted it.");
    }
    // Idempotent retry: payout already sent exactly once on-chain.
    // Report success (no second tx) so the caller can re-run the web
    // status sync instead of stranding the report at "approved".
    if (Number(rep[7]) === 3) return { tx: null, alreadyClaimed: true };
    if (Number(rep[7]) !== 2) throw new Error("Report is " + STATUS[Number(rep[7])] + " on-chain, not Approved — nothing to claim yet.");
    var r = await waitTx("Claim payout (encrypted)", vault.claim(reportId), onStep);
    return { tx: r.tx.hash };
  }

  // Pause/unpause/refund are Project Owner (program wallet) actions.
  // Pause blocks submit+approve only; claim/reject/fund keep working and
  // report deadlines extend by the paused time, so pause cannot expire
  // a hunter. Refund drains the whole remaining confidential balance to
  // the program wallet and closes the vault permanently.
  async function programVault(vaultAddress) {
    if (!isAddress(vaultAddress)) throw new Error("This project has no vault yet — deploy it first.");
    var w = await signer();
    var vault = vaultContract(vaultAddress, w.signer);
    var program = await vault.program();
    if (program.toLowerCase() !== w.address.toLowerCase()) {
      throw new Error("This wallet is not the vault Project Owner wallet (" + program + "). Switch wallet first.");
    }
    return { w: w, vault: vault };
  }

  async function pauseVault(vaultAddress, onStep) {
    var p = await programVault(vaultAddress);
    if (await p.vault.refunded()) throw new Error("This vault was already refunded and is closed.");
    if (await p.vault.paused()) return { tx: null, alreadyPaused: true };
    var r = await waitTx("Pause vault (submit + approve on hold)", p.vault.pause(), onStep);
    return { tx: r.tx.hash, paused: true };
  }

  async function unpauseVault(vaultAddress, onStep) {
    var p = await programVault(vaultAddress);
    if (!(await p.vault.paused())) return { tx: null, alreadyUnpaused: true };
    var r = await waitTx("Unpause vault", p.vault.unpause(), onStep);
    return { tx: r.tx.hash, paused: false };
  }

  async function refundVault(vaultAddress, onStep) {
    var p = await programVault(vaultAddress);
    var state = refundState({
      paused: await p.vault.paused(), refunded: await p.vault.refunded(),
      pendingReportCount: Number(await p.vault.pendingReportCount()),
      approvedUnclaimedCount: Number(await p.vault.approvedUnclaimedCount()),
      refundUnlockAt: Number(await p.vault.refundUnlockAt())
    });
    if (!state.canRefund) throw new Error(state.reason);
    if (!(await p.vault.canRefund())) throw new Error("Refund is still locked on-chain. Refresh the vault status.");
    var r = await waitTx("Refund remaining vault balance (closes the vault)", p.vault.refund(), onStep);
    return { tx: r.tx.hash, refunded: true, refundReceiptHandle: await p.vault.refundReceipt() };
  }

  async function readVault(vaultAddress) {
    if (!isAddress(vaultAddress)) throw new Error("Invalid vault address.");
    var vault = vaultContract(vaultAddress, readProvider());
    var caps = [];
    for (var i = 0; i < 5; i++) caps.push(Number(await vault.severityCaps(i)) / 1e6);
    // Pause/refund fields exist only on the new template; legacy vaults
    // revert on these getters, so read them best-effort (null = legacy).
    async function tryRead(fn, conv) {
      try { var v = await fn(); return conv ? conv(v) : v; } catch (e) { return null; }
    }
    var paused = await tryRead(function () { return vault.paused(); });
    var refunded = await tryRead(function () { return vault.refunded(); });
    var pending = await tryRead(function () { return vault.pendingReportCount(); }, Number);
    var approved = await tryRead(function () { return vault.approvedUnclaimedCount(); }, Number);
    var unlock = await tryRead(function () { return vault.refundUnlockAt(); }, Number);
    return {
      vault: vaultAddress, token: await vault.token(), program: await vault.program(),
      triager: await vault.triager(), auditor: await vault.auditor(),
      caps: caps, nextReportId: Number(await vault.nextReportId()),
      paused: paused, refunded: refunded,
      pendingReportCount: pending, approvedUnclaimedCount: approved,
      latestReportDeadline: await tryRead(function () { return vault.latestReportDeadline(); }, Number),
      refundUnlockAt: unlock,
      canRefund: await tryRead(function () { return vault.canRefund(); }),
      refundState: paused === null ? null : refundState({
        paused: paused, refunded: refunded, pendingReportCount: pending,
        approvedUnclaimedCount: approved, refundUnlockAt: unlock
      })
    };
  }

  async function readReport(vaultAddress, reportId) {
    if (!isAddress(vaultAddress)) throw new Error("Invalid vault address.");
    var vault = vaultContract(vaultAddress, readProvider());
    var r = await vault.getReport(reportId);
    return {
      researcher: r[0], reportHash: r[1], deadline: Number(r[6]),
      status: STATUS[Number(r[7])] || String(r[7]),
      // Handles only — plaintext needs ACL decryption by an authorized wallet.
      entitlementHandle: r[4], receiptHandle: r[5]
    };
  }

  // Auditor decrypt: the connected wallet must BE the auditor set at
  // deploy. Decryption is an off-chain permit signature (EIP-712) plus a
  // relayer round-trip — no transaction, no gas. Only the entitlement
  // and receipt handles are requested; severity/ask/tier have no ACL
  // grant for the auditor and are never asked for here.
  async function decryptReceipt(vaultAddress, reportId, onStep) {
    if (!isAddress(vaultAddress)) throw new Error("Enter a valid vault address (0x…).");
    var id = Number(reportId);
    if (!Number.isInteger(id) || id < 0) throw new Error("Enter the on-chain report ID (0, 1, …).");
    var w = await signer();
    var v = await readVault(vaultAddress);
    if (!v.auditor || /^0x0+$/.test(v.auditor)) {
      throw new Error("This vault has no auditor set — nobody can decrypt receipts for it.");
    }
    if (v.auditor.toLowerCase() !== w.address.toLowerCase()) {
      throw new Error("Connected wallet " + w.address + " is not this vault's auditor (" +
        v.auditor + "). Switch to the auditor wallet set at deploy.");
    }
    var r = await readReport(vaultAddress, id);
    if (isZeroHandle(r.receiptHandle) && isZeroHandle(r.entitlementHandle)) {
      throw new Error("Report #" + id + " is " + r.status +
        " — no entitlement/receipt exists yet (decrypt opens after blind approve).");
    }
    if (onStep) onStep("Sign the decryption permit in your wallet (no transaction, no gas)…");
    var sdk = await getSdk(w.address);
    var inputs = [];
    if (!isZeroHandle(r.entitlementHandle))
      inputs.push({ encryptedValue: r.entitlementHandle, contractAddress: vaultAddress });
    if (!isZeroHandle(r.receiptHandle))
      inputs.push({ encryptedValue: r.receiptHandle, contractAddress: vaultAddress });
    var values;
    try {
      values = await sdk.decryption.decryptValues(inputs);
    } catch (e) {
      throw new Error("Decrypt failed — the auditor grant may not cover this report, " +
        "or the permit signature was rejected. " + friendlyError(e));
    }
    return {
      auditor: w.address, status: r.status, researcher: r.researcher,
      entitlement: isZeroHandle(r.entitlementHandle) ? null
        : formatBaseUnits(values[r.entitlementHandle]),
      receipt: isZeroHandle(r.receiptHandle) ? null
        : formatBaseUnits(values[r.receiptHandle])
    };
  }

  function reportHashFor(projectId, title, summary, wallet) {
    var E = ethersLib();
    return E.keccak256(E.toUtf8Bytes(
      "sealedscope:" + projectId + ":" + String(wallet || "").toLowerCase() +
      ":" + title + ":" + summary));
  }

  var api = {
    CHAIN_ID: CHAIN_ID, CUSDC: CUSDC, USDC: USDC, STATUS: STATUS,
    isAddress: isAddress, validateVaultRoles: validateVaultRoles, capsToBaseUnits: capsToBaseUnits,
    amountToBaseUnits: amountToBaseUnits, parseSealedRef: parseSealedRef,
    makeSealedRef: makeSealedRef, friendlyError: friendlyError,
    isZeroHandle: isZeroHandle, formatBaseUnits: formatBaseUnits,
    CLAIM_WINDOW_DAYS: CLAIM_WINDOW_DAYS, refundState: refundState,
    deployVault: deployVault, fundVault: fundVault, submitOnchain: submitOnchain,
    approveOnchain: approveOnchain, rejectOnchain: rejectOnchain,
    claimOnchain: claimOnchain, pauseVault: pauseVault, unpauseVault: unpauseVault,
    refundVault: refundVault, readVault: readVault, readReport: readReport,
    decryptReceipt: decryptReceipt,
    reportHashFor: reportHashFor
  };
  global.SealedScopeVault = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
