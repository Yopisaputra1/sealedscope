// Auditor page: public on-chain read of a vault + report receipt handle,
// plus receipt decryption with the granted auditor wallet (permit
// signature only, no transaction/gas). Amounts stay sealed for everyone
// else — only the auditor set at deploy holds the entitlement/receipt
// ACL grant (permanent, disclosed pre-submit).
(function () {
  "use strict";
  var btn = document.getElementById("audRead");
  var out = document.getElementById("audStatus");
  if (!btn || !out) return;
  btn.addEventListener("click", async function () {
    var V = window.SealedScopeVault;
    if (!V) { out.textContent = "Vault module failed to load — reload the page."; return; }
    var vault = document.getElementById("audVault").value.trim();
    var id = document.getElementById("audReportId").value.trim();
    if (!V.isAddress(vault)) { out.textContent = "Enter a valid vault address (0x…)."; return; }
    btn.disabled = true;
    out.textContent = "Reading BSC testnet…";
    try {
      var v = await V.readVault(vault);
      var text = "Vault caps " + v.caps.map(function(n){return Number(n).toLocaleString("en-US");}).join(" / ") + " · Project Owner " + v.program +
        " · Triager " + v.triager +
        (v.auditor && !/^0x0+$/.test(v.auditor)
          ? " · Auditor " + v.auditor + " (receipt-only decrypt)"
          : " · No auditor set") +
        " · Reports: " + v.nextReportId + ".";
      if (id !== "") {
        var r = await V.readReport(vault, Number(id));
        text += " Report #" + id + ": " + r.status + " · hunter " + r.researcher +
          " · receipt handle " + String(r.receiptHandle).slice(0, 18) +
          "… (amount sealed; granted auditor decrypts entitlement/receipt only).";
      }
      out.textContent = text;
    } catch (e) {
      out.textContent = "Read failed: " + V.friendlyError(e);
    } finally { btn.disabled = false; }
  });

  var decBtn = document.getElementById("audDecrypt");
  if (decBtn) decBtn.addEventListener("click", async function () {
    var V = window.SealedScopeVault;
    if (!V || !V.decryptReceipt) { out.textContent = "Vault module failed to load — reload the page."; return; }
    var vault = document.getElementById("audVault").value.trim();
    var id = document.getElementById("audReportId").value.trim();
    if (!V.isAddress(vault)) { out.textContent = "Enter a valid vault address (0x…) first."; return; }
    if (id === "") { out.textContent = "Enter the on-chain report ID to decrypt its receipt."; return; }
    decBtn.disabled = true;
    out.textContent = "Connecting auditor wallet…";
    try {
      var r = await V.decryptReceipt(vault, Number(id), function (t) { out.textContent = t; });
      out.textContent = "Report #" + id + " (" + r.status + ") · hunter " + r.researcher +
        (r.entitlement !== null ? " · entitlement " + r.entitlement + " mock cUSDT" : "") +
        (r.receipt !== null ? " · receipt (paid) " + r.receipt + " mock cUSDT" : " · not claimed yet") +
        ". Decrypted with auditor wallet " + r.auditor +
        " — severity, ask and tier stay sealed.";
    } catch (e) {
      out.textContent = V.friendlyError(e);
    } finally { decBtn.disabled = false; }
  });
})();
