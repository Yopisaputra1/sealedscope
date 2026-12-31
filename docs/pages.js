// SealedScope role pages: one page per character, simple top nav,
// page title at the top of the app. Hash routes so GitHub Pages works:
//   #/home  #/projects  #/program  #/admin  #/researcher  #/auditor
// Visibility here is presentation only — login + role gating (supabase-app.js)
// and Supabase RLS still decide who actually sees data/tools.
(function (global) {
  "use strict";
  var PAGES = {
    home:       { title: "SealedScope — Private bug-bounty payouts", heading: "Private bug-bounty payouts." },
    projects:   { title: "Projects — SealedScope", heading: "Projects." },
    program:    { title: "Program — SealedScope", heading: "Program." },
    admin:      { title: "Admin — SealedScope", heading: "Admin." },
    researcher: { title: "Researcher — SealedScope", heading: "Researcher." },
    auditor:    { title: "Auditor — SealedScope", heading: "Auditor." }
  };
  // Which top-level blocks belong to which page.
  var BLOCK_PAGES = {
    "wallet-card": ["program", "admin", "researcher", "auditor"],
    "project-directory": ["home", "projects", "researcher"],
    "real-app": ["program", "admin", "researcher"],
    "auditor-panel": ["auditor"],
    "demo-login": ["home"],
    "simulator": ["home", "researcher"],
    "workflow": ["home"],
    "proof-section": ["home", "auditor"],
    "matrix-section": ["home", "auditor"],
    "hidden-section": ["home"]
  };
  // Sub-panels inside the real app, per role page. Reports + chat are
  // shared by the three signed-in roles; tools stay role-gated as before.
  var SUB_PAGES = {
    "sbNewReport": ["researcher"],
    "sbProgramNote": ["program"],
    "sbProgramProjects": ["program"],
    "sbProgramAdmins": ["program"],
    "sbStaffTools": ["admin"],
    "sbOnchain": ["admin", "researcher", "program"]
  };
  function routeFromHash(hash) {
    var m = /^#\/([a-z]+)/.exec(String(hash || ""));
    return m && PAGES[m[1]] ? m[1] : "home";
  }
  function visibleOn(map, id, page) {
    return !map[id] || map[id].indexOf(page) !== -1;
  }

  function apply(page) {
    var doc = global.document;
    if (!doc) return page;
    var meta = PAGES[page];
    doc.title = meta.title;
    var h = doc.getElementById("pageTitle");
    if (h) h.textContent = meta.heading;
    var sub = doc.getElementById("pageSub");
    if (sub) sub.hidden = page !== "home";
    var cta = doc.getElementById("heroCta");
    if (cta) cta.hidden = page !== "home";
    doc.querySelectorAll("[data-nav-page]").forEach(function (a) {
      var on = a.getAttribute("data-nav-page") === page;
      a.classList.toggle("on", on);
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    Object.keys(BLOCK_PAGES).forEach(function (id) {
      var el = doc.getElementById(id);
      if (el) el.style.display = visibleOn(BLOCK_PAGES, id, page) ? "" : "none";
    });
    Object.keys(SUB_PAGES).forEach(function (id) {
      var el = doc.getElementById(id);
      if (el) el.style.display = visibleOn(SUB_PAGES, id, page) ? "" : "none";
    });
    return page;
  }

  var api = { PAGES: PAGES, BLOCK_PAGES: BLOCK_PAGES, SUB_PAGES: SUB_PAGES,
              routeFromHash: routeFromHash, visibleOn: visibleOn, apply: apply };
  global.SealedScopePages = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  if (global.document) {
    var run = function () { apply(routeFromHash(global.location.hash)); };
    global.addEventListener("hashchange", run);
    if (global.document.readyState === "loading") {
      global.document.addEventListener("DOMContentLoaded", run);
    } else run();
  }
})(typeof window !== "undefined" ? window : globalThis);
