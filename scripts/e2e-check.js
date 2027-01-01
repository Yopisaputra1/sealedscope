// Live E2E check against the real Supabase project using the dummy
// accounts in .e2e/creds.json (gitignored, mode 600). Read-only by
// default: signs in as Researcher/Admin/Program, reads directory,
// reports, chat, notifications and attachments, and checks anon denial.
// It never signs a transaction and never prints passwords/tokens.
// Usage: node scripts/e2e-check.js
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const cfgSrc = fs.readFileSync(path.join(root, "frontend/config.js"), "utf8");
const url = /url:\s*"([^"]+)"/.exec(cfgSrc)[1];
const anonKey = /anonKey:\s*"([^"]+)"/.exec(cfgSrc)[1];
const creds = JSON.parse(fs.readFileSync(path.join(root, ".e2e/creds.json"), "utf8"));

let pass = 0, fail = 0, pending = 0;
const ok = (cond, label, extra = "") => {
  if (cond) { pass++; console.log("PASS", label, extra); }
  else { fail++; console.log("FAIL", label, extra); }
};
const pend = (label, extra = "") => { pending++; console.log("PENDING-MIGRATION", label, extra); };

async function req(method, p, { token, body } = {}) {
  const r = await fetch(url + p, {
    method,
    headers: {
      apikey: anonKey,
      Authorization: "Bearer " + (token || anonKey),
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep null */ }
  return { status: r.status, json, text: text.slice(0, 200) };
}

async function signIn(role) {
  const c = creds[role] || creds.accounts?.[role];
  if (!c) throw new Error("no creds for " + role + " in .e2e/creds.json");
  const r = await req("POST", "/auth/v1/token?grant_type=password",
    { body: { email: c.email, password: c.password } });
  if (r.status !== 200 || !r.json?.access_token)
    throw new Error(role + " sign-in failed: " + r.status + " " + r.text);
  return r.json.access_token;
}

(async () => {
  // Public directory + anon denial.
  const dir = await req("GET", "/rest/v1/projects?select=slug,name,status&status=eq.active");
  ok(dir.status === 200 && Array.isArray(dir.json) && dir.json.length >= 1,
    "anon sees active project directory", `(${dir.json?.length ?? 0} project(s))`);
  for (const t of ["reports", "messages", "profiles", "notifications", "report_attachments"]) {
    const r = await req("GET", `/rest/v1/${t}?select=id&limit=1`);
    ok(r.status === 401 || r.status === 403 || (r.status === 404),
      `anon denied on ${t}`, `(HTTP ${r.status})`);
  }

  const tokens = {};
  for (const role of ["researcher", "admin", "program"]) {
    tokens[role] = await signIn(role);
    ok(true, role + " dummy sign-in");
    const prof = await req("GET",
      "/rest/v1/profiles?select=role,requested_role,role_status", { token: tokens[role] });
    ok(prof.status === 200 && prof.json?.[0]?.role === role,
      role + " profile role", `(${prof.json?.[0]?.role}/${prof.json?.[0]?.role_status})`);
    const reps = await req("GET",
      "/rest/v1/reports?select=id,title,status,project_id&order=created_at.desc&limit=5",
      { token: tokens[role] });
    ok(reps.status === 200 && Array.isArray(reps.json),
      role + " reads reports", `(${reps.json?.length ?? 0} visible)`);
    // Notifications: table exists only after the new migration runs.
    const notif = await req("GET",
      "/rest/v1/notifications?select=id,kind,title,is_read&order=created_at.desc&limit=5",
      { token: tokens[role] });
    if (notif.status === 200) ok(true, role + " reads own notifications",
      `(${notif.json.length} row(s))`);
    else pend(role + " notifications", `(HTTP ${notif.status} — run migration-attachments-notifications.sql)`);
    const att = await req("GET",
      "/rest/v1/report_attachments?select=id,file_name&limit=5",
      { token: tokens[role] });
    if (att.status === 200) ok(true, role + " reads attachments metadata",
      `(${att.json.length} row(s))`);
    else pend(role + " attachments", `(HTTP ${att.status} — run migration-attachments-notifications.sql)`);
  }

  // Public leaderboard: anon RPC, points only, no amount/email keys.
  const lb = await req("POST", "/rest/v1/rpc/hunter_leaderboard", { body: { p_limit: 20 } });
  if (lb.status === 404) pend("anon hunter leaderboard", "(HTTP 404 — run migration-leaderboard.sql)");
  else {
    const rows = Array.isArray(lb.json) ? lb.json : [];
    const clean = rows.every(r => r && !("email" in r) && !("wallet_address" in r) &&
      !("ask" in r) && !("claim" in r) && !("highest_tier" in r));
    ok(lb.status === 200 && clean, "anon hunter leaderboard points-only",
      `(HTTP ${lb.status}, ${rows.length} row(s))`);
  }

  // Cross-role: researcher must not read approved_tier (sealed).
  const tier = await req("GET", "/rest/v1/reports?select=approved_tier&limit=1",
    { token: tokens.researcher });
  ok(tier.status === 403, "approved_tier stays sealed via API", `(HTTP ${tier.status})`);

  // Forged notification insert must be denied (trigger-only creation).
  const forge = await req("POST", "/rest/v1/notifications", {
    token: tokens.researcher,
    body: { user_id: "00000000-0000-0000-0000-000000000000", kind: "message", title: "forged" },
  });
  if (forge.status === 404) pend("forged notification insert", "(table missing pre-migration)");
  else ok(forge.status === 401 || forge.status === 403,
    "forged notification insert denied", `(HTTP ${forge.status})`);


  // Triage lifecycle: columns + RPCs exist only after
  // migration-triage-lifecycle.sql runs live. RPC probes use a fake
  // UUID and an invalid status, so they can never mutate real data:
  // pre-migration = 404, post-migration = a clean 400 rejection.
  const life = await req("GET",
    "/rest/v1/reports?select=id,status,duplicate_of,assigned_to,decision_category,status_reason,fix_note,retest_count,first_triaged_at,decided_at,retest_requested_at,resolved_at,status_changed_at&limit=1",
    { token: tokens.admin });
  if (life.status === 200) ok(true, "lifecycle columns readable by Triager");
  else pend("lifecycle columns", `(HTTP ${life.status} — run migration-triage-lifecycle.sql)`);
  const fake = "00000000-0000-4000-8000-000000000000";
  for (const [rpc, body] of [
    ["triage_report", { p_report_id: fake, p_status: "bogus", p_reason: "probe", p_duplicate_of: null, p_category: null }],
    ["assign_report", { p_report_id: fake, p_assigned_to: fake }],
    ["request_retest", { p_report_id: fake, p_fix_note: "probe" }],
    ["confirm_retest", { p_report_id: fake, p_passed: true, p_reason: "probe" }],
  ]) {
    const r = await req("POST", "/rest/v1/rpc/" + rpc, { token: tokens.admin, body });
    if (r.status === 404) pend("rpc " + rpc, "(HTTP 404 — run migration-triage-lifecycle.sql)");
    else ok(r.status === 400 || r.status === 403, "rpc " + rpc + " rejects fake report",
      `(HTTP ${r.status})`);
  }
  const od = await req("POST", "/rest/v1/rpc/owner_dashboard",
    { token: tokens.program, body: {} });
  if (od.status === 404) pend("rpc owner_dashboard", "(HTTP 404 — run migration-triage-lifecycle.sql)");
  else {
    const clean = od.status !== 200 ||
      !JSON.stringify(od.json).match(/approved_tier|ask|claim_amount/);
    ok(od.status === 200 && clean, "owner_dashboard aggregates, no tier/amount",
      `(HTTP ${od.status})`);
  }
  // Hunter must not run triage RPCs even with a real-looking id.
  const hunterTriage = await req("POST", "/rest/v1/rpc/triage_report",
    { token: tokens.researcher,
      body: { p_report_id: fake, p_status: "triaging", p_reason: "probe", p_duplicate_of: null, p_category: null } });
  if (hunterTriage.status === 404) pend("hunter triage denial", "(rpc missing pre-migration)");
  else ok(hunterTriage.status === 400 || hunterTriage.status === 403,
    "hunter cannot triage", `(HTTP ${hunterTriage.status})`);

  // Duplicate intelligence: root-cause columns + staff-only RPC.
  // Hunter probing the RPC must be denied post-migration (privacy:
  // hunters never learn another report exists); pre-migration = 404.
  const intel = await req("GET",
    "/rest/v1/reports?select=id,root_cause,cwe_id,normalized_asset,report_fingerprint&limit=1",
    { token: tokens.admin });
  if (intel.status === 200) ok(true, "duplicate-intel columns readable by Triager");
  else pend("duplicate-intel columns", `(HTTP ${intel.status} — run migration-duplicate-intel.sql)`);
  const dupRpc = await req("POST", "/rest/v1/rpc/possible_duplicate_reports",
    { token: tokens.researcher, body: { p_report_id: fake } });
  if (dupRpc.status === 404) pend("possible_duplicate_reports rpc", "(HTTP 404 — run migration-duplicate-intel.sql)");
  else ok(dupRpc.status === 400 || dupRpc.status === 403,
    "hunter cannot see duplicate candidates", `(HTTP ${dupRpc.status})`);

  const syncRpc = await req("POST", "/rest/v1/rpc/sync_report_decision",
    { token: tokens.researcher,
      body: { p_report_id: fake, p_status: "approved", p_tier: 4,
              p_reason: "probe", p_expected_status: "submitted" } });
  if (syncRpc.status === 404) pend("sync_report_decision rpc",
    "(HTTP 404 — run migration-duplicate-intel.sql)");
  else ok(syncRpc.status === 400 || syncRpc.status === 403,
    "hunter cannot sync approve decision", `(HTTP ${syncRpc.status})`);

  console.log(`\n${pass} PASS, ${fail} FAIL, ${pending} PENDING-MIGRATION`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("E2E ERROR", e.message); process.exit(1); });
