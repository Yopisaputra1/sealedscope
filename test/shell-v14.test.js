// Shell system v14: one container/nav/spacing, audit fixes,
// real ideas (preflight, scope checker, decision strip, keys).
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const S = require("../frontend/shell.js");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

// Preflight: exact missing, ready only when complete.
let r = S.preflight({});
ok(r.done === 0 && r.total === 7 && !r.ready && r.missing.length === 7, "preflight empty");
r = S.preflight({ title: "Vault withdraw reenters", asset: "Vault.withdraw()",
  rootCause: "balance updates after the external call, reentry works",
  summary: "Withdraw can be reentered before balance is debited at all",
  impact: "Attacker drains the vault, all hunters lose payouts",
  steps: "1. Deposit 2. Withdraw with malicious receiver 3. Reenter 4. Drain",
  ask: "400" });
ok(r.ready && r.done === 7, "preflight ready");
ok(!S.preflight({ ask: "0" }).items.find(i => i.key === "ask").ok, "ask 0 not ready");

// Scope checker: out wins over in, unlisted is honest.
ok(S.scopeVerdict("mainnet", ["Vault.withdraw()"], ["mainnet"]).verdict === "out", "scope out");
ok(S.scopeVerdict("Vault.withdraw", ["Vault.withdraw()"], ["mainnet"]).verdict === "in", "scope in");
ok(S.scopeVerdict("other.example.com", ["Vault.withdraw()"], ["mainnet"]).verdict === "unlisted", "scope unlisted");
ok(S.scopeVerdict("", [], []).verdict === "empty", "scope empty");

// Decision strip filters + keyboard routes + header CTA swap.
ok(S.activeFilters({ query: "vault", chip: "all" }).length === 1, "filters query only");
ok(S.activeFilters({ chip: "active", minCap: "500" }).length === 2, "filters chip+cap");
ok(S.shortcutRoute("g", "o") === "#/projects" && S.shortcutRoute("x", "o") === "", "g-nav");
ok(S.headerCta("login").text === "Create account" &&
   S.headerCta("signup").text === "Sign in" &&
   S.headerCta("home").href === "#/login", "header CTA swap");

for (const dir of ["frontend", "docs"]) {
  const read = f => fs.readFileSync(path.join(root, dir, f), "utf8");
  const css = read("styles.css"), html = read("index.html"), shell = read("shell.js");
  const v = css.slice(css.indexOf("SHELL SYSTEM v14"));
  ok(v.length > 3000, dir + ": v14 shell present");
  ok(v.includes("--shell-max:1120px") && v.includes("--gutter:clamp") &&
     v.includes("width:min(var(--shell-max),100%)"), dir + ": one container/gutter");
  ok(v.includes(".brand{flex:1 1 auto;min-width:0") &&
     v.includes(".header-signin{display:inline-flex") &&
     v.includes('body[data-page="login"] #sbDashSignIn{display:inline-flex}'),
     dir + ": flexible header, CTA on login too");
  ok(v.includes(".page-nav a.on,.bottom-nav a.on"), dir + ": one nav active system");
  ok(v.includes(".mode-bar{margin:var(--sp-2) 0 0") && v.includes("font-size:12px"),
     dir + ": banner slim one line");
  ok(v.includes("grid-template-columns:minmax(0,1.5fr) minmax(230px,.5fr)"),
     dir + ": hero right filled by formula card");
  ok(v.includes("#sbProjectControls{display:flex!important") &&
     v.includes("#sbSavedSearch{order:5!important"),
     dir + ": search visible, saved with filters before results (v17)");
  ok(v.includes(".card .card,.box .box") && v.includes("accent-color:var(--accent)"),
     dir + ": nested cards flat, checkbox mint");
  ok(v.includes(".shell-flow{") && shell.includes("arrangeHow"),
     dir + ": How flow first");
  ok(v.includes("#rcCopyLink:disabled") && shell.includes("wireReceiptGate"),
     dir + ": copy link gated until verify");
  ok(v.includes(".pw-row button{position:absolute") &&
     v.includes(".login-roles{display:grid"), dir + ": Show inside, segmented roles");
  ok(shell.includes("wirePreflight") && shell.includes("wireScopeChecker") &&
     shell.includes("decisionStrip") && shell.includes("wireKeys"),
     dir + ": four real ideas wired");
  ok(html.includes("shell.js?v=20270102-shellv17") &&
     html.includes("styles.css?v=20270102-shellv17"), dir + ": cache-bust shellv15");
}
console.log(`shell-v14: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
