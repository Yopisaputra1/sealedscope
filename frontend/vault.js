// SealedScope on-chain actions (BSC testnet chain 97, Zama FHE, mock token).
// Every transaction is signed by the user's own injected wallet after an
// explicit click — no server key, no automatic signing, no custody.
// Flow: Program deploys a locked-template vault per project -> funds it
// with cUSDCMock -> Researcher submits sealed severity+ask -> Admin/Triager
// approves a tier blind -> Researcher claims once -> Auditor reads receipt.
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
  function capsToBaseUnits(caps) {
    if (!Array.isArray(caps) || caps.length !== 5) throw new Error("Tier caps need exactly 5 numbers.");
    return caps.map(function (c) {
      var n = Number(c);
      if (!Number.isFinite(n) || n < 0) throw new Error("Tier caps must be numbers >= 0.");
      return BigInt(Math.round(n * 1e6)); // cUSDCMock has 6 decimals
    });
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
  function friendlyError(e) {
    if (!e) return "Unknown error.";
    if (e.code === 4001 || e.code === "ACTION_REJECTED") return "Rejected in wallet — nothing was sent.";
    var msg = String(e.shortMessage || e.reason || e.message || e);
    if (/insufficient funds/i.test(msg)) return "Not enough tBNB for gas. Get free BSC testnet tBNB from a faucet, then retry.";
    if (/NotProgram/.test(msg)) return "This wallet is not the vault Program wallet. Switch to the wallet that deployed the vault.";
    if (/NotTriager/.test(msg)) return "This wallet is not the vault Triager wallet. Switch to the Admin wallet set at deploy.";
    if (/NotResearcher/.test(msg)) return "This wallet did not submit that report. Switch to the Researcher wallet that submitted it.";
    if (/BadStatus/.test(msg)) return "Wrong on-chain status for this step (already approved/claimed/rejected?). Refresh the on-chain status.";
    if (/Expired/.test(msg)) return "Report deadline passed on-chain.";
    if (/ReportHashReplay/.test(msg)) return "That exact report was already submitted on-chain (replay guard). Change the title/summary and retry.";
    if (/ZeroAddress/.test(msg)) return "A required wallet address is empty or invalid.";
    if (/network|chain/i.test(msg) && /mismatch|wrong|97/i.test(msg)) return "Wrong network — switch the wallet to BSC testnet (97).";
    return msg.length > 240 ? msg.slice(0, 240) + "…" : msg;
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

  // FHE encryption via the Zama SDK (browser build, loaded on demand).
  var sdkPromise = null;
  async function encrypt(values, contractAddress, userAddress) {
    if (!sdkPromise) {
      sdkPromise = (async function () {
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
      })().catch(function (e) { sdkPromise = null; throw new Error("Zama FHE SDK failed to load: " + friendlyError(e)); });
    }
    var sdk = await sdkPromise;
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
    if (!isAddress(opts.triager)) throw new Error("Triager/Admin wallet address is invalid (0x…).");
    var auditor = opts.auditor && isAddress(opts.auditor) ? opts.auditor
      : "0x0000000000000000000000000000000000000000";
    var caps = capsToBaseUnits(opts.caps);
    var w = await signer();
    var art = global.SEALEDSCOPE_VAULT;
    if (!art) throw new Error("Vault template failed to load. Reload the page.");
    var factory = new (ethersLib().ContractFactory)(art.abi, art.bytecode, w.signer);
    if (onStep) onStep("Deploy vault: confirm in your wallet… (Program = " + w.address + ")");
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
      throw new Error("This wallet is not the vault Program wallet (" + program + "). Switch wallet to fund.");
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
    if (!isAddress(vaultAddress)) throw new Error("This project has no vault yet — the Program must deploy it first.");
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
      throw new Error("This wallet is not the vault Triager wallet (" + triager + "). Switch to the Admin wallet set at deploy.");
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
    var r = await waitTx("Reject report", vault.reject(reportId), onStep);
    return { tx: r.tx.hash };
  }

  async function claimOnchain(vaultAddress, reportId, onStep) {
    var w = await signer();
    var vault = vaultContract(vaultAddress, w.signer);
    var rep = await vault.getReport(reportId);
    if (rep[0].toLowerCase() !== w.address.toLowerCase()) {
      throw new Error("This wallet did not submit that report (" + rep[0] + "). Switch to the Researcher wallet that submitted it.");
    }
    if (Number(rep[7]) !== 2) throw new Error("Report is " + STATUS[Number(rep[7])] + " on-chain, not Approved — nothing to claim yet.");
    var r = await waitTx("Claim payout (encrypted)", vault.claim(reportId), onStep);
    return { tx: r.tx.hash };
  }

  async function readVault(vaultAddress) {
    if (!isAddress(vaultAddress)) throw new Error("Invalid vault address.");
    var vault = vaultContract(vaultAddress, readProvider());
    var caps = [];
    for (var i = 0; i < 5; i++) caps.push(Number(await vault.severityCaps(i)) / 1e6);
    return {
      vault: vaultAddress, token: await vault.token(), program: await vault.program(),
      triager: await vault.triager(), auditor: await vault.auditor(),
      caps: caps, nextReportId: Number(await vault.nextReportId())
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

  function reportHashFor(projectId, title, summary, wallet) {
    var E = ethersLib();
    return E.keccak256(E.toUtf8Bytes(
      "sealedscope:" + projectId + ":" + String(wallet || "").toLowerCase() +
      ":" + title + ":" + summary));
  }

  var api = {
    CHAIN_ID: CHAIN_ID, CUSDC: CUSDC, USDC: USDC, STATUS: STATUS,
    isAddress: isAddress, capsToBaseUnits: capsToBaseUnits,
    amountToBaseUnits: amountToBaseUnits, parseSealedRef: parseSealedRef,
    makeSealedRef: makeSealedRef, friendlyError: friendlyError,
    deployVault: deployVault, fundVault: fundVault, submitOnchain: submitOnchain,
    approveOnchain: approveOnchain, rejectOnchain: rejectOnchain,
    claimOnchain: claimOnchain, readVault: readVault, readReport: readReport,
    reportHashFor: reportHashFor
  };
  global.SealedScopeVault = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
