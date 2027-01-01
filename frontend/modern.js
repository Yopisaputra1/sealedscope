// SealedScope modern app-shell layer (2027-01-01).
// References: Linear (command palette, hairlines, density), Vercel
// Geist (dark neutral, one accent), Stripe (tables, status dots),
// Raycast (CmdK), Immunefi/Cantina (program rows, detail rail),
// Figma (tokens/components). Presentation + navigation only —
// auth, RLS and on-chain gates are untouched. No sealed values.
(function (global) {
  "use strict";
  var ROUTES = [
    { id: "home", label: "Home", hint: "Sealed payouts overview", hash: "#/home", keys: "home landing" },
    { id: "projects", label: "Opportunities", hint: "Browse programs, scope, caps", hash: "#/projects", keys: "projects programs bounty opportunities" },
    { id: "how", label: "How it works", hint: "Simulator, FAQ, who sees what", hash: "#/how", keys: "how faq simulator help" },
    { id: "leaderboard", label: "Leaderboard", hint: "Hunter reputation points", hash: "#/leaderboard", keys: "leaderboard hunters reputation rank" },
    { id: "receipt", label: "Verify receipt", hint: "Public binding check, no wallet", hash: "#/receipt", keys: "verify receipt auditor proof" },
    { id: "login", label: "Sign in", hint: "Email, Google or wallet", hash: "#/login", keys: "sign in login account" },
    { id: "signup", label: "Create account", hint: "Hunter, Triager or Project Owner", hash: "#/signup", keys: "sign up register create account join" },
    { id: "auditor", label: "Auditor", hint: "Wallet-only receipt decrypt", hash: "#/auditor", keys: "auditor decrypt receipt wallet" },
    { id: "disputes", label: "Dispute Center", hint: "Appeals, second reviewer", hash: "#/disputes", keys: "disputes appeals" },
    { id: "notifications", label: "Notifications", hint: "Reports, messages, status", hash: "#/notifications", keys: "notifications alerts inbox" },
    { id: "profile", label: "My profile", hint: "Name, wallet, email alerts", hash: "#/profile", keys: "profile wallet" },
    { id: "settings", label: "Settings", hint: "Profile, wallets, payments", hash: "#/settings", keys: "settings profile wallets payments payout" },
    { id: "program", label: "Project Owner", hint: "Create, deploy, fund, assign", hash: "#/program", keys: "owner program dashboard" },
    { id: "admin", label: "Triager", hint: "Blind triage queue", hash: "#/admin", keys: "triager admin queue" },
    { id: "researcher", label: "Hunter", hint: "My reports and claims", hash: "#/researcher", keys: "hunter researcher reports" }
  ];
  function filterCommands(query, allowedIds) {
    var q = String(query || "").trim().toLowerCase();
    return ROUTES.filter(function (r) {
      if (allowedIds && allowedIds.indexOf(r.id) === -1) return false;
      if (!q) return true;
      return (r.label + " " + r.hint + " " + r.keys).toLowerCase()
        .indexOf(q) !== -1;
    });
  }
  function nextIndex(current, delta, length) {
    if (!length) return -1;
    return ((current + delta) % length + length) % length;
  }
  function wizardProgress(values) {
    // values: [bugFilled, proofFilled, sealedFilled] booleans.
    var done = values.filter(Boolean).length;
    return { done: done, total: values.length,
      pct: values.length ? Math.round(done / values.length * 100) : 0 };
  }
  var api = { ROUTES: ROUTES, filterCommands: filterCommands,
    nextIndex: nextIndex, wizardProgress: wizardProgress };
  global.SealedScopeModern = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  var doc = global.document;
  if (!doc || !doc.body) return;

  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ---------- toast (Stripe/Linear style, one stack) ----------
  var toastStack = el("div", "toast-stack");
  toastStack.setAttribute("aria-live", "polite");
  doc.body.appendChild(toastStack);
  function toast(message) {
    var t = el("div", "toast", message);
    t.setAttribute("role", "status");
    toastStack.appendChild(t);
    setTimeout(function () { t.classList.add("toast-out"); }, 2600);
    setTimeout(function () { t.remove(); }, 3000);
  }
  global.SealedToast = toast;

  // ---------- command palette (Cmd/Ctrl+K, Raycast pattern) ----------
  var trigger = el("button", "cmdk-trigger");
  trigger.type = "button";
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.innerHTML = "<span>Search</span><kbd>⌘K</kbd>";
  var actions = doc.querySelector(".topbar-actions");
  if (actions) actions.insertBefore(trigger, actions.firstChild);

  var backdrop = el("div", "cmdk-backdrop");
  backdrop.hidden = true;
  var palette = el("div", "cmdk");
  palette.setAttribute("role", "dialog");
  palette.setAttribute("aria-modal", "true");
  palette.setAttribute("aria-label", "Command palette");
  var input = el("input", "cmdk-input");
  input.type = "text";
  input.placeholder = "Jump to a page… (opportunities, receipt, sign in)";
  input.setAttribute("aria-label", "Search pages");
  var list = el("div", "cmdk-list");
  list.setAttribute("role", "listbox");
  var foot = el("div", "cmdk-foot", "↑↓ navigate · Enter open · Esc close");
  palette.append(input, list, foot);
  backdrop.appendChild(palette);
  doc.body.appendChild(backdrop);

  var active = 0, current = [], lastFocus = null;
  function allowedIds() {
    // Mirror the visible nav: never offer a role page the nav hides.
    var signedIn = doc.body.dataset.auth === "signed-in";
    // Signed in: never offer Sign in / Create account (they bounce
    // back to the role page). Signed out: no account pages.
    var ids = ["home", "projects", "how", "leaderboard", "receipt", "auditor"]
      .concat(signedIn ? [] : ["login", "signup"]);
    doc.querySelectorAll("[data-nav-page]").forEach(function (a) {
      var id = a.getAttribute("data-nav-page");
      if (!a.hidden && ids.indexOf(id) === -1) ids.push(id);
    });
    if (signedIn)
      ids.push("profile", "settings", "notifications", "disputes");
    return ids;
  }
  function paint() {
    current = filterCommands(input.value, allowedIds());
    active = Math.min(active, Math.max(0, current.length - 1));
    list.textContent = "";
    if (!current.length) {
      list.appendChild(el("p", "cmdk-empty", "No page matches. Try “opportunities” or “receipt”."));
      return;
    }
    current.forEach(function (r, i) {
      var b = el("button", "cmdk-item" + (i === active ? " on" : ""));
      b.type = "button";
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", i === active ? "true" : "false");
      b.append(el("b", null, r.label), el("span", null, r.hint));
      b.onclick = function () { go(r); };
      b.onmouseenter = function () { active = i; paint(); };
      list.appendChild(b);
    });
  }
  function openPalette() {
    lastFocus = doc.activeElement;
    backdrop.hidden = false;
    doc.body.classList.add("cmdk-open");
    input.value = ""; active = 0; paint();
    input.focus();
  }
  function closePalette() {
    backdrop.hidden = true;
    doc.body.classList.remove("cmdk-open");
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function go(route) {
    closePalette();
    global.location.hash = route.hash;
    toast(route.label);
  }
  trigger.onclick = openPalette;
  backdrop.addEventListener("mousedown", function (e) {
    if (e.target === backdrop) closePalette();
  });
  input.addEventListener("input", function () { active = 0; paint(); });
  doc.addEventListener("keydown", function (e) {
    var typing = /INPUT|TEXTAREA|SELECT/.test(
      (doc.activeElement && doc.activeElement.tagName) || "");
    if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === "k") {
      e.preventDefault();
      backdrop.hidden ? openPalette() : closePalette();
      return;
    }
    if (backdrop.hidden) return;
    if (e.key === "Escape") closePalette();
    else if (e.key === "ArrowDown") { e.preventDefault();
      active = nextIndex(active, 1, current.length); paint(); }
    else if (e.key === "ArrowUp") { e.preventDefault();
      active = nextIndex(active, -1, current.length); paint(); }
    else if (e.key === "Enter" && current[active]) go(current[active]);
    else if (typing && e.key === "Tab") e.preventDefault();
  });

  // ---------- mobile bottom nav active state ----------
  function paintBottomNav() {
    var page = doc.body.dataset.page || "home";
    doc.querySelectorAll(".bottom-nav a").forEach(function (a) {
      var on = a.getAttribute("data-bottom-page") === page;
      a.classList.toggle("on", on);
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }
  global.addEventListener("hashchange", function () {
    setTimeout(paintBottomNav, 0);
  });
  paintBottomNav();

  // ---------- mobile filter sheet (drawer) ----------
  var sheetBackdrop = el("div", "sheet-backdrop");
  sheetBackdrop.hidden = true;
  doc.body.appendChild(sheetBackdrop);
  var sheet = el("div", "filter-sheet");
  sheet.hidden = true;
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-label", "Project filters");
  var sheetHead = el("div", "filter-sheet-head");
  sheetHead.appendChild(el("b", null, "Filters"));
  var sheetClose = el("button", "chip", "Done");
  sheetClose.type = "button";
  sheetHead.appendChild(sheetClose);
  sheet.appendChild(sheetHead);
  doc.body.appendChild(sheet);
  var sheetHome = [];
  function openSheet() {
    ["sbProjectFilters", "sbProjectFacets"].forEach(function (id) {
      var n = doc.getElementById(id);
      if (n && n.parentNode !== sheet) {
        sheetHome.push([n, n.parentNode, n.nextSibling]);
        sheet.appendChild(n);
      }
    });
    sheet.hidden = false;
    doc.body.classList.add("filter-sheet-open");
    sheetBackdrop.hidden = false;
  }
  function closeSheet() {
    sheetHome.forEach(function (rec) {
      rec[1].insertBefore(rec[0], rec[2]);
    });
    sheetHome = [];
    sheet.hidden = true;
    doc.body.classList.remove("filter-sheet-open");
    sheetBackdrop.hidden = true;
  }
  sheetClose.onclick = closeSheet;
  sheetBackdrop.onclick = closeSheet;
  var filtersBtn = doc.getElementById("sbProjectFiltersBtn");
  if (filtersBtn) filtersBtn.addEventListener("click", function () {
    setTimeout(function () {
      var open = filtersBtn.getAttribute("aria-expanded") === "true" ||
        filtersBtn.classList.contains("on");
      if (open && global.innerWidth <= 640) openSheet();
      else closeSheet();
    }, 0);
  });
  doc.addEventListener("keydown", function (e) {
    if (e.key === "Escape") closeSheet();
  });

  // ---------- view toggle + filter chips: toast confirmation ----------
  ["sbViewGrid", "sbViewTable"].forEach(function (id) {
    var b = doc.getElementById(id);
    if (b) b.addEventListener("click", function () {
      toast(id === "sbViewGrid" ? "Card view" : "Table view");
    });
  });

  // ---------- submit wizard progress (4 steps, real fields) ----------
  // Immunefi logged-in pattern: project + asset/target first, then
  // bug, proof, sealed numbers. Target picker fills the asset.
  var wizard = doc.getElementById("submitWizard");
  var form = doc.getElementById("sbNewReport");
  if (wizard && form) {
    var steps = [
      { label: "Project & target", ids: ["sbReportProject", "sbAsset"] },
      { label: "The bug", ids: ["sbTitle", "sbRootCause"] },
      { label: "Proof", ids: ["sbSteps"] },
      { label: "Sealed numbers", ids: ["sbAsk"] }
    ];
    var bar = el("div", "wizard-bar");
    var fill = el("span", "wizard-fill");
    bar.appendChild(fill);
    var dots = el("div", "wizard-steps");
    wizard.append(bar, dots);
    function paintWizard() {
      var values = steps.map(function (s) {
        return s.ids.every(function (id) {
          var n = doc.getElementById(id);
          return n && String(n.value || "").trim().length > 0;
        });
      });
      var p = wizardProgress(values);
      fill.style.width = p.pct + "%";
      dots.textContent = "";
      steps.forEach(function (s, i) {
        var d = el("span", "wizard-step" + (values[i] ? " done" : ""),
          (values[i] ? "✓ " : (i + 1) + " · ") + s.label);
        dots.appendChild(d);
      });
      wizard.setAttribute("aria-label",
        "Submit progress: " + p.done + " of " + p.total + " steps ready");
    }
    form.addEventListener("input", paintWizard);
    form.addEventListener("change", paintWizard);
    paintWizard();
  }
})(typeof window !== "undefined" ? window : globalThis);
