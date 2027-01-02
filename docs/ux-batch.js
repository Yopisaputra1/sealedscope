// SealedScope UX batch (2027-01-01, pruned clean12): sealed-ask
// visual + report quality meter only — the who-sees-what matrix
// and trust timeline renders had no browser caller and are gone
// (the static matrix in index.html is the one copy).
// Presentation only — no gating, no amounts
// beyond public caps and the Hunter's own simulator ask (Hunter view
// only; other roles get a sealed placeholder with no ask-derived
// width or number). Pure helpers shared with tests.
(function (global) {
  "use strict";
  var CAPS = [0, 100, 500, 2000, 10000];
  var TIER_NAMES = ["Reject", "Low", "Medium", "High", "Critical"];

  // Quality meter from the triage-intel checklist counts. Ask and
  // severity are never inputs — quality is about readable proof only.
  function qualityMeter(quality) {
    var done = quality && quality.done || 0;
    var total = quality && quality.total || 0;
    var pct = total ? Math.round(done / total * 100) : 0;
    var missing = quality && quality.items
      ? quality.items.filter(function (i) { return !i.ok; }).map(function (i) { return i.label; })
      : [];
    return { done: done, total: total, pct: pct,
      band: pct >= 100 ? "Ready" : pct >= 67 ? "Almost there" : pct >= 34 ? "Getting there" : "Keep going",
      next: missing[0] || null, missing: missing };
  }

  // Sealed-ask visual data. Hunter view: own ask vs public caps.
  // Any other role: ask is null and bars carry no ask-derived size.
  function sealedAskVisual(role, ask, caps) {
    caps = Array.isArray(caps) && caps.length ? caps : CAPS;
    var own = role === "researcher" && isFinite(+ask) && +ask > 0 ? +ask : null;
    var max = Math.max.apply(null, caps.concat(own || 0, 1));
    return {
      sealed: own === null,
      ask: own,
      rows: caps.map(function (cap, i) {
        return { tier: TIER_NAMES[i] || ("Tier " + i), cap: cap,
          capPct: Math.round(cap / max * 100),
          payout: own === null ? null : Math.min(own, cap),
          payoutPct: own === null ? null : Math.round(Math.min(own, cap) / max * 100) };
      }),
    };
  }

  // Same number/date voice as dashboard.js: thousands separators,
  // "1 Jan 2027" — never ISO or locale-ambiguous dates in the UI.
  function fmtNum(n) {
    var v = Number(n);
    return isFinite(v) ? v.toLocaleString("en-US") : "—";
  }
  function fmtDate(v) {
    var d = v ? new Date(v) : null;
    return d && !isNaN(d)
      ? d.toLocaleDateString("en-GB",
          { day: "numeric", month: "short", year: "numeric" })
      : null;
  }
  var api = { CAPS: CAPS, qualityMeter: qualityMeter,
    fmtNum: fmtNum, fmtDate: fmtDate,
    sealedAskVisual: sealedAskVisual };
  global.SealedScopeUx = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  if (!global.document) return;
  var doc = global.document;
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ---- sealed-ask visual (simulator + rewards tab) ----
  api.renderSealedVisual = function (mount, role, ask, caps) {
    if (!mount) return;
    var v = sealedAskVisual(role, ask, caps);
    mount.textContent = "";
    mount.appendChild(el("h4", null, v.sealed
      ? "Sealed ask — you cannot see it"
      : "Your sealed ask vs public caps"));
    if (v.sealed) mount.appendChild(el("p", "hint small",
      "The ask and severity are FHE-sealed. Bars below are public caps only — nothing here is sized by the ask."));
    else mount.appendChild(el("p", "hint small",
      "Only you see your ask (" + fmtNum(v.ask) + "). Payout per tier = min(ask, cap), claimed once."));
    v.rows.slice(1).forEach(function (r) {
      var row = el("div", "sealed-row");
      row.appendChild(el("span", "sealed-tier", r.tier + " ≤ " + fmtNum(r.cap)));
      var bar = el("span", "sealed-bar");
      var capFill = el("span", "sealed-cap-fill");
      capFill.style.width = Math.max(r.capPct, 2) + "%";
      bar.appendChild(capFill);
      if (!v.sealed) {
        var pay = el("span", "sealed-pay-fill");
        pay.style.width = Math.max(r.payoutPct, 1) + "%";
        bar.appendChild(pay);
      }
      row.appendChild(bar);
      row.appendChild(el("b", "sealed-pay",
        v.sealed ? "sealed" : "pays " + fmtNum(r.payout)));
      mount.appendChild(row);
    });
  };

  // ---- report quality meter ----
  api.renderQualityMeter = function (mount, quality) {
    if (!mount) return;
    var m = qualityMeter(quality);
    mount.textContent = "";
    var head = el("div", "quality-head");
    head.append(el("b", null, "Report quality " + m.done + "/" + m.total),
      el("span", null, m.band + " · " + m.pct + "%"));
    var bar = el("div", "quality-bar");
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuenow", String(m.pct));
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-label", "Report quality");
    var fill = el("span", "quality-fill");
    fill.style.width = m.pct + "%";
    bar.appendChild(fill);
    mount.append(head, bar);
    if (m.next) mount.appendChild(el("p", "hint small", "Next: " + m.next));
    var ul = el("ul", "quality-items");
    (quality && quality.items || []).forEach(function (i) {
      ul.appendChild(el("li", i.ok ? "ok" : "todo", (i.ok ? "✓ " : "○ ") + i.label));
    });
    mount.appendChild(ul);
  };

})(typeof window !== "undefined" ? window : globalThis);
