// Scope cards parsed from project data, sticky rail with no nested
// scrollbar, sticky footer, Verify mint primary, Sign in solid
// mint, proof label air, Login top, leaderboard steps, signup
// timeout/retry, flexible mobile header.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const D = require("../frontend/dashboard.js");
const T = require("../frontend/trio-ideas.js");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

// Scope: embedded Out section + comma list -> separate cards.
const ex = D.scopeTargets(
  "In scope: this example program only, for trying the submit/triage/claim flow on BSC testnet. Out of scope: real funds, mainnet, other programs. Safe harbor: good-faith testing of this example only.", "");
ok(ex.filter(t => t.kind === "in").length === 1 &&
   !/out of scope|safe harbor/i.test(ex[0].target), "example In card clean");
ok(JSON.stringify(ex.filter(t => t.kind === "out").map(t => t.target)) ===
   JSON.stringify(["real funds", "mainnet", "other programs"]),
   "embedded Out parsed to 3 cards");
const tpl = D.scopeTargets(
  "In scope: the deployed testnet contracts listed on this page. Test on fork only.",
  "Third-party services, social engineering, DoS, already-known issues, mainnet testing.");
ok(tpl.filter(t => t.kind === "out").length === 5, "out_of_scope comma list = 5 cards");
ok(tpl.filter(t => t.kind === "in").length === 1, "In prose not shattered");
ok(D.scopeTargets("Vault.withdraw()\nhttps://app.example.com",
  "https://blog.example.com").length === 3, "line targets still parse");
ok(D.scopeState({ asset: "api.example.com/admin", projects: {
  scope: "In scope:\napi.example.com",
  out_of_scope: "Out of scope:\napi.example.com/admin" } }) === "out",
  "scopeState Out wins");
const map = T.scopeMap({ scope: "In scope: example only. Out of scope: real funds, mainnet, other programs. Safe harbor: good faith.",
  out_of_scope: "DoS, spam, phishing" });
ok(map.inScope.length === 1 && map.outScope.length === 6,
   "scopeMap parity In/Out cards");

for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html");
  const v = css;
  ok(css.includes("5. Responsive") && !css.includes("SHELL v"), dir + ": consolidated CSS, no version layers");
  ok(v.includes(".scope-group-in{border-left:3px solid var(--accent)}") &&
     v.includes(".scope-row.scope-head{display:none}") &&
     v.includes(".scope-group-out .scope-row"),
     dir + ": scope In/Out separate cards");
  ok(v.includes("position:sticky;top:calc(var(--header-h) + var(--sp-4));max-height:none;overflow:visible}"),
     dir + ": sticky rail below header, no nested scrollbar");
  ok(v.includes("display:flex!important;flex-direction:column!important;min-height:100dvh!important") &&
     v.includes("html body .wrap>footer{margin-top:auto!important"),
     dir + ": sticky footer pinned, no bottom void");
  ok(v.includes("#rcVerify{background:var(--accent)") &&
     v.includes("#rcCopyLink{background:transparent"),
     dir + ": Verify mint primary, copy outline");
  ok(v.includes("background:var(--accent)!important;color:var(--accent-ink)!important"),
     dir + ": Sign in solid mint incl. Home");
  ok(v.includes(".proof-step{display:inline-flex;flex-direction:column;gap:3px") &&
     v.includes(".proof-theatre{gap:16px"),
     dir + ": proof label air");
  ok(v.includes('body[data-page="login"] #sbStatus:empty{display:none}') &&
     v.includes("#sbSignInForm>label:first-child{margin-top:0}"),
     dir + ": Login no empty band above Email");
  ok(v.includes(".lb-empty-steps li{display:grid;height:100%") &&
     v.includes("grid-template-rows:auto 1fr"),
     dir + ": leaderboard 3 steps aligned");
  ok(html.includes("styles.css?v=20270102-clean") &&
     html.includes("dashboard.js?v=20270102-clean") &&
     html.includes("trio-ideas.js?v=20270102-clean"),
     dir + ": cache-bust clean");
}
// Signup timeout + retry and flexible mobile header.
for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const sb = read("supabase-app.js"), css = read("styles.css"),
    html = read("index.html");
  ok(sb.includes("AUTH_TIMEOUT_MS = 20000") &&
     sb.includes('e.code = "auth_timeout"') &&
     sb.includes("withAuthTimeout(sb.auth[fn](args)"),
     dir + ": signup/signin 20s timeout race");
  ok(sb.includes("Checking email verification timed out — no account was created") &&
     sb.includes("may or may not have been created: tap Retry"),
     dir + ": timeout error clear + honest state");
  ok(sb.includes('"Retry — create account"') &&
     sb.includes("Still creating your account"),
     dir + ": retry button + slow warning");
  ok(sb.includes("ctl.abort(), 8000"),
     dir + ": auth settings fetch aborts at 8s");
  ok(html.includes("supabase-app.js?v=20270102-clean"),
     dir + ": cache-bust supabase-app clean");
  const h = css;
  ok(h.includes("html body .brand{flex:1 1 auto;min-width:0;gap:7px}") &&
     h.includes("html body .brand-mark{width:30px!important;height:30px!important") &&
     h.includes("html body .logo{font-size:16px!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}"),
     dir + ": logo shrink/ellipsis safe 320-430px");
  ok(h.includes("html body .header-signin{min-height:44px!important;padding:8px 14px!important;font-size:14px;white-space:nowrap;flex:0 0 auto}"),
     dir + ": Sign in nowrap 44px fitted size");
}
console.log("scope-cards-signup:", pass, "PASS,", fail, "FAIL");
process.exit(fail ? 1 : 0);
