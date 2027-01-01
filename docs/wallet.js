// SealedScope — Connect Wallet (BSC testnet, chain 97).
// Read-only connection: requests accounts + network switch only.
// Never sends a transaction and never asks for a signature automatically.
(function () {
  "use strict";
  var CHAIN_ID = 97;
  var CHAIN_HEX = "0x61";
  var CHAIN = {
    chainId: CHAIN_HEX,
    chainName: "BNB Smart Chain Testnet",
    nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
    rpcUrls: ["https://bsc-testnet-dataseed.bnbchain.org"],
    blockExplorerUrls: ["https://testnet.bscscan.com"]
  };

  var btn = document.getElementById("walletConnect");
  var discBtn = document.getElementById("walletDisconnect");
  var switchBtn = document.getElementById("walletSwitch");
  var statusEl = document.getElementById("walletStatus");
  var addrEl = document.getElementById("walletAddress");
  var netEl = document.getElementById("walletNetwork");
  var menuBtn = document.getElementById("sbProfileMenuWallet");
  var menuSwitch = document.getElementById("sbProfileMenuSwitch");
  var menuStatus = document.getElementById("sbProfileMenuWalletStatus");
  var menuConnected = false;
  if (!btn || !statusEl) return;

  var account = null;
  var chainId = null;
  // "Disconnect" is a local UI state: injected wallets have no standard
  // disconnect, so we forget the account here until Connect is clicked again.
  var disconnected = false;

  function provider() {
    return typeof window !== "undefined" ? window.ethereum : null;
  }
  function short(addr) {
    return addr && addr.length > 12 ? addr.slice(0, 6) + "…" + addr.slice(-4) : (addr || "—");
  }
  function netName(id) {
    if (id === CHAIN_ID) return "BNB Smart Chain Testnet (97)";
    if (id == null) return "—";
    return "Wrong network (chain " + id + ") — switch to BSC testnet (97)";
  }
  function render(msg) {
    var connected = !!account && !disconnected;
    btn.hidden = connected;
    if (discBtn) discBtn.hidden = !connected;
    if (switchBtn) switchBtn.hidden = !(connected && chainId !== CHAIN_ID);
    if (addrEl) { addrEl.textContent = connected ? short(account) : "Not connected"; addrEl.hidden = !connected; }
    var top = document.getElementById("walletTopbar");
    if (top && msg) top.title = msg;
    if (netEl) netEl.textContent = connected ? netName(chainId) : "BNB Smart Chain Testnet (97)";
    if (msg) statusEl.textContent = msg;
    // Mobile: wallet lives in the avatar menu, not the header.
    menuConnected = connected;
    if (menuBtn) menuBtn.textContent = connected
      ? "Disconnect wallet · " + short(account)
      : "Connect wallet (testnet)";
    if (menuSwitch) menuSwitch.hidden = !(connected && chainId !== CHAIN_ID);
    if (menuStatus) menuStatus.textContent = connected
      ? netName(chainId) + " · " + short(account)
      : "Wallet not connected — address only, no transaction, no signature.";
  }
  function closeMenu() {
    var m = document.getElementById("sbProfileMenu");
    if (m) m.hidden = true;
    var a = document.getElementById("sbAvatarBtn");
    if (a) a.setAttribute("aria-expanded", "false");
  }
  if (menuBtn) menuBtn.addEventListener("click", function () {
    closeMenu();
    if (menuConnected && discBtn) discBtn.click(); else btn.click();
  });
  if (menuSwitch) menuSwitch.addEventListener("click", function () {
    closeMenu();
    if (switchBtn) switchBtn.click();
  });

  async function refresh() {
    var eth = provider();
    if (!eth) { render("No injected wallet found. Install MetaMask (or another injected wallet), then reload."); return; }
    try {
      var accounts = await eth.request({ method: "eth_accounts" });
      var hex = await eth.request({ method: "eth_chainId" });
      chainId = parseInt(hex, 16);
      account = accounts && accounts[0] ? accounts[0] : null;
      render(account && !disconnected
        ? (chainId === CHAIN_ID ? "Connected to BSC testnet. No transaction or signature is sent automatically."
                                 : "Connected, but on the wrong network.")
        : "Not connected. Connecting only shares your address — no transaction, no signature.");
    } catch (e) {
      render("Could not read wallet state. Try Connect again.");
    }
  }

  async function switchChain() {
    var eth = provider();
    if (!eth) return;
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] });
    } catch (e) {
      if (e && e.code === 4902) {
        await eth.request({ method: "wallet_addEthereumChain", params: [CHAIN] });
      } else { throw e; }
    }
  }

  btn.addEventListener("click", async function () {
    var eth = provider();
    if (!eth) { render("No injected wallet found. Install MetaMask (or another injected wallet), then reload."); return; }
    disconnected = false;
    btn.disabled = true;
    render("Waiting for wallet approval…");
    try {
      var accounts = await eth.request({ method: "eth_requestAccounts" });
      account = accounts && accounts[0] ? accounts[0] : null;
      var hex = await eth.request({ method: "eth_chainId" });
      chainId = parseInt(hex, 16);
      if (chainId !== CHAIN_ID) {
        render("Switching to BSC testnet (97)…");
        await switchChain();
        hex = await eth.request({ method: "eth_chainId" });
        chainId = parseInt(hex, 16);
      }
      render(chainId === CHAIN_ID
        ? "Connected to BSC testnet. No transaction or signature is sent automatically."
        : "Connected, but still on the wrong network — use Switch network.");
    } catch (e) {
      render(e && e.code === 4001 ? "Connection rejected in wallet." : "Connection failed. Try again.");
    } finally { btn.disabled = false; }
  });

  if (switchBtn) switchBtn.addEventListener("click", async function () {
    try { await switchChain(); await refresh(); }
    catch (e) { render(e && e.code === 4001 ? "Network switch rejected in wallet." : "Network switch failed."); }
  });

  if (discBtn) discBtn.addEventListener("click", function () {
    disconnected = true;
    render("Disconnected here. Your wallet still lists this site until you revoke it in the wallet.");
  });

  var eth = provider();
  if (eth && eth.on) {
    eth.on("accountsChanged", function (accounts) {
      account = accounts && accounts[0] ? accounts[0] : null;
      if (!account) disconnected = false;
      refresh();
    });
    eth.on("chainChanged", function () { refresh(); });
  }
  refresh();
})();
