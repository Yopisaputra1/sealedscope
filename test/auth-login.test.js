// SealedScope sign-in + dashboard helpers (node test/auth-login.test.js)
const assert = require("node:assert");
const A = require("../frontend/auth-providers.js");
const D = require("../frontend/dashboard.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// Providers: focused email/Google/wallet — Google maps to 'google'.
ok(A.providerById("google").provider === "google", "google provider");
ok(A.providerById("telegram") === null && A.providerById("x") === null, "no x/telegram buttons");

// Pending role: only explicit picks, taken once, invalid dropped.
const store = { m: {}, getItem(k){return this.m[k]??null}, setItem(k,v){this.m[k]=v}, removeItem(k){delete this.m[k]} };
ok(A.savePendingRole(store, "admin", false) === false && A.takePendingRole(store) === null, "unpicked role not stashed");
ok(A.savePendingRole(store, "admin", true) === true, "picked role stashed");
ok(A.takePendingRole(store) === "admin" && A.takePendingRole(store) === null, "taken once");
store.setItem(A.PENDING_ROLE_KEY, "superadmin");
ok(A.takePendingRole(store) === null, "invalid role dropped");

// Authorize probe classification (disabled provider must not redirect).
ok(A.classifyAuthorizeProbe(400, '{"msg":"Unsupported provider: provider is not enabled"}') === "disabled", "disabled probe");
ok(A.classifyAuthorizeProbe(0, "", "opaqueredirect") === "enabled", "redirect probe");
ok(A.classifyAuthorizeProbe(302, "") === "enabled", "302 probe");
ok(A.classifyAuthorizeProbe(500, "boom") === "unknown", "unknown probe");

// Friendly errors.
ok(/Web3 Wallet provider/.test(A.friendlyProviderError("Wallet", { code: "web3_provider_disabled" })), "web3 disabled msg");
ok(/rejected in the wallet/.test(A.friendlyProviderError("Wallet", { code: 4001 })), "wallet reject msg");
ok(A.friendlyProviderError("Google", { message: "other" }) === null, "unknown error passthrough");

// Identity without email (wallet account).
ok(A.identityLabel({ display_name: null, email: null }) === "Signed-in user", "no-email label");
ok(A.identityLabel({ display_name: "hunter1", email: null }) === "hunter1", "handle label");
ok(A.redirectUrl("https://yopisaputra1.github.io", "/sealedscope/") ===
   "https://yopisaputra1.github.io/sealedscope/#/login", "redirect url keeps hash route");

// Dashboard: submission dates, projects, deadlines (submitted + SLA).
const now = Date.parse("2027-01-10T00:00:00Z");
const reports = [
  { id: "1", title: "Old open", status: "submitted", created_at: "2027-01-01T00:00:00Z",
    projects: { name: "Alpha", sla_days: 7 } },
  { id: "2", title: "Fresh", status: "triaging", created_at: "2027-01-09T00:00:00Z",
    projects: { name: "Alpha", sla_days: 7 } },
  { id: "3", title: "Done", status: "claimed", created_at: "2026-12-20T00:00:00Z",
    projects: { name: "Beta" } },
];
const sum = D.summarize(reports, [{ name: "Gamma", status: "active" }], now);
ok(sum.total === 3 && sum.open === 2 && sum.decided === 1, "dashboard counts");
ok(sum.history[0].id === "2" && sum.history[2].id === "3", "history newest first");
ok(D.deadlineAt(reports[0]) === Date.parse("2027-01-08T00:00:00Z"), "deadline = submitted + sla");
ok(D.deadlineLabel(reports[0], now) === "2d overdue", "overdue label");
ok(D.deadlineLabel(reports[1], now) === "due in 6d", "due-in label");
ok(D.deadlineLabel(reports[2], now) === "—", "decided has no deadline");
ok(D.slaDays(reports[2]) === 7, "default sla 7");
ok(sum.nearest.report.id === "1", "nearest deadline is most overdue");
ok(sum.projectCount === 3, "projects incl. own project without reports");
const alpha = sum.projects.find(p => p.name === "Alpha");
ok(alpha.reports === 2 && alpha.open === 2, "project aggregation");
ok(D.summarize([], [], now).nearest === null, "empty dashboard");

// Confirmation mode from live auth settings (autoconfirm = no email).
ok(A.confirmationRequired({ mailer_autoconfirm: true }) === false, "autoconfirm: no confirmation email");
ok(A.confirmationRequired({ mailer_autoconfirm: false }) === true, "confirm on: email required");
ok(A.confirmationRequired(null) === null && A.confirmationRequired({}) === null, "unknown settings stay unknown");

// Auth email errors: built-in mailer limits named honestly.
ok(/custom SMTP/.test(A.friendlyAuthError({ code: "email_address_not_authorized", message: "Email address not authorized" })), "team-only mailer explained");
ok(/2 emails\/hour/.test(A.friendlyAuthError({ code: "over_email_send_rate_limit", message: "email rate limit exceeded" })), "rate limit explained");
ok(/already confirmed/.test(A.friendlyAuthError({ message: "User already confirmed" })), "already confirmed");
ok(/Resend confirmation/.test(A.friendlyAuthError({ code: "email_not_confirmed", message: "Email not confirmed" })), "not confirmed points to resend");

console.log(`auth-login.test.js: ${n}/${n} PASS`);
