/* SealedScope triage intelligence — pure, testable helpers.
 *
 * Purpose: make duplicate/spam/manipulation checks explicit without
 * pretending an algorithm can decide a bug. Similarity is a Triager
 * aid only: the first valid report of the same root cause wins, and a
 * human still compares asset, broken invariant, proof and fix.
 * Title wording is deliberately low-weight so renaming a report does
 * not hide it; asset/category/root-cause/proof signals dominate.
 * No ask/severity/amount is ever an input here.
 */
(function (global) {
  "use strict";

  var LIMITS = {
    perProjectPerHour: 3,
    perDay: 10,
    openTotal: 20,
    projectCreationsPerDay: 3,
  };
  var OPEN = ["submitted", "triaging", "needs_info", "approved", "retesting"];
  var STOP = {};
  ("the a an and or of to in on for with without when then this that is are was were be been " +
   "can could should would from into via per at by as it its user users attacker report bug issue " +
   "vulnerability vulnerable allows allow possible able using use used one two first second").split(" ")
    .forEach(function (w) { STOP[w] = true; });
  // Canonicalise common paraphrases so cosmetic rewording scores alike.
  var SYN = {
    withdraw: "withdraw", withdrawal: "withdraw", withdrawals: "withdraw",
    deposit: "deposit", deposits: "deposit",
    bypass: "bypass", bypasses: "bypass", bypassed: "bypass", circumvent: "bypass",
    drain: "drain", drains: "drain", drained: "drain", steal: "drain", steals: "drain",
    mint: "mint", mints: "mint", minted: "mint",
    reentrancy: "reentrancy", reentrant: "reentrancy", callback: "callback", callbacks: "callback",
    oracle: "oracle", price: "price", prices: "price",
    auth: "auth", authentication: "auth", authorization: "auth", permission: "auth", permissions: "auth",
    owner: "owner", admin: "admin", triager: "triager",
    overflow: "overflow", underflow: "underflow", rounding: "rounding",
    replay: "replay", signature: "signature", signatures: "signature",
    invariant: "invariant", accounting: "accounting", balance: "balance", balances: "balance",
  };

  function text(v) { return String(v == null ? "" : v); }
  function normalizeAsset(v) {
    var s = text(v).trim().toLowerCase();
    s = s.replace(/^https?:\/\//, "").replace(/^www\./, "");
    s = s.replace(/[\s]+/g, "");
    s = s.replace(/\/+$/, "");
    // Contract.function(uint256) and Contract.function are the same asset.
    s = s.replace(/\([^)]*\)$/, "");
    return s;
  }
  function tokens(v) {
    var out = {}, list = [];
    text(v).toLowerCase().replace(/cwe[- ]?(\d+)/g, " cwe$1 ")
      .split(/[^a-z0-9]+/).forEach(function (w) {
        if (!w || w.length < 3 || STOP[w]) return;
        w = SYN[w] || w;
        if (!out[w]) { out[w] = true; list.push(w); }
      });
    return list;
  }
  function tokenSet(v) {
    var s = {};
    tokens(v).forEach(function (w) { s[w] = true; });
    return s;
  }
  function overlap(a, b) {
    var inter = 0, union = {};
    Object.keys(a).forEach(function (k) { union[k] = true; if (b[k]) inter++; });
    Object.keys(b).forEach(function (k) { union[k] = true; });
    var n = Object.keys(union).length;
    return n ? inter / n : 0;
  }
  function shared(a, b) {
    return Object.keys(a).filter(function (k) { return b[k]; }).sort();
  }
  function cweOf(r) {
    var m = text([r && r.cwe_id, r && r.category, r && r.title, r && r.summary].join(" "))
      .toLowerCase().match(/cwe[- ]?(\d+)/);
    return m ? "cwe-" + m[1] : "";
  }
  function bodyOf(r) {
    if (!r) return "";
    // summary already embeds asset/category/impact/steps in legacy rows;
    // structured fields are included once each for new rows.
    return [r.root_cause, r.impact, r.steps].filter(Boolean).join("\n") ||
      text(r.summary);
  }
  function fingerprint(r) {
    r = r || {};
    var core = tokens([r.root_cause, r.impact, r.summary].join(" "))
      .filter(function (w) { return w.length >= 4; }).slice(0, 24).sort();
    return [normalizeAsset(r.asset), text(r.category).trim().toLowerCase(),
      cweOf(r), core.join(".")].join("|");
  }

  function similarity(a, b) {
    a = a || {}; b = b || {};
    var reasons = [], score = 0;
    var assetA = normalizeAsset(a.asset), assetB = normalizeAsset(b.asset);
    if (assetA && assetB && assetA === assetB) { score += 34; reasons.push("same affected asset"); }
    else if (assetA && assetB && (assetA.indexOf(assetB) !== -1 || assetB.indexOf(assetA) !== -1)) {
      score += 18; reasons.push("related affected asset");
    }
    var catA = text(a.category).trim().toLowerCase(), catB = text(b.category).trim().toLowerCase();
    if (catA && catA === catB) { score += 14; reasons.push("same category"); }
    var cweA = cweOf(a), cweB = cweOf(b);
    if (cweA && cweA === cweB) { score += 12; reasons.push("same " + cweA.toUpperCase()); }

    var rootA = tokenSet([a.root_cause, a.impact].join(" "));
    var rootB = tokenSet([b.root_cause, b.impact].join(" "));
    var rootScore = overlap(rootA, rootB);
    if (rootScore > 0) {
      score += Math.round(rootScore * 26);
      var sh = shared(rootA, rootB).slice(0, 5);
      if (sh.length) reasons.push("shared root-cause signals: " + sh.join(", "));
    }
    var bodyScore = overlap(tokenSet(bodyOf(a)), tokenSet(bodyOf(b)));
    if (bodyScore > 0) score += Math.round(bodyScore * 10);
    // Title is capped at 4 points: renaming must neither create nor
    // hide a duplicate.
    var titleScore = overlap(tokenSet(a.title), tokenSet(b.title));
    if (titleScore > 0) score += Math.round(titleScore * 4);
    if (fingerprint(a) && fingerprint(a) === fingerprint(b)) {
      score = Math.max(score, 92); reasons.push("identical structured fingerprint");
    }
    score = Math.min(100, score);
    return {
      score: score,
      band: score >= 70 ? "likely" : score >= 45 ? "possible" : score >= 25 ? "related" : "weak",
      reasons: reasons,
    };
  }

  function possibleDuplicates(report, reports, opts) {
    opts = opts || {};
    var min = opts.minScore == null ? 45 : opts.minScore;
    var t = Date.parse(report && report.created_at) || Infinity;
    return (reports || []).filter(function (r) {
      if (!r || !report || r.id === report.id) return false;
      if (report.project_id && r.project_id && r.project_id !== report.project_id) return false;
      var rt = Date.parse(r.created_at) || 0;
      // First valid report wins: candidates are earlier reports only.
      // A resolved earlier report is kept but flagged — a still-
      // reproducible bug after a fix is a bypass/new report, not a dup.
      return rt <= t;
    }).map(function (r) {
      var s = similarity(report, r);
      return { report: r, score: s.score, band: s.band, reasons: s.reasons,
        resolvedOriginal: r.status === "resolved" };
    }).filter(function (x) { return x.score >= min; })
      .sort(function (x, y) { return y.score - x.score ||
        (Date.parse(x.report.created_at) || 0) - (Date.parse(y.report.created_at) || 0); })
      .slice(0, opts.limit || 5);
  }

  function submitQuota(reports, projectId, now, meId) {
    now = now || Date.now();
    var mine = (reports || []).filter(function (r) {
      return r && (!meId || !r.researcher_id || r.researcher_id === meId);
    });
    var hour = mine.filter(function (r) {
      return (!projectId || r.project_id === projectId) &&
        now - (Date.parse(r.created_at) || 0) < 36e5;
    }).length;
    var day = mine.filter(function (r) {
      return now - (Date.parse(r.created_at) || 0) < 864e5;
    }).length;
    var open = mine.filter(function (r) { return OPEN.indexOf(r.status) !== -1; }).length;
    var blocked = hour >= LIMITS.perProjectPerHour ? "hour"
      : day >= LIMITS.perDay ? "day"
      : open >= LIMITS.openTotal ? "open" : "";
    return {
      hour: hour, day: day, open: open, blocked: blocked,
      limits: LIMITS,
      message: blocked === "hour"
        ? "Submit limit: " + LIMITS.perProjectPerHour + " reports per project per hour — wait, then submit. Quality beats volume."
        : blocked === "day"
        ? "Submit limit: " + LIMITS.perDay + " reports per day — wait, then submit."
        : blocked === "open"
        ? "Submit limit: " + LIMITS.openTotal + " open reports — close or resolve some first."
        : hour + "/" + LIMITS.perProjectPerHour + " this hour on this project · " +
          day + "/" + LIMITS.perDay + " today · " + open + "/" + LIMITS.openTotal + " open",
    };
  }

  function leakageWarnings(fields) {
    fields = fields || {};
    var blob = [fields.title, fields.summary, fields.impact, fields.steps, fields.rootCause]
      .filter(Boolean).join("\n");
    var out = [];
    if (/\b0x[0-9a-fA-F]{64}\b/.test(blob))
      out.push("Possible private key in the text — remove it. Never paste secrets into a report.");
    if (/\b(seed phrase|mnemonic|private key|secret key)\b/i.test(blob))
      out.push("Secret material mentioned — reports are readable by the Triager/Project Owner; remove secrets.");
    if (/\b(ask|asking|want|request(?:ing)?|bounty of|reward of)\b[^.\n]{0,24}([$€£]?\s?\d[\d,.]*\s?(?:usd|usdt|usdc|cusdc)?)/i.test(blob))
      out.push("Possible ask amount in readable text — the ask belongs only in the sealed field, or blind triage is defeated.");
    if (/\b(severity|critical|high|medium|low)\b[^.\n]{0,20}\b(ask|amount)\b/i.test(blob))
      out.push("Check the text does not reveal the sealed severity/ask combination.");
    return out;
  }

  function qualityChecklist(f) {
    f = f || {};
    var items = [
      { key: "asset", ok: normalizeAsset(f.asset).length >= 3, label: "Affected asset named" },
      { key: "category", ok: !!text(f.category).trim(), label: "Category picked" },
      { key: "root", ok: text(f.rootCause).trim().length >= 20, label: "Root cause / broken invariant stated" },
      { key: "impact", ok: text(f.impact).trim().length >= 20, label: "Impact: who loses what" },
      { key: "steps", ok: text(f.steps).trim().length >= 40, label: "Reproducible steps / proof" },
      { key: "summary", ok: text(f.summary).trim().length >= 30, label: "Summary explains what is broken" },
    ];
    var done = items.filter(function (i) { return i.ok; }).length;
    return { items: items, done: done, total: items.length,
      ready: done >= 5 && items[0].ok && items[4].ok };
  }

  function nextAction(report, role) {
    if (!report) return "";
    var s = report.status;
    if (role === "researcher") {
      if (s === "needs_info") return "Reply needed";
      if (s === "approved") return "Claim available";
      if (s === "retesting") return "Retest: confirm the fix";
      if (s === "submitted" || s === "triaging") return "Waiting for Triager";
      if (s === "duplicate") return "Duplicate — first report wins";
      if (s === "rejected") return "Rejected — appeal once with new evidence";
      if (s === "resolved") return "Resolved";
      if (s === "claimed") return "Claimed";
    }
    if (role === "admin") {
      if (s === "submitted") return "Start triage";
      if (s === "triaging") return "Decide: approve blind / needs info / duplicate / reject";
      if (s === "needs_info") return "Waiting on Hunter";
      if (s === "retesting") return "Confirm retest";
      if (s === "approved") return "Approved — Hunter claims";
    }
    if (role === "program") {
      if (s === "approved" || s === "resolved") return "Request retest with a fix note";
      if (s === "submitted" || s === "triaging") return "Triager is judging — you cannot approve";
      if (s === "needs_info") return "Waiting on Hunter";
    }
    return "";
  }

  function csvCell(v) {
    var s = text(v).replace(/"/g, '""');
    // Spreadsheet formula injection guard for exported titles.
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s + '"';
  }
  function reportsCsv(reports) {
    var head = ["report_id", "project", "title", "status", "asset", "category",
      "submitted_at", "duplicate_of", "decision_category"];
    var lines = [head.join(",")];
    (reports || []).forEach(function (r) {
      lines.push([r.id, r.projects && r.projects.name, r.title, r.status,
        r.asset, r.category, r.created_at, r.duplicate_of, r.decision_category]
        .map(csvCell).join(","));
    });
    return lines.join("\n") + "\n";
  }

  var api = {
    LIMITS: LIMITS, normalizeAsset: normalizeAsset, tokens: tokens,
    fingerprint: fingerprint, similarity: similarity,
    possibleDuplicates: possibleDuplicates, submitQuota: submitQuota,
    leakageWarnings: leakageWarnings, qualityChecklist: qualityChecklist,
    nextAction: nextAction, reportsCsv: reportsCsv,
  };
  global.SealedScopeTriageIntel = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
