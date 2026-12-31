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

  // Live /auth/v1/settings: mailer_autoconfirm=true means Confirm
  // email is OFF — sign-up returns a session and NO confirmation
  // email is ever sent. Email verification is mandatory for
  // email/password accounts, so account creation fails closed unless
  // confirmation is positively on. Unknown settings also block
  // sign-up; existing confirmed accounts may still sign in and the
  // Supabase server rejects unconfirmed credentials.
  function confirmationRequired(settings) {
    if (!settings || typeof settings.mailer_autoconfirm !== "boolean") return null;
    return !settings.mailer_autoconfirm;
  }

  function emailSignupGate(required) {
    if (required === true) return { allowed: true, state: "required", message: "" };
    if (required === false) return {
      allowed: false, state: "off",
      message: "Email verification is required, but verified email delivery isn't active on this demo yet — account creation is paused. No account was created. Existing accounts can still sign in."
    };
    return {
      allowed: false, state: "unknown",
      message: "Email verification is required, but SealedScope could not verify the auth settings — account creation is paused. No account was created. Check your connection and try again."
    };
  }

  // Google accounts use Google's verified email identity and wallet
  // accounts have no email; the mandatory confirmation-link gate is
  // for the email/password identity.
  function isEmailPasswordUser(user) {
    if (!user) return false;
    var identities = Array.isArray(user.identities) ? user.identities : [];
    for (var i = 0; i < identities.length; i++)
      if (identities[i] && identities[i].provider === "email") return true;
    var meta = user.app_metadata || {};
    if (meta.provider === "email") return true;
    return Array.isArray(meta.providers) && meta.providers.indexOf("email") !== -1;
  }

  function emailSessionGate(user) {
    if (!isEmailPasswordUser(user)) return { allowed: true, message: "" };
    if (user.email_confirmed_at || user.confirmed_at)
      return { allowed: true, message: "" };
    return {
      allowed: false,
      message: "Verify your email before using SealedScope — open the confirmation link in your inbox (check spam), then sign in. No link? Use Resend confirmation email below."
    };
  }

  // Auth email errors in plain words. The built-in Supabase mailer
  // only reaches organization team members (2/hour project-wide);
  // real users need custom SMTP enabled by the owner.
  function friendlyAuthError(error) {
    var m = (error && (error.message || error.msg)) || "unknown error";
    var code = (error && error.code) || "";
    if (code === "email_address_not_authorized" || /email address not authorized/i.test(m))
      return "This email cannot receive auth mail yet — the built-in Supabase mailer only sends to project team members. The owner must enable custom SMTP (Authentication > Emails > SMTP Settings) before public sign-ups.";
    if (code === "over_email_send_rate_limit" || /rate limit/i.test(m))
      return "Email rate limit hit (built-in mailer: 2 emails/hour for the whole project) — wait about an hour, or the owner enables custom SMTP. This attempt sent nothing.";
    if (code === "email_not_confirmed" || /email not confirmed/i.test(m))
      return "Email not confirmed yet — open the confirmation link in your inbox (check spam), or use Resend confirmation email below.";
    if (/already confirmed/i.test(m))
      return "That email is already confirmed — just sign in.";
    if (code === "invalid_credentials" || /invalid login credentials/i.test(m))
      return "Wrong email/password, or the account does not exist yet. New here? Create account first.";
    if (/already registered|already exists/i.test(m))
      return "That email already has an account — sign in instead, or use Forgot password.";
    if (/password.*(short|weak|at least)/i.test(m))
      return "Password too short/weak — use at least 6 characters.";
    if (/signups? (are )?disabled|signup.*disabled/i.test(m))
      return "Sign-ups are disabled on this project right now.";
    return m;
  }

  var api = {
    PENDING_ROLE_KEY: PENDING_ROLE_KEY, ROLES: ROLES, PROVIDERS: PROVIDERS,
    providerById: providerById, isValidRole: isValidRole,
    savePendingRole: savePendingRole, clearPendingRole: clearPendingRole,
    takePendingRole: takePendingRole,
    classifyAuthorizeProbe: classifyAuthorizeProbe,
    friendlyProviderError: friendlyProviderError,
    confirmationRequired: confirmationRequired,
    emailSignupGate: emailSignupGate,
    isEmailPasswordUser: isEmailPasswordUser,
    emailSessionGate: emailSessionGate,
    friendlyAuthError: friendlyAuthError,
    identityLabel: identityLabel, redirectUrl: redirectUrl
  };
  global.SealedScopeAuth = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
