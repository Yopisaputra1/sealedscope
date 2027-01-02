const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

function parseRules(css, width) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = []; let order = 0;
  (function walk(text) {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i); if (open < 0) break;
      const prelude = text.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (j < text.length && depth) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; j++; }
      const body = text.slice(open + 1, j - 1); i = j;
      if (/^@media/.test(prelude)) {
        const min = /min-width:\s*(\d+)px/.exec(prelude), max = /max-width:\s*(\d+)px/.exec(prelude);
        if ((!min || width >= +min[1]) && (!max || width <= +max[1])) walk(body);
      } else if (prelude.startsWith("@")) { /* keyframes etc: skip */ }
      else if (prelude) {
        const decls = {};
        for (const d of body.split(";")) {
          const k = d.indexOf(":"); if (k < 0) continue;
          const prop = d.slice(0, k).trim(); let val = d.slice(k + 1).trim();
          const imp = /!important\s*$/.test(val); val = val.replace(/!important\s*$/, "").trim();
          if (prop) decls[prop] = { val, imp };
        }
        rules.push({ selectors: splitTop(prelude, ","), decls, order: order++ });
      }
    }
  })(css);
  return rules;
}
function splitTop(s, sep) {
  const out = []; let depth = 0, cur = "";
  for (const ch of s) {
    if ("([".includes(ch)) depth++; if (")]".includes(ch)) depth--;
    if (ch === sep && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function compounds(sel) { // [{comb:' '|'>', text}] left to right
  const parts = []; let depth = 0, cur = "", comb = " ";
  const push = () => { if (cur.trim()) parts.push({ comb, text: cur.trim() }); cur = ""; };
  for (const ch of sel) {
    if ("([".includes(ch)) depth++; if (")]".includes(ch)) depth--;
    if (depth === 0 && ch === ">") { push(); comb = ">"; }
    else if (depth === 0 && /\s/.test(ch)) { if (cur.trim()) { push(); comb = " "; } }
    else cur += ch;
  }
  push(); return parts;
}
function specificity(sel) {
  let a = 0, b = 0, c = 0;
  const s = sel.replace(/:(not|has|is)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g, (m, f, inner) => {
    const [x, y, z] = specificity(inner.replace(/^>\s*/, "")); a += x; b += y; c += z; return "";
  });
  a += (s.match(/#[\w-]+/g) || []).length;
  b += (s.match(/\.[\w-]+/g) || []).length + (s.match(/\[[^\]]+\]/g) || []).length +
       (s.match(/:[\w-]+/g) || []).length;
  c += (s.replace(/#[\w-]+|\.[\w-]+|\[[^\]]+\]|:[\w-]+(\([^)]*\))?/g, " ")
         .match(/[a-zA-Z][\w-]*/g) || []).length;
  return [a, b, c];
}
function matchCompound(text, el) {
  let rest = text;
  const tag = /^[a-zA-Z][\w-]*/.exec(rest);
  if (tag) { if (el.tag !== tag[0]) return false; rest = rest.slice(tag[0].length); }
  while (rest) {
    let m;
    if ((m = /^#([\w-]+)/.exec(rest))) { if (el.id !== m[1]) return false; }
    else if ((m = /^\.([\w-]+)/.exec(rest))) { if (!el.classes.includes(m[1])) return false; }
    else if ((m = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest))) {
      if (!(m[1] in el.attrs)) return false;
      if (m[2] !== undefined && el.attrs[m[1]] !== m[2]) return false;
    }
    else if ((m = /^:(not|has)\(/.exec(rest))) {
      let depth = 1, j = m[0].length;
      while (j < rest.length && depth) { if (rest[j] === "(") depth++; else if (rest[j] === ")") depth--; j++; }
      const inner = rest.slice(m[0].length, j - 1).trim();
      if (m[1] === "not") { if (matchCompound(inner, el)) return false; }
      else {
        const childOnly = inner.startsWith(">");
        const innerSel = inner.replace(/^>\s*/, "");
        const pool = childOnly ? (el.children || []) : (el.descendants || el.children || []);
        if (!pool.some(kid => matchSelector(innerSel, [el, kid]))) return false;
      }
      rest = rest.slice(j); continue;
    }
    else if ((m = /^:empty\b/.exec(rest))) { if (!el.empty) return false; }
    else return false; // :hover, ::before, ... never match these states
    rest = rest.slice(m[0].length);
  }
  return true;
}
function matchSelector(sel, chain) { // chain: ancestors..., target
  const parts = compounds(sel);
  let idx = chain.length - 1;
  if (!matchCompound(parts[parts.length - 1].text, chain[idx])) return false;
  for (let p = parts.length - 2; p >= 0; p--) {
    if (parts[p + 1].comb === ">") {
      idx--; if (idx < 0 || !matchCompound(parts[p].text, chain[idx])) return false;
    } else {
      let found = -1;
      for (let k = idx - 1; k >= 0; k--) if (matchCompound(parts[p].text, chain[k])) { found = k; break; }
      if (found < 0) return false; idx = found;
    }
  }
  return true;
}
function computed(rules, chain, prop, inline) {
  let best = null;
  for (const r of rules) {
    const d = r.decls[prop]; if (!d) continue;
    for (const sel of r.selectors) {
      if (!matchSelector(sel, chain)) continue;
      const cand = { val: d.val, imp: d.imp, spec: specificity(sel), order: r.order, sel };
      if (!best || beats(cand, best)) best = cand;
    }
  }
  if (inline && !(best && best.imp)) return inline; // inline > author normal
  return best ? best.val : null;
}
function beats(x, y) {
  if (x.imp !== y.imp) return x.imp;
  for (let i = 0; i < 3; i++) if (x.spec[i] !== y.spec[i]) return x.spec[i] > y.spec[i];
  return x.order > y.order;
}
const el = (tag, o = {}) => ({ tag, id: o.id || "", classes: o.classes || [],
  attrs: o.attrs || {}, children: o.children || [], empty: !!o.empty });


// Responsive breakpoint cascade — real simulation, not grep.
// Bottom nav must not show display:grid at 641-899px (tablet
// would get a stretched phone bar, hamburger hidden): it is
// phone-only (<=640px); tablet keeps hamburger + page-nav (Privacy
// page-nav row, it has no toggle); auth/verify keep the hamburger
// on phones (bottom nav hidden there, nav must not disappear);
// narrow desktop 900-1100px drops quiet GitHub/Search so brand +
// page-nav + Sign in fit. Widths: 320/390/640/641/768/899/900/
// 1024/1280/1920, frontend + docs mirror.
for (const dir of ["frontend", "docs"]) {
  const css = fs.readFileSync(path.join(root, dir, "styles.css"), "utf8");
  const at = w => parseRules(css, w);
  const chain = (attrs, target, extra = {}) => [
    el("html", { attrs: { "data-route": attrs["data-page"] || "home" } }),
    el("body", { attrs, classes: extra.bodyClasses || [] }),
    el("main", { classes: ["wrap"] }),
    ...(target === "bottom"
      ? [el("nav", { classes: ["bottom-nav"] })]
      : target === "page"
        ? [el("header", { classes: ["topbar"] }),
           el("nav", { id: "pageNav", classes: ["page-nav", ...(extra.open ? ["nav-open"] : [])] })]
        : target === "toggle"
          ? [el("header", { classes: ["topbar"] }), el("div", { classes: ["topbar-row"] }),
             el("button", { id: "navToggle", classes: ["nav-toggle"] })]
          : [el("header", { classes: ["topbar"] }), el("div", { classes: ["topbar-row"] }),
             el("span", { classes: ["topbar-actions"] }),
             el("a", { classes: [target] })])];
  const disp = (w, attrs, target, extra) =>
    computed(at(w), chain(attrs, target, extra), "display", "");
  const out = page => ({ "data-auth": "signed-out", "data-page": page });
  const inn = (page, role) => ({ "data-auth": "signed-in", "data-page": page, "data-role": role });

  // Tablet 768 (the blocker width): no bottom nav, nav reachable.
  ok(disp(768, out("home"), "bottom") === "none", dir + " 768 signed-out bottom-nav none");
  ok(disp(768, out("home"), "toggle") === "inline-flex", dir + " 768 signed-out hamburger visible");
  ok(disp(768, out("home"), "page") === "none", dir + " 768 page-nav closed by default");
  ok(disp(768, out("home"), "page", { open: true }) === "flex", dir + " 768 page-nav opens");
  ok(disp(768, out("privacy"), "bottom") === "none", dir + " 768 privacy bottom-nav none");
  ok(disp(768, out("privacy"), "page") === "none", dir + " 768 privacy same shell, page-nav closed (clean15)");
  ok(disp(768, inn("projects", "researcher"), "bottom") === "none", dir + " 768 hunter bottom-nav none");
  ok(disp(768, inn("projects", "researcher"), "toggle") === "inline-flex", dir + " 768 hunter hamburger visible");
  ok(disp(768, inn("projects", "researcher"), "page") === "none", dir + " 768 hunter page-nav closed (no duplicate)");
  ok(disp(768, inn("projects", "researcher"), "page", { open: true }) === "flex", dir + " 768 hunter page-nav opens");
  ok(disp(768, { ...out("projects"), "data-detail": "1" }, "bottom") === "none", dir + " 768 detail bottom-nav none");
  ok(disp(768, out("login"), "bottom") === "none", dir + " 768 login bottom-nav none");
  ok(disp(768, out("login"), "toggle") === "inline-flex", dir + " 768 login hamburger visible");

  // Tablet edges: 641 and 899 same system, no dead zone.
  for (const w of [641, 899]) {
    ok(disp(w, out("home"), "bottom") === "none", dir + " " + w + " bottom-nav none");
    ok(disp(w, out("home"), "toggle") === "inline-flex", dir + " " + w + " hamburger visible");
  }

  // Phone 320/390/640: bottom nav public, no duplicate nav;
  // clean13: bottom bar on public pages only; auth/detail/signed-in keep hamburger.
  for (const w of [320, 390, 640]) {
    ok(disp(w, out("home"), "bottom") === "grid", dir + " " + w + " signed-out bottom-nav grid");
    ok(disp(w, out("home"), "toggle") === "none", dir + " " + w + " no hamburger duplicate");
    ok(disp(w, out("home"), "page") === "none", dir + " " + w + " no page-nav duplicate");
    ok(disp(w, out("login"), "bottom") === "none", dir + " " + w + " login bottom-nav none (clean13)");
    ok(disp(w, out("login"), "toggle") === "inline-flex", dir + " " + w + " login hamburger reachable");
    ok(disp(w, out("login"), "page") === "none", dir + " " + w + " login page-nav closed (no duplicate)");
    ok(disp(w, out("login"), "page", { open: true }) === "flex", dir + " " + w + " login page-nav opens");
    ok(disp(w, inn("projects", "researcher"), "bottom") === "grid", dir + " " + w + " hunter bottom-nav grid");
    ok(disp(w, inn("program", "program"), "bottom") === "none", dir + " " + w + " owner bottom-nav none");
    ok(disp(w, inn("program", "program"), "toggle") === "inline-flex", dir + " " + w + " owner hamburger visible");
    ok(disp(w, { ...out("projects"), "data-detail": "1" }, "bottom") === "none", dir + " " + w + " detail bottom-nav none (clean13)");
    ok(disp(w, { ...out("projects"), "data-detail": "1" }, "toggle") === "inline-flex", dir + " " + w + " detail hamburger reachable");
  }

  // Desktop 900/1024/1280/1920: page-nav row, no bottom/hamburger;
  // narrow desktop drops quiet utilities, wide keeps them.
  for (const w of [900, 1024, 1280, 1920]) {
    ok(disp(w, out("home"), "bottom") === "none", dir + " " + w + " bottom-nav none");
    ok(disp(w, out("home"), "page") === "flex", dir + " " + w + " page-nav flex");
    ok(disp(w, out("home"), "toggle") === "none", dir + " " + w + " hamburger none");
    ok(disp(w, out("privacy"), "page") === "flex", dir + " " + w + " privacy page-nav flex");
  }
  ok(disp(900, out("home"), "gh-link") === "none", dir + " 900 gh-link dropped (fit)");
  ok(disp(1024, out("home"), "cmdk-trigger") === "none", dir + " 1024 cmdk dropped (fit)");
  ok(disp(1280, out("home"), "gh-link") === "none", dir + " 1280 gh-link dropped (header fit, clean13)");
  ok(disp(1920, out("home"), "gh-link") !== "none", dir + " 1920 gh-link back");
  ok(disp(1920, out("home"), "cmdk-trigger") !== "none", dir + " 1920 cmdk back");

  // Overflow guard at every width.
  for (const w of [320, 768, 1920]) {
    const rules = at(w);
    ok(computed(rules, [el("html"), el("body")], "overflow-x", "") === "clip",
       dir + " " + w + " body overflow-x clip");
    ok(computed(rules, [el("html"), el("body"), el("img")], "max-width", "") === "100%",
       dir + " " + w + " img max-width 100%");
  }
}
// Login workspace overflow regression (Owner tablet chip cut, Triager
// desktop Welcome/Done spill): #real-app grid must cap its column and
// welcome/workflow panels must shrink inside it at every width.
{
  const css = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
  const rule = sel => { const m = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\{([^}]*)\\}").exec(css); return m ? m[1] : ""; };
  ok(/grid-template-columns:minmax\(0,1fr\)/.test(rule("#real-app")), "#real-app column minmax(0,1fr)");
  ok(/min-width:0/.test(rule("#sbApp")), "#sbApp min-width:0");
  ok(!css.includes(".welcome-guide"), "welcome panel duplicate gone, workflow canonical");
  ok(/min-width:0/.test(rule(".workflow-panel")) && /max-width:100%/.test(rule(".workflow-panel")), ".workflow-panel shrinks");
  ok(/repeat\(3,minmax\(0,1fr\)\)/.test(rule(".workflow-buckets")), ".workflow-buckets minmax(0,1fr)");
  ok(/max-width:100%/.test(rule(".workflow-steps li")), ".workflow-steps li chip capped");
}
console.log(`responsive-cascade: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);

