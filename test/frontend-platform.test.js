// Frontend platform-completion wiring (node test/frontend-platform.test.js)
// Static checks that supabase-app.js/index.html actually call the
// backend built in migration-platform-completion.sql, plus pure
// helper checks. No live database is touched.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; console.log("PASS", m); };
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const app = read("frontend/supabase-app.js");
const html = read("frontend/index.html");
const verifier = read("supabase/functions/verify-vault-transition/index.ts");
const P = require("../frontend/profile.js");
const D = require("../frontend/dashboard.js");

// ---- 1) Watchlist server sync ----
for (const needle of [
  'sb.from("project_watchlist")',
  '.select("project_id").eq("user_id", me.id)',
  '.insert({ user_id: me.id, project_id: pr.id })',
  '.delete()\n          .eq("user_id", me.id).eq("project_id", pr.id)',
  "migrateLocalWatchlist",
  'WATCH_KEY + ".migrated." + me.id',
  "bySlug.get(key) || byId.get(key)",
  "not visible to this account",
  'watchMode = "fallback"',
  "saved on this device only",
  "sign in to sync it to your account",
  "chip:projectFilter", // watching chip now filters via D.filterProjects
  "serverWatchIds.has(String(pr.id))",
]) ok(app.includes(needle), "watchlist: " + needle.slice(0, 56));
ok(html.includes('id="sbWatchNote"'), "watch note element");
// Counts accept server ids and local slugs alike.
const projects = [
  { id: "id-1", slug: "alpha", status: "active", vault_address: "0x1" },
  { id: "id-2", slug: "beta", status: "active" },
  { id: "id-3", slug: "gamma", status: "paused" },
];
ok(D.projectFilterCounts(projects, new Set(["id-1"])).watching === 1,
   "watching count by server id");
ok(D.projectFilterCounts(projects, new Set(["beta"])).watching === 1,
   "watching count by local slug");
ok(D.filterProjects(projects, { chip: "watching" }, new Set(["id-1"])).length === 1,
   "watching chip filters via filterProjects");

// ---- 2) Hall of fame + opt-in public profile ----
for (const needle of [
  'sb.rpc("hall_of_fame", { p_limit: 50 })',
  'sb.rpc("hunter_public_profile"',
  "has not opted in to a public profile",
  'sb.rpc("update_my_public_profile"',
  "p_skills: parsed.skills",
  "p_public_profile: publicProfile",
  "skills,public_profile",
]) ok(app.includes(needle), "hall/profile: " + needle.slice(0, 56));
for (const id of ["sbHallOfFame", "sbSkills", "sbPublicProfile"])
  ok(html.includes('id="' + id + '"'), "html has " + id);
