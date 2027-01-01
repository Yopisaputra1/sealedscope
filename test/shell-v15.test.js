// Shell v15: wide 1360 shell, sticky footer restored, solid Sign in
// on every public page, chip banner, filled short pages. Verifies the
// v15 layer is LAST and wins the cascade (!important shell geometry),
// not another losing override layer.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html"),
        privacy = read("privacy.html"), shell = read("shell.js");
  const i15 = css.indexOf("SHELL v15"), i14 = css.indexOf("SHELL SYSTEM v14");
  ok(i15 > i14 && css.indexOf("SHELL v16") > i15, dir + ": v15 layer, v16 after it");
  const v = css.slice(i15);
  ok(v.includes("--shell-max:1360px") && v.includes("--container:1360px"),
     dir + ": shell 1360 data pages");
  ok(v.includes("min-height:100dvh!important") &&
     v.includes("margin-top:auto!important"),
     dir + ": footer pinned to viewport bottom (beats min-height:auto)");
  ok(v.includes("background:var(--accent)!important") &&
     v.includes("html body .header-signin{display:inline-flex!important") &&
     v.includes(".header-signin[hidden]{display:none!important}"),
     dir + ": Sign in solid mint, always visible signed-out, hidden signed-in");
  ok(v.includes("rgba(99,184,166,.16)!important"),
     dir + ": active nav soft tint, CTA is only solid mint");
  ok(v.includes("width:36px!important") && v.includes("width:32px!important"),
     dir + ": logo 36 desktop / 32 mobile");
  ok(v.includes(".mode-bar{display:inline-flex;width:fit-content"),
     dir + ": banner is a chip, not a full row");
  ok(v.includes(".hero:has(.formula)") &&
     v.includes("grid-template-columns:minmax(0,860px)!important"),
     dir + ": no empty hero right column without formula");
  ok(v.includes("grid-template-columns:repeat(4,minmax(0,1fr))!important"),
     dir + ": proof bar fills shell width");
  ok(v.includes(".shell-trust") && html.includes('class="shell-trust"') &&
     !privacy.includes('class="shell-trust"'),
     dir + ": trust strip Home/How only, privacy own identity (v17)");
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
  ok(html.includes("styles.css?v=20270102-shellv18") &&
     privacy.includes("styles.css?v=20270102-shellv18"),
     dir + ": cache-bust shellv15");
  ok(v.includes("padding-bottom:calc(var(--bottomnav-h)") &&
     v.includes("padding-bottom:calc(104px"),
     dir + ": mobile bottom-nav/detail CTA reserve wins");
}
console.log(`shell-v15: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
