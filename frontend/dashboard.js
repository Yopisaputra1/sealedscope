// SealedScope user dashboard helpers (pure, unit-tested).
// Submission history + projects + deadlines. A report's deadline is
// its triage deadline: submitted date + the project's sla_days
// (default 7). Only open reports (submitted/triaging) have a live
// deadline; decided reports show their submission date and status.
// Ask/claim amounts never appear here.
(function (global) {
  "use strict";
  var OPEN = ["submitted", "triaging"];
  var DAY = 864e5;

  function isOpen(status) { return OPEN.indexOf(status) !== -1; }
  function slaDays(report) {
    var n = Number(report && report.projects && report.projects.sla_days);
    return Number.isFinite(n) && n >= 1 && n <= 90 ? n : 7;
  }
  function submittedAt(report) {
    var t = Date.parse(report && report.created_at);
    return Number.isFinite(t) ? t : null;
  }
  function deadlineAt(report) {
    var t = submittedAt(report);
    return t === null ? null : t + slaDays(report) * DAY;
  }
  function daysUntil(deadline, now) {
    if (deadline === null || deadline === undefined) return null;
    return Math.ceil((deadline - (now || Date.now())) / DAY);
  }
  function deadlineLabel(report, now) {
    if (!isOpen(report && report.status)) return "—";
    var d = daysUntil(deadlineAt(report), now);
    if (d === null) return "—";
    if (d < 0) return Math.abs(d) + "d overdue";
    if (d === 0) return "due today";
    return "due in " + d + "d";
  }
  function projectName(report) {
    return (report && report.projects && report.projects.name) || "Project";
  }

  // reports: rows visible to the signed-in user (RLS already scoped:
  // Hunter = own, Triager = assigned projects, Project Owner = own
  // projects). myProjects: Project Owner's own projects (may have no
  // reports yet). Returns stats + history (newest first) + projects.
  function summarize(reports, myProjects, now) {
    now = now || Date.now();
    var rows = (reports || []).slice().sort(function (a, b) {
      return (submittedAt(b) || 0) - (submittedAt(a) || 0);
    });
    var open = rows.filter(function (r) { return isOpen(r.status); });
    var decided = rows.filter(function (r) {
      return ["approved", "claimed", "rejected"].indexOf(r.status) !== -1;
    });
    var nearest = null;
    open.forEach(function (r) {
      var d = deadlineAt(r);
      if (d !== null && (nearest === null || d < nearest.deadline))
        nearest = { report: r, deadline: d, label: deadlineLabel(r, now) };
    });
    var byProject = {};
    rows.forEach(function (r) {
      var name = projectName(r);
      var p = byProject[name] || (byProject[name] =
        { name: name, reports: 0, open: 0, nearestDeadline: null, status: null });
      p.reports++;
      if (isOpen(r.status)) {
        p.open++;
        var d = deadlineAt(r);
        if (d !== null && (p.nearestDeadline === null || d < p.nearestDeadline))
          p.nearestDeadline = d;
      }
    });
    (myProjects || []).forEach(function (pr) {
      if (!pr || !pr.name) return;
      var p = byProject[pr.name] || (byProject[pr.name] =
        { name: pr.name, reports: 0, open: 0, nearestDeadline: null, status: null });
      p.status = pr.status || p.status;
    });
    var projects = Object.keys(byProject).map(function (k) { return byProject[k]; })
      .sort(function (a, b) { return b.open - a.open || b.reports - a.reports; });
    return {
      total: rows.length, open: open.length, decided: decided.length,
      projectCount: projects.length, nearest: nearest,
      history: rows, projects: projects
    };
  }

  var api = {
    OPEN: OPEN, isOpen: isOpen, slaDays: slaDays, submittedAt: submittedAt,
    deadlineAt: deadlineAt, daysUntil: daysUntil, deadlineLabel: deadlineLabel,
    projectName: projectName, summarize: summarize
  };
  global.SealedScopeDashboard = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
