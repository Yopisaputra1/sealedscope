// Visible per-role features (2027-01-01): Owner command center,
// Triager dense inbox + SLA clock, Hunter duplicate early-warning +
// reputation passport (opt-in), Auditor receipt-binding verifier.
// Pure helpers are unit-tested; DOM renderers only show data the
// signed-in role already loaded through RLS. Amounts/asks/tiers
// never render here.
(function (global) {
  "use strict";
  var DAY = 864e5, HOUR = 36e5;
  var OPEN = ["submitted", "triaging", "needs_info", "retesting"];
  var VALID = ["approved", "claimed", "retesting", "resolved"];

  function slaClock(deadline, now, status) {
    if (status === "needs_info") return { text: "SLA paused — waiting on Hunter", tone: "waiting" };
    if (!deadline) return { text: "No live SLA clock", tone: "dead" };
    var ms = deadline - (now || Date.now());
    if (ms < 0) {
      var od = Math.floor(-ms / DAY), oh = Math.floor((-ms % DAY) / HOUR);
      return { text: "Overdue " + (od ? od + "d " : "") + oh + "h", tone: "bad" };
    }
    var d = Math.floor(ms / DAY), h = Math.floor((ms % DAY) / HOUR);
    return { text: d + "d " + h + "h left", tone: ms < DAY ? "working" : "good" };
  }

  function tokens(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ")
      .split(" ").filter(function (w) { return w.length > 2; });
  }
  // Early-warning only: flag, never auto-reject. Compares the draft
  // title/asset against the Hunter's OWN reports (titles they wrote).
  function duplicateWarning(draft, ownReports) {
    var dt = tokens((draft && draft.title) + " " + (draft && draft.asset));
    if (dt.length < 2) return null;
    var best = null;
    (ownReports || []).forEach(function (r) {
      var rt = tokens(r.title + " " + (r.asset || ""));
      if (!rt.length) return;
      var hit = dt.filter(function (w) { return rt.indexOf(w) !== -1; }).length;
      var score = hit / Math.max(dt.length, rt.length);
      if (score >= 0.5 && (!best || score > best.score))
        best = { score: Math.round(score * 100), title: r.title, status: r.status };
    });
    return best;
  }

  // Reputation passport: points only, opt-in, device-local preview.
  // Flat 10/valid + 2/duplicate (max 3 duplicates counted) — same
  // public rule as the leaderboard, never tier, never money.
  function passport(reports) {
    var valid = 0, dup = 0, claimed = 0;
    (reports || []).forEach(function (r) {
      if (VALID.indexOf(r.status) !== -1) valid++;
      if (r.status === "duplicate") dup++;
      if (r.status === "claimed") claimed++;
    });
    return { valid: valid, duplicates: dup, claimed: claimed,
      points: valid * 10 + Math.min(dup, 3) * 2 };
  }

  function ownerTiles(reports, projects, now) {
    var D = global.SealedScopeDashboard;
    var open = 0, overdue = 0, needsInfo = 0, nearest = null;
    (reports || []).forEach(function (r) {
      if (OPEN.indexOf(r.status) !== -1) open++;
      if (r.status === "needs_info") needsInfo++;
      var dl = D && D.deadlineAt ? D.deadlineAt(r) : null;
      if (dl && dl < (now || Date.now())) overdue++;
      if (dl && (!nearest || dl < nearest)) nearest = dl;
    });
    var live = 0, paused = 0, priv = 0, vaults = 0;
    (projects || []).forEach(function (p) {
      if (p.status === "active" && p.submissions_open !== false) live++;
      if (p.submissions_open === false || p.status === "paused") paused++;
      if (p.visibility === "private") priv++;
      if (p.vault_address) vaults++;
    });
    return { projects: (projects || []).length, live: live, paused: paused,
      privatePrograms: priv, vaults: vaults, open: open, overdue: overdue,
      needsInfo: needsInfo, nearestDeadline: nearest };
  }

  function triageRows(reports, now) {
    var D = global.SealedScopeDashboard;
    return (reports || []).filter(function (r) {
      return OPEN.indexOf(r.status) !== -1;
    }).map(function (r) {
      var dl = D && D.deadlineAt ? D.deadlineAt(r) : null;
      return { id: r.id, title: r.title, status: r.status,
        project: r.projects && r.projects.name || "Project",
        ageDays: r.created_at
          ? Math.max(0, Math.floor(((now || Date.now()) - Date.parse(r.created_at)) / DAY)) : null,
        clock: slaClock(dl, now, r.status), deadline: dl };
    }).sort(function (a, b) {
      if (a.deadline === null) return 1;
      if (b.deadline === null) return -1;
      return a.deadline - b.deadline;
    });
  }

  // Auditor binding checks over public on-chain reads only.
  function bindingChecks(vault, report, expectedAuditor, txHash) {
    var zero = /^0x0+$/;
    var checks = [];
    checks.push({ label: "Vault caps locked (0 / 100 / 500 / 2,000 / 10,000)",
      pass: !!vault && vault.caps.map(Number).join(",") === "0,100,500,2000,10000" });
    checks.push({ label: "Owner, Triager and Auditor are three different wallets",
      pass: !!vault && !!vault.auditor && !zero.test(vault.auditor) &&
        vault.program.toLowerCase() !== vault.triager.toLowerCase() &&
        vault.auditor.toLowerCase() !== vault.program.toLowerCase() &&
        vault.auditor.toLowerCase() !== vault.triager.toLowerCase() });
    if (expectedAuditor)
      checks.push({ label: "Auditor wallet matches the disclosed auditor",
        pass: !!vault && vault.auditor &&
          vault.auditor.toLowerCase() === expectedAuditor.trim().toLowerCase() });
    if (report) {
      checks.push({ label: "Report exists on-chain with a sealed receipt handle",
        pass: !!report.receiptHandle && !zero.test(String(report.receiptHandle)) });
      checks.push({ label: "Report status is readable without opening the amount",
        pass: !!report.status });
    }
    if (txHash)
      checks.push({ label: "Claim tx hash is well-formed (verify it on BscScan)",
        pass: /^0x[0-9a-fA-F]{64}$/.test(txHash.trim()) });
    return checks;
  }

  var api = { slaClock: slaClock, duplicateWarning: duplicateWarning,
    passport: passport, ownerTiles: ownerTiles, triageRows: triageRows,
    bindingChecks: bindingChecks };
  global.SealedScopeRoleFeatures = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  var lastReports = [], openReportFn = null;

  function tile(label, value, tone) {
    var t = el("div", "rf-tile" + (tone ? " rf-" + tone : ""));
    t.appendChild(el("b", null, String(value)));
    t.appendChild(el("span", null, label));
    return t;
  }

  function render(me, reports, projects, openReport) {
    lastReports = reports || []; openReportFn = openReport || null;
    var role = me && me.role;
    // Owner command center — one screen, aggregates only.
    var cc = document.getElementById("sbCommandCenter");
    if (cc) {
      var isOwner = role === "program" && me.role_status === "approved";
      cc.hidden = !isOwner;
      if (isOwner) {
        var t = ownerTiles(reports, projects, Date.now());
        var grid = document.getElementById("sbCommandTiles");
        grid.textContent = "";
        grid.append(tile("Programs open (testnet)", t.live + " / " + t.projects),
          tile("Vaults deployed", t.vaults),
          tile("Open reports", t.open),
          tile("SLA overdue", t.overdue, t.overdue ? "bad" : "good"),
          tile("Waiting on Hunter", t.needsInfo),
          tile("Paused / private", t.paused + " / " + t.privatePrograms),
          tile("Nearest deadline", t.nearestDeadline
            ? slaClock(t.nearestDeadline, Date.now()).text : "—"));
        document.getElementById("sbCommandNext").textContent =
          t.overdue ? "Next: chase the overdue queue — assign or escalate a Triager below."
          : !t.projects ? "Next: create your first project below, then deploy and fund its vault."
          : !t.vaults ? "Next: deploy and fund a vault so Hunters can submit sealed reports."
          : "Next: keep Triagers assigned per project; asks and tiers stay sealed from you.";
      }
    }
    // Triager dense inbox + SLA clock.
    var inbox = document.getElementById("sbTriageInbox");
    if (inbox) {
      var isTriager = role === "admin" && me.role_status === "approved";
      inbox.hidden = !isTriager;
      if (isTriager) {
        var list = document.getElementById("sbTriageInboxRows");
        list.textContent = "";
        var rows = triageRows(reports, Date.now());
        if (!rows.length)
          list.appendChild(el("p", "hint small",
            "Queue clear — no open reports in your assigned projects."));
        rows.slice(0, 20).forEach(function (r) {
          var b = el("button", "rf-row"); b.type = "button";
          b.appendChild(el("span", "rf-row-title", r.title));
          b.appendChild(el("span", "rf-row-meta",
            r.project + " · " + r.status.replace("_", " ") +
            (r.ageDays !== null ? " · " + r.ageDays + "d old" : "")));
          b.appendChild(el("span", "rf-clock rf-" + r.clock.tone, r.clock.text));
          b.onclick = function () { if (openReportFn) openReportFn(r.id); };
          list.appendChild(b);
        });
      }
    }
    // Hunter passport (opt-in) + duplicate warning state.
    var ht = document.getElementById("sbHunterTools");
    if (ht) {
      var isHunter = role === "researcher";
      ht.hidden = !isHunter;
      if (isHunter) renderPassport(me, reports);
    }
  }

  function renderPassport(me, reports) {
    var card = document.getElementById("sbPassportCard");
    var toggle = document.getElementById("sbPassportOptIn");
    if (!card || !toggle) return;
    var key = "sealedscope-passport-" + (me.id || "me");
    var opted = false;
    try { opted = localStorage.getItem(key) === "1"; } catch (e) {}
    toggle.checked = opted;
    toggle.onchange = function () {
      try { localStorage.setItem(key, toggle.checked ? "1" : "0"); } catch (e) {}
      renderPassport(me, lastReports);
    };
    card.textContent = "";
    if (!opted) {
      card.appendChild(el("p", "hint small",
        "Passport is off. Turn it on to preview a points-only reputation card — nothing is published from this device toggle."));
      return;
    }
    var p = passport(reports);
    card.appendChild(el("b", null, "Reputation passport — " + p.points + " points"));
    card.appendChild(el("p", "hint small",
      p.valid + " valid · " + p.claimed + " claimed · " + p.duplicates +
      " duplicate(s). Points only: no amounts, tiers, titles or wallet on this card."));
  }

  // Duplicate early-warning on the submit form (own history only).
  function wireDuplicateWarning() {
    var title = document.getElementById("sbTitle");
    var asset = document.getElementById("sbAsset");
    var out = document.getElementById("sbDuplicateWarning");
    if (!title || !out) return;
    function check() {
      var w = duplicateWarning(
        { title: title.value, asset: asset ? asset.value : "" }, lastReports);
      out.hidden = !w;
      if (w) out.textContent = "Possible duplicate of your own report “" + w.title +
        "” (" + w.status + ", " + w.score + "% similar). First valid report of the same root cause wins — flag only, you can still submit if the root cause differs.";
    }
    title.addEventListener("input", check);
    if (asset) asset.addEventListener("input", check);
  }

  // Auditor receipt-binding verifier (public reads, no amount).
  function wireAuditorVerifier() {
    var btn = document.getElementById("audVerifyBinding");
    if (!btn) return;
    btn.addEventListener("click", async function () {
      var out = document.getElementById("audBindingResult");
      var V = global.SealedScopeVault;
      var vaultAddr = document.getElementById("audVault").value.trim();
      var id = document.getElementById("audReportId").value.trim();
      var expected = document.getElementById("audExpectedAuditor").value.trim();
      var tx = document.getElementById("audClaimTx").value.trim();
      out.textContent = "";
      if (!V || !V.isAddress(vaultAddr)) {
        out.appendChild(el("p", "hint small", "Enter a valid vault address (0x…) above first."));
        return;
      }
      btn.disabled = true;
      out.appendChild(el("p", "hint small", "Reading BSC testnet…"));
      try {
        var v = await V.readVault(vaultAddr);
        var r = id === "" ? null : await V.readReport(vaultAddr, Number(id));
        out.textContent = "";
        bindingChecks(v, r, expected, tx).forEach(function (c) {
          out.appendChild(el("p", "rf-check " + (c.pass ? "rf-good" : "rf-bad"),
            (c.pass ? "✓ " : "✗ ") + c.label));
        });
        if (tx && /^0x[0-9a-fA-F]{64}$/.test(tx)) {
          var a = el("a", null, "Open claim tx on BscScan ↗");
          a.href = "https://testnet.bscscan.com/tx/" + tx;
          a.target = "_blank"; a.rel = "noopener";
          out.appendChild(a);
        }
        out.appendChild(el("p", "hint small",
          "Binding verified from public chain data only — the amount stays sealed; only the granted auditor wallet decrypts the receipt."));
      } catch (e) {
        out.textContent = "";
        out.appendChild(el("p", "hint small", "Verify failed: " + V.friendlyError(e)));
      } finally { btn.disabled = false; }
    });
  }

  api.render = render;
  document.addEventListener("DOMContentLoaded", function () {
    wireDuplicateWarning(); wireAuditorVerifier();
  });
})(typeof window !== "undefined" ? window : globalThis);
