// Signed cursor pagination: tamper / swap / filter / sort / expiry
// must all fail closed. Lab model was an unsigned base64 scope blob;
// SealedScope had no such cursor — scope is RLS on every fetch, and
// the platform-API cursor is HMAC-bound to owner+scope+filter+sort.
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0;
const ok = (c, label) => { if (c) { pass++; } else { fail++; console.log("FAIL", label); } };

(async () => {
  const C = await import(path.join(root,
    "supabase/functions/platform-api/cursor.mjs"));
  const secret = "test-secret-not-a-real-key";
  const now = 1_800_000_000;
  const fh = await C.filterHash({ status: "active", visibility: "public" });
  const fh2 = await C.filterHash({ visibility: "public", status: "active" });
  ok(fh === fh2, "filter hash is key-order stable");
  const payload = { v: 1, sub: "user-a", scope: "projects", fh,
    sort: C.CURSOR_SORT,
    pos: { created_at: "2027-01-02T00:00:00.000Z",
      id: "11111111-1111-4111-8111-111111111111" },
    exp: now + C.CURSOR_TTL_SECONDS };
  const token = await C.signCursor(secret, payload);
  const expect = { sub: "user-a", scope: "projects", fh,
    sort: C.CURSOR_SORT, now };
  const got = await C.verifyCursor(secret, token, expect);
  ok(got.pos.id === payload.pos.id, "valid cursor verifies");

  async function rejects(tok, exp, code, label) {
    try { await C.verifyCursor(secret, tok, exp); ok(false, label); }
    catch (e) { ok(e.code === code, label + " (" + e.code + ")"); }
  }
  // Tamper: rewrite scope inside the base64 payload (lab attack).
  const [body, sig] = token.split(".");
  const decoded = JSON.parse(Buffer.from(body, "base64url").toString());
  decoded.scope = "reports";
  const tampered = Buffer.from(JSON.stringify(decoded))
    .toString("base64url") + "." + sig;
  await rejects(tampered, expect, "cursor_invalid", "tampered payload rejected");
  await rejects(body + "." + sig.slice(0, -2) + "AA", expect,
    "cursor_invalid", "tampered signature rejected");
  await rejects(token, { ...expect, sub: "user-b" },
    "cursor_invalid", "other user's cursor rejected (swap)");
  await rejects(token, { ...expect, scope: "reports" },
    "cursor_invalid", "cross-scope cursor rejected");
  const fhOther = await C.filterHash({ status: "active" });
  await rejects(token, { ...expect, fh: fhOther },
    "cursor_invalid", "filter-changed cursor rejected");
  await rejects(token, { ...expect, sort: "name_asc" },
    "cursor_invalid", "sort-changed cursor rejected");
  await rejects(token, { ...expect, now: now + C.CURSOR_TTL_SECONDS + 1 },
    "cursor_expired", "expired cursor rejected as expired");
  await rejects("not-a-cursor", expect, "cursor_invalid", "garbage rejected");
  await rejects("", expect, "cursor_invalid", "empty rejected");

  // Server wiring: scope rebuilt from key owner, cursor errors 400.
  const api = fs.readFileSync(path.join(root,
    "supabase/functions/platform-api/index.ts"), "utf8");
  ok(api.includes("verifyCursor") && api.includes("next_cursor"),
    "platform-api issues/verifies signed cursors");
  ok(api.includes("researcher_id.eq.${key.owner_id}"),
    "reports scope rebuilt from key owner every request");
  ok(api.includes('json({ error: e.code }, 400)'),
    "cursor errors are 400, fail closed");
  ok(!/serviceKey.*json|json.*serviceKey/.test(api),
    "cursor secret never returned");

  // Client: cursor state never leaves the device, expiry refresh
  // dedupes + keeps anchor + toasts; RLS policies remain the scope.
  const app = fs.readFileSync(path.join(root, "frontend/supabase-app.js"), "utf8");
  ok(app.includes("dedupeById(data)"), "reload dedupes by id");
  ok(app.includes("List refreshed — your place is kept."),
    "projects expiry toast keeps place");
  ok(app.includes("Inbox refreshed — your place is kept."),
    "inbox expiry toast keeps place");
  ok(app.includes("captureAnchor") && app.includes("restoreAnchor"),
    "scroll anchor captured/restored");
  ok(!/\batob\(|\bbtoa\(/.test(app), "no unsigned base64 cursor in client");
  const rls = fs.readFileSync(path.join(root,
    "supabase/migration-pause-private.sql"), "utf8") +
    fs.readFileSync(path.join(root,
      "supabase/migration-e2e-rls-fixes.sql"), "utf8");
  ok(rls.includes("projects_select") && rls.includes("reports_select"),
    "RLS select policies present for projects/reports");

  console.log(`cursor-pagination: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
