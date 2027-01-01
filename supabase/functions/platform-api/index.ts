// SealedScope platform API (Supabase Edge Function).
//
// Two jobs, both fail-closed:
// 1. Read-only API for user API keys (create_api_key RPC; only the
//    SHA-256 hash is stored, verified via verify_api_key with the
//    service role). Scopes: projects:read, leaderboard:read,
//    reports:read. There is no write route and no write scope.
//    Responses never contain email, wallet, report title/summary,
//    chat, sealed refs, tier or amounts — report rows are metadata
//    (id, project, status, timestamps) for the key owner's own
//    reports and reports on projects the key owner owns.
// 2. Webhook delivery worker (POST /webhook-deliver, CRON_SECRET
//    bearer like chat-email-notifications): claims webhook_outbox
//    rows, POSTs the minimal payload with an HMAC-SHA256 signature
//    header (x-sealedscope-signature: sha256=<hex> over
//    "<timestamp>.<body>", timestamp in x-sealedscope-timestamp),
//    and records sent/failed via the service-role RPCs (capped
//    exponential backoff + dead-letter in the database).
//
// Pagination: /projects and /reports are keyset-paginated
// (created_at desc, id desc). next_cursor is HMAC-signed and bound
// to the key owner, endpoint scope, filter hash, sort and a
// 10-minute expiry; tampered, swapped, filter-changed or expired
// cursors get 400 cursor_invalid / cursor_expired. The cursor is
// never a capability — owner scope is re-applied on every request.
//
// Auth: API routes take "Authorization: Bearer ss_live_..." or
// "x-api-key: ss_live_...". verify_jwt=false in config.toml because
// API keys are not Supabase JWTs; this function authenticates every
// request itself. Secrets: CRON_SECRET (delivery route only).
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are platform-injected.
//
// SSRF guard: delivery only to owner-registered https URLs, literal
// private/loopback/link-local hosts rejected, redirects not
// followed, 10s timeout, response body never stored. Residual risk
// (honest): DNS rebinding to a private address is not fully
// preventable from an Edge Function; payloads carry ids/status only
// and no credentials are sent to the target beyond the HMAC of the
// payload itself.

import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  CURSOR_SORT, CURSOR_TTL_SECONDS, CursorError, filterHash,
  signCursor, verifyCursor,
} from "./cursor.mjs";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    h === "localhost" || h.endsWith(".localhost") ||
    h.endsWith(".local") || h.endsWith(".internal")
  ) return true;
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224;
  }
  // IPv6 loopback / link-local / unique-local literals.
  return h === "::1" || h.startsWith("fe80:") ||
    h.startsWith("fc") || h.startsWith("fd");
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

// deno-lint-ignore no-explicit-any
async function deliverWebhooks(sb: any): Promise<Response> {
  const { data: rows, error } = await sb.rpc("claim_webhook_outbox", {
    p_limit: 20,
  });
  if (error) return json({ error: error.message }, 500);
  let sent = 0;
  let failed = 0;
  for (const row of rows || []) {
    try {
      const url = new URL(row.url);
      if (url.protocol !== "https:" || isPrivateHost(url.hostname)) {
        throw new Error("webhook url rejected by SSRF guard");
      }
      const body = JSON.stringify(row.payload);
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = await hmacHex(
        row.secret,
        `${timestamp}.${body}`,
      );
      const res = await fetch(url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
        headers: {
          "content-type": "application/json",
          "x-sealedscope-event": row.event_type,
          "x-sealedscope-timestamp": timestamp,
          "x-sealedscope-signature": `sha256=${signature}`,
        },
        body,
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`webhook target HTTP ${res.status}`);
      }
      const done = await sb.rpc("complete_webhook_outbox", {
        p_id: row.id,
      });
      if (done.error) throw new Error("complete outbox: " + done.error.message);
      sent++;
    } catch (e) {
      failed++;
      await sb.rpc("fail_webhook_outbox", {
        p_id: row.id,
        p_error: String((e as Error)?.message || e).slice(0, 500),
      });
    }
  }
  return json({ claimed: (rows || []).length, sent, failed });
}


// deno-lint-ignore no-explicit-any
async function pageParams(req: Request, secret: string, sub: string,
    scope: string, filters: unknown): Promise<any> {
  const url = new URL(req.url);
  const rawLimit = Number(url.searchParams.get("limit") || "100");
  const limit = Number.isFinite(rawLimit)
    ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 100;
  const fh = await filterHash(filters);
  const token = url.searchParams.get("cursor");
  let pos = null;
  if (token) {
    const payload = await verifyCursor(secret, token, {
      sub, scope, fh, sort: CURSOR_SORT,
      now: Math.floor(Date.now() / 1000),
    });
    if (!/^[0-9a-f-]{36}$/i.test(payload.pos.id) ||
        !Number.isFinite(Date.parse(payload.pos.created_at))) {
      throw new CursorError("cursor_invalid");
    }
    pos = payload.pos;
  }
  return { limit, fh, pos };
}
// deno-lint-ignore no-explicit-any
function keyset(query: any, pos: any, limit: number): any {
  let q = query.order("created_at", { ascending: false })
    .order("id", { ascending: false }).limit(limit + 1);
  if (pos) {
    q = q.or(`created_at.lt."${pos.created_at}",` +
      `and(created_at.eq."${pos.created_at}",id.lt.${pos.id})`);
  }
  return q;
}
// deno-lint-ignore no-explicit-any
async function pageResult(secret: string, sub: string, scope: string,
    fh: string, rows: any[], limit: number): Promise<any> {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const next = rows.length > limit && last
    ? await signCursor(secret, {
        v: 1, sub, scope, fh, sort: CURSOR_SORT,
        pos: { created_at: last.created_at, id: last.id },
        exp: Math.floor(Date.now() / 1000) + CURSOR_TTL_SECONDS,
      })
    : null;
  return { page, next_cursor: next, limit };
}

