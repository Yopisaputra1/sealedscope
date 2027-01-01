// Shell v17 review blockers — real cascade simulation, not grep.
// Parses styles.css, computes specificity / !important / inline /
// source order for the gated elements, at desktop width.
// Blockers: (1) early #profile-page gate display:none!important only
// allowed route=profile, beating the v17 settings display:block;
// (2) modern.js cache-bust stuck on immunefilogin;
// minors: formula pop-in before deferred pages.js stamps
// body[data-page] (html[data-route] is pre-paint), empty .opp-meta pill.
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

for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html");
  const rules = parseRules(css, 1280);
  const page = (route, pageAttr) => [
    el("html", { attrs: route ? { "data-route": route } : {} }),
    el("body", { attrs: pageAttr ? { "data-page": pageAttr } : {} })];

  // Blocker 1: Settings cascade. pages.js clears inline display on
  // profile/settings, sets "none" elsewhere.
  const profile = route => [...page(route, route), el("main", { classes: ["wrap"] }),
    el("section", { id: "profile-page", classes: ["card", "login-card"] })];
  ok(computed(rules, profile("settings"), "display", "") === "block",
     dir + ": settings #profile-page display block (gate allows settings)");
  ok(computed(rules, profile("profile"), "display", "") === "block",
     dir + ": profile #profile-page display block");
  ok(computed(rules, profile("login"), "display", "none") === "none",
     dir + ": login #profile-page hidden");
  ok(computed(rules, profile("projects"), "display", "none") === "none",
     dir + ": projects #profile-page hidden");
  // Pre-auth deep link: inline display:none still wins over the
  // non-important block rule, so Settings never flashes signed-out.
  ok(computed(rules, profile("settings"), "display", "none") === "none",
     dir + ": settings pre-auth inline none wins, no flash");

  // Minor: formula pre-paint. Before pages.js runs body has no
  // data-page; html[data-route] is already stamped.
  const formula = (route, pageAttr) => [...page(route, pageAttr),
    el("div", { classes: ["hero"] }), el("div", { classes: ["formula"] })];
  ok(computed(rules, formula("home", null), "display", "") === "flex",
     dir + ": formula visible first paint on home (no pop-in)");
  ok(computed(rules, formula("how", null), "display", "") === "flex",
     dir + ": formula visible first paint on how (no pop-in)");
  ok(computed(rules, formula("projects", null), "display", "") === "none",
     dir + ": formula hidden first paint on projects");
  ok(computed(rules, formula("home", "home"), "display", "") === "flex",
     dir + ": formula visible home after pages.js");
  ok(computed(rules, formula("projects", "projects"), "display", "") === "none",
     dir + ": formula hidden projects after pages.js");
  ok(computed(rules, formula("login", "login"), "display", "") === "none",
     dir + ": formula hidden on login");

  // Minor: empty opp-meta pill until count/watch text exists.
  const meta = (countEmpty, watchEmpty) => [...page("projects", "projects"),
    el("div", { classes: ["opp-meta"], children: [
      el("p", { id: "sbProjectResultCount", classes: ["hint", "small"], empty: countEmpty }),
      el("p", { id: "sbWatchNote", classes: ["hint", "small"], empty: watchEmpty })] })];
  ok(computed(rules, meta(true, true), "display", "") === "none",
     dir + ": opp-meta hidden while both notes empty");
  ok(computed(rules, meta(false, true), "display", "") === "flex",
     dir + ": opp-meta shows once result count exists");
  ok(computed(rules, meta(true, false), "display", "") === "flex",
     dir + ": opp-meta shows once watch note exists");

  // Blocker 2: modern.js cache-bust matches the shellv17 bundle.
  ok(html.includes('modern.js?v=20270102-shellv17') &&
     !html.includes("immunefilogin"),
     dir + ": modern.js cache-bust shellv17");
  // Files changed by the v17 batch share one bust; untouched files
  // keep their older bust on purpose.
  const bundle = ["styles.css", "dashboard.js", "trio-ideas.js",
                  "supabase-app.js", "shell.js", "modern.js"];
  ok(bundle.every(f => html.includes(f + "?v=20270102-shellv17")),
     dir + ": v17 bundle cache-bust uniform shellv17");
}
console.log(`shell-v17-cascade: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