// Bio/skills render via el() = textContent, never innerHTML.
ok(!/innerHTML\s*=\s*[^"\n]*(\+|\$\{)/.test(app),
   "innerHTML only ever static strings, never user text");
ok(app.includes('el("p", "hunter-bio", String(pub.bio))'),
   "bio rendered as text");
ok(app.includes('el("span", "badge", String(sk))'),
   "skills rendered as text");
// parseSkills caps mirror the SQL (10 items, 32 chars, no truncation).
assert.deepEqual(P.parseSkills("Solidity, FHE , solidity").skills,
  ["Solidity", "FHE"]); n++; console.log("PASS skills dedupe case-insensitive");
ok(P.parseSkills(Array(11).fill("x").map((_, i) => "s" + i).join(",")).error,
   "11 skills rejected");
ok(P.parseSkills("a".repeat(33)).error, "33-char skill rejected");
ok(P.parseSkills("a".repeat(32)).skills.length === 1, "32-char skill allowed");
ok(P.parseSkills("").skills.length === 0, "empty skills allowed");

// ---- 3) Invite/assign pickers + null-email pending rows ----
for (const needle of [
  'sb.rpc("invite_hunter_to_project"',
  "p_pseudonym: pseudonym",
  '"list_assignable_triagers_for_project", { p_project_id: pid }',
  "already assigned",
  "personLabel(r, \"Triager candidate\")",
  "personLabel(r, \"Project Owner candidate\")",
  'personLabel(ad, "Triager")',
  'personLabel(hu, "Invited Hunter")',
]) ok(app.includes(needle), "picker: " + needle.slice(0, 56));
ok(!app.includes('$("sbInviteHunter")'), "old hunter select gone");
ok(!/r\.display_name \|\| r\.email/.test(app),
   "pending rows never render raw null email");
for (const id of ["sbInviteHunterName", "sbInviteHunterList", "sbAssignNote"])
  ok(html.includes('id="' + id + '"'), "html has " + id);

// ---- 4) Vault pause/unpause/refund UI ----
for (const needle of [
  "renderVaultControls",
  "V().readVault(pr.vault_address)",
  "v.paused === null || v.refunded === null || !v.refundState",
  "Legacy vault",
  "window.confirm(confirmText)",
  "refundBtn.disabled = !v.refundState.canRefund",
  "V().pauseVault", "V().unpauseVault", "V().refundVault",
  "30-day claim window",
]) ok(app.includes(needle) || html.includes(needle),
      "vault UI: " + needle.slice(0, 56));

// ---- 5) Verifier knows the pause/refund template ----
ok(verifier.includes("length: 8666"), "verifier template length 8666");
ok(verifier.includes(
  "405305267e08b20f487708c400a0af4694f7eb992dc4576817888dd3fb1b88aa"),
  "verifier template sha256");
for (const start of [606, 827, 1112, 1170, 2209, 2294, 2444, 2495,
                     2605, 2882, 3104, 3232, 3282, 3406, 3556, 4017,
                     4168, 4336, 4511, 4571, 4624, 4744, 5037, 5265,
                     5663, 5714])
  ok(new RegExp("\\b" + start + "\\b").test(verifier),
     "verifier immutable start " + start);

// ---- 6) 2FA TOTP UI ----
for (const needle of [
  "sb.auth.mfa.enroll",
  "sb.auth.mfa.challenge",
  "sb.auth.mfa.verify",
  "sb.auth.mfa.listFactors",
  "sb.auth.mfa.unenroll",
  'qrCode.startsWith("data:image/svg+xml")',
  "does not require the second factor at sign-in yet",
]) ok(app.includes(needle) || html.includes(needle),
      "2fa: " + needle.slice(0, 56));
ok(!/aal2/.test(app.replace(/no aal2 gate|aal2 \(that/g, "")) ||
   html.includes("no aal2 gate"), "no aal2 lockout gate added");
for (const id of ["sbMfaEnroll", "sbMfaQr", "sbMfaSecret", "sbMfaCode",
                  "sbMfaVerify", "sbMfaList"])
  ok(html.includes('id="' + id + '"'), "html has " + id);

// ---- 7) API keys + webhooks UI ----
for (const needle of [
  'sb.rpc("create_api_key"',
  'sb.rpc("list_my_api_keys")',
  'sb.rpc("revoke_api_key", { p_id: k.id })',
  'sb.rpc("create_webhook_subscription"',
  'sb.rpc("list_my_webhook_subscriptions")',
  '"delete_webhook_subscription", { p_id: w.id }',
  "it will not be shown again",
  "sbWebhookProject",
]) ok(app.includes(needle) || html.includes(needle),
      "api/webhook: " + needle.slice(0, 56));
for (const id of ["sbApiKeyName", "sbApiKeyPlain", "sbApiKeyList",
                  "sbWebhookUrl", "sbWebhookSecret", "sbWebhookList"])
  ok(html.includes('id="' + id + '"'), "html has " + id);
// Plaintext secrets are never persisted client-side.
ok(!/localStorage\.setItem\([^)]*(api_key|secret|Plain)/i.test(app),
   "plaintext key/secret never in localStorage");

console.log("frontend-platform: " + n + " PASS");
