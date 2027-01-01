// Trio ideas batch (2027-01-01, Rio+Salsa+Villain brainstorming,
// Immunefi as reference, sealed model kept): sealed-envelope
// journey, role-lens preview, privacy meter, bounty health, scope
// map, duplicate radar, sealed payout simulator, submission coach,
// blind queue cards, dispute timeline, auditor receipt passport,
// freshness pulse / safe-harbor badge, proof strip, per-role
// workspace colours, cap/fund gauge, SLA clock, draft commitment,
// export audit pack. Presentation + local helpers only: no new
// gating, no ask/severity/tier/amount ever rendered for a role
// that must not see it, no faked chain/server state.
(function (global) {
  "use strict";
  var DAY = 864e5, HOUR = 36e5;
  var CAPS = [0, 100, 500, 2000, 10000];
  var TIERS = ["Reject", "Low", "Medium", "High", "Critical"];
  var OPEN = ["submitted", "triaging", "needs_info", "retesting"];

  function fmtNum(n) {
    var v = Number(n);
    return isFinite(v) ? v.toLocaleString("en-US") : "—";
  }
  function shortAddr(a) {
    a = String(a || "");
    return a.length > 12 ? a.slice(0, 6) + "…" + a.slice(-4) : a;
  }

  // ---- workspace colours per role (presentation only) ----
  var ROLE_THEMES = {
    program:    { label: "Project Owner", accent: "#f5c451", soft: "rgba(245,196,81,.12)" },
    admin:      { label: "Triager",       accent: "#7dd3fc", soft: "rgba(125,211,252,.12)" },
    researcher: { label: "Hunter",        accent: "#2ee6a8", soft: "rgba(46,230,168,.12)" },
    auditor:    { label: "Auditor",       accent: "#c4b5fd", soft: "rgba(196,181,253,.12)" },
    public:     { label: "Public",        accent: "#2ee6a8", soft: "rgba(46,230,168,.10)" }
  };

  // ---- sealed-envelope journey ----
  // One envelope travels Fund -> Submit sealed -> Blind triage ->
  // Claim once -> Receipt. State derives from report status only.
  var JOURNEY = [
    { key: "fund", label: "Fund vault", who: "Project Owner",
      body: "Caps are public ceilings, locked at deploy." },
    { key: "submit", label: "Submit sealed", who: "Hunter",
      body: "Severity + ask FHE-sealed; report text readable by assigned Triager." },
    { key: "triage", label: "Blind triage", who: "Triager",
      body: "Tier from impact + proof, ask never opened." },
    { key: "claim", label: "Claim once", who: "Hunter",
      body: "Contract pays min(ask, cap), amount stays sealed." },
    { key: "receipt", label: "Receipt", who: "Hunter + Auditor",
      body: "Hunter reads own receipt; granted Auditor receipt-only." }
  ];
  function envelopeJourney(status) {
    var reached = { fund: 0, submitted: 1, triaging: 2, needs_info: 2,
      approved: 3, retesting: 3, claimed: 4, resolved: 4,
      duplicate: 2, rejected: 2 };
    var cur = status && reached[status] != null ? reached[status] : 0;
    var terminalBad = status === "duplicate" || status === "rejected";
    return JOURNEY.map(function (s, i) {
      return { key: s.key, label: s.label, who: s.who, body: s.body,
        state: i < cur ? "done" : i === cur
          ? (terminalBad ? "closed" : "current") : "locked" };
    });
  }

  // ---- privacy X-ray: slide Hunter view <-> Triager view ----
  // pct 0 = Hunter (own ask visible, tier sealed), 100 = Triager
  // (blind tier, ask sealed). Midpoints seal BOTH numbers: the
  // slider never reveals ask and tier at the same time.
  function privacyXray(pct) {
    var v = Math.max(0, Math.min(100, Number(pct) || 0));
    return { pct: v,
      side: v < 40 ? "hunter" : v > 60 ? "triager" : "sealed",
      ask: v < 40 ? "400 (own, sealed on-chain)" : "sealed",
      tier: v > 60 ? "blind tier (own decision)" : "sealed",
      payout: "min(ask, cap) — contract only",
      report: "impact + proof (assigned Triager reads)" };
  }

  // ---- role-lens preview + privacy meter (who sees what) ----
  // fields: [name, visibility] visibility: own|assigned|public|sealed
  var LENS = {
    program: { label: "Project Owner", sees: [
      ["Scope, caps, SLA (public)", "public"],
      ["Reports in own projects (status)", "assigned"],
      ["Ask / severity", "sealed"], ["Approved tier", "sealed"],
      ["Claim amount", "sealed"]],
      never: "Never approves reports, never opens an ask." },
    admin: { label: "Triager (assigned)", sees: [
      ["Assigned projects + reports + chat", "assigned"],
      ["Internal notes (Triagers only)", "assigned"],
      ["Ask / severity", "sealed"],
      ["Tier (assigns it, encrypted)", "own"],
      ["Claim amount", "sealed"]],
      never: "Blind by construction — cannot shade tier against an unseen ask." },
    researcher: { label: "Hunter", sees: [
      ["Public scope, caps, rules", "public"],
      ["Own reports + chat", "own"],
      ["Own ask / severity", "own"],
      ["Approved tier", "sealed"],
      ["Own receipt after claim", "own"]],
      never: "Other Hunters' reports, titles and amounts stay closed." },
    auditor: { label: "Auditor (disclosed)", sees: [
      ["Public scope, caps, vault", "public"],
      ["Report text / chat", "sealed"],
      ["Ask / severity / tier", "sealed"],
      ["Receipt, if granted (permanent)", "own"]],
      never: "Receipt-only decrypt; grants cannot be revoked." },
    public: { label: "Public", sees: [
      ["Scope, caps, rules, status", "public"],
      ["Vault + auditor addresses", "public"],
      ["Report text / chat", "sealed"],
      ["Ask / severity / tier / amount", "sealed"]],
      never: "Metadata (who/when) is public; amounts are not." }
  };
  function roleLens(role) {
    var lens = LENS[role] || LENS.public;
    var sealed = lens.sees.filter(function (f) { return f[1] === "sealed"; }).length;
    return { role: LENS[role] ? role : "public", label: lens.label,
      fields: lens.sees.map(function (f) { return { name: f[0], visibility: f[1] }; }),
      never: lens.never,
      privacy: { sealed: sealed, total: lens.sees.length,
        pct: Math.round(sealed / lens.sees.length * 100) } };
  }

  // ---- bounty health + freshness pulse + safe badge ----
  // Public facts only: no report counts, no amounts, no activity leak.
  function freshnessPulse(project, now) {
    var t = project && (project.updated_at || project.created_at);
    var ms = t ? (now || Date.now()) - Date.parse(t) : null;
    if (ms == null || isNaN(ms)) return { state: "unknown", label: "Freshness unknown", ageDays: null };
    var d = Math.max(0, Math.floor(ms / DAY));
    if (d <= 7) return { state: "fresh", label: "Updated " + (d === 0 ? "today" : d + "d ago"), ageDays: d };
    if (d <= 90) return { state: "aging", label: "Updated " + d + "d ago", ageDays: d };
    return { state: "stale", label: "Not updated in " + d + "d — verify before testing", ageDays: d };
  }
  function safeBadge(project) {
    var has = !!(project && String(project.safe_harbor || "").trim());
    return { safeHarbor: has,
      label: has ? "Safe harbor published" : "No safe harbor published" };
  }
  function bountyHealth(project, now) {
    var pr = project || {};
    var caps = Array.isArray(pr.tier_caps) ? pr.tier_caps : [];
    var fresh = freshnessPulse(pr, now);
    var checks = [
      { label: "Submissions open", ok: pr.status === "active" && pr.submissions_open !== false },
      { label: "Vault deployed (BSC testnet)", ok: !!pr.vault_address },
      { label: "Scope published", ok: !!String(pr.scope || "").trim() },
      { label: "Out-of-scope published", ok: !!String(pr.out_of_scope || "").trim() },
      { label: "Tier caps published", ok: caps.length >= 5 && caps[4] > 0 },
      { label: "Safe harbor published", ok: safeBadge(pr).safeHarbor },
      { label: "Auditor disclosed", ok: !!pr.auditor_address },
      { label: "Triage SLA set", ok: !!pr.sla_days },
      { label: "Recently updated", ok: fresh.state === "fresh" || fresh.state === "aging" }
    ];
    var done = checks.filter(function (c) { return c.ok; }).length;
    return { done: done, total: checks.length,
      pct: Math.round(done / checks.length * 100),
      band: done >= 8 ? "Healthy" : done >= 5 ? "Partially ready" : "Setup needed",
      checks: checks,
      missing: checks.filter(function (c) { return !c.ok; })
        .map(function (c) { return c.label; }),
      freshness: fresh, safe: safeBadge(pr) };
  }

  // ---- trust timeline (visual, public facts only) ----
  function trustVisual(project, now) {
    var pr = project || {};
    var h = bountyHealth(pr, now);
    var nodes = [
      { label: "Listed", state: pr.created_at ? "done" : "unknown",
        detail: pr.created_at ? String(pr.created_at).slice(0, 10) : "date not disclosed" },
      { label: "Scope + caps", state: pr.scope && Array.isArray(pr.tier_caps) ? "done" : "pending",
        detail: Array.isArray(pr.tier_caps) ? "caps " + pr.tier_caps.map(fmtNum).join(" / ") : "not published" },
      { label: "Vault", state: pr.vault_address ? "done" : "pending",
        detail: pr.vault_address ? shortAddr(pr.vault_address) + " · BSC testnet" : "not deployed" },
      { label: "Auditor", state: pr.auditor_address ? "done" : "unknown",
        detail: pr.auditor_address ? "receipt-only, disclosed" : "none disclosed" },
      { label: "Open", state: pr.status === "active" && pr.submissions_open !== false ? "done" : "pending",
        detail: h.freshness.label }
    ];
    return { nodes: nodes, health: h.done + "/" + h.total + " " + h.band };
  }

  // ---- scope map ----
  function targetType(t) {
    if (/^https?:\/\//i.test(t)) return "URL";
    if (/^0x[0-9a-f]{40}$/i.test(t)) return "Contract";
    if (/\(\)|\.[a-zA-Z_]+\s*\(/.test(t) || /^[A-Z][\w]*\./.test(t)) return "Function";
    if (/\.(sol|rs|js|ts|py|go|move)$/i.test(t) || t.indexOf("/") !== -1) return "File / path";
    return "Asset";
  }
  function scopeMap(project) {
    // Same parsing rule as dashboard scopeTargets: embedded
    // "Out of scope:" sections and comma lists in out_of_scope
    // become separate Out cards, never a merged paragraph.
    function parse(text, kind) {
      var parts = [];
      String(text || "").split(/\n+/).forEach(function (line) {
        line = line.replace(/^\s*(in scope|out of scope)\s*:\s*/i, "");
        if (!line.trim()) return;
        var segs = line.split(/;+/).map(function (x) { return x.trim(); })
          .filter(Boolean);
        if (segs.length > 1 && segs.every(function (x) {
              return x.length <= 80 && !/[.!?]$/.test(x); })) {
          parts = parts.concat(segs); return;
        }
        var comma = line.replace(/\.?\s*$/, "").split(/,\s+/)
          .map(function (x) { return x.replace(/^and\s+/i, "").trim(); })
          .filter(Boolean);
        if (comma.length >= 3 && comma.every(function (x) {
              return x.length <= 48 && x.split(/\s+/).length <= 6 &&
                !/\b(only|for|with|without|never|must|will|your|you)\b/i.test(x); })) {
          parts = parts.concat(comma); return;
        }
        parts.push(line);
      });
      var seen = {};
      return parts.map(function (x) {
          return x.replace(/^[-*\u2022\s]+/, "").replace(/\s+/g, " ").trim(); })
        .filter(function (x) {
          if (x.length <= 1 || /^(in scope|out of scope)$/i.test(x)) return false;
          var k = x.toLowerCase();
          if (seen[k]) return false; seen[k] = 1; return true;
        }).slice(0, 24)
        .map(function (t) { return { target: t, type: targetType(t), kind: kind }; });
    }
    var pr = project || {};
    var scope = String(pr.scope || ""), embeddedOut = "";
    var m = /\bout of scope\s*:/i.exec(scope);
    if (m) { embeddedOut = scope.slice(m.index + m[0].length);
      scope = scope.slice(0, m.index); }
    var safe = /\bsafe harbor\s*:/i.exec(embeddedOut || scope);
    if (safe) {
      if (embeddedOut) embeddedOut = embeddedOut.slice(0, safe.index);
      else scope = scope.slice(0, safe.index);
    }
    var outText = String(pr.out_of_scope || "");
    var outMain = outText.replace(/^\s*out of scope\s*:\s*/i, "");
    var outScope = parse(outMain, "out").concat(parse(embeddedOut, "out"));
    var seen = {};
    outScope = outScope.filter(function (r) {
      var k = r.target.toLowerCase();
      if (seen[k]) return false; seen[k] = 1; return true;
    });
    return { inScope: parse(scope, "in"), outScope: outScope };
  }

  // ---- duplicate radar (own history only, flag never reject) ----
  function fnv1a(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    return ("0000000" + h.toString(16)).slice(-8);
  }
  function tokens(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ")
      .split(" ").filter(function (w) { return w.length > 2; });
  }
  function fingerprint(draft) {
    var d = draft || {};
    var canon = [d.title, d.asset, d.category, d.rootCause]
      .map(function (x) { return tokens(x).join(" "); }).join("|");
    return "ss-fp-" + fnv1a(canon) + fnv1a(canon.split("").reverse().join(""));
  }
  function duplicateRadar(draft, ownReports) {
    var dt = tokens((draft && draft.title) + " " + (draft && draft.asset) +
      " " + (draft && draft.rootCause));
    var matches = [];
    if (dt.length >= 2) {
      (ownReports || []).forEach(function (r) {
        var rt = tokens(r.title + " " + (r.asset || ""));
        if (!rt.length) return;
        var hit = dt.filter(function (w) { return rt.indexOf(w) !== -1; }).length;
        var score = Math.round(hit / Math.max(dt.length, rt.length) * 100);
        if (score >= 30) matches.push({ title: r.title, status: r.status, score: score });
      });
      matches.sort(function (a, b) { return b.score - a.score; });
    }
    return { fingerprint: fingerprint(draft), matches: matches.slice(0, 3),
      note: "Local radar over your own reports only — flag, never auto-reject. First valid root cause wins; the server fingerprint is authoritative." };
  }

  // ---- sealed payout simulator ----
  // Hunter lens: own ask vs public caps. Any other lens: sealed,
  // payout null, bars sized by caps only (nothing ask-derived).
  function payoutSimulator(role, ask, caps) {
    caps = Array.isArray(caps) && caps.length ? caps : CAPS;
    var own = role === "researcher" && isFinite(+ask) && +ask > 0 ? +ask : null;
    var max = Math.max.apply(null, caps.concat(own || 0, 1));
    return { sealed: own === null, ask: own,
      rows: caps.slice(1).map(function (cap, i) {
        return { tier: TIERS[i + 1], cap: cap,
          capPct: Math.round(cap / max * 100),
          payout: own === null ? null : Math.min(own, cap),
          payoutPct: own === null ? null : Math.round(Math.min(own, cap) / max * 100) };
      }) };
  }

  // ---- submission coach (readable proof only, never ask/severity) ----
  function submissionCoach(f) {
    f = f || {};
    var text = [f.title, f.summary, f.impact, f.steps, f.rootCause].join(" ");
    var leak = /\$\s?\d|\bask(ing)?\s+(for\s+)?\d|\b\d+\s*(cusdc|usdc|usdt|usd|dollars?)\b/i.test(text);
    var checks = [
      { label: "Title names the broken thing (no amounts)", ok: String(f.title || "").trim().length >= 12 },
      { label: "Asset in scope is named exactly", ok: String(f.asset || "").trim().length >= 4 },
      { label: "Root cause in one sentence", ok: String(f.rootCause || "").trim().length >= 20 },
      { label: "Impact: who loses what", ok: String(f.impact || "").trim().length >= 20 },
      { label: "Reproducible steps / proof (dummy or testnet)", ok: String(f.steps || "").trim().length >= 40 },
      { label: "No ask/amount leaked into readable text", ok: !leak }
    ];
    var done = checks.filter(function (c) { return c.ok; }).length;
    var next = checks.filter(function (c) { return !c.ok; })[0];
    return { done: done, total: checks.length,
      pct: Math.round(done / checks.length * 100), checks: checks,
      leak: leak,
      tip: leak ? "Remove the amount from readable text — the ask belongs only in the sealed field."
        : next ? "Next: " + next.label.toLowerCase() + "."
        : "Coach is happy. Re-read scope once, then seal it." };
  }

  // ---- SLA clock + blind queue cards ----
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
  function deadlineOf(r) {
    var D = global.SealedScopeDashboard;
    if (D && D.deadlineAt) return D.deadlineAt(r);
    if (!r || !r.created_at || !r.projects || !r.projects.sla_days) return null;
    return Date.parse(r.created_at) + r.projects.sla_days * DAY;
  }
  // Blind cards: title/project/status/age/clock ONLY. Ask, severity
  // and tier keys are stripped even if present on the row.
  function blindQueueCards(reports, now) {
    return (reports || []).filter(function (r) { return OPEN.indexOf(r.status) !== -1; })
      .map(function (r) {
        var dl = deadlineOf(r);
        return { id: r.id, title: r.title, status: r.status,
          project: (r.projects && r.projects.name) || "Project",
          ageDays: r.created_at
            ? Math.max(0, Math.floor(((now || Date.now()) - Date.parse(r.created_at)) / DAY)) : null,
          clock: slaClock(dl, now, r.status), deadline: dl, blind: true };
      })
      .sort(function (a, b) {
        if (a.deadline === null) return 1;
        if (b.deadline === null) return -1;
        return a.deadline - b.deadline;
      });
  }

  // ---- dispute timeline ----
  function disputeTimeline(report) {
    var r = report || {};
    var filed = !!(r.dispute_status || r.disputed_at || r.status === "disputed");
    var resolved = r.dispute_status === "overturned" || r.dispute_status === "upheld" ||
      r.status === "resolved" || r.status === "claimed";
    var stages = [
      { label: "Decision with written reason", state: r.status && r.status !== "submitted" && r.status !== "triaging" ? "done" : "current" },
      { label: "Appeal filed (once, new evidence)", state: filed ? "done" : "locked" },
      { label: "Claim frozen in web state", state: filed && !resolved ? "current" : filed ? "done" : "locked" },
      { label: "Second reviewer resolves (not the decider)", state: resolved && filed ? "done" : filed ? "current" : "locked" },
      { label: "Re-decide / claim once", state: r.status === "claimed" ? "done" : resolved ? "current" : "locked" }
    ];
    return { filed: filed, resolved: resolved, stages: stages,
      note: "Freeze is web-state; the on-chain claim is not locked by a dispute — honest limit." };
  }

  // ---- cap / fund gauge ----
  // Caps are public. Funded balance is shown only when a public
  // read supplied it; otherwise labelled unknown, never invented.
  function capFundGauge(project) {
    var pr = project || {};
    var caps = Array.isArray(pr.tier_caps) && pr.tier_caps.length ? pr.tier_caps : CAPS;
    var top = Math.max.apply(null, caps.concat(1));
    var funded = isFinite(+pr.funded_amount) && pr.funded_amount != null
      ? +pr.funded_amount : null;
    return { topCap: top, vault: pr.vault_address || null,
      funded: funded,
      fundedPct: funded === null ? null : Math.min(100, Math.round(funded / top * 100)),
      rows: caps.slice(1).map(function (cap, i) {
        return { tier: TIERS[i + 1], cap: cap, pct: Math.round(cap / top * 100) };
      }),
      note: funded === null
        ? "Vault balance is sealed/not read here — ladder shows public caps only, not funding."
        : "Funded figure is a public vault read; individual payouts stay sealed." };
  }

  // ---- draft commitment (timestamped hash, device-local) ----
  function canonicalDraft(d) {
    d = d || {};
    return ["sealedscope-commit-v1", d.title || "", d.asset || "",
      d.category || "", d.rootCause || ""].join("\n").trim();
  }
  function commitmentPreview(draft, now) {
    var canon = canonicalDraft(draft);
    return { hash: "ss-commit-" + fnv1a(canon) + fnv1a(canon + "|2"),
      at: new Date(now || Date.now()).toISOString(),
      note: "Local preview hash. Generate the SHA-256 commitment before submit; it proves the draft existed, not that it is valid or first on-chain." };
  }
  function sha256Commitment(draft, now) {
    var canon = canonicalDraft(draft);
    var subtle = global.crypto && global.crypto.subtle;
    if (!subtle || !global.TextEncoder)
      return Promise.resolve(commitmentPreview(draft, now));
    return subtle.digest("SHA-256", new global.TextEncoder().encode(canon))
      .then(function (buf) {
        var hex = Array.prototype.map.call(new Uint8Array(buf), function (b) {
          return ("0" + b.toString(16)).slice(-2);
        }).join("");
        return { hash: "sha256:" + hex, at: new Date(now || Date.now()).toISOString(),
          note: "SHA-256 of the readable draft fields only — ask/severity are never inputs." };
      });
  }

  // ---- auditor receipt passport (QR-ready payload + seal) ----
  function receiptPassport(input) {
    var i = input || {};
    var vault = String(i.vault || "").trim();
    var reportId = String(i.reportId == null ? "" : i.reportId).trim();
    var tx = String(i.tx || "").trim();
    var payload = "sealedscope://receipt?vault=" + encodeURIComponent(vault) +
      (reportId ? "&report=" + encodeURIComponent(reportId) : "") +
      (tx ? "&tx=" + encodeURIComponent(tx) : "") +
      "&chain=97&scope=receipt-only";
    // Deterministic seal grid from the payload hash. This is a
    // visual passport seal, NOT a scannable QR code — the payload
    // text above is the QR-ready string to copy/share.
    var seed = fnv1a(payload) + fnv1a(payload.split("").reverse().join(""));
    var cells = [], x = parseInt(seed.slice(0, 8), 16) || 1;
    for (var n = 0; n < 21 * 21; n++) {
      x = (x * 1103515245 + 12345) >>> 0;
      cells.push((x >> 16) % 2 === 0);
    }
    function finder(cx, cy) {
      for (var dy = 0; dy < 7; dy++) for (var dx = 0; dx < 7; dx++) {
        var edge = dx === 0 || dy === 0 || dx === 6 || dy === 6;
        var core = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
        cells[(cy + dy) * 21 + (cx + dx)] = edge || core;
      }
    }
    finder(0, 0); finder(14, 0); finder(0, 14);
    return { payload: payload, cells: cells, size: 21,
      vault: vault, reportId: reportId, tx: tx,
      valid: /^0x[0-9a-fA-F]{40}$/.test(vault),
      note: "Passport seal pattern + copyable QR-ready payload. Amount, severity and tier are not in the payload." };
  }

  // ---- proof strip ----
  var PROOF = [
    { label: "Vault on BscScan ↗", href: "https://testnet.bscscan.com/address/0xe95eb427c9c3106177d86ab22858d791617e2c06" },
    { label: "Claim tx ↗", href: "https://testnet.bscscan.com/tx/0x356a467995726e037b75bb8b21af7f748127a077cbdd066fe99e038d6c6f5985" },
    { label: "Code on GitHub ↗", href: "https://github.com/Yopisaputra1/sealedscope" },
    { label: "Docs ↗", href: "https://github.com/Yopisaputra1/sealedscope#readme" }
  ];

  // ---- export audit pack (sanitized, own RLS-scoped rows only) ----
  function buildAuditPack(me, reports, projects, now) {
    function cleanReport(r) {
      return { id: r.id, title: r.title, status: r.status,
        project: (r.projects && r.projects.name) || r.project_id || null,
        created_at: r.created_at || null,
        dispute_status: r.dispute_status || null };
    }
    function cleanProject(p) {
      var h = bountyHealth(p, now);
      return { name: p.name, slug: p.slug || null, status: p.status,
        visibility: p.visibility || "public",
        submissions_open: p.submissions_open !== false,
        tier_caps: Array.isArray(p.tier_caps) ? p.tier_caps : null,
        sla_days: p.sla_days || null,
        vault_address: p.vault_address || null,
        auditor_address: p.auditor_address || null,
        health: h.done + "/" + h.total + " " + h.band,
        freshness: h.freshness.label, safe_harbor: h.safe.safeHarbor };
    }
    return { kind: "sealedscope-audit-pack", version: 1,
      generated_at: new Date(now || Date.now()).toISOString(),
      network: "BSC testnet (97), mock cUSDT, not audited, no real funds",
      role: (me && me.role) || "public",
      note: "Ask, severity, tier, amounts, emails and report bodies are excluded by design.",
      projects: (projects || []).map(cleanProject),
      reports: (reports || []).map(cleanReport),
      proof: PROOF.map(function (p) { return p.href; }) };
  }

  var api = { CAPS: CAPS, ROLE_THEMES: ROLE_THEMES, JOURNEY: JOURNEY,
    envelopeJourney: envelopeJourney, privacyXray: privacyXray, roleLens: roleLens,
    freshnessPulse: freshnessPulse, safeBadge: safeBadge, trustVisual: trustVisual,
    bountyHealth: bountyHealth, scopeMap: scopeMap,
    fingerprint: fingerprint, duplicateRadar: duplicateRadar,
    payoutSimulator: payoutSimulator, submissionCoach: submissionCoach,
    slaClock: slaClock, blindQueueCards: blindQueueCards,
    disputeTimeline: disputeTimeline, capFundGauge: capFundGauge,
    canonicalDraft: canonicalDraft, commitmentPreview: commitmentPreview,
    sha256Commitment: sha256Commitment, receiptPassport: receiptPassport,
    PROOF: PROOF, buildAuditPack: buildAuditPack, fmtNum: fmtNum };
  global.SealedScopeTrio = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  var doc = document;
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function bar(pct, cls) {
    var wrap = el("div", "ti-bar");
    var fill = el("span", cls || "ti-bar-fill");
    fill.style.width = Math.max(0, Math.min(100, pct)) + "%";
    wrap.appendChild(fill);
    return wrap;
  }
  var lastReports = [], lastProjects = [], lastMe = null, openReportFn = null;

  // ---- DOM: sealed-envelope journey (interactive) ----
  // Click a step: the envelope moves and the detail panel explains
  // who holds it and what they can/cannot see. Preview only.
  function renderJourney(mount, status) {
    if (!mount) return;
    var steps = envelopeJourney(status);
    var active = Math.max(0, steps.findIndex(function (x) {
      return x.state === "current" || x.state === "closed";
    }));
    function draw() {
      mount.textContent = "";
      mount.appendChild(el("h3", null, "The sealed envelope — tap each hand-off"));
      var track = el("div", "ti-journey-track");
      track.setAttribute("role", "tablist");
      track.setAttribute("aria-label", "Sealed envelope journey steps");
      steps.forEach(function (step, i) {
        var b = el("button", "ti-journey-node ti-" + step.state +
          (i === active ? " on" : ""));
        b.type = "button";
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", i === active ? "true" : "false");
        var icon = el("span", "ti-journey-icon");
        icon.innerHTML = i === active
          ? '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="m4 8 8 6 8-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
          : step.state === "done"
          ? '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 13 4 4L19 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
          : '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
        b.append(icon,
          el("b", null, step.label), el("span", "ti-who", step.who));
        b.onclick = function () { active = i; draw(); };
        track.appendChild(b);
        if (i < steps.length - 1)
          track.appendChild(el("span", "ti-journey-arrow", "→"));
      });
      mount.appendChild(track);
      var cur = steps[active];
      var detail = el("div", "ti-journey-detail");
      detail.append(el("p", "hint", cur.body),
        el("p", "hint small", "Envelope state: " + cur.state +
          ". Nobody opens another role's number."));
      mount.appendChild(detail);
    }
    draw();
  }


  // ---- DOM: submission coach + duplicate radar + commitment ----
  function draftFromForm() {
    function v(id) { var n = doc.getElementById(id); return n ? n.value : ""; }
    return { title: v("sbTitle"), asset: v("sbAsset"),
      category: v("sbCategory"), rootCause: v("sbRootCause"),
      summary: v("sbSummary"), impact: v("sbImpact"), steps: v("sbSteps") };
  }
  function wireSubmitTools() {
    var coachMount = doc.getElementById("tiCoach");
    var radarMount = doc.getElementById("tiRadar");
    var commitMount = doc.getElementById("tiCommitment");
    if (!coachMount && !radarMount && !commitMount) return;
    function draw() {
      var draft = draftFromForm();
      if (coachMount) {
        var c = submissionCoach(draft);
        coachMount.textContent = "";
        var head = el("div", "quality-head");
        head.append(el("b", null, "Submission coach " + c.done + "/" + c.total),
          el("span", null, c.pct + "%"));
        coachMount.append(head, bar(c.pct),
          el("p", "hint small" + (c.leak ? " rf-warn" : ""), c.tip));
      }
      if (radarMount) {
        var radar = duplicateRadar(draft, lastReports);
        radarMount.textContent = "";
        radarMount.appendChild(el("b", null, "Duplicate radar"));
        radarMount.appendChild(el("p", "hint small",
          "Draft fingerprint " + radar.fingerprint));
        if (!radar.matches.length)
          radarMount.appendChild(el("p", "hint small",
            "No similar report in your own history."));
        radar.matches.forEach(function (m) {
          var line = el("div", "ti-radar-row");
          var ring = el("span", "ti-radar-ring", m.score + "%");
          ring.style.background = "conic-gradient(var(--warn) " +
            m.score + "%, var(--card-2) 0)";
          line.append(ring, el("span", null,
            "“" + m.title + "” (" + m.status + ") — same root cause?"));
          radarMount.appendChild(line);
        });
        radarMount.appendChild(el("p", "hint small", radar.note));
      }
    }
    ["sbTitle", "sbAsset", "sbCategory", "sbRootCause", "sbSummary",
     "sbImpact", "sbSteps"].forEach(function (id) {
      var n = doc.getElementById(id);
      if (n) n.addEventListener("input", draw);
    });
    if (commitMount) {
      commitMount.textContent = "";
      var btn = el("button", "btn-secondary", "Stamp draft commitment (SHA-256)");
      btn.type = "button";
      var out = el("p", "hint small");
      out.setAttribute("role", "status");
      btn.onclick = function () {
        sha256Commitment(draftFromForm()).then(function (c) {
          try {
            localStorage.setItem("sealedscope.commitment",
              JSON.stringify(c));
          } catch (e) {}
          out.textContent = c.hash + " · " + c.at + " — " + c.note;
        });
      };
      commitMount.append(el("b", null, "Draft commitment"),
        el("p", "hint small",
          "Timestamped hash of the readable draft (never ask/severity), kept on this device."),
        btn, out);
    }
    draw();
  }

  // ---- DOM: auditor receipt passport ----
  function wirePassport() {
    var mount = doc.getElementById("tiPassport");
    if (!mount) return;
    function draw() {
      function v(id) { var n = doc.getElementById(id); return n ? n.value : ""; }
      var p = receiptPassport({ vault: v("audVault"),
        reportId: v("audReportId"), tx: v("audClaimTx") });
      mount.textContent = "";
      mount.appendChild(el("h3", null, "Receipt passport"));
      if (!p.valid) {
        mount.appendChild(el("p", "hint small",
          "Enter a vault address above — the passport payload and seal build themselves. No amount ever enters it."));
        return;
      }
      var grid = el("div", "ti-passport-seal");
      grid.setAttribute("role", "img");
      grid.setAttribute("aria-label", "Receipt passport seal pattern for vault " + shortAddr(p.vault));
      p.cells.forEach(function (on) {
        grid.appendChild(el("span", on ? "on" : ""));
      });
      var side = el("div", "ti-passport-side");
      side.append(el("b", null, "Vault " + shortAddr(p.vault) +
          (p.reportId ? " · report #" + p.reportId : "") + " · BSC testnet"),
        el("code", "ti-payload", p.payload),
        el("p", "hint small", p.note));
      var copy = el("button", "btn-secondary", "Copy passport payload");
      copy.type = "button";
      copy.onclick = function () {
        if (global.navigator && navigator.clipboard)
          navigator.clipboard.writeText(p.payload);
        copy.textContent = "Copied ✓";
      };
      side.appendChild(copy);
      var wrap = el("div", "ti-passport");
      wrap.append(grid, side);
      mount.appendChild(wrap);
    }
    ["audVault", "audReportId", "audClaimTx"].forEach(function (id) {
      var n = doc.getElementById(id);
      if (n) n.addEventListener("input", draw);
    });
    draw();
  }

  // ---- DOM: dashboard export pack ----
  function applyWorkspace(role) {
    var theme = ROLE_THEMES[role] || ROLE_THEMES.public;
    doc.body.dataset.workspaceRole = ROLE_THEMES[role] ? role : "public";
    doc.body.style.setProperty("--ws-accent", theme.accent);
    doc.body.style.setProperty("--ws-soft", theme.soft);
  }
  function renderDashboard(me, reports, projects, openReport) {
    lastMe = me || null; lastReports = reports || [];
    lastProjects = projects || []; openReportFn = openReport || null;
    applyWorkspace(me && me.role);
    var mount = doc.getElementById("tiDashboard");
    if (!mount) return;
    mount.textContent = "";
    if (!me) { mount.hidden = true; return; }
    mount.hidden = false;
    // One utility only: journey/queue/dispute/cap panels duplicated
    // the workflow panel, reports list, Dispute Center and Owner
    // dashboard, so they are gone. Export stays — nothing else does it.
    var exportBlock = el("div", "ti-block");
    exportBlock.append(el("h4", null, "Export audit pack"),
      el("p", "hint small",
        "Sanitized JSON of your visible projects/reports + public proof links. Ask, severity, tier, amounts, emails and report bodies are excluded."));
    var dl = el("button", "btn-secondary", "Download audit pack (.json)");
    dl.type = "button";
    dl.onclick = function () {
      var pack = buildAuditPack(lastMe, lastReports, lastProjects, Date.now());
      var blob = new Blob([JSON.stringify(pack, null, 2)],
        { type: "application/json" });
      var a = el("a");
      a.href = URL.createObjectURL(blob);
      a.download = "sealedscope-audit-pack.json";
      doc.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    };
    exportBlock.appendChild(dl);
    mount.appendChild(exportBlock);
  }

  api.renderJourney = renderJourney;
  api.renderDashboard = renderDashboard;
  api.applyWorkspace = applyWorkspace;

  function init() {
    renderJourney(doc.getElementById("tiJourney"), null);
    // Dead renders (X-ray/lens/proof strip/simulator/project bits)
    // removed — no mounts, duplicates of canonical panels.
    wireSubmitTools();
    wirePassport();
    applyWorkspace(null);
  }
  if (doc.readyState === "loading")
    doc.addEventListener("DOMContentLoaded", init);
  else init();
})(typeof window !== "undefined" ? window : globalThis);
