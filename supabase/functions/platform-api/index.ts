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

  if (path.endsWith("/projects")) {
    if (!need("projects:read")) {
      return json({ error: "missing scope projects:read" }, 403);
    }
    const { data, error } = await sb.from("projects")
      .select("slug,name,description,scope,out_of_scope,safe_harbor," +
        "disclosure_policy,sla_days,tier_caps,status,visibility," +
        "submissions_open,created_at,updated_at")
      .eq("status", "active").eq("visibility", "public")
      .order("created_at", { ascending: false }).limit(100);
    if (error) return json({ error: error.message }, 500);
    return json({ projects: data || [] });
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
    const mine = await sb.from("reports").select(cols)
      .eq("researcher_id", key.owner_id)
      .order("created_at", { ascending: false }).limit(100);
    if (mine.error) return json({ error: mine.error.message }, 500);
    const owned = await sb.from("projects").select("id")
      .eq("owner_id", key.owner_id);
    if (owned.error) return json({ error: owned.error.message }, 500);
    const ownedIds = (owned.data || []).map((p: { id: string }) => p.id);
    let incoming: unknown[] = [];
    if (ownedIds.length) {
      const res = await sb.from("reports").select(cols)
        .in("project_id", ownedIds)
        .order("created_at", { ascending: false }).limit(100);
      if (res.error) return json({ error: res.error.message }, 500);
      incoming = res.data || [];
    }
    const byId = new Map<string, unknown>();
    for (const r of [...(mine.data || []), ...incoming]) {
      byId.set((r as { id: string }).id, r);
    }
    return json({ reports: [...byId.values()] });
  }

  return json({ error: "not found: /projects /leaderboard /reports" }, 404);
});
