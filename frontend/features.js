// SealedScope feature layer (2027-01-01, all POVs — not design only):
// Hunter saved search + local alerts, Owner scope/rewards templates,
// Triager j/k keyboard queue, Dispute Center page, public receipt
// verifier (no wallet), project health score, plus small real tools
// on login/signup/profile/notifications/how/privacy pages.
// Pure helpers are unit-tested. Nothing here reads or renders a
// sealed ask/tier/amount; saved searches, templates and alerts are
// device-local (localStorage) and labelled as such.
(function (global) {
  "use strict";
  var DAY = 864e5;
  function str(v) { return String(v == null ? "" : v).trim(); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function escId(v) { return String(v == null ? "" : v); }

  // ---------- project health score (public facts only) ----------
  // Weighted 0-100. Inputs are published project fields only — no
  // report counts, no amounts, no activity timing beyond the public
  // updated_at freshness the directory already shows.
  function healthScore(pr, now) {
    pr = pr || {};
    var caps = Array.isArray(pr.tier_caps) ? pr.tier_caps.map(num) : [];
    var capsOk = caps.length >= 5 && caps[0] === 0 && caps[4] > 0 &&
      caps.every(function (c, i) { return i === 0 || c >= caps[i - 1]; });
    var sla = num(pr.sla_days);
    var slaPts = sla > 0 && sla <= 7 ? 10 : sla <= 14 && sla > 0 ? 7
      : sla <= 30 && sla > 0 ? 4 : sla > 0 ? 2 : 0;
    var t = Date.parse(pr.updated_at || pr.created_at || "");
    var age = isNaN(t) ? null : Math.max(0, ((now || Date.now()) - t) / DAY);
    var freshPts = age === null ? 0 : age <= 30 ? 5 : age <= 90 ? 3 : 1;
    // A field the query never loaded (undefined) is unknown, not a
    // zero: it leaves the denominator instead of faking a component 0
    // next to a healthy total (screenshot QA: Health 70, parts 0).
    function chk(label, value, points, max) {
      return { label: label, known: value !== undefined,
        points: value === undefined ? 0 : points, max: max };
    }
    var checks = [
      chk("Submissions open", pr.status, pr.status === "active" && pr.submissions_open !== false ? 20 : 0, 20),
      chk("Vault deployed", pr.vault_address, pr.vault_address ? 20 : 0, 20),
      chk("Scope published", pr.scope, str(pr.scope) ? 10 : 0, 10),
      chk("Out-of-scope published", pr.out_of_scope, str(pr.out_of_scope) ? 5 : 0, 5),
      chk("Safe harbor published", pr.safe_harbor, str(pr.safe_harbor) ? 10 : 0, 10),
      chk("Disclosure policy published", pr.disclosure_policy, str(pr.disclosure_policy) ? 5 : 0, 5),
      chk("Auditor disclosed", pr.auditor_address, pr.auditor_address ? 10 : 0, 10),
      chk("Triage SLA", pr.sla_days, slaPts, 10),
      chk("Tier caps valid (locked ceilings)", pr.tier_caps, capsOk ? 5 : 0, 5),
      chk("Recently updated", pr.updated_at || pr.created_at, freshPts, 5)
    ];
    // Score stays /100 over every component; unknown ones simply
    // read "not loaded" in the breakdown instead of a fake 0, and
    // the known parts always sum to the headline score.
    var score = checks.reduce(function (n, c) { return n + c.points; }, 0);
    return { score: score, max: 100, checks: checks,
      band: score >= 80 ? "Strong" : score >= 60 ? "Good"
        : score >= 40 ? "Fair" : "Setup needed",
      missing: checks.filter(function (c) { return c.known && c.points < c.max; })
        .map(function (c) { return c.label; }) };
  }

  // ---------- Hunter saved search + local alerts ----------
  var CHIPS = ["all", "active", "vault", "watching"];
  function normalizeCriteria(c) {
    c = c || {};
    function pick(v, allowed) { return allowed.indexOf(v) !== -1 ? v : ""; }
    return {
      query: str(c.query).slice(0, 120),
      chip: CHIPS.indexOf(c.chip) !== -1 ? c.chip : "all",
      sort: pick(c.sort, ["cap", "name", "sla", "newest", "health"]) || "cap",
      submissions: pick(c.submissions, ["open", "paused"]),
      vault: pick(c.vault, ["live", "pending"]),
      safeHarbor: pick(c.safeHarbor, ["yes", "no"]),
      minCap: pick(String(c.minCap || ""), ["100", "500", "2000", "10000"]),
      maxSla: pick(String(c.maxSla || ""), ["3", "7", "14"]),
      minHealth: pick(String(c.minHealth || ""), ["40", "60", "80"]),
      view: c.view === "grid" ? "grid" : "table"
    };
  }
  function maxCap(pr) {
    var caps = Array.isArray(pr && pr.tier_caps) ? pr.tier_caps.map(num) : [];
    return caps.length ? Math.max.apply(null, caps) : 0;
  }
  function subsOpen(pr) {
    return pr && pr.status === "active" && pr.submissions_open !== false;
  }
  function matchProject(pr, criteria, watchSet, now) {
    if (!pr) return false;
    var c = normalizeCriteria(criteria);
    var watch = watchSet || new Set();
    if (c.chip === "active" && !subsOpen(pr)) return false;
    if (c.chip === "vault" && !pr.vault_address) return false;
    if (c.chip === "watching" && !(watch.has(escId(pr.id)) || (pr.slug && watch.has(pr.slug)))) return false;
    if (c.submissions === "open" && !subsOpen(pr)) return false;
    if (c.submissions === "paused" && subsOpen(pr)) return false;
    if (c.vault === "live" && !pr.vault_address) return false;
    if (c.vault === "pending" && pr.vault_address) return false;
    if (c.safeHarbor === "yes" && !str(pr.safe_harbor)) return false;
    if (c.safeHarbor === "no" && str(pr.safe_harbor)) return false;
    if (c.minCap && maxCap(pr) < Number(c.minCap)) return false;
    if (c.maxSla && !(num(pr.sla_days) > 0 && num(pr.sla_days) <= Number(c.maxSla))) return false;
    if (c.minHealth && healthScore(pr, now).score < Number(c.minHealth)) return false;
    if (c.query) {
      var hay = (str(pr.name) + " " + str(pr.scope) + " " +
        str(pr.description) + " " + str(pr.slug)).toLowerCase();
      if (hay.indexOf(c.query.toLowerCase()) === -1) return false;
    }
    return true;
  }
  function matchingProjects(projects, criteria, watchSet, now) {
    return (projects || []).filter(function (pr) {
      return matchProject(pr, criteria, watchSet, now);
    });
  }
  function criteriaLabel(c) {
    c = normalizeCriteria(c);
    var bits = [];
    if (c.query) bits.push("“" + c.query + "”");
    if (c.chip !== "all") bits.push(c.chip);
    if (c.submissions) bits.push("submissions " + c.submissions);
    if (c.vault) bits.push("vault " + c.vault);
    if (c.safeHarbor) bits.push(c.safeHarbor === "yes" ? "safe harbor" : "no safe harbor");
    if (c.minCap) bits.push("cap ≥ " + c.minCap);
    if (c.maxSla) bits.push("SLA ≤ " + c.maxSla + "d");
    if (c.minHealth) bits.push("health ≥ " + c.minHealth);
    return bits.length ? bits.join(" · ") : "All opportunities";
  }
  function sanitizeSavedSearch(raw) {
    if (!raw || typeof raw !== "object") return null;
    var name = str(raw.name).slice(0, 60);
    if (!name) return null;
    function ids(v) {
      return (Array.isArray(v) ? v : []).map(escId).filter(Boolean).slice(0, 500);
    }
    return { id: escId(raw.id) || ("ss-" + Math.abs(name.split("").reduce(function (a, ch) {
        return (a * 31 + ch.charCodeAt(0)) | 0; }, 7))),
      name: name, criteria: normalizeCriteria(raw.criteria),
      alert: raw.alert !== false,
      seenIds: ids(raw.seenIds), pendingIds: ids(raw.pendingIds),
      createdAt: num(raw.createdAt) || null };
  }
  function upsertSavedSearch(list, item) {
    var clean = sanitizeSavedSearch(item);
    if (!clean) return (list || []).slice();
    var out = (list || []).map(sanitizeSavedSearch).filter(Boolean)
      .filter(function (s) { return s.name.toLowerCase() !== clean.name.toLowerCase(); });
    out.unshift(clean);
    return out.slice(0, 20);
  }
  // New matches = matching now, never seen, not already pending.
  function alertDiff(saved, projects, watchSet, now) {
    var s = sanitizeSavedSearch(saved);
    if (!s) return { matches: [], newOnes: [] };
    var matches = matchingProjects(projects, s.criteria, watchSet, now);
    var known = new Set(s.seenIds.concat(s.pendingIds));
    return { matches: matches,
      newOnes: matches.filter(function (pr) { return !known.has(escId(pr.id)); }) };
  }

  // ---------- Owner scope / rewards templates ----------
  var OWNER_TEMPLATES = [
    { id: "contracts", name: "Smart contracts (testnet)",
      description: "Confidential bug-bounty program for our contracts. Sealed asks, blind triage, payout = min(ask, cap).",
      scope: "In scope: the deployed testnet contracts and their public functions listed on this page. Test on BSC testnet / fork only, dummy data, reproducible proof. Never touch real funds or other users' data.",
      out_of_scope: "Third-party services, social engineering, DoS, already-known issues, mainnet testing.",
      safe_harbor: "Good-faith testing inside the published scope will not be pursued legally. Stop at proof, do not move or lock other people's funds.",
      disclosure_policy: "Coordinated disclosure after a fix ships or 90 days, whichever comes first. Reports are never published by default.",
      sla_days: 7, tier_caps: "0,100,500,2000,10000" },
    { id: "webapp", name: "Web app / API",
      description: "Sealed bug-bounty program for our web app and API. Reports stay private; asks and tiers stay sealed.",
      scope: "In scope: the app and API hosts listed on this page, your own test accounts only. Reproducible proof with dummy data. Never access other users' data.",
      out_of_scope: "Third-party services, social engineering, phishing, DoS, spam, already-known issues.",
      safe_harbor: "Good-faith testing inside the published scope with your own accounts will not be pursued legally.",
      disclosure_policy: "Coordinated disclosure after a fix ships or 90 days, whichever comes first.",
      sla_days: 7, tier_caps: "0,100,500,2000,10000" },
    { id: "lean", name: "Lean starter (small caps, fast SLA)",
      description: "Small sealed program: modest caps, fast triage, first valid report of a root cause wins.",
      scope: "In scope: only the targets listed on this page. Dummy/testnet proof only, reproducible steps required.",
      out_of_scope: "Everything not listed, third-party services, DoS, social engineering.",
      safe_harbor: "Good-faith in-scope testing will not be pursued legally.",
      disclosure_policy: "Coordinated disclosure after fix or 60 days.",
      sla_days: 3, tier_caps: "0,50,200,1000,5000" }
  ];
  var TEMPLATE_FIELDS = ["description", "scope", "out_of_scope",
    "safe_harbor", "disclosure_policy", "sla_days", "tier_caps"];
  function sanitizeTemplate(raw) {
    if (!raw || typeof raw !== "object" || !str(raw.name)) return null;
    var out = { id: escId(raw.id) || ("tpl-" + Date.now()),
      name: str(raw.name).slice(0, 60) };
    TEMPLATE_FIELDS.forEach(function (f) {
      out[f] = f === "sla_days" ? Math.min(90, Math.max(1, num(raw[f]) || 7))
        : str(raw[f]).slice(0, 5000);
    });
    if (!/^\d+(,\d+){4}$/.test(out.tier_caps.replace(/\s/g, "")))
      out.tier_caps = "0,100,500,2000,10000";
    return out;
  }
  // Fill empty fields only, unless overwrite is explicit — a template
  // must never silently clobber an Owner's published scope text.
  function mergeTemplate(current, template, overwrite) {
    var tpl = sanitizeTemplate(template);
    var out = {}, filled = [], kept = [];
    TEMPLATE_FIELDS.forEach(function (f) {
      var cur = current ? current[f] : "";
      var empty = cur == null || str(cur) === "" ||
        (f === "sla_days" && !num(cur));
      if (tpl && (overwrite || empty)) { out[f] = tpl[f]; filled.push(f); }
      else { out[f] = cur; kept.push(f); }
    });
    return { values: out, filled: filled, kept: kept };
  }

  // ---------- Triager keyboard queue ----------
  function keyAction(key, opts) {
    opts = opts || {};
    if (opts.typing || opts.modifier) return null;
    if (key === "j" || key === "J") return "next";
    if (key === "k" || key === "K") return "prev";
    if (key === "o" || key === "O") return "open";
    if (key === "?") return "help";
    return null;
  }
  function nextIndex(current, delta, count) {
    if (!count || count < 1) return -1;
    if (current < 0) return delta > 0 ? 0 : count - 1;
    return Math.min(count - 1, Math.max(0, current + delta));
  }
  function isTypingTarget(t) {
    return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" ||
      t.tagName === "SELECT" || t.isContentEditable);
  }

  // ---------- Dispute Center ----------
  function disputeSummary(list, now) {
    var rows = list || [];
    var open = rows.filter(function (d) { return d.status === "open"; });
    var oldest = null;
    open.forEach(function (d) {
      var t = Date.parse(d.created_at || "");
      if (!isNaN(t)) {
        var age = Math.max(0, Math.floor(((now || Date.now()) - t) / DAY));
        if (oldest === null || age > oldest) oldest = age;
      }
    });
    return { total: rows.length, open: open.length,
      upheld: rows.filter(function (d) { return d.status === "upheld"; }).length,
      overturned: rows.filter(function (d) { return d.status === "overturned"; }).length,
      oldestOpenDays: oldest };
  }
  function sortDisputes(list) {
    var rank = { open: 0, overturned: 1, upheld: 2 };
    return (list || []).slice().sort(function (a, b) {
      var r = (rank[a.status] == null ? 3 : rank[a.status]) -
        (rank[b.status] == null ? 3 : rank[b.status]);
      if (r) return r;
      return (Date.parse(a.created_at || "") || 0) -
        (Date.parse(b.created_at || "") || 0);
    });
  }
  function disputeAgeDays(d, now) {
    var t = Date.parse((d && d.created_at) || "");
    if (isNaN(t)) return null;
    var end = d.status === "open" ? (now || Date.now())
      : (Date.parse(d.resolved_at || "") || now || Date.now());
    return Math.max(0, Math.floor((end - t) / DAY));
  }

  // ---------- Public receipt verifier ----------
  function parseReceiptParams(hash) {
    var m = /^#\/receipt(?:\?(.*))?$/.exec(String(hash || ""));
    var out = { vault: "", report: "", auditor: "", tx: "" };
    if (!m || !m[1]) return out;
    m[1].split("&").forEach(function (pair) {
      var kv = pair.split("=");
      var k = decodeURIComponent(kv[0] || "");
      var v = decodeURIComponent((kv.slice(1).join("=") || "").replace(/\+/g, " "));
      if (k in out) out[k] = v.trim();
    });
    return out;
  }
  function receiptShareHash(p) {
    p = p || {};
    var bits = [];
    ["vault", "report", "auditor", "tx"].forEach(function (k) {
      if (str(p[k])) bits.push(k + "=" + encodeURIComponent(str(p[k])));
    });
    return "#/receipt" + (bits.length ? "?" + bits.join("&") : "");
  }
  function validateReceiptInputs(p) {
    p = p || {};
    if (!/^0x[0-9a-fA-F]{40}$/.test(str(p.vault)))
      return "Enter the vault address (0x…, 40 hex) — it is public on the project page.";
    if (str(p.report) && !/^\d+$/.test(str(p.report)))
      return "Report ID is the on-chain number (digits only), or leave it empty.";
    if (str(p.auditor) && !/^0x[0-9a-fA-F]{40}$/.test(str(p.auditor)))
      return "Expected auditor must be a wallet address (0x…) or empty.";
    if (str(p.tx) && !/^0x[0-9a-fA-F]{64}$/.test(str(p.tx)))
      return "Claim tx hash must be 0x + 64 hex, or empty.";
    return null;
  }
  function receiptVerdict(checks) {
    var rows = checks || [];
    var pass = rows.filter(function (c) { return c.pass; }).length;
    return { pass: pass, total: rows.length,
      ok: rows.length > 0 && pass === rows.length,
      label: !rows.length ? "Not checked yet"
        : pass === rows.length ? "Binding verified — amount stays sealed"
        : "Binding NOT verified — " + (rows.length - pass) + " check(s) failed" };
  }

  // ---------- small tools: auth / profile / notifications / FAQ ----------
  function passwordStrength(pw) {
    pw = String(pw || "");
    var score = 0;
    if (pw.length >= 6) score++;
    if (pw.length >= 10) score++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
    if (/\d/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    return { score: score, max: 5,
      label: pw.length < 6 ? "Too short — at least 6 characters"
        : score <= 2 ? "Weak" : score === 3 ? "Okay"
        : score === 4 ? "Strong" : "Very strong" };
  }
  function profileCompleteness(f) {
    f = f || {};
    var checks = [
      { label: "Pseudonym", ok: !!str(f.pseudonym) },
      { label: "Wallet address", ok: /^0x[0-9a-fA-F]{40}$/.test(str(f.wallet)) },
      { label: "Bio", ok: !!str(f.bio) },
      { label: "Skills", ok: !!str(f.skills) }
    ];
    var done = checks.filter(function (c) { return c.ok; }).length;
    return { done: done, total: checks.length,
      pct: Math.round(done / checks.length * 100), checks: checks,
      missing: checks.filter(function (c) { return !c.ok; })
        .map(function (c) { return c.label; }) };
  }
  function filterNotifications(rows, mode, query) {
    var q = str(query).toLowerCase();
    return (rows || []).filter(function (r) {
      if (mode === "unread" && r.read) return false;
      if (q && str(r.text).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }
  function faqMatches(text, query) {
    var q = str(query).toLowerCase();
    return !q || str(text).toLowerCase().indexOf(q) !== -1;
  }

  var api = { healthScore: healthScore, normalizeCriteria: normalizeCriteria,
    matchProject: matchProject, matchingProjects: matchingProjects,
    criteriaLabel: criteriaLabel, sanitizeSavedSearch: sanitizeSavedSearch,
    upsertSavedSearch: upsertSavedSearch, alertDiff: alertDiff,
    OWNER_TEMPLATES: OWNER_TEMPLATES, TEMPLATE_FIELDS: TEMPLATE_FIELDS,
    sanitizeTemplate: sanitizeTemplate, mergeTemplate: mergeTemplate,
    keyAction: keyAction, nextIndex: nextIndex, isTypingTarget: isTypingTarget,
    disputeSummary: disputeSummary, sortDisputes: sortDisputes,
    disputeAgeDays: disputeAgeDays, parseReceiptParams: parseReceiptParams,
    receiptShareHash: receiptShareHash,
    validateReceiptInputs: validateReceiptInputs,
    receiptVerdict: receiptVerdict, passwordStrength: passwordStrength,
    profileCompleteness: profileCompleteness,
    filterNotifications: filterNotifications, faqMatches: faqMatches };
  global.SealedScopeFeatures = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  var doc = document;
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function store(key, fallback) {
    try {
      var v = JSON.parse(global.localStorage.getItem(key) || "null");
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { global.localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function bridge() { return global.SealedScopeBridge || null; }

  // ===== Hunter saved search + local alerts (Opportunities) =====
  var SAVED_KEY = "sealedscope.savedSearches.v1";
  var lastProjects = [], lastWatch = new Set();
  function savedList() {
    return (store(SAVED_KEY, []) || []).map(sanitizeSavedSearch).filter(Boolean);
  }
  function currentCriteria() {
    function v(id) { var n = doc.getElementById(id); return n ? n.value : ""; }
    var chip = doc.querySelector("[data-project-filter].on");
    var grid = doc.getElementById("sbViewGrid");
    return normalizeCriteria({
      query: v("sbProjectSearch"), sort: v("sbProjectSort"),
      chip: chip ? chip.dataset.projectFilter : "all",
      submissions: v("sbFilterSubmissions"), vault: v("sbFilterVault"),
      safeHarbor: v("sbFilterSafeHarbor"), minCap: v("sbFilterMinCap"),
      maxSla: v("sbFilterMaxSla"), minHealth: v("sbFilterMinHealth"),
      view: grid && grid.getAttribute("aria-pressed") === "true" ? "grid" : "table"
    });
  }
  function applyCriteria(c) {
    c = normalizeCriteria(c);
    function set(id, value, event) {
      var n = doc.getElementById(id);
      if (!n) return;
      n.value = value;
      n.dispatchEvent(new global.Event(event, { bubbles: true }));
    }
    var chip = doc.querySelector('[data-project-filter="' + c.chip + '"]');
    if (chip && !chip.hidden) chip.click();
    set("sbFilterSubmissions", c.submissions, "change");
    set("sbFilterVault", c.vault, "change");
    set("sbFilterSafeHarbor", c.safeHarbor, "change");
    set("sbFilterMinCap", c.minCap, "change");
    set("sbFilterMaxSla", c.maxSla, "change");
    set("sbFilterMinHealth", c.minHealth, "change");
    set("sbProjectSort", c.sort, "change");
    var viewBtn = doc.getElementById(c.view === "grid" ? "sbViewGrid" : "sbViewTable");
    if (viewBtn) viewBtn.click();
    set("sbProjectSearch", c.query, "input");
  }
  function renderSavedSearch() {
    var mount = doc.getElementById("sbSavedSearchList");
    var banner = doc.getElementById("sbSavedSearchAlert");
    if (!mount) return;
    var list = savedList();
    mount.textContent = "";
    if (!list.length) {
      mount.appendChild(el("p", "hint small",
        "No saved searches yet. Set search/filters above, name it, save — new matching projects alert you here on this device."));
    }
    list.forEach(function (s) {
      var diff = alertDiff(s, lastProjects, lastWatch);
      var row = el("div", "feat-row");
      var main = el("button", "feat-row-main");
      main.type = "button";
      main.append(el("b", null, s.name),
        el("span", "hint small", criteriaLabel(s.criteria) + " · " +
          diff.matches.length + " match" + (diff.matches.length === 1 ? "" : "es") +
          (s.pendingIds.length ? " · " + s.pendingIds.length + " new" : "")));
      main.onclick = function () {
        applyCriteria(s.criteria);
        var all = savedList().map(function (x) {
          if (x.id !== s.id) return x;
          x.seenIds = Array.from(new Set(x.seenIds.concat(x.pendingIds,
            diff.matches.map(function (p) { return escId(p.id); }))));
          x.pendingIds = [];
          return x;
        });
        save(SAVED_KEY, all); renderSavedSearch();
      };
      var alertBtn = el("button", "chip" + (s.alert ? " on" : ""),
        s.alert ? "Alert on" : "Alert off");
      alertBtn.type = "button";
      alertBtn.setAttribute("aria-pressed", s.alert ? "true" : "false");
      alertBtn.onclick = function () {
        save(SAVED_KEY, savedList().map(function (x) {
          if (x.id === s.id) x.alert = !x.alert;
          return x;
        }));
        renderSavedSearch();
      };
      var del = el("button", "chip", "Delete");
      del.type = "button";
      del.onclick = function () {
        save(SAVED_KEY, savedList().filter(function (x) { return x.id !== s.id; }));
        renderSavedSearch();
      };
      row.append(main, alertBtn, del);
      mount.appendChild(row);
    });
    if (banner) {
      var pending = list.filter(function (s) { return s.alert && s.pendingIds.length; });
      banner.hidden = !pending.length;
      banner.textContent = "";
      if (pending.length) {
        banner.appendChild(el("b", null, "New matches: " + pending.map(function (s) {
          return s.name + " (" + s.pendingIds.length + ")";
        }).join(", ") + " — tap the saved search to see them."));
        var dismiss = el("button", "chip", "Dismiss");
        dismiss.type = "button";
        dismiss.onclick = function () {
          save(SAVED_KEY, savedList().map(function (x) {
            x.seenIds = Array.from(new Set(x.seenIds.concat(x.pendingIds)));
            x.pendingIds = [];
            return x;
          }));
          renderSavedSearch();
        };
        banner.appendChild(dismiss);
      }
    }
  }
  function checkSavedAlerts() {
    var list = savedList(), changed = false, fresh = [];
    list.forEach(function (s) {
      if (!s.alert) return;
      var diff = alertDiff(s, lastProjects, lastWatch);
      if (diff.newOnes.length) {
        s.pendingIds = Array.from(new Set(s.pendingIds.concat(
          diff.newOnes.map(function (p) { return escId(p.id); }))));
        changed = true;
        fresh.push(s.name + ": " + diff.newOnes.length + " new");
      }
    });
    if (changed) {
      save(SAVED_KEY, list);
      if (global.Notification && global.Notification.permission === "granted" &&
          doc.hidden) {
        try {
          new global.Notification("SealedScope — new matching projects",
            { body: fresh.join(", ") + ". Local alert, this device only." });
        } catch (e) {}
      }
    }
    renderSavedSearch();
  }
  function wireSavedSearch() {
    var saveBtn = doc.getElementById("sbSaveSearch");
    if (!saveBtn) return;
    saveBtn.onclick = function () {
      var nameEl = doc.getElementById("sbSavedSearchName");
      var criteria = currentCriteria();
      var name = str(nameEl && nameEl.value) || criteriaLabel(criteria);
      var seen = matchingProjects(lastProjects, criteria, lastWatch)
        .map(function (p) { return escId(p.id); });
      save(SAVED_KEY, upsertSavedSearch(savedList(), {
        id: "ss-" + Date.now(), name: name, criteria: criteria,
        alert: true, seenIds: seen, pendingIds: [], createdAt: Date.now()
      }));
      if (nameEl) nameEl.value = "";
      var st = doc.getElementById("sbSavedSearchStatus");
      if (st) st.textContent = "Saved “" + name + "” on this device. " +
        "Alerts check when the directory loads here — no email, no server copy.";
      renderSavedSearch();
    };
    var notifBtn = doc.getElementById("sbSavedSearchNotify");
    if (notifBtn) {
      var paint = function () {
        notifBtn.hidden = !global.Notification ||
          global.Notification.permission === "granted";
      };
      paint();
      notifBtn.onclick = function () {
        if (global.Notification) global.Notification.requestPermission().then(paint);
      };
    }
    global.addEventListener("sealedscope:projects", function (e) {
      lastProjects = (e.detail && e.detail.projects) || [];
      lastWatch = new Set((e.detail && e.detail.watchIds) || []);
      checkSavedAlerts();
    });
    renderSavedSearch();
  }

  // ===== Owner templates =====
  var TPL_KEY = "sealedscope.ownerTemplates.v1";
  var FIELD_IDS = { description: "sbProjDesc", scope: "sbProjScope",
    out_of_scope: "sbProjOutScope", safe_harbor: "sbProjSafeHarbor",
    disclosure_policy: "sbProjDisclosure", sla_days: "sbProjSla",
    tier_caps: "sbProjCaps" };
  function ownTemplates() {
    return (store(TPL_KEY, []) || []).map(sanitizeTemplate).filter(Boolean);
  }
  function wireOwnerTemplates() {
    var select = doc.getElementById("sbTemplateSelect");
    if (!select) return;
    var status = doc.getElementById("sbTemplateStatus");
    function paint() {
      var cur = select.value;
      select.textContent = "";
      OWNER_TEMPLATES.concat(ownTemplates()).forEach(function (t) {
        var o = doc.createElement("option");
        o.value = t.id; o.textContent = t.name;
        select.appendChild(o);
      });
      if (cur) select.value = cur;
    }
    function picked() {
      return OWNER_TEMPLATES.concat(ownTemplates())
        .filter(function (t) { return t.id === select.value; })[0] || null;
    }
    paint();
    var applyBtn = doc.getElementById("sbTemplateApply");
    if (applyBtn) applyBtn.onclick = function () {
      var tpl = picked();
      if (!tpl) return;
      var current = {};
      TEMPLATE_FIELDS.forEach(function (f) {
        var n = doc.getElementById(FIELD_IDS[f]);
        current[f] = n ? n.value : "";
      });
      var overwrite = doc.getElementById("sbTemplateOverwrite");
      var merged = mergeTemplate(current, tpl, !!(overwrite && overwrite.checked));
      merged.filled.forEach(function (f) {
        var n = doc.getElementById(FIELD_IDS[f]);
        if (n) {
          n.value = merged.values[f];
          n.dispatchEvent(new global.Event("input", { bubbles: true }));
        }
      });
      if (status) status.textContent = "Template “" + tpl.name + "” filled " +
        merged.filled.length + " field(s)" +
        (merged.kept.length && !(overwrite && overwrite.checked)
          ? "; kept your existing " + merged.kept.join(", ") +
            " (tick overwrite to replace)" : "") +
        ". Review scope/caps before saving — caps lock at vault deploy.";
    };
    var saveBtn = doc.getElementById("sbTemplateSave");
    if (saveBtn) saveBtn.onclick = function () {
      var nameEl = doc.getElementById("sbTemplateName");
      var raw = { id: "tpl-" + Date.now(), name: str(nameEl && nameEl.value) };
      TEMPLATE_FIELDS.forEach(function (f) {
        var n = doc.getElementById(FIELD_IDS[f]);
        raw[f] = n ? n.value : "";
      });
      var tpl = sanitizeTemplate(raw);
      if (!tpl) {
        if (status) status.textContent = "Name your template first.";
        return;
      }
      var list = ownTemplates().filter(function (t) {
        return t.name.toLowerCase() !== tpl.name.toLowerCase();
      });
      list.unshift(tpl);
      save(TPL_KEY, list.slice(0, 20));
      if (nameEl) nameEl.value = "";
      paint(); select.value = tpl.id;
      if (status) status.textContent = "Saved template “" + tpl.name +
        "” on this device.";
    };
    var delBtn = doc.getElementById("sbTemplateDelete");
    if (delBtn) delBtn.onclick = function () {
      var tpl = picked();
      if (!tpl || OWNER_TEMPLATES.some(function (t) { return t.id === tpl.id; })) {
        if (status) status.textContent = "Built-in templates cannot be deleted.";
        return;
      }
      save(TPL_KEY, ownTemplates().filter(function (t) { return t.id !== tpl.id; }));
      paint();
      if (status) status.textContent = "Deleted template “" + tpl.name + "”.";
    };
  }

  // ===== Triager j/k keyboard queue =====
  function wireTriageKeys() {
    var status = doc.getElementById("sbTriageKeyStatus");
    doc.addEventListener("keydown", function (e) {
      if (!doc.body || doc.body.dataset.page !== "admin") return;
      var action = keyAction(e.key, {
        typing: isTypingTarget(e.target),
        modifier: e.metaKey || e.ctrlKey || e.altKey
      });
      if (!action) return;
      if (action === "help") {
        if (status) status.textContent =
          "Keys: j next · k previous · o or Enter open · / search. " +
          "Approve/reject stay deliberate clicks with a written reason — never keyboard-bulked.";
        return;
      }
      var rows = Array.prototype.slice.call(doc.querySelectorAll(
        "#sbReports .sb-report"))
        .filter(function (n) { return n.offsetParent !== null; });
      if (!rows.length) return;
      e.preventDefault();
      var cur = rows.indexOf(doc.activeElement);
      if (action === "open") {
        if (cur !== -1) rows[cur].click();
        return;
      }
      var next = nextIndex(cur, action === "next" ? 1 : -1, rows.length);
      rows.forEach(function (r) { r.classList.remove("kb-focus"); });
      rows[next].classList.add("kb-focus");
      rows[next].focus({ preventScroll: true });
      rows[next].scrollIntoView({ block: "nearest" });
      if (status) status.textContent = "Report " + (next + 1) + " of " +
        rows.length + " — o/Enter opens, j/k moves.";
    });
  }

  // ===== Dispute Center page =====
  var disputeFilter = "open";
  function renderDisputes(rows, reportsById, projectsById, me) {
    var mount = doc.getElementById("sbDisputeList");
    var stats = doc.getElementById("sbDisputeStats");
    if (!mount) return;
    var s = disputeSummary(rows);
    if (disputeFilter === "open" && !s.open && rows.length)
      disputeFilter = "all";
    if (stats) stats.hidden = !rows.length;
    if (stats && rows.length) {
      stats.textContent = "";
      [["Open", s.open], ["Upheld", s.upheld], ["Overturned", s.overturned],
       ["Oldest open", s.oldestOpenDays === null ? "—" : s.oldestOpenDays + "d"]]
        .forEach(function (pair) {
          var f = el("div", "stat");
          f.append(el("b", null, String(pair[1])), el("span", null, pair[0]));
          stats.appendChild(f);
        });
    }
    doc.querySelectorAll("[data-dispute-filter]").forEach(function (chip) {
      var f = chip.dataset.disputeFilter;
      var n = f === "all" ? rows.length
        : rows.filter(function (d) { return d.status === f; }).length;
      chip.textContent = f.charAt(0).toUpperCase() + f.slice(1) + " " + n;
      var on = f === disputeFilter;
      chip.classList.toggle("on", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    });
    mount.textContent = "";
    var shown = sortDisputes(rows).filter(function (d) {
      return disputeFilter === "all" || d.status === disputeFilter;
    });
    if (!shown.length) {
      mount.appendChild(el("p", "empty-state",
        disputeFilter === "open"
          ? "No open disputes. A Hunter appeals once, with new evidence, from the report page — it lands here for a second reviewer."
          : "No " + disputeFilter + " disputes yet."));
      return;
    }
    shown.forEach(function (d) {
      var report = reportsById[d.report_id] || {};
      var project = projectsById[report.project_id] || {};
      var card = el("article", "box dispute-card");
      var head = el("div", "feat-row");
      head.append(el("b", null, report.title || "Report"),
        el("span", "badge", d.status),
        el("span", "hint small", (project.name || "Project") + " · " +
          disputeAgeDays(d) + "d" + (d.status === "open" ? " waiting" : "")));
      card.appendChild(head);
      card.appendChild(el("p", "hint small", "Appeal: " + d.reason));
      if (d.resolution_reason)
        card.appendChild(el("p", "hint small",
          "Resolution: " + d.resolution_reason));
      card.appendChild(el("p", "hint small",
        "Claim stays frozen in web state while open (on-chain claim is not locked — honest limit). " +
        "The original decider cannot resolve their own decision."));
      card.appendChild(el("p", "row-workflow", d.status === "open"
        ? "Next: second reviewer resolves with a written reason · Who: " +
          (me && me.role === "admin" ? "You (unless you made the original decision)" : "Second reviewer") +
          " · Deadline: no fixed mediation deadline (" + disputeAgeDays(d) + "d waiting)"
        : "Next: done — " + d.status + " · Who: No one · Deadline: closed"));
      var acts = el("div", "btn-row");
      var openBtn = el("button", "retry", "Open report");
      openBtn.type = "button";
      openBtn.onclick = function () {
        var b = bridge();
        var rolePage = me && me.role === "admin" ? "admin"
          : me && me.role === "program" ? "program" : "researcher";
        global.location.hash = "#/" + rolePage;
        if (b && b.openReport) setTimeout(function () { b.openReport(d.report_id); }, 60);
      };
      acts.appendChild(openBtn);
      card.appendChild(acts);
      if (me && me.role === "admin" && d.status === "open") {
        var input = el("input");
        input.type = "text"; input.maxLength = 1000;
        input.placeholder = "Resolution reason (written, required)";
        input.setAttribute("aria-label", "Resolution reason");
        var row = el("div", "btn-row");
        [["upheld", "Uphold decision"], ["overturned", "Overturn"]].forEach(function (pair) {
          var btn = el("button", null, pair[1]);
          btn.type = "button";
          btn.onclick = async function () {
            var b = bridge();
            var st = doc.getElementById("sbDisputeCenterStatus");
            if (!b || !b.client) return;
            if (str(input.value).length < 3) {
              if (st) st.textContent = "Write a resolution reason first.";
              return;
            }
            btn.disabled = true;
            var res = await b.client().rpc("resolve_dispute", {
              p_dispute: d.id, p_outcome: pair[0], p_reason: str(input.value)
            });
            btn.disabled = false;
            if (res.error) {
              if (st) st.textContent = "Resolve failed: " + res.error.message;
              return;
            }
            if (st) st.textContent = pair[0] === "overturned"
              ? "Overturned — re-decide the report with the status/tier tools; that logs a fresh decision."
              : "Upheld. The original decision stands.";
            loadDisputes();
          };
          row.appendChild(btn);
        });
        card.append(input, row);
      }
      mount.appendChild(card);
    });
  }
  async function loadDisputes() {
    var mount = doc.getElementById("sbDisputeList");
    var st = doc.getElementById("sbDisputeCenterStatus");
    if (!mount) return;
    var b = bridge();
    if (!b || !b.client || !b.me || !b.me()) {
      mount.textContent = "";
      mount.appendChild(el("p", "empty-state",
        "Sign in to see disputes you are part of — Hunter, Project Owner and assigned Triagers only (server-enforced)."));
      return;
    }
    mount.textContent = "";
    mount.appendChild(el("div", "skeleton"));
    var sb = b.client();
    var res = await sb.from("report_disputes")
      .select("id,report_id,reason,status,created_at,resolved_at,resolution_reason")
      .order("created_at", { ascending: true });
    if (res.error) {
      mount.textContent = "";
      mount.appendChild(el("p", "empty-state",
        "Disputes could not load: " + res.error.message));
      return;
    }
    var rows = res.data || [];
    var reportsById = {}, projectsById = {};
    if (rows.length) {
      var ids = rows.map(function (d) { return d.report_id; });
      var rr = await sb.from("reports").select("id,title,status,project_id")
        .in("id", ids);
      (rr.data || []).forEach(function (r) { reportsById[r.id] = r; });
      var pids = Array.from(new Set((rr.data || []).map(function (r) {
        return r.project_id;
      }).filter(Boolean)));
      if (pids.length) {
        var pp = await sb.from("projects").select("id,name,slug").in("id", pids);
        (pp.data || []).forEach(function (p) { projectsById[p.id] = p; });
      }
    }
    if (st) st.textContent = rows.length
      ? "One appeal per report. Second reviewer resolves; original decider is blocked by the server."
      : "";
    renderDisputes(rows, reportsById, projectsById, b.me());
  }
  function wireDisputes() {
    if (!doc.getElementById("sbDisputeList")) return;
    doc.querySelectorAll("[data-dispute-filter]").forEach(function (chip) {
      chip.onclick = function () {
        disputeFilter = chip.dataset.disputeFilter;
        loadDisputes();
      };
    });
    var refresh = doc.getElementById("sbDisputeRefresh");
    if (refresh) refresh.onclick = loadDisputes;
    global.addEventListener("hashchange", function () {
      if (/^#\/disputes/.test(global.location.hash || "")) loadDisputes();
    });
    if (/^#\/disputes/.test(global.location.hash || "")) loadDisputes();
  }

  // ===== Public receipt verifier (no wallet, shareable) =====
  function receiptInputs() {
    function v(id) { var n = doc.getElementById(id); return n ? str(n.value) : ""; }
    return { vault: v("rcVault"), report: v("rcReport"),
      auditor: v("rcAuditor"), tx: v("rcTx") };
  }
  function fillReceipt(p) {
    [["rcVault", p.vault], ["rcReport", p.report],
     ["rcAuditor", p.auditor], ["rcTx", p.tx]].forEach(function (pair) {
      var n = doc.getElementById(pair[0]);
      if (n && pair[1]) n.value = pair[1];
    });
  }
  function wireReceipt() {
    var btn = doc.getElementById("rcVerify");
    if (!btn) return;
    fillReceipt(parseReceiptParams(global.location.hash));
    global.addEventListener("hashchange", function () {
      if (/^#\/receipt/.test(global.location.hash || ""))
        fillReceipt(parseReceiptParams(global.location.hash));
    });
    var copyBtn = doc.getElementById("rcCopyLink");
    if (copyBtn) copyBtn.onclick = async function () {
      var link = global.location.origin + global.location.pathname +
        receiptShareHash(receiptInputs());
      var st = doc.getElementById("rcStatus");
      try {
        await global.navigator.clipboard.writeText(link);
        if (st) st.textContent = "Share link copied — anyone can verify the binding, nobody can open the amount from it.";
      } catch (e) {
        if (st) st.textContent = "Copy this link: " + link;
      }
    };
    btn.onclick = async function () {
      var out = doc.getElementById("rcResult");
      var st = doc.getElementById("rcStatus");
      var p = receiptInputs();
      var err = validateReceiptInputs(p);
      out.textContent = "";
      if (err) { if (st) st.textContent = err; return; }
      var V = global.SealedScopeVault, R = global.SealedScopeRoleFeatures;
      if (!V || !R) { if (st) st.textContent = "Verifier still loading — retry in a second."; return; }
      btn.disabled = true;
      if (st) st.textContent = "Reading BSC testnet (public data only)…";
      try {
        var vault = await V.readVault(p.vault);
        var report = p.report === "" ? null
          : await V.readReport(p.vault, Number(p.report));
        var checks = R.bindingChecks(vault, report, p.auditor, p.tx);
        var verdict = receiptVerdict(checks);
        var head = el("p", "rf-check " + (verdict.ok ? "rf-good" : "rf-bad"),
          (verdict.ok ? "✓ " : "✗ ") + verdict.label +
          " (" + verdict.pass + "/" + verdict.total + ")");
        out.appendChild(head);
        checks.forEach(function (c) {
          out.appendChild(el("p", "rf-check " + (c.pass ? "rf-good" : "rf-bad"),
            (c.pass ? "✓ " : "✗ ") + c.label));
        });
        var links = el("p", "hint small");
        var va = el("a", null, "Vault on BscScan ↗");
        va.href = "https://testnet.bscscan.com/address/" + p.vault;
        va.target = "_blank"; va.rel = "noopener";
        links.appendChild(va);
        if (p.tx) {
          links.appendChild(doc.createTextNode(" · "));
          var ta = el("a", null, "Claim tx on BscScan ↗");
          ta.href = "https://testnet.bscscan.com/tx/" + p.tx;
          ta.target = "_blank"; ta.rel = "noopener";
          links.appendChild(ta);
        }
        out.append(links, el("p", "hint small",
          "No wallet, no signature, no amount opened. Only the Hunter and the disclosed Auditor wallet can decrypt the receipt."));
        if (st) st.textContent = "";
        global.history.replaceState(null, "",
          global.location.pathname + receiptShareHash(p));
      } catch (e) {
        if (st) st.textContent = "Verify failed: " + V.friendlyError(e);
      } finally { btn.disabled = false; }
    };
  }

  // ===== login / signup tools =====
  function wireAuthTools() {
    [["sbPassword", "sbPasswordToggle"], ["sbUpPassword", "sbUpPasswordToggle"]]
      .forEach(function (pair) {
        var input = doc.getElementById(pair[0]);
        var toggle = doc.getElementById(pair[1]);
        if (!input || !toggle) return;
        toggle.onclick = function () {
          var show = input.type === "password";
          input.type = show ? "text" : "password";
          toggle.textContent = show ? "Hide" : "Show";
          toggle.setAttribute("aria-pressed", show ? "true" : "false");
          input.focus();
        };
        input.addEventListener("keyup", function (e) {
          var warn = doc.getElementById(pair[0] + "Caps");
          if (warn && e.getModifierState)
            warn.hidden = !e.getModifierState("CapsLock");
        });
      });
    var up = doc.getElementById("sbUpPassword");
    var meter = doc.getElementById("sbUpPasswordMeter");
    if (up && meter) {
      var paint = function () {
        var s = passwordStrength(up.value);
        meter.textContent = "";
        var bar = el("span", "feat-meter");
        var fill = el("span", "feat-meter-fill");
        fill.style.width = (s.score / s.max * 100) + "%";
        bar.appendChild(fill);
        meter.append(bar, el("span", "hint small",
          up.value ? s.label + " — longer beats clever; never reuse a wallet password."
            : "At least 6 characters. Longer beats clever."));
      };
      up.addEventListener("input", paint);
      paint();
    }
  }

  // ===== profile completeness =====
  function wireProfileTools() {
    var mount = doc.getElementById("sbProfileCompleteness");
    if (!mount) return;
    function paint() {
      function v(id) { var n = doc.getElementById(id); return n ? n.value : ""; }
      var c = profileCompleteness({ pseudonym: v("sbPseudonym"),
        wallet: v("sbProfileWallet"), bio: v("sbBio"), skills: v("sbSkills") });
      mount.textContent = "";
      var bar = el("span", "feat-meter");
      var fill = el("span", "feat-meter-fill");
      fill.style.width = c.pct + "%";
      bar.appendChild(fill);
      mount.append(el("b", null, "Profile " + c.pct + "% complete"),
        bar, el("span", "hint small", c.missing.length
          ? "Missing: " + c.missing.join(", ") +
            ". Bio/skills show publicly only if you opt in below."
          : "Complete. Bio/skills show publicly only if you opt in below."));
    }
    ["sbPseudonym", "sbProfileWallet", "sbBio", "sbSkills"].forEach(function (id) {
      var n = doc.getElementById(id);
      if (n) n.addEventListener("input", paint);
    });
    // Profile fields fill async (loadMyProfile) with no input
    // event, and Settings is where most users land — repaint on
    // both routes with retries so a filled pseudonym never reads
    // as "Profile 0% complete".
    function repaint() {
      [0, 400, 1200, 2500].forEach(function (ms) {
        setTimeout(paint, ms);
      });
    }
    global.addEventListener("hashchange", function () {
      if (/^#\/(profile|settings)/.test(global.location.hash || ""))
        repaint();
    });
    repaint();
  }

  // ===== notifications filter/search (DOM rows, honest local) =====
  function wireNotificationTools() {
    var list = doc.getElementById("sbNotifList");
    var search = doc.getElementById("sbNotifSearch");
    if (!list || !search) return;
    var mode = "all";
    function paint() {
      var rows = Array.prototype.slice.call(list.children)
        .filter(function (n) { return n.classList.contains("sb-report"); });
      var data = rows.map(function (n) {
        return { node: n, read: !n.classList.contains("on"),
          text: n.textContent || "" };
      });
      var shown = new Set(filterNotifications(data, mode, search.value)
        .map(function (r) { return r.node; }));
      rows.forEach(function (n) { n.hidden = !shown.has(n); });
      var st = doc.getElementById("sbNotifFilterStatus");
      if (st) st.textContent = rows.length
        ? "Showing " + shown.size + " of " + rows.length + " notifications."
        : "";
    }
    doc.querySelectorAll("[data-notif-filter]").forEach(function (chip) {
      chip.onclick = function () {
        mode = chip.dataset.notifFilter;
        doc.querySelectorAll("[data-notif-filter]").forEach(function (c) {
          var on = c === chip;
          c.classList.toggle("on", on);
          c.setAttribute("aria-pressed", on ? "true" : "false");
        });
        paint();
      };
    });
    search.addEventListener("input", paint);
    new global.MutationObserver(paint).observe(list, { childList: true });
  }

  // ===== How FAQ search + Privacy TOC =====
  function wireFaqSearch() {
    var input = doc.getElementById("sbFaqSearch");
    if (!input) return;
    input.addEventListener("input", function () {
      var page = doc.getElementById("how-page");
      if (!page) return;
      var visible = 0;
      page.querySelectorAll("details.fold").forEach(function (d) {
        var show = faqMatches(d.textContent, input.value);
        d.hidden = !show;
        if (show) visible++;
      });
      var st = doc.getElementById("sbFaqStatus");
      if (st) st.textContent = input.value
        ? visible + " answer(s) match." : "";
    });
  }
  function wirePrivacyToc() {
    var toc = doc.getElementById("privacyToc");
    if (!toc) return;
    toc.textContent = ""; // idempotent: never duplicate chips
    var seen = {};
    // Section headings only — h3 chips duplicated the headings
    // (incl. Contact) and buried the four real sections.
    doc.querySelectorAll("main h2").forEach(function (h, i) {
      var label = String(h.textContent || "").trim();
      if (!label || seen[label]) return;
      seen[label] = 1;
      if (!h.id) h.id = "privacy-" + i;
      var a = el("a", "chip", label);
      a.href = "#" + h.id;
      toc.appendChild(a);
    });
  }

  function init() {
    wireSavedSearch(); wireOwnerTemplates(); wireTriageKeys();
    wireDisputes(); wireReceipt(); wireAuthTools();
    wireProfileTools(); wireNotificationTools();
    wireFaqSearch(); wirePrivacyToc();
  }
  if (doc.readyState === "loading")
    doc.addEventListener("DOMContentLoaded", init);
  else init();
})(typeof window !== "undefined" ? window : globalThis);
