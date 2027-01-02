// SealedScope clean11 workspace system (2027-01-02).
// One job per screen: the signed-in workspace is four tabs at most —
// Act now (You act now + primary action + numbers), Reports/Queue,
// Projects (Owner), Overview. Long lists and secondary tools live in
// their tab or a closed fold, never as one wall under the queue.
// This layer only moves existing nodes (ids, listeners, data flow
// untouched) and deletes true duplicates from the DOM. Auth, RLS and
// on-chain gates stay in supabase-app.js / the server.
(function (global) {
  "use strict";

  // Pure tab model (node-tested): which tabs each role page gets.
  var TABS = {
    researcher: [["now", "Act now"], ["reports", "My reports"], ["overview", "Overview"]],
    admin: [["now", "Act now"], ["reports", "Queue"], ["overview", "Overview"]],
    program: [["now", "Act now"], ["projects", "Projects"], ["reports", "Reports"], ["overview", "Overview"]]
  };
  function tabsFor(role) { return (TABS[role] || TABS.researcher).slice(); }
  // Workflow action label -> workspace tab it should open (null = link).
  function actionTab(label) {
    var t = String(label || "").trim().toLowerCase();
    if (t === "create / fund project" || t === "invite hunters" ||
        t === "assign triagers") return "projects";
    if (t === "open triage inbox") return "reports";
    return null;
  }
  var api = { TABS: TABS, tabsFor: tabsFor, actionTab: actionTab };
  global.SealedScopeClean11 = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  var doc = global.document;
  if (!doc || !doc.body) return;

  function byId(id) { return doc.getElementById(id); }
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  var built = false, panes = {}, tabBtns = {}, current = "now";

  function show(tab) {
    if (!panes[tab]) tab = "now";
    current = tab;
    Object.keys(panes).forEach(function (k) { panes[k].hidden = k !== tab; });
    Object.keys(tabBtns).forEach(function (k) {
      var on = k === tab;
      tabBtns[k].classList.toggle("on", on);
      tabBtns[k].setAttribute("aria-selected", on ? "true" : "false");
    });
    doc.body.dataset.wsTab = tab;
  }
  api.showTab = show;

  // Wrap a run of sibling nodes (from..to inclusive) in a closed fold.
  function foldRange(from, to, title, id) {
    if (!from || !to || byId(id)) return null;
    var parent = from.parentNode, nodes = [], n = from;
    while (n) { nodes.push(n); if (n === to) break; n = n.nextSibling; }
    if (nodes[nodes.length - 1] !== to) return null;
    var d = el("details", "fold ws-fold"); d.id = id;
    var s = el("summary", null, title); d.appendChild(s);
    parent.insertBefore(d, from);
    nodes.forEach(function (x) { d.appendChild(x); });
    return d;
  }
  function foldNode(node, title, id) {
    if (!node || byId(id)) return null;
    var d = el("details", "fold ws-fold"); d.id = id;
    d.appendChild(el("summary", null, title));
    node.parentNode.insertBefore(d, node);
    d.appendChild(node);
    return d;
  }
  function openFoldFor(node) {
    var d = node && node.closest ? node.closest("details.ws-fold") : null;
    if (d) d.open = true;
    return d;
  }

  function build() {
    if (built) return;
    var app = byId("sbApp");
    if (!app) return;
    built = true;

    // ---- delete true duplicates from the DOM (not CSS-hidden) ----
    // Hero h1 already names the role; "Hunter workspace" h2 repeats it.
    var title = byId("sbAppTitle"); if (title) title.remove();
    // Primary action already says Submit; the hint paragraph repeats it.
    var hint = byId("sbHunterSubmitHint"); if (hint) hint.remove();
    // Owner tools status already says this; the note repeats it.
    var pnote = byId("sbProgramNote"); if (pnote) pnote.remove();

    // ---- tab bar + panes ----
    var bar = el("nav", "ws-tabs"); bar.id = "wsTabs";
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", "Workspace sections");
    ["now", "projects", "reports", "overview"].forEach(function (key) {
      var b = el("button", "ws-tab"); b.type = "button";
      b.setAttribute("role", "tab");
      b.dataset.wsTabBtn = key;
      b.addEventListener("click", function () { show(key); });
      tabBtns[key] = b; bar.appendChild(b);
      var pane = el("div", "ws-pane"); pane.id = "wsPane-" + key;
      pane.setAttribute("role", "tabpanel");
      panes[key] = pane;
    });
    var who = byId("sbWho");
    var whoLine = who && who.parentNode;
    if (whoLine) whoLine.classList.add("ws-who");
    app.insertBefore(bar, app.firstChild);
    if (whoLine) app.insertBefore(whoLine, bar);
    var pending = byId("sbPendingNote");
    if (pending) app.insertBefore(pending, bar.nextSibling);
    ["now", "projects", "reports", "overview"].forEach(function (k) {
      app.appendChild(panes[k]);
    });

    // Act now: workflow queue first, then the numbers strip.
    var wf = byId("sbWorkflow"); if (wf) panes.now.appendChild(wf);
    var stats = byId("sbDashStats");
    if (stats) {
      var strip = el("section", "ws-stats");
      strip.setAttribute("aria-label", "Summary numbers");
      strip.appendChild(el("h3", "ws-stats-title", "At a glance"));
      strip.appendChild(stats);
      var ostats = byId("sbOwnerStats");
      if (ostats) strip.appendChild(ostats);
      panes.now.appendChild(strip);
    }

    // Projects (Owner): tools jump row, project list, folded forms.
    ["sbOwnerTools", "sbProgramProjects", "sbProgramAdmins"]
      .forEach(function (id) { var n = byId(id); if (n) panes.projects.appendChild(n); });

    // Reports/Queue: the whole reports block minus Owner project tools
    // (already extracted above), detail/chat/tools stay with the list.
    var reports = byId("sbReportsBlock");
    if (reports) panes.reports.appendChild(reports);
    // Decision/chat/on-chain tools belong with the report list,
    // never loose under Act now.
    ["sbPossibleDuplicates", "sbStaffTools", "sbRetestTools", "sbDispute",
     "sbOnchain", "sbChatBlock", "sbAttachments"].forEach(function (id) {
      var n = byId(id); if (n) panes.reports.appendChild(n);
    });

    // Overview: dashboard (stats already moved to Act now), claim
    // history, projects summary, owner health, audit-pack export.
    var dash = byId("sbDashboard");
    if (dash) panes.overview.appendChild(dash);

    // ---- folds for long/secondary surfaces ----
    foldNode(byId("sbStaffTools"),
      "Decision tools — selected report", "wsStaffFold");
    foldNode(byId("sbManagedTriage"),
      "Managed triage — signals & quick actions", "wsManagedFold");
    var sevNote = byId("sbSeverityNote");
    if (sevNote) foldNode(sevNote, "About these filters", "wsFilterFold");
    // Owner create/edit form: templates + every field + save row.
    var prog = byId("sbProgramProjects");
    if (prog) {
      var saveBtn = byId("sbSaveProject");
      var saveRow = saveBtn && saveBtn.closest(".btn-row");
      foldRange(byId("sbOwnerTemplates"), saveRow,
        "Create / edit project", "wsCreateFold");
      // Assign Triagers and Invite Hunters are their own folds.
      var heads = prog.querySelectorAll(":scope > h3");
      heads.forEach(function (h) {
        if (/Project Triagers/.test(h.textContent))
          foldRange(h, byId("sbProjectAdmins"), "Assign Triagers", "wsAssignFold");
        if (/Invited Hunters/.test(h.textContent))
          foldRange(h, byId("sbProjectHunters"), "Invite Hunters (private programs)", "wsInviteFold");
      });
    }
    var admins = byId("sbProgramAdmins");
    if (admins) admins.open = false;
    // Auditor: grant lookup + quick actions start closed; the receipt
    // tools are the page's one job and stay open.
    doc.querySelectorAll(".auditor-grant").forEach(function (d) { d.open = false; });

    syncTabs();
    show("now");
    wireSwitches();
  }

  function syncTabs() {
    var role = doc.body.dataset.role || "researcher";
    var tabs = tabsFor(role);
    var seen = {};
    tabs.forEach(function (t) {
      seen[t[0]] = true;
      if (tabBtns[t[0]]) {
        tabBtns[t[0]].textContent = t[1];
        tabBtns[t[0]].hidden = false;
      }
    });
    Object.keys(tabBtns).forEach(function (k) {
      if (!seen[k]) tabBtns[k].hidden = true;
    });
    if (!seen[current]) show("now");
  }

  function wireSwitches() {
    // Opening a report (queue row, notification, deep link) must land
    // on the Reports tab where detail + chat + tools live.
    ["sbReportDetail", "sbChatBlock"].forEach(function (id) {
      var n = byId(id);
      if (!n) return;
      new MutationObserver(function () {
        if (!n.hidden && current !== "reports") show("reports");
        if (!n.hidden && id === "sbReportDetail") {
          var sf = byId("wsStaffFold"); if (sf) sf.open = true;
        }
      }).observe(n, { attributes: true, attributeFilter: ["hidden"] });
    });
    doc.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      // Workflow actions that target this same page switch tabs
      // instead of reloading the hash to where you already are.
      var act = t.closest(".app-action");
      if (act) {
        var tab = actionTab(act.textContent);
        if (tab) { e.preventDefault(); show(tab); return; }
      }
      // "+N more" in a workflow bucket opens the full list tab.
      if (t.closest(".queue-more")) { show("reports"); return; }
      // Owner jump buttons / Edit: open the fold holding the target
      // before the app's own scroll handler runs.
      var jump = { sbOwnerGoCreate: "sbProjName", sbOwnerGoVault: "sbMyProjects",
                   sbOwnerGoTriagers: "sbProgramAdmins", sbOwnerGoAssign: "sbAssignProject" };
      if (t.id && jump[t.id]) {
        show("projects");
        openFoldFor(byId(jump[t.id]));
        var adm = byId("sbProgramAdmins");
        if (t.id === "sbOwnerGoTriagers" && adm) adm.open = true;
        return;
      }
      if (t.closest("#sbMyProjects") && /^(Edit|Deploy|Fund|Pause|Make|Revoke)/.test(t.textContent.trim()))
        openFoldFor(byId("sbProjName"));
    }, true);
    // "Signed in." is announced, not displayed as a second identity line.
    var status = byId("sbStatus");
    if (status) {
      var quiet = function () {
        status.classList.toggle("ws-status-quiet",
          status.textContent.trim() === "Signed in.");
      };
      new MutationObserver(quiet).observe(status,
        { childList: true, characterData: true, subtree: true });
      quiet();
    }
    // Folds wrapping role-gated tools hide with their tool.
    [["wsStaffFold", "sbStaffTools"], ["wsManagedFold", "sbManagedTriage"]]
      .forEach(function (pair) {
        var fold = byId(pair[0]), tool = byId(pair[1]);
        if (!fold || !tool) return;
        var sync = function () { fold.hidden = tool.hidden; };
        new MutationObserver(sync).observe(tool,
          { attributes: true, attributeFilter: ["hidden"] });
        sync();
      });
    // Role arrives async; keep tab labels honest.
    new MutationObserver(syncTabs).observe(doc.body,
      { attributes: true, attributeFilter: ["data-role", "data-page"] });
  }

  if (doc.readyState === "loading")
    doc.addEventListener("DOMContentLoaded", build);
  else build();
})(typeof window !== "undefined" ? window : globalThis);
