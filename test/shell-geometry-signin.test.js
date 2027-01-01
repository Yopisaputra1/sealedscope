// Wide 1360 shell, sticky footer, solid Sign in on every public
// page, chip banner, filled short pages. Asserts cascade-winning
// shell geometry in the consolidated CSS.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html"),
        privacy = read("privacy.html"), shell = read("shell.js");
  const v = css;
  ok(css.includes("5. Responsive") && !css.includes("SHELL v"),
     dir + ": consolidated CSS, no version layers");
  ok(v.includes("--shell-max:1360px") &&
     v.includes("html body .wrap{width:min(var(--shell-max),100%);max-width:var(--shell-max)"),
     dir + ": shell 1360 all pages");
  ok(v.includes("min-height:100dvh!important") &&
     v.includes("margin-top:auto!important"),
     dir + ": footer pinned to viewport bottom (beats min-height:auto)");
  ok(v.includes("background:var(--accent)!important") &&
     v.includes("html body .header-signin{display:inline-flex!important") &&
     v.includes(".header-signin[hidden]{display:none!important}"),
     dir + ": Sign in solid mint, always visible signed-out, hidden signed-in");
  ok(v.includes("rgba(99,184,166,.16)!important"),
     dir + ": active nav soft tint, CTA is only solid mint");
  ok(v.includes("html body .brand-mark{width:36px") &&
     v.includes("html body .brand-mark{width:30px"),
     dir + ": logo 36 desktop / 30 mobile");
  ok(v.includes("html body .mode-bar{display:inline-flex;width:fit-content"),
     dir + ": banner is a chip, not a full row");
  ok(v.includes(".hero:has(.formula)") &&
     v.includes("grid-template-columns:minmax(0,860px)"),
     dir + ": no empty hero right column without formula");
  ok(v.includes("html body .proof-theatre{display:grid!important;width:100%;grid-template-columns:repeat(4,minmax(0,1fr));") &&
     v.includes("html body #proof-bar{display:grid!important;grid-template-columns:1fr;gap:10px;width:100%"),
     dir + ": proof theatre/bar fill shell width");
  ok(v.includes(".shell-trust") && html.includes('class="shell-trust"') &&
     !privacy.includes('class="shell-trust"'),
     dir + ": trust strip Home/How only, privacy own identity");
  ok(html.includes("lb-how") && html.includes('id="rcExample"') &&
     shell.includes("wireReceiptExample") &&
     shell.includes("0xe95eb427c9c3106177d86ab22858d791617e2c06"),
     dir + ": leaderboard explainer + receipt example wired");
  ok(v.includes("#real-app>.auth-aside{grid-column:2;grid-row:4;height:100%"),
     dir + ": auth aside stretched, explicit placement");
  ok(privacy.includes('class="header-signin" href="index.html#/login"') &&
     privacy.includes('class="page-nav"') &&
     privacy.includes('class="mode-bar"'),
     dir + ": privacy header identical shell (brand/nav/Sign in/banner)");
  ok(html.includes("styles.css?v=20270102-clean") &&
     privacy.includes("styles.css?v=20270102-clean"),
     dir + ": cache-bust clean");
  ok(v.includes('html body[data-auth="signed-out"]:not([data-detail="1"]) .wrap, html body[data-auth="pending"]:not([data-detail="1"]) .wrap{padding-bottom:calc(var(--bottomnav-h) + env(safe-area-inset-bottom) + 20px)!important}') &&
     v.includes('html body[data-detail="1"] .wrap{padding-bottom:calc(112px + env(safe-area-inset-bottom))!important}'),
     dir + ": mobile bottom-nav/detail CTA reserve wins");
}
console.log(`shell-geometry-signin: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
