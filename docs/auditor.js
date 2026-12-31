// Auditor page: public on-chain read of a vault + report receipt handle.
// Amounts stay sealed — only a granted auditor wallet can decrypt the
// entitlement/receipt (ACL set at deploy, permanent). This panel never
// asks for a signature; it reads BSC testnet RPC only.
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
      var text = "Vault caps " + v.caps.join("/") + " · Program " + v.program +
        " · Triager " + v.triager +
        (v.auditor && !/^0x0+$/.test(v.auditor)
          ? " · Auditor " + v.auditor + " (receipt-only decrypt)"
          : " · No auditor set") +
        " · Reports: " + v.nextReportId + ".";
      if (id !== "") {
        var r = await V.readReport(vault, Number(id));
        text += " Report #" + id + ": " + r.status + " · researcher " + r.researcher +
          " · receipt handle " + String(r.receiptHandle).slice(0, 18) +
          "… (amount sealed; granted auditor decrypts entitlement/receipt only).";
      }
      out.textContent = text;
    } catch (e) {
      out.textContent = "Read failed: " + V.friendlyError(e);
    } finally { btn.disabled = false; }
  });
})();
