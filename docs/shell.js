// SealedScope shell system v14 (2027-01-02) — forward fix, no revert.
// One shell for every POV. Real ideas, not decoration:
//  1. Immunefi-style submit preflight: live completeness checklist
//     (title/asset/root cause/summary/impact/steps/ask) with the
//     exact missing items — quality gate before the wallet tx.
//  2. Immunefi scope checker on project detail: paste an asset,
//     get In / Out / Not listed from the published scope rows.
//  3. Cantina-style Opportunities decision strip: result count +
//     active filters + one-tap clear, always with search visible.
//  4. Linear-style keyboard: ? help, g+h/o/w/l/v navigation,
//     / focuses search. Never fires while typing.
//  5. Receipt share link stays disabled until a verify actually
//     passes; header CTA swaps Sign in <-> Create account so it
//     is present and primary on both auth pages.
(function (global) {
  "use strict";

  // ---------- pure helpers (node-tested) ----------
  var PREFLIGHT = [
    ["title", "Title (10+ chars)", function (v) { return v.trim().length >= 10; }],
    ["asset", "Affected asset", function (v) { return v.trim().length >= 3; }],
    ["rootCause", "Root cause / broken invariant", function (v) { return v.trim().length >= 20; }],
    ["summary", "Summary", function (v) { return v.trim().length >= 30; }],
    ["impact", "Impact", function (v) { return v.trim().length >= 20; }],
    ["steps", "Steps to reproduce", function (v) { return v.trim().length >= 40; }],
    ["ask", "Sealed ask > 0", function (v) { return Number(v) > 0; }]
  ];
  function preflight(fields) {
    fields = fields || {};
    var items = PREFLIGHT.map(function (p) {
      return { key: p[0], label: p[1], ok: !!p[2](String(fields[p[0]] == null ? "" : fields[p[0]])) };
    });
    var done = items.filter(function (i) { return i.ok; }).length;
    return { items: items, done: done, total: items.length,
             missing: items.filter(function (i) { return !i.ok; }).map(function (i) { return i.label; }),
             ready: done === items.length };
  }

  function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9./:_-]+/g, " ").trim(); }
  function scopeVerdict(query, inList, outList) {
    var q = norm(query);
    if (!q) return { verdict: "empty", match: "" };
    function hit(list) {
      return (list || []).filter(function (t) {
        var n = norm(t);
        return n && (n.indexOf(q) !== -1 || q.indexOf(n) !== -1 ||
          q.split(" ").some(function (w) { return w.length > 3 && n.indexOf(w) !== -1; }));
      })[0] || "";
    }
    var out = hit(outList);
    if (out) return { verdict: "out", match: out }; // Out always wins.
    var inn = hit(inList);
    if (inn) return { verdict: "in", match: inn };
    return { verdict: "unlisted", match: "" };
  }

  function activeFilters(state) {
    state = state || {};
    var out = [];
    if (state.query) out.push("“" + state.query + "”");
    if (state.chip && state.chip !== "all") out.push(state.chip);
    ["submissions", "vault", "safeHarbor", "minCap", "maxSla", "minHealth"].forEach(function (k) {
      if (state[k]) out.push(k + ": " + state[k]);
    });
    return out;
  }

  var GO = { h: "#/home", o: "#/projects", w: "#/how", l: "#/leaderboard", v: "#/receipt" };
  function shortcutRoute(prevKey, key) {
    if (prevKey === "g" && GO[key]) return GO[key];
    return "";
  }

  function headerCta(page) {
    return page === "login"
      ? { text: "Create account", href: "#/signup" }
      : { text: "Sign in", href: "#/login" };
  }

  var api = { preflight: preflight, scopeVerdict: scopeVerdict,
              activeFilters: activeFilters, shortcutRoute: shortcutRoute,
              headerCta: headerCta };
  global.SealedScopeShell = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (!global.document) return;

  var doc = global.document;
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function byId(id) { return doc.getElementById(id); }

  // ---------- header CTA: present + primary on auth pages ----------
  function syncHeaderCta() {
    var a = byId("sbDashSignIn");
    if (!a || a.hidden) return;
    var c = headerCta(doc.body && doc.body.dataset.page);
    if (a.textContent !== c.text) a.textContent = c.text;
    if (a.getAttribute("href") !== c.href) a.setAttribute("href", c.href);
  }

  // Privacy page has no pages.js: wire its hamburger here so the
  // shell behaves the same (index keeps pages.js as the owner).
  function wirePrivacyNav() {
    if (global.SealedScopePages) return;
    var nt = byId("navToggle"), nav = byId("pageNav");
    if (!nt || !nav || nt.dataset.wired) return;
    nt.dataset.wired = "1";
    nt.addEventListener("click", function () {
      var open = nav.classList.toggle("nav-open");
      doc.body.classList.toggle("nav-menu-open", open);
      nt.setAttribute("aria-expanded", open ? "true" : "false");
      nt.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
    });
  }

  // ---------- How: flow first, simulator next, FAQ last ----------
  function arrangeHow() {
    var how = byId("how-page");
    if (!how || byId("shellHowFlow")) return;
    var flow = el("ol", "shell-flow"); flow.id = "shellHowFlow";
    [["1 · Fund", "Owner deploys + funds the vault; caps lock."],
     ["2 · Submit sealed", "Hunter seals severity + ask with FHE."],
     ["3 · Approve blind", "Triager judges proof, picks a tier blind."],
     ["4 · Claim once", "Contract pays min(ask, cap), receipt sealed."]
    ].forEach(function (s) {
      var li = el("li"); li.appendChild(el("b", "", s[0]));
      li.appendChild(el("span", "", s[1])); flow.appendChild(li);
    });
    how.insertBefore(flow, how.firstChild);
    // Simulator (locked or live) belongs right after the flow,
    // before the FAQ — one simulator, no duplicate hint above FAQ.
    var sim = byId("simulator"), locked = byId("simulator-locked");
    [locked, sim].forEach(function (n) {
      if (n && n.parentNode) how.insertBefore(n, flow.nextSibling);
    });
    var hint = how.querySelector(":scope > p.hint");
    if (hint && /simulator unlocks/i.test(hint.textContent)) hint.remove();
  }

  // ---------- Opportunities decision strip ----------
  function decisionStrip() {
    var feed = byId("sbProjectFeed");
    if (!feed || byId("shellDecision")) return;
    var bar = el("div", "shell-decision"); bar.id = "shellDecision"; bar.hidden = true;
    bar.setAttribute("role", "status");
    var txt = el("span", "shell-decision-text", "All opportunities");
    var clear = el("button", "chip shell-clear", "Clear all");
    clear.type = "button"; clear.hidden = true;
    clear.addEventListener("click", function () {
      var c = byId("sbProjectClear");
      if (c) c.click();
      ["sbProjectSearch"].forEach(function (id) {
        var n = byId(id);
        if (n) { n.value = ""; n.dispatchEvent(new Event("input", { bubbles: true })); }
      });
      ["sbFilterSubmissions", "sbFilterVault", "sbFilterSafeHarbor",
       "sbFilterMinCap", "sbFilterMaxSla", "sbFilterMinHealth"].forEach(function (id) {
        var n = byId(id);
        if (n) { n.value = ""; n.dispatchEvent(new Event("change", { bubbles: true })); }
      });
      update();
    });
    bar.appendChild(txt); bar.appendChild(clear);
    var controls = byId("sbProjectControls");
    if (controls) controls.after(bar); else feed.prepend(bar);
    function val(id) { var n = byId(id); return n ? n.value : ""; }
    function update() {
      var chip = doc.querySelector("[data-project-filter].on");
      var filters = activeFilters({
        query: val("sbProjectSearch").trim(),
        chip: chip ? chip.getAttribute("data-project-filter") : "all",
        submissions: val("sbFilterSubmissions"), vault: val("sbFilterVault"),
        safeHarbor: val("sbFilterSafeHarbor"), minCap: val("sbFilterMinCap"),
        maxSla: val("sbFilterMaxSla"), minHealth: val("sbFilterMinHealth")
      });
      // Result count lives once in .opp-meta; this strip is filters
      // only and hides entirely when none are active (no empty pill,
      // no duplicated "Showing …" line).
      txt.textContent = filters.length ? "Filters: " + filters.join(" · ") : "";
      bar.hidden = !filters.length;
      clear.hidden = !filters.length;
    }
    feed.addEventListener("input", update);
    feed.addEventListener("change", update);
    feed.addEventListener("click", function () { setTimeout(update, 30); });
    update();
  }

  // ---------- Submit preflight ----------
  function wirePreflight() {
    var form = byId("sbNewReport");
    if (!form || byId("shellPreflight")) return;
    var box = el("section", "shell-preflight"); box.id = "shellPreflight";
    box.setAttribute("aria-live", "polite");
    var head = el("div", "shell-preflight-head");
    head.appendChild(el("b", "", "Preflight — before the wallet tx"));
    var score = el("span", "shell-preflight-score", "0/7");
    head.appendChild(score); box.appendChild(head);
    var barWrap = el("div", "shell-preflight-bar");
    var bar = el("i"); barWrap.appendChild(bar); box.appendChild(barWrap);
    var list = el("ul", "shell-preflight-list"); box.appendChild(list);
    var note = el("p", "hint small", "");
    box.appendChild(note);
    var anchor = byId("sbQualityMeter");
    if (anchor) anchor.before(box); else form.appendChild(box);
    var ids = { title: "sbTitle", asset: "sbAsset", rootCause: "sbRootCause",
                summary: "sbSummary", impact: "sbImpact", steps: "sbSteps", ask: "sbAsk" };
    function update() {
      var fields = {};
      Object.keys(ids).forEach(function (k) {
        var n = byId(ids[k]); fields[k] = n ? n.value : "";
      });
      var r = preflight(fields);
      score.textContent = r.done + "/" + r.total + (r.ready ? " · ready" : "");
      bar.style.width = Math.round(100 * r.done / r.total) + "%";
      list.textContent = "";
      r.items.forEach(function (i) {
        var li = el("li", i.ok ? "ok" : "missing", (i.ok ? "✓ " : "○ ") + i.label);
        list.appendChild(li);
      });
      note.textContent = r.ready
        ? "Complete. The Triager can judge this blind — submit when ready."
        : "Missing: " + r.missing.join(", ") + ". Thin reports get needs-info, not a tier.";
      box.classList.toggle("ready", r.ready);
    }
    form.addEventListener("input", update);
    form.addEventListener("change", update);
    update();
  }

  // ---------- Scope checker (project detail) ----------
  function wireScopeChecker() {
    var detail = byId("sbProjectDetail");
    if (!detail || byId("shellScopeCheck")) return;
    var rows = detail.querySelectorAll(".scope-row");
    if (!rows.length) return;
    var box = el("section", "shell-scope-check"); box.id = "shellScopeCheck";
    box.appendChild(el("b", "", "Check a target before you test it"));
    var row = el("div", "shell-scope-row");
    var input = el("input"); input.type = "text";
    input.placeholder = "Paste contract / URL / function…";
    input.setAttribute("aria-label", "Check target against scope");
    var out = el("span", "shell-scope-verdict", "In, out, or not listed — from the published scope.");
    out.setAttribute("role", "status");
    row.appendChild(input); row.appendChild(out); box.appendChild(row);
    var group = detail.querySelector(".scope-group");
    if (group) group.before(box); else detail.appendChild(box);
    input.addEventListener("input", function () {
      var inn = [], outList = [];
      detail.querySelectorAll(".scope-row").forEach(function (r) {
        var t = r.textContent.replace(/\b(IN|OUT) SCOPE\b/gi, "").trim();
        if (r.className.indexOf("scope-out") !== -1) outList.push(t); else inn.push(t);
      });
      var v = scopeVerdict(input.value, inn, outList);
      out.className = "shell-scope-verdict " + v.verdict;
      out.textContent =
        v.verdict === "in" ? "✓ In scope — matches: " + v.match :
        v.verdict === "out" ? "✕ Out of scope — do not test: " + v.match :
        v.verdict === "unlisted" ? "Not listed — ask in project chat before testing." :
        "In, out, or not listed — from the published scope.";
    });
  }

  // ---------- Receipt: copy link only after a passing verify ----------
  function wireReceiptGate() {
    var copy = byId("rcCopyLink"), result = byId("rcResult");
    if (!copy || !result || copy.dataset.shellGated) return;
    copy.dataset.shellGated = "1";
    copy.disabled = true;
    copy.textContent = "Copy share link — verify first";
    copy.title = "Verify first — then copy the share link";
    new MutationObserver(function () {
      var t = result.textContent || "";
      var pass = /verified|binding (ok|matches|valid)|✓/i.test(t) &&
                 !/fail|mismatch|invalid|✕/i.test(t);
      copy.disabled = !pass;
      copy.textContent = pass ? "Copy share link"
                              : "Copy share link — verify first";
      copy.title = pass ? "Copy the verified share link"
                        : "Verify first — then copy the share link";
    }).observe(result, { childList: true, characterData: true, subtree: true });
  }


  // ---------- Receipt: one-tap real example proof ----------
  function wireReceiptExample() {
    var btn = byId("rcExample");
    if (!btn || btn.dataset.shellWired) return;
    btn.dataset.shellWired = "1";
    btn.addEventListener("click", function () {
      var set = function (id, v) { var n = byId(id); if (n) {
        n.value = v; n.dispatchEvent(new Event("input", { bubbles: true })); } };
      set("rcVault", "0xe95eb427c9c3106177d86ab22858d791617e2c06");
      set("rcReport", "0");
      set("rcTx", "0x356a467995726e037b75bb8b21af7f748127a077cbdd066fe99e038d6c6f5985");
      var s = byId("rcStatus");
      if (s) s.textContent = "Example loaded — press Verify binding.";
      var v = byId("rcVerify"); if (v) v.focus();
    });
  }

  // ---------- Linear keyboard: ? help, g+key, / search ----------
  function wireKeys() {
    var prev = "", prevAt = 0;
    doc.addEventListener("keydown", function (e) {
      var t = e.target;
      var typing = t && (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable);
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "?") { e.preventDefault(); toggleHelp(); return; }
      if (e.key === "/") {
        var s = doc.querySelector("#sbProjectSearch:not([hidden]), input[type='search'], #sbFaqSearch");
        if (s && s.offsetParent !== null) { e.preventDefault(); s.focus(); }
        return;
      }
      var now = Date.now();
      var route = shortcutRoute(now - prevAt < 900 ? prev : "", e.key.toLowerCase());
      prev = e.key.toLowerCase(); prevAt = now;
      if (route) { e.preventDefault(); global.location.hash = route; }
    });
  }
  function toggleHelp() {
    var old = byId("shellKeys");
    if (old) { old.remove(); return; }
    var d = el("div", "shell-keys"); d.id = "shellKeys";
    d.setAttribute("role", "dialog"); d.setAttribute("aria-label", "Keyboard shortcuts");
    d.innerHTML = "<b>Keyboard</b><ul>" +
      "<li><kbd>?</kbd> this help</li><li><kbd>/</kbd> search</li>" +
      "<li><kbd>g</kbd> then <kbd>h</kbd> Home · <kbd>o</kbd> Opportunities · " +
      "<kbd>w</kbd> How · <kbd>l</kbd> Leaderboard · <kbd>v</kbd> Verify</li>" +
      "<li><kbd>Ctrl/⌘ K</kbd> command palette</li>" +
      "<li>Triager queue: <kbd>j</kbd>/<kbd>k</kbd> move, <kbd>o</kbd> open</li></ul>" +
      "<p class='hint small'>Approve, reject, claim and signing always stay deliberate clicks.</p>";
    var close = el("button", "chip", "Close"); close.type = "button";
    close.addEventListener("click", function () { d.remove(); });
    d.appendChild(close);
    doc.body.appendChild(d);
    close.focus();
  }

  // Search Enter opens the first shown project (input alone filters).
  function wireSearchEnter() {
    var s = byId("sbProjectSearch");
    if (!s || s.dataset.shellEnter) return;
    s.dataset.shellEnter = "1";
    s.addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      var first = doc.querySelector("#sbProjects .project-row, #sbProjects .project-card-main");
      if (first) first.click();
    });
  }
  function boot() {
    syncHeaderCta(); wirePrivacyNav(); arrangeHow(); decisionStrip(); wireSearchEnter();
    wirePreflight(); wireScopeChecker(); wireReceiptGate(); wireReceiptExample();
    global.addEventListener("hashchange", function () {
      setTimeout(function () {
        syncHeaderCta(); wirePrivacyNav(); arrangeHow(); decisionStrip(); wireSearchEnter();
        wirePreflight(); wireScopeChecker(); wireReceiptGate(); wireReceiptExample();
      }, 60);
    });
    // Detail renders async — scope checker attaches when rows land.
    var detail = byId("sbProjectDetail");
    if (detail) new MutationObserver(function () { wireScopeChecker(); })
      .observe(detail, { childList: true, subtree: true });
    if (doc.body) new MutationObserver(syncHeaderCta)
      .observe(doc.body, { attributes: true, attributeFilter: ["data-page"] });
  }
  wireKeys();
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot);
  else boot();
})(typeof window !== "undefined" ? window : globalThis);