Deno.serve(async (req) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceKey) {
    return json({ error: "platform api not configured" }, 503);
  }
  const sb = createClient(supabaseUrl, serviceKey);
  const path = new URL(req.url).pathname.replace(/\/+$/, "");

  // Webhook delivery: cron-secret only, never an API key.
  if (path.endsWith("/webhook-deliver")) {
    const cronSecret = Deno.env.get("CRON_SECRET") || "";
    const auth = req.headers.get("authorization") || "";
    if (req.method !== "POST" || !cronSecret ||
        auth !== `Bearer ${cronSecret}`) {
      return json({ error: "unauthorized" }, 401);
    }
    return deliverWebhooks(sb);
  }

  if (req.method !== "GET") {
    return json({ error: "read-only api: GET only" }, 405);
  }
  const bearer = (req.headers.get("authorization") || "")
    .replace(/^Bearer\s+/i, "");
  const presented = req.headers.get("x-api-key") || bearer;
  if (!/^ss_live_[0-9a-f]{64}$/.test(presented)) {
    return json({ error: "missing or malformed api key" }, 401);
  }
  const { data: verified, error: verifyError } = await sb.rpc(
    "verify_api_key",
    { p_key: presented },
  );
  const key = Array.isArray(verified) ? verified[0] : null;
  if (verifyError || !key) {
    return json({ error: "invalid, expired or revoked api key" }, 401);
  }
  const scopes: string[] = key.scopes || [];
  const need = (scope: string) => scopes.includes(scope);

  const cursorSecret = "sealedscope-cursor-v1:" + serviceKey;
  try {
  if (path.endsWith("/projects")) {
    if (!need("projects:read")) {
      return json({ error: "missing scope projects:read" }, 403);
    }
    const filters = { status: "active", visibility: "public" };
    const { limit, fh, pos } = await pageParams(
      req, cursorSecret, key.owner_id, "projects", filters);
    const { data, error } = await keyset(sb.from("projects")
      .select("id,slug,name,description,scope,out_of_scope,safe_harbor," +
        "disclosure_policy,sla_days,tier_caps,status,visibility," +
        "submissions_open,created_at,updated_at")
      .eq("status", "active").eq("visibility", "public"), pos, limit);
    if (error) return json({ error: error.message }, 500);
    const r = await pageResult(
      cursorSecret, key.owner_id, "projects", fh, data || [], limit);
    return json({ projects: r.page, next_cursor: r.next_cursor,
      limit: r.limit });
  }

  if (path.endsWith("/leaderboard")) {
    if (!need("leaderboard:read")) {
      return json({ error: "missing scope leaderboard:read" }, 403);
    }
    const { data, error } = await sb.rpc("hall_of_fame", { p_limit: 50 });
    if (error) return json({ error: error.message }, 500);
    return json({ leaderboard: data || [] });
  }

  if (path.endsWith("/reports")) {
    if (!need("reports:read")) {
      return json({ error: "missing scope reports:read" }, 403);
    }
    // Metadata only, and only rows the key owner could already see:
    // their own submissions + reports on projects they own.
    const cols = "id,project_id,status,created_at,updated_at";
    const owned = await sb.from("projects").select("id")
      .eq("owner_id", key.owner_id);
    if (owned.error) return json({ error: owned.error.message }, 500);
    const ownedIds = (owned.data || []).map((p: { id: string }) => p.id)
      .filter((id: string) => /^[0-9a-f-]{36}$/i.test(id));
    const filters = { owner: key.owner_id, kind: "mine+owned" };
    const { limit, fh, pos } = await pageParams(
      req, cursorSecret, key.owner_id, "reports", filters);
    // One scoped query (own + owned-project reports), deduped by the
    // row itself; scope is rebuilt from the key owner every request,
    // never taken from the cursor.
    const scopeOr = ownedIds.length
      ? `researcher_id.eq.${key.owner_id},project_id.in.(${ownedIds.join(",")})`
      : `researcher_id.eq.${key.owner_id}`;
    const { data, error } = await keyset(
      sb.from("reports").select(cols).or(scopeOr), pos, limit);
    if (error) return json({ error: error.message }, 500);
    const r = await pageResult(
      cursorSecret, key.owner_id, "reports", fh, data || [], limit);
    return json({ reports: r.page, next_cursor: r.next_cursor,
      limit: r.limit });
  }

  return json({ error: "not found: /projects /leaderboard /reports" }, 404);
  } catch (e) {
    if (e instanceof CursorError) return json({ error: e.code }, 400);
    throw e;
  }
});
