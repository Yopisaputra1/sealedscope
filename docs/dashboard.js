// SealedScope dashboard + triage-queue helpers (pure, unit-tested).
// Lifecycle: submitted -> triaging -> needs_info (waiting on Hunter)
//   -> approved (blind tier, on-chain) -> retesting -> resolved,
//   with duplicate / rejected as written-reason terminal states and
//   claimed once the Hunter collects min(ask, cap).
// A report's triage deadline is submitted date + project sla_days
// (default 7). The SLA clock pauses in needs_info (waiting on the
// Hunter) and a retest gets its own window from retest_requested_at.
// Ask/claim amounts never appear here.
(function (global) {
  "use strict";
  var OPEN = ["submitted", "triaging", "needs_info", "retesting"];
  var TRIAGE_OPEN = ["submitted", "triaging"];
  var DECIDED = ["approved", "claimed", "rejected", "duplicate", "resolved"];
  var VALID = ["approved", "claimed", "retesting", "resolved"];
  var LABELS = {
    submitted: "Submitted", triaging: "Triaging", needs_info: "Needs info",
    approved: "Approved", rejected: "Rejected", claimed: "Claimed",
    duplicate: "Duplicate", retesting: "Retesting", resolved: "Resolved"
  };
  var DAY = 864e5;
  // One number/date voice everywhere (public audit 2027-01-01):
  // caps with thousands separators, dates as "1 Jan 2027" (never
  // locale-ambiguous 1/2/2027), datetimes add 24h time.
  function fmtNum(n) {
    var v = Number(n);
    return Number.isFinite(v) ? v.toLocaleString("en-US") : "—";
  }
  function fmtDate(v) {
    var t = typeof v === "number" ? v : Date.parse(v || "");
    return Number.isFinite(t)
      ? new Date(t).toLocaleDateString("en-GB",
          { day: "numeric", month: "short", year: "numeric" })
      : null;
  }
  function fmtDateTime(v) {
    var t = typeof v === "number" ? v : Date.parse(v || "");
    return Number.isFinite(t)
      ? new Date(t).toLocaleString("en-GB",
          { day: "numeric", month: "short", year: "numeric",
            hour: "2-digit", minute: "2-digit", hour12: false })
      : "—";
  }

  function isOpen(status) { return OPEN.indexOf(status) !== -1; }
  function isDecided(status) { return DECIDED.indexOf(status) !== -1; }
  function isValid(status) { return VALID.indexOf(status) !== -1; }
  function statusLabel(status) { return LABELS[status] || String(status || "—"); }
  // Pill tone per lifecycle state, same vocabulary as bounty inboxes:
  // new=blue, working=amber, waiting=violet, good=green, dead=grey/red.
  var TONES = { submitted: "new", triaging: "working", needs_info: "waiting",
    approved: "good", claimed: "good", resolved: "good", retesting: "working",
    duplicate: "dead", rejected: "bad" };
  function statusTone(status) { return TONES[status] || "dead"; }
  function slaDays(report) {
    var n = Number(report && report.projects && report.projects.sla_days);
    return Number.isFinite(n) && n >= 1 && n <= 90 ? n : 7;
  }
  function submittedAt(report) {
    var t = Date.parse(report && report.created_at);
    return Number.isFinite(t) ? t : null;
  }
  // Live deadline only while action is owed: triage SLA for
  // submitted/triaging, retest window for retesting. needs_info is
  // paused (Hunter owes the reply); decided states have none.
  function deadlineAt(report) {
    if (!report) return null;
    if (TRIAGE_OPEN.indexOf(report.status) !== -1) {
      var t = submittedAt(report);
      return t === null ? null : t + slaDays(report) * DAY;
    }
    if (report.status === "retesting") {
      var r = Date.parse(report.retest_requested_at || report.status_changed_at || "");
      return Number.isFinite(r) ? r + slaDays(report) * DAY : null;
    }
    return null;
  }
  function daysUntil(deadline, now) {
    if (deadline === null || deadline === undefined) return null;
    return Math.ceil((deadline - (now || Date.now())) / DAY);
  }
  function slaState(report, now) {
    now = now || Date.now();
    if (!report) return "decided";
    if (report.status === "needs_info") return "waiting_hunter";
    var d = deadlineAt(report);
    if (d === null) return "decided";
    if (d < now) return "overdue";
    if (d - now <= DAY) return "due_soon";
    return "on_track";
  }
  function deadlineLabel(report, now) {
    if (report && report.status === "needs_info") return "waiting on Hunter";
    var d = daysUntil(deadlineAt(report), now);
    if (d === null) return "—";
    if (d < 0) return Math.abs(d) + "d overdue";
    if (d === 0) return "due today";
    return "due in " + d + "d";
  }
  function projectName(report) {
    return (report && report.projects && report.projects.name) || "Project";
  }
  function ageDays(report, now) {
    var t = submittedAt(report);
    return t === null ? null : Math.max(0, Math.floor(((now || Date.now()) - t) / DAY));
  }

  // Triage queue order: overdue first (most overdue first), then due
  // soon, unassigned new reports, retests, mine before others' at the
  // same urgency, needs_info (waiting), decided last (newest first).
  function queueRank(report, now, meId) {
    var state = slaState(report, now);
    var base = { overdue: 0, due_soon: 1, on_track: 2, waiting_hunter: 3, decided: 4 }[state];
    if (report && report.status === "retesting" && base === 2) base = 2.5;
    var mine = meId && report && report.assigned_to === meId ? 0 : 1;
    var unassigned = report && !report.assigned_to && TRIAGE_OPEN.indexOf(report.status) !== -1 ? 0 : 1;
    return [base, mine, unassigned];
  }
  function queueSort(reports, now, meId) {
    now = now || Date.now();
    return (reports || []).slice().sort(function (a, b) {
      var ra = queueRank(a, now, meId), rb = queueRank(b, now, meId);
      for (var i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
      var da = deadlineAt(a), db = deadlineAt(b);
      if (da !== null && db !== null && da !== db) return da - db;
      if (da !== null && db === null) return -1;
      if (da === null && db !== null) return 1;
      return (submittedAt(a) || 0) - (submittedAt(b) || 0); // oldest first in queue
    });
  }
  function queueFilter(reports, filter, now, meId) {
    now = now || Date.now();
    return (reports || []).filter(function (r) {
      if (!filter || filter === "all") return true;
      if (filter === "mine") return isOpen(r.status) && (!r.assigned_to || r.assigned_to === meId);
      if (filter === "unassigned") return TRIAGE_OPEN.indexOf(r.status) !== -1 && !r.assigned_to;
      if (filter === "overdue") return slaState(r, now) === "overdue";
      return r.status === filter;
    });
  }

  // reports: rows visible to the signed-in user (RLS already scoped).
  // myProjects: Project Owner's own projects (may have no reports).
  function summarize(reports, myProjects, now) {
    now = now || Date.now();
    var rows = (reports || []).slice().sort(function (a, b) {
      return (submittedAt(b) || 0) - (submittedAt(a) || 0);
    });
    var open = rows.filter(function (r) { return isOpen(r.status); });
    var decided = rows.filter(function (r) { return isDecided(r.status); });
    var count = function (s) { return rows.filter(function (r) { return r.status === s; }).length; };
    var overdue = rows.filter(function (r) { return slaState(r, now) === "overdue"; });
    var nearest = null;
    open.forEach(function (r) {
      var d = deadlineAt(r);
      if (d !== null && (nearest === null || d < nearest.deadline))
        nearest = { report: r, deadline: d, label: deadlineLabel(r, now) };
    });
    var byProject = {};
    function proj(name) {
      return byProject[name] || (byProject[name] = {
        name: name, reports: 0, open: 0, overdue: 0, needsInfo: 0,
        retesting: 0, duplicate: 0, resolved: 0, valid: 0, rejected: 0,
        nearestDeadline: null, status: null, byStatus: {}
      });
    }
    rows.forEach(function (r) {
      var p = proj(projectName(r));
      p.reports++;
      p.byStatus[r.status] = (p.byStatus[r.status] || 0) + 1;
      if (isOpen(r.status)) p.open++;
      if (slaState(r, now) === "overdue") p.overdue++;
      if (r.status === "needs_info") p.needsInfo++;
      if (r.status === "retesting") p.retesting++;
      if (r.status === "duplicate") p.duplicate++;
      if (r.status === "resolved") p.resolved++;
      if (r.status === "rejected") p.rejected++;
      if (isValid(r.status)) p.valid++;
      var d = deadlineAt(r);
      if (d !== null && (p.nearestDeadline === null || d < p.nearestDeadline))
        p.nearestDeadline = d;
    });
    (myProjects || []).forEach(function (pr) {
      if (!pr || !pr.name) return;
      proj(pr.name).status = pr.status || proj(pr.name).status;
    });
    var projects = Object.keys(byProject).map(function (k) { return byProject[k]; })
      .sort(function (a, b) {
        return b.overdue - a.overdue || b.open - a.open || b.reports - a.reports;
      });
    return {
      total: rows.length, open: open.length, decided: decided.length,
      overdue: overdue.length, needsInfo: count("needs_info"),
      retesting: count("retesting"), duplicate: count("duplicate"),
      resolved: count("resolved"), valid: rows.filter(function (r) { return isValid(r.status); }).length,
      projectCount: projects.length, nearest: nearest,
      history: rows, projects: projects
    };
  }

  // Project Owner view: per-project lifecycle + SLA health + triager
  // workload. Aggregates only — no tier, no amounts.
  function ownerSummary(reports, myProjects, now) {
    now = now || Date.now();
    var sum = summarize(reports, myProjects, now);
    var workload = {};
    (reports || []).forEach(function (r) {
      if (!isOpen(r.status)) return;
      var key = r.assigned_to || "unassigned";
      var w = workload[key] || (workload[key] =
        { assignee: key, open: 0, overdue: 0, needsInfo: 0, retesting: 0 });
      w.open++;
      if (slaState(r, now) === "overdue") w.overdue++;
      if (r.status === "needs_info") w.needsInfo++;
      if (r.status === "retesting") w.retesting++;
    });
    var decidedRows = (reports || []).filter(function (r) {
      return ["approved", "claimed", "rejected", "duplicate", "resolved"].indexOf(r.status) !== -1;
    });
    var breached = decidedRows.filter(function (r) {
      var decidedAt = Date.parse(r.decided_at || r.status_changed_at || "");
      var t = submittedAt(r);
      return Number.isFinite(decidedAt) && t !== null &&
        decidedAt > t + slaDays(r) * DAY;
    }).length;
    var firstResponse = (reports || []).map(function (r) {
      var f = Date.parse(r.first_triaged_at || ""), t = submittedAt(r);
      return Number.isFinite(f) && t !== null ? (f - t) / 36e5 : null;
    }).filter(function (x) { return x !== null; });
    return {
      total: sum.total, open: sum.open, overdue: sum.overdue,
      needsInfo: sum.needsInfo, retesting: sum.retesting,
      duplicate: sum.duplicate, resolved: sum.resolved, valid: sum.valid,
      projects: sum.projects,
      workload: Object.keys(workload).map(function (k) { return workload[k]; })
        .sort(function (a, b) { return b.overdue - a.overdue || b.open - a.open; }),
      slaBreachRate: decidedRows.length ? breached / decidedRows.length : null,
      avgFirstResponseHours: firstResponse.length
        ? firstResponse.reduce(function (a, b) { return a + b; }, 0) / firstResponse.length
        : null
    };
  }


  // Status filter chips (Immunefi/Cantina inbox pattern): every
  // lifecycle state with a live count, All first.
  var STATUS_ORDER = ["submitted","triaging","needs_info","approved",
    "retesting","resolved","claimed","duplicate","rejected"];
  function statusCounts(reports) {
    var counts = { "": (reports || []).length };
    STATUS_ORDER.forEach(function (st) { counts[st] = 0; });
    (reports || []).forEach(function (r) {
      if (counts[r.status] !== undefined) counts[r.status]++;
    });
    return counts;
  }

  // Audit timeline for one report: submitted + every logged decision,
  // oldest first. Tier is deliberately dropped here so no caller can
  // render it — the timeline shows what happened and the written
  // reason, never the sealed tier/ask/amount. When the decision log
  // is unreadable (pre-migration RLS), fall back to the report's own
  // lifecycle timestamps so the Hunter still sees a truthful trail.
  function timelineEvents(report, decisions) {
    var events = [];
    var t0 = submittedAt(report);
    if (t0 !== null) events.push({ decision: "submitted", reason: "", at: t0 });
    var rows = (decisions || []).filter(function (d) {
      return d && d.decision && d.decision !== "submitted" &&
        Number.isFinite(Date.parse(d.created_at));
    });
    if (rows.length) {
      rows.forEach(function (d) {
        events.push({ decision: d.decision,
          reason: String(d.reason || ""), at: Date.parse(d.created_at) });
      });
    } else if (report) {
      [["triaging", report.first_triaged_at],
       [report.status === "claimed" ? "claimed" : "approved", report.decided_at],
       ["retesting", report.retest_requested_at],
       ["resolved", report.resolved_at]].forEach(function (pair) {
        var t = Date.parse(pair[1] || "");
        if (Number.isFinite(t))
          events.push({ decision: pair[0], reason: "", at: t });
      });
      if (["rejected","duplicate","needs_info"].indexOf(report.status) !== -1) {
        var tc = Date.parse(report.status_changed_at || report.updated_at || "");
        if (Number.isFinite(tc)) events.push({ decision: report.status,
          reason: String(report.status_reason || ""), at: tc });
      }
    }
    return events.sort(function (a, b) { return a.at - b.at; });
  }

  // Hunter payout history: own approved (ready to claim) and claimed
  // (collected once) reports, newest decision first. Amounts are
  // sealed on-chain and never stored, so history is state + dates +
  // vault reference only — like Immunefi's payout list minus amounts.
  function claimHistory(reports, meId) {
    return (reports || []).filter(function (r) {
      return r && (!meId || r.researcher_id === meId) &&
        (r.status === "approved" || r.status === "claimed");
    }).map(function (r) {
      var at = Date.parse(r.decided_at || r.status_changed_at || r.updated_at || "");
      return { report: r, state: r.status === "claimed" ? "collected" : "ready",
        at: Number.isFinite(at) ? at : submittedAt(r) };
    }).sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
  }

  // ---- Discovery surface (Immunefi Opportunities / Cantina pattern) ----
  // Pure aggregates over rows the public query already returned.
  // Nothing here invents platform totals: counts come from the loaded
  // active-project list, caps from public tier_caps.
  function projectMaxCap(pr) {
    var caps = pr && Array.isArray(pr.tier_caps) ? pr.tier_caps : [];
    var nums = caps.map(Number).filter(function (n) { return Number.isFinite(n); });
    return nums.length ? Math.max.apply(null, nums) : 0;
  }
  // Submissions gate: active status AND the owner's pause switch.
  // Pre-migration rows have no submissions_open — default open, the
  // server trigger/RLS is the real guard either way.
  function submissionsOpen(pr) {
    return !!pr && pr.status === "active" && pr.submissions_open !== false;
  }
  function isPrivate(pr) { return !!pr && pr.visibility === "private"; }
  function projectStats(projects) {
    var rows = projects || [];
    return {
      total: rows.length,
      open: rows.filter(submissionsOpen).length,
      vaultLive: rows.filter(function (pr) { return !!pr.vault_address; }).length,
      highestCap: rows.reduce(function (m, pr) { return Math.max(m, projectMaxCap(pr)); }, 0)
    };
  }
  function projectFilterCounts(projects, watchSet) {
    var rows = projects || [], watch = watchSet || new Set();
    // Server watchlist keys are project ids; the anonymous device-local
    // fallback keys are slugs. Either key counts as watching.
    var watching = function (pr) {
      return watch.has(String(pr.id)) || (!!pr.slug && watch.has(pr.slug));
    };
    return {
      all: rows.length,
      active: rows.filter(submissionsOpen).length,
      vault: rows.filter(function (pr) { return !!pr.vault_address; }).length,
      watching: rows.filter(watching).length
    };
  }
  // Card badges, each backed by a real field or platform rule:
  // Open/Paused from status, Sealed payout is the product rule,
  // Safe harbor only when the project published one, PoC required
  // because the submit form rejects steps/proof under 10 chars.
  function projectBadges(pr) {
    var badges = [submissionsOpen(pr) ? "Open"
      : pr && pr.status === "active" ? "Submissions paused" : "Paused",
      "Sealed payout"];
    if (isPrivate(pr)) badges.push("Private · invite-only");
    if (pr && String(pr.safe_harbor || "").trim()) badges.push("Safe harbor");
    badges.push("PoC required");
    return badges;
  }
  function leaderboardFilter(rows, query) {
    var q = String(query || "").trim().toLowerCase();
    return (rows || []).map(function (r, i) { return { row: r, rank: i + 1 }; })
      .filter(function (x) {
        return !q || String(x.row.pseudonym || "Anonymous Hunter").toLowerCase().indexOf(q) !== -1;
      });
  }
  function scorePercent(points, maxPoints) {
    var p = Number(points) || 0, m = Number(maxPoints) || 0;
    if (m <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round(p / m * 100)));
  }
  // Achievement badges from real leaderboard metrics only.
  function hunterBadges(row, rank) {
    var valid = Number(row && row.reports_valid) || 0;
    var ratio = row && row.accepted_ratio != null ? Number(row.accepted_ratio) : null;
    var badges = [];
    if (rank && rank <= 3) badges.push("Top " + rank);
    if (valid >= 10) badges.push("10+ valid reports");
    else if (valid >= 3) badges.push("3+ valid reports");
    else if (valid >= 1) badges.push("First valid report");
    if (ratio !== null && ratio >= 0.8 && valid >= 3) badges.push("80%+ accepted");
    return badges;
  }


  // ---- Immunefi pattern: rich discovery filters (public fields only) ----
  // Filters read only what the directory query already returned:
  // status, pause switch, vault presence, safe-harbor presence,
  // public caps, SLA. No report counts, no amounts, no activity.
  function filterProjects(projects, f, watchSet) {
    f = f || {};
    var q = String(f.query || "").trim().toLowerCase();
    var watch = watchSet || new Set();
    var watching = function (pr) {
      return watch.has(String(pr.id)) || (!!pr.slug && watch.has(pr.slug));
    };
    var rows = (projects || []).filter(function (pr) {
      if (f.chip === "active" && !submissionsOpen(pr)) return false;
      if (f.chip === "vault" && !pr.vault_address) return false;
      if (f.chip === "watching" && !watching(pr)) return false;
      if (f.submissions === "open" && !submissionsOpen(pr)) return false;
      if (f.submissions === "paused" && submissionsOpen(pr)) return false;
      if (f.vault === "live" && !pr.vault_address) return false;
      if (f.vault === "pending" && pr.vault_address) return false;
      if (f.safeHarbor === "yes" && !String(pr.safe_harbor || "").trim()) return false;
      if (f.safeHarbor === "no" && String(pr.safe_harbor || "").trim()) return false;
      if (f.minCap && projectMaxCap(pr) < Number(f.minCap)) return false;
      if (f.maxSla && !(Number(pr.sla_days) > 0 && Number(pr.sla_days) <= Number(f.maxSla))) return false;
      if (f.minHealth && global.SealedScopeFeatures &&
          global.SealedScopeFeatures.healthScore(pr).score < Number(f.minHealth)) return false;
      if (q && (String(pr.name || "") + " " + String(pr.scope || "") + " " +
        String(pr.description || "")).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    var sort = f.sort || "cap";
    rows.sort(function (a, b) {
      if (sort === "name") return String(a.name).localeCompare(String(b.name));
      if (sort === "sla") {
        var sa = Number(a.sla_days) || 9999, sb = Number(b.sla_days) || 9999;
        return sa - sb || projectMaxCap(b) - projectMaxCap(a);
      }
      if (sort === "health" && global.SealedScopeFeatures) {
        return global.SealedScopeFeatures.healthScore(b).score -
          global.SealedScopeFeatures.healthScore(a).score ||
          projectMaxCap(b) - projectMaxCap(a);
      }
      if (sort === "newest") {
        return (Date.parse(b.created_at || "") || 0) - (Date.parse(a.created_at || "") || 0);
      }
      return projectMaxCap(b) - projectMaxCap(a);
    });
    return rows;
  }
  // Which discovery controls earn their place (Immunefi-dense, not
  // a wall of "any" selects): a facet/chip shows only with >1
  // project AND real variation it can actually split. Uniform
  // lists keep just search (+ sort/view) and useful chips.
  function facetVisibility(projects, watchSet) {
    var rows = projects || [], n = rows.length;
    var none = { controls: false, anyFacet: false,
      facets: { submissions: false, vault: false, safeHarbor: false,
        minCap: false, maxSla: false },
      chips: { all: false, active: false, vault: false, watching: false } };
    if (n <= 1) return none;
    var both = function (fn) {
      var yes = rows.filter(fn).length;
      return yes > 0 && yes < n;
    };
    var splits = function (thresholds, pass) {
      return thresholds.some(function (t) {
        var yes = rows.filter(function (pr) { return pass(pr, t); }).length;
        return yes > 0 && yes < n;
      });
    };
    var counts = projectFilterCounts(rows, watchSet);
    var chips = {
      active: counts.active > 0 && counts.active < n,
      vault: counts.vault > 0 && counts.vault < n,
      watching: counts.watching > 0 && counts.watching < n
    };
    chips.all = chips.active || chips.vault || chips.watching;
    var facets = {
      submissions: both(submissionsOpen),
      vault: both(function (pr) { return !!pr.vault_address; }),
      safeHarbor: both(function (pr) {
        return !!String(pr.safe_harbor || "").trim(); }),
      minCap: splits([100, 500, 2000, 10000], function (pr, t) {
        return projectMaxCap(pr) >= t; }),
      maxSla: splits([3, 7, 14], function (pr, t) {
        return Number(pr.sla_days) > 0 && Number(pr.sla_days) <= t; })
    };
    return { controls: true, chips: chips, facets: facets,
      anyFacet: Object.keys(facets).some(function (k) { return facets[k]; }) };
  }
  // Readiness/health from public facts only (vault, submissions,
  // safe harbor, auditor, SLA). Never report counts or amounts.
  function projectHealth(pr) {
    var checks = [
      { label: "Submissions open", ok: submissionsOpen(pr) },
      { label: "Vault deployed", ok: !!pr.vault_address },
      { label: "Safe harbor published", ok: !!String(pr.safe_harbor || "").trim() },
      { label: "Auditor disclosed", ok: !!pr.auditor_address },
      { label: "SLA published", ok: Number(pr.sla_days) > 0 }
    ];
    var done = checks.filter(function (c) { return c.ok; }).length;
    return { done: done, total: checks.length, checks: checks,
      label: done >= 4 ? "Ready" : done >= 2 ? "Partially ready" : "Setup needed" };
  }
  // Scope as a target table (Immunefi pattern): owner scope text is
  // free-form, so split lines/commas into rows and classify each
  // target. Presentation only — the published text stays the rule.
  function scopeTargets(scopeText, outText) {
    // Project data is prose, not a tidy list: owners write
    // "In scope: ... Out of scope: a, b, c. Safe harbor: ..."
    // in ONE scope field and/or a comma list in out_of_scope.
    // Parse that into separate In / Out target cards — the Out
    // list must never render merged into the In paragraph.
    function sections(text) {
      var t = String(text || "");
      var out = "", safe = "";
      var m = /\bout of scope\s*:/i.exec(t);
      if (m) { out = t.slice(m.index + m[0].length); t = t.slice(0, m.index); }
      var sm = /\bsafe harbor\s*:/i.exec(out || t);
      if (sm) {
        if (out) { safe = out.slice(sm.index); out = out.slice(0, sm.index); }
        else t = t.slice(0, sm.index);
      }
      return { main: t, out: out };
    }
    function rows(text, kind) {
      var parts = [];
      String(text || "").split(/\n+/).forEach(function (line) {
        line = line.replace(/^\s*(in scope|out of scope)\s*:\s*/i, "");
        if (!line.trim()) return;
        var semi = line.split(/;+/).map(function (x) { return x.trim(); })
          .filter(Boolean);
        if (semi.length > 1 && semi.every(function (x) {
              return x.length <= 80 && !/[.!?]$/.test(x); })) {
          parts = parts.concat(semi); return;
        }
        // Comma list ("DoS, spam, mainnet testing."): split only
        // when every segment is a short noun phrase — prose with
        // commas stays one honest rule card.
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
      return parts
        .map(function (t) { return t.replace(/^[-*\u2022\s]+/, "")
          .replace(/\s+/g, " ").trim(); })
        .filter(function (t) {
          if (!t || /^(in scope|out of scope)$/i.test(t)) return false;
          var k = t.toLowerCase();
          if (seen[k]) return false; seen[k] = 1; return true;
        }).slice(0, 50).map(function (t) {
          var type = /^https?:\/\//i.test(t) ? "URL"
            : /^0x[0-9a-f]{40}$/i.test(t) ? "Contract"
            : /\(\)/.test(t) ? "Function"
            : /\.(sol|rs|move|vy)$/i.test(t) ? "File" : "Target";
          return { target: t.slice(0, 300), type: type, kind: kind };
        });
    }
    var scope = sections(scopeText);
    var outSec = sections(outText);
    // out_of_scope field wins as its own list; an embedded
    // "Out of scope:" section in scope is parsed too, deduped.
    var outRows = rows(outSec.main.trim() ? outSec.main : outSec.out, "out")
      .concat(rows(scope.out, "out"));
    var seenOut = {};
    outRows = outRows.filter(function (r) {
      var k = r.target.toLowerCase();
      if (seenOut[k]) return false; seenOut[k] = 1; return true;
    });
    return rows(scope.main, "in").concat(outRows);
  }
  // Pre-submit checklist (Immunefi pattern): hunter confirms each
  // requirement; progress gates the sticky CTA, never the server.
  var SUBMIT_CHECKLIST = [
    "Target is listed in scope (out of scope = do not test)",
    "Proof is reproducible with dummy/testnet data only, no secrets",
    "Ask amount is not written in report text, chat or attachments",
    "Severity + ask go in the sealed fields only",
    "Testnet trial, mock token — no real funds expected"
  ];
  function checklistProgress(checked) {
    var n = (checked || []).filter(Boolean).length;
    return { done: n, total: SUBMIT_CHECKLIST.length,
      complete: n >= SUBMIT_CHECKLIST.length };
  }
  // Leaderboard sort keeps original rank; search already filters.
  function sortLeaderboard(rows, sort) {
    var out = (rows || []).map(function (r, i) { return { row: r, rank: i + 1 }; });
    if (sort === "valid") out.sort(function (a, b) {
      return (Number(b.row.reports_valid) || 0) - (Number(a.row.reports_valid) || 0) || a.rank - b.rank; });
    else if (sort === "accepted") out.sort(function (a, b) {
      var ra = a.row.accepted_ratio == null ? -1 : Number(a.row.accepted_ratio);
      var rb = b.row.accepted_ratio == null ? -1 : Number(b.row.accepted_ratio);
      return rb - ra || a.rank - b.rank; });
    return out;
  }

  // ---- Bulk triage + saved views + internal notes (Triager) ----
  // Bulk is deliberately narrow: assign, or move to triaging /
  // needs_info with a written reason per report. Approve/reject/
  // claim are on-chain per report and can never be bulked — a bulk
  // button that moved money/status without its tx would break the
  // sealed model. Decided/retesting reports are not bulk-eligible.
  var BULK_STATUSES = ["triaging", "needs_info"];
  var BULK_FROM = ["submitted", "triaging", "needs_info"];
  var ASSIGN_FROM = ["submitted", "triaging", "needs_info", "retesting"];
  function bulkStatusEligible(report, status) {
    return !!report && BULK_STATUSES.indexOf(status) !== -1 &&
      BULK_FROM.indexOf(report.status) !== -1 && report.status !== status;
  }
  function bulkAssignEligible(report) {
    return !!report && ASSIGN_FROM.indexOf(report.status) !== -1;
  }
  // Validate a bulk-status plan before any RPC fires: every item
  // needs its own reason (>=3 chars, same floor as triage_report)
  // and an eligible current status. Returns per-item errors so the
  // UI can point at the exact rows instead of failing the batch.
  function bulkPlan(items, status) {
    var errors = [];
    (items || []).forEach(function (it) {
      if (!it || !it.report) { errors.push({ id: null, error: "missing report" }); return; }
      if (BULK_STATUSES.indexOf(status) === -1)
        errors.push({ id: it.report.id, error: "bulk status must be triaging or needs_info" });
      else if (!bulkStatusEligible(it.report, status))
        errors.push({ id: it.report.id,
          error: "report is " + it.report.status + "; bulk cannot move it to " + status });
      if (String(it.reason || "").trim().length < 3)
        errors.push({ id: it.report.id, error: "written reason required for this report" });
      if (String(it.reason || "").trim().length > 1000)
        errors.push({ id: it.report.id, error: "reason over 1000 characters" });
    });
    return { ok: errors.length === 0 && (items || []).length > 0, errors: errors };
  }
  // Honest per-item outcome: partial failure stays visible, failed
  // ids stay selected for retry, nothing is reported as all-done
  // unless every item actually succeeded.
  function bulkSummary(results) {
    var rows = results || [];
    var done = rows.filter(function (r) { return r && r.ok; });
    var failed = rows.filter(function (r) { return !r || !r.ok; });
    return { total: rows.length, done: done.length, failed: failed.length,
      failedIds: failed.map(function (r) { return r && r.id; }).filter(Boolean),
      allDone: rows.length > 0 && failed.length === 0 };
  }

  // Report sort orders for the Triager queue. "queue" is the SLA
  // order above; the rest are plain, predictable orderings a saved
  // view can pin.
  var REPORT_SORTS = ["queue", "newest", "oldest", "deadline"];
  function sortReports(reports, sort, now, meId) {
    var rows = (reports || []).slice();
    if (sort === "newest")
      return rows.sort(function (a, b) { return (submittedAt(b) || 0) - (submittedAt(a) || 0); });
    if (sort === "oldest")
      return rows.sort(function (a, b) { return (submittedAt(a) || 0) - (submittedAt(b) || 0); });
    if (sort === "deadline")
      return rows.sort(function (a, b) {
        var da = deadlineAt(a), db = deadlineAt(b);
        if (da !== null && db !== null && da !== db) return da - db;
        if (da !== null && db === null) return -1;
        if (da === null && db !== null) return 1;
        return (submittedAt(a) || 0) - (submittedAt(b) || 0);
      });
    return queueSort(rows, now, meId);
  }

  // Saved views are device-local (localStorage, per account): a
  // named snapshot of status/project/search/queue/sort. Nothing
  // here is trusted server-side; applying a view only sets the
  // same filter controls the Triager could set by hand.
  var VIEW_LIMIT = 20;
  function normalizeView(view) {
    if (!view || typeof view !== "object") return null;
    var name = String(view.name || "").trim().slice(0, 60);
    if (!name) return null;
    var status = STATUS_ORDER.indexOf(view.status) !== -1 ? view.status : "";
    var queue = ["all", "mine", "unassigned", "overdue", "needs_info", "retesting"]
      .indexOf(view.queue) !== -1 ? view.queue : "all";
    var sort = REPORT_SORTS.indexOf(view.sort) !== -1 ? view.sort : "queue";
    return { name: name, status: status,
      projectId: /^[0-9a-f-]{36}$/i.test(String(view.projectId || ""))
        ? String(view.projectId) : "",
      search: String(view.search || "").slice(0, 200),
      queue: queue, sort: sort };
  }
  function parseViews(raw) {
    var rows;
    try { rows = JSON.parse(raw || "[]"); } catch (e) { return []; }
    if (!Array.isArray(rows)) return [];
    var seen = {}, out = [];
    rows.forEach(function (r) {
      var v = normalizeView(r);
      if (v && !seen[v.name.toLowerCase()]) {
        seen[v.name.toLowerCase()] = true; out.push(v);
      }
    });
    return out.slice(0, VIEW_LIMIT);
  }
  // Upsert by name (case-insensitive); returns null when the cap
  // would be exceeded by a brand-new view.
  function upsertView(views, view) {
    var v = normalizeView(view);
    if (!v) return null;
    var rows = (views || []).slice();
    var i = rows.findIndex(function (r) {
      return r.name.toLowerCase() === v.name.toLowerCase();
    });
    if (i !== -1) { rows[i] = v; return rows; }
    if (rows.length >= VIEW_LIMIT) return null;
    rows.push(v);
    return rows;
  }

  // Internal notes: Triager-only lane, never Hunter-visible. The
  // cap matches the DB check; the DB/RLS is the real guard.
  var NOTE_MAX = 2000;
  function noteError(body) {
    var t = String(body || "").trim();
    if (!t) return "Write the note first.";
    if (t.length > NOTE_MAX) return "Note is over " + NOTE_MAX + " characters.";
    return null;
  }


  // ---- Immunefi logged-in reference, adapted to sealed payouts ----
  // My Submissions filters read only lifecycle metadata. Claimed
  // severity/ask/tier are FHE-sealed and are never fetched for a
  // filter: the Hunter may keep a device-local severity label for
  // their own submissions (never sent to the server), and only that
  // label can be filtered. Mediation = the existing dispute lane
  // (one appeal, second reviewer); payout = claim state only.
  var SEVERITY_LABELS = { "1": "Low", "2": "Medium", "3": "High", "4": "Critical" };
  function payoutState(report) {
    if (!report) return "none";
    if (report.status === "approved") return "ready";
    if (report.status === "claimed") return "collected";
    return "none";
  }
  function mediationState(report, disputesByReport) {
    var d = report && disputesByReport ? disputesByReport[report.id] : null;
    if (!d) return "none";
    return d.status === "open" ? "open" : "resolved";
  }
  function filterSubmissions(reports, f, disputesByReport, severityLabels) {
    f = f || {};
    var q = String(f.query || "").trim().toLowerCase();
    return (reports || []).filter(function (r) {
      if (f.status && r.status !== f.status) return false;
      if (f.projectId && r.project_id !== f.projectId) return false;
      if (f.payout && payoutState(r) !== f.payout) return false;
      if (f.mediation && mediationState(r, disputesByReport) !== f.mediation) return false;
      if (f.severity) {
        var label = severityLabels ? String(severityLabels[r.id] || "") : "";
        if (f.severity === "unlabelled" ? !!label : label !== f.severity) return false;
      }
      if (q && (String(r.title || "") + " " + projectName(r) + " " +
        String(r.asset || "") + " " + String(r.category || "") + " " +
        String(r.cwe_id || "")).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }
  function submissionCounts(reports, disputesByReport) {
    var out = { total: (reports || []).length, payoutReady: 0,
      payoutCollected: 0, mediationOpen: 0, mediationResolved: 0 };
    (reports || []).forEach(function (r) {
      if (payoutState(r) === "ready") out.payoutReady++;
      if (payoutState(r) === "collected") out.payoutCollected++;
      if (mediationState(r, disputesByReport) === "open") out.mediationOpen++;
      if (mediationState(r, disputesByReport) === "resolved") out.mediationResolved++;
    });
    return out;
  }

  // Drafts are device-local, per account, readable fields only.
  // Ask, claimed severity and files are never drafted (sealed /
  // binary); a draft is a writing aid, not a submission, and it is
  // cleared on sign-out like the single autosave before it.
  var DRAFT_LIMIT = 10;
  var DRAFT_FIELDS = ["title", "asset", "category", "rootCause", "cwe",
    "summary", "impact", "steps"];
  function normalizeDraft(draft) {
    if (!draft || typeof draft !== "object") return null;
    var out = { id: String(draft.id || "").slice(0, 80),
      projectId: /^[0-9a-f-]{36}$/i.test(String(draft.projectId || ""))
        ? String(draft.projectId) : "",
      updatedAt: Number.isFinite(Number(draft.updatedAt)) ? Number(draft.updatedAt) : 0 };
    DRAFT_FIELDS.forEach(function (k) {
      out[k] = String(draft[k] || "").slice(0, k === "steps" ? 5000 : 2000);
    });
    out.title = out.title.slice(0, 200); out.asset = out.asset.slice(0, 500);
    out.cwe = out.cwe.slice(0, 12); out.category = out.category.slice(0, 80);
    var hasText = DRAFT_FIELDS.some(function (k) { return out[k].trim(); });
    return hasText ? out : null;
  }
  function parseDrafts(raw) {
    var rows;
    try { rows = JSON.parse(raw || "[]"); } catch (e) { return []; }
    if (!Array.isArray(rows)) return [];
    var seen = {}, out = [];
    rows.forEach(function (r) {
      var d = normalizeDraft(r);
      if (d && d.id && !seen[d.id]) { seen[d.id] = true; out.push(d); }
    });
    return out.sort(function (a, b) { return b.updatedAt - a.updatedAt; })
      .slice(0, DRAFT_LIMIT);
  }
  function upsertDraft(drafts, draft) {
    var d = normalizeDraft(draft);
    if (!d || !d.id) return null;
    var rows = (drafts || []).filter(function (x) { return x.id !== d.id; });
    rows.unshift(d);
    return rows.slice(0, DRAFT_LIMIT);
  }
  function removeDraft(drafts, id) {
    return (drafts || []).filter(function (x) { return x.id !== id; });
  }
  function draftTitle(draft) {
    return String(draft && draft.title || "").trim() || "Untitled draft";
  }

  // Welcome guide: role-specific next steps from real state only.
  // No credits, no KYC, no fake completion — each step is done only
  // when the account/product state actually shows it.
  function welcomeSteps(role, state) {
    state = state || {};
    if (role === "program") return [
      { label: "Create a project", done: !!state.hasProject, hash: "#/program" },
      { label: "Deploy and fund its vault", done: !!state.hasVault, hash: "#/program" },
      { label: "Approve and assign a Triager", done: !!state.hasTriager, hash: "#/program" },
      { label: "Read incoming reports (asks stay sealed)", done: !!state.hasReports, hash: "#/program" }];
    if (role === "admin") return [
      { label: "Get assigned to a project", done: !!state.hasProject, hash: "#/admin" },
      { label: "Work the blind queue by SLA", done: !!state.hasReports, hash: "#/admin" },
      { label: "Decide with a written reason", done: !!state.hasDecision, hash: "#/admin" },
      { label: "Resolve mediation as second reviewer", done: !!state.hasMediation, hash: "#/disputes" }];
    if (role === "auditor") return [
      { label: "Open the Auditor page (wallet only)", done: true, hash: "#/auditor" },
      { label: "Verify the receipt binding", done: false, hash: "#/receipt" },
      { label: "Decrypt receipt only — severity, ask and tier stay sealed", done: false, hash: "#/auditor" }];
    return [
      { label: "Save your payout wallet in Settings", done: !!state.hasWallet, hash: "#/settings" },
      { label: "Pick an in-scope project and target", done: !!state.hasProject, hash: "#/projects" },
      { label: "Submit a sealed report", done: !!state.hasReports, hash: "#/researcher" },
      { label: "Claim once when approved", done: !!state.hasClaim, hash: "#/researcher" }];
  }


  // ---- Managed triage (Owner/Triager, Auditor read-only) ----
  // Signals are triage aids, never auto-decisions: spam/scope flags
  // come from readable metadata only. Claimed severity stays sealed,
  // so staff filter by bug category + decision category instead.
  function normText(v) {
    return String(v || "").toLowerCase().replace(/[^a-z0-9./:_-]+/g, " ")
      .replace(/\s+/g, " ").trim();
  }
  function scopeState(report) {
    var pr = report && report.projects || {};
    var asset = normText(report && report.asset);
    if (!asset || (!pr.scope && !pr.out_of_scope)) return "unknown";
    var targets = scopeTargets(pr.scope, pr.out_of_scope);
    var match = function (kind) {
      return targets.filter(function (t) { return t.kind === kind; })
        .some(function (t) {
          var target = normText(t.target);
          return target.length > 2 &&
            (asset.indexOf(target) !== -1 || target.indexOf(asset) !== -1);
        });
    };
    if (match("out")) return "out";
    if (match("in")) return "in";
    return "unknown";
  }
  function triageSignal(report, reports, disputesByReport, now) {
    now = now || Date.now();
    var reasons = [], score = 0;
    var steps = String(report && report.steps || "").trim();
    var root = String(report && report.root_cause || "").trim();
    var summary = String(report && report.summary || "").trim();
    if (steps.length < 80) { score += 25; reasons.push("thin proof/steps"); }
    if (root.length < 40) { score += 20; reasons.push("thin root cause"); }
    if (summary.length < 40) { score += 15; reasons.push("thin summary"); }
    if (!String(report && report.cwe_id || "").trim()) { score += 10; reasons.push("no CWE"); }
    if (!String(report && report.asset || "").trim()) { score += 20; reasons.push("no asset/target"); }
    var dupRisk = (reports || []).some(function (r) {
      return r && report && r.id !== report.id &&
        r.project_id === report.project_id &&
        normText(r.asset) && normText(r.asset) === normText(report.asset) &&
        normText(r.category) === normText(report.category) &&
        Date.parse(r.created_at || "") < Date.parse(report.created_at || "");
    });
    if (dupRisk) { score += 25; reasons.push("same asset+category as an earlier report"); }
    var sla = slaState(report, now);
    var mediation = mediationState(report, disputesByReport);
    var escalateReasons = [];
    if (sla === "overdue") escalateReasons.push("SLA overdue");
    if (isOpen(report && report.status) && report && !report.assigned_to &&
        TRIAGE_OPEN.indexOf(report.status) !== -1) escalateReasons.push("unassigned");
    if (mediation === "open") escalateReasons.push("mediation open");
    return { spamScore: Math.min(100, score), spamRisk: score >= 50,
      spamReasons: reasons, duplicateRisk: dupRisk,
      scope: scopeState(report), sla: sla, mediation: mediation,
      payout: payoutState(report),
      escalate: escalateReasons.length > 0, escalateReasons: escalateReasons,
      reopenable: !!report && ["approved", "resolved"].indexOf(report.status) !== -1 };
  }
  var MANAGED_LANES = ["spam", "out_of_scope", "in_scope", "duplicate_risk",
    "sla_overdue", "sla_due_soon", "escalate", "reopen", "mediation_open",
    "unassigned"];
  function managedFilter(reports, lane, category, disputesByReport, now) {
    return (reports || []).filter(function (r) {
      if (category && String(r.category || "") !== category) return false;
      if (!lane) return true;
      var sig = triageSignal(r, reports, disputesByReport, now);
      if (lane === "spam") return sig.spamRisk;
      if (lane === "out_of_scope") return sig.scope === "out" ||
        r.decision_category === "not_applicable";
      if (lane === "in_scope") return sig.scope === "in";
      if (lane === "duplicate_risk") return sig.duplicateRisk || r.status === "duplicate";
      if (lane === "sla_overdue") return sig.sla === "overdue";
      if (lane === "sla_due_soon") return sig.sla === "due_soon";
      if (lane === "escalate") return sig.escalate;
      if (lane === "reopen") return sig.reopenable;
      if (lane === "mediation_open") return sig.mediation === "open";
      if (lane === "unassigned") return isOpen(r.status) && !r.assigned_to;
      return true;
    });
  }
  function managedMetrics(reports, projects, disputesByReport, now) {
    now = now || Date.now();
    var rows = reports || [], prs = projects || [];
    var sig = rows.map(function (r) {
      return triageSignal(r, rows, disputesByReport, now); });
    var decided = rows.filter(function (r) { return isDecided(r.status); });
    var valid = rows.filter(function (r) { return isValid(r.status); });
    var own = ownerSummary(rows, prs, now);
    return {
      total: rows.length,
      open: rows.filter(function (r) { return isOpen(r.status); }).length,
      overdue: sig.filter(function (x) { return x.sla === "overdue"; }).length,
      dueSoon: sig.filter(function (x) { return x.sla === "due_soon"; }).length,
      unassigned: rows.filter(function (r) {
        return isOpen(r.status) && !r.assigned_to; }).length,
      spamRisk: sig.filter(function (x) { return x.spamRisk; }).length,
      outOfScope: sig.filter(function (x) { return x.scope === "out"; }).length,
      duplicateRisk: sig.filter(function (x) { return x.duplicateRisk; }).length,
      escalate: sig.filter(function (x) { return x.escalate; }).length,
      reopenable: sig.filter(function (x) { return x.reopenable; }).length,
      mediationOpen: sig.filter(function (x) { return x.mediation === "open"; }).length,
      validRate: decided.length ? valid.length / decided.length : null,
      slaBreachRate: own.slaBreachRate,
      avgFirstResponseHours: own.avgFirstResponseHours,
      vaults: prs.filter(function (p) { return !!p.vault_address; }).length,
      noVault: prs.filter(function (p) { return !p.vault_address; }).length,
      paused: prs.filter(function (p) {
        return p.submissions_open === false || p.status === "paused"; }).length,
      payoutReady: sig.filter(function (x) { return x.payout === "ready"; }).length,
      payoutCollected: sig.filter(function (x) { return x.payout === "collected"; }).length
    };
  }
  // Quick-action templates fill fields for human review — they never
  // auto-approve/reject/claim. Spam/scope templates still need the
  // Triager to check proof and press Apply with the written reason.
  var TRIAGE_TEMPLATES = [
    { id: "needs_info", label: "Request more info", status: "needs_info",
      category: "needs_info",
      reason: "Needs more info: please add exact steps, affected target, and dummy/testnet proof so impact can be judged blind.",
      chat: "Thanks for the report. Please add exact reproduction steps, the affected target, and dummy/testnet proof. Never post amounts or secrets here." },
    { id: "spam_informative", label: "Spam / informative (review first)", status: "rejected",
      category: "informative",
      reason: "Informative / low-signal: no reproducible in-scope impact shown in the proof provided. Reopen via appeal with new evidence if impact can be demonstrated.",
      chat: "This looks informative/low-signal from the proof provided. If you can demonstrate in-scope impact with dummy/testnet proof, appeal with that new evidence." },
    { id: "out_of_scope", label: "Out of scope (review first)", status: "rejected",
      category: "not_applicable",
      reason: "Out of scope: the affected target is not listed in the published in-scope targets for this program.",
      chat: "The affected target does not appear in the published in-scope list. If you believe it is in scope, point to the exact scope line in an appeal." },
    { id: "duplicate", label: "Duplicate (link original)", status: "duplicate",
      category: "duplicate",
      reason: "Duplicate of the first valid report of the same root cause (linked original). First report wins.",
      chat: "This matches the root cause of an earlier report, so it is marked duplicate of that original. A different root cause needs a new report." },
    { id: "escalate", label: "Escalate (SLA / unassigned / mediation)", status: "triaging",
      category: "",
      reason: "Escalated for managed triage: SLA, assignment or mediation needs a second look now.",
      chat: "Escalating this report for a second look now — SLA/assignment/mediation is being checked. No amount or secret is needed from you." },
    { id: "reopen", label: "Reopen approved/resolved", status: "triaging",
      category: "",
      reason: "Reopened: new evidence / overturned mediation / second-reviewer check requires re-triage. Original decision stays in the audit timeline.",
      chat: "Reopening this report for re-triage based on the new evidence/mediation outcome. The original decision remains in the audit timeline." },
    { id: "mediation_help", label: "Mediation request help", status: "",
      category: "",
      reason: "",
      chat: "Mediation help: one appeal per report with new evidence; a second reviewer (not the original decider) resolves it in the Dispute Center. Please state what changed, link the proof, and never post amounts or secrets." },
    { id: "vault_check", label: "Vault check", status: "", category: "",
      reason: "",
      chat: "Vault check requested: caps, Triager/Auditor wallets and claim binding are being verified from public chain data. Amounts stay sealed." },
    { id: "auditor_receipt", label: "Auditor receipt request", status: "", category: "",
      reason: "",
      chat: "Auditor receipt request: please share the vault address, on-chain report ID and claim tx hash. The auditor can verify binding publicly and decrypt receipt only — severity, ask and tier stay sealed." }
  ];
  function triageTemplate(id) {
    return TRIAGE_TEMPLATES.filter(function (t) { return t.id === id; })[0] || null;
  }
  function quickActionsFor(role, report, disputesByReport) {
    var sig = report ? triageSignal(report, [report], disputesByReport) : null;
    if (role === "auditor") return ["vault_check", "auditor_receipt", "mediation_help"];
    if (role === "program") return ["escalate", "mediation_help", "vault_check", "needs_info"];
    if (role === "admin") {
      var out = ["needs_info", "spam_informative", "out_of_scope", "duplicate",
        "escalate", "mediation_help", "vault_check"];
      if (sig && sig.reopenable) out.splice(5, 0, "reopen");
      return out;
    }
    return ["mediation_help"];
  }

  // ---- Workflow clarity: next step, who acts, deadline ----
  // One truthful answer per report for every viewer: where it is,
  // what happens next, whose move it is, and which deadline is real.
  // Deadlines are never invented: triage/retest use the project SLA
  // clock above; needs-info pauses it; appeal/mediation have no
  // fixed deadline in the server rules; an approved claim runs to
  // the vault report deadline + 30d claim window (pause extends it,
  // exact date lives on-chain, so the rule is shown, not a fake date).
  var WORKFLOW_STEPS = ["Submitted", "Triage", "Decision", "Payout / retest"];
  var ROLE_WORKFLOW = {
    researcher: ["Pick an in-scope project", "Submit sealed report",
      "Answer needs-info", "Claim once / confirm retest", "Appeal once if wrong"],
    program: ["Create project", "Deploy & fund vault",
      "Approve & assign Triager", "Monitor SLA (never approve)",
      "Fix & request retest"],
    admin: ["Get assigned to a project", "Start triage",
      "Decide blind with a reason", "Confirm retest",
      "Resolve mediation as second reviewer"],
    auditor: ["Owner discloses your wallet at deploy",
      "Verify receipt binding (public)", "Decrypt receipt only",
      "Send mediation back to Hunter/Triager"]
  };
  function roleWorkflow(role) {
    return (ROLE_WORKFLOW[role] || ROLE_WORKFLOW.researcher).slice();
  }
  function workflowStage(status) {
    if (status === "submitted" || status === "triaging" ||
        status === "needs_info") return 1;
    if (status === "approved" || status === "retesting") return 3;
    if (DECIDED.indexOf(status) !== -1) return 4; // all steps done
    return 0;
  }
  function workflowFor(report, role, disputesByReport, now, meId) {
    now = now || Date.now();
    var status = report && report.status || "";
    var mediation = mediationState(report, disputesByReport);
    var dl = deadlineAt(report);
    var out = {
      status: status, label: statusLabel(status),
      stage: workflowStage(status), steps: WORKFLOW_STEPS.slice(),
      next: "", actor: "No one", actorKey: "none", canAct: false,
      terminal: DECIDED.indexOf(status) !== -1 && mediation !== "open",
      deadlineAt: dl, deadlineText: "No live deadline"
    };
    if (dl !== null)
      out.deadlineText = (status === "retesting" ? "Retest window " : "Triage SLA ") +
        fmtDate(dl) + " (" + deadlineLabel(report, now) + ")";
    // Open mediation overrides the lifecycle lane: a second reviewer
    // (never the original decider) owns the next move.
    if (mediation === "open") {
      out.next = "Second reviewer resolves the appeal";
      out.actor = "Second reviewer (not the original decider)";
      out.actorKey = "second_reviewer";
      out.canAct = role === "admin";
      out.deadlineAt = null;
      out.deadlineText = "No fixed mediation deadline";
      return out;
    }
    var mine = !!(meId && report && report.assigned_to === meId);
    var unassigned = !!(report && !report.assigned_to);
    switch (status) {
      case "submitted":
        out.next = unassigned ? "A Triager picks it up and starts triage"
          : "Assigned Triager starts triage";
        out.actor = unassigned ? "Triager (unassigned)" : "Assigned Triager";
        out.actorKey = "triager"; out.canAct = role === "admin";
        break;
      case "triaging":
        out.next = "Decide blind: approve tier / needs info / duplicate / reject, with a written reason";
        out.actor = unassigned ? "Triager (unassigned)" : "Assigned Triager";
        out.actorKey = "triager";
        out.canAct = role === "admin" && (mine || unassigned || !meId);
        break;
      case "needs_info":
        out.next = "Hunter replies with the missing proof/info (reply returns it to Triaging)";
        out.actor = "Hunter"; out.actorKey = "hunter";
        out.canAct = role === "researcher";
        out.deadlineText = "SLA paused — no fixed reply deadline";
        break;
      case "approved":
        out.next = "Hunter claims min(ask, cap) once with their wallet";
        out.actor = "Hunter"; out.actorKey = "hunter";
        out.canAct = role === "researcher";
        out.deadlineText = "Claim by vault deadline + 30d claim window (pause extends it)";
        break;
      case "retesting":
        out.next = "Retest the fix and record pass/fail with evidence";
        out.actor = "Hunter or assigned Triager"; out.actorKey = "hunter";
        out.canAct = role === "researcher" || role === "admin";
        break;
      case "claimed":
        out.next = "Done — payout collected once. Owner/Triager may request a retest after a fix";
        out.deadlineText = "Closed for payout — no live deadline";
        break;
      case "resolved":
        out.next = "Done — fix confirmed resolved";
        out.deadlineText = "Closed — no deadline";
        break;
      case "duplicate":
        out.next = "Closed as duplicate (first valid report wins). Hunter may appeal once with new evidence";
        out.actor = "Hunter (appeal only)"; out.actorKey = "hunter";
        out.canAct = role === "researcher" && mediation === "none";
        out.deadlineText = "No fixed appeal deadline";
        break;
      case "rejected":
        out.next = mediation === "resolved"
          ? "Done — appeal resolved, decision stands"
          : "Hunter may appeal once with new evidence";
        out.actor = mediation === "resolved" ? "No one" : "Hunter (appeal only)";
        out.actorKey = mediation === "resolved" ? "none" : "hunter";
        out.canAct = role === "researcher" && mediation === "none";
        out.deadlineText = mediation === "resolved"
          ? "Closed — no deadline" : "No fixed appeal deadline";
        break;
      default:
        out.next = "Open the report to see its current state";
    }
    // Terminal is viewer-relative: a rejected report is done for
    // staff, but still the Hunter's move while their one appeal is
    // unused.
    out.terminal = DECIDED.indexOf(status) !== -1 && !out.canAct;
    return out;
  }
  function workflowLine(report, role, disputesByReport, now, meId) {
    var w = workflowFor(report, role, disputesByReport, now, meId);
    return "Next: " + w.next + " · Who: " +
      (w.canAct ? "You" : w.actor) + " · Deadline: " + w.deadlineText;
  }
  // Dashboard buckets: your move / waiting on others / done, most
  // urgent first (real deadline ascending, no-deadline last).
  function workflowSummary(reports, role, disputesByReport, now, meId) {
    now = now || Date.now();
    var items = (reports || []).map(function (r) {
      return { report: r, workflow: workflowFor(r, role, disputesByReport, now, meId) };
    });
    var byUrgency = function (a, b) {
      var da = a.workflow.deadlineAt, db = b.workflow.deadlineAt;
      if (da !== null && db !== null && da !== db) return da - db;
      if (da !== null && db === null) return -1;
      if (da === null && db !== null) return 1;
      return (submittedAt(a.report) || 0) - (submittedAt(b.report) || 0);
    };
    var you = items.filter(function (x) {
      return x.workflow.canAct && !x.workflow.terminal; }).sort(byUrgency);
    var waiting = items.filter(function (x) {
      return !x.workflow.canAct && !x.workflow.terminal; }).sort(byUrgency);
    var done = items.filter(function (x) { return x.workflow.terminal; });
    var waitingBy = {};
    waiting.forEach(function (x) {
      waitingBy[x.workflow.actor] = (waitingBy[x.workflow.actor] || 0) + 1;
    });
    var nearest = null;
    you.concat(waiting).forEach(function (x) {
      var d = x.workflow.deadlineAt;
      if (d !== null && (nearest === null || d < nearest.deadlineAt))
        nearest = { report: x.report, deadlineAt: d,
          deadlineText: x.workflow.deadlineText };
    });
    return { you: you, waiting: waiting, done: done,
      waitingBy: waitingBy, nearest: nearest, total: items.length };
  }
  // Owner project setup workflow from published fields only. Vault
  // balance is on-chain and not in this row, so funding is phrased
  // as "if needed", never claimed done/undone from web data.
  function projectWorkflow(project, reports, now) {
    now = now || Date.now();
    var pr = project || {};
    var rows = (reports || []).filter(function (r) {
      return r && pr.id && r.project_id === pr.id; });
    var nearest = null;
    rows.forEach(function (r) {
      var d = deadlineAt(r);
      if (d !== null && (nearest === null || d < nearest)) nearest = d;
    });
    var slaText = nearest !== null
      ? "Nearest triage SLA " + fmtDate(nearest)
      : "No live report deadline";
    if (pr.status === "closed")
      return { next: "Done — project closed", actor: "No one",
        actorKey: "none", canAct: false, deadlineText: "Closed — no deadline" };
    if (!pr.vault_address)
      return { next: "Deploy the vault with your wallet (caps + Triager wallet lock at deploy)",
        actor: "You (Project Owner)", actorKey: "owner", canAct: true,
        deadlineText: "No deadline — Hunters cannot be paid until the vault exists" };
    if (pr.status === "draft")
      return { next: "Fund the vault if needed, assign a Triager, then set the project Active",
        actor: "You (Project Owner)", actorKey: "owner", canAct: true,
        deadlineText: "No deadline — not open for reports yet" };
    if (pr.status === "paused" || pr.submissions_open === false)
      return { next: "Submissions paused — resume when ready; existing reports keep triaging",
        actor: "You (Project Owner)", actorKey: "owner", canAct: true,
        deadlineText: slaText };
    return { next: "Monitor incoming reports and SLA — the assigned Triager decides blind, you never approve",
      actor: "Assigned Triager (decisions) · You (monitoring)",
      actorKey: "triager", canAct: false, deadlineText: slaText };
  }
  function projectWorkflowLine(project, reports, now) {
    var w = projectWorkflow(project, reports, now);
    return "Next: " + w.next + " · Who: " + w.actor +
      " · Deadline: " + w.deadlineText;
  }

  var api = {
    OPEN: OPEN, TRIAGE_OPEN: TRIAGE_OPEN, DECIDED: DECIDED, VALID: VALID,
    LABELS: LABELS, isOpen: isOpen, isDecided: isDecided, isValid: isValid,
    statusLabel: statusLabel, statusTone: statusTone, slaDays: slaDays, submittedAt: submittedAt,
    fmtNum: fmtNum, fmtDate: fmtDate, fmtDateTime: fmtDateTime,
    deadlineAt: deadlineAt, daysUntil: daysUntil, slaState: slaState,
    deadlineLabel: deadlineLabel, projectName: projectName, ageDays: ageDays,
    queueSort: queueSort, queueFilter: queueFilter,
    STATUS_ORDER: STATUS_ORDER, statusCounts: statusCounts,
    timelineEvents: timelineEvents, claimHistory: claimHistory,
    projectMaxCap: projectMaxCap, projectStats: projectStats,
    projectFilterCounts: projectFilterCounts, projectBadges: projectBadges,
    submissionsOpen: submissionsOpen, isPrivate: isPrivate,
    leaderboardFilter: leaderboardFilter, scorePercent: scorePercent,
    filterProjects: filterProjects, facetVisibility: facetVisibility, projectHealth: projectHealth, scopeTargets: scopeTargets,
    SUBMIT_CHECKLIST: SUBMIT_CHECKLIST, checklistProgress: checklistProgress,
    sortLeaderboard: sortLeaderboard,
    hunterBadges: hunterBadges,
    BULK_STATUSES: BULK_STATUSES, bulkStatusEligible: bulkStatusEligible,
    bulkAssignEligible: bulkAssignEligible, bulkPlan: bulkPlan,
    bulkSummary: bulkSummary, REPORT_SORTS: REPORT_SORTS,
    sortReports: sortReports, VIEW_LIMIT: VIEW_LIMIT,
    normalizeView: normalizeView, parseViews: parseViews,
    upsertView: upsertView, NOTE_MAX: NOTE_MAX, noteError: noteError,
    summarize: summarize, ownerSummary: ownerSummary,
    SEVERITY_LABELS: SEVERITY_LABELS, payoutState: payoutState,
    mediationState: mediationState, filterSubmissions: filterSubmissions,
    submissionCounts: submissionCounts, DRAFT_LIMIT: DRAFT_LIMIT,
    normalizeDraft: normalizeDraft, parseDrafts: parseDrafts,
    upsertDraft: upsertDraft, removeDraft: removeDraft,
    draftTitle: draftTitle, welcomeSteps: welcomeSteps,
    scopeState: scopeState, triageSignal: triageSignal,
    MANAGED_LANES: MANAGED_LANES, managedFilter: managedFilter,
    managedMetrics: managedMetrics, TRIAGE_TEMPLATES: TRIAGE_TEMPLATES,
    triageTemplate: triageTemplate, quickActionsFor: quickActionsFor,
    WORKFLOW_STEPS: WORKFLOW_STEPS, roleWorkflow: roleWorkflow,
    workflowStage: workflowStage, workflowFor: workflowFor,
    workflowLine: workflowLine, workflowSummary: workflowSummary,
    projectWorkflow: projectWorkflow,
    projectWorkflowLine: projectWorkflowLine
  };
  global.SealedScopeDashboard = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
