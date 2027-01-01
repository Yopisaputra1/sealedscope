// Signed keyset cursors for the platform API (Deno + Node testable).
//
// A cursor is never a capability: the API re-applies the owner's
// scope on every request. The HMAC only stops a caller from
// inventing a position, swapping another user's cursor, or reusing
// a cursor across filters/sort/scope after it was issued.
// Payload: { v, sub, scope, fh, sort, pos:{created_at,id}, exp }
// Token:   base64url(payloadJson) + "." + base64url(HMAC-SHA256)

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64url(text) {
  const pad = text.length % 4 ? "=".repeat(4 - (text.length % 4)) : "";
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((k) => [k, stable(value[k])]),
    );
  }
  return value;
}
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hmac(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" },
    false, ["sign"],
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(message)),
  );
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function filterHash(filters) {
  return sha256Hex(JSON.stringify(stable(filters || {})));
}

export async function signCursor(secret, payload) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  return body + "." + b64url(await hmac(secret, body));
}

export class CursorError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// expected: { sub, scope, fh, sort, now } — now in epoch seconds.
export async function verifyCursor(secret, token, expected) {
  const invalid = () => { throw new CursorError("cursor_invalid"); };
  if (typeof token !== "string" || token.length > 2048) invalid();
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) invalid();
  const body = token.slice(0, dot);
  let given;
  try { given = unb64url(token.slice(dot + 1)); } catch { invalid(); }
  if (!timingSafeEqual(given, await hmac(secret, body))) invalid();
  let payload;
  try { payload = JSON.parse(dec.decode(unb64url(body))); } catch { invalid(); }
  if (!payload || payload.v !== 1 ||
      typeof payload.sub !== "string" || !payload.sub ||
      typeof payload.scope !== "string" ||
      typeof payload.fh !== "string" ||
      typeof payload.sort !== "string" ||
      !payload.pos || typeof payload.pos.created_at !== "string" ||
      typeof payload.pos.id !== "string" ||
      !Number.isFinite(payload.exp)) invalid();
  if (payload.sub !== expected.sub || payload.scope !== expected.scope ||
      payload.fh !== expected.fh || payload.sort !== expected.sort) invalid();
  if (payload.exp <= expected.now) throw new CursorError("cursor_expired");
  return payload;
}

export const CURSOR_TTL_SECONDS = 600;
export const CURSOR_SORT = "created_at_desc,id_desc";
