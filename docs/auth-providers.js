// SealedScope sign-in providers (pure helpers, unit-tested).
// Focused sign-in: email/password (built in), Google (Supabase
// OAuth provider 'google'), and connect wallet (Supabase Web3,
// SIWE signature, no transaction). A provider only works once the project owner
// enables it in the Supabase Dashboard — the UI probes first and
// says so honestly instead of redirecting to an error page.
(function (global) {
  "use strict";
  var PENDING_ROLE_KEY = "sealedscope.pendingRole";
  var ROLES = ["program", "admin", "researcher"];
  var PROVIDERS = [
    { id: "google", label: "Google", provider: "google",
      setup: "the owner must enable Google in Supabase Authentication > Sign In / Providers with a Google OAuth client ID/secret." }
  ];

  function providerById(id) {
    for (var i = 0; i < PROVIDERS.length; i++)
      if (PROVIDERS[i].id === id) return PROVIDERS[i];
    return null;
  }
  function isValidRole(r) { return ROLES.indexOf(r) !== -1; }

  // The role picker is a REQUEST only. It is stashed across the OAuth
  // redirect only when the user explicitly clicked the picker, so
  // signing in to an existing account never silently re-requests a
  // role. The database trigger still forces Triager/Project Owner
  // requests to pending — this can never self-approve.
  function savePendingRole(storage, role, explicitlyPicked) {
    if (!storage || !explicitlyPicked || !isValidRole(role)) return false;
    try { storage.setItem(PENDING_ROLE_KEY, role); return true; }
    catch (e) { return false; }
  }
  function clearPendingRole(storage) {
    if (!storage) return;
    try { storage.removeItem(PENDING_ROLE_KEY); } catch (e) { /* ignore */ }
  }
  function takePendingRole(storage) {
    if (!storage) return null;
    var role = null;
    try {
      role = storage.getItem(PENDING_ROLE_KEY);
      storage.removeItem(PENDING_ROLE_KEY);
    } catch (e) { return null; }
    return isValidRole(role) ? role : null;
  }

  // Probe of the Supabase /auth/v1/authorize URL before redirecting:
  // a disabled/unknown provider answers 400 JSON, an enabled one
  // redirects (fetch redirect:'manual' => opaqueredirect, status 0).
  function classifyAuthorizeProbe(status, bodyText, responseType) {
    if (responseType === "opaqueredirect" || status === 0) return "enabled";
    if (status >= 300 && status < 400) return "enabled";
    if (status === 400 && /not enabled|not found|unsupported provider/i.test(bodyText || ""))
      return "disabled";
    return "unknown";
  }

  function friendlyProviderError(label, error) {
    var m = (error && (error.message || error.msg)) || "";
    var code = (error && error.code) || "";
    if (code === "web3_provider_disabled" || /web3 provider is disabled/i.test(m))
      return "Wallet sign-in is not enabled yet on this Supabase project — the owner must turn on the Web3 Wallet provider in Authentication > Sign In / Providers. No signature was sent anywhere.";
    if (/provider is not enabled|unsupported provider|custom provider .* not found/i.test(m))
      return label + " sign-in is not enabled yet on this Supabase project.";
    if ((error && error.code === 4001) || /user rejected|rejected the request/i.test(m))
      return label + " sign-in was rejected in the wallet. Nothing was signed or sent.";
    return null;
  }

  // Wallet accounts may have no email at all.
  function identityLabel(profile) {
    if (!profile) return "Signed-in user";
    return profile.display_name || profile.email || "Signed-in user";
  }

  function redirectUrl(origin, pathname) {
    return String(origin || "") + String(pathname || "/") + "#/login";
  }

  var api = {
    PENDING_ROLE_KEY: PENDING_ROLE_KEY, ROLES: ROLES, PROVIDERS: PROVIDERS,
    providerById: providerById, isValidRole: isValidRole,
    savePendingRole: savePendingRole, clearPendingRole: clearPendingRole,
    takePendingRole: takePendingRole,
    classifyAuthorizeProbe: classifyAuthorizeProbe,
    friendlyProviderError: friendlyProviderError,
    identityLabel: identityLabel, redirectUrl: redirectUrl
  };
  global.SealedScopeAuth = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
