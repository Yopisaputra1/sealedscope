// SealedScope UX batch (2027-01-01): onboarding wizard per role,
// sealed-ask visual, who-sees-what matrix, report quality meter,
// project trust timeline. Presentation only — no gating, no amounts
// beyond public caps and the Hunter's own simulator ask (Hunter view
// only; other roles get a sealed placeholder with no ask-derived
// width or number). Pure helpers shared with tests.
(function (global) {
  "use strict";
  var CAPS = [0, 100, 500, 2000, 10000];
  var TIER_NAMES = ["Reject", "Low", "Medium", "High", "Critical"];

  var ONBOARDING = {
    program: { label: "Project Owner", steps: [
      { title: "Create account, verify email", body: "Pick Project Owner on Create account. An already-approved Project Owner approves you before listing opens.", cta: "Create account", href: "#/signup" },
      { title: "Write scope + caps first", body: "Scope, out-of-scope, safe harbor, SLA and tier caps are your public promise. Caps lock when the vault is bound — no bait-and-switch later.", cta: "See open projects", href: "#/projects" },
      { title: "Deploy + fund your vault", body: "Your own wallet deploys the locked template on BSC testnet and funds it. No server key ever signs for you.", cta: "How it works", href: "#/how" },
      { title: "Approve + assign Triagers", body: "You choose who triages each project. You never approve reports and never see an ask — that separation is the product.", cta: "Who sees what", href: "#/how" },
    ]},
    admin: { label: "Triager", steps: [
      { title: "Create account, verify email", body: "Pick Triager on Create account. A Project Owner approves you, then assigns you per project — unassigned projects stay closed to you.", cta: "Create account", href: "#/signup" },
      { title: "Work your queue, overdue first", body: "Judge impact, scope and proof. Every decision needs a written reason; duplicates point at the first valid report.", cta: "How it works", href: "#/how" },
      { title: "Approve blind", body: "You pick the tier without seeing severity or ask. The contract pays min(ask, cap) once — you cannot shade the tier against a number you cannot read.", cta: "Try the simulator", href: "#/how" },
    ]},
    researcher: { label: "Hunter", steps: [
      { title: "Browse first, no account needed", body: "Open a project and read scope, out-of-scope, caps, SLA and the disclosed Auditor before testing anything.", cta: "Browse opportunities", href: "#/projects" },
      { title: "Create account, verify email", body: "Pick Hunter on Create account; access starts after email verification. Connect a BSC testnet wallet when you submit.", cta: "Create account", href: "#/signup" },
      { title: "Submit sealed from the project page", body: "Severity + ask are FHE-sealed on-chain. Never write the ask in report text or chat — those are readable, access-controlled plaintext.", cta: "How it works", href: "#/how" },
      { title: "Claim once", body: "After blind approval you claim min(ask, cap) once from your wallet. Only you (and a disclosed Auditor, receipt-only) can read the receipt.", cta: "Leaderboard", href: "#/leaderboard" },
    ]},
    auditor: { label: "Auditor", steps: [
      { title: "No account — wallet only", body: "The Auditor wallet is set by the Project Owner at deploy and disclosed on the project before anyone submits.", cta: "Auditor page", href: "#/auditor" },
      { title: "Receipt-only decrypt", body: "A granted Auditor decrypts entitlement/receipt only. Severity, ask and tier stay sealed; FHE grants are permanent.", cta: "Who sees what", href: "#/how" },
    ]},
  };

  // Generic matrix: no amounts, no report titles, assignment-scoped.
  var WHO_SEES_WHAT = [
    ["Project Owner", "Own projects, status, SLA", "Reports in own projects", "Sealed", "Sealed", "Sealed"],
    ["Triager (assigned)", "Assigned projects", "Assigned reports + chat", "Sealed", "Assigns it, encrypted", "Sealed"],
    ["Hunter", "Public projects", "Own reports only", "Own only", "Sealed — status only", "Own receipt only"],
    ["Auditor (disclosed)", "Public projects", "No", "Sealed", "Sealed", "Receipt only, if granted"],
    ["Public", "Scope, caps, rules", "No", "Sealed", "Sealed", "Sealed — status only"],
  ];
  var MATRIX_HEAD = ["Role", "Project info", "Report & chat", "Ask / severity", "Tier", "Claim amount"];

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
  // Trust timeline from public project fields only: no report counts,
  // no amounts, no wallet linkage beyond the disclosed vault/auditor.
  function trustTimeline(pr) {
    pr = pr || {};
    var caps = Array.isArray(pr.tier_caps) ? pr.tier_caps : [];
    var events = [];
    events.push({ label: "Project listed", detail: fmtDate(pr.created_at) || "date not disclosed",
      state: pr.created_at ? "done" : "unknown" });
    events.push({ label: "Scope + caps published",
      detail: caps.length ? "caps " + caps.map(fmtNum).join(" / ") + " (public ceilings)" : "caps not disclosed",
      state: caps.length ? "done" : "unknown" });
    events.push({ label: "Vault deployed",
      detail: pr.vault_address ? "BSC testnet · " + String(pr.vault_address).slice(0, 6) + "…" + String(pr.vault_address).slice(-4) : "not deployed yet",
      state: pr.vault_address ? "done" : "pending" });
    events.push({ label: "Auditor disclosed",
      detail: pr.auditor_address ? "receipt-only decrypt, disclosed pre-submit" : "no auditor disclosed",
      state: pr.auditor_address ? "done" : "unknown" });
    var open = pr.status === "active" && pr.submissions_open !== false;
    events.push({ label: open ? "Submissions open" : "Submissions not open",
      detail: (pr.visibility === "private" ? "private, invite-only" : "public") +
        (pr.sla_days ? " · triage SLA " + pr.sla_days + " days" : ""),
      state: open ? "done" : "pending" });
    if (fmtDate(pr.updated_at) && fmtDate(pr.updated_at) !== fmtDate(pr.created_at))
      events.push({ label: "Last updated", detail: fmtDate(pr.updated_at), state: "done" });
    return events;
  }

  var api = { CAPS: CAPS, ONBOARDING: ONBOARDING, WHO_SEES_WHAT: WHO_SEES_WHAT,
    MATRIX_HEAD: MATRIX_HEAD, qualityMeter: qualityMeter,
    fmtNum: fmtNum, fmtDate: fmtDate,
    sealedAskVisual: sealedAskVisual, trustTimeline: trustTimeline };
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

  // ---- who-sees-what matrix (DOM builder, textContent only) ----
  api.renderMatrix = function (mount) {
    if (!mount) return;
    mount.textContent = "";
    var wrap = el("div", "matrix-wrap");
    var table = el("table", "matrix");
    var head = el("tr");
    MATRIX_HEAD.forEach(function (h) { head.appendChild(el("th", null, h)); });
    table.appendChild(head);
    WHO_SEES_WHAT.forEach(function (row) {
      var tr = el("tr");
      row.forEach(function (cell, i) {
        var td = el("td");
        if (i === 0) td.appendChild(el("b", null, cell)); else td.textContent = cell;
        tr.appendChild(td);
      });
      table.appendChild(tr);
    });
    wrap.appendChild(table);
    mount.append(wrap, el("p", "note",
      "Triager access is assignment-scoped. Report text/chat are access-controlled plaintext in the database, not end-to-end encrypted — amounts and severity stay FHE-sealed on-chain."));
  };

  // ---- trust timeline ----
  api.renderTrustTimeline = function (mount, pr) {
    if (!mount) return;
    mount.textContent = "";
    mount.appendChild(el("h3", null, "Trust timeline"));
    var ol = el("ol", "trust-timeline");
    trustTimeline(pr).forEach(function (ev) {
      var li = el("li", "trust-" + ev.state);
      li.append(el("b", null, ev.label), el("span", null, ev.detail));
      ol.appendChild(li);
    });
    mount.append(ol, el("p", "hint small",
      "Public facts only — no report counts, no amounts. Caps lock when the vault is bound."));
  };

  // ---- sealed-ask visual (simulator + rewards tab) ----
  api.renderSealedVisual = function (mount, role, ask, caps) {
    if (!mount) return;
    var v = sealedAskVisual(role, ask, caps);
    mount.textContent = "";
    mount.appendChild(el("h4", null, v.sealed
      ? "Sealed ask — you cannot see it"
      : "Your sealed ask vs public caps"));
    if (v.sealed) mount.appendChild(el("p", "hint small",
      "🔒 The ask and severity are FHE-sealed. Bars below are public caps only — nothing here is sized by the ask."));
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
        v.sealed ? "🔒 sealed" : "pays " + fmtNum(r.payout)));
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

  // ---- onboarding wizard ----
  var DONE_KEY = "sealedscope.onboarding.done.";
  var STATE_KEY = "sealedscope.onboarding.state";
  function initWizard() {
    var mount = doc.getElementById("onboarding-wizard");
    if (!mount) return;
    // State survives page changes (and reloads): role + step per
    // role are restored, so following a step CTA to another page
    // and coming back never restarts the wizard at Hunter step 1.
    var saved = {};
    try { saved = JSON.parse(global.localStorage.getItem(STATE_KEY) || "{}") || {}; }
    catch (e) { saved = {}; }
    var steps = (saved.steps && typeof saved.steps === "object") ? saved.steps : {};
    var role = ONBOARDING[saved.role] ? saved.role : "researcher";
    var step = Math.min(Math.max(+steps[role] || 0, 0),
      ONBOARDING[role].steps.length - 1);
    function saveState() {
      steps[role] = step;
      try { global.localStorage.setItem(STATE_KEY,
        JSON.stringify({ role: role, steps: steps })); } catch (e) {}
    }
    function routeRole() {
      var m = /^#\/(program|admin|researcher|auditor)/.exec(
        (global.location && global.location.hash) || "");
      return m ? m[1] : null;
    }
    function done(roleKey) {
      try { return global.localStorage.getItem(DONE_KEY + roleKey) === "1"; }
      catch (e) { return false; }
    }
    function render() {
      var data = ONBOARDING[role];
      mount.textContent = "";
      mount.appendChild(el("h3", null, "Start here — pick your role"));
      var roles = el("div", "login-roles onboarding-roles");
      roles.setAttribute("role", "group");
      roles.setAttribute("aria-label", "Preview onboarding for a role (preview only, does not switch your account role)");
      mount.appendChild(el("p", "hint small", "Preview onboarding for:"));
      Object.keys(ONBOARDING).forEach(function (key) {
        var b = el("button", "login-role" + (key === role ? " on" : ""),
          ONBOARDING[key].label + (done(key) ? " ✓" : ""));
        b.type = "button";
        b.setAttribute("aria-pressed", key === role ? "true" : "false");
        b.onclick = function () {
          role = key;
          step = Math.min(Math.max(+steps[role] || 0, 0),
            ONBOARDING[role].steps.length - 1);
          saveState(); render();
        };
        roles.appendChild(b);
      });
      mount.appendChild(roles);
      if (done(role) && step === 0) {
        mount.appendChild(el("p", "hint",
          data.label + " onboarding done on this device. Restart anytime — nothing here gates your account."));
        var again = el("button", "retry", "Restart " + data.label + " steps");
        again.type = "button";
        again.onclick = function () {
          try { global.localStorage.removeItem(DONE_KEY + role); } catch (e) {}
          step = 0; saveState(); render();
        };
        mount.appendChild(again);
        return;
      }
      var s = data.steps[step];
      var card = el("div", "box onboarding-step");
      card.append(el("p", "hint small",
          data.label + " · step " + (step + 1) + " of " + data.steps.length),
        el("h4", null, s.title), el("p", null, s.body));
      var bar = el("div", "quality-bar");
      var fill = el("span", "quality-fill");
      fill.style.width = Math.round((step + 1) / data.steps.length * 100) + "%";
      bar.appendChild(fill);
      card.appendChild(bar);
      var row = el("div", "btn-row");
      if (step > 0) {
        var back = el("button", null, "← Back");
        back.type = "button";
        back.onclick = function () { step--; saveState(); render(); };
        row.appendChild(back);
      }
      var cta = el("a", "onboarding-cta", s.cta + " →");
      cta.href = s.href;
      row.appendChild(cta);
      var next = el("button", "next",
        step === data.steps.length - 1 ? "Done ✓" : "Next →");
      next.type = "button";
      next.onclick = function () {
        if (step === data.steps.length - 1) {
          try { global.localStorage.setItem(DONE_KEY + role, "1"); } catch (e) {}
          step = 0;
        } else step++;
        saveState(); render();
      };
      row.appendChild(next);
      card.appendChild(row);
      mount.appendChild(card);
    }
    // Arriving on a role page shows that role's steps; other pages
    // keep whatever role/step the reader left off at.
    function syncFromRoute() {
      var rr = routeRole();
      if (rr && rr !== role) {
        role = rr;
        step = Math.min(Math.max(+steps[role] || 0, 0),
          ONBOARDING[role].steps.length - 1);
        saveState();
      }
      render();
    }
    global.addEventListener("hashchange", syncFromRoute);
    syncFromRoute();
  }
  if (doc.readyState === "loading")
    doc.addEventListener("DOMContentLoaded", initWizard);
  else initWizard();
})(typeof window !== "undefined" ? window : globalThis);
