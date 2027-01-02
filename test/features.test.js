// Features all POVs.
const assert = require("assert");
const fs = require("fs");
const F = require("../frontend/features.js");
const P = require("../frontend/pages.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const now = Date.parse("2027-01-01T12:00:00Z");
const full = { id: "1", slug: "alpha", name: "Alpha Vault", status: "active",
  submissions_open: true, vault_address: "0xabc", scope: "contracts/Vault.sol",
  out_of_scope: "DoS", safe_harbor: "good faith", disclosure_policy: "90 days",
  auditor_address: "0xdef", sla_days: 7, tier_caps: [0, 100, 500, 2000, 10000],
  description: "Sealed vault program", updated_at: "2026-12-30T00:00:00Z" };
const bare = { id: "2", slug: "bare", name: "Bare", status: "active",
  tier_caps: [0, 0, 0, 0, 0], sla_days: 0, updated_at: "2025-01-01T00:00:00Z" };

// Health score weighted, public facts only.
const h = F.healthScore(full, now);
ok(h.score === 100 && h.band === "Strong" && !h.missing.length, "health full 100");
ok(F.healthScore(bare, now).score <= 25, "health bare low");
ok(F.healthScore({ ...full, sla_days: 30 }, now).score === 94, "health SLA weight");
ok(!JSON.stringify(h).match(/ask|claim_amount|report_count/i), "health no sealed/counts");

// Saved search match + alert diff (local).
ok(F.matchProject(full, { query: "vault", chip: "active", minHealth: "80" }, new Set(), now), "saved match");
ok(!F.matchProject(bare, { minHealth: "80" }, new Set(), now), "saved health filter");
ok(!F.matchProject(full, { chip: "watching" }, new Set(), now), "watching needs watch set");
ok(F.matchProject(full, { chip: "watching" }, new Set(["alpha"]), now), "watching slug");
const saved = F.sanitizeSavedSearch({ name: "Open strong", criteria: { chip: "active", minHealth: "60", evil: 1 }, seenIds: ["1"] });
ok(saved.criteria.minHealth === "60" && !("evil" in saved.criteria), "criteria whitelist");
const diff = F.alertDiff(saved, [full, { ...full, id: "3", slug: "beta", name: "Beta" }], new Set(), now);
ok(diff.matches.length === 2 && diff.newOnes.length === 1 && diff.newOnes[0].id === "3", "alert new only");
ok(F.upsertSavedSearch([saved], { name: "open strong", criteria: {} }).length === 1, "saved dedupe name");
ok(F.criteriaLabel({ query: "vault", minCap: "500" }).includes("cap"), "criteria label");

// Owner templates: fill empty only unless overwrite.
ok(F.OWNER_TEMPLATES.length === 3, "3 built-in templates");
const merged = F.mergeTemplate({ scope: "MY SCOPE", description: "" }, F.OWNER_TEMPLATES[0], false);
ok(merged.values.scope === "MY SCOPE" && merged.kept.includes("scope"), "template keeps existing");
ok(merged.values.description.length > 10 && merged.filled.includes("description"), "template fills empty");
ok(F.mergeTemplate({ scope: "MY" }, F.OWNER_TEMPLATES[0], true).values.scope !== "MY", "template overwrite explicit");
ok(F.sanitizeTemplate({ name: "x", tier_caps: "junk" }).tier_caps === "0,100,500,2000,10000", "template caps sanitized");

// Triager keyboard.
ok(F.keyAction("j", {}) === "next" && F.keyAction("k", {}) === "prev", "j/k");
ok(F.keyAction("j", { typing: true }) === null, "no keys while typing");
ok(F.keyAction("j", { modifier: true }) === null, "no keys with modifier");
ok(F.nextIndex(-1, 1, 5) === 0 && F.nextIndex(-1, -1, 5) === 4, "keyboard entry");
ok(F.nextIndex(4, 1, 5) === 4 && F.nextIndex(0, -1, 5) === 0, "keyboard clamps");

// Dispute Center helpers.
const disputes = [
  { id: "a", status: "upheld", created_at: "2026-12-20T00:00:00Z", resolved_at: "2026-12-25T00:00:00Z" },
  { id: "b", status: "open", created_at: "2026-12-28T00:00:00Z" },
  { id: "c", status: "open", created_at: "2026-12-30T00:00:00Z" }];
const ds = F.disputeSummary(disputes, now);
ok(ds.open === 2 && ds.upheld === 1 && ds.oldestOpenDays === 4, "dispute summary");
ok(F.sortDisputes(disputes)[0].id === "b", "disputes open oldest first");
ok(F.disputeAgeDays(disputes[0], now) === 5, "dispute resolved age");

// Public receipt verifier.
const params = F.parseReceiptParams("#/receipt?vault=0x" + "a".repeat(40) + "&report=3&tx=0x" + "b".repeat(64));
ok(params.report === "3" && params.vault.length === 42, "receipt params parse");
ok(F.receiptShareHash(params).startsWith("#/receipt?vault="), "receipt share hash");
ok(F.validateReceiptInputs({ vault: "nope" }) !== null, "receipt validates vault");
ok(F.validateReceiptInputs(params) === null, "receipt valid inputs");
ok(F.receiptVerdict([{ pass: true }, { pass: true }]).ok, "receipt verdict pass");
ok(!F.receiptVerdict([{ pass: true }, { pass: false }]).ok, "receipt verdict fail");

// Auth/profile/notifications/FAQ tools.
ok(F.passwordStrength("abc").label.includes("Too short"), "password short");
ok(F.passwordStrength("LongerPass1!").score === 5, "password strong");
ok(F.profileCompleteness({ pseudonym: "x", wallet: "0x" + "a".repeat(40) }).pct === 50, "profile completeness");
ok(F.filterNotifications([{ text: "New report", read: false }, { text: "Chat", read: true }], "unread", "").length === 1, "notif unread filter");
ok(F.faqMatches("Who can see my ask?", "ask") && !F.faqMatches("roles", "ask"), "faq search");

// Routes + mounts all POVs.
ok(P.PAGES.disputes && P.PAGES.receipt, "disputes+receipt routes");
ok(P.BLOCK_PAGES["disputes-page"].join() === "disputes", "dispute center own page");
ok(P.BLOCK_PAGES["receipt-page"].join() === "receipt", "receipt own page");
P.setAuth(null);
ok(P.resolvePage("disputes") === "login", "disputes login-only");
ok(P.resolvePage("receipt") === "receipt", "receipt public");
const html = fs.readFileSync("frontend/index.html", "utf8");
["sbSavedSearch", "sbSaveSearch", "sbTemplateSelect", "sbTemplateApply",
 "sbTriageKeyStatus", "sbDisputeList", "rcVerify", "rcCopyLink",
 "sbPasswordToggle", "sbUpPasswordMeter", "sbProfileCompleteness",
 "sbNotifSearch", "sbFaqSearch", "sbFilterMinHealth", "features.js",
 'data-nav-page="disputes"', 'data-nav-page="receipt"']
  .forEach(id => ok(html.includes(id), "mount " + id));
const privacy = fs.readFileSync("frontend/privacy.html", "utf8");
ok(privacy.includes("privacyToc") && privacy.includes("features.js"), "privacy TOC");

// Visual fixes.
ok(!html.includes("Demo video — at submission") && !html.includes("X thread — at submission"), "no Demo/X placeholders");
const trio = fs.readFileSync("frontend/trio-ideas.js", "utf8");
ok(!trio.includes("Demo video — at submission"), "trio no placeholders");
ok(!trio.includes("renderProjectBits") && !trio.includes("Cap / fund gauge"), "dead project-bits gauge render removed; caps canonical in detail Rewards");
ok(html.includes("mock cUSDT") && !html.includes("mock cUSDCMock"), "token label mock cUSDT");
const app = fs.readFileSync("frontend/supabase-app.js", "utf8");
ok(!app.includes("renderProjectBits(trioMount"), "detail trio duplicate removed");
ok(!app.includes("renderTrustTimeline(trustMount"), "detail trust duplicate removed");
ok(app.includes("leaderboardEmpty(") && !app.includes("lb-rank-placeholders") && !app.includes("lb-empty-steps"), "leaderboard empty: one line, no placeholder ranks (clean15)");
ok(app.includes("SealedScopeBridge") && app.includes("sealedscope:projects"), "bridge+event");
ok(app.includes("Health ") && app.includes("healthScore"), "health badge wired");
const css = fs.readFileSync("frontend/styles.css", "utf8");
ok(css.includes(".kb-focus{outline:2px solid var(--accent)") && css.includes(".project-detail{padding-bottom:calc(124px + env(safe-area-inset-bottom))}"), "kb focus + detail sticky reserve");
ok((html.match(/GitHub ↗/g) || []).length === 1, "GitHub once in header");
const src = fs.readFileSync("frontend/features.js", "utf8");
ok(!/service_role|askAmount|claimAmount/.test(src), "features no secrets/amounts");

console.log("features.test.js: " + n + " PASS");
