// SealedScope clean17 workspace system (2027-01-02, forward from
// clean16). One job per screen: the signed-in workspace is four tabs
// at most — Act now, Reports/Queue, Projects (Owner), Overview.
// clean12 added real tab semantics (ids/aria-controls/labelledby,
// roving tabindex, arrow keys, focus follows programmatic switches),
// a go() navigator so Act-now rows without a report id still land
// somewhere real, fold visibility synced to role-gated content, an
// empty "At a glance" strip that hides instead of showing a blank
// card, and a tab/fold reset on logout. This layer only moves
// existing nodes; auth, RLS and on-chain gates stay in
// supabase-app.js / the server.
(function (global) {
  "use strict";

  // Pure tab model (node-tested): which tabs each role page gets.
  var TABS = {
    researcher: [["now", "Act now"], ["reports", "My reports"], ["overview", "Overview"]],
    admin: [["now", "Act now"], ["reports", "Queue"], ["overview", "Overview"]],
    program: [["now", "Act now"], ["projects", "Projects"], ["reports", "Reports"], ["overview", "Overview"]]
  };
  // Unknown/auditor roles get NO workspace tabs — never silently
  // fall through to the Hunter set.
  function tabsFor(role) { return (TABS[role] || []).slice(); }
  // Workflow action label -> workspace tab it should open (null = link).
  function actionTab(label) {
    var t = String(label || "").trim().toLowerCase();
    if (t === "create / fund project" || t === "invite hunters" ||
        t === "assign triagers") return "projects";
    if (t === "open triage inbox") return "reports";
    return null;
  }
  var api = { TABS: TABS, tabsFor: tabsFor, actionTab: actionTab };
  global.SealedScopeClean17 = api;
  // One-release alias for anything still reading the clean16 name.
  global.SealedScopeClean16 = api;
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

  function show(tab, opts) {
    if (!panes[tab]) tab = "now";
    current = tab;
    Object.keys(panes).forEach(function (k) { panes[k].hidden = k !== tab; });
    Object.keys(tabBtns).forEach(function (k) {
      var on = k === tab;
      tabBtns[k].classList.toggle("on", on);
      tabBtns[k].setAttribute("aria-selected", on ? "true" : "false");
      tabBtns[k].tabIndex = on ? 0 : -1;
    });
    doc.body.dataset.wsTab = tab;
    // Programmatic switch: focus follows to the selected tab so
    // keyboard/screen-reader users land where the screen changed.
    if (opts && opts.focus && tabBtns[tab] && !tabBtns[tab].hidden)
      tabBtns[tab].focus({ preventScroll: true });
  }
  api.showTab = show;
  // Navigate to a tab, optionally opening a fold and focusing a
  // field inside it. Used by Act-now rows that carry no report id
  // (Owner project setup, starter rows) so no click is dead.
  function go(tab, foldId, focusId) {
    show(tab, { focus: !focusId });
    var fold = foldId && byId(foldId);
    if (fold) fold.open = true;
    var target = focusId && byId(focusId);
    if (target) {
      openFoldFor(target);
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      if (target.focus) {
        if (target.tabIndex < 0 && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(target.tagName))
          target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
    }
  }
  api.go = go;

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
      b.id = "wsTab-" + key;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-controls", "wsPane-" + key);
      b.setAttribute("aria-selected", key === "now" ? "true" : "false");
      b.tabIndex = key === "now" ? 0 : -1;
      b.dataset.wsTabBtn = key;
      b.addEventListener("click", function () { show(key); });
      tabBtns[key] = b; bar.appendChild(b);
      var pane = el("div", "ws-pane"); pane.id = "wsPane-" + key;
      pane.setAttribute("role", "tabpanel");
      pane.setAttribute("aria-labelledby", "wsTab-" + key);
      panes[key] = pane;
    });
    bar.addEventListener("keydown", function (e) {
      var keys = Object.keys(tabBtns).filter(function (k) {
        return !tabBtns[k].hidden; });
      var i = keys.indexOf(current);
      var next = null;
      if (e.key === "ArrowRight") next = keys[(i + 1) % keys.length];
      else if (e.key === "ArrowLeft")
        next = keys[(i - 1 + keys.length) % keys.length];
      else if (e.key === "Home") next = keys[0];
      else if (e.key === "End") next = keys[keys.length - 1];
      if (next) { e.preventDefault(); show(next, { focus: true }); }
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
    // Reports: search + status chips stay visible; every secondary
    // filter/tool folds away so the list is the first real content
    // (Immunefi list-first, compact filters).
    var subFilters = doc.querySelector("#sbSubmittedPanel > .submission-filters");
    var exportBtn = byId("sbExportReports");
    var exportRow = exportBtn && exportBtn.closest(".btn-row");
    if (subFilters && exportRow)
      foldRange(subFilters, exportRow, "More filters & tools",
        "wsReportFiltersFold");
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
    var role = doc.body.dataset.role || "";
    var tabs = tabsFor(role);
    var bar = byId("wsTabs");
    if (bar) bar.hidden = !tabs.length;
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
    if (!seen[current]) show(tabs.length ? tabs[0][0] : "now");
  }

  function wireSwitches() {
    // Opening a report (queue row, notification, deep link) must land
    // on the Reports tab where detail + chat + tools live.
    ["sbReportDetail", "sbChatBlock"].forEach(function (id) {
      var n = byId(id);
      if (!n) return;
      new MutationObserver(function () {
        if (!n.hidden && current !== "reports") {
          var ae = doc.activeElement;
          var stranded = ae && ae !== doc.body &&
            panes[current] && panes[current].contains(ae);
          show("reports", { focus: !!stranded });
        }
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
        if (tab) {
          e.preventDefault();
          var foldFor = { "Create / fund project": "wsCreateFold",
            "Invite Hunters": "wsInviteFold",
            "Assign Triagers": "wsAssignFold" };
          go(tab, foldFor[act.textContent.trim()], null);
          return;
        }
      }
      // "+N more" in a workflow bucket opens the full list tab.
      if (t.closest(".queue-more")) {
        show("reports", { focus: true }); return;
      }
      // Owner jump buttons / Edit: open the fold holding the target
      // before the app's own scroll handler runs.
      var jump = { sbOwnerGoCreate: "sbProjName", sbOwnerGoVault: "sbMyProjects",
                   sbOwnerGoTriagers: "sbProgramAdmins", sbOwnerGoAssign: "sbAssignProject" };
      if (t.id && jump[t.id]) {
        var dest = byId(jump[t.id]);
        // Pending Owner: destination tools are hidden/locked — the
        // jump must not land on an empty pane. Buttons are also
        // disabled in applyGate; this is the belt to that brace.
        var locked = !dest || dest.hidden ||
          (dest.closest && dest.closest("[hidden]"));
        if (locked) {
          e.preventDefault(); e.stopPropagation();
          show("now", { focus: true });
          var pend = byId("sbPendingNote");
          if (pend && !pend.hidden)
            pend.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
        show("projects", { focus: true });
        openFoldFor(dest);
        var adm = byId("sbProgramAdmins");
        if (t.id === "sbOwnerGoTriagers" && adm) adm.open = true;
        return;
      }
      // Only Edit opens the create/edit fold. Pause/Fund/Make/
      // Deploy act in place and must not pop the form open.
      if (t.closest("#sbMyProjects") &&
          /^Edit\b/.test(t.textContent.trim()))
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
    [["wsStaffFold", "sbStaffTools"], ["wsManagedFold", "sbManagedTriage"],
     ["wsFilterFold", "sbSeverityNote"]]
      .forEach(function (pair) {
        var fold = byId(pair[0]), tool = byId(pair[1]);
        if (!fold || !tool) return;
        var sync = function () { fold.hidden = tool.hidden; };
        new MutationObserver(sync).observe(tool,
          { attributes: true, attributeFilter: ["hidden"] });
        sync();
      });
    // "At a glance" hides while both stat containers are empty
    // (pending Owner, fresh account) instead of a blank card.
    var strip = doc.querySelector(".ws-stats");
    if (strip) {
      var syncStrip = function () {
        var filled = ["sbDashStats", "sbOwnerStats"].some(function (id) {
          var n = byId(id);
          return n && !n.hidden && n.children.length > 0;
        });
        strip.hidden = !filled;
      };
      ["sbDashStats", "sbOwnerStats"].forEach(function (id) {
        var n = byId(id); if (!n) return;
        new MutationObserver(syncStrip).observe(n,
          { childList: true, attributes: true,
            attributeFilter: ["hidden"] });
      });
      syncStrip();
    }
    // Logout / user switch: workspace returns to Act now with all
    // folds closed, so the next user never inherits tab/fold state.
    new MutationObserver(function () {
      if (doc.body.dataset.auth !== "signed-in") {
        show("now");
        doc.querySelectorAll("details.ws-fold[open]")
          .forEach(function (d) { d.open = false; });
      }
    }).observe(doc.body,
      { attributes: true, attributeFilter: ["data-auth"] });
    // Role arrives async; keep tab labels honest.
    new MutationObserver(syncTabs).observe(doc.body,
      { attributes: true, attributeFilter: ["data-role", "data-page"] });
  }

  if (doc.readyState === "loading")
    doc.addEventListener("DOMContentLoaded", build);
  else build();
})(typeof window !== "undefined" ? window : globalThis);
