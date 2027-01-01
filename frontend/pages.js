// SealedScope role pages: one page per character, simple top nav,
// page title at the top of the app. Hash routes so GitHub Pages works:
//   #/home  #/projects  #/how  #/leaderboard  #/login  #/signup  #/program  #/admin
//   #/researcher  #/auditor  #/notifications  #/profile (login only)
// Before login only Home + Projects + How it works + Leaderboard are
// in the nav. After login the public nav disappears (Yopi
// 2027-01-01): Owner/Triager see only their role page; Hunter also
// keeps Projects + Leaderboard (submit + reputation). Bell and
// avatar menu live in the top bar, not the nav. Sign in is for existing accounts (no role picker);
// Create account holds the role picker. Role pages appear after login, matched to the signed-in
// role. Auditor is its own wallet-only page (no account): it never
// sits in the Hunter/Triager/Project Owner nav. Visibility here is presentation only — login + role
// gating (supabase-app.js) and Supabase RLS still decide who actually
// sees data/tools.
(function (global) {
  "use strict";
  // One page, one main action — the sub-line says it in one sentence.
  var PAGES = {
    home:       { title: "SealedScope — Private bug-bounty payouts", heading: "Private bug-bounty payouts.",
                  sub: "The hunter asks in secret, the triager approves in secret, and the contract pays the smaller number — revealing neither." },
    projects:   { title: "Opportunities — SealedScope", heading: "Opportunities.",
                  sub: "Browse open projects first — scope, caps and rules are public, reports and amounts stay sealed." },
    how:        { title: "How it works — SealedScope", heading: "How it works.",
                  sub: "Fund, submit sealed, approve blind, claim once — plus the questions clients and Hunters ask first." },
    leaderboard:{ title: "Leaderboard — SealedScope", heading: "Leaderboard.",
                  sub: "Hunter reputation points from valid reports — points, never money." },
    login:      { title: "Sign in — SealedScope", heading: "Sign in.",
                  sub: "Welcome back. Sign in with your existing account — no role pick again." },
    signup:     { title: "Create account — SealedScope", heading: "Create account.",
                  sub: "Pick your role, add name, email and password — then verify your email." },
    verify:     { title: "Verify your email — SealedScope", heading: "Verify your email.",
                  sub: "If a confirmation link was sent to your email, open it, then sign in." },
    program:    { title: "Project Owner — SealedScope", heading: "Project Owner.",
                  sub: "Create a project, deploy its vault, fund it." },
    admin:      { title: "Triager — SealedScope", heading: "Triager.",
                  sub: "Pick a report, judge the proof, approve a tier blind." },
    researcher: { title: "Hunter — SealedScope", heading: "Hunter.",
                  sub: "Submit a sealed report, then claim once." },
    auditor:    { title: "Auditor — SealedScope", heading: "Auditor.",
                  sub: "Check a receipt — nothing else opens." },
    notifications: { title: "Notifications — SealedScope", heading: "Notifications.",
                  sub: "New reports, messages and status changes — click one to open it." },
    profile:    { title: "My profile — SealedScope", heading: "My profile.",
                  sub: "Your name, wallet address and email alerts — amounts never appear here." }
  };
  // Inside the signed-in app, the page's main action comes first;
  // profile/chat sit below it (notifications have their own page). CSS makes #sbApp a flex
  // column; these orders only move blocks, never hide or gate them.
  var ORDER = {
    researcher: { sbReportsBlock: 1, sbAttachments: 2, sbOnchain: 3, sbRetestTools: 4, sbDispute: 5 },
    admin:      { sbReportsBlock: 1, sbStaffTools: 2, sbOnchain: 3, sbRetestTools: 4, sbAttachments: 5 },
    program:    { sbOwnerTools: 0, sbProgramProjects: 1, sbProgramAdmins: 2, sbReportsBlock: 3, sbRetestTools: 4, sbAttachments: 5, sbDashboard: 8 }
  };
  var ORDER_TAIL = { sbDashboard: 0, sbChatBlock: 50 };
  // Which top-level blocks belong to which page.
  // Home is explanation only: hero + feature explanations, no page
  // buttons (the top nav is the only way between pages). Everything
  // with its own page lives on that page, not duplicated on Home.
  var BLOCK_PAGES = {
    "home-summary": ["home"],
    "how-page": ["how"],
    "leaderboard-page": ["leaderboard"],
    "notifications-page": ["notifications"],
    "profile-page": ["profile"],
    "project-directory": ["projects"],
    "onboarding-section": ["home", "how", "program", "admin", "researcher", "auditor"],
    "real-app": ["login", "signup", "verify", "program", "admin", "researcher"],
    "auditor-panel": ["auditor"],
    "demo-login": ["researcher"],
    "simulator": ["how"],
    "simulator-locked": ["how"],
    "workflow": ["how"],
    "proof-section": ["how"],
    "matrix-section": ["how"],
    "hidden-section": ["how"]
  };
  // Sub-panels inside the real app, per role page. Reports + chat are
  // shared by the three signed-in roles; tools stay role-gated as before.
  var SUB_PAGES = {
    "sbOwnerTools": ["program"],
    "sbProgramNote": ["program"],
    "sbProgramProjects": ["program"],
    "sbProgramAdmins": ["program"],
    "sbStaffTools": ["admin"],
    "sbRetestTools": ["program", "admin", "researcher"],
    "sbDispute": ["researcher"],
    "sbOnchain": ["admin", "researcher"]
  };
  var ROLE_PAGES = ["program", "admin", "researcher"];
  // Auth state fed by supabase-app.js (setAuth/setDemo). Until it is
  // known, role routes render the login page (Auditor is wallet-only
  // and exempt) — no role page
  // ever flashes before login. Demo fallback (no Supabase config)
  // unlocks every role page for the local demo.
  var auth = { known: false, role: null, demo: false };
  var intendedRole = null;
  function resolvePage(page) {
    // Notifications live on their own page, login only — no panel on
    // any role page. Signed out / unknown auth / demo: sign in first.
    if (page === "notifications" || page === "profile") {
      return (!auth.demo && auth.known && auth.role) ? page : "login";
    }
    if (ROLE_PAGES.indexOf(page) !== -1) {
      if (auth.demo) return page;
      if (!auth.known || !auth.role) return "login";
      return auth.role === page ? page : auth.role;
    }
    if ((page === "login" || page === "signup" || page === "verify") && !auth.demo && auth.known && auth.role) return auth.role;
    return page;
  }
  function setAuth(role) {
    auth = { known: true, role: role || null, demo: false };
    if (role) intendedRole = null;
    return apply(routeFromHash(global.location && global.location.hash));
  }
  function setDemo() {
    auth = { known: true, role: null, demo: true };
    return apply(routeFromHash(global.location && global.location.hash));
  }
  function routeFromHash(hash) {
    var m = /^#\/([a-z]+)/.exec(String(hash || ""));
    return m && PAGES[m[1]] ? m[1] : "home";
  }
  function visibleOn(map, id, page) {
    return !map[id] || map[id].indexOf(page) !== -1;
  }

  function apply(requested) {
    var page = resolvePage(requested);
    var doc = global.document;
    if (!doc) return page;
    // Known auth + wrong page: move the hash too (deep link to a role
    // page while signed out lands on #/login, picker preselected).
    if (auth.known && !auth.demo && page !== requested && global.location &&
        routeFromHash(global.location.hash) === requested) {
      if (ROLE_PAGES.indexOf(requested) !== -1 && !auth.role) intendedRole = requested;
      global.location.hash = "#/" + page;
    }
    var brand = doc.getElementById("brandHome");
    if (brand) {
      var signedInBrand = auth.known && !auth.demo && !!auth.role;
      brand.href = signedInBrand ? "#/" + auth.role : "#/home";
      brand.setAttribute("aria-label",
        signedInBrand ? "SealedScope — my page" : "SealedScope home");
    }
    var meta = PAGES[page];
    doc.title = meta.title;
    if (doc.body) doc.body.dataset.page = page;
    if (doc.documentElement) doc.documentElement.dataset.route = page;
    var h = doc.getElementById("pageTitle");
    if (h) h.textContent = meta.heading;
    var sub = doc.getElementById("pageSub");
    if (sub) { sub.hidden = false; sub.textContent = meta.sub; }
    var order = ORDER[page] || {};
    Object.keys(ORDER_TAIL).concat(Object.keys(order)).forEach(function (id) {
      var el = doc.getElementById(id);
      if (el) el.style.order = String(order[id] != null ? order[id] : ORDER_TAIL[id]);
    });
    doc.querySelectorAll("[data-nav-page]").forEach(function (a) {
      var navPage = a.getAttribute("data-nav-page");
      // Before login: Home + Projects + How it works + Leaderboard.
      // After login: public nav gone — Owner/Triager only their role
      // page; Hunter role page + Projects + Leaderboard. Auditor
      // shows only on the Auditor page itself. Demo: everything.
      var signedInNav = auth.known && !auth.demo && !!auth.role;
      a.hidden = ROLE_PAGES.indexOf(navPage) !== -1
        ? !(auth.demo || (auth.known && auth.role === navPage))
        : navPage === "auditor"
          ? !(auth.demo || page === "auditor")
          : signedInNav
            ? !(auth.role === "researcher" &&
                (navPage === "projects" || navPage === "leaderboard"))
            : false;
      var on = navPage === page;
      a.classList.toggle("on", on);
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    Object.keys(BLOCK_PAGES).forEach(function (id) {
      var el = doc.getElementById(id);
      if (el) el.style.display = visibleOn(BLOCK_PAGES, id, page) ? "" : "none";
    });
    // Simulator is login-only (Yopi 2027-01-01): real signed-in role
    // unlocks it on How it works; signed-out, unknown-auth and the
    // no-account demo fallback all get the locked card instead.
    var signedIn = auth.known && !auth.demo && !!auth.role;
    var sim = doc.getElementById("simulator");
    if (sim) { sim.hidden = !signedIn; sim.style.display = page === "how" && signedIn ? "" : "none"; }
    // Sign in and Create account are separate pages/forms: name + role
    // picker live only on signup, forgot/resend/social only on sign-in.
    var signInForm = doc.getElementById("sbSignInForm");
    if (signInForm) signInForm.hidden = page !== "login";
    var signUpForm = doc.getElementById("sbSignUpForm");
    if (signUpForm) signUpForm.hidden = page !== "signup";
    var verifyForm = doc.getElementById("sbVerifyForm");
    if (verifyForm) verifyForm.hidden = page !== "verify";
    var locked = doc.getElementById("simulator-locked");
    if (locked) locked.style.display = page === "how" && !signedIn ? "" : "none";
    Object.keys(SUB_PAGES).forEach(function (id) {
      var el = doc.getElementById(id);
      if (el) el.style.display = visibleOn(SUB_PAGES, id, page) ? "" : "none";
    });
    return page;
  }

  var api = { PAGES: PAGES, BLOCK_PAGES: BLOCK_PAGES, SUB_PAGES: SUB_PAGES, ORDER: ORDER, ORDER_TAIL: ORDER_TAIL,
              ROLE_PAGES: ROLE_PAGES, routeFromHash: routeFromHash, visibleOn: visibleOn, apply: apply,
              resolvePage: resolvePage, setAuth: setAuth, setDemo: setDemo,
              intendedRole: function () { return intendedRole; },
              authState: function () { return { known: auth.known, role: auth.role, demo: auth.demo }; } };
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
