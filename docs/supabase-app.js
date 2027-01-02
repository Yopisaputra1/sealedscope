// SealedScope real app: Supabase auth (email / Google / wallet
// sign-in) + reports + realtime chat.
// If config is empty (or the CDN failed), the local demo above stays in
// charge and this panel just explains the fallback. No service_role key
// ever belongs in the browser; RLS in supabase/schema.sql is the guard.
(function () {
  const cfg = window.SEALEDSCOPE_SUPABASE || {};
  const $ = id => document.getElementById(id);
  const statusEl = $("sbStatus");
  if (!statusEl) return;

  const configured = /^https:\/\/.+\.supabase\.co$/.test(cfg.url || "") &&
    typeof cfg.anonKey === "string" && cfg.anonKey.length > 20;
  if (!configured || !window.supabase) {
    // No real auth available: fall back to the clearly-labelled local demo.
    ["walletTopbar", "demo-login"].forEach(id => {
      const el = $(id); if (el) el.hidden = false;
    });
    // Simulator stays locked in demo fallback: login-only means real login.
    const simLocked = $("simulator"); if (simLocked) simLocked.hidden = true;
    const lockedCard = $("simulator-locked"); if (lockedCard) lockedCard.hidden = false;
    const lockedText = $("simulatorLockedText");
    if (lockedText) lockedText.textContent =
      "The role simulator unlocks after real sign-in. This demo fallback has no account, so it stays locked.";
    const auth = $("sbAuthForm"); if (auth) auth.hidden = true;
    statusEl.textContent =
      "Demo fallback active — Supabase config is empty, so the local demo is used. " +
      "See SUPABASE-SETUP.md to switch on real login + chat.";
    if (window.SealedScopePages) window.SealedScopePages.setDemo();
    const proj = $("sbProjects");
    if (proj) proj.textContent = "Project directory unavailable in demo fallback.";
    const lb = $("sbLeaderboard");
    if (lb) lb.textContent = "Leaderboard unavailable in demo fallback.";
    return;
  }

  // PKCE: OAuth/Google returns with ?code= in the query, so the hash
  // router (#/login, #/researcher, ...) is never clobbered by tokens.
  const sb = window.supabase.createClient(cfg.url, cfg.anonKey,
    { auth: { flowType: "pkce", detectSessionInUrl: true, persistSession: true } });
  const A = () => window.SealedScopeAuth;
  // Feature layer bridge (features.js): same client/session, RLS
  // still decides. No new keys, no service role, no sealed fields.
  window.SealedScopeBridge = { client: () => sb, me: () => me,
    projects: () => projects,
    openReport: id => openReport(id) };
  const roleLabel = { program: "Project Owner", admin: "Triager", researcher: "Hunter" };
  let me = null;        // { id, email, role, requested_role, role_status }
  let pickedRole = "researcher";
  let pickedDirty = false; // user explicitly clicked the picker this visit
  // null = unknown yet; true/false from live auth settings. Email
  // account creation is allowed only when this is positively true.
  let emailConfirmRequired = null;
  let authSettingsPromise = null;
  let reports = [];
  let activeReport = null;
  let channel = null;
  let notifChannel = null;
  let projectChatChannel = null;
  let activeProjectChat = null;
  let projectChatSeq = 0;
  let myAssignedProjects = new Set();
  let notifSeq = 0;
  let projects = []; let myProjects = []; let adminsList = []; let editingProject = null;
  let activeReportRow = null; const V = () => window.SealedScopeVault;
  const TI = () => window.SealedScopeTriageIntel;
  let reportsShown = 20;
  // List pagination state. The page cursor lives only in memory and
  // is bound to user + filter signature + sort with a 10-minute
  // expiry; it is never sent to the server and never authorizes
  // anything — every fetch re-applies RLS scope. On expiry mid-scroll
  // the list refreshes from the first page, dedupes by id, keeps the
  // scroll anchor, and says so with a light toast instead of jumping.
  const PAGE_TTL_MS = 10 * 60 * 1000;
  const PROJECT_PAGE = 24;
  let projectsShown = PROJECT_PAGE;
  let projectPageSig = null, projectPageIssuedAt = 0;
  let reportPageSig = null, reportPageIssuedAt = 0;
  function dedupeById(rows) {
    const seen = new Set(), out = [];
    (rows || []).forEach(r => {
      const id = r && r.id != null ? String(r.id) : null;
      if (id) { if (seen.has(id)) return; seen.add(id); }
      out.push(r);
    });
    return out;
  }
  function captureAnchor(selector, attr) {
    const els = document.querySelectorAll(selector);
    for (const e of els) {
      const r = e.getBoundingClientRect();
      if (r.bottom > 0) return { id: e.getAttribute(attr), top: r.top,
        scrollY: window.scrollY };
    }
    return { id: null, top: 0, scrollY: window.scrollY };
  }
  function restoreAnchor(selector, attr, anchor) {
    if (!anchor) return;
    if (anchor.id) {
      const e = document.querySelector(
        selector + "[" + attr + '="' + anchor.id + '"]');
      if (e) {
        window.scrollTo(0, window.scrollY +
          e.getBoundingClientRect().top - anchor.top);
        return;
      }
    }
    window.scrollTo(0, anchor.scrollY);
  }
  function pageToast(text) {
    if (window.SealedToast) window.SealedToast(text);
  }
  // Bulk triage selection (Triager only): ids + per-report reason
  // drafts survive list reloads so a partial failure can retry the
  // failed items without retyping. Cleared on logout.
  let bulkSelected = new Set();
  let bulkReasons = new Map();
  let assignableTriagers = [];
  let assignableForProject = [];
  // Watchlist sync state: "server" = project_watchlist ids (signed
  // in), "local" = anonymous device-local slugs, "fallback" = signed
  // in but the server table is unreachable (migration not live yet),
  // so the device-local list is used and labelled as such.
  let watchMode = "local";
  let serverWatchIds = new Set();
  let watchNoteText = "";
  let pendingMfaFactorId = null;
  let visibleReportIds = [];
  const DRAFT_KEY = "sealedscope-submit-draft-v1";
  // Immunefi logged-in layer state: mediation map (dispute lane),
  // Submitted/Drafts tab and current device draft.
  let disputesByReport = {};
  let submissionTab = "submitted";
  let reportStatusFilter = "";
  let currentDraftId = null;
  const RETURN_KEY = "sealedscope-return-to-v1";
  async function audit(projectId, action, tx, wallet) {
    try { await sb.from('vault_events').insert({ project_id: projectId, actor_id: me.id, action, tx_hash: tx || null, wallet: wallet || null }); } catch (e) { /* audit table may need migration; on-chain tx is the proof */ }
  }

  const say = t => { statusEl.textContent = t; };
  // One number/date voice (dashboard.js helpers, local fallback):
  // thousands separators, "1 Jan 2027", 24h datetimes.
  const fmtNum = n => window.SealedScopeDashboard?.fmtNum
    ? window.SealedScopeDashboard.fmtNum(n)
    : (Number.isFinite(Number(n)) ? Number(n).toLocaleString("en-US") : "—");
  const fmtDate = v => window.SealedScopeDashboard?.fmtDate
    ? window.SealedScopeDashboard.fmtDate(v) : null;
  const fmtDateTime = v => window.SealedScopeDashboard?.fmtDateTime
    ? window.SealedScopeDashboard.fmtDateTime(v) : "—";
  const esc = t => String(t ?? "");
  // Pending-request RPCs return email = null on purpose (no email
  // enumeration). Never render "null"/empty: pseudonym, else email
  // when present, else a plain role label.
  const personLabel = (r, fallback) =>
    (r && String(r.display_name || "").trim()) ||
    (r && String(r.email || "").trim()) || fallback;
  // No loading state may hang forever: every list load times out into a
  // clear message with a Retry button.
  const withTimeout = (p, ms = 8000) => Promise.race([p,
    new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), ms))]);
  function listError(el, msg, retryFn) {
    if (!el) return;
    el.textContent = "";
    const span = document.createElement("span"); span.textContent = msg + " ";
    const b = document.createElement("button"); b.type = "button"; b.textContent = "Retry";
    b.onclick = retryFn;
    el.append(span, b);
  }

  // Role picker (before login): the pick is only a REQUEST. Hunter is
  // active immediately; Triager stays pending until an approved Project Owner
  // approves it in the UI, Project Owner until an approved Project Owner approves it in the UI (first Owner bootstrapped in SQL). The
  // client can never grant itself a privileged role — the
  // database trigger + RLS enforce that even against direct API calls.
  function paintPicker() {
    document.querySelectorAll("[data-requested-role]").forEach(b => {
      const on = b.dataset.requestedRole === pickedRole;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", on ? "true" : "false");
    });
  }
  // Landing on #/admin or #/program preselects that role in the picker.
  // This is NOT an explicit pick (pickedDirty stays false), so signing in
  // to an existing account never silently sends a role request.
  function syncPickerFromHash() {
    if (me) return;
    const m = /^#\/(program|admin|researcher)/.exec(location.hash || "");
    const intended = window.SealedScopePages?.intendedRole?.();
    if (m) { pickedRole = m[1]; paintPicker(); }
    else if (intended) { pickedRole = intended; paintPicker(); }
  }
  window.addEventListener("hashchange", syncPickerFromHash);
  window.addEventListener("hashchange", () => { if (!me) applyGate(); });
  paintPicker(); // default Hunter visibly selected on direct #/login landing
  document.querySelectorAll("[data-requested-role]").forEach(btn => {
    btn.onclick = () => {
      pickedRole = btn.dataset.requestedRole;
      pickedDirty = true;
      document.querySelectorAll("[data-requested-role]").forEach(b => {
        const on = b === btn;
        b.classList.toggle("on", on);
        b.setAttribute("aria-checked", on ? "true" : "false");
      });
    };
  });

  // Role picked before a Google redirect: restore it as an explicit
  // pick so loadProfile files the (pending) role request. Cleared on
  // read, so it can never apply twice.
  try {
    const pendingRole = A() && A().takePendingRole(window.localStorage);
    if (pendingRole) { pickedRole = pendingRole; pickedDirty = true; paintPicker(); }
  } catch (e) { /* storage unavailable: default Hunter */ }

  // UI gate: app features stay hidden until a session AND profile role are
  // loaded. This is presentation only, NOT the security boundary — RLS in
  // supabase/schema.sql (default-deny, per-row policies) is the real guard
  // against anon/direct-API access and client-side tampering.
  let lastNotifiedRole = undefined;
  function paintNotifBell(unread) {
    const bell = $("sbNotifBell"), count = $("sbNotifCount");
    if (!bell || !count) return;
    if (!Number.isFinite(unread)) {
      count.hidden = true;
      bell.setAttribute("aria-label", "Notifications unavailable");
      bell.title = "Notifications unavailable";
      return;
    }
    const n = Math.max(0, unread);
    count.textContent = n > 99 ? "99+" : String(n);
    count.hidden = n === 0;
    bell.setAttribute("aria-label", n ? "Notifications, " + n + " unread" : "Notifications");
    bell.title = n ? "Notifications (" + n + " unread)" : "Notifications";
  }
  function paintProfileMenu() {
    const wrap = $("sbProfileMenuWrap"), initials = $("sbAvatarInitials");
    const nameEl = $("sbProfileMenuName"), roleEl = $("sbProfileMenuRole");
    const avatarBtn = $("sbAvatarBtn"), menu = $("sbProfileMenu");
    if (!wrap || !initials || !nameEl || !roleEl || !avatarBtn || !menu) return;
    wrap.hidden = !me;
    if (!me) {
      menu.hidden = true;
      avatarBtn.setAttribute("aria-expanded", "false");
      initials.textContent = "?";
      nameEl.textContent = "Signed-in user";
      roleEl.textContent = "";
      avatarBtn.setAttribute("aria-label", "Profile menu");
      avatarBtn.title = "Profile";
      return;
    }
    const label = A() ? A().identityLabel(me) : (me.display_name || me.email || "Signed-in user");
    const base = String(label).split("@")[0];
    const parts = base.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    initials.textContent = (parts.length > 1
      ? parts[0][0] + parts[1][0]
      : base.slice(0, 2) || "?").toUpperCase();
    nameEl.textContent = label;
    roleEl.textContent = roleLabel[me.role] || me.role;
    avatarBtn.setAttribute("aria-label", "Profile menu for " + label);
    avatarBtn.title = label + " · " + (roleLabel[me.role] || me.role);
  }
  function closeProfileMenu() {
    const menu = $("sbProfileMenu"), avatarBtn = $("sbAvatarBtn");
    if (menu) menu.hidden = true;
    if (avatarBtn) avatarBtn.setAttribute("aria-expanded", "false");
  }
  function applyGate() {
    const loggedIn = !!me;
    // Role pages/nav follow the signed-in role (pages.js guard).
    const roleNow = me ? me.role : null;
    if (window.SealedScopePages && roleNow !== lastNotifiedRole) {
      lastNotifiedRole = roleNow;
      window.SealedScopePages.setAuth(roleNow);
      syncPickerFromHash();
    }
    const title = $("sbAppTitle");
    // Hero already carries the page heading — the card title only
    // appears signed in ("Hunter workspace"), never as a duplicate
    // "Sign in / Create account / Verify your email" under it.
    if (title) {
      title.hidden = !loggedIn;
      if (loggedIn) title.textContent = (roleLabel[me.role] || me.role) + " workspace";
    }
    const gateNote = $("sbGateNote");
    // The "already registered / new here" note belongs on Sign in
    // only; on Create account / Verify it is leftover duplicate text.
    if (gateNote) gateNote.hidden = loggedIn || location.hash !== "#/login";
    if (!loggedIn) {
      // No stale sign-in text on the signup/verify pages.
      const generic = /^Checking session/.test(statusEl.textContent);
      if (generic && location.hash === "#/signup")
        say("Create your account, then verify your email.");
      else if (generic && location.hash === "#/verify")
        say("");
      else if (generic && location.hash === "#/login")
        say("");
    }
    const dashIn = $("sbDashSignIn");
    const notifBell = $("sbNotifBell"); if (notifBell) notifBell.hidden = !loggedIn;
    paintProfileMenu();
    const qf = $("sbQueueFilter"); if (qf) qf.hidden = !(me && me.role === "admin");
    const qfl = $("sbQueueFilterLabel"); if (qfl) qfl.hidden = !(me && me.role === "admin");
    const tkh = $("sbTriageKeyHint"); if (tkh) tkh.hidden = !(me && me.role === "admin");
    const tks = $("sbTriageKeyStatus"); if (tks) tks.hidden = !(me && me.role === "admin");
    const isTriager = !!(me && me.role === "admin" && me.role_status === "approved");
    ["sbReportProjectFilter", "sbReportProjectFilterLabel", "sbReportSort",
     "sbReportSortLabel", "sbSavedViews", "sbBulkBar"].forEach(id => {
      const el = $(id); if (el) el.hidden = !isTriager;
    });
    if (dashIn) dashIn.hidden = loggedIn;
    // Top-bar Connect wallet and the role simulator unlock after login only.
    // The demo role
    // switcher stays hidden once real login exists, so nobody can confuse
    // a demo role with their real profiles.role.
    const wt = $("walletTopbar"); if (wt) wt.hidden = !(loggedIn || location.hash === "#/auditor"); // top bar; Auditor is wallet-only
    const sim = $("simulator"); if (sim) sim.hidden = !loggedIn;
    const simLock = $("simulator-locked"); if (simLock) simLock.hidden = loggedIn;
    if (!loggedIn && window.SealedScopeSimulatorReset) window.SealedScopeSimulatorReset();
    const demo = $("demo-login"); if (demo) demo.hidden = true;
    $("sbAuthForm").hidden = loggedIn;
    $("sbApp").hidden = !loggedIn;
    if (!loggedIn) {
      // Never leave a previous user's data in the DOM after logout/expiry.
      $("sbReports").textContent = "";
      $("sbThread").textContent = "";
      $("sbWho").textContent = "";
      const nl = $("sbNotifList"); if (nl) nl.textContent = "";
      const nb = $("sbNotifBadge"); if (nb) nb.textContent = "0 unread";
      paintNotifBell(0);
      clearProjectChat();
      const al = $("sbAttachmentList"); if (al) al.textContent = "";
      const ap = $("sbAttachments"); if (ap) ap.hidden = true;
      const pa = $("sbPendingAdmins"); if (pa) pa.textContent = "";
      const ca = $("sbCurrentAdmins"); if (ca) ca.textContent = "";
      const mp = $("sbMyProjects"); if (mp) mp.textContent = "";
      const ps = $("sbProfileStats"); if (ps) ps.textContent = "";
      // Sealed draft (incl. ask amount) must not survive logout.
      ["sbTitle","sbSummary","sbAsset","sbImpact","sbSteps","sbRootCause","sbCwe","sbAsk","sbReportFiles","sbSubmitStatus","sbSubmitQuota"].forEach(id => {
        const el = $(id); if (el) { if ("value" in el) el.value = ""; el.textContent = ""; }
      });
      ["sbDashStats", "sbDashProjects", "sbOwnerStats", "sbOwnerProjects", "sbOwnerWorkload"].forEach(id => {
        const el = $(id); if (el) el.textContent = "";
      });
      const pd = $("sbProfileDetail"); if (pd) pd.textContent = "";
      // Report detail/chat/on-chain/tools: previous user's report
      // must not survive logout or a user switch (clean12).
      ["sbReportDetail", "sbChatBlock", "sbOnchain", "sbStaffTools",
       "sbRetestTools", "sbDispute"].forEach(id => {
        const el = $(id); if (el) el.hidden = true;
      });
      const rd = $("sbReportDetail"); if (rd) rd.textContent = "";
      const oc = $("sbOnchainStatus");
      if (oc) oc.textContent = "Pick a report to see its on-chain status.";
      activeReport = null; activeReportRow = null;
      const dupPanel = $("sbPossibleDuplicates");
      if (dupPanel) { dupPanel.hidden = true; dupPanel.textContent = ""; }
      const prev = $("sbSubmitPreview"); if (prev) prev.textContent = "";
      try { window.localStorage.removeItem(DRAFT_KEY); } catch (e) { /* storage off */ }
      // Device drafts + severity labels are private writing aids:
      // they never survive sign-out on a shared device.
      try {
        Object.keys(window.localStorage).filter(k =>
          k.startsWith("sealedscope-drafts-v2-") ||
          k.startsWith("sealedscope-severity-labels-v1-"))
          .forEach(k => window.localStorage.removeItem(k));
      } catch (e) { /* storage off */ }
      disputesByReport = {}; submissionTab = "submitted"; currentDraftId = null;
      const wf = $("sbWorkflow"); if (wf) { wf.hidden = true; wf.textContent = ""; }
      const dl = $("sbDraftList"); if (dl) dl.textContent = "";
      ["sbPassword", "sbUpPassword"].forEach(id => { const el = $(id); if (el) el.value = ""; });
      ["sbPseudonym", "sbProfileWallet", "sbBio", "sbSkills",
       "sbMfaSecret", "sbMfaCode", "sbApiKeyPlain", "sbWebhookSecret",
       "sbInviteHunterName"].forEach(id => {
        const el = $(id); if (el) el.value = "";
      });
      ["sbMfaSetup", "sbApiKeyOnce", "sbWebhookOnce"].forEach(id => {
        const el = $(id); if (el) el.hidden = true;
      });
      const pubT = $("sbPublicProfile"); if (pubT) pubT.checked = false;
      const qr = $("sbMfaQr"); if (qr) { qr.removeAttribute("src"); qr.hidden = true; }
      ["sbMfaList", "sbApiKeyList", "sbWebhookList"].forEach(id => {
        const el = $(id); if (el) el.textContent = "";
      });
      pendingMfaFactorId = null;
      watchMode = "local"; serverWatchIds = new Set(); watchNoteText = "";
      myProjects = []; adminsList = []; editingProject = null;
      bulkSelected = new Set(); bulkReasons = new Map();
      assignableTriagers = []; visibleReportIds = [];
      ["sbPendingPrograms", "sbViewList", "sbBulkReasons", "sbBulkResults"]
        .forEach(id => { const el = $(id); if (el) el.textContent = ""; });
    }
    const prof = $("sbProfile");
    if (prof) prof.hidden = !loggedIn;
    const dash = $("sbDashboard");
    if (dash) dash.hidden = !loggedIn;
    const rt = $("sbRetestTools");
    if (rt && !loggedIn) rt.hidden = true;
    const od = $("sbOwnerDash");
    if (od) od.hidden = !(me && me.role === "program" && me.role_status === "approved");
    const disp = $("sbDispute");
    if (disp) disp.hidden = !(me && me.role === "researcher");
    // My Submissions (Hunter) / Incoming (Owner) / Queue (Triager):
    // Submitted+Drafts tabs are Hunter-only; severity label filter
    // is Hunter-only (sealed for everyone else); mediation + payout
    // state filters serve every signed-in role.
    const isHunter = !!(me && me.role === "researcher");
    const tabs = $("sbSubmissionTabs"); if (tabs) tabs.hidden = !isHunter;
    const rt2 = $("sbReportsTitle");
    if (rt2) rt2.textContent = !me ? "Reports" : isHunter ? "My Submissions"
      : me.role === "program" ? "Incoming reports" : "Triage queue";
    const sevWrap = $("sbSeverityFilter")?.closest("span");
    if (sevWrap) sevWrap.hidden = !isHunter;
    const sevNote = $("sbSeverityNote"); if (sevNote) sevNote.hidden = !isHunter;
    if (!isHunter) submissionTab = "submitted";
    paintSubmissionTabs();
    renderWorkflow();
    renderSettingsPayments();
    // Role features: hunter creates own reports; admin triages
    // (status + blind tier); program reads/chats only — no approve tools.
    $("sbNewReport").hidden = !(me && me.role === "researcher");
    const hh = $("sbHunterSubmitHint"); if (hh) hh.hidden = !(me && me.role === "researcher");
    $("sbStaffTools").hidden = !(me && me.role === "admin");
    const ot = $("sbOwnerTools");
    if (ot) ot.hidden = !(me && me.role === "program");
    const ots = $("sbOwnerToolsStatus");
    if (ots && me && me.role === "program") ots.textContent = me.role_status === "approved"
      ? "Create a project, deploy and fund its vault, approve Triagers, then assign them per project. You never approve reports or see asks — that separation is the product."
      : "Your Project Owner approval is still pending, so create/deploy/assign tools stay locked below. Once approved they appear here — no need to sign up again.";
    const pn = $("sbProgramNote");
    if (pn) pn.hidden = !(me && me.role === "program");
    const pp = $("sbProgramProjects");
    if (pp) pp.hidden = !(me && me.role === "program" && me.role_status === "approved");
    const pam = $("sbProgramAdmins");
    if (pam) pam.hidden = !(me && me.role === "program" &&
      me.role_status === "approved");
    // Pending Owner jump buttons point at locked/hidden tools:
    // disable them (status text above explains why) instead of
    // landing on an empty Projects pane.
    const ownerLocked = !!(me && me.role === "program" &&
      me.role_status !== "approved");
    ["sbOwnerGoCreate", "sbOwnerGoVault", "sbOwnerGoTriagers",
     "sbOwnerGoAssign"].forEach(id => {
      const b = $(id); if (!b) return;
      b.disabled = ownerLocked;
      b.title = ownerLocked
        ? "Locked until your Project Owner approval lands" : "";
    });
    const pend = $("sbPendingNote");
    if (pend) {
      const isPending = !!(me && me.role_status === "pending" && me.requested_role);
      pend.hidden = !isPending;
      if (isPending) pend.textContent =
        `⏳ ${roleLabel[me.requested_role] || me.requested_role} role requested — pending approved Project Owner approval. ` +
        `Until it is approved you are signed in as ${roleLabel[me.role] || me.role} and privileged tools stay locked.`;
    }
  }

  function renderAuth() {
    applyGate();
    if (me) {
      $("sbWho").textContent =
        `${A() ? A().identityLabel(me) : (me.display_name || me.email || "Signed-in user")} · ${roleLabel[me.role] || me.role}`;
    }
  }

  function clearSession(message) {
    if (channel) { sb.removeChannel(channel); channel = null; }
    if (notifChannel) { sb.removeChannel(notifChannel); notifChannel = null; }
    clearProjectChat();
    notifSeq++;
    me = null; reports = []; activeReport = null;
    renderAuth();
    renderProjects(); // watch stars fall back to the device list
    if (message) say(message);
  }

  let profileLoading = null;
  function loadProfileOnce(user) {
    if (me && me.id === user.id) return Promise.resolve(true);
    if (profileLoading) return profileLoading;
    profileLoading = (async () => {
      // Defense in depth for restored/direct-API sessions: revalidate
      // the user with Supabase (session.user in localStorage can be
      // stale/tampered), then an email/password identity without a
      // confirmed timestamp never reaches profile/app data. Supabase
      // Confirm email remains the server-side enforcement once the
      // owner enables it.
      const checked = await sb.auth.getUser();
      const serverUser = checked && checked.data && checked.data.user;
      if (!serverUser) throw new Error("session could not be verified");
      const gate = A() && A().emailSessionGate
        ? A().emailSessionGate(serverUser)
        : (!serverUser.email || serverUser.email_confirmed_at || serverUser.confirmed_at
            ? { allowed: true, message: "" }
            : { allowed: false, message: "Verify your email before using SealedScope — open the confirmation link in your inbox (check spam), then sign in." });
      if (!gate.allowed) {
        try { await sb.auth.signOut(); } catch (e) { /* local gate still applies */ }
        clearSession(gate.message);
        return false;
      }
      await loadProfile(serverUser);
      return true;
    })().finally(() => { profileLoading = null; });
    return profileLoading;
  }
  async function loadProfile(user) {
    // Widest select first; fall back stepwise if a migration has not run
    // on the live DB yet (role-profiles, then role-request).
    let data = null;
    for (const cols of [
      "id,email,role,requested_role,role_status,display_name,wallet_address,bio,email_chat_notifications,skills,public_profile",
      "id,email,role,requested_role,role_status,display_name,wallet_address,bio,email_chat_notifications",
      "id,email,role,requested_role,role_status,display_name,wallet_address,bio",
      "id,email,role,requested_role,role_status",
      "id,email,role",
    ]) {
      const r = await sb.from("profiles").select(cols).eq("id", user.id).single();
      if (!r.error) { data = r.data; break; }
    }
    if (!data) throw new Error("profile row not found");
    if (!data.requested_role) {
      data = { ...data, requested_role: data.role, role_status: "approved" };
    }
    me = data;
    // Existing account + explicit picker click this visit = new role
    // request. The DB trigger forces it to pending; it cannot self-approve.
    if (pickedDirty && pickedRole !== (me.requested_role || me.role)) {
      const upd = await sb.from("profiles")
        .update({ requested_role: pickedRole }).eq("id", me.id)
        .select("id,email,role,requested_role,role_status").single();
      if (!upd.error) me = { ...me, ...upd.data };
      pickedDirty = false;
    }
    renderAuth();
    // Workspace is visible from here; never leave a stale
    // "Signing in…" status above it while data loads.
    say("Signed in.");
    ["sbSignInStatus", "sbSignUpStatus"].forEach(id => {
      const el = $(id); if (el) el.textContent = "";
    });
    try {
      const back = window.sessionStorage.getItem(RETURN_KEY);
      if (back && /^#\/projects\/[A-Za-z0-9._~%-]+$/.test(back)) {
        window.sessionStorage.removeItem(RETURN_KEY);
        if (location.hash !== back) location.hash = back;
      }
    } catch (e) { /* storage off */ }
    await loadServerWatchlist();
    await loadProjects();
    await migrateLocalWatchlist();
    await loadReports();
    await loadNotifications();
    subscribeNotifications();
    if (me.role === "program" && me.role_status === "approved") {
      await loadAdmins();
      await loadMyProjects();
    }
    if (me.role === "admin" && me.role_status === "approved")
      await loadAssignableTriagers();
    await loadMyProfile();
    await loadMfaFactors();
    await loadApiKeys();
    await loadWebhooks();
  }

  // ---- Role profiles -------------------------------------------------
  // Data comes from my_profile(): aggregates + public project fields
  // only. Ask/claim amounts are never stored, so they can never render
  // here. All user text goes through textContent (no innerHTML).
  const P = () => window.SealedScopeProfile;
  function profSay(t) { const el = $("sbProfileStatus"); if (el) el.textContent = t; }
  function statBox(label, value) {
    const d = document.createElement("div"); d.className = "stat";
    const b = document.createElement("b"); b.textContent = String(value);
    const s = document.createElement("span"); s.textContent = label;
    d.append(b, s); return d;
  }
  function profileLine(parts) {
    const d = document.createElement("div"); d.className = "profile-line";
    parts.forEach(([text, bold]) => {
      if (bold) { const b = document.createElement("b"); b.textContent = text; d.appendChild(b); }
      else d.appendChild(document.createTextNode(text));
    });
    return d;
  }
  async function loadMyProfile() {
    if (!me || !$("sbProfile")) return;
    $("sbProfileRole").textContent = roleLabel[me.role] || me.role;
    $("sbPseudonymLabel").textContent =
      me.role === "program" ? "Project Owner name" :
      me.role === "admin" ? "Triager name" : "Pseudonym";
    if (document.activeElement !== $("sbPseudonym"))
      $("sbPseudonym").value = me.display_name || "";
    if (document.activeElement !== $("sbProfileWallet"))
      $("sbProfileWallet").value = me.wallet_address || "";
    if (document.activeElement !== $("sbBio"))
      $("sbBio").value = me.bio || "";
    const emailPref = $("sbEmailChatNotifications");
    if (emailPref) emailPref.checked = me.email_chat_notifications !== false;
    const skillsEl = $("sbSkills");
    if (skillsEl && document.activeElement !== skillsEl)
      skillsEl.value = Array.isArray(me.skills) ? me.skills.join(", ") : "";
    const pubEl = $("sbPublicProfile");
    if (pubEl) pubEl.checked = me.public_profile === true;
    const stats = $("sbProfileStats"), detail = $("sbProfileDetail");
    stats.textContent = ""; detail.textContent = "";
    const { data, error } = await sb.rpc("my_profile");
    if (error) {
      profSay("Profile stats unavailable — run supabase/migration-role-profiles.sql once in the Supabase SQL Editor.");
      return;
    }
    profSay("");
    const tier = t => P() ? P().tierLabel(t) : String(t ?? "—");
    if (me.role === "researcher") {
      stats.append(
        statBox("Reputation points", data.reputation_points ?? 0),
        statBox("Valid reports", data.reports_valid ?? 0),
        statBox("Highest tier", tier(data.highest_tier)),
        statBox("Accepted ratio", P() ? P().formatRatio(data.accepted_ratio) : "—"),
        statBox("Reports total", data.reports_total ?? 0),
        statBox("Open / rejected / claimed",
          `${data.reports_open ?? 0} / ${data.reports_rejected ?? 0} / ${data.reports_claimed ?? 0}`));
      detail.appendChild(profileLine([
        ["Pseudonym ", false], [data.display_name || "—", true],
        [" · Wallet ", false],
        [P() ? P().shortWallet(data.wallet_address) : (data.wallet_address || "Not set"), true],
        [" (self-declared). Points = 10 per valid report + 5 per tier level. Claim amounts stay sealed.", false],
      ]));
    } else if (me.role === "program") {
      const projects = data.projects || [];
      stats.append(
        statBox("Projects", projects.length),
        statBox("Active", projects.filter(p => p.status === "active").length),
        statBox("Vaults deployed", projects.filter(p => p.vault_address).length),
        statBox("Fund events", projects.reduce((n, p) => n + (p.fund_events || 0), 0)));
      if (!projects.length)
        detail.appendChild(profileLine([["No projects yet — create your first project in My projects below.", false]]));
      projects.forEach(p => {
        detail.appendChild(profileLine([
          [p.name, true], [` · ${p.status} · /${p.slug}\nScope: ${p.scope || "—"}\n`, false],
          ["Tier caps ", false], [capsText(p.tier_caps), true],
          [" · Vault ", false], [p.vault_address ? shortAddr(p.vault_address) : "not deployed yet", true],
          [`\nFund: ${p.fund_events || 0} fund event(s)` +
            (p.last_fund_tx ? `, last tx ${p.last_fund_tx}` : "") +
            " (amount encrypted on-chain)\nAdmins: " +
            ((p.admins || []).map(a => personLabel(a, "Triager")).join(", ") || "none assigned") +
            "\nDisclosure: auditor ", false],
          [p.auditor_disclosed
            ? shortAddr(p.auditor_address) + " (receipt-only, permanent ACL, disclosed pre-submit)"
            : "none set", true],
          [" · Triager ", false], [p.triager_address ? shortAddr(p.triager_address) : "not set", true],
        ]));
      });
    } else if (me.role === "admin") {
      const decisions = data.decisions || [], disputes = data.disputes || [];
      stats.append(
        statBox("Assigned projects", (data.assigned_projects || []).length),
        statBox("Decisions logged", decisions.length),
        statBox("Open disputes", disputes.filter(d => d.status === "open").length));
      (data.assigned_projects || []).forEach(p =>
        detail.appendChild(profileLine([
          ["Project ", false], [p.name, true], [` · ${p.status} · /${p.slug}`, false]])));
      detail.appendChild(profileLine([["Decision history", true]]));
      if (!decisions.length)
        detail.appendChild(profileLine([["No decisions logged yet — apply a status/tier and it appears here.", false]]));
      decisions.forEach(d =>
        detail.appendChild(profileLine([
          [d.decision, true],
          [` · ${d.project_name || "project"} · ${d.report_title} · tier ${d.tier ?? "—"}` +
           ` · ${fmtDate(d.created_at)}` +
           (d.reason ? `\nReason: ${d.reason}` : ""), false]])));
      detail.appendChild(profileLine([["Disputes", true]]));
      if (!disputes.length)
        detail.appendChild(profileLine([["No disputes on your projects.", false]]));
      disputes.forEach(d => {
        const line = profileLine([
          [d.status, true],
          [` · ${d.project_name} · ${d.report_title} · by ${d.researcher_pseudonym || "researcher"}` +
           `\nAppeal: ${d.reason}` +
           (d.resolution_reason ? `\nResolution: ${d.resolution_reason}` : ""), false]]);
        if (d.can_resolve) {
          const input = document.createElement("input");
          input.type = "text"; input.maxLength = 1000;
          input.placeholder = "Resolution reason (written)";
          input.setAttribute("aria-label", "Resolution reason");
          const acts = document.createElement("span");
      acts.className = "acts";
          [["upheld", "Uphold decision"], ["overturned", "Overturn"]].forEach(([outcome, label]) => {
            const b = document.createElement("button");
            b.type = "button"; b.textContent = label;
            b.onclick = async () => {
              const { error } = await sb.rpc("resolve_dispute", {
                p_dispute: d.id, p_outcome: outcome, p_reason: input.value.trim(),
              });
              if (error) { profSay("Resolve failed: " + error.message); return; }
              profSay(outcome === "overturned"
                ? "Dispute overturned — now re-decide the report with the status/tier tools; that logs a fresh decision."
                : "Dispute upheld. The original decision stands.");
              await loadMyProfile();
            };
            acts.appendChild(b);
          });
          line.append(input, acts);
        } else if (d.status === "open") {
          line.appendChild(document.createTextNode(
            "\nYou made the original decision — a second reviewer must resolve this."));
        }
        detail.appendChild(line);
      });
    }
  }
  const saveProfileBtn = $("sbSaveProfile");
  if (saveProfileBtn) saveProfileBtn.onclick = async () => {
    if (!me) return;
    const pseudonym = $("sbPseudonym").value.trim();
    const wallet = $("sbProfileWallet").value.trim();
    const bio = $("sbBio").value.trim();
    const err = P() ? P().validateProfile(pseudonym, wallet, bio) : null;
    if (err) { profSay(err); return; }
    const parsed = P() && P().parseSkills
      ? P().parseSkills($("sbSkills")?.value || "")
      : { skills: [], error: null };
    if (parsed.error) { profSay(parsed.error); return; }
    const publicProfile = $("sbPublicProfile")?.checked === true;
    const emailChat = $("sbEmailChatNotifications")?.checked !== false;
    let { error } = await sb.from("profiles")
      .update({ display_name: pseudonym, wallet_address: wallet || null,
                email_chat_notifications: emailChat })
      .eq("id", me.id);
    if (error && /email_chat_notifications/.test(error.message || "")) {
      ({ error } = await sb.from("profiles")
        .update({ display_name: pseudonym, wallet_address: wallet || null })
        .eq("id", me.id));
    }
    if (error) {
      profSay("Save failed: " + error.message +
        " (run supabase/migration-role-profiles.sql if the wallet column is missing)");
      return;
    }
    // Bio/skills/public opt-in go through the validated RPC; the
    // server sanitizes and rejects over-limit values. All display of
    // these fields elsewhere is textContent, never innerHTML.
    const pub = await sb.rpc("update_my_public_profile", {
      p_bio: bio || null, p_skills: parsed.skills,
      p_public_profile: publicProfile,
    });
    if (pub.error) {
      // Pre-migration fallback: bio alone still saves directly, but
      // skills/public toggle honestly do not.
      const bioSave = await sb.from("profiles")
        .update({ bio: bio || null }).eq("id", me.id);
      me = { ...me, display_name: pseudonym, wallet_address: wallet || null,
             email_chat_notifications: emailChat,
             bio: bioSave.error ? me.bio : (bio || null) };
      paintProfileMenu();
      profSay("Profile saved" + (bioSave.error ? " (bio not saved: " + bioSave.error.message + ")" : "") +
        ". Skills and the public-profile toggle were NOT saved — they need " +
        "supabase/migration-platform-completion.sql live (" + pub.error.message + ").");
      await loadMyProfile();
      return;
    }
    const row = Array.isArray(pub.data) ? pub.data[0] : pub.data;
    me = { ...me, display_name: pseudonym, wallet_address: wallet || null,
           email_chat_notifications: emailChat,
           bio: row ? row.bio : (bio || null),
           skills: row ? row.skills : parsed.skills,
           public_profile: row ? row.public_profile : publicProfile };
    paintProfileMenu();
    profSay("Profile saved." + (publicProfile
      ? " Your bio and skills are now visible in the hall of fame."
      : " Your public profile is off — bio and skills stay private."));
    await loadMyProfile();
  };

  // Connect/disconnect wallet from the profile. Connect only reads
  // the address (eth_requestAccounts) and saves it to the profile —
  // no transaction, no signature. Disconnect clears the saved
  // address and the local top-bar wallet state; it does not sign the
  // account out and cannot revoke the site inside the wallet itself.
  async function saveProfileWallet(wallet) {
    const { error } = await sb.from("profiles")
      .update({ wallet_address: wallet || null }).eq("id", me.id);
    if (error) throw new Error(error.message +
      " (run supabase/migration-role-profiles.sql if the wallet column is missing)");
    me = { ...me, wallet_address: wallet || null };
    const input = $("sbProfileWallet"); if (input) input.value = wallet || "";
  }
  const profileConnectBtn = $("sbProfileConnectWallet");
  if (profileConnectBtn) profileConnectBtn.onclick = async () => {
    if (!me) return;
    if (!window.ethereum) {
      profSay("No injected wallet found. Install MetaMask (or another injected wallet), then reload — or paste your 0x… address above and Save profile.");
      return;
    }
    profileConnectBtn.disabled = true;
    profSay("Waiting for wallet approval… address only, no transaction, no signature.");
    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      const addr = accounts && accounts[0];
      if (!addr || !/^0x[0-9a-fA-F]{40}$/.test(addr)) throw new Error("wallet returned no valid address");
      await saveProfileWallet(addr);
      profSay("Wallet connected and saved to your profile: " + addr);
      await loadMyProfile();
    } catch (e) {
      profSay(e && e.code === 4001
        ? "Wallet connection rejected. Nothing was saved."
        : "Connect wallet failed: " + (e.message || e));
    } finally { profileConnectBtn.disabled = false; }
  };
  const profileDisconnectBtn = $("sbProfileDisconnectWallet");
  if (profileDisconnectBtn) profileDisconnectBtn.onclick = async () => {
    if (!me) return;
    profileDisconnectBtn.disabled = true;
    try {
      await saveProfileWallet(null);
      const disc = $("walletDisconnect");
      if (disc && !disc.hidden) disc.click(); // local top-bar wallet state
      profSay("Wallet disconnected here — saved address removed from your profile. " +
        "Your wallet still lists this site until you revoke it in the wallet. You are still signed in; use Sign out to end the session.");
      await loadMyProfile();
    } catch (e) {
      profSay("Disconnect wallet failed: " + (e.message || e));
    } finally { profileDisconnectBtn.disabled = false; }
  };

  // ---- 2FA (TOTP) via Supabase Auth MFA ------------------------------
  // enroll -> QR/secret shown once -> challenge + verify(code).
  // listFactors/unenroll manage existing factors. This demo does NOT
  // gate sessions on aal2 (that would lock out every existing
  // session); the copy in the profile says so plainly.
  function mfaSay(t) { const el = $("sbMfaStatus"); if (el) el.textContent = t; }
  // copyWithFeedback: (text, doneMsg, sayFn). The template copier
  // below is copyText(text, statusId, ok) — different signature,
  // different name, so neither shadows the other (clean12).
  async function copyWithFeedback(text, doneMsg, sayFn) {
    try {
      await navigator.clipboard.writeText(text);
      sayFn(doneMsg);
    } catch (e) {
      sayFn("Copy failed — select the text and copy it manually.");
    }
  }
  // Long 0x addresses wrap into a 3-line block on mobile. Show
  // 0x1234…abcd everywhere; the full value stays one Copy tap away
  // (detail resources) or in the BscScan link (Owner rows).
  function shortAddr(a) {
    const s = String(a || "");
    return s.length > 13 ? s.slice(0, 6) + "…" + s.slice(-4) : s;
  }
  function clearMfaSetup() {
    pendingMfaFactorId = null;
    const setup = $("sbMfaSetup"); if (setup) setup.hidden = true;
    const secret = $("sbMfaSecret"); if (secret) secret.value = "";
    const code = $("sbMfaCode"); if (code) code.value = "";
    const qr = $("sbMfaQr"); if (qr) { qr.removeAttribute("src"); qr.hidden = true; }
  }
  async function loadMfaFactors() {
    const list = $("sbMfaList");
    if (!list || !me) return;
    if (!sb.auth.mfa) {
      list.textContent = "Two-factor setup is unavailable in this browser build.";
      return;
    }
    const { data, error } = await sb.auth.mfa.listFactors();
    if (error) {
      list.textContent = "Could not load authenticator factors: " + error.message;
      return;
    }
    const factors = (data && data.totp) || [];
    list.textContent = "";
    if (!factors.length) {
      list.appendChild(el("p", "hint small",
        "No authenticator app enrolled yet."));
      return;
    }
    factors.forEach(f => {
      const row = el("div", "sb-admin-row");
      row.appendChild(el("span", null,
        "Authenticator app · " + (f.friendly_name || "TOTP") + " · " +
        (f.status === "verified" ? "verified" : "not verified yet")));
      const acts = el("span", "acts");
      const rm = el("button", null, "Remove"); rm.type = "button";
      rm.onclick = async () => {
        if (!window.confirm(
          "Remove this authenticator factor? You will need to enroll " +
          "again to use two-factor authentication.")) return;
        rm.disabled = true;
        const { error: unErr } = await sb.auth.mfa.unenroll({ factorId: f.id });
        if (unErr) { mfaSay("Remove failed: " + unErr.message); rm.disabled = false; return; }
        if (pendingMfaFactorId === f.id) clearMfaSetup();
        mfaSay("Authenticator factor removed.");
        await loadMfaFactors();
      };
      acts.appendChild(rm);
      row.appendChild(acts);
      list.appendChild(row);
    });
  }
  const mfaEnrollBtn = $("sbMfaEnroll");
  if (mfaEnrollBtn) mfaEnrollBtn.onclick = async () => {
    if (!me) return;
    if (!sb.auth.mfa) { mfaSay("Two-factor setup is unavailable in this browser build."); return; }
    mfaEnrollBtn.disabled = true;
    mfaSay("Creating authenticator enrollment…");
    const { data, error } = await sb.auth.mfa.enroll({
      factorType: "totp", friendlyName: "SealedScope authenticator",
    });
    mfaEnrollBtn.disabled = false;
    if (error) {
      mfaSay("Enrollment failed: " + error.message +
        " (MFA must be enabled in Supabase Dashboard → Authentication → MFA).");
      return;
    }
    pendingMfaFactorId = data.id;
    const qr = $("sbMfaQr");
    const qrCode = data.totp && data.totp.qr_code;
    if (qr && typeof qrCode === "string" &&
        qrCode.startsWith("data:image/svg+xml")) {
      qr.src = qrCode; qr.hidden = false;
    } else if (qr) { qr.removeAttribute("src"); qr.hidden = true; }
    const secret = $("sbMfaSecret");
    if (secret) secret.value = (data.totp && data.totp.secret) || "";
    const setup = $("sbMfaSetup"); if (setup) setup.hidden = false;
    mfaSay("Scan the QR code (or enter the secret), then type the 6-digit code to verify. The secret is shown only now.");
    await loadMfaFactors();
  };
  const mfaCopyBtn = $("sbMfaCopySecret");
  if (mfaCopyBtn) mfaCopyBtn.onclick = () =>
    copyWithFeedback($("sbMfaSecret")?.value || "", "TOTP secret copied.", mfaSay);
  const mfaVerifyBtn = $("sbMfaVerify");
  if (mfaVerifyBtn) mfaVerifyBtn.onclick = async () => {
    if (!pendingMfaFactorId) {
      mfaSay("Start setup first — there is no pending enrollment to verify.");
      return;
    }
    const code = ($("sbMfaCode")?.value || "").trim();
    if (!/^\d{6}$/.test(code)) {
      mfaSay("Enter the 6-digit code from your authenticator app.");
      return;
    }
    mfaVerifyBtn.disabled = true;
    const challenge = await sb.auth.mfa.challenge(
      { factorId: pendingMfaFactorId });
    if (challenge.error) {
      mfaVerifyBtn.disabled = false;
      mfaSay("Verification failed: " + challenge.error.message);
      return;
    }
    const { error } = await sb.auth.mfa.verify({
      factorId: pendingMfaFactorId,
      challengeId: challenge.data.id, code,
    });
    mfaVerifyBtn.disabled = false;
    if (error) {
      mfaSay("Code not accepted: " + error.message +
        " — check the authenticator clock and try the next code.");
      return;
    }
    clearMfaSetup();
    mfaSay("Authenticator verified and enabled for this account. " +
      "Note: this demo does not require the second factor at sign-in yet.");
    await loadMfaFactors();
  };
  const mfaCancelBtn = $("sbMfaCancel");
  if (mfaCancelBtn) mfaCancelBtn.onclick = async () => {
    const factorId = pendingMfaFactorId;
    clearMfaSetup();
    if (factorId && sb.auth.mfa) {
      const { error } = await sb.auth.mfa.unenroll({ factorId });
      mfaSay(error
        ? "Setup cancelled here, but removing the unverified factor failed: " +
          error.message + " — remove it from the list above."
        : "Setup cancelled — the unverified factor was removed.");
    } else mfaSay("Setup cancelled.");
    await loadMfaFactors();
  };

  // ---- API keys + webhooks -------------------------------------------
  // Plaintext key / webhook secret exist only in the create RPC
  // response: shown once in a readonly field, cleared on dismiss or
  // logout, never stored in localStorage.
  function apiSay(t) { const el = $("sbApiKeyStatus"); if (el) el.textContent = t; }
  function webhookSay(t) { const el = $("sbWebhookStatus"); if (el) el.textContent = t; }
  const migrationHint = e =>
    /function|schema cache|404/i.test((e && e.message) || "")
      ? " — run supabase/migration-platform-completion.sql once in the Supabase SQL Editor."
      : "";
  async function loadApiKeys() {
    const list = $("sbApiKeyList");
    if (!list || !me) return;
    const { data, error } = await sb.rpc("list_my_api_keys");
    if (error) {
      list.textContent = "API keys unavailable: " + error.message + migrationHint(error);
      return;
    }
    list.textContent = "";
    if (!data || !data.length) {
      list.appendChild(el("p", "hint small", "No API keys yet."));
      return;
    }
    data.forEach(k => {
      const row = el("div", "sb-admin-row");
      const dead = k.revoked_at || (k.expires_at && new Date(k.expires_at) < new Date());
      row.appendChild(el("span", null,
        k.name + " · " + k.key_prefix + "… · " +
        (Array.isArray(k.scopes) ? k.scopes.join(", ") : "") +
        " · expires " + (k.expires_at ? fmtDate(k.expires_at) : "—") +
        (k.revoked_at ? " · revoked" : dead ? " · expired" : " · active") +
        (k.last_used_at ? " · last used " + fmtDate(k.last_used_at) : " · never used")));
      if (!k.revoked_at) {
        const acts = el("span", "acts");
        const rv = el("button", null, "Revoke"); rv.type = "button";
        rv.onclick = async () => {
          if (!window.confirm("Revoke API key \"" + k.name + "\"? Anything using it stops working immediately.")) return;
          rv.disabled = true;
          const { error: rvErr } = await sb.rpc("revoke_api_key", { p_id: k.id });
          if (rvErr) { apiSay("Revoke failed: " + rvErr.message); rv.disabled = false; return; }
          apiSay("API key revoked.");
          await loadApiKeys();
        };
        acts.appendChild(rv);
        row.appendChild(acts);
      }
      list.appendChild(row);
    });
  }
  const apiCreateBtn = $("sbApiKeyCreate");
  if (apiCreateBtn) apiCreateBtn.onclick = async () => {
    if (!me) return;
    const name = ($("sbApiKeyName")?.value || "").trim();
    if (!name) { apiSay("Give the key a name first."); return; }
    const scopes = [
      ["sbApiScopeProjects", "projects:read"],
      ["sbApiScopeLeaderboard", "leaderboard:read"],
      ["sbApiScopeReports", "reports:read"],
    ].filter(([id]) => $(id)?.checked).map(([, scope]) => scope);
    if (!scopes.length) { apiSay("Pick at least one read scope."); return; }
    const days = Number($("sbApiKeyDays")?.value) || 90;
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      apiSay("Expiry must be 1–365 days."); return;
    }
    apiCreateBtn.disabled = true;
    const { data, error } = await sb.rpc("create_api_key",
      { p_name: name, p_scopes: scopes, p_expires_days: days });
    apiCreateBtn.disabled = false;
    if (error) { apiSay("Create failed: " + error.message + migrationHint(error)); return; }
    const row = Array.isArray(data) ? data[0] : data;
    const plain = $("sbApiKeyPlain"), once = $("sbApiKeyOnce");
    if (plain) plain.value = (row && row.api_key) || "";
    if (once) once.hidden = false;
    apiSay("API key created — copy it now. Only its hash is stored, so it cannot be shown again.");
    await loadApiKeys();
  };
  const apiCopyBtn = $("sbApiKeyCopy");
  if (apiCopyBtn) apiCopyBtn.onclick = () =>
    copyWithFeedback($("sbApiKeyPlain")?.value || "", "API key copied.", apiSay);
  const apiDismissBtn = $("sbApiKeyDismiss");
  if (apiDismissBtn) apiDismissBtn.onclick = () => {
    const plain = $("sbApiKeyPlain"); if (plain) plain.value = "";
    const once = $("sbApiKeyOnce"); if (once) once.hidden = true;
    apiSay("Key hidden. If you did not save it, revoke it and create a new one.");
  };
  async function loadWebhooks() {
    const list = $("sbWebhookList");
    if (!list || !me) return;
    const { data, error } = await sb.rpc("list_my_webhook_subscriptions");
    if (error) {
      list.textContent = "Webhooks unavailable: " + error.message + migrationHint(error);
      return;
    }
    list.textContent = "";
    if (!data || !data.length) {
      list.appendChild(el("p", "hint small",
        me.role === "program"
          ? "No webhooks yet — pick one of your projects above."
          : "No webhooks. Webhooks belong to a project, so only Project Owners can create them."));
      return;
    }
    data.forEach(w => {
      const pr = myProjects.find(p => p.id === w.project_id);
      const row = el("div", "sb-admin-row");
      row.appendChild(el("span", null,
        (pr ? pr.name : "Project") + " · " + w.url + " · " +
        (Array.isArray(w.events) ? w.events.join(", ") : "") +
        (w.is_active ? " · active" : " · deleted")));
      if (w.is_active) {
        const acts = el("span", "acts");
        const del = el("button", null, "Delete"); del.type = "button";
        del.onclick = async () => {
          if (!window.confirm("Delete this webhook? Deliveries to " + w.url + " stop immediately.")) return;
          del.disabled = true;
          const { error: delErr } = await sb.rpc(
            "delete_webhook_subscription", { p_id: w.id });
          if (delErr) { webhookSay("Delete failed: " + delErr.message); del.disabled = false; return; }
          webhookSay("Webhook deleted.");
          await loadWebhooks();
        };
        acts.appendChild(del);
        row.appendChild(acts);
      }
      list.appendChild(row);
    });
  }
  const webhookCreateBtn = $("sbWebhookCreate");
  if (webhookCreateBtn) webhookCreateBtn.onclick = async () => {
    if (!me) return;
    const pid = $("sbWebhookProject")?.value;
    if (!pid) {
      webhookSay(me.role === "program"
        ? "Pick one of your projects first."
        : "Webhooks belong to a project — only its Project Owner can create them.");
      return;
    }
    const url = ($("sbWebhookUrl")?.value || "").trim();
    if (!/^https:\/\/\S+$/.test(url)) {
      webhookSay("Webhook URL must be an https URL."); return;
    }
    const events = [
      ["sbWebhookEvSubmitted", "report_submitted"],
      ["sbWebhookEvStatus", "report_status_changed"],
      ["sbWebhookEvMessage", "message"],
    ].filter(([id]) => $(id)?.checked).map(([, ev]) => ev);
    if (!events.length) { webhookSay("Pick at least one event."); return; }
    webhookCreateBtn.disabled = true;
    const { data, error } = await sb.rpc("create_webhook_subscription",
      { p_project_id: pid, p_url: url, p_events: events });
    webhookCreateBtn.disabled = false;
    if (error) { webhookSay("Create failed: " + error.message + migrationHint(error)); return; }
    const row = Array.isArray(data) ? data[0] : data;
    const secret = $("sbWebhookSecret"), once = $("sbWebhookOnce");
    if (secret) secret.value = (row && row.secret) || "";
    if (once) once.hidden = false;
    webhookSay("Webhook created — copy the signing secret now; it is never shown again. Verify deliveries with the x-sealedscope-signature header.");
    await loadWebhooks();
  };
  const webhookCopyBtn = $("sbWebhookCopy");
  if (webhookCopyBtn) webhookCopyBtn.onclick = () =>
    copyWithFeedback($("sbWebhookSecret")?.value || "", "Webhook secret copied.", webhookSay);
  const webhookDismissBtn = $("sbWebhookDismiss");
  if (webhookDismissBtn) webhookDismissBtn.onclick = () => {
    const secret = $("sbWebhookSecret"); if (secret) secret.value = "";
    const once = $("sbWebhookOnce"); if (once) once.hidden = true;
    webhookSay("Secret hidden. If you did not save it, delete the webhook and create a new one.");
  };

  // Approve/reject/claim web sync goes through the server-side tx
  // verifier Edge Function. There is deliberately NO client fallback:
  // if verification is unavailable or the tx does not check out, web
  // status does not move and no reputation points are minted. The
  // on-chain tx remains the truth and sync can be retried safely
  // (the verifier + apply RPC are idempotent per report/action/tx).
  async function verifyVaultTransition(action, txHash, reason) {
    const expected = ["submitted", "triaging", "needs_info", "approved",
      "retesting", "resolved"].includes(activeReportRow?.status)
      ? activeReportRow.status : null;
    for (let attempt = 0; attempt < 12; attempt++) {
      const { data, error } = await sb.functions.invoke(
        "verify-vault-transition", {
          body: {
            report_id: activeReportRow.id, action,
            tx_hash: txHash || null, reason: reason || "",
            expected_status: expected,
          },
        });
      if (!error && data?.ok) return { ok: true, via: "verified", data };
      let code = data?.code || "", message = data?.error || error?.message || "";
      if (error?.context && typeof error.context.json === "function") {
        try {
          const body = await error.context.clone().json();
          code = body?.code || code;
          message = body?.error || message;
        } catch (e) { /* non-JSON error body */ }
      }
      if (code === "pending_confirmation" || code === "tx_not_found") {
        ocSay("Tx sent — waiting for server-side verification on BSC testnet…");
        await new Promise(r => setTimeout(r, 3000));
        continue;
      }
      return { ok: false, error: new Error(
        message || "tx verification failed — web status was not changed") };
    }
    return { ok: false, error: new Error(
      "tx verification still pending — press the same button again to retry sync; no second on-chain action is needed") };
  }
  async function syncDecision(status, txHash, reason) {
    return verifyVaultTransition(
      status === "approved" ? "approve" : "reject", txHash, reason);
  }
  const disputeBtn = $("sbFileDispute");
  if (disputeBtn) disputeBtn.onclick = async () => {
    const sayD = t => { const el = $("sbDisputeStatus"); if (el) el.textContent = t; };
    if (!activeReportRow) { sayD("Pick a report first."); return; }
    if (P() && !P().disputeEligible(activeReportRow.status, false)) {
      sayD("Disputes open after an approve/reject/duplicate decision on the selected report.");
      return;
    }
    const reason = $("sbDisputeReason").value.trim();
    if (reason.length < 10) { sayD("Appeal reason needs at least 10 characters — bring new evidence."); return; }
    const { error } = await sb.from("report_disputes").insert({
      report_id: activeReportRow.id, researcher_id: me.id, reason,
    });
    if (error) {
      sayD("Dispute failed: " + error.message +
        " (one appeal per report; run supabase/migration-role-profiles.sql if the table is missing)");
      return;
    }
    $("sbDisputeReason").value = "";
    sayD("Dispute filed. A second reviewer (not the original decider) will resolve it.");
  };

  // Auditor grant profile: public disclosure lookup by wallet.
  const audProfileBtn = $("audProfileBtn");
  if (audProfileBtn) audProfileBtn.onclick = async () => {
    const out = $("audProfileResult"); if (!out) return;
    const wallet = $("audProfileWallet").value.trim();
    out.textContent = "";
    if (P() && !P().isWallet(wallet)) {
      out.appendChild(profileLine([["Enter a valid auditor wallet (0x…).", false]]));
      return;
    }
    const { data, error } = await sb.rpc("auditor_profile", { p_wallet: wallet });
    if (error) {
      out.appendChild(profileLine([[
        "Auditor profile unavailable: " + error.message +
        " (run supabase/migration-role-profiles.sql once)", false]]));
      return;
    }
    out.appendChild(profileLine([
      ["Auditor ", false], [shortAddr(data.wallet), true],
      [`\nGrant scope: ${data.grant_scope} · ACL permanent: ${data.acl_permanent ? "yes" : "no"}\n${data.consent}`, false]]));
    const projects = data.projects || [];
    if (!projects.length)
      out.appendChild(profileLine([["No active project has disclosed this wallet as auditor.", false]]));
    projects.forEach(p =>
      out.appendChild(profileLine([
        [p.name, true],
        [` · ${p.status} · /${p.slug} · caps ${capsText(p.tier_caps)} · vault ${p.vault_address ? shortAddr(p.vault_address) : "not deployed yet"}`, false]])));
  };

  // Project Owner manages Triagers. The RPCs re-check on the server that the
  // caller is an approved Project Owner and the target is a pending Triager
  // request — hiding this panel is presentation, not the guard.
  // Governance RPCs require owning a project (platform-completion);
  // that refusal is NOT a missing migration — label it honestly.
  const governanceMsg = (error, what) => {
    const m = (error && error.message) || "";
    if (/with a project/i.test(m))
      return "Create your first project to unlock " + what +
        " — role approvals open once you own a project (anti-Sybil guard).";
    if (/function|schema cache|404|does not exist/i.test(m))
      return what + " unavailable — run supabase/migration-platform-completion.sql once in the Supabase SQL Editor.";
    return what + " failed: " + m;
  };
  async function loadAdmins() {
    const pendEl = $("sbPendingAdmins"), curEl = $("sbCurrentAdmins");
    if (!pendEl || !curEl) return;
    const [pend, cur] = await Promise.all([
      sb.rpc("list_pending_admin_requests"),
      sb.rpc("list_admins"),
    ]);
    pendEl.textContent = "";
    if (pend.error) pendEl.textContent = governanceMsg(pend.error, "Triager requests");
    else if (!pend.data.length) pendEl.textContent = "No pending Triager requests.";
    (pend.error ? [] : pend.data).forEach(r => {
      const row = document.createElement("div");
      row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `⏳ ${personLabel(r, "Triager candidate")} · requested ${fmtDate(r.role_requested_at)}` +
        (r.expired ? " · expired — reject and ask them to re-request" : "");
      const acts = document.createElement("span");
      acts.className = "acts";
      const ok = document.createElement("button");
      ok.type = "button"; ok.textContent = "Approve";
      ok.disabled = !!r.expired;
      ok.onclick = () => decideAdmin("approve_admin_request", r, "Triager approved: ", ok, no);
      const no = document.createElement("button");
      no.type = "button"; no.textContent = "Reject";
      no.onclick = () => decideAdmin("reject_admin_request", r, "Triager request rejected: ", ok, no);
      acts.append(ok, no);
      row.append(label, acts);
      pendEl.appendChild(row);
    });
    curEl.textContent = "";
    if (cur.error) curEl.textContent = governanceMsg(cur.error, "Triager list");
    else if (!cur.data.length) curEl.textContent = "No approved Triagers assigned to your projects yet.";
    (cur.error ? [] : cur.data).forEach(r => {
      const row = document.createElement("div");
      row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `${personLabel(r, "Triager")} · Triager`;
      const acts = document.createElement("span");
      acts.className = "acts";
      const rv = document.createElement("button");
      rv.type = "button"; rv.textContent = "Revoke";
      rv.onclick = () => decideAdmin("revoke_admin", r, "Triager revoked: ", rv);
      acts.appendChild(rv);
      row.append(label, acts);
      curEl.appendChild(row);
    });
    adminsList = cur.error ? [] : cur.data;
    await loadPendingPrograms();
  }

  async function decideAdmin(fn, r, doneMsg, ...btns) {
    btns.forEach(b => { if (b) b.disabled = true; }); // one request, never double-fire
    const { error } = await sb.rpc(fn, { target: r.id });
    if (error) { btns.forEach(b => { if (b) b.disabled = false; });
      say("Triager decision failed: " + error.message); return; }
    say(doneMsg + personLabel(r, "Triager") + " (audit-logged).");
    await loadAdmins();
  }

  // Project Owner requests: an approved Owner decides pending
  // program requests (never their own). RPCs re-check role +
  // exact transition server-side and audit-log to role_audit;
  // hiding this list is presentation, not the guard.
  function el2Note() {
    const p = document.createElement("p"); p.className = "hint small";
    p.textContent = "Heads up: accounts hold one role today — approving a Hunter as Project Owner replaces their Hunter role until multi-role membership ships (backend).";
    return p;
  }
  async function loadPendingPrograms() {
    const el = $("sbPendingPrograms");
    if (!el) return;
    const { data, error } = await sb.rpc("list_pending_program_requests");
    if (error) {
      el.textContent = governanceMsg(error, "Project Owner requests");
      return;
    }
    el.textContent = "";
    if (!data.length) { el.textContent = "No pending Project Owner requests."; return; }
    el.appendChild(el2Note());
    data.forEach(r => {
      const row = document.createElement("div");
      row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `⏳ ${personLabel(r, "Project Owner candidate")} · requested ${fmtDate(r.role_requested_at)}`;
      const acts = document.createElement("span");
      acts.className = "acts";
      const ok = document.createElement("button");
      ok.type = "button"; ok.textContent = "Approve Owner";
      ok.onclick = () => decideProgram("approve_program_request", r, "Project Owner approved: ", ok, no);
      const no = document.createElement("button");
      no.type = "button"; no.textContent = "Reject";
      no.onclick = () => decideProgram("reject_program_request", r, "Project Owner request rejected: ", ok, no);
      acts.append(ok, no);
      row.append(label, acts);
      el.appendChild(row);
    });
  }

  async function decideProgram(fn, r, doneMsg, ...btns) {
    btns.forEach(b => { if (b) b.disabled = true; }); // one request, never double-fire
    const { error } = await sb.rpc(fn, { target: r.id });
    if (error) { btns.forEach(b => { if (b) b.disabled = false; });
      say("Project Owner decision failed: " + error.message); return; }
    say(doneMsg + personLabel(r, "Project Owner") + " (audit-logged).");
    await loadPendingPrograms();
  }


  // Public directory: RLS exposes only ACTIVE projects' public fields to
  // anon. Reports/chat/ask have no anon grant and stay private.
  const capsText = c => (Array.isArray(c) ? c : [0,100,500,2000,10000]).map((n,i)=>["Reject","Low","Medium","High","Critical"][i]+" "+fmtNum(n)).join(" / ");
  // Raw caps for the edit form input — thousands separators would
  // break the comma-split parser, so display and input stay apart.
  const capsInputText = c => Array.isArray(c) ? c.join(",") : "0,100,500,2000,10000";
  const initials = name => String(name || "?").trim().split(/\s+/).slice(0,2).map(w => w[0]).join("").toUpperCase() || "?";
  const DASH = () => window.SealedScopeDashboard;
  const subsOpen = pr => DASH() ? DASH().submissionsOpen(pr)
    : !!pr && pr.status === "active" && pr.submissions_open !== false;
  const isPriv = pr => !!pr && pr.visibility === "private";
  const maxCap = pr => Array.isArray(pr.tier_caps) && pr.tier_caps.length ? Math.max(...pr.tier_caps) : 10000;
  function el(tag, cls, text) { const n=document.createElement(tag); if(cls)n.className=cls; if(text!=null)n.textContent=text; return n; }
  // Empty state with a next step — never a dead-end sentence.
  function emptyCta(text) {
    const box=el("div","empty-state");
    box.appendChild(el("p",null,text));
    const row=el("div","btn-row empty-cta-row");
    const browse=el("a","dash-cta empty-cta empty-cta-primary","Browse opportunities →");
    browse.href="#/projects"; row.appendChild(browse);
    if(!me){
      const create=el("a","dash-cta empty-cta empty-cta-secondary","Create account");
      create.href="#/signup"; row.appendChild(create);
    }
    box.appendChild(row);
    return box;
  }
  // Leaderboard empty is a next-step card, not a void: how ranking
  // works (real rules) + the two actions that can change it.
  function leaderboardEmpty(text) {
    // One honest empty line + one primary CTA. No placeholder
    // ranks, no repeated points explainer (the subhead carries it).
    const box=emptyCta(text);
    box.classList.add("lb-empty");
    return box;
  }
  // Status pill: one glanceable lifecycle state per row, like every
  // bounty inbox. Tone only — tier/ask stay sealed, never rendered.
  function statusPill(status) {
    const D = window.SealedScopeDashboard;
    const tone = D && D.statusTone ? D.statusTone(status) : "dead";
    return el("span", "pill pill-" + tone, D ? D.statusLabel(status) : String(status || "—"));
  }
  // Structured inbox row: title + project left, pill + meta right.
  function reportRow(main, sub, status, meta, workflow, flags) {
    const left = el("span", "row-main");
    const head = el("span", "row-head");
    head.appendChild(el("b", "row-title", main));
    if (status) head.appendChild(statusPill(status));
    left.appendChild(head);
    if (sub) left.appendChild(el("small", "row-sub", sub));
    if (flags && flags.length) {
      const chips = el("span", "row-flags");
      flags.forEach(f => chips.appendChild(el("span", "badge row-flag", f)));
      left.appendChild(chips);
    }
    if (workflow) {
      // "Next: X · Who: Y · Deadline: Z" -> two quiet lines,
      // never a dot-soup paragraph.
      const parts = String(workflow).split(" · ");
      const next = parts.find(p => p.indexOf("Next: ") === 0);
      const rest = parts.filter(p => p.indexOf("Next: ") !== 0)
        .map(p => p.replace(/^(Who|Deadline): /, ""));
      if (next) left.appendChild(el("small", "row-next", next.slice(6)));
      if (rest.length) left.appendChild(el("small", "row-meta-line", rest.join(" · ")));
    }
    const frag = document.createDocumentFragment();
    frag.appendChild(left);
    if (meta) {
      const right = el("span", "row-side");
      right.appendChild(el("small", "row-meta", meta));
      frag.appendChild(right);
    }
    return frag;
  }
  function projectAvatar(pr, cls) {
    const a=el("span","project-avatar"+(cls?" "+cls:""));
    a.setAttribute("aria-hidden","true");
    let hash=0; const name=String(pr&&pr.name||"");
    for(let i=0;i<name.length;i++) hash=(hash*31+name.charCodeAt(i))>>>0;
    const hue=[168,174,160,180][hash%4];
    a.style.background="hsl("+hue+" 28% 24%)";
    a.innerHTML='<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M10 16v-3a3 3 0 0 1 3-3h3M32 10h3a3 3 0 0 1 3 3v3M38 32v3a3 3 0 0 1-3 3h-3M16 38h-3a3 3 0 0 1-3-3v-3" fill="none" stroke="hsl('+hue+' 45% 78%)" stroke-width="2.6" stroke-linecap="round"/><rect x="14" y="17" width="20" height="14" rx="2.5" fill="none" stroke="#e8eef5" stroke-width="2.6"/><path d="M15.5 19.5 24 26l8.5-6.5" fill="none" stroke="hsl('+hue+' 45% 72%)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="24" cy="26" r="2.2" fill="hsl('+hue+' 45% 72%)"/></svg>';
    return a;
  }
  function projectChatSay(t) {
    const el = $("sbProjectChatStatus"); if (el) el.textContent = t || "";
  }
  function clearProjectChat() {
    projectChatSeq++;
    activeProjectChat = null;
    if (projectChatChannel) { sb.removeChannel(projectChatChannel); projectChatChannel = null; }
    const thread = $("sbProjectThread"); if (thread) thread.textContent = "";
    const input = $("sbProjectChatInput"); if (input) input.value = "";
    projectChatSay("");
    const chat = $("sbProjectChat"), home = $("sbProjectChatHome");
    if (chat && home) { chat.hidden = true; home.appendChild(chat); }
  }
  function appendProjectMessage(m, project) {
    const thread = $("sbProjectThread");
    if (!thread || thread.querySelector(`[data-pmid="${m.id}"]`)) return;
    const div = document.createElement("div");
    div.className = "msg" + (me && m.sender_id === me.id ? " mine" : "");
    div.dataset.pmid = m.id;
    const who = document.createElement("span");
    who.className = "who";
    const role = roleLabel[m.sender_role] || m.sender_role || "Member";
    who.textContent = (m.sender_name || "Member") + " · " + role + " · " +
      fmtDateTime(m.created_at);
    div.appendChild(who);
    div.appendChild(document.createTextNode(m.body || ""));
    const canDelete = me && (m.sender_id === me.id || me.id === project.owner_id ||
      (me.role === "admin" && myAssignedProjects.has(project.id)));
    if (canDelete) {
      const del = document.createElement("button");
      del.type = "button"; del.className = "msg-delete"; del.textContent = "Delete";
      del.setAttribute("aria-label", "Delete this project chat message");
      del.onclick = async () => {
        del.disabled = true;
        const { data: removed, error } = await sb.from("project_messages")
          .delete().eq("id", m.id).select("id");
        if (error || !removed || !removed.length) {
          del.disabled = false;
          projectChatSay("Delete failed: " + (error ? error.message : "not allowed for this message"));
          return;
        }
        div.remove();
      };
      div.appendChild(del);
    }
    thread.appendChild(div);
    thread.scrollTop = thread.scrollHeight;
  }
  async function loadProjectChat(project, uid, seq) {
    const thread = $("sbProjectThread");
    if (!thread) return;
    thread.textContent = "";
    projectChatSay("Loading project chat…");
    const { data, error } = await sb.from("project_messages")
      .select("id,project_id,sender_id,sender_name,sender_role,body,created_at")
      .eq("project_id", project.id)
      .order("created_at", { ascending: false })
      .limit(100);
    if (seq !== projectChatSeq || !me || me.id !== uid ||
        !activeProjectChat || activeProjectChat.id !== project.id) return;
    if (error) {
      projectChatSay("Project chat unavailable — run supabase/migration-project-chat-email.sql once. (" + error.message + ")");
      return;
    }
    projectChatSay(data.length >= 100 ? "Showing the latest 100 messages." : "");
    data.slice().reverse().forEach(m => appendProjectMessage(m, project));
    if (!data.length) thread.textContent = "No messages yet. Ask the first scope question.";
  }
  function openProjectChat(project) {
    if (!me || !project) return;
    if (projectChatChannel) { sb.removeChannel(projectChatChannel); projectChatChannel = null; }
    activeProjectChat = project;
    const uid = me.id, seq = ++projectChatSeq;
    if (me.role === "admin") {
      sb.from("project_admins").select("project_id").eq("admin_id", uid)
        .then(({ data }) => {
          if (seq !== projectChatSeq || !me || me.id !== uid) return;
          myAssignedProjects = new Set((data || []).map(r => r.project_id));
          loadProjectChat(project, uid, seq);
        });
    } else {
      loadProjectChat(project, uid, seq);
    }
    projectChatChannel = sb.channel("project-chat-" + project.id + "-" + uid)
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "project_messages",
          filter: "project_id=eq." + project.id },
        payload => {
          if (seq !== projectChatSeq || !me || me.id !== uid) return;
          const thread = $("sbProjectThread");
          if (thread && thread.textContent.startsWith("No messages yet")) thread.textContent = "";
          appendProjectMessage(payload.new, project);
        })
      .on("postgres_changes",
        { event: "DELETE", schema: "public", table: "project_messages",
          filter: "project_id=eq." + project.id },
        payload => {
          if (seq !== projectChatSeq || !me || me.id !== uid) return;
          const node = document.querySelector(`[data-pmid="${payload.old.id}"]`);
          if (node) node.remove();
        })
      .subscribe();
  }
  function hideProjectDetail() {
    if(document.body) delete document.body.dataset.detail;
    clearProjectChat();
    const d=$("sbProjectDetail"), feed=$("sbProjectFeed");
    const form=$("sbNewReport"), home=$("sbSubmitHome");
    if(form&&home){form.hidden=true;home.appendChild(form);}
    if(d){d.hidden=true;d.textContent="";}
    if(feed)feed.hidden=false;
    // Hero goes back to the directory heading.
    if(window.SealedScopePages?.setHeading)
      window.SealedScopePages.setHeading("Opportunities.",
        "Browse open projects first — scope, caps and rules are public, reports and amounts stay sealed.",
        "Opportunities — SealedScope");
  }
  function detailSection(title, text) {
    if(!text) return null;
    const sec=el("section","project-detail-section");
    sec.append(el("h3",null,title), el("p",null,text));
    return sec;
  }
  function showProjectDetail(pr) {
    const d=$("sbProjectDetail"); if(!d)return;
    const feed=$("sbProjectFeed");
    if(feed)feed.hidden=true;
    // Park the submit form before wiping the detail, or it is lost.
    const parkForm=$("sbNewReport"), parkHome=$("sbSubmitHome");
    if(parkForm&&parkHome)parkHome.appendChild(parkForm);
    const parkChat=$("sbProjectChat"), parkChatHome=$("sbProjectChatHome");
    if(parkChat&&parkChatHome){parkChat.hidden=true;parkChatHome.appendChild(parkChat);}
    const chatInput=$("sbProjectChatInput"); if(chatInput)chatInput.value="";
    const chatThread=$("sbProjectThread"); if(chatThread)chatThread.textContent="";
    d.hidden=false; d.textContent="";
    const back=el("a","project-back","← All opportunities"); back.href="#/projects";
    // The hero heading + browser title carry the project name —
    // no second identical heading inside the detail card.
    if(window.SealedScopePages?.setHeading)
      window.SealedScopePages.setHeading(pr.name,
        "Testnet program · sealed payout · blind triage",
        pr.name+" — SealedScope");
    if(document.body) document.body.dataset.detail="1";
    const head=el("div","project-detail-head");
    const titleWrap=el("div");
    titleWrap.append(
      el("p","project-meta","/"+(pr.slug||"project")+
        (isPriv(pr)?" · private, invite-only":"")+
        (pr.status==="active"&&!subsOpen(pr)?" · submissions paused":"")));
    head.append(projectAvatar(pr,"large"),titleWrap);
    d.append(back,head);
    const watchBtn=el("button","chip watch-btn",isWatching(pr)?"Watching — tap to unwatch":"Watch this project");
    watchBtn.setAttribute("aria-pressed",isWatching(pr)?"true":"false");
    watchBtn.type="button";
    const watchMsg=el("p","hint small",watchNoteText);
    watchBtn.onclick=async()=>{watchBtn.disabled=true;
      const on=await toggleWatch(pr);
      watchBtn.disabled=false;
      if(on!==null){watchBtn.textContent=on?"Watching — tap to unwatch":"Watch this project";
        watchBtn.setAttribute("aria-pressed",on?"true":"false");}
      watchMsg.textContent=watchNoteText;};
    d.append(watchBtn,watchMsg);
    // Two columns on desktop (Immunefi/Cantina program page): content
    // left, sticky summary right. Mobile stacks; the sticky CTA bar
    // sits in flow at the end so it never covers the submit form.
    const layout=el("div","project-layout");
    const main=el("div","project-main");
    const aside=el("aside","project-aside");
    aside.setAttribute("aria-label","Project summary");
    layout.append(main,aside); d.appendChild(layout);
    const badgeRow=el("div","badge-row");
    (window.SealedScopeDashboard?window.SealedScopeDashboard.projectBadges(pr):[])
      .filter(b=>b!=="Open"&&b!=="Sealed payout")
      .forEach(b=>badgeRow.appendChild(el("span","badge",b)));
    // Project detail tabs (Immunefi/Cantina pattern): Scope / Rewards /
    // Rules / Chat / Submit. Presentation only — RLS/server still gate
    // chat + submit; hidden panels never grant access.
    const TAB_DEFS=[["information","Info"],["scope","Scope"],
      ["rewards","Rewards"],["rules","Rules"],["chat","Chat"],["submit","Submit"]];
    const tabBar=el("div","project-tabs"); tabBar.setAttribute("role","tablist");
    tabBar.setAttribute("aria-label","Project sections");
    const panels={}; const tabBtns={};
    function activateTab(key,focus){
      d.dataset.activeTab=key;
      TAB_DEFS.forEach(([k])=>{
        const on=k===key;
        panels[k].hidden=!on;
        tabBtns[k].classList.toggle("on",on);
        tabBtns[k].setAttribute("aria-selected",on?"true":"false");
        tabBtns[k].tabIndex=on?0:-1;
      });
      if(focus) tabBtns[key].focus();
    }
    TAB_DEFS.forEach(([key,label])=>{
      const b=el("button","project-tab",label); b.type="button";
      b.setAttribute("role","tab"); b.id="project-tab-"+key;
      b.setAttribute("aria-controls","project-panel-"+key);
      b.onclick=()=>activateTab(key);
      b.onkeydown=e=>{
        const idx=TAB_DEFS.findIndex(([k])=>k===key);
        if(e.key==="ArrowRight") activateTab(TAB_DEFS[(idx+1)%TAB_DEFS.length][0],true);
        if(e.key==="ArrowLeft") activateTab(TAB_DEFS[(idx+TAB_DEFS.length-1)%TAB_DEFS.length][0],true);
      };
      tabBtns[key]=b; tabBar.appendChild(b);
      const panel=el("section","project-tab-panel");
      panel.id="project-panel-"+key; panel.setAttribute("role","tabpanel");
      panel.setAttribute("aria-labelledby","project-tab-"+key);
      panels[key]=panel;
    });
    main.appendChild(tabBar);
    TAB_DEFS.forEach(([k])=>main.appendChild(panels[k]));
    // Information: description, badges, readiness, trust timeline.
    if(pr.description) panels.information.appendChild(el("p","project-description",pr.description));
    if(badgeRow.childNodes.length) panels.information.appendChild(badgeRow);
    {
      const F=window.SealedScopeFeatures;
      if(F&&F.healthScore){
        const h=F.healthScore(pr);
        const box=el("div","health-box");
        box.append(el("h3",null,"Project health — "+h.score+"/100 · "+h.band));
        const bar=el("span","feat-meter health-meter");
        const fill=el("span","feat-meter-fill");
        fill.style.width=h.score+"%"; bar.appendChild(fill);
        box.append(bar,el("p","hint small",
          "Weighted from public facts only. No report counts, no amounts."+
          (h.missing.length?" Missing: "+h.missing.join(", ")+".":"")));
        const missing=h.checks.filter(c=>c.known===false||c.points<c.max);
        const passed=h.checks.length-missing.length;
        box.appendChild(el("p","hint small",passed+" of "+h.checks.length+
          " public checks present"+(missing.length?" — missing below.":".")));
        if(missing.length){
          const ul=el("ul","health-list");
          missing.forEach(c=>{
            const li=el("li","miss");
            li.append(el("span",null,c.label),
              el("b",null,c.known===false?"not loaded":c.points+"/"+c.max));
            ul.appendChild(li);});
          box.appendChild(ul);
        }
        panels.information.appendChild(box);
      }
    }
    // Scope: target table (in/out) + published text as the rule.
    {
      const D=window.SealedScopeDashboard;
      const targets=D&&D.scopeTargets?D.scopeTargets(pr.scope,pr.out_of_scope):[];
      if(targets.length){
        panels.scope.appendChild(el("h3",null,"Scope targets"));
        // In and Out are separate cards — an Out target must never
        // read as part of the testable list.
        [["in","In scope — you may test these"],
         ["out","Out of scope — do not test"]].forEach(([kind,label])=>{
          const rows=targets.filter(t=>t.kind===kind);
          if(!rows.length) return;
          const group=el("div","scope-group scope-group-"+kind);
          group.appendChild(el("h4","scope-group-title",label));
          const tbl=el("div","scope-table scope-table-"+kind);
          tbl.setAttribute("role","table");
          tbl.setAttribute("aria-label",label);
          rows.forEach(t=>{
            const r=el("div","scope-row scope-"+kind);
            r.appendChild(el("span","scope-target",t.target));
            if(t.type) r.appendChild(el("span","scope-type",t.type));
            r.appendChild(el("span","badge scope-pill scope-pill-"+kind,
                kind==="in"?"In scope":"Out of scope"));
            tbl.appendChild(r);
          });
          group.appendChild(tbl);
          panels.scope.appendChild(group);
        });
        panels.scope.appendChild(el("p","hint small","Parsed from the Owner's published scope text for readability — the text below is the rule. If a target is not listed in scope, do not test it."));
      }
    }
    {
      const fold=el("details","fold");
      fold.appendChild(el("summary",null,"Published scope text (the rule)"));
      [detailSection("Scope",pr.scope),detailSection("Out of scope",pr.out_of_scope)]
       .forEach(sec=>{if(sec)fold.appendChild(sec);});
      if(fold.childNodes.length>1) panels.scope.appendChild(fold);
    }
    if(!panels.scope.childNodes.length)
      panels.scope.appendChild(el("p","hint","Scope not disclosed yet — do not test anything until the Project Owner publishes it."));
    // Resources: safe harbor, disclosure, vault, auditor, links.
    [detailSection("Safe harbor",pr.safe_harbor),detailSection("Disclosure policy",pr.disclosure_policy)]
     .forEach(sec=>{if(sec)panels.information.appendChild(sec);});
    {
      const res=el("div","project-facts");
      // Address facts: truncated mono + Copy (full address on the
      // clipboard / BscScan link), never a wrapped 42-char block.
      const addrFact=(label,addr,note,empty)=>{
        const f=el("div","project-fact");
        f.appendChild(el("span",null,label));
        if(!addr){ f.appendChild(el("b",null,empty)); return f; }
        const row=el("div","addr-row");
        const b=el("b","addr-trunc",shortAddr(addr));
        b.title=addr; b.setAttribute("aria-label",label+" address "+addr);
        const copy=el("button","chip addr-copy","Copy");
        copy.type="button";
        copy.setAttribute("aria-label","Copy full "+label.toLowerCase()+" address");
        copy.onclick=()=>copyWithFeedback(addr,"Copied.",msg=>{
          copy.textContent=/failed/i.test(msg)?"Copy failed":"Copied";
          setTimeout(()=>{copy.textContent="Copy";},1600);
        });
        row.append(b,copy); f.append(row,el("small","addr-note",note));
        return f;
      };
      res.append(
        addrFact("Vault",pr.vault_address,"BSC testnet","Not deployed yet"),
        addrFact("Auditor",pr.auditor_address,"Receipt-only decrypt","No auditor disclosed"));
      { const f=el("div","project-fact");
        f.append(el("span",null,"Network"),
          el("b",null,"BSC testnet · mock token · not audited"));
        res.appendChild(f); }
      panels.information.append(el("h3",null,"Program resources"),res);
      if(pr.vault_address){
        const a=el("a",null,"Vault on BscScan ↗");
        a.href="https://testnet.bscscan.com/address/"+pr.vault_address;
        a.target="_blank"; a.rel="noopener";
        panels.information.appendChild(a);
      }
    }
    // Rewards: public caps + sealed visual (caps only, never an ask).
    panels.rewards.append(el("h3",null,"Reward caps (public ceilings)"),
      el("p","hint","Payout is the smaller of the sealed ask and the tier cap, paid once. The Triager assigns the tier blind — asking above the cap does not raise the payout."));
    const rewardTable=el("div","tier-table");
    ["Low","Medium","High","Critical"].forEach((name,i)=>{
      const cap=Array.isArray(pr.tier_caps)?pr.tier_caps[i+1]:null;
      if(cap==null) return;
      const r=el("div","tier-row"); r.append(el("span",null,name),el("b",null,"≤ "+fmtNum(cap)+" mock cUSDT"));
      rewardTable.appendChild(r);
    });
    panels.rewards.appendChild(rewardTable);
    [detailSection("Duplicate rule","First valid report of the same root cause wins. Renaming a duplicate does not hide it."),
     detailSection("Appeal","One appeal with new evidence; a second reviewer resolves it.")]
     .forEach(sec=>{if(sec)panels.rules.appendChild(sec);});
    {
      const proc=el("div","process-timeline");
      proc.appendChild(el("h3",null,"Triage & disclosure process"));
      const steps=[
        ["Submit sealed","Report + proof in scope; severity + ask sealed on-chain. Duplicate check: first valid root cause wins."],
        ["Triaging","Assigned Triager reviews impact/proof within the SLA; needs-info pauses the clock."],
        ["Blind decision","Tier assigned without seeing ask/severity, written reason required."],
        ["Claim once","Hunter claims min(ask, cap) from their wallet; receipt decryptable by Hunter + granted Auditor only."],
        ["Dispute / mediation","One appeal with new evidence; second reviewer (not the decider) resolves, claim frozen in web state meanwhile."],
        ["Disclosure","Per this project's disclosure policy; reports are never published by default."]];
      const ol=el("ol","process-steps");
      steps.forEach(([t,b])=>{const li=el("li");li.append(el("b",null,t),el("span",null," — "+b));ol.appendChild(li);});
      proc.appendChild(ol); panels.rules.appendChild(proc);
    }
    // Detail dedupe (screenshot QA): health lives once in Info,
    // scope once in Scope, process once in Rules. No scope-map /
    // gauge / trust / matrix repeats here — How it works carries
    // the concept panels.
    activateTab("information");
    // Sticky summary: status + SLA + honest checklist. Cap numbers
    // live in the Rewards tab only — never repeated here.
    aside.append(el("span","aside-label","Project summary"));
    const facts=el("div","project-facts aside-facts");
    [["Status",subsOpen(pr)?"Open for reports":"Submissions paused"],
     ["Triage SLA",pr.sla_days?pr.sla_days+" days":"—"],
     ["Payout","Sealed · paid once"]]
     .forEach(([k,v])=>{const f=el("div","project-fact"+(k==="Payout"?" project-fact-wide":""));f.append(el("span",null,k),el("b",null,v));facts.appendChild(f);});
    aside.appendChild(facts);
    const check=el("div","submit-checklist");
    check.appendChild(el("h3",null,"Before you submit — checklist"));
    const Dchk=window.SealedScopeDashboard;
    const items=Dchk&&Dchk.SUBMIT_CHECKLIST?Dchk.SUBMIT_CHECKLIST:[];
    const chkKey="sealedscope.checklist."+(pr.slug||pr.id);
    let chkState=[];
    try{chkState=JSON.parse(window.localStorage.getItem(chkKey)||"[]");}catch(e){}
    const chkBoxes=[];
    items.forEach((t,i)=>{
      const lab=el("label","check-row");
      const cb=document.createElement("input"); cb.type="checkbox";
      cb.checked=!!chkState[i]; cb.setAttribute("aria-label",t);
      lab.append(cb,el("span",null,t)); check.appendChild(lab); chkBoxes.push(cb);
    });
    const chkProg=el("p","hint small",""); chkProg.setAttribute("role","status");
    check.append(chkProg);
    aside.appendChild(check);
    const checklistDone=()=>{
      const st=chkBoxes.map(c=>c.checked);
      try{window.localStorage.setItem(chkKey,JSON.stringify(st));}catch(e){}
      const prg=Dchk&&Dchk.checklistProgress?Dchk.checklistProgress(st)
        :{done:st.filter(Boolean).length,total:st.length,complete:st.every(Boolean)};
      chkProg.textContent=prg.complete
        ? "Checklist complete — you can submit."
        : "Checklist "+prg.done+"/"+prg.total+" — complete it to unlock submit.";
      return prg.complete;
    };
    const goLogin=()=>{
      try{window.sessionStorage.setItem(RETURN_KEY,
        "#/projects/"+encodeURIComponent(pr.slug||pr.id));}catch(e){}
      location.hash="#/login";
    };
    const asideCta=el("button","btn-block aside-cta","Submit a sealed report");
    asideCta.type="button";
    aside.appendChild(asideCta);
    const paintCtas=()=>{
      const done=checklistDone();
      // Submit panel stays locked until checklist complete (0/5 ≠ active form).
      const formEl=$("sbNewReport"), lockEl=document.querySelector(".checklist-lock");
      if(me && me.role==="researcher" && subsOpen(pr)){
        if(formEl) formEl.hidden=!done;
        if(lockEl){ lockEl.hidden=done;
          lockEl.textContent=done?"":"Complete the Before-you-submit checklist ("+chkProg.textContent.replace(/^Checklist /,"").replace(/ —.*/,"")+") to unlock the submit form."; }
      }
      [asideCta,window.__sbMobileCta].forEach(btn=>{
        if(!btn) return;
        if(!subsOpen(pr)){btn.textContent="Submissions paused";btn.disabled=true;}
        else if(!me){btn.textContent="Sign in to submit";btn.disabled=false;btn.onclick=goLogin;}
        else if(me.role==="researcher"){
          btn.textContent=done?"Submit a sealed report":"Complete checklist to submit";
          btn.disabled=!done;
          btn.onclick=()=>{activateTab("submit");
            const t=$("sbTitle"); if(t) t.focus({preventScroll:true});};
        } else {btn.textContent="Hunter-only submission";btn.disabled=true;}
      });
    };
    chkBoxes.forEach(cb=>cb.addEventListener("change",paintCtas));
    paintCtas();
    {
      if(me && me.role==="researcher" && !subsOpen(pr)) {
        panels.submit.appendChild(el("p","hint",
          "Submissions are paused by the Project Owner. Existing reports keep triaging and this page/chat stay open — new reports are rejected by the server until submissions resume."));
      } else if(me && me.role==="researcher") {
        // Submit lives on the project page: scope/caps/rules above,
        // sealed form below, project preset and locked.
        const lock=el("p","hint checklist-lock","Complete the Before-you-submit checklist to unlock the submit form.");
        panels.submit.appendChild(lock);
        const form=$("sbNewReport");
        if(form){
          const sel=$("sbReportProject");
          if(sel){sel.value=pr.id;sel.disabled=true;}
          const pn=$("sbSubmitProjectName"); if(pn)pn.textContent=pr.name;
          populateScopeTargets(pr);
          form.hidden=true;
          panels.submit.appendChild(form);
        }
        paintCtas();
      } else if(!me) {
        const panel=el("div","signin-panel");
        panel.append(el("h3",null,"Sign in to submit"),
          el("p","hint small",
            "Submitting needs an account + verified email, on this same project page — scope, caps and rules stay in view. Severity + ask seal on-chain; report text is access-controlled plaintext, so never write amounts or secrets in it."));
        const cta=el("button","btn-block","Sign in to submit a sealed report");
        cta.type="button";
        cta.onclick=goLogin;
        const create=el("a","dash-cta empty-cta","New here? Create account");
        create.href="#/signup";
        panel.append(cta,create);
        panels.submit.appendChild(panel);
      } else {
        panels.submit.appendChild(el("p","hint",
          "You are signed in as "+(roleLabel[me.role]||me.role)+
          " — submitting is Hunter-only, so there is no submit form here (role conflict guard)."));
      }
    }
    if(me) {
      const chat=$("sbProjectChat");
      if(chat){chat.hidden=false;panels.chat.appendChild(chat);openProjectChat(pr);}
    } else {
      const panel=el("div","signin-panel");
      panel.append(el("h3",null,"Sign in to join the chat"),
        el("p","hint small",
          "Project chat is for signed-in users asking scope and rules questions. Never post report details, proof, amounts or secrets — chat is access-controlled plaintext, not end-to-end encrypted."));
      const cta=el("button","btn-block","Sign in to chat");
      cta.type="button";
      cta.onclick=goLogin;
      const create=el("a","dash-cta empty-cta","New here? Create account");
      create.href="#/signup";
      panel.append(cta,create);
      panels.chat.appendChild(panel);
    }
    const mobileCta=el("div","project-mobile-cta");
    const mBtn=el("button","btn-block","Submit a sealed report");
    mBtn.type="button";
    window.__sbMobileCta=mBtn;
    mobileCta.appendChild(mBtn); d.appendChild(mobileCta);
    paintCtas();
    // Route change already reset scroll to the top (pages.js);
    // same-hash reopen does it explicitly. No scrollIntoView —
    // that buried the hero heading with the project name.
    window.scrollTo(0,0);
  }
  function openProject(pr) {
    const target="#/projects/"+encodeURIComponent(pr.slug||pr.id);
    if(location.hash===target) showProjectDetail(pr); else location.hash=target;
  }
  function syncProjectRoute() {
    const m=/^#\/projects\/(.+)$/.exec(location.hash||"");
    if(m) {
      const key=decodeURIComponent(m[1]);
      const pr=projects.find(x=>x.slug===key||String(x.id)===key);
      if(pr) showProjectDetail(pr);
      else if(projects.length) { // unknown slug = real 404, not silent feed
        const d=$("sbProjectDetail"), feed=$("sbProjectFeed");
        if(d&&feed){ feed.hidden=true; d.hidden=false; d.textContent="";
          const box=el("div","empty-state");
          box.append(el("h3",null,"404 — project not found."),
            el("p",null,"No open project matches /"+key+". It may be private, paused or removed."));
          const back=el("a","dash-cta empty-cta","All opportunities"); back.href="#/projects";
          box.appendChild(back); d.appendChild(box);
          if(window.SealedScopePages?.setHeading)
            window.SealedScopePages.setHeading("404 — project not found.","","Project not found — SealedScope");
          window.scrollTo(0,0);
        }
      }
    } else if((location.hash||"")==="#/projects") hideProjectDetail();
  }
  window.addEventListener("hashchange",syncProjectRoute);
  let projectFilter = "all";
  // Watchlist (Immunefi bookmark pattern). Signed in: server-side
  // project_watchlist (own-row RLS, visible projects only), keyed by
  // project id. Anonymous: device-local slugs, labelled as such.
  // Signed in but the table is unreachable (migration-platform-
  // completion.sql not live yet): device-local fallback, honestly
  // labelled — never presented as synced.
  const WATCH_KEY = "sealedscope.watchlist";
  function localWatchlist() {
    try {
      const v = JSON.parse(window.localStorage.getItem(WATCH_KEY) || "[]");
      return new Set(Array.isArray(v) ? v.map(String) : []);
    } catch (e) { return new Set(); }
  }
  function saveLocalWatchlist(set) {
    try { window.localStorage.setItem(WATCH_KEY, JSON.stringify([...set])); }
    catch (e) { /* storage off */ }
  }
  // The set the Watching filter/counts read: server ids when synced,
  // local slugs otherwise.
  function watchlist() {
    return watchMode === "server" ? serverWatchIds : localWatchlist();
  }
  function isWatching(pr) {
    if (!pr) return false;
    return watchMode === "server"
      ? serverWatchIds.has(String(pr.id))
      : localWatchlist().has(pr.slug || String(pr.id));
  }
  function paintWatchNote() {
    const note = $("sbWatchNote");
    if (note) note.textContent = watchNoteText;
  }
  async function loadServerWatchlist() {
    if (!me) { watchMode = "local"; serverWatchIds = new Set(); return; }
    const { data, error } = await sb.from("project_watchlist")
      .select("project_id").eq("user_id", me.id);
    if (error) {
      watchMode = "fallback"; serverWatchIds = new Set();
      watchNoteText = "Watchlist is saved on this device only right now — " +
        "server sync needs supabase/migration-platform-completion.sql live (" +
        error.message + ").";
      paintWatchNote();
      return;
    }
    watchMode = "server";
    serverWatchIds = new Set((data || []).map(r => String(r.project_id)));
    watchNoteText = "Watching syncs to your account.";
    paintWatchNote();
  }
  // One-time migration of the anonymous device list into the server
  // watchlist: slugs resolve against projects visible to this
  // account; invisible/unknown slugs are skipped (and counted in the
  // note), never probed. The done-flag is per account and is set
  // only after every visible insert succeeded, so a failure retries
  // on the next sign-in instead of losing bookmarks.
  async function migrateLocalWatchlist() {
    if (!me || watchMode !== "server") return;
    const flagKey = WATCH_KEY + ".migrated." + me.id;
    let done = false;
    try { done = window.localStorage.getItem(flagKey) === "1"; } catch (e) {}
    if (done) return;
    const local = localWatchlist();
    if (!local.size) {
      try { window.localStorage.setItem(flagKey, "1"); } catch (e) {}
      return;
    }
    const bySlug = new Map(projects.map(pr => [pr.slug, pr]));
    const byId = new Map(projects.map(pr => [String(pr.id), pr]));
    let moved = 0, skipped = 0, failed = 0;
    const remaining = new Set(local);
    for (const key of local) {
      const pr = bySlug.get(key) || byId.get(key);
      if (!pr) { skipped++; continue; }
      if (serverWatchIds.has(String(pr.id))) { remaining.delete(key); continue; }
      const { error } = await sb.from("project_watchlist")
        .insert({ user_id: me.id, project_id: pr.id });
      if (error && error.code !== "23505") { failed++; continue; }
      serverWatchIds.add(String(pr.id));
      remaining.delete(key);
      moved++;
    }
    saveLocalWatchlist(remaining);
    if (failed) {
      watchNoteText = "Watchlist sync: " + moved + " moved to your account, " +
        failed + " failed and will retry next sign-in" +
        (skipped ? ", " + skipped + " not visible to this account and skipped" : "") + ".";
    } else {
      try { window.localStorage.setItem(flagKey, "1"); } catch (e) {}
      watchNoteText = "Watching syncs to your account." +
        (moved ? " " + moved + " device bookmark(s) moved to your account." : "") +
        (skipped ? " " + skipped + " device bookmark(s) were not visible to this account and stayed on this device." : "");
    }
    paintWatchNote();
    renderProjects();
  }
  // Returns the new watching state, or null when the server refused
  // (state unchanged, reason in watchNoteText).
  async function toggleWatch(pr) {
    if (watchMode === "server" && me) {
      const id = String(pr.id);
      if (serverWatchIds.has(id)) {
        const { error } = await sb.from("project_watchlist").delete()
          .eq("user_id", me.id).eq("project_id", pr.id);
        if (error) {
          watchNoteText = "Unwatch failed: " + error.message;
          paintWatchNote(); return null;
        }
        serverWatchIds.delete(id);
      } else {
        const { error } = await sb.from("project_watchlist")
          .insert({ user_id: me.id, project_id: pr.id });
        if (error && error.code !== "23505") {
          watchNoteText = "Watch failed: " + error.message +
            " (only projects you can see can be watched; limit 200).";
          paintWatchNote(); return null;
        }
        serverWatchIds.add(id);
      }
      watchNoteText = "Watching syncs to your account.";
      paintWatchNote();
      renderProjects();
      return serverWatchIds.has(id);
    }
    const key = pr.slug || String(pr.id), set = localWatchlist();
    if (set.has(key)) set.delete(key); else set.add(key);
    saveLocalWatchlist(set);
    watchNoteText = me
      ? "Watchlist is saved on this device only right now — server sync is not live yet."
      : "Watching is saved on this device only — sign in to sync it to your account.";
    paintWatchNote();
    renderProjects();
    return set.has(key);
  }
  function renderProjectStats() {
    const box=$("sbProjectStats"); if(!box) return;
    const D=window.SealedScopeDashboard;
    const st=D?D.projectStats(projects):{open:0,vaultLive:0,highestCap:0};
    box.textContent="";
    // Facts only, from the loaded public list; sealed values stay sealed.
    [["Open",String(st.open)],
     ["Vaults",String(st.vaultLive)],
     ["Top cap · mock",st.highestCap?fmtNum(st.highestCap):"—"],
     ["Network","BSC testnet"]]
     .forEach(([k,v])=>{const f=el("div","stat");f.append(el("b",null,v),el("span",null,k));box.appendChild(f);});
    const counts=D?D.projectFilterCounts(projects,watchlist()):{};
    const labels={all:"All projects",watching:"Watching"};
    document.querySelectorAll("[data-project-filter]").forEach(chip=>{
      const f=chip.dataset.projectFilter;
      chip.textContent="";
      chip.append(document.createTextNode(labels[f]||f));
      if(counts[f]!=null) chip.appendChild(el("span","chip-count",String(counts[f])));
    });
  }
  let projectView = "table";
  let projectFiltersOpen = false;
  try { projectView = window.localStorage.getItem("sealedscope.projectView") === "grid" ? "grid" : "table"; } catch (e) {}
  // clean16: phones always get grid cards (the table head is hidden
  // there, so a "Table" toggle over card rows lied). The stored
  // preference applies again at tablet/desktop widths.
  function effectiveProjectView() {
    try {
      if (window.matchMedia("(max-width:899px)").matches) return "grid";
    } catch (e) {}
    return projectView;
  }
  function paintViewToggle() {
    const eff = effectiveProjectView();
    [["sbViewGrid","grid"],["sbViewTable","table"]].forEach(([id,v])=>{
      const b=$(id); if(!b) return;
      b.classList.toggle("on", eff===v);
      b.setAttribute("aria-pressed", eff===v ? "true" : "false");
    });
  }
  function renderProjects() {
    const seed=$("sbPublicSeed");
    if(seed) seed.hidden=!!me||!projects.length||
      projects.some(pr=>pr.slug==="sealedscope-example");
    const q=($("sbProjectSearch")?.value||"").toLowerCase();
    const list=$("sbProjects"); if(!list)return;
    renderProjectStats(); paintViewToggle();
    list.textContent="";
    list.classList.toggle("project-table-wrap", effectiveProjectView()==="table");
    const D=window.SealedScopeDashboard;
    // Dense like Immunefi: facet selects/chips only when they can
    // split the list; a uniform directory shows search + sort only,
    // never five "any" selects. Hidden facets reset so a stale
    // value cannot trap the list empty.
    const vis=D&&D.facetVisibility?D.facetVisibility(projects,watchlist())
      :{controls:projects.length>1,anyFacet:true,
        facets:{submissions:1,vault:1,safeHarbor:1,minCap:1,maxSla:1},
        chips:{all:1,watching:1}};
    [["sbFilterSubmissions","submissions"],["sbFilterVault","vault"],
     ["sbFilterSafeHarbor","safeHarbor"],["sbFilterMinCap","minCap"],
     ["sbFilterMaxSla","maxSla"]].forEach(([id,k])=>{
      const c=$(id); if(!c)return;
      c.hidden=!vis.facets[k]; if(c.hidden)c.value="";});
    document.querySelectorAll("[data-project-filter]").forEach(chip=>{
      chip.hidden=!vis.chips[chip.dataset.projectFilter];});
    if(projectFilter!=="all"&&!vis.chips[projectFilter])projectFilter="all";
    const facets={
      query:q, chip:projectFilter, sort:$("sbProjectSort")?.value||"cap",
      submissions:$("sbFilterSubmissions")?.value||"",
      vault:$("sbFilterVault")?.value||"",
      safeHarbor:$("sbFilterSafeHarbor")?.value||"",
      minCap:$("sbFilterMinCap")?.value||"",
      maxSla:$("sbFilterMaxSla")?.value||"",
      minHealth:$("sbFilterMinHealth")?.value||""};
    const filtered=D&&D.filterProjects ? D.filterProjects(projects,facets,watchlist())
      : projects.slice();
    const pageSig=JSON.stringify([me?me.id:"anon",facets]);
    if(pageSig!==projectPageSig){projectPageSig=pageSig;
      projectsShown=PROJECT_PAGE;projectPageIssuedAt=Date.now();}
    const shown=filtered.slice(0,projectsShown);
    const ctl=$("sbProjectControls"); if(ctl)ctl.hidden=!vis.controls;
    const facetRow=$("sbProjectFacets");
    const filtersBtn=$("sbProjectFiltersBtn");
    if(filtersBtn){filtersBtn.hidden=!vis.controls||(!vis.anyFacet&&!vis.chips.all);
      filtersBtn.setAttribute("aria-expanded",projectFiltersOpen?"true":"false");
      filtersBtn.classList.toggle("on",projectFiltersOpen);}
    const statsEl=$("sbProjectStats"); if(statsEl) statsEl.hidden=projects.length<4;
    const rc=$("sbProjectResultCount");
    if(rc) rc.textContent=projects.length
      ? "Showing "+shown.length+" of "+filtered.length+" project"+(filtered.length===1?"":"s")
      : "";
    const clearBtn=$("sbProjectClear");
    const anyFacet=Object.entries(facets).some(([k,v])=>v && k!=="sort" && !(k==="chip"&&v==="all"));
    if(clearBtn) clearBtn.hidden=!anyFacet;
    const chipRow=$("sbProjectFilters");
    const filtersShown=projectFiltersOpen||anyFacet;
    if(chipRow)chipRow.hidden=!vis.controls||!filtersShown||(!vis.chips.all&&!anyFacet);
    if(facetRow)facetRow.hidden=!vis.controls||!vis.anyFacet||!filtersShown;
    if(!filtered.length) list.appendChild(el("p","empty-state",projects.length
      ? "No projects match these filters. Clear the search or pick another filter."
      : "No active projects yet. A Project Owner can list the first project after login."));
    if(effectiveProjectView()==="table" && shown.length){
      const tbl=el("div","project-table"); tbl.setAttribute("role","table");
      tbl.setAttribute("aria-label","Programs");
      const head=el("div","project-table-head");
      ["Program","Max cap","Updated",""].forEach(t=>head.appendChild(el("span",null,t)));
      tbl.appendChild(head);
      shown.forEach(pr=>{
        const row=el("button","project-row"); row.type="button";
        row.setAttribute("data-project-id",String(pr.id));
        row.setAttribute("aria-label","Open project "+pr.name);
        const health=D&&D.projectHealth?D.projectHealth(pr):null;
        const who=el("span","project-row-who");
        const nameLine=el("span","project-row-name");
        nameLine.appendChild(el("b",null,pr.name+(isWatching(pr)?" · watching":"")));
        // Status tag always visible (mobile card has no table head):
        // Open / Paused / lifecycle status, next to the name.
        nameLine.appendChild(el("span","badge project-row-status",
          subsOpen(pr)?"Open":pr.status==="active"?"Paused":(pr.status||"—")));
        const chipLine=el("span","project-row-chips");
        (D?D.projectBadges(pr):[]).filter(b=>b!=="Sealed payout"&&b!=="Open").slice(0,3)
          .forEach(b=>chipLine.appendChild(el("span","badge",b)));
        {const F=window.SealedScopeFeatures;
         if(F&&F.healthScore){const hs=F.healthScore(pr);
           chipLine.appendChild(el("span","badge health-badge",
             "Health "+hs.score+" · "+hs.band));}
         else if(health) chipLine.appendChild(el("span","badge",
          "Readiness "+health.label+" "+health.done+"/"+health.total));}
        if(pr.sla_days) chipLine.appendChild(el("span","badge","SLA "+pr.sla_days+"d"));
        who.append(nameLine,chipLine);
        const cap=el("span","project-row-cap");
        cap.append(el("b",null,fmtNum(maxCap(pr))),
          el("small",null,"mock cUSDT max"));
        const upd=el("span","project-row-updated");
        upd.append(el("small",null,"Updated "),
          document.createTextNode(fmtDate(pr.updated_at||pr.created_at)||"—"));
        row.append(projectAvatar(pr),who,cap,upd,
          el("span","project-row-chevron","›"));
        row.onclick=()=>openProject(pr);
        tbl.appendChild(row);
      });
      list.appendChild(tbl);
    } else shown.forEach(pr=>{
      const card=el("article","project-card");
      card.setAttribute("data-project-id",String(pr.id));
      const main=el("button","project-card-main"); main.type="button";
      main.setAttribute("aria-label","Open project "+pr.name);
      main.onclick=()=>openProject(pr);
      const head=el("span","project-card-head");
      const who=el("span","project-card-who");
      who.append(el("b",null,pr.name),el("small",null,"/"+(pr.slug||"project")+" · "+(pr.status||"active")+(isPriv(pr)?" · private":"")+(pr.status==="active"&&!subsOpen(pr)?" · submissions paused":"")));
      head.append(projectAvatar(pr),who,el("span","project-status",pr.vault_address?"Vault deployed":"Vault pending"));
      main.append(head,
        el("span","project-card-desc",pr.description||"Private bug-bounty project with sealed reports and blind triage."),
        el("span","project-card-scope",pr.scope?"Scope: "+pr.scope:"Scope published on the project page"));
      const badges=el("span","badge-row");
      (D?D.projectBadges(pr):[]).filter(b=>b!=="Open"&&b!=="Sealed payout").forEach(b=>badges.appendChild(el("span","badge",b)));
      if(badges.childNodes.length) main.appendChild(badges);
      const started=fmtDate(pr.created_at), updated=fmtDate(pr.updated_at);
      if(started||updated) main.appendChild(el("span","project-card-dates",
        [started?"Started "+started:null,updated&&updated!==started?"Updated "+updated:null]
          .filter(Boolean).join(" · ")));
      const foot=el("span","project-card-foot");
      const health=D&&D.projectHealth?D.projectHealth(pr):null;
      const watchBtn=el("button","chip watch-btn",
        isWatching(pr)?"Watching":"Watch");
      watchBtn.type="button";
      watchBtn.setAttribute("aria-pressed",isWatching(pr)?"true":"false");
      watchBtn.setAttribute("aria-label",
        (isWatching(pr)?"Unwatch ":"Watch ")+pr.name);
      watchBtn.onclick=async()=>{
        watchBtn.disabled=true;
        const on=await toggleWatch(pr);
        watchBtn.disabled=false;
        if(on!==null){
          watchBtn.textContent=on?"Watching":"Watch";
          watchBtn.setAttribute("aria-pressed",on?"true":"false");
        }
      };
      const viewBtn=el("button","project-open","View project →");
      viewBtn.type="button";
      viewBtn.setAttribute("aria-label","Open project "+pr.name);
      viewBtn.onclick=()=>openProject(pr);
      {const F=window.SealedScopeFeatures;
       var healthBadge=F&&F.healthScore
         ? "Health "+F.healthScore(pr).score+" · "+F.healthScore(pr).band
         : health?("Readiness "+health.label):"";}
      foot.append(el("span",null,"Up to "+fmtNum(maxCap(pr))+" mock cUSDT"),
        el("span","badge health-badge",healthBadge),
        watchBtn,viewBtn);
      card.append(main,foot);
      list.appendChild(card);
    });
    if(filtered.length>shown.length){
      const more=el("button","retry project-more",
        "Load more projects ("+shown.length+"/"+filtered.length+")");
      more.type="button"; more.id="sbProjectsMore";
      more.onclick=async()=>{
        if(Date.now()-projectPageIssuedAt>PAGE_TTL_MS){
          const anchor=captureAnchor("[data-project-id]","data-project-id");
          await loadProjects();
          projectPageIssuedAt=Date.now();
          restoreAnchor("[data-project-id]","data-project-id",anchor);
          pageToast("List refreshed — your place is kept.");
          return;
        }
        projectsShown+=PROJECT_PAGE; renderProjects();
      };
      list.appendChild(more);
    }
    const sel=$("sbReportProject");
    if(sel){const cur=sel.value;sel.textContent="";
      const o=document.createElement("option");o.value="";o.textContent="Pick a project…";sel.appendChild(o);
      projects.forEach(pr=>{const op=document.createElement("option");op.value=pr.id;op.textContent=pr.name;sel.appendChild(op);});
      sel.value=cur;}
    emitProjects();
  }
  // Saved-search alerts (features.js) listen for directory loads.
  function emitProjects() {
    try { window.dispatchEvent(new CustomEvent("sealedscope:projects",
      { detail: { projects: projects,
        watchIds: Array.from(watchlist()) } })); } catch (e) {}
  }
  // Public Hunter leaderboard (before login): reputation points only.
  // hunter_leaderboard() is a narrow security-definer RPC returning
  // pseudonym + points/valid/accepted-ratio aggregates — never email,
  // wallet, report text, ask or claim amounts.
  async function loadLeaderboard() {
    const list = $("sbLeaderboard"); if (!list) return;
    let data, error;
    try {
      ({ data, error } = await withTimeout(sb.rpc("hunter_leaderboard", { p_limit: 20 })));
    } catch (e) { error = e; }
    if (error) {
      // Pre-migration the RPC does not exist yet (404 / PGRST202).
      // That is not a visitor error: show the honest empty state
      // instead of a raw technical message. Retry cannot fix a
      // missing migration, so no Retry button here.
      const msg = String(error.message || error);
      const missing = error.status === 404 || error.code === "PGRST202" ||
        /hunter_leaderboard|Could not find the function/i.test(msg);
      if (missing) {
        const controls = $("sbLeaderboardControls");
        if (controls) controls.hidden = true;
        list.textContent = "";
        list.appendChild(leaderboardEmpty(
          "No ranked Hunters yet — the leaderboard opens with the first valid report."));
      } else {
        listError(list, "Leaderboard could not load.", loadLeaderboard);
      }
      return;
    }
    leaderboardRows = Array.isArray(data) ? data : [];
    renderLeaderboard();
  }
  let leaderboardRows = [];
  // Public Hunter profile: leaderboard aggregates immediately, then
  // bio/skills from hunter_public_profile(pseudonym) — which returns
  // rows ONLY for Hunters who opted in (public_profile on). No row =
  // not public, and bio/skills are simply not shown. Everything is
  // rendered with textContent (el()), so profile text cannot inject
  // markup even before the server sanitizer.
  async function showHunterProfile(r, rank) {
    const box = $("sbHunterProfile"); if (!box) return;
    const D = window.SealedScopeDashboard;
    const name = String(r.pseudonym || "").trim() || "Anonymous Hunter";
    const ratio = r.accepted_ratio == null ? "—"
      : Math.round(Number(r.accepted_ratio) * 100) + "%";
    box.hidden = false; box.textContent = "";
    const card = el("div", "hunter-profile");
    const head = el("div", "hunter-profile-head");
    const av = el("span", "project-avatar large", initials(name));
    av.setAttribute("aria-hidden", "true");
    const who = el("div");
    who.append(el("h3", null, name),
      el("p", "project-meta", "Hunter · rank #" + rank + " · pseudonym only"));
    head.append(av, who); card.appendChild(head);
    const stats = el("div", "profile-stats");
    [["Reputation points", fmtNum(r.reputation_points || 0)],
     ["Valid reports", fmtNum(r.reports_valid || 0)],
     ["Accepted ratio", ratio]]
     .forEach(([k, v]) => { const f = el("div", "stat");
       f.append(el("b", null, v), el("span", null, k)); stats.appendChild(f); });
    card.appendChild(stats);
    const badges = D ? D.hunterBadges(r, rank) : [];
    if (badges.length) {
      const row = el("div", "badge-row");
      badges.forEach(b => row.appendChild(el("span", "badge", b)));
      card.appendChild(row);
    }
    const publicSlot = el("div", "hunter-public-slot");
    publicSlot.appendChild(el("p", "hint small", "Checking public profile…"));
    card.appendChild(publicSlot);
    card.appendChild(el("p", "hint small",
      "Report titles, wallet, email, ask, tier and payout amounts are never public."));
    box.appendChild(card);
    box.scrollIntoView({ block: "nearest" });
    const { data, error } = await sb.rpc("hunter_public_profile",
      { p_pseudonym: name });
    if (!box.contains(card)) return; // a newer profile replaced this one
    publicSlot.textContent = "";
    const rows = !error && Array.isArray(data) ? data : [];
    if (!rows.length) {
      publicSlot.appendChild(el("p", "hint small",
        "This Hunter has not opted in to a public profile, so no bio or skills are shown — reputation metrics only."));
      return;
    }
    rows.forEach(pub => {
      if (pub.bio) publicSlot.appendChild(el("p", "hunter-bio", String(pub.bio)));
      const skills = Array.isArray(pub.skills) ? pub.skills : [];
      if (skills.length) {
        const row = el("div", "badge-row");
        skills.forEach(sk => row.appendChild(el("span", "badge", String(sk))));
        publicSlot.appendChild(row);
      }
      if (!pub.bio && !skills.length)
        publicSlot.appendChild(el("p", "hint small",
          "Public profile is on, but this Hunter has not added a bio or skills yet."));
    });
  }
  function renderLeaderboard() {
    const list = $("sbLeaderboard"); if (!list) return;
    // Search/sort stay hidden while the board is empty or loading —
    // controls over zero rows are just noise.
    const controls = $("sbLeaderboardControls");
    if (controls) controls.hidden = !leaderboardRows.length;
    const D = window.SealedScopeDashboard;
    const q = $("sbLeaderboardSearch")?.value || "";
    let shown = D ? D.leaderboardFilter(leaderboardRows, q)
      : leaderboardRows.map((r, i) => ({ row: r, rank: i + 1 }));
    const lbSort = $("sbLeaderboardSort")?.value || "points";
    if (D && D.sortLeaderboard && lbSort !== "points") {
      const order = new Map(D.sortLeaderboard(leaderboardRows, lbSort)
        .map((x, i) => [x.rank, i]));
      shown = shown.slice().sort((a, b) => order.get(a.rank) - order.get(b.rank));
    }
    list.textContent = "";
    if (!leaderboardRows.length) {
      list.appendChild(leaderboardEmpty(
        "No ranked Hunters yet — first valid report takes #1."));
      return;
    }
    if (!shown.length) {
      const box=el("div","empty-state");
      box.appendChild(el("p",null,"No Hunter matches that search."));
      const clear=el("button","retry","Clear search");
      clear.type="button";
      clear.onclick=()=>{ const i=$("sbLeaderboardSearch"); if(i)i.value=""; renderLeaderboard(); };
      box.appendChild(clear);
      list.appendChild(box);
      return;
    }
    const head = el("div", "rank-head");
    ["Rank / Hunter", "Points", "Valid", "Accepted"].forEach(t =>
      head.appendChild(el("span", null, t)));
    list.appendChild(head);
    const maxPts = Math.max(...leaderboardRows.map(r => Number(r.reputation_points || 0)), 0);
    shown.forEach(({ row: r, rank }) => {
      const name = String(r.pseudonym || "").trim() || "Anonymous Hunter";
      const ratio = r.accepted_ratio == null ? "—"
        : Math.round(Number(r.accepted_ratio) * 100) + "%";
      const row = el("button", "sb-admin-row rank-row" + (rank <= 3 ? " rank-top" : ""));
      row.type = "button";
      row.setAttribute("aria-label", "View public profile of " + name);
      const who = el("span", "rank-who");
      const av = el("span", "hunter-avatar", initials(name));
      av.setAttribute("aria-hidden", "true");
      who.append(el("span", "rank-badge", String(rank)), av, el("b", null, name));
      const bar = el("span", "score-bar");
      const fill = el("span", "score-fill");
      fill.style.width = (D ? D.scorePercent(r.reputation_points, maxPts) : 0) + "%";
      bar.appendChild(fill);
      const pts = el("span", "rank-points");
      pts.append(bar, el("b", "rank-num", fmtNum(r.reputation_points || 0) + " pts"));
      row.append(who, pts,
        el("span", "rank-num", fmtNum(r.reports_valid || 0) + " valid"),
        el("span", "rank-num", ratio));
      row.onclick = () => showHunterProfile(r, rank);
      list.appendChild(row);
    });
  }
  async function loadProjects() {
    const list = $("sbProjects");
    if (list && !projects.length) {
      list.textContent = "";
      const sk1=el("div","skeleton"); sk1.setAttribute("aria-label","Loading projects");
      const sk2=el("div","skeleton"); sk2.setAttribute("aria-hidden","true");
      list.append(sk1,sk2);
    }
    let data, error;
    try {
      ({ data, error } = await withTimeout(sb.from("projects")
        .select("id,owner_id,slug,name,description,scope,tier_caps,status,vault_address,triager_address,auditor_address,program_wallet,out_of_scope,safe_harbor,disclosure_policy,sla_days,created_at,updated_at,submissions_open,visibility")
        .eq("status", "active").order("created_at", { ascending: false })));
      if (error) ({ data, error } = await withTimeout(sb.from("projects")
        .select("id,owner_id,slug,name,description,scope,tier_caps,status,vault_address,triager_address,auditor_address,program_wallet")
        .eq("status", "active").order("created_at", { ascending: false })));
    } catch (e) { error = e; }
    if (error) {
      listError(list, "Projects could not load (" + error.message + ").", loadProjects);
      return;
    }
    projects = dedupeById(data);
    if (!me && !watchNoteText)
      watchNoteText = "Watching is saved on this device only — sign in to sync it to your account.";
    paintWatchNote();
    renderProjects(); syncProjectRoute();
  }
  const clearEl = $("sbProjectClear");
  if (clearEl) clearEl.onclick = () => {
    const se=$("sbProjectSearch"); if(se) se.value="";
    ["sbFilterSubmissions","sbFilterVault","sbFilterSafeHarbor","sbFilterMinCap","sbFilterMaxSla","sbFilterMinHealth"]
      .forEach(id=>{const f=$(id); if(f) f.value="";});
    projectFilter="all";
    document.querySelectorAll("[data-project-filter]").forEach(c=>{
      c.classList.toggle("on",c.dataset.projectFilter==="all");
      c.setAttribute("aria-pressed",c.dataset.projectFilter==="all"?"true":"false");
    });
    renderProjects();
  };
  const filtersBtnEl = $("sbProjectFiltersBtn");
  if (filtersBtnEl) filtersBtnEl.onclick = () => {
    projectFiltersOpen = !projectFiltersOpen; renderProjects(); };
  const searchEl = $("sbProjectSearch");
  if (searchEl) searchEl.addEventListener("input", renderProjects);
  const lbSearchEl = $("sbLeaderboardSearch");
  if (lbSearchEl) lbSearchEl.addEventListener("input", renderLeaderboard);
  const sortEl = $("sbProjectSort");
  if (sortEl) sortEl.addEventListener("change", renderProjects);
  ["sbFilterSubmissions","sbFilterVault","sbFilterSafeHarbor","sbFilterMinCap","sbFilterMaxSla","sbFilterMinHealth"]
    .forEach(id=>{const f=$(id); if(f) f.addEventListener("change", renderProjects);});
  [["sbViewGrid","grid"],["sbViewTable","table"]].forEach(([id,v])=>{
    const b=$(id); if(!b) return;
    b.onclick=()=>{projectView=v;
      try{window.localStorage.setItem("sealedscope.projectView",v);}catch(e){}
      renderProjects();};
  });
  try {
    window.matchMedia("(max-width:899px)")
      .addEventListener("change", renderProjects);
  } catch (e) {}
  const lbSortEl = $("sbLeaderboardSort");
  if (lbSortEl) lbSortEl.addEventListener("change", renderLeaderboard);
  document.querySelectorAll("[data-project-filter]").forEach(chip => {
    chip.onclick = () => {
      projectFilter = chip.dataset.projectFilter;
      document.querySelectorAll("[data-project-filter]").forEach(c => {
        c.classList.toggle("on", c === chip);
        c.setAttribute("aria-pressed", c === chip ? "true" : "false");
      });
      renderProjects();
    };
  });
  let reportSearchTimer = null;
  ["sbReportSearch", "sbQueueFilter", "sbReportProjectFilter", "sbReportSort"].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("input", () => {
      clearTimeout(reportSearchTimer);
      reportSearchTimer = setTimeout(loadReports, 250);
    });
    el.addEventListener("change", () => loadReports());
  });

  async function loadMyProjects() {
    let { data, error } = await sb.from("projects")
      .select("id,slug,name,description,scope,tier_caps,status,vault_address,triager_address,auditor_address,program_wallet,vault_deploy_tx,out_of_scope,safe_harbor,disclosure_policy,sla_days,submissions_open,visibility")
      .eq("owner_id", me.id).order("created_at", { ascending: false });
    if (error) ({ data, error } = await sb.from("projects")
      .select("id,slug,name,description,scope,tier_caps,status,vault_address,triager_address,auditor_address,program_wallet,vault_deploy_tx")
      .eq("owner_id", me.id).order("created_at", { ascending: false }));
    const list = $("sbMyProjects"); if (!list) return;
    if (error) { list.textContent = "My projects unavailable — run supabase/migration-multi-project.sql once."; return; }
    myProjects = data; list.textContent = "";
    renderDashboard();
    if (!data.length) list.textContent = "No projects yet — create your first project below.";
    data.forEach(pr => {
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `${pr.name} · ${pr.status} · /${pr.slug}` +
        (isPriv(pr) ? " · private" : " · public") +
        (pr.submissions_open === false ? " · submissions paused" : " · submissions open") +
        (pr.vault_address ? ` · vault ${pr.vault_address.slice(0,6)}…${pr.vault_address.slice(-4)}` : " · no vault yet");
      const acts = document.createElement("span");
      acts.className = "acts " + (pr.vault_address ? "acts-vault" : "acts-novault");
      if (!pr.vault_address) {
        const dep = document.createElement("button"); dep.type = "button";
        dep.className = "btn-primary-row";
        dep.textContent = "Deploy vault (wallet)";
        dep.onclick = () => deployProjectVault(pr, dep);
        acts.appendChild(dep);
      } else {
        const fundAmt = document.createElement("input");
        fundAmt.type = "number"; fundAmt.min = "1";
        fundAmt.placeholder = "Amount (mock cUSDT)";
        fundAmt.className = "fund-amt";
        fundAmt.setAttribute("aria-label", "Fund amount for " + pr.name);
        const fund = document.createElement("button"); fund.type = "button";
        fund.className = "btn-primary-row";
        fund.textContent = "Fund vault";
        fund.onclick = () => fundProjectVault(pr, fundAmt.value, fund);
        const link = document.createElement("a");
        link.href = "https://testnet.bscscan.com/address/" + pr.vault_address;
        link.target = "_blank"; link.rel = "noopener"; link.textContent = "Vault ↗";
        acts.append(fundAmt, fund, link);
      }
      const pauseBtn = document.createElement("button"); pauseBtn.type = "button";
      pauseBtn.className = "btn-warn-row";
      pauseBtn.textContent = pr.submissions_open === false ? "Resume submissions" : "Pause submissions";
      pauseBtn.onclick = async () => {
        pauseBtn.disabled = true;
        const { error } = await sb.rpc("set_project_submissions",
          { p_project_id: pr.id, p_open: pr.submissions_open === false });
        if (error) { say("Pause/resume failed: " + error.message +
          " — if this mentions a missing function/column, run supabase/migration-pause-private.sql once."); pauseBtn.disabled = false; return; }
        say(pr.submissions_open === false
          ? "Submissions resumed for " + pr.name + "."
          : "Submissions paused for " + pr.name + " — the server now rejects new reports; existing reports keep triaging.");
        await loadMyProjects(); await loadProjects();
      };
      const visBtn = document.createElement("button"); visBtn.type = "button";
      visBtn.textContent = isPriv(pr) ? "Make public" : "Make private";
      visBtn.onclick = async () => {
        visBtn.disabled = true;
        const next = isPriv(pr) ? "public" : "private";
        const { error } = await sb.from("projects").update({ visibility: next })
          .eq("id", pr.id).eq("owner_id", me.id);
        if (error) { say("Visibility change failed: " + error.message +
          " — if this mentions a missing column, run supabase/migration-pause-private.sql once."); visBtn.disabled = false; return; }
        say(next === "private"
          ? pr.name + " is now private — hidden from the directory; only you, assigned Triagers and invited Hunters can see/submit."
          : pr.name + " is now public — listed in the directory for every Hunter.");
        await loadMyProjects(); await loadProjects();
      };
      acts.append(pauseBtn, visBtn);
      const e = document.createElement("button"); e.type = "button"; e.textContent = "Edit";
      e.onclick = () => { editingProject = pr.id;
        $("sbProjName").value = pr.name; $("sbProjSlug").value = pr.slug;
        $("sbProjDesc").value = pr.description || ""; $("sbProjScope").value = pr.scope || "";
        $("sbProjCaps").value = capsInputText(pr.tier_caps);
        $("sbProjVault").value = pr.vault_address || ""; $("sbProjStatus").value = pr.status;
        if ($("sbProjTriager")) $("sbProjTriager").value = pr.triager_address || "";
        if ($("sbProjAuditor")) $("sbProjAuditor").value = pr.auditor_address || "";
        if ($("sbProjOutScope")) $("sbProjOutScope").value = pr.out_of_scope || "";
        if ($("sbProjSafeHarbor")) $("sbProjSafeHarbor").value = pr.safe_harbor || "";
        if ($("sbProjDisclosure")) $("sbProjDisclosure").value = pr.disclosure_policy || "";
        if ($("sbProjSla")) $("sbProjSla").value = pr.sla_days || 7;
        if ($("sbProjVisibility")) $("sbProjVisibility").value = pr.visibility || "public";
        $("sbSaveProject").textContent = "Save project";
        // Edit lands in the (now open) form: scroll + focus name.
        const nameEl = $("sbProjName");
        if (nameEl) setTimeout(() => {
          nameEl.scrollIntoView({ behavior: "smooth", block: "center" });
          nameEl.focus({ preventScroll: true });
        }, 60); };
      acts.appendChild(e);
      const Dwf = window.SealedScopeDashboard;
      if (Dwf && Dwf.projectWorkflowLine) {
        const wfEl = document.createElement("small");
        wfEl.className = "row-workflow";
        wfEl.textContent = Dwf.projectWorkflowLine(pr, reports, Date.now());
        label.appendChild(wfEl);
      }
      row.append(label, acts); list.appendChild(row);
      if (pr.vault_address) {
        const panel = document.createElement("div");
        panel.className = "vault-controls";
        const toggle = document.createElement("button"); toggle.type = "button";
        toggle.textContent = "Vault pause / refund…";
        const body = document.createElement("div");
        body.hidden = true;
        toggle.onclick = async () => {
          body.hidden = !body.hidden;
          if (!body.hidden) await renderVaultControls(pr, body);
        };
        panel.append(toggle, body);
        list.appendChild(panel);
      }
    });
    const sel = $("sbAssignProject");
    if (sel) { sel.textContent = ""; const o=document.createElement("option"); o.value=""; o.textContent="Pick your project…"; sel.appendChild(o);
      myProjects.forEach(pr=>{ const op=document.createElement("option"); op.value=pr.id; op.textContent=pr.name; sel.appendChild(op); }); }
    const invSel = $("sbInviteProject");
    if (invSel) { invSel.textContent = ""; const o=document.createElement("option"); o.value=""; o.textContent="Pick your project…"; invSel.appendChild(o);
      myProjects.forEach(pr=>{ const op=document.createElement("option"); op.value=pr.id;
        op.textContent=pr.name + (isPriv(pr) ? " (private)" : " (public)"); invSel.appendChild(op); }); }
    const whSel = $("sbWebhookProject");
    if (whSel) { const cur = whSel.value; whSel.textContent = "";
      const o=document.createElement("option"); o.value=""; o.textContent="Pick your project…"; whSel.appendChild(o);
      myProjects.forEach(pr=>{ const op=document.createElement("option"); op.value=pr.id;
        op.textContent=pr.name; whSel.appendChild(op); });
      whSel.value = cur; }
    await loadAssignableForProject(sel ? sel.value : "");
    await loadProjectAdmins();
    await loadProjectHunters();
  }
  // Assign picker for ONE owned project:
  // list_assignable_triagers_for_project returns id + pseudonym +
  // assigned flag (no emails). Pre-migration fallback: Triagers
  // already assigned to my projects (list_admins), labelled honestly.
  async function loadAssignableForProject(pid) {
    const sel = $("sbAssignAdmin"), note = $("sbAssignNote");
    if (!sel) return;
    sel.textContent = "";
    const first = document.createElement("option");
    first.value = "";
    if (!pid) {
      first.textContent = "Pick a project first…";
      sel.appendChild(first);
      assignableForProject = [];
      if (note) note.textContent = "";
      return;
    }
    const { data, error } = await sb.rpc(
      "list_assignable_triagers_for_project", { p_project_id: pid });
    if (error) {
      assignableForProject = adminsList.map(a =>
        ({ id: a.id, display_name: a.display_name, assigned: false }));
      first.textContent = assignableForProject.length
        ? "Pick a Triager…" : "No Triagers available yet";
      sel.appendChild(first);
      assignableForProject.forEach(a => {
        const op = document.createElement("option");
        op.value = a.id; op.textContent = personLabel(a, "Triager");
        sel.appendChild(op);
      });
      if (note) note.textContent =
        "Showing only Triagers already connected to your projects — the full " +
        "assignable picker needs supabase/migration-platform-completion.sql live (" +
        error.message + ").";
      return;
    }
    assignableForProject = data || [];
    first.textContent = assignableForProject.length
      ? "Pick an approved Triager…" : "No approved Triagers yet";
    sel.appendChild(first);
    assignableForProject.forEach(a => {
      const op = document.createElement("option");
      op.value = a.id;
      op.textContent = personLabel(a, "Triager") +
        (a.assigned ? " (already assigned)" : "");
      op.disabled = !!a.assigned;
      sel.appendChild(op);
    });
    if (note) note.textContent = "";
  }
  const assignProjectSel = $("sbAssignProject");
  if (assignProjectSel) assignProjectSel.addEventListener("change",
    () => loadAssignableForProject(assignProjectSel.value));
  async function loadProjectAdmins() {
    const el = $("sbProjectAdmins"); if (!el || !myProjects.length) return;
    const { data, error } = await sb.from("project_admins")
      .select("project_id,admin_id").in("project_id", myProjects.map(p=>p.id));
    if (error) { el.textContent = ""; return; }
    el.textContent = data.length ? "" : "No Triagers assigned yet.";
    data.forEach(r => {
      const pr = myProjects.find(p=>p.id===r.project_id);
      const ad = adminsList.find(a=>a.id===r.admin_id) ||
        assignableForProject.find(a=>a.id===r.admin_id);
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `${personLabel(ad, "Triager")} → ${pr ? pr.name : "project"}`;
      const acts = document.createElement("span");
      acts.className = "acts";
      const rm = document.createElement("button"); rm.type="button"; rm.textContent="Remove";
      rm.onclick = async () => {
        const { error } = await sb.from("project_admins").delete()
          .eq("project_id", r.project_id).eq("admin_id", r.admin_id);
        if (error) { say("Remove failed: " + error.message); return; }
        say("Triager removed from project.");
        await loadAssignableForProject($("sbAssignProject")?.value || "");
        await loadProjectAdmins();
      };
      acts.appendChild(rm); row.append(label, acts); el.appendChild(row);
    });
  }
  // Vault pause/unpause/refund (Project Owner wallet only, enforced
  // on-chain by programVault()). Controls render ONLY when readVault
  // returns the new-template fields non-null; a legacy vault (paused
  // === null) gets an honest locked note and no buttons. Every action
  // asks for confirmation first and the wallet still confirms the tx.
  async function renderVaultControls(pr, body) {
    body.textContent = "Reading vault state from BSC testnet…";
    if (!V()) { body.textContent = "Vault module failed to load — reload the page."; return; }
    let v;
    try { v = await V().readVault(pr.vault_address); }
    catch (e) {
      body.textContent = "Could not read this vault: " + V().friendlyError(e);
      return;
    }
    body.textContent = "";
    if (v.paused === null || v.refunded === null || !v.refundState) {
      body.appendChild(el("p", "hint small",
        "Legacy vault: it was deployed from the old template and has no " +
        "pause/refund. Funds in it can only leave as Hunter claims — " +
        "deploy a new vault for a new program round to get pause/refund."));
      return;
    }
    const state = el("p", "hint small",
      "Vault state: " + (v.refunded ? "refunded and closed"
        : v.paused ? "paused (submit + approve on hold, claims still work, deadlines extend)"
        : "active") +
      " · live reports " + (v.pendingReportCount ?? "—") +
      " · approved unclaimed " + (v.approvedUnclaimedCount ?? "—") +
      (v.refundUnlockAt ? " · refund unlocks after " +
        fmtDateTime(v.refundUnlockAt * 1000) : "") +
      ". " + v.refundState.reason);
    body.appendChild(state);
    if (v.refunded) return;
    const acts = el("span", "acts");
    const run = async (label, confirmText, fn, auditAction) => {
      if (!window.confirm(confirmText)) return;
      acts.querySelectorAll("button").forEach(b => { b.disabled = true; });
      try {
        const r = await fn(pr.vault_address, m => say(pr.name + " — " + m));
        if (r.tx) await audit(pr.id, auditAction, r.tx, pr.program_wallet);
        say(label + " done for " + pr.name +
          (r.tx ? " (tx " + r.tx.slice(0, 10) + "…)." : " — already in that state, no tx sent."));
      } catch (e) {
        say(label + " failed: " + V().friendlyError(e));
      }
      await renderVaultControls(pr, body);
    };
    if (!v.paused) {
      const b = el("button", null, "Pause vault"); b.type = "button";
      b.onclick = () => run("Pause vault",
        "Pause the vault for " + pr.name + "? New submissions and blind " +
        "approvals go on hold; approved Hunters can still claim and report " +
        "deadlines extend by the paused time. Your Project Owner wallet " +
        "confirms the transaction.",
        V().pauseVault, "pause");
      acts.appendChild(b);
    } else {
      const b = el("button", null, "Unpause vault"); b.type = "button";
      b.onclick = () => run("Unpause vault",
        "Unpause the vault for " + pr.name + "? Submissions and blind " +
        "approvals resume. Your Project Owner wallet confirms the transaction.",
        V().unpauseVault, "unpause");
      acts.appendChild(b);
    }
    const refundBtn = el("button", null, "Refund remaining balance"); refundBtn.type = "button";
    refundBtn.disabled = !v.refundState.canRefund;
    refundBtn.title = v.refundState.reason;
    refundBtn.onclick = () => run("Refund vault",
      "Refund the ENTIRE remaining balance of " + pr.name + "'s vault to " +
      "your Project Owner wallet and close the vault permanently? This " +
      "cannot be undone and no further claims can be paid from it. " +
      v.refundState.reason,
      V().refundVault, "refund");
    acts.appendChild(refundBtn);
    body.appendChild(acts);
    if (!v.refundState.canRefund)
      body.appendChild(el("p", "hint small",
        "Refund is locked: " + v.refundState.reason));
  }
  async function deployProjectVault(pr, btn) {
    if (!V()) { say("Vault module failed to load — reload the page."); return; }
    const triager = ($("sbProjTriager")?.value || pr.triager_address || "").trim();
    const auditor = ($("sbProjAuditor")?.value || pr.auditor_address || "").trim();
    if (!V().isAddress(triager)) { say("Set the Triager wallet address first (Edit project), then Deploy vault."); return; }
    btn.disabled = true;
    try {
      const r = await V().deployVault({ caps: pr.tier_caps, triager, auditor },
        m => say(pr.name + " — " + m));
      const { error } = await sb.from("projects").update({
        vault_address: r.vault, vault_deploy_tx: r.tx, program_wallet: r.program,
        triager_address: r.triager,
        auditor_address: r.auditor === "0x0000000000000000000000000000000000000000" ? null : r.auditor
      }).eq("id", pr.id).eq("owner_id", me.id);
      if (error) { say("Vault deployed (" + r.vault + ") but saving it failed: " + error.message + " — run supabase/migration-auto-vault.sql, then paste the address via Edit."); return; }
      await audit(pr.id, "deploy", r.tx, r.program);
      say("Vault deployed and saved for " + pr.name + ": " + r.vault + ". Next: Fund vault.");
      await loadMyProjects(); await loadProjects();
    } catch (e) { say("Deploy failed: " + V().friendlyError(e)); }
    finally { btn.disabled = false; }
  }
  async function fundProjectVault(pr, amount, btn) {
    if (!V()) { say("Vault module failed to load — reload the page."); return; }
    if (!amount || Number(amount) <= 0) { say("Enter a fund amount first (mock cUSDT, testnet)."); return; }
    btn.disabled = true;
    try {
      const r = await V().fundVault(pr.vault_address, amount, m => say(pr.name + " — " + m));
      await audit(pr.id, "fund", r.tx, pr.program_wallet);
      say("Vault funded with " + amount + " mock cUSDT (encrypted) for " + pr.name + ". Hunters can submit now.");
    } catch (e) { say("Fund failed: " + V().friendlyError(e)); }
    finally { btn.disabled = false; }
  }
  const saveBtn = $("sbSaveProject");
  if (saveBtn) saveBtn.onclick = async () => {
    const caps = $("sbProjCaps").value.split(",").map(x=>Number(x.trim()));
    if (caps.length !== 5 || caps.some(n=>!Number.isFinite(n)||n<0)) { say("Tier caps need 5 numbers, e.g. 0,100,500,2000,10000."); return; }
    const row = { owner_id: me.id, name: $("sbProjName").value.trim(),
      slug: $("sbProjSlug").value.trim().toLowerCase(),
      description: $("sbProjDesc").value.trim(), scope: $("sbProjScope").value.trim(),
      tier_caps: caps, status: $("sbProjStatus").value,
      triager_address: $("sbProjTriager")?.value.trim() || null,
      auditor_address: $("sbProjAuditor")?.value.trim() || null,
      out_of_scope: $("sbProjOutScope")?.value.trim() || "",
      safe_harbor: $("sbProjSafeHarbor")?.value.trim() || "",
      disclosure_policy: $("sbProjDisclosure")?.value.trim() || "",
      sla_days: Math.min(90, Math.max(1, Number($("sbProjSla")?.value) || 7)),
      visibility: $("sbProjVisibility")?.value === "private" ? "private" : "public" };
    const vaultVal = $("sbProjVault").value.trim();
    if (vaultVal) row.vault_address = vaultVal;
    const q = editingProject
      ? sb.from("projects").update(row).eq("id", editingProject)
      : sb.from("projects").insert(row);
    let { error } = await q;
    if (error && /out_of_scope|safe_harbor|disclosure_policy|sla_days|visibility/.test(error.message)) {
      const wantedPrivate = row.visibility === "private";
      ["out_of_scope","safe_harbor","disclosure_policy","sla_days","visibility"].forEach(k => delete row[k]);
      if (wantedPrivate) say("Private visibility needs supabase/migration-pause-private.sql — saving as public for now is NOT private; run the migration, then Make private.");
      const retry = editingProject
        ? sb.from("projects").update(row).eq("id", editingProject)
        : sb.from("projects").insert(row);
      ({ error } = await retry);
      if (!error) say("Project saved (policy fields need supabase/migration-platform-gaps.sql).");
    }
    if (error) { say("Project save failed: " + error.message); return; }
    say(editingProject ? "Project saved. Caps/Triager/Auditor lock once a vault is bound." : "Project created as Draft (server-stamped, no preset vault). Next: Deploy vault from your wallet, fund it, assign Triagers, then set Active.");
    editingProject = null; saveBtn.textContent = "Create project";
    await loadMyProjects(); await loadProjects();
  };
  const newBtn = $("sbNewProjectForm");
  if (newBtn) newBtn.onclick = () => { editingProject = null;
    ["sbProjName","sbProjSlug","sbProjDesc","sbProjScope","sbProjVault","sbProjTriager","sbProjAuditor"].forEach(id=>{ $(id).value=""; });
    $("sbProjCaps").value = "0,100,500,2000,10000"; $("sbProjStatus").value = "draft";
    if ($("sbProjVisibility")) $("sbProjVisibility").value = "public";
    if (saveBtn) saveBtn.textContent = "Create project"; };
  // Invited Hunters for private programs. Invite resolves an exact
  // pseudonym server-side (invite_hunter_to_project) — Hunter emails
  // are never enumerated. list_hunters() now returns only Hunters
  // already connected to my projects, used as datalist suggestions
  // and for invite-row labels.
  let huntersList = [];
  async function loadProjectHunters() {
    const el = $("sbProjectHunters"); if (!el || !myProjects.length) return;
    const list = await sb.rpc("list_hunters");
    if (list.error) {
      el.textContent = "Hunter invites unavailable — run supabase/migration-pause-private.sql once in the Supabase SQL Editor.";
      return;
    }
    huntersList = list.data || [];
    const dl = $("sbInviteHunterList");
    if (dl) { dl.textContent = "";
      huntersList.forEach(h => {
        const name = String(h.display_name || "").trim();
        if (!name) return;
        const op = document.createElement("option"); op.value = name;
        dl.appendChild(op);
      }); }
    const { data, error } = await sb.from("project_hunters")
      .select("project_id,hunter_id").in("project_id", myProjects.map(p=>p.id));
    if (error) { el.textContent = ""; return; }
    el.textContent = data.length ? "" : "No Hunters invited yet.";
    data.forEach(r => {
      const pr = myProjects.find(p=>p.id===r.project_id);
      const hu = huntersList.find(h=>h.id===r.hunter_id);
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `${personLabel(hu, "Invited Hunter")} → ${pr ? pr.name : "project"}` +
        (pr && !isPriv(pr) ? " (project is public — invite takes effect if made private)" : "");
      const acts = document.createElement("span");
      acts.className = "acts";
      const rm = document.createElement("button"); rm.type="button"; rm.textContent="Remove invite";
      rm.onclick = async () => {
        const { error } = await sb.from("project_hunters").delete()
          .eq("project_id", r.project_id).eq("hunter_id", r.hunter_id);
        if (error) { say("Remove invite failed: " + error.message); return; }
        say("Invite removed — that Hunter can no longer see or submit to the private program; existing reports stay.");
        await loadProjectHunters();
      };
      acts.appendChild(rm); row.append(label, acts); el.appendChild(row);
    });
  }
  const inviteBtn = $("sbInviteBtn");
  if (inviteBtn) inviteBtn.onclick = async () => {
    const pid = $("sbInviteProject")?.value;
    const pseudonym = ($("sbInviteHunterName")?.value || "").trim();
    if (!pid || !pseudonym) {
      say("Pick a project and enter the Hunter's exact pseudonym first.");
      return;
    }
    inviteBtn.disabled = true;
    const { error } = await sb.rpc("invite_hunter_to_project",
      { p_project_id: pid, p_pseudonym: pseudonym });
    inviteBtn.disabled = false;
    if (error) {
      say("Invite failed: " + error.message +
        (/function|schema cache|404/i.test(error.message || "")
          ? " — run supabase/migration-platform-completion.sql once in the Supabase SQL Editor."
          : ""));
      return;
    }
    say("Hunter invited — they can now see this program and submit while it is private.");
    const nameEl = $("sbInviteHunterName"); if (nameEl) nameEl.value = "";
    await loadProjectHunters();
  };

  const assignBtn = $("sbAssignBtn");
  if (assignBtn) assignBtn.onclick = async () => {
    const pid = $("sbAssignProject").value, aid = $("sbAssignAdmin").value;
    if (!pid || !aid) { say("Pick a project and a Triager first."); return; }
    const { error } = await sb.from("project_admins")
      .insert({ project_id: pid, admin_id: aid, assigned_by: me.id });
    if (error) { say("Assign failed: " + error.message); return; }
    say("Triager assigned to project.");
    await loadAssignableForProject(pid);
    await loadProjectAdmins();
  };

  // A revoked/demoted role must hit already-open sessions too: RLS stops
  // staff data at once, and this refresh re-gates the UI within 30s.
  let rolePollBusy = false;
  setInterval(async () => {
    if (!me || rolePollBusy || document.hidden) return;
    rolePollBusy = true;
    try {
    const { data, error } = await sb.from("profiles")
      .select("id,email,role,requested_role,role_status").eq("id", me.id).single();
    if (error || !data) return;
    if (data.role !== me.role || data.role_status !== me.role_status ||
        data.requested_role !== me.requested_role) {
      me = Object.assign({}, me, data);
      activeReport = null;
      renderAuth();
      say(`Your role is now ${roleLabel[me.role] || me.role}.`);
      await loadReports();
      if (me.role === "program" && me.role_status === "approved") { await loadAdmins(); await loadMyProjects(); }
    }
    } finally { rolePollBusy = false; }
  }, 30000);


  // Status filter chips with live counts — the one status control
  // (no duplicate select); aria-pressed carries the state.
  function renderStatusChips() {
    const wrap = $("sbStatusChips"), D = window.SealedScopeDashboard;
    if (!wrap || !D) return;
    const counts = D.statusCounts(reports);
    const current = reportStatusFilter;
    wrap.textContent = "";
    [["", "All"]].concat(D.STATUS_ORDER.map(st => [st, D.statusLabel(st)]))
      .forEach(([value, label]) => {
        if (value && !counts[value] && current !== value) return;
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "chip" + (current === value ? " on" : "");
        chip.setAttribute("aria-pressed", current === value ? "true" : "false");
        chip.append(document.createTextNode(label + " "));
        const c = document.createElement("span");
        c.className = "chip-count"; c.textContent = counts[value] ?? 0;
        chip.appendChild(c);
        chip.onclick = () => {
          reportStatusFilter = value;
          reportsShown = 20;
          loadReports();
        };
        wrap.appendChild(chip);
      });
  }


  // ---- Immunefi logged-in layer: drafts, severity labels ----
  const draftsKey = () => "sealedscope-drafts-v2-" + (me ? me.id : "anon");
  const severityKey = () => "sealedscope-severity-labels-v1-" + (me ? me.id : "anon");
  function readDrafts() {
    const D = window.SealedScopeDashboard;
    if (!me || !D) return [];
    try { return D.parseDrafts(window.localStorage.getItem(draftsKey())); }
    catch (e) { return []; }
  }
  function writeDrafts(rows) {
    try { window.localStorage.setItem(draftsKey(), JSON.stringify(rows)); }
    catch (e) { /* storage off */ }
    paintSubmissionTabs(); renderDrafts();
  }
  function readSeverityLabels() {
    if (!me) return {};
    try {
      const v = JSON.parse(window.localStorage.getItem(severityKey()) || "{}");
      return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch (e) { return {}; }
  }
  function saveSeverityLabel(reportId, severity) {
    if (!me || !reportId) return;
    const labels = readSeverityLabels();
    if (severity) labels[reportId] = String(severity); else delete labels[reportId];
    try { window.localStorage.setItem(severityKey(), JSON.stringify(labels)); }
    catch (e) { /* storage off */ }
  }
  function paintSubmissionTabs() {
    const sub = $("sbTabSubmitted"), dr = $("sbTabDrafts");
    const panelS = $("sbSubmittedPanel"), panelD = $("sbDraftsPanel");
    const isHunter = !!(me && me.role === "researcher");
    const drafts = isHunter ? readDrafts() : [];
    const sc = $("sbTabSubmittedCount"); if (sc) sc.textContent = reports.length;
    const dc = $("sbTabDraftsCount"); if (dc) dc.textContent = drafts.length;
    if (sub) { sub.classList.toggle("on", submissionTab === "submitted");
      sub.setAttribute("aria-selected", submissionTab === "submitted" ? "true" : "false"); }
    if (dr) { dr.classList.toggle("on", submissionTab === "drafts");
      dr.setAttribute("aria-selected", submissionTab === "drafts" ? "true" : "false"); }
    if (panelS) panelS.hidden = isHunter && submissionTab === "drafts";
    if (panelD) panelD.hidden = !(isHunter && submissionTab === "drafts");
  }
  function renderDrafts() {
    const list = $("sbDraftList"), D = window.SealedScopeDashboard;
    if (!list || !D || !me || me.role !== "researcher") return;
    const drafts = readDrafts();
    list.textContent = "";
    if (!drafts.length) {
      list.textContent = "No drafts yet — start a report on a project page and Save draft, or just type: readable fields autosave here on this device.";
      return;
    }
    drafts.forEach(d => {
      const row = document.createElement("div"); row.className = "draft-row";
      const pr = projects.find(x => x.id === d.projectId);
      const main = document.createElement("span"); main.className = "row-main";
      const b = document.createElement("b"); b.className = "row-title";
      b.textContent = D.draftTitle(d);
      const sub = document.createElement("small"); sub.className = "row-sub";
      sub.textContent = (pr ? pr.name : "Project not picked yet") +
        (d.asset ? " · " + d.asset : "") +
        (d.updatedAt ? " · saved " + fmtDateTime(d.updatedAt) : "") +
        " · device only, not submitted";
      main.append(b, sub);
      const acts = document.createElement("span"); acts.className = "btn-row draft-acts";
      const cont = document.createElement("button"); cont.type = "button";
      cont.textContent = "Continue draft";
      cont.onclick = () => continueDraft(d);
      const del = document.createElement("button"); del.type = "button";
      del.className = "retry"; del.textContent = "Delete";
      del.onclick = () => {
        writeDrafts(D.removeDraft(readDrafts(), d.id));
        if (currentDraftId === d.id) currentDraftId = null;
        const st = $("sbDraftStatus"); if (st) st.textContent = "Draft deleted from this device.";
      };
      acts.append(cont, del);
      row.append(main, acts);
      list.appendChild(row);
    });
  }
  function continueDraft(d) {
    currentDraftId = d.id;
    const map = { sbTitle: d.title, sbAsset: d.asset, sbCategory: d.category,
      sbRootCause: d.rootCause, sbCwe: d.cwe, sbSummary: d.summary,
      sbImpact: d.impact, sbSteps: d.steps };
    Object.keys(map).forEach(id => { if ($(id)) $(id).value = map[id] || ""; });
    const pr = projects.find(x => x.id === d.projectId);
    if (pr) {
      openProject(pr);
      // Form mounts in the detail Submit tab; values already sit in
      // the DOM fields, checklist still gates the actual submit.
      setTimeout(() => {
        Object.keys(map).forEach(id => { if ($(id)) $(id).value = map[id] || ""; });
        populateScopeTargets(pr);
        renderSubmitIntel();
        say("Draft restored on " + pr.name + " — complete the checklist, open the Submit tab, then seal severity + ask. Nothing was submitted yet.");
      }, 60);
    } else {
      location.hash = "#/projects";
      say("Draft restored — pick an open project, open its Submit tab, and your text is in the form. Nothing was submitted yet.");
    }
    renderSubmitIntel();
  }
  function saveCurrentDraft(manual) {
    const D = window.SealedScopeDashboard;
    if (!D || !me || me.role !== "researcher") return null;
    const f = submitFields();
    const draft = D.normalizeDraft({ ...f,
      id: currentDraftId || ("draft-" + Date.now().toString(36)),
      projectId: $("sbReportProject")?.value || "",
      updatedAt: Date.now() });
    if (!draft) {
      if (manual) say("Write a title or some report text first — an empty draft is not saved.");
      return null;
    }
    currentDraftId = draft.id;
    writeDrafts(D.upsertDraft(readDrafts(), draft));
    if (manual) say("Draft saved on this device (readable fields only — ask, severity and files are never drafted). Find it under My Submissions → Drafts.");
    return draft;
  }
  // Workflow panel: always visible signed-in, the one next-actions
  // surface. End-to-end role steps, then the three
  // buckets that matter — your move, waiting on others, done — with
  // the most urgent item and nearest real deadline up front.
  function renderWorkflow() {
    const mount = $("sbWorkflow"), D = window.SealedScopeDashboard;
    if (!mount || !D || !me || !D.workflowSummary) return;
    // Waiting/Done fold open-state survives re-renders.
    const foldOpen = {};
    mount.querySelectorAll(".workflow-fold").forEach(d => {
      const t = d.querySelector("summary");
      if (t) foldOpen[t.textContent.replace(/\s*\d+\s*$/, "").trim()] = d.open;
    });
    mount.hidden = false; mount.textContent = "";
    const head = el("div", "workflow-head");
    head.appendChild(el("h3", null, "Next actions"));
    mount.appendChild(head);
    const sum = D.workflowSummary(reports, me.role, disputesByReport, Date.now(), me.id);
    const actions = el("div", "app-actions");
    const act = (label, href, primary) => { const a=el("a", primary?"app-action primary":"app-action", label); a.href=href; actions.appendChild(a); };
    if (me.role === "researcher") { act("Submit new report", "#/projects", true); act("Watchlist", "#/projects"); act("Reputation", "#/leaderboard"); act("Receipt verifier", "#/receipt"); }
    else if (me.role === "program") { act("Create / fund project", "#/program", true); act("Invite Hunters", "#/program"); act("Assign Triagers", "#/program"); act("Audit log", "#/notifications"); }
    else { act("Open triage inbox", "#/admin", true); act("Disputes", "#/disputes"); act("Notifications", "#/notifications"); }
    mount.appendChild(actions);
    if (me.role_status === "pending" && me.requested_role) {
      mount.appendChild(el("p", "workflow-next",
        "Waiting for an approved Project Owner to approve your " +
        (roleLabel[me.requested_role] || me.requested_role) + " request."));
    }
    const grid = el("div", "workflow-buckets");
    const rowFor = (item, terminal) => {
      const b = el("button", "queue-row"); b.type="button";
      const main = el("span", "queue-main");
      const qhead = el("span", "row-head");
      qhead.append(el("b", null, item.report.title),
        el("span", "badge row-flag", item.workflow.label));
      main.append(qhead, el("small", "row-next", item.workflow.next));
      const meta = el("span", "queue-meta",
        (terminal ? "Terminal" : item.workflow.canAct ? "You" : item.workflow.actor) +
        " · " + item.workflow.deadlineText);
      b.append(main, meta);
      b.onclick=()=>{
        if (item.report.id) { openReport(item.report.id); return; }
        // No report id (Owner setup / starter): still navigate to
        // the real destination — never a dead click.
        const a = item.action || {};
        if (a.hash) { location.hash = a.hash; return; }
        const C = window.SealedScopeClean17 || window.SealedScopeClean16;
        if (C && C.go) C.go(a.tab || "reports", a.fold || null,
          a.focus || null);
      }; return b;
    };
    // clean11: Act now is one short list (max 3). Waiting/Done are
    // closed folds with counts — the full list lives in its tab.
    const bucket = (title, items, empty, terminal) => {
      const box = el("section", "workflow-bucket is-now");
      const h = el("h4", null, title + " "); h.appendChild(el("span","chip-count",String(items.length))); box.appendChild(h);
      if (!items.length) box.appendChild(el("p","queue-empty",empty));
      items.slice(0,3).forEach(x=>box.appendChild(rowFor(x,terminal)));
      if (items.length>3) {
        const more = el("button", "queue-more", "+" + (items.length-3) + " more — open the full list");
        more.type = "button"; box.appendChild(more);
      }
      return box;
    };
    const foldBucket = (title, items, empty, terminal) => {
      const d = el("details", "workflow-bucket workflow-fold");
      const s = el("summary", null, title + " ");
      s.appendChild(el("span","chip-count",String(items.length)));
      d.appendChild(s);
      if (foldOpen[title]) d.open = true;
      if (!items.length) d.appendChild(el("p","queue-empty",empty));
      items.slice(0,5).forEach(x=>d.appendChild(rowFor(x,terminal)));
      if (items.length>5) {
        const more = el("button", "queue-more", "+" + (items.length-5) + " more — open the full list");
        more.type = "button"; d.appendChild(more);
      }
      return d;
    };
    let youItems = sum.you.slice();
    if (me.role === "program") {
      // Setup rows keep project order (no unshift reversal) and
      // lead the list; click lands on Projects + the project list.
      const setup = myProjects
        .map(pr=>({pr,w:D.projectWorkflow(pr,reports,Date.now())}))
        .filter(x=>x.w.canAct && x.w.actorKey==="owner").slice(0,3)
        .map(x=>({report:{id:"",title:x.pr.name},
          action:{tab:"projects",focus:"sbMyProjects"},
          workflow:{label:"Project setup",next:"Deploy the vault with your wallet — caps and Triager lock at deploy. Hunters cannot be paid until the vault exists.",canAct:true,actor:"You",deadlineText:"no fixed deadline"}}));
      youItems = setup.concat(youItems);
    }
    if (!reports.length && !myProjects.length && !youItems.length)
      youItems=[{report:{id:"",title:me.role==="program"?"Create your first project":me.role==="admin"?"Wait for project assignment":"Submit your first sealed report"},
        action:me.role==="program"?{tab:"projects",fold:"wsCreateFold",focus:"sbProjName"}
          :me.role==="admin"?{tab:"reports"}:{hash:"#/projects"},
        workflow:{label:"Start",next:me.role==="admin"?"A Project Owner assigns you to a project — open the queue":"Use the primary action above",canAct:true,actor:"You",deadlineText:"none"}}];
    grid.appendChild(bucket("You act now", youItems, "Nothing needs you right now.", false));
    const folds = el("div", "workflow-folds");
    folds.appendChild(foldBucket("Waiting on others", sum.waiting, "Nothing waiting on anyone else.", false));
    folds.appendChild(foldBucket("Done", sum.done, "Nothing closed yet.", true));
    grid.appendChild(folds);
    mount.appendChild(grid);
  }
  // Report detail stepper: Submitted → Triage → Decision →
  // Payout/retest, current step lit, plus next/who/deadline.
  function workflowDetailBox(report) {
    const D = window.SealedScopeDashboard;
    const w = D.workflowFor(report, me.role, disputesByReport, Date.now(), me.id);
    const box = el("div", "workflow-detail");
    box.setAttribute("aria-label", "Report workflow");
    const ol = el("ol", "workflow-steps workflow-report-steps");
    w.steps.forEach((label, i) => {
      const li = el("li", i < w.stage ? "done" : i === w.stage ? "current" : "");
      if (i === w.stage) li.setAttribute("aria-current", "step");
      li.append(el("span", "welcome-mark", i < w.stage ? "✓" : i === w.stage ? "●" : "○"),
        el("b", null, label));
      ol.appendChild(li);
    });
    box.appendChild(ol);
    const dl = el("dl", "workflow-facts");
    [["Next", w.next], ["Who", w.canAct ? "You" : w.actor],
     ["Deadline", w.deadlineText]].forEach(([k, v]) => {
      const row = el("div", "workflow-fact");
      row.append(el("dt", null, k), el("dd", null, v));
      dl.appendChild(row);
    });
    box.appendChild(dl);
    return box;
  }
  function renderSettingsPayments() {
    const body = $("sbSettingsPaymentsBody"), D = window.SealedScopeDashboard;
    const walletState = $("sbSettingsWalletState");
    if (walletState && me) {
      const connected = $("walletAddress") && !$("walletAddress").hidden
        ? $("walletAddress").textContent : "";
      walletState.textContent = "Saved wallet: " +
        (me.wallet_address ? shortAddr(me.wallet_address) : "not set") +
        " · Connected wallet: " + (connected || "not connected") +
        ". Connecting shares your address only — no transaction, no signature.";
    }
    if (!body || !D || !me) return;
    const counts = D.submissionCounts(reports, disputesByReport);
    body.textContent = "";
    const lines = me.role === "researcher" ? [
      ["Payout wallet", me.wallet_address ? shortAddr(me.wallet_address) : "Not set — save it above before you claim"],
      ["Ready to claim", counts.payoutReady + " approved report(s)"],
      ["Collected once", counts.payoutCollected + " payout(s) — amount sealed, receipt decryptable by you"],
      ["Mediation", counts.mediationOpen + " open · " + counts.mediationResolved + " resolved"]]
      : me.role === "program" ? [
      ["Vault funding", myProjects.filter(pr => pr.vault_address).length + " of " + myProjects.length + " project(s) with a vault"],
      ["Ready / collected", counts.payoutReady + " ready · " + counts.payoutCollected + " collected (amounts sealed from you)"],
      ["Mediation", counts.mediationOpen + " open · " + counts.mediationResolved + " resolved"]]
      : [
      ["Payout handling", "None — you approve a tier blind; the vault pays min(ask, cap) once"],
      ["Ready / collected", counts.payoutReady + " ready · " + counts.payoutCollected + " collected in your queue"],
      ["Mediation", counts.mediationOpen + " open · " + counts.mediationResolved + " resolved"]];
    lines.forEach(([k, v]) => {
      const row = document.createElement("div"); row.className = "profile-line";
      const a = document.createElement("span"); a.textContent = k;
      const b = document.createElement("b"); b.textContent = v;
      row.append(a, b); body.appendChild(row);
    });
  }
  function populateScopeTargets(pr) {
    const sel = $("sbScopeTarget"), D = window.SealedScopeDashboard;
    if (!sel || !D) return;
    const keep = sel.value;
    sel.textContent = "";
    const first = document.createElement("option");
    first.value = ""; first.textContent = pr
      ? "Pick a listed in-scope target…" : "Open a project to list its targets…";
    sel.appendChild(first);
    if (pr) D.scopeTargets(pr.scope, pr.out_of_scope)
      .filter(t => t.kind === "in").forEach(t => {
        const op = document.createElement("option");
        op.value = t.target;
        op.textContent = t.type + " · " + t.target;
        sel.appendChild(op);
      });
    if (keep) sel.value = keep;
  }

  // Audit timeline in report detail: submitted + every logged
  // decision with its written reason. Selects decision/reason/time
  // only — tier is sealed and never fetched for display.
  async function loadTimeline(id) {
    const det = $("sbReportDetail"), D = window.SealedScopeDashboard;
    if (!det || !D || !activeReportRow) return;
    let decisions = [];
    try {
      const { data, error } = await sb.from("report_decisions")
        .select("decision,reason,created_at").eq("report_id", id)
        .order("created_at", { ascending: true });
      if (!error && data) decisions = data;
    } catch (e) { /* pre-migration RLS: timestamp fallback below */ }
    if (activeReport !== id) return;
    det.querySelector(".timeline-wrap")?.remove();
    const wrap = document.createElement("div"); wrap.className = "timeline-wrap";
    const h = document.createElement("h4"); h.textContent = "Audit timeline";
    const ol = document.createElement("ol"); ol.className = "timeline";
    D.timelineEvents(activeReportRow, decisions).forEach(ev => {
      const li = document.createElement("li");
      const head = document.createElement("div"); head.className = "tl-head";
      head.appendChild(statusPill(ev.decision));
      const time = document.createElement("time");
      time.textContent = fmtDateTime(ev.at);
      head.appendChild(time);
      li.appendChild(head);
      if (ev.reason) {
        const r = document.createElement("p"); r.className = "tl-reason";
        r.textContent = ev.reason; li.appendChild(r);
      }
      ol.appendChild(li);
    });
    wrap.append(h, ol);
    det.appendChild(wrap);
  }

  // Hunter payout history (dashboard, researcher only): ready to
  // claim vs collected once. No amounts — sealed on-chain.
  function renderClaimHistory() {
    const block = $("sbClaimHistoryBlock"), listEl = $("sbClaimHistory");
    const D = window.SealedScopeDashboard;
    if (!block || !listEl || !D || !me) return;
    const isHunter = me.role === "researcher";
    block.hidden = !isHunter;
    if (!isHunter) return;
    const rows = D.claimHistory(reports, me.id);
    listEl.textContent = "";
    if (!rows.length) {
      const empty = el("div", "empty-state overview-empty");
      empty.append(el("b", null, "No payouts yet"),
        el("p", "hint small",
          "An approved report appears here ready to claim once, then stays as collected history. Amounts stay sealed — only you can decrypt your receipt."));
      const browse = el("a", "dash-cta empty-cta", "Browse opportunities");
      browse.href = "#/projects";
      empty.appendChild(browse);
      listEl.appendChild(empty);
      return;
    }
    rows.forEach(({ report: r, state, at }) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "sb-report";
      const ref = V() ? V().parseSealedRef(r.sealed_ask_ref) : null;
      b.appendChild(reportRow(r.title,
        D.projectName(r) + (at ? " · " + fmtDate(at) : "") +
        (ref ? " · vault " + ref.vault.slice(0, 10) + "…" : ""),
        r.status, state === "collected" ? "Collected once" : "Ready to claim",
        D.workflowLine ? D.workflowLine(r, me.role, disputesByReport, Date.now(), me.id) : ""));
      b.onclick = () => openReport(r.id);
      listEl.appendChild(b);
    });
  }

  // ---- Bulk triage + saved views (Triager queue) ----------------
  // Bulk runs the existing per-report RPCs one item at a time:
  // assign_report for assignment, triage_report (CAS expected
  // status + written reason) for triaging/needs_info. There is no
  // bulk approve/reject/claim anywhere — those stay on-chain per
  // report with server tx verification. Partial failure is shown
  // per item and failed items stay selected for retry.
  const isTriagerNow = () => !!(me && me.role === "admin" && me.role_status === "approved");

  function renderBulkBar() {
    const bar = $("sbBulkBar"), D = window.SealedScopeDashboard;
    if (!bar || !D) return;
    bar.hidden = !isTriagerNow();
    if (!isTriagerNow()) return;
    // Drop selections that no longer exist / are no longer open.
    bulkSelected.forEach(id => {
      const r = reports.find(x => x.id === id);
      if (!r || !D.bulkAssignEligible(r)) { bulkSelected.delete(id); bulkReasons.delete(id); }
    });
    const count = $("sbBulkCount");
    if (count) count.textContent = bulkSelected.size + " selected";
    const sel = $("sbBulkAssignee");
    if (sel) {
      const keep = sel.value;
      sel.textContent = "";
      const o = document.createElement("option");
      o.value = ""; o.textContent = "Pick a Triager…"; sel.appendChild(o);
      const meOpt = document.createElement("option");
      meOpt.value = me.id; meOpt.textContent = "Me (" + (me.display_name || me.email || "Triager") + ")";
      sel.appendChild(meOpt);
      assignableTriagers.filter(t => t.id !== me.id).forEach(t => {
        const op = document.createElement("option");
        op.value = t.id;
        op.textContent = personLabel(t, "Triager");
        sel.appendChild(op);
      });
      if (keep) sel.value = keep;
    }
    renderBulkReasons();
  }

  function renderBulkReasons() {
    const wrap = $("sbBulkReasons"), D = window.SealedScopeDashboard;
    if (!wrap || !D) return;
    wrap.textContent = "";
    if (!bulkSelected.size) {
      wrap.textContent = "No reports selected yet — tick open reports in the list below.";
      return;
    }
    bulkSelected.forEach(id => {
      const r = reports.find(x => x.id === id);
      if (!r) return;
      const row = document.createElement("div");
      row.className = "bulk-reason-row";
      const label = document.createElement("label");
      label.textContent = r.title + " · " + D.statusLabel(r.status) +
        " — reason for this report (required)";
      const input = document.createElement("input");
      input.type = "text"; input.maxLength = 1000;
      input.placeholder = "Why this move, for this report… (never the ask)";
      input.value = bulkReasons.get(id) || "";
      input.setAttribute("aria-label", "Bulk reason for " + r.title);
      input.addEventListener("input", () => bulkReasons.set(id, input.value));
      row.append(label, input);
      wrap.appendChild(row);
    });
  }

  function renderBulkResults(results, verb) {
    const wrap = $("sbBulkResults"), D = window.SealedScopeDashboard;
    if (!wrap || !D) return;
    const sum = D.bulkSummary(results);
    wrap.textContent = "";
    const head = document.createElement("p");
    head.className = "hint small";
    head.textContent = verb + ": " + sum.done + "/" + sum.total + " done" +
      (sum.failed ? ", " + sum.failed + " failed — still selected below, fix and retry." : " ✓");
    wrap.appendChild(head);
    results.forEach(res => {
      const row = document.createElement("div");
      row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.className = res.ok ? "bulk-result-ok" : "bulk-result-fail";
      label.textContent = (res.ok ? "✓ " : "✗ ") + res.title +
        (res.ok ? "" : " — " + res.error);
      row.appendChild(label);
      wrap.appendChild(row);
    });
  }

  async function loadAssignableTriagers() {
    if (!isTriagerNow()) return;
    const { data, error } = await sb.rpc("list_assignable_triagers");
    if (!error && data) assignableTriagers = data;
    renderBulkBar();
  }

  async function bulkAssign() {
    const D = window.SealedScopeDashboard;
    if (!isTriagerNow() || !D) return;
    const target = $("sbBulkAssignee")?.value || "";
    if (!bulkSelected.size) { say("Select at least one open report first."); return; }
    if (!target) { say("Pick who to assign the selected reports to."); return; }
    const btn = $("sbBulkAssign"); if (btn) btn.disabled = true;
    const results = [];
    try {
      for (const id of [...bulkSelected]) {
        const r = reports.find(x => x.id === id);
        if (!r || !D.bulkAssignEligible(r)) {
          results.push({ id, title: r ? r.title : id, ok: false,
            error: "no longer in the open queue" });
          continue;
        }
        const { error } = await sb.rpc("assign_report",
          { p_report_id: id, p_assigned_to: target });
        results.push({ id, title: r.title, ok: !error,
          error: error ? error.message : "" });
      }
    } finally { if (btn) btn.disabled = false; }
    const sum = D.bulkSummary(results);
    results.filter(r => r.ok).forEach(r => {
      bulkSelected.delete(r.id); bulkReasons.delete(r.id);
    });
    renderBulkResults(results, "Bulk assign");
    say("Bulk assign: " + sum.done + "/" + sum.total + " assigned" +
      (sum.failed ? ", " + sum.failed + " failed (see list — target must be a Triager assigned to each report's project)." : "."));
    await loadReports();
  }

  async function bulkApplyStatus() {
    const D = window.SealedScopeDashboard;
    if (!isTriagerNow() || !D) return;
    const status = $("sbBulkStatus")?.value || "";
    const items = [...bulkSelected].map(id => ({
      report: reports.find(x => x.id === id),
      reason: (bulkReasons.get(id) || "").trim(),
    }));
    const plan = D.bulkPlan(items, status);
    if (!plan.ok) {
      const first = plan.errors[0];
      say(!items.length ? "Select at least one open report first."
        : "Bulk " + status + " blocked: " + plan.errors.length +
          " problem(s) — first: " + (first ? first.error : "invalid plan") +
          ". Every selected report needs its own written reason.");
      renderBulkReasons();
      return;
    }
    const btn = $("sbBulkApplyStatus"); if (btn) btn.disabled = true;
    const results = [];
    try {
      for (const it of items) {
        const { error } = await sb.rpc("triage_report", {
          p_report_id: it.report.id,
          p_status: status,
          p_reason: it.reason,
          p_duplicate_of: null,
          p_category: status === "needs_info" ? "needs_info" : null,
          p_expected_status: it.report.status,
        });
        results.push({ id: it.report.id, title: it.report.title,
          ok: !error, error: error ? error.message : "" });
      }
    } finally { if (btn) btn.disabled = false; }
    const sum = D.bulkSummary(results);
    results.filter(r => r.ok).forEach(r => {
      bulkSelected.delete(r.id); bulkReasons.delete(r.id);
    });
    renderBulkResults(results, "Bulk " + D.statusLabel(status));
    say("Bulk " + D.statusLabel(status) + ": " + sum.done + "/" + sum.total +
      " moved" + (sum.failed ? ", " + sum.failed + " failed and still selected." : "."));
    await loadReports();
  }

  // Saved views: device-local per account. Applying one only sets
  // the filter controls; RLS still decides what rows exist.
  const viewsKey = () => "sealedscope.savedViews." + (me ? me.id : "anon");
  function loadViews() {
    const D = window.SealedScopeDashboard;
    if (!D || !me) return [];
    try { return D.parseViews(window.localStorage.getItem(viewsKey())); }
    catch (e) { return []; }
  }
  function storeViews(views) {
    try { window.localStorage.setItem(viewsKey(), JSON.stringify(views)); }
    catch (e) { /* storage off */ }
  }
  function currentView(name) {
    return { name,
      status: reportStatusFilter,
      projectId: $("sbReportProjectFilter")?.value || "",
      search: $("sbReportSearch")?.value || "",
      queue: $("sbQueueFilter")?.value || "all",
      sort: $("sbReportSort")?.value || "queue" };
  }
  function applyView(view) {
    const D = window.SealedScopeDashboard;
    const v = D ? D.normalizeView(view) : null;
    if (!v) return;
    reportStatusFilter = v.status;
    if ($("sbReportProjectFilter")) $("sbReportProjectFilter").value = v.projectId;
    if ($("sbReportSearch")) $("sbReportSearch").value = v.search;
    if ($("sbQueueFilter")) $("sbQueueFilter").value = v.queue;
    if ($("sbReportSort")) $("sbReportSort").value = v.sort;
    reportsShown = 20;
    const st = $("sbViewStatus");
    if (st) st.textContent = "View applied: " + v.name;
    loadReports();
  }
  function renderSavedViews() {
    const wrap = $("sbSavedViews"), list = $("sbViewList");
    if (!wrap || !list) return;
    wrap.hidden = !isTriagerNow();
    if (!isTriagerNow()) return;
    const views = loadViews();
    list.textContent = "";
    if (!views.length) {
      list.textContent = "No saved views on this device yet — set filters, name them, save.";
      return;
    }
    views.forEach(v => {
      const row = document.createElement("div");
      row.className = "sb-admin-row";
      const label = document.createElement("span");
      const D = window.SealedScopeDashboard;
      label.textContent = v.name + " · " +
        (v.status ? D.statusLabel(v.status) : "All statuses") +
        (v.projectId ? " · one project" : "") +
        (v.search ? " · “" + v.search + "”" : "") +
        " · queue " + v.queue + " · sort " + v.sort;
      const acts = document.createElement("span");
      acts.className = "acts";
      const apply = document.createElement("button");
      apply.type = "button"; apply.textContent = "Apply";
      apply.onclick = () => applyView(v);
      const del = document.createElement("button");
      del.type = "button"; del.textContent = "Delete";
      del.onclick = () => {
        storeViews(loadViews().filter(x =>
          x.name.toLowerCase() !== v.name.toLowerCase()));
        renderSavedViews();
      };
      acts.append(apply, del);
      row.append(label, acts);
      list.appendChild(row);
    });
  }

  // ---- Internal notes (Triager-only lane) -----------------------
  // RLS limits this table to Triagers assigned to the report's
  // project; Hunter/Owner/anon cannot read it at all. The panel
  // only renders for Triagers, and edit/delete only on own notes.
  async function loadInternalNotes(id) {
    const det = $("sbReportDetail"), D = window.SealedScopeDashboard;
    if (!det || !D || !isTriagerNow()) return;
    det.querySelector(".internal-notes")?.remove();
    const wrap = document.createElement("div");
    wrap.className = "internal-notes";
    const h = document.createElement("h4");
    h.textContent = "Internal notes (Triagers only)";
    const hint = document.createElement("p");
    hint.className = "hint small";
    hint.textContent = "Private to Triagers assigned to this project — the Hunter and Project Owner cannot read these. Max " +
      D.NOTE_MAX + " characters. Never paste asks, amounts or secrets.";
    const list = document.createElement("div");
    list.className = "sb-reports";
    list.textContent = "Loading notes…";
    const input = document.createElement("textarea");
    input.maxLength = D.NOTE_MAX;
    input.placeholder = "Internal note for assigned Triagers…";
    input.setAttribute("aria-label", "New internal note");
    const add = document.createElement("button");
    add.type = "button"; add.className = "btn-block";
    add.textContent = "Add internal note";
    const status = document.createElement("p");
    status.className = "hint small"; status.setAttribute("role", "status");
    wrap.append(h, hint, list, input, add, status);
    det.appendChild(wrap);

    const render = notes => {
      list.textContent = "";
      if (!notes.length) { list.textContent = "No internal notes yet."; return; }
      notes.forEach(note => {
        const card = document.createElement("div");
        card.className = "internal-note";
        const meta = document.createElement("span");
        meta.className = "note-meta";
        meta.textContent = (note.author_id === me.id ? "You" : "Triager " +
          String(note.author_id).slice(0, 8) + "…") + " · " +
          fmtDateTime(note.created_at) +
          (note.updated_at && note.updated_at !== note.created_at ? " · edited" : "");
        const body = document.createElement("p");
        body.textContent = note.body;
        card.append(meta, body);
        if (note.author_id === me.id) {
          const acts = document.createElement("span");
          acts.className = "acts";
          const edit = document.createElement("button");
          edit.type = "button"; edit.textContent = "Edit";
          edit.onclick = () => {
            const ta = document.createElement("textarea");
            ta.maxLength = D.NOTE_MAX; ta.value = note.body;
            ta.setAttribute("aria-label", "Edit internal note");
            const save = document.createElement("button");
            save.type = "button"; save.textContent = "Save note";
            save.onclick = async () => {
              const err = D.noteError(ta.value);
              if (err) { status.textContent = err; return; }
              const { error } = await sb.from("report_internal_notes")
                .update({ body: ta.value.trim() }).eq("id", note.id);
              if (error) { status.textContent = "Edit failed: " + error.message; return; }
              loadInternalNotes(id);
            };
            card.replaceChildren(meta, ta, save);
          };
          const del = document.createElement("button");
          del.type = "button"; del.textContent = "Delete";
          del.onclick = async () => {
            const { error } = await sb.from("report_internal_notes")
              .delete().eq("id", note.id);
            if (error) { status.textContent = "Delete failed: " + error.message; return; }
            loadInternalNotes(id);
          };
          acts.append(edit, del);
          card.appendChild(acts);
        }
        list.appendChild(card);
      });
    };

    add.onclick = async () => {
      const err = D.noteError(input.value);
      if (err) { status.textContent = err; return; }
      add.disabled = true;
      const { error } = await sb.from("report_internal_notes")
        .insert({ report_id: id, author_id: me.id, body: input.value.trim() });
      add.disabled = false;
      if (error) {
        status.textContent = /relation|schema cache|404/i.test(error.message || "")
          ? "Internal notes need supabase/migration-triage-tools.sql run once in the Supabase SQL Editor."
          : "Add failed: " + error.message;
        return;
      }
      loadInternalNotes(id);
    };

    const { data, error } = await sb.from("report_internal_notes")
      .select("id,report_id,author_id,body,created_at,updated_at")
      .eq("report_id", id).order("created_at", { ascending: true });
    if (activeReport !== id) return;
    if (error) {
      list.textContent = /relation|schema cache|404/i.test(error.message || "")
        ? "Internal notes unavailable — run supabase/migration-triage-tools.sql once in the Supabase SQL Editor."
        : "Notes failed to load: " + error.message;
      return;
    }
    render(data || []);
  }


  function isManagedNow() {
    return !!(me && me.role_status === "approved" &&
      (me.role === "program" || me.role === "admin"));
  }
  function renderManagedTriage() {
    const panel = $("sbManagedTriage"), D = window.SealedScopeDashboard;
    if (!panel || !D) return;
    panel.hidden = !isManagedNow();
    if (!isManagedNow()) return;
    const m = D.managedMetrics(reports, myProjects, disputesByReport, Date.now());
    const grid = $("sbManagedMetrics");
    if (grid) {
      grid.textContent = "";
      const pct = v => v === null ? "—" : Math.round(v * 100) + "%";
      [["SLA overdue", m.overdue], ["Due soon", m.dueSoon],
       ["Unassigned", m.unassigned], ["Spam risk", m.spamRisk],
       ["Out-of-scope signal", m.outOfScope], ["Duplicate risk", m.duplicateRisk],
       ["Escalate", m.escalate], ["Reopen candidates", m.reopenable],
       ["Mediation open", m.mediationOpen], ["Valid rate", pct(m.validRate)],
       ["Vaults / no vault", m.vaults + " / " + m.noVault],
       ["Paused programs", m.paused],
       ["Payout ready / collected", m.payoutReady + " / " + m.payoutCollected]]
        .filter(([label,v],i)=>i===0 || !(v===0 || v==="0%" || v==="0 / 0"))
        .forEach(([label,v])=>grid.appendChild(statBox(label,v)));
    }
    const sel = $("sbTriageTemplate");
    if (sel && !sel.options.length) {
      D.quickActionsFor(me.role, activeReportRow, disputesByReport).forEach(id => {
        const t = D.triageTemplate(id); if (!t) return;
        const op = document.createElement("option");
        op.value = t.id; op.textContent = t.label; sel.appendChild(op);
      });
    }
    const st = $("sbManagedStatus");
    if (st) st.textContent = m.escalate
      ? m.escalate + " report(s) need escalation (SLA overdue, unassigned or mediation open). Pick the Escalate lane, open one, then use quick actions."
      : "No escalation lane right now. Spam/scope flags are signals only — check proof before any decision.";
  }
  function fillTriageTemplate(id) {
    const D = window.SealedScopeDashboard;
    const t = D && D.triageTemplate(id);
    const st = $("sbQuickStatus");
    if (!t) { if (st) st.textContent = "Pick a template first."; return null; }
    if (!activeReportRow) {
      if (st) st.textContent = "Open a report first, then fill the template.";
      return null;
    }
    if (me.role === "admin" && t.status && $("sbStatusSelect"))
      $("sbStatusSelect").value = t.status;
    if (me.role === "admin" && t.category && $("sbDecisionCategory"))
      $("sbDecisionCategory").value = t.category.replace(/_/g, "-") === "not-applicable"
        ? "not-applicable" : t.category;
    if (me.role === "admin" && t.reason && $("sbDecisionReason"))
      $("sbDecisionReason").value = t.reason;
    if (t.chat && $("sbChatInput")) {
      $("sbChatInput").value = t.chat;
      $("sbChatInput").dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (st) st.textContent = "Template filled: " + t.label +
      ". Review the fields — nothing was submitted. Triagers press Apply lifecycle status; chat sends only when you press Send.";
    return t;
  }

  async function loadReports() {
    const listEl = $("sbReports");
    if (listEl && !reports.length) listEl.textContent = "Loading reports…";
    // Widest select first; fall back stepwise pre-migration
    // (triage-lifecycle, then platform-gaps sla_days).
    const selects = [
      "id,title,summary,status,created_at,updated_at,researcher_id,project_id,sealed_ask_ref," +
        "duplicate_of,assigned_to,decision_category,status_reason,fix_note,retest_count," +
        "first_triaged_at,decided_at,retest_requested_at,resolved_at,status_changed_at," +
        "asset,category,impact,steps,root_cause,cwe_id,projects(name,slug,status,vault_address,sla_days,scope,out_of_scope,submissions_open,visibility)",
      "id,title,summary,status,created_at,researcher_id,project_id,sealed_ask_ref,projects(name,vault_address,sla_days)",
      "id,title,summary,status,created_at,researcher_id,project_id,sealed_ask_ref,projects(name,vault_address)",
    ];
    let data = null, error = null;
    for (const cols of selects) {
      try {
        ({ data, error } = await withTimeout(sb.from("reports")
          .select(cols).order("created_at", { ascending: false })));
      } catch (e) { error = e; }
      if (!error) break;
      if (!/duplicate_of|assigned_to|decision_category|status_reason|fix_note|retest|first_triaged|decided_at|resolved_at|status_changed|sla_days|asset|category|impact|steps|root_cause|cwe_id|column|schema cache/i
          .test(error.message || "")) break;
    }
    if (error) {
      say("Could not load reports: " + error.message);
      listError(listEl, "Reports could not load (" + error.message + ").", loadReports);
      return;
    }
    reports = dedupeById(data);
    // Mediation map for My Submissions filters/rows: RLS scopes
    // disputes to participants; failure = honest "none known".
    disputesByReport = {};
    try {
      const dr = await withTimeout(sb.from("report_disputes")
        .select("report_id,status").order("created_at", { ascending: false }));
      if (!dr.error && Array.isArray(dr.data)) dr.data.forEach(d => {
        if (!disputesByReport[d.report_id]) disputesByReport[d.report_id] = d;
      });
    } catch (e) { /* mediation filter reads none until table loads */ }
    renderStatusChips();
    paintSubmissionTabs(); renderDrafts();
    if (activeReport) activeReportRow = reports.find(r => r.id === activeReport) || activeReportRow;
    const list = $("sbReports");
    list.textContent = "";
    if (!reports.length) {
      list.textContent = me.role === "researcher"
        ? "No submitted reports yet — open a project in Opportunities, or check the Drafts tab."
        : "No reports yet.";
    }
    const D = window.SealedScopeDashboard;
    // Project filter options come from the RLS-scoped rows already
    // loaded — a Triager only ever sees their assigned projects.
    const projSel = $("sbReportProjectFilter");
    if (projSel) {
      const keep = projSel.value;
      const byId = new Map();
      reports.forEach(r => {
        if (r.project_id) byId.set(r.project_id, r.projects?.name || "Project");
      });
      projSel.textContent = "";
      const all = document.createElement("option");
      all.value = ""; all.textContent = "All projects";
      projSel.appendChild(all);
      [...byId.entries()].sort((a, b) => a[1].localeCompare(b[1]))
        .forEach(([id, name]) => {
          const op = document.createElement("option");
          op.value = id; op.textContent = name;
          projSel.appendChild(op);
        });
      if (keep && byId.has(keep)) projSel.value = keep;
    }
    const q = ($("sbReportSearch")?.value || "").toLowerCase();
    const f = reportStatusFilter;
    const qf = $("sbQueueFilter")?.value || "all";
    const pf = isTriagerNow() ? ($("sbReportProjectFilter")?.value || "") : "";
    const sort = isTriagerNow() ? ($("sbReportSort")?.value || "queue") : "queue";
    // Immunefi logged-in filters, sealed-safe: status + mediation
    // (dispute lane) + payout claim state for every role; severity
    // only via the Hunter's device-local label (never server data).
    let shown = D ? D.filterSubmissions(reports, {
        query: q, status: f, projectId: pf,
        severity: me.role === "researcher" ? ($("sbSeverityFilter")?.value || "") : "",
        mediation: $("sbMediationFilter")?.value || "",
        payout: $("sbPayoutFilter")?.value || ""
      }, disputesByReport, readSeverityLabels())
      : reports.filter(r => !f || r.status === f);
    if (D) shown = D.sortReports(
      isTriagerNow() ? D.queueFilter(shown, qf, Date.now(), me.id) : shown,
      sort, Date.now(), me.id);
    if (D && isManagedNow()) shown = D.managedFilter(shown,
      $("sbManagedLane")?.value || "", $("sbManagedCategory")?.value || "",
      disputesByReport, Date.now());
    if (reports.length && !shown.length)
      list.textContent = "No submissions match these filters — clear status, severity, mediation, payout or managed lane to see more.";
    const repSig = JSON.stringify([me ? me.id : "anon", q, f, qf, pf, sort,
      $("sbSeverityFilter")?.value || "", $("sbMediationFilter")?.value || "",
      $("sbPayoutFilter")?.value || "", $("sbManagedLane")?.value || "",
      $("sbManagedCategory")?.value || ""]);
    if (repSig !== reportPageSig) {
      reportPageSig = repSig; reportsShown = 20;
      reportPageIssuedAt = Date.now();
    }
    const totalShown = shown.length;
    shown = shown.slice(0, reportsShown);
    const moreBtn = $("sbReportsMore");
    if (moreBtn) {
      moreBtn.hidden = totalShown <= reportsShown;
      moreBtn.textContent = "Load more reports (" + shown.length + "/" + totalShown + ")";
    }
    shown.forEach(r => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sb-report" + (activeReport === r.id ? " on" : "");
      b.setAttribute("data-report-id", String(r.id));
      // Approved tier is never shown: it stays sealed (see AUDIT.md).
      const ageD = D ? D.ageDays(r) : Math.max(0, Math.floor((Date.now() - new Date(r.created_at)) / 864e5));
      // No separate SLA meta: the workflow line already ends with
      // the deadline — showing both was the same fact twice.
      const sla = "";
      const asg = r.assigned_to ? (r.assigned_to === me.id ? " · assigned to you" : " · assigned") :
        (D && D.TRIAGE_OPEN.includes(r.status) ? " · unassigned" : "");
      const dup = r.status === "duplicate" && r.duplicate_of
        ? " · duplicate of " + String(r.duplicate_of).slice(0, 8) + "…" : "";
      const wfLine = D && D.workflowLine
        ? D.workflowLine(r, me.role, disputesByReport, Date.now(), me.id) : "";
      const dupFlag = (me.role === "admin" || me.role === "program") && TI() &&
        TI().possibleDuplicates(r, reports).length
        ? " · possible duplicate" : "";
      const med = D ? D.mediationState(r, disputesByReport) : "none";
      const medFlag = med === "open" ? " · mediation open"
        : med === "resolved" ? " · mediation resolved" : "";
      const pay = D ? D.payoutState(r) : "none";
      const payFlag = pay === "ready" ? " · payout ready to claim"
        : pay === "collected" ? " · payout collected once" : "";
      const sevLabel = me.role === "researcher" && D
        ? D.SEVERITY_LABELS[readSeverityLabels()[r.id]] : "";
      const sevFlag = sevLabel ? " · my severity label: " + sevLabel : "";
      const sig = D && isManagedNow()
        ? D.triageSignal(r, reports, disputesByReport, Date.now()) : null;
      const sigFlags = sig ? [
        sig.spamRisk ? "Spam risk " + sig.spamScore : "",
        sig.scope === "out" ? "Out-of-scope signal" : "",
        sig.duplicateRisk ? "Duplicate risk" : "",
        sig.sla === "due_soon" ? "SLA due soon" : "",
        sig.escalate ? "Escalate" : "",
        sig.reopenable ? "Reopen candidate" : ""
      ].filter(Boolean) : [];
      const flags = [r.category ? "Category: " + r.category : "",
        dupFlag ? "Possible duplicate" : "",
        medFlag ? medFlag.replace(/^ · /, "") : "",
        payFlag ? payFlag.replace(/^ · /, "") : "",
        sevFlag ? sevFlag.replace(/^ · my severity label: /, "Severity: ") : ""
      ].concat(sigFlags).filter(Boolean);
      b.appendChild(reportRow(r.title,
        `${r.projects?.name ? r.projects.name + " · " : ""}${fmtDate(r.created_at)} · ${ageD}d old${asg}${dup}`,
        r.status, "", wfLine, flags));
      b.onclick = () => openReport(r.id);
      if (isTriagerNow() && D && D.bulkAssignEligible(r)) {
        const wrapRow = document.createElement("div");
        wrapRow.className = "sb-report-wrap";
        const checkWrap = document.createElement("label");
        checkWrap.className = "bulk-check";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.checked = bulkSelected.has(r.id);
        check.setAttribute("aria-label", "Select for bulk triage: " + r.title);
        check.addEventListener("change", () => {
          if (check.checked) bulkSelected.add(r.id);
          else { bulkSelected.delete(r.id); bulkReasons.delete(r.id); }
          renderBulkBar();
        });
        checkWrap.appendChild(check);
        wrapRow.append(checkWrap, b);
        list.appendChild(wrapRow);
      } else {
        list.appendChild(b);
      }
    });
    visibleReportIds = shown.map(r => r.id);
    renderBulkBar();
    renderManagedTriage();
    renderSavedViews();
    renderDashboard();
    renderClaimHistory();
    renderRetestTools();
    populateDuplicateOptions();
    renderPossibleDuplicates();
    renderSubmitIntel();
    applyGate(); // role tools follow profiles.role, refreshed on every load
  }

  // Role dashboard over the RLS-scoped report list already loaded.
  // Hunter: own submission history. Project Owner: incoming reports
  // to their projects (never "submission history" — Owners don't
  // submit). Triager: reports in assigned projects / their queue.
  // Auditor has no account and never sees this panel. Amounts never
  // render here.
  const DASH_COPY = {
    researcher: { title: "My dashboard",
      projects: "Projects", total: "Submissions",
      hint: "Your submission history, projects and triage deadlines (submitted date + project SLA). Amounts stay sealed — never shown here.",
      empty: "No submissions yet — open a project in Opportunities and submit your first sealed report from its page.",
      emptyProjects: "No projects yet." },
    program: { title: "Incoming reports",
      projects: "Your projects", total: "Incoming reports",
      hint: "Reports Hunters submitted to your projects, with status and triage deadlines (submitted date + project SLA). Asks and tiers stay sealed — never shown here.",
      empty: "No incoming reports yet — Hunters submit from your project page once it is Active with a funded vault.",
      emptyProjects: "No projects yet — create one above." },
    admin: { title: "Triage queue",
      projects: "Assigned projects", total: "Queue reports",
      hint: "Reports in projects assigned to you, with status and triage deadlines (submitted date + project SLA). Asks stay sealed — you approve blind.",
      empty: "No reports in your assigned projects yet.",
      emptyProjects: "No assigned projects yet — a Project Owner assigns you per project." }
  };
  function renderDashboard() {
    const D = window.SealedScopeDashboard;
    const statsEl = $("sbDashStats"), projEl = $("sbDashProjects");
    if (!D || !statsEl || !projEl || !me) return;
    const copy = DASH_COPY[me.role] || DASH_COPY.researcher;
    const titleEl = $("sbDashTitle"), hintEl = $("sbDashHint");
    const projTitleEl = $("sbDashProjectsTitle");
    if (titleEl) titleEl.textContent = copy.title;
    if (hintEl) hintEl.textContent = copy.hint;
    if (projTitleEl) projTitleEl.textContent = copy.projects;
    const sum = D.summarize(reports, myProjects, Date.now());
    const fmt = t => t === null ? "—" : fmtDate(t);
    // Owner: the owner dashboard below + Incoming list are the one
    // surface — generic stats/history/projects here duplicated them.
    const isOwnerDash = me.role === "program";
    [statsEl, projEl, projTitleEl].forEach(n => {
      if (n) n.hidden = isOwnerDash; });
    if (isOwnerDash && titleEl) titleEl.textContent = "Project Owner dashboard";
    statsEl.textContent = "";
    // No wall of zeros: total + projects always, the rest only when
    // nonzero, nearest deadline only when one exists.
    [[copy.total, sum.total], ["Open", sum.open],
     ["SLA overdue", sum.overdue], ["Needs info", sum.needsInfo],
     ["Retesting", sum.retesting], ["Duplicate", sum.duplicate],
     ["Resolved", sum.resolved], ["Projects", sum.projectCount]]
      .filter(([label, v], i) => i === 0 || label === "Projects" || v > 0)
      .forEach(([label, v]) => statsEl.appendChild(statBox(label, v)));
    if (sum.nearest) statsEl.appendChild(statBox("Nearest deadline",
      fmt(sum.nearest.deadline) + " (" + sum.nearest.label + ")"));
    projEl.textContent = "";
    if (!sum.projects.length) {
      const empty = el("div", "empty-state overview-empty");
      empty.append(el("b", null, copy.emptyProjects),
        el("p", "hint small", me.role === "researcher"
          ? "Projects you report on show up here with open counts and nearest triage deadline."
          : "Nothing to summarise yet — this fills in as reports arrive."));
      if (me.role === "researcher") {
        const browse = el("a", "dash-cta empty-cta",
          "Browse opportunities");
        browse.href = "#/projects";
        empty.appendChild(browse);
      }
      projEl.appendChild(empty);
    }
    sum.projects.forEach(pr => {
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.className = "admin-row-main";
      label.append(el("b", null, pr.name),
        el("small", "row-sub", `${pr.reports} reports · ${pr.open} open` +
          (pr.overdue ? ` · ${pr.overdue} overdue` : "") +
          (pr.nearestDeadline ? " · deadline " + fmt(pr.nearestDeadline) : "")));
      row.appendChild(label);
      projEl.appendChild(row);
    });
    renderWorkflow();
    renderOwnerDashboard(D, fmt);
    if (window.SealedScopeRoleFeatures)
      window.SealedScopeRoleFeatures.render(me, reports, myProjects, openReport);
  }

  // Project Owner dashboard: lifecycle/SLA health per own project +
  // Triager workload. Client aggregates over RLS-scoped rows (the
  // owner_dashboard() RPC returns the same shape server-side).
  function renderOwnerDashboard(D, fmt) {
    const wrap = $("sbOwnerDash");
    if (!wrap) return;
    const isOwner = me && me.role === "program" && me.role_status === "approved";
    wrap.hidden = !isOwner;
    if (!isOwner) return;
    const own = D.ownerSummary(reports, myProjects, Date.now());
    const statsEl = $("sbOwnerStats"), projEl = $("sbOwnerProjects"), wlEl = $("sbOwnerWorkload");
    statsEl.textContent = "";
    [["Open reports", own.open], ["SLA overdue", own.overdue],
     ["Waiting on Hunter", own.needsInfo], ["Retesting", own.retesting],
     ["Valid", own.valid], ["Resolved", own.resolved],
     ["Duplicates", own.duplicate]]
      .filter(([, v], i) => i === 0 || v > 0)
      .forEach(([label, v]) => statsEl.appendChild(statBox(label, v)));
    statsEl.append(
      statBox("SLA breach (decided)", own.slaBreachRate === null ? "—"
        : Math.round(own.slaBreachRate * 100) + "%"),
      statBox("Avg first triage", own.avgFirstResponseHours === null ? "—"
        : own.avgFirstResponseHours < 48
          ? Math.round(own.avgFirstResponseHours) + "h"
          : (own.avgFirstResponseHours / 24).toFixed(1) + "d"));
    projEl.textContent = "";
    if (!own.projects.length) projEl.textContent = "No projects yet — create one below.";
    own.projects.forEach(pr => {
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.className = "admin-row-main";
      const by = Object.keys(pr.byStatus).map(k => D.statusLabel(k) + " " + pr.byStatus[k]).join(" · ");
      label.append(el("b", null, pr.name),
        el("small", "row-sub", `${pr.reports} reports` + (by ? " · " + by : "") +
          (pr.overdue ? ` · ${pr.overdue} overdue` : "") +
          (pr.nearestDeadline ? " · deadline " + fmt(pr.nearestDeadline) : "")));
      row.appendChild(label);
      projEl.appendChild(row);
    });
    wlEl.textContent = "";
    if (!own.workload.length) wlEl.textContent = "No open reports — queue is clear.";
    own.workload.forEach(w => {
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.className = "admin-row-main";
      const who = w.assignee === "unassigned" ? "Unassigned"
        : w.assignee === me.id ? "You" : "Triager " + String(w.assignee).slice(0, 8) + "…";
      label.append(el("b", null, who),
        el("small", "row-sub", `${w.open} open` +
          (w.overdue ? ` · ${w.overdue} overdue` : "") +
          (w.needsInfo ? ` · ${w.needsInfo} waiting on Hunter` : "") +
          (w.retesting ? ` · ${w.retesting} retesting` : "")));
      row.appendChild(label);
      wlEl.appendChild(row);
    });
  }

  async function loadMessages() {
    const thread = $("sbThread"), chatBlock = $("sbChatBlock");
    const id = activeReport;
    if (chatBlock) chatBlock.hidden = !id;
    thread.textContent = "";
    if (!id) return;
    const { data, error } = await sb.from("messages")
      .select("id,report_id,sender_id,body,created_at")
      .eq("report_id", id)
      .order("created_at", { ascending: true });
    if (activeReport !== id) return; // stale response, newer report open
    if (error) { say("Could not load chat: " + error.message); return; }
    data.forEach(m => appendMessage(m));
    thread.scrollTop = thread.scrollHeight;
  }

  function appendMessage(m) {
    if (m.report_id && m.report_id !== activeReport) return;
    const thread = $("sbThread");
    if (thread.querySelector(`[data-mid="${m.id}"]`)) return;
    const div = document.createElement("div");
    div.className = "msg" + (me && m.sender_id === me.id ? " mine" : "");
    div.dataset.mid = m.id;
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = me && m.sender_id === me.id
      ? `You (${roleLabel[me.role] || me.role})` : "Other side";
    div.appendChild(who);
    div.appendChild(document.createTextNode(esc(m.body)));
    thread.appendChild(div);
    thread.scrollTop = thread.scrollHeight;
  }

  // ---- Attachments (private bucket, RLS = can_access_report) --------
  // Files go to storage path "<report_id>/<uuid>-<name>"; the metadata
  // row carries name/size/SHA-256. Downloads mint a 60-second signed
  // URL. The database + storage policies are the guard — this UI only
  // validates early so users get a clear message instead of an RLS error.
  const ATTACH_MAX_BYTES = 10485760;
  const ATTACH_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp",
    "application/pdf", "text/plain", "text/markdown", "application/json",
    "application/zip", "text/x-log", ""];
  function attachSay(t) { const el = $("sbAttachmentStatus"); if (el) el.textContent = t; }
  function formatBytes(n) {
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(1) + " MB";
  }
  async function sha256Hex(file) {
    try {
      const buf = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
    } catch (e) { return null; }
  }
  async function uploadAttachment(reportId, file) {
    if (file.size > ATTACH_MAX_BYTES)
      throw new Error(file.name + " is " + formatBytes(file.size) + " — max 10 MB per file.");
    if (!ATTACH_TYPES.includes(file.type))
      throw new Error(file.name + ": type " + (file.type || "unknown") +
        " not allowed (images, PDF, text/log, JSON, ZIP).");
    const safeName = file.name.replace(/[^\w.\-]+/g, "_").slice(0, 120) || "file";
    const path = reportId + "/" + crypto.randomUUID() + "-" + safeName;
    const up = await sb.storage.from("report-attachments")
      .upload(path, file, { contentType: file.type || "application/octet-stream" });
    if (up.error) throw new Error("Upload failed: " + up.error.message +
      " (run supabase/migration-attachments-notifications.sql if the bucket is missing)");
    const ins = await sb.from("report_attachments").insert({
      report_id: reportId, uploader_id: me.id, storage_path: path,
      file_name: file.name.slice(0, 200),
      mime_type: file.type || "application/octet-stream",
      size_bytes: file.size, sha256: await sha256Hex(file),
    });
    if (ins.error) {
      // Do not leave an orphan object nobody can list.
      await sb.storage.from("report-attachments").remove([path]).catch(() => {});
      throw new Error("Saving attachment failed: " + ins.error.message);
    }
  }
  async function loadAttachments() {
    const panel = $("sbAttachments"), list = $("sbAttachmentList");
    if (!panel || !list) return;
    const id = activeReport;
    panel.hidden = !id;
    if (!id) return;
    list.textContent = "Loading attachments…";
    const { data, error } = await sb.from("report_attachments")
      .select("id,file_name,mime_type,size_bytes,sha256,storage_path,uploader_id,created_at")
      .eq("report_id", id)
      .order("created_at", { ascending: true });
    if (activeReport !== id) return; // stale response
    if (error) {
      list.textContent = "";
      listError(list, "Attachments unavailable (" + error.message +
        ") — run supabase/migration-attachments-notifications.sql once.", loadAttachments);
      return;
    }
    list.textContent = "";
    if (!data.length) list.textContent = "No attachments yet — add proof below.";
    data.forEach(a => {
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = a.file_name + " · " + formatBytes(a.size_bytes) +
        (a.sha256 ? " · sha256 " + a.sha256.slice(0, 12) + "…" : "") +
        " · " + fmtDate(a.created_at);
      const acts = document.createElement("span");
      acts.className = "acts";
      const dl = document.createElement("button");
      dl.type = "button"; dl.textContent = "Download";
      dl.onclick = async () => {
        dl.disabled = true;
        const { data: signed, error: sErr } = await sb.storage
          .from("report-attachments").createSignedUrl(a.storage_path, 60);
        dl.disabled = false;
        if (sErr || !signed?.signedUrl) { attachSay("Download failed: " + (sErr?.message || "no URL")); return; }
        window.open(signed.signedUrl, "_blank", "noopener");
      };
      acts.appendChild(dl);
      if (me && a.uploader_id === me.id) {
        const del = document.createElement("button");
        del.type = "button"; del.textContent = "Delete";
        del.onclick = async () => {
          del.disabled = true;
          await sb.storage.from("report-attachments").remove([a.storage_path]).catch(() => {});
          const { error: dErr } = await sb.from("report_attachments").delete().eq("id", a.id);
          if (dErr) { attachSay("Delete failed: " + dErr.message); del.disabled = false; return; }
          attachSay("Attachment deleted.");
          await loadAttachments();
        };
        acts.appendChild(del);
      }
      row.append(label, acts);
      list.appendChild(row);
    });
  }
  const uploadBtn = $("sbUploadAttachment");
  if (uploadBtn) uploadBtn.onclick = async () => {
    const input = $("sbAttachmentFile");
    const file = input?.files?.[0];
    if (!activeReport) { attachSay("Pick a report first."); return; }
    if (!file) { attachSay("Choose a file first."); return; }
    uploadBtn.disabled = true;
    attachSay("Uploading " + file.name + "…");
    try {
      await uploadAttachment(activeReport, file);
      input.value = "";
      attachSay("Attachment uploaded ✓ Only this report's participants can open it.");
      await loadAttachments();
    } catch (e) { attachSay(e.message); }
    finally { uploadBtn.disabled = false; }
  };

  // ---- Notifications (trigger-created, own rows only) ----------------
  async function loadNotifications() {
    const list = $("sbNotifList"), badge = $("sbNotifBadge");
    if (!list || !me) return;
    const uid = me.id, seq = ++notifSeq;
    const stale = () => seq !== notifSeq || !me || me.id !== uid;
    let { data, error } = await sb.from("notifications")
      .select("id,report_id,project_id,kind,title,body,is_read,created_at")
      .order("created_at", { ascending: false })
      .limit(20);
    if (error && /project_id/.test(error.message || "")) {
      // Pre-migration DB: project chat column not there yet.
      ({ data, error } = await sb.from("notifications")
        .select("id,report_id,kind,title,body,is_read,created_at")
        .order("created_at", { ascending: false })
        .limit(20));
    }
    if (stale()) return;
    if (error) {
      list.textContent = "";
      listError(list, "Notifications unavailable (" + error.message +
        ") — run supabase/migration-attachments-notifications.sql once.", loadNotifications);
      if (badge) badge.textContent = "unavailable";
      paintNotifBell(null);
      return;
    }
    let unread = data.filter(n => !n.is_read).length;
    const { count, error: countError } = await sb.from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", uid).eq("is_read", false);
    if (stale()) return;
    if (countError || !Number.isFinite(count)) {
      if (badge) badge.textContent = "unavailable";
      paintNotifBell(null);
    } else {
      unread = count;
      if (badge) badge.textContent = unread + " unread";
      paintNotifBell(unread);
    }
    list.textContent = "";
    if (!data.length) list.appendChild(el("p", "empty-state",
      "No notifications yet. New reports, messages and status changes land here."));
    data.forEach(n => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sb-report" + (n.is_read ? "" : " on");
      b.appendChild(reportRow((n.is_read ? "" : "● ") + n.title,
        n.body || "", null, fmtDateTime(n.created_at)));
      b.onclick = async () => {
        if (!n.is_read) {
          await sb.from("notifications").update({ is_read: true }).eq("id", n.id);
        }
        await loadNotifications();
        if (n.project_id) {
          const pr = projects.find(x => x.id === n.project_id);
          if (pr) openProject(pr);
        } else if (n.report_id) {
          if (location.hash !== "#/" + me.role) location.hash = "#/" + me.role;
          await loadReports();
          if (reports.some(r => r.id === n.report_id)) {
            await openReport(n.report_id);
            const det = $("sbReportDetail");
            if (det) det.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }
      };
      list.appendChild(b);
    });
  }
  let countersTimer = null;
  function refreshCountersSoon() {
    clearTimeout(countersTimer);
    countersTimer = setTimeout(() => { loadReports(); }, 400);
  }
  function subscribeNotifications() {
    if (!me || notifChannel) return;
    const onChange = () => { loadNotifications(); refreshCountersSoon(); };
    notifChannel = sb.channel("notifications-" + me.id)
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "notifications",
          filter: "user_id=eq." + me.id }, onChange)
      .on("postgres_changes",
        { event: "UPDATE", schema: "public", table: "notifications",
          filter: "user_id=eq." + me.id }, onChange)
      .on("postgres_changes",
        { event: "DELETE", schema: "public", table: "notifications",
          filter: "user_id=eq." + me.id }, onChange)
      .subscribe(status => {
        if (status === "CHANNEL_ERROR" || status === "CLOSED" ||
            status === "TIMED_OUT") {
          const dead = notifChannel; notifChannel = null;
          if (dead) sb.removeChannel(dead);
          setTimeout(subscribeNotifications, 2000);
          loadNotifications(); refreshCountersSoon();
        }
      });
  }
  const avatarBtn = $("sbAvatarBtn"), profileMenu = $("sbProfileMenu");
  if (avatarBtn && profileMenu) {
    avatarBtn.onclick = event => {
      event.stopPropagation();
      if (!me) return;
      const open = profileMenu.hidden;
      profileMenu.hidden = !open;
      avatarBtn.setAttribute("aria-expanded", String(open));
      if (open) {
        const first = profileMenu.querySelector("button");
        if (first) first.focus();
      }
    };
    profileMenu.addEventListener("click", event => event.stopPropagation());
    profileMenu.addEventListener("focusout", event => {
      if (!profileMenu.contains(event.relatedTarget) &&
          event.relatedTarget !== avatarBtn) closeProfileMenu();
    });
    document.addEventListener("click", closeProfileMenu);
    document.addEventListener("keydown", event => {
      if (profileMenu.hidden) return;
      if (event.key === "Escape") {
        closeProfileMenu();
        avatarBtn.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const items = [...profileMenu.querySelectorAll("button")];
        const i = items.indexOf(document.activeElement);
        if (i >= 0) {
          event.preventDefault();
          const next = event.key === "ArrowDown"
            ? items[(i + 1) % items.length]
            : items[(i - 1 + items.length) % items.length];
          next.focus();
        }
      }
    });
  }
  const profilePageBtn = $("sbProfileMenuPage");
  if (profilePageBtn) profilePageBtn.onclick = () => {
    if (!me) return;
    closeProfileMenu();
    location.hash = "#/" + me.role;
  };
  // My profile / Edit profile: own page (#/profile), never a panel
  // on the role page. Edit focuses the first field.
  function openProfilePage(focusField) {
    if (!me) return;
    closeProfileMenu();
    if (location.hash !== "#/profile") location.hash = "#/profile";
    loadMyProfile();
    if (focusField) setTimeout(() => {
      const field = $("sbPseudonym");
      if (field) field.focus({ preventScroll: true });
    }, 80);
  }
  const profileMyBtn = $("sbProfileMenuProfile");
  if (profileMyBtn) profileMyBtn.onclick = () => openProfilePage(false);
  const profileEditBtn = $("sbProfileMenuEdit");
  if (profileEditBtn) profileEditBtn.onclick = () => openProfilePage(true);
  const profileSettingsBtn = $("sbProfileMenuSettings");
  if (profileSettingsBtn) profileSettingsBtn.onclick = () => {
    closeProfileMenu();
    if (location.hash !== "#/settings") location.hash = "#/settings";
    loadMyProfile(); renderSettingsPayments();
  };
  document.querySelectorAll("[data-settings-section]").forEach(a => {
    a.addEventListener("click", ev => {
      ev.preventDefault();
      const id = a.getAttribute("data-settings-section");
      document.querySelectorAll(".settings-panel").forEach(panel => {
        panel.hidden = panel.getAttribute("data-panel") !== id; });
      document.querySelectorAll("[data-settings-section]").forEach(x => {
        x.classList.toggle("on", x === a);
        if (x === a) x.setAttribute("aria-current", "true");
        else x.removeAttribute("aria-current");
      });
      const t = $(id);
      if (t && t.tagName === "DETAILS") t.open = true;
    });
  });
  const notifBellBtn = $("sbNotifBell");
  if (notifBellBtn) notifBellBtn.onclick = () => {
    if (!me) return;
    // Notifications have their own page — no panel on role pages.
    if (location.hash !== "#/notifications") location.hash = "#/notifications";
    loadNotifications();
  };
  const readAllBtn = $("sbNotifReadAll");
  if (readAllBtn) readAllBtn.onclick = async () => {
    if (!me) return;
    await sb.from("notifications").update({ is_read: true })
      .eq("user_id", me.id).eq("is_read", false);
    await loadNotifications();
  };

  function renderPossibleDuplicates() {
    const panel = $("sbPossibleDuplicates");
    if (!panel) return;
    const staff = me && (me.role === "admin" || me.role === "program");
    if (!staff || !activeReportRow || !TI()) { panel.hidden = true; panel.textContent = ""; return; }
    const cands = TI().possibleDuplicates(activeReportRow, reports);
    panel.hidden = false; panel.textContent = "";
    const h = document.createElement("h4");
    h.textContent = "Possible duplicates (human decides — score never auto-rejects)";
    panel.appendChild(h);
    if (!cands.length) {
      const p = document.createElement("p"); p.className = "hint small";
      p.textContent = "No earlier same-project report scores as a possible duplicate. " +
        "Renaming a title does not hide one: asset, category/CWE, root cause and proof are compared.";
      panel.appendChild(p); return;
    }
    cands.forEach(c => {
      const row = document.createElement("div"); row.className = "dup-candidate";
      const label = document.createElement("span");
      label.textContent = c.score + "/100 " + c.band + " · " + c.report.title +
        " · " + c.report.status + " · " + fmtDate(c.report.created_at) +
        (c.reasons.length ? " · " + c.reasons.join("; ") : "") +
        (c.resolvedOriginal ? " · resolved original: still reproducible = bypass/new report, not duplicate" : "");
      const acts = document.createElement("span");
      acts.className = "acts";
      const open = document.createElement("button"); open.type = "button"; open.textContent = "Open original";
      open.onclick = () => openReport(c.report.id);
      acts.appendChild(open);
      if (me.role === "admin" && !c.resolvedOriginal) {
        const use = document.createElement("button"); use.type = "button";
        use.textContent = "Use as duplicate original";
        use.onclick = () => {
          if ($("sbStatusSelect")) $("sbStatusSelect").value = "duplicate";
          populateDuplicateOptions();
          if ($("sbDuplicateOf")) $("sbDuplicateOf").value = c.report.id;
          if ($("sbDecisionCategory")) $("sbDecisionCategory").value = "duplicate";
          say("Duplicate original preselected — write the reason, then Apply lifecycle status.");
        };
        acts.appendChild(use);
      }
      row.append(label, acts); panel.appendChild(row);
    });
  }

  function submitFields() {
    return {
      title: $("sbTitle")?.value.trim() || "", asset: $("sbAsset")?.value.trim() || "",
      category: $("sbCategory")?.value || "", rootCause: $("sbRootCause")?.value.trim() || "",
      cwe: $("sbCwe")?.value.trim() || "", summary: $("sbSummary")?.value.trim() || "",
      impact: $("sbImpact")?.value.trim() || "", steps: $("sbSteps")?.value.trim() || "",
    };
  }
  function renderSubmitIntel() {
    const prev = $("sbSubmitPreview"), quotaEl = $("sbSubmitQuota");
    if (!prev || !me || me.role !== "researcher" || !TI()) return;
    const f = submitFields();
    const quality = TI().qualityChecklist(f);
    const warnings = TI().leakageWarnings(f);
    const ownSimilar = TI().possibleDuplicates(
      { id: "__draft__", project_id: $("sbReportProject")?.value || null,
        title: f.title, asset: f.asset, category: f.category, cwe_id: f.cwe,
        root_cause: f.rootCause, impact: f.impact, summary: f.summary,
        steps: f.steps, created_at: new Date().toISOString() },
      reports.filter(r => r.researcher_id === me.id));
    prev.textContent = "";
    const h = document.createElement("h4");
    h.textContent = "Before you sign — who sees what";
    const cols = document.createElement("div"); cols.className = "cols";
    const readable = document.createElement("div"); readable.className = "col";
    readable.innerHTML = "<b>Triager will read</b>";
    const ul1 = document.createElement("ul");
    ["Title, asset, category/CWE", "Root cause, summary, impact, steps/proof",
     "Attachments and report chat"].forEach(t => {
      const li = document.createElement("li"); li.textContent = t; ul1.appendChild(li);
    });
    readable.appendChild(ul1);
    const sealed = document.createElement("div"); sealed.className = "col";
    sealed.innerHTML = "<b>Sealed on-chain</b>";
    const ul2 = document.createElement("ul");
    ["Claimed severity", "Ask amount — never write it in readable text",
     "Approved tier and payout amount"].forEach(t => {
      const li = document.createElement("li"); li.textContent = t; ul2.appendChild(li);
    });
    sealed.appendChild(ul2); cols.append(readable, sealed);
    // Visual quality meter (readable proof only — ask/severity are
    // never quality inputs), checklist text kept for screen readers.
    if (window.SealedScopeUx) window.SealedScopeUx.renderQualityMeter(
      $("sbQualityMeter"), quality);
    const q = document.createElement("p");
    q.className = (quality.ready ? "ok" : "warn") + " sr-only";
    q.textContent = "Report quality " + quality.done + "/" + quality.total + ": " +
      quality.items.map(i => (i.ok ? "✓ " : "○ ") + i.label).join(" · ");
    prev.append(h, cols, q);
    warnings.forEach(w => {
      const p = document.createElement("p"); p.className = "warn"; p.textContent = "" + w;
      prev.appendChild(p);
    });
    if (ownSimilar.length) {
      const p = document.createElement("p"); p.className = "warn";
      p.textContent = "Similar to your own earlier report (“" + ownSimilar[0].report.title +
        "”, " + ownSimilar[0].score + "/100). If it is the same root cause, update that thread instead of submitting again.";
      prev.appendChild(p);
    }
    if (quotaEl) {
      const quota = TI().submitQuota(reports, $("sbReportProject")?.value || null, Date.now(), me.id);
      quotaEl.textContent = "Submit quota: " + quota.message +
        " (server-enforced after migration-duplicate-intel.sql).";
    }
    // Draft autosave excludes ask/severity/files; cleared on
    // logout, removed on submit. Multi-draft, per account, device.
    saveCurrentDraft(false);
  }

  async function openReport(id) {
    activeReport = id;
    activeReportRow = reports.find(r => r.id === id) || null;
    const det = $("sbReportDetail");
    if (det && activeReportRow) {
      det.hidden = false; det.textContent = "";
      const h = document.createElement("h3"); h.textContent = activeReportRow.title;
      const D = window.SealedScopeDashboard;
      const body = document.createElement("p"); body.className = "hint";
      body.textContent = activeReportRow.summary || "(no summary)";
      det.append(h, body);
      const facts = document.createElement("dl"); facts.className = "workflow-facts";
      [["Status", D ? D.statusLabel(activeReportRow.status) : activeReportRow.status],
       ["Submitted", fmtDateTime(activeReportRow.created_at)],
       ["SLA", D && D.isOpen(activeReportRow.status) ? D.deadlineLabel(activeReportRow) : ""],
       ["Reason", activeReportRow.status_reason || ""],
       ["Duplicate of", activeReportRow.status === "duplicate" && activeReportRow.duplicate_of
         ? String(activeReportRow.duplicate_of).slice(0, 8) + "… (first report wins)" : ""],
       ["Fix note", activeReportRow.fix_note || ""],
       ["Asset", activeReportRow.asset || ""],
       ["Category", activeReportRow.category || ""],
       ["CWE", activeReportRow.cwe_id ? activeReportRow.cwe_id.toUpperCase() : ""],
       ["Root cause", activeReportRow.root_cause || ""]]
       .filter(([, v]) => v).forEach(([k, v]) => {
         const row = document.createElement("div"); row.className = "workflow-fact";
         const dt = document.createElement("dt"); dt.textContent = k;
         const dd = document.createElement("dd"); dd.textContent = v;
         row.append(dt, dd); facts.appendChild(row);
       });
      det.appendChild(facts);
      if (D && D.workflowFor) det.appendChild(workflowDetailBox(activeReportRow));
      if (me && me.role === "researcher" && D) {
        const wrap = document.createElement("div"); wrap.className = "severity-label-row";
        const lab = document.createElement("label");
        lab.htmlFor = "sbMySeverityLabel";
        lab.textContent = "My severity label (this device only — sealed severity is never read back)";
        const sel = document.createElement("select"); sel.id = "sbMySeverityLabel";
        [["", "Unlabelled"], ["1", "Low"], ["2", "Medium"], ["3", "High"], ["4", "Critical"]]
          .forEach(([v, t]) => { const op = document.createElement("option");
            op.value = v; op.textContent = t; sel.appendChild(op); });
        sel.value = readSeverityLabels()[activeReportRow.id] || "";
        sel.onchange = () => {
          saveSeverityLabel(activeReportRow.id, sel.value);
          say(sel.value
            ? "Severity label saved on this device — My Submissions can filter by it. Nothing was sent to the server."
            : "Severity label removed from this device.");
          loadReports();
        };
        wrap.append(lab, sel); det.appendChild(wrap);
      }
    }
    if (det && activeReportRow)
      det.scrollIntoView({ behavior: "smooth", block: "start" });
    renderOnchainPanel();
    renderRetestTools();
    populateDuplicateOptions();
    await loadReports();
    await loadTimeline(id);
    await loadInternalNotes(id);
    await loadMessages();
    await loadAttachments();
    if (channel) sb.removeChannel(channel);
    // Realtime: new chat rows for this report stream in without refresh.
    channel = sb.channel("report-" + id)
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "messages",
          filter: "report_id=eq." + id },
        payload => appendMessage(payload.new))
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "report_attachments",
          filter: "report_id=eq." + id },
        () => loadAttachments())
      .on("postgres_changes",
        { event: "UPDATE", schema: "public", table: "reports",
          filter: "id=eq." + id },
        () => loadReports())
      .subscribe();
  }

  function ocSay(t) { const el = $("sbOnchainStatus"); if (el) el.textContent = t; }
  function renderOnchainPanel() {
    const panel = $("sbOnchain"); if (!panel) return;
    const ref = V() && activeReportRow ? V().parseSealedRef(activeReportRow.sealed_ask_ref) : null;
    panel.hidden = !activeReportRow;
    if (!activeReportRow) return;
    if (!ref) { ocSay("This report has no on-chain vault submission yet."); }
    else ocSay("Vault " + ref.vault + " · on-chain report #" + ref.reportId + " · submit tx " + ref.tx);
    const isAdmin = me && me.role === "admin";
    const isResearcher = me && me.role === "researcher";
    if ($("sbOcApprove")) $("sbOcApprove").hidden = !(ref && isAdmin);
    if ($("sbOcReject")) $("sbOcReject").hidden = !(ref && isAdmin);
    if ($("sbOcClaim")) $("sbOcClaim").hidden = !(ref && isResearcher);
  }
  async function ocRefresh() {
    const ref = V()?.parseSealedRef(activeReportRow?.sealed_ask_ref);
    if (!ref) { ocSay("No on-chain submission for this report."); return; }
    try {
      const [v, r] = await Promise.all([V().readVault(ref.vault), V().readReport(ref.vault, ref.reportId)]);
      ocSay("On-chain: " + r.status + " · hunter " + r.researcher + " · caps " + v.caps.map(fmtNum).join(" / ") +
        " · triager " + v.triager + (v.auditor && !/^0x0+$/.test(v.auditor) ? " · auditor " + v.auditor + " (receipt-only)" : " · no auditor") +
        " · receipt handle " + String(r.receiptHandle).slice(0, 18) + "… (amount sealed)");
    } catch (e) { ocSay("On-chain read failed: " + V().friendlyError(e)); }
  }
  const ocR = $("sbOcRefresh"); if (ocR) ocR.onclick = ocRefresh;
  const ocA = $("sbOcApprove"); if (ocA) ocA.onclick = async () => {
    const ref = V()?.parseSealedRef(activeReportRow?.sealed_ask_ref);
    if (!ref) return;
    const tier = $("sbTierSelect").value;
    if (tier === "" || tier === "0") { ocSay("Pick a paying tier (Low–Critical) above first — tier 0 pays nothing, use Reject on-chain for an invalid report."); return; }
    if (($("sbDecisionReason")?.value.trim() || "").length < 3) {
      ocSay("Write the decision reason first — every tier needs a written, audit-logged reason (impact/proof, never the ask).");
      return;
    }
    ocA.disabled = true;
    try {
      const r = await V().approveOnchain(ref.vault, ref.reportId, tier, ocSay);
      const syncA = await syncDecision("approved", r.tx,
        $("sbDecisionReason")?.value.trim() || "");
      ocSay(!syncA.ok
        ? "Approved blind on-chain at tier " + tier + ", but web status did not move (" +
          (syncA.error?.message || "verification pending") + ") — press Approve again to retry verification only; the vault is the truth."
        : "Approved blind on-chain ✓ Tx verified server-side; web status and reputation now count it. Claim = min(ask, cap). Hunter can claim now.");
      await loadReports(); renderOnchainPanel();
    } catch (e) { ocSay("Approve failed: " + V().friendlyError(e)); }
    finally { ocA.disabled = false; }
  };
  const ocRej = $("sbOcReject"); if (ocRej) ocRej.onclick = async () => {
    const ref = V()?.parseSealedRef(activeReportRow?.sealed_ask_ref);
    if (!ref) return;
    const reason = $("sbDecisionReason")?.value.trim() || "";
    if (reason.length < 3) { ocSay("Write the rejection reason in the decision-reason field first."); return; }
    ocRej.disabled = true;
    try {
      const r = await V().rejectOnchain(ref.vault, ref.reportId, ocSay);
      const syncR = await syncDecision("rejected", r.tx, reason);
      ocSay(!syncR.ok
        ? "Rejected on-chain, but web status did not move (" +
          (syncR.error?.message || "verification pending") + ") — press Reject again to retry verification only; the vault is the truth."
        : "Rejected on-chain ✓ Tx verified server-side. Write the reason in the report chat.");
      await loadReports(); renderOnchainPanel();
    } catch (e) { ocSay("Reject failed: " + V().friendlyError(e)); }
    finally { ocRej.disabled = false; }
  };
  const ocC = $("sbOcClaim"); if (ocC) ocC.onclick = async () => {
    const ref = V()?.parseSealedRef(activeReportRow?.sealed_ask_ref);
    if (!ref) return;
    ocC.disabled = true;
    try {
      const r = await V().claimOnchain(ref.vault, ref.reportId, ocSay);
      // Sync web status only through server-side tx verification.
      // Already-claimed retries send no tx hash; the verifier locates
      // the PayoutClaimed event itself. Idempotent: no second payout,
      // no duplicate points.
      const sync = await verifyVaultTransition("claim", r.tx, "");
      if (!sync.ok) {
        ocSay("Claimed on-chain, but web status sync failed (" + sync.error.message + ") — press Claim again to retry the sync; no second payout can happen.");
      } else {
        ocSay(r.alreadyClaimed
          ? "Already claimed on-chain ✓ Claim tx verified server-side; web status synced — payout was sent exactly once, no second claim."
          : "Claimed ✓ Tx verified server-side. Payout sent encrypted to your wallet (min(ask, cap)). Receipt handle is on-chain for you/auditor.");
      }
      await loadReports(); await ocRefresh();
      await loadMyProfile();
    } catch (e) { ocSay("Claim failed: " + V().friendlyError(e)); }
    finally { ocC.disabled = false; }
  };

  function friendlyAuthError(error) {
    return (A() && A().friendlyAuthError(error)) ||
      ((error && error.message) || "unknown error");
  }
  const emailRedirect = () =>
    A() ? A().redirectUrl(location.origin, location.pathname)
        : location.origin + location.pathname + "#/login";
  function paintConfirmMode() {
    const note = $("sbConfirmNote"), btn = $("sbResend");
    if (btn) btn.hidden = false;
    if (!note) return;
    if (emailConfirmRequired === false) {
      note.textContent = "Email verification is required for email accounts, but verified email delivery isn't active on this demo yet — account creation is paused. Existing accounts can still sign in.";
    } else if (emailConfirmRequired === true) {
      note.textContent = "We email you a confirmation link (from SealedScope via an @brevosend.com address). Open it, then sign in — the account works only after verification.";
    } else {
      note.textContent = "Email verification is required for email accounts. Checking whether verified email delivery is active…";
    }
  }
  async function loadAuthSettings(force) {
    if (!force && emailConfirmRequired !== null) return emailConfirmRequired;
    if (authSettingsPromise) return authSettingsPromise;
    authSettingsPromise = (async () => {
      try {
        const ctl = typeof AbortController !== "undefined"
          ? new AbortController() : null;
        const kill = ctl ? setTimeout(() => ctl.abort(), 8000) : null;
        const r = await fetch(cfg.url + "/auth/v1/settings",
          { headers: { apikey: cfg.anonKey },
            signal: ctl ? ctl.signal : undefined });
        if (kill) clearTimeout(kill);
        emailConfirmRequired = r.ok && A()
          ? A().confirmationRequired(await r.json()) : null;
      } catch (e) { emailConfirmRequired = null; }
      paintConfirmMode();
      return emailConfirmRequired;
    })().finally(() => { authSettingsPromise = null; });
    return authSettingsPromise;
  }

  // Google OAuth. Probes the authorize URL first: a disabled
  // provider answers 400 JSON, so we explain the owner setup step
  // here instead of stranding the user on a Supabase error page.
  async function googleSignIn() {
    const p = A() && A().providerById("google");
    if (!p) { say("Google sign-in module failed to load — reload the page."); return; }
    try { A().savePendingRole(window.localStorage, pickedRole, pickedDirty); } catch (e) {}
    say("Redirecting to Google…");
    const { data, error } = await sb.auth.signInWithOAuth({
      provider: p.provider,
      options: {
        redirectTo: A().redirectUrl(location.origin, location.pathname),
        skipBrowserRedirect: true,
      },
    });
    if (error || !data || !data.url) {
      try { A().clearPendingRole(window.localStorage); } catch (e) {}
      say((A().friendlyProviderError(p.label, error) || (error && error.message) ||
        "Google sign-in failed.") + " " + p.setup);
      return;
    }
    try {
      const r = await fetch(data.url, { redirect: "manual" });
      let txt = ""; try { txt = await r.text(); } catch (e) {}
      if (A().classifyAuthorizeProbe(r.status, txt, r.type) === "disabled") {
        try { A().clearPendingRole(window.localStorage); } catch (e) {}
        say("Google sign-in is not enabled yet on this Supabase project — " + p.setup +
          " Email and connect wallet still work.");
        return;
      }
    } catch (e) { /* probe inconclusive (CORS/network): proceed */ }
    location.assign(data.url);
  }

  // Connect wallet = sign in with wallet (SIWE signature via
  // Supabase Web3). Signature only: no transaction, no gas, no
  // token approval. Needs the Web3 Wallet provider enabled by the
  // owner; the server error is translated honestly if it is off.
  async function walletSignIn() {
    if (!window.ethereum) {
      say("No injected wallet found. Install MetaMask (or another injected wallet), then reload — or sign in with email/Google.");
      return;
    }
    if (!sb.auth.signInWithWeb3) {
      say("Wallet sign-in needs a newer Supabase JS library — reload the page, or sign in with email/Google.");
      return;
    }
    say("Connect wallet: approve the sign-in signature in your wallet. No transaction, no gas.");
    try {
      const { data, error } = await sb.auth.signInWithWeb3({
        chain: "ethereum",
        statement: "Sign in to SealedScope (BSC testnet demo). This signature only proves wallet ownership — no transaction, no gas, no token approval.",
      });
      if (error) {
        say((A() && A().friendlyProviderError("Wallet", error)) ||
          ("Wallet sign-in failed: " + error.message));
        return;
      }
      if (data && data.session) {
        if (await loadProfileOnce(data.session.user))
          say("Signed in with wallet.");
      }
    } catch (e) {
      say((A() && A().friendlyProviderError("Wallet", e)) ||
        ("Wallet sign-in failed: " + (e.message || e)));
    }
  }

  function paintVerify(state, gateMessage) {
    const vi = $("sbVerifyIntro"), vn = $("sbVerifyNote");
    if (state === "sent") {
      if (vi) vi.textContent = "We sent a confirmation link to your email. On this trial it comes from SealedScope via an @brevosend.com address. Open it (check spam), then sign in — you can't use SealedScope until your email is verified.";
      if (vn) vn.textContent = "No link after a minute? Resend it below. Wait 60 seconds between resends.";
    } else if (state === "paused") {
      if (vi) vi.textContent = "No confirmation email has been sent yet — verified email delivery is not active on this demo, so account creation is paused and no account was created. We also can't check yet whether this email is already registered.";
      if (vn) vn.textContent = (gateMessage || "") + " Already registered? Sign in instead.";
    } else if (state === "unknown") {
      if (vi) vi.textContent = "SealedScope could not verify the auth settings, so no confirmation email was sent and no account was created. Check your connection and try Create account again.";
      if (vn) vn.textContent = (gateMessage || "") + " Already registered? Sign in instead.";
    } else {
      if (vi) vi.textContent = "If a confirmation link was sent to your email, open it (check spam), then sign in — you can't use SealedScope until your email is verified. On this trial it comes from SealedScope via an @brevosend.com address.";
      if (vn) vn.textContent = "No link after a minute? Resend it below if verified email delivery is active. Wait 60 seconds between resends.";
    }
  }
  let authBusy = false;
  // Signup must never hang on "Creating account…": every network
  // step races a timeout, failure says exactly what happened and
  // the button becomes an explicit Retry (Salsa QA).
  const AUTH_TIMEOUT_MS = 20000;
  function withAuthTimeout(promise, ms, what) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error(what + " timed out after " +
          Math.round(ms / 1000) + " seconds");
        e.code = "auth_timeout";
        reject(e);
      }, ms);
    });
    return Promise.race([promise, timeout])
      .finally(() => clearTimeout(timer));
  }
  function sayAuth(mode, text) {
    say(text);
    const el = $(mode === "up" ? "sbSignUpStatus" : "sbSignInStatus");
    if (el) {
      el.textContent = text;
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }
  async function auth(mode) {
   if (authBusy) return;
   authBusy = true;
   const authBtns = [$("sbSignIn"), $("sbSignUp")].filter(Boolean);
   authBtns.forEach(b => b.disabled = true);
   if ($("sbSignUp")) $("sbSignUp").textContent = "Create account";
   const slowTimer = setTimeout(() => {
     if (authBusy) sayAuth(mode, mode === "up"
       ? "Still creating your account… slow connection — don't tap again, this times out with a retry option."
       : "Still signing in… slow connection — don't tap again.");
   }, 8000);
   try {
    const up = mode === "up";
    sayAuth(mode, up ? "Creating account…" : "Signing in…");
    const emailEl = $(up ? "sbUpEmail" : "sbEmail");
    const passwordEl = $(up ? "sbUpPassword" : "sbPassword");
    const email = emailEl.value.trim();
    const password = passwordEl.value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      sayAuth(mode, "Enter a valid email address first, then " +
        (up ? "Create account." : "Sign in."));
      emailEl.focus(); return;
    }
    const name = ($("sbUpName")?.value || "").trim();
    if (up && name.length < 2) {
      sayAuth(mode, "Enter your name (at least 2 characters) to create your account.");
      $("sbUpName").focus(); return;
    }
    if (password.length < 6) {
      sayAuth(mode, "Password needs at least 6 characters" +
        (up ? " to create your account." : "."));
      passwordEl.focus(); return;
    }
    if (mode === "up") {
      // Mandatory verification, fail closed: never call signUp unless
      // Supabase Confirm email is positively on. Existing confirmed
      // accounts are not locked out by this signup-only gate.
      let gate;
      try {
        gate = A() && A().emailSignupGate
          ? A().emailSignupGate(await withAuthTimeout(
              loadAuthSettings(true), 10000, "Checking email verification"))
        : { allowed: false, message: "Email verification is required, but the auth module failed to load — account creation is paused. No account was created. Reload and try again." };
      } catch (e) {
        if ($("sbSignUp")) $("sbSignUp").textContent = "Retry — create account";
        sayAuth(mode, "Checking email verification timed out — no account was created and nothing was sent. Check your connection, then tap Retry — create account.");
        return;
      }
      if (!gate.allowed) {
        // Never silent, never fake a sent email: land on Verify with
        // the honest paused state and the email prefilled.
        $("sbVerifyEmail").value = email;
        $("sbEmail").value = email;
        paintVerify(gate.state === "unknown" ? "unknown" : "paused", gate.message);
        location.hash = "#/verify";
        say(gate.message);
        return;
      }
    }
    sayAuth(mode, mode === "up" ? "Creating account…" : "Signing in…");
      const fn = mode === "up" ? "signUp" : "signInWithPassword";
      const args = mode === "up"
        ? { email, password, options: { data: { requested_role: pickedRole, user_name: name },
            emailRedirectTo: emailRedirect() } }
        : { email, password };
      const { data, error } = await withAuthTimeout(sb.auth[fn](args),
        AUTH_TIMEOUT_MS, mode === "up" ? "Creating account" : "Signing in");
      if (error) {
        const already = mode === "up" && (error.code === "user_already_exists" ||
          /already registered|already exists/i.test(error.message || ""));
        if (already) {
          $("sbEmail").value = email;
          location.hash = "#/login";
          sayAuth("in", "That email already has an account — sign in instead, or use Forgot password.");
          return;
        }
        sayAuth(mode, friendlyAuthError(error));
        if (mode === "in" && (error.code === "email_not_confirmed" ||
            /email not confirmed/i.test(error.message || ""))) {
          $("sbVerifyEmail").value = email;
          paintVerify("neutral");
          location.hash = "#/verify";
        }
        return;
      }
      // Confirm-email on + existing account: Supabase answers with a
      // user whose identities list is empty (anti-enumeration) and
      // sends nothing — say so instead of "check your inbox".
      if (mode === "up" && data.user && Array.isArray(data.user.identities) &&
          data.user.identities.length === 0) {
        $("sbEmail").value = email;
        location.hash = "#/login";
        sayAuth("in", "That email already has an account — sign in instead. Not confirmed yet? Use Resend confirmation email on the Verify page.");
        return;
      }
      if (!data.session) {
        $("sbUpPassword").value = "";
        $("sbEmail").value = email;
        $("sbVerifyEmail").value = email;
        paintVerify("sent");
        location.hash = "#/verify";
        say(pickedRole === "researcher"
          ? "Account created — verify your email to continue. We sent a confirmation link to your email. Open it (check spam), then sign in as Hunter. You can't use SealedScope until your email is verified. No link after a minute? Resend at the bottom of this page."
          : `Account created — verify your email to continue. We sent a confirmation link to your email. Open it (check spam), then sign in — your ${roleLabel[pickedRole]} request will show as pending approved Project Owner approval. You can't use SealedScope until your email is verified.`);
        return;
      }
      if (mode === "up") {
        // A session straight from signUp means the email link was not
        // used (config race/autoconfirm). Never enter the app from it.
        try { await sb.auth.signOut(); } catch (e) { /* local gate still applies */ }
        clearSession("Email verification is required before using SealedScope, so this new session was signed out. If a confirmation email arrives, open its link, then sign in. If none arrives, verified email delivery is not active yet.");
        $("sbUpPassword").value = "";
        $("sbEmail").value = email;
        $("sbVerifyEmail").value = email;
        paintVerify("neutral");
        location.hash = "#/verify";
        return;
      }
      try {
        if (await loadProfileOnce(data.session.user)) say("Signed in.");
      } catch (e) { clearSession("Signed in, but profile failed: " + e.message); }
   } catch (e) {
     // A thrown auth error must never look like a dead button.
     if (e && e.code === "auth_timeout") {
       if (mode === "up" && $("sbSignUp"))
         $("sbSignUp").textContent = "Retry — create account";
       sayAuth(mode, mode === "up"
         ? "Creating account timed out after 20 seconds — slow connection or server. The account may or may not have been created: tap Retry — create account; if it says already registered, sign in instead or resend the confirmation email."
         : "Signing in timed out after 20 seconds — slow connection or server. Tap Login with email to retry.");
     } else {
       sayAuth(mode, (mode === "up" ? "Create account failed: " : "Sign in failed: ") +
         ((e && e.message) || "network error — check your connection and try again."));
     }
   } finally {
     clearTimeout(slowTimer);
     authBusy = false;
     authBtns.forEach(b => b.disabled = false);
   }
  }

  // Owner tools quick-jump: scroll to the real panel (open fold first).
  [["sbOwnerGoCreate", "sbProjName"], ["sbOwnerGoVault", "sbMyProjects"],
   ["sbOwnerGoTriagers", "sbProgramAdmins"], ["sbOwnerGoAssign", "sbAssignProject"]].forEach(([btn, target]) => {
    const b = $(btn); if (!b) return;
    b.onclick = () => {
      const t = $(target); if (!t) return;
      if (t.tagName === "DETAILS") t.open = true;
      t.scrollIntoView({ behavior: "smooth", block: "start" });
      if (t.focus) t.focus({ preventScroll: true });
    };
  });
  const refreshAdmins = $("sbRefreshAdmins");
  if (refreshAdmins) refreshAdmins.onclick = () => loadAdmins();
  $("sbSignIn").onclick = () => auth("in");
  const googleBtn = $("sbGoogle"); if (googleBtn) googleBtn.onclick = googleSignIn;
  const walletBtn = $("sbWalletSignIn"); if (walletBtn) walletBtn.onclick = walletSignIn;
  $("sbSignUp").onclick = () => auth("up");
  const forgotBtn = $("sbForgot");
  if (forgotBtn) forgotBtn.onclick = async (event) => {
    event.preventDefault();
    if (forgotBtn.getAttribute("aria-disabled") === "true") return;
    const emailEl = $("sbEmail");
    const email = emailEl.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      // Feedback beside the form (not only the status line at the
      // top of the card) and focus back to the empty field.
      sayAuth("in", "Enter your email above first, then tap Forgot password again — the reset link goes to that address.");
      emailEl.setAttribute("aria-invalid", "true");
      emailEl.focus();
      return;
    }
    emailEl.removeAttribute("aria-invalid");
    forgotBtn.setAttribute("aria-disabled", "true");
    try {
      const { error } = await sb.auth.resetPasswordForEmail(email,
        { redirectTo: emailRedirect() });
      sayAuth("in", error ? friendlyAuthError(error)
        : "If that email has an account, a password-reset link is on its way — check inbox/spam. Wait 60 seconds before asking again.");
    } catch (e) {
      sayAuth("in", "Forgot password failed: " + ((e && e.message) || "network error — check your connection and try again."));
    } finally { forgotBtn.removeAttribute("aria-disabled"); }
  };
  const sayVerify = t => { const v=$("sbVerifyStatus"); if(v) v.textContent=t; say(t); };
  const resendBtn = $("sbResend");
  if (resendBtn) resendBtn.onclick = async () => {
    const email = ($("sbVerifyEmail")?.value || $("sbEmail").value).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      sayVerify("Enter your email above first, then tap Resend confirmation email again.");
      $("sbVerifyEmail")?.focus();
      return;
    }
    resendBtn.disabled = true;
    const required = await loadAuthSettings(true).finally(() => { resendBtn.disabled = false; });
    if (required !== true) {
      sayVerify(required === false
        ? "Email verification is required, but verified email delivery isn't active on this demo yet — there is no confirmation email to resend. Existing accounts can still sign in."
        : "Email verification is required, but SealedScope could not verify the auth settings — check your connection and try Resend again.");
      return;
    }
    resendBtn.disabled = true;
    try {
      sayVerify("Resending confirmation email…");
      const { error } = await sb.auth.resend(
        { type: "signup", email, options: { emailRedirectTo: emailRedirect() } });
      // The API answers success even for confirmed/unknown emails
      // (anti-enumeration), so never promise delivery.
      sayVerify(error ? friendlyAuthError(error)
        : "If that email has an unconfirmed account, a new confirmation link is on its way — check inbox/spam, it returns here to sign in. Already confirmed? Just sign in. Wait 60 seconds before resending.");
    } catch (e) {
      sayVerify("Resend failed: " + ((e && e.message) || "network error — check your connection and try again."));
    } finally { resendBtn.disabled = false; }
  };
  // Enter submits the form you are actually on (no <form> element).
  [["sbEmail", "in"], ["sbPassword", "in"],
   ["sbUpName", "up"], ["sbUpEmail", "up"], ["sbUpPassword", "up"]].forEach(([id, mode]) => {
    const el = $(id);
    if (el) el.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); auth(mode); }
    });
  });
  loadAuthSettings();
  const doSignOut = async () => {
    try { await sb.auth.signOut(); }
    catch (e) { /* local session still clears below */ }
    finally {
      clearSession("Signed out. App features are hidden again.");
      location.hash = "#/home";
    }
  };
  const menuOutBtn = $("sbProfileMenuSignOut");
  if (menuOutBtn) menuOutBtn.onclick = () => { closeProfileMenu(); doSignOut(); };

  $("sbCreateReport").onclick = async () => {
    const title = $("sbTitle").value.trim();
    const asset = $("sbAsset")?.value.trim() || "";
    const category = $("sbCategory")?.value || "";
    const impact = $("sbImpact")?.value.trim() || "";
    const steps = $("sbSteps")?.value.trim() || "";
    const rootCause = $("sbRootCause")?.value.trim() || "";
    const cwe = ($("sbCwe")?.value.trim() || "").toLowerCase();
    const summary = [$("sbSummary").value.trim(),
      asset && "Asset: " + asset, category && "Category: " + category,
      cwe && "CWE: " + cwe.toUpperCase(),
      rootCause && "Root cause: " + rootCause,
      impact && "Impact: " + impact, steps && "Steps/proof: " + steps]
      .filter(Boolean).join("\n");
    const subSay = t => { const el = $("sbSubmitStatus"); if (el) el.textContent = t; say(t); };
    if (title.length < 3) { subSay("Report title needs at least 3 characters."); return; }
    if (!asset) { subSay("Affected asset is required (contract / URL / function)."); return; }
    if (rootCause.length < 20) { subSay("Root cause / broken invariant is required (at least 20 characters) — duplicates are judged on it, not the title."); return; }
    if (cwe && !/^cwe-[0-9]{1,5}$/.test(cwe)) { subSay("CWE must look like CWE-841, or leave it empty."); return; }
    if (TI()) {
      const leaks = TI().leakageWarnings({ title, summary, impact, steps, rootCause });
      if (leaks.length) { subSay(leaks[0]); return; }
    }
    if (steps.length < 10) { subSay("Steps to reproduce / proof are required (at least 10 characters)."); return; }
    const projectId = $("sbReportProject")?.value;
    if (!projectId) { subSay("Pick a project first — reports are bound to one project."); return; }
    if (TI()) {
      const quota = TI().submitQuota(reports, projectId, Date.now(), me.id);
      if (quota.blocked) { subSay(quota.message); return; }
    }
    const project = projects.find(pr => pr.id === projectId);
    if (!project) { subSay("Project not found — refresh the directory."); return; }
    if (!subsOpen(project)) { subSay("Submissions are paused for this project — the server rejects new reports right now, so no on-chain transaction was sent. Wait for the Project Owner to resume."); return; }
    if (!project.vault_address) { subSay("This project has no vault yet. The Project Owner must Deploy vault + Fund first — pick another project."); return; }
    if (!V()) { subSay("Vault module failed to load — reload the page."); return; }
    const ask = $("sbAsk")?.value, severity = $("sbSeverity")?.value;
    if (!ask || Number(ask) <= 0) { subSay("Enter your ask amount (sealed on-chain, never stored in plain text)."); return; }
    // Limits checked BEFORE the wallet transaction, never silently:
    if (summary.length > 5000) { subSay("Report text is " + summary.length + "/5000 characters combined — shorten summary/impact/steps before submitting."); return; }
    const pickedFiles = [...($("sbReportFiles")?.files || [])];
    if (pickedFiles.length > 10) { subSay("Maximum 10 proof files per report — you picked " + pickedFiles.length + ". Remove some before submitting."); return; }
    const tooBig = pickedFiles.find(f => f.size > 10485760);
    if (tooBig) { subSay("Proof file " + tooBig.name + " is over the 10 MB limit — remove or shrink it before submitting."); return; }
    const btn = $("sbCreateReport"); btn.disabled = true;
    try {
      // 1) On-chain first: severity + ask encrypted; only the hash is public.
      const accounts = await window.ethereum?.request({ method: "eth_accounts" }).catch(() => []);
      const hash = V().reportHashFor(projectId, title, summary, accounts?.[0] || me.id);
      const oc = await V().submitOnchain(project.vault_address, hash, severity, ask, subSay);
      const sealedRef = V().makeSealedRef(project.vault_address, oc.reportId, oc.tx);
      // 2) Then the web report, bound to the on-chain id. No plain ask stored.
      let ins = await sb.from("reports")
        .insert({ researcher_id: me.id, project_id: projectId, title, summary,
                  asset, category, impact, steps, root_cause: rootCause, cwe_id: cwe,
                  sealed_ask_ref: sealedRef })
        .select("id").single();
      if (ins.error && /root_cause|cwe_id/.test(ins.error.message))
        ins = await sb.from("reports")
          .insert({ researcher_id: me.id, project_id: projectId, title, summary,
                    asset, category, impact, steps, sealed_ask_ref: sealedRef })
          .select("id").single();
      if (ins.error && /asset|category|impact|steps/.test(ins.error.message))
        ins = await sb.from("reports")
          .insert({ researcher_id: me.id, project_id: projectId, title, summary, sealed_ask_ref: sealedRef })
          .select("id").single();
      const { data, error } = ins;
      if (error) {
        subSay("On-chain report #" + oc.reportId + " submitted (" + oc.tx + ") but saving the web report failed: " +
          error.message + " — keep this reference and tell the Project Owner: " + sealedRef);
        return;
      }
      await audit(projectId, "submit", oc.tx, oc.researcher);
      // Optional proof files: uploaded to the private bucket now that
      // the report row exists. A failed file never loses the report.
      const files = pickedFiles;
      let attachNote = "";
      for (const f of files) {
        try { await uploadAttachment(data.id, f); }
        catch (e) { attachNote += " Attachment " + f.name + " failed: " + e.message; }
      }
      if (files.length && !attachNote) attachNote = " " + files.length + " attachment(s) uploaded ✓";
      ["sbTitle","sbSummary","sbAsset","sbImpact","sbSteps","sbRootCause","sbCwe","sbAsk","sbReportFiles"].forEach(id => { if ($(id)) $(id).value = ""; });
      try { window.localStorage.removeItem(DRAFT_KEY); } catch (e) { /* storage off */ }
      // Device-local severity label powers the My Submissions
      // severity filter; the sealed severity itself never leaves
      // the chain and this label never reaches the server.
      saveSeverityLabel(data.id, severity);
      if (window.SealedScopeDashboard)
        writeDrafts(window.SealedScopeDashboard.removeDraft(readDrafts(), currentDraftId));
      currentDraftId = null;
      renderSubmitIntel();
      subSay("Sealed report submitted on-chain (#" + oc.reportId + ") and saved ✓" + attachNote + " Track it and chat with the Triager on your Hunter page.");
      await loadReports();
      await openReport(data.id);
    } catch (e) { subSay("Submit failed: " + V().friendlyError(e)); }
    finally { btn.disabled = false; }
  };

  ["sbTitle","sbAsset","sbCategory","sbRootCause","sbCwe","sbSummary","sbImpact","sbSteps","sbReportProject"]
    .forEach(id => {
      const el = $(id);
      if (el) el.addEventListener("input", renderSubmitIntel);
      if (el) el.addEventListener("change", renderSubmitIntel);
    });
  try {
    const draft = JSON.parse(window.localStorage.getItem(DRAFT_KEY) || "null");
    if (draft && me === null) {
      // Restored only into the form; gate keeps it hidden until login,
      // and logout clears it. Ask/severity are never drafted.
      const map = { sbTitle: draft.title, sbAsset: draft.asset, sbCategory: draft.category,
        sbRootCause: draft.rootCause, sbCwe: draft.cwe, sbSummary: draft.summary,
        sbImpact: draft.impact, sbSteps: draft.steps };
      Object.keys(map).forEach(id => { if ($(id) && map[id]) $(id).value = map[id]; });
    }
  } catch (e) { /* storage off / bad draft */ }
  // Submitted/Drafts tabs + sealed-safe filters + draft/target wiring.
  const tabSub = $("sbTabSubmitted"), tabDr = $("sbTabDrafts");
  if (tabSub) tabSub.onclick = () => { submissionTab = "submitted"; paintSubmissionTabs(); };
  if (tabDr) tabDr.onclick = () => { submissionTab = "drafts"; paintSubmissionTabs(); renderDrafts(); };
  ["sbSeverityFilter", "sbMediationFilter", "sbPayoutFilter"].forEach(id => {
    const el = $(id);
    if (el) el.addEventListener("change", () => { reportsShown = 20; loadReports(); });
  });
  const saveDraftBtn = $("sbSaveDraft");
  if (saveDraftBtn) saveDraftBtn.onclick = () => saveCurrentDraft(true);
  const scopeTargetSel = $("sbScopeTarget");
  if (scopeTargetSel) scopeTargetSel.addEventListener("change", () => {
    if (!scopeTargetSel.value) return;
    const asset = $("sbAsset");
    if (asset) { asset.value = scopeTargetSel.value;
      asset.dispatchEvent(new Event("input", { bubbles: true })); }
    say("Target filled from the published in-scope list — check it matches the exact contract / URL / function you tested.");
  });
  const reportProjectSel = $("sbReportProject");
  if (reportProjectSel) reportProjectSel.addEventListener("change", () => {
    populateScopeTargets(projects.find(pr => pr.id === reportProjectSel.value) || null);
  });
  const reportsMoreBtn = $("sbReportsMore");
  if (reportsMoreBtn) reportsMoreBtn.onclick = async () => {
    if (Date.now() - reportPageIssuedAt > PAGE_TTL_MS) {
      const anchor = captureAnchor("[data-report-id]", "data-report-id");
      await loadReports();
      reportPageIssuedAt = Date.now();
      restoreAnchor("[data-report-id]", "data-report-id", anchor);
      pageToast("Inbox refreshed — your place is kept.");
      return;
    }
    reportsShown += 20; loadReports();
  };
  ["sbReportSearch","sbQueueFilter","sbReportProjectFilter","sbReportSort"].forEach(id => {
    const el = $(id);
    if (el) el.addEventListener("input", () => { reportsShown = 20; });
    if (el) el.addEventListener("change", () => { reportsShown = 20; });
  });
  const exportBtn = $("sbExportReports");
  if (exportBtn) exportBtn.onclick = () => {
    if (!me || !TI()) return;
    const blob = new Blob([TI().reportsCsv(reports)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "sealedscope-reports.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    say("Exported " + reports.length + " report(s) as CSV — metadata only, no amounts.");
  };

  // Bulk triage + saved-view controls (Triager only; server RPCs
  // and RLS re-check every item — these buttons are not the guard).
  const bulkSelectBtn = $("sbBulkSelectVisible");
  if (bulkSelectBtn) bulkSelectBtn.onclick = () => {
    const D = window.SealedScopeDashboard;
    visibleReportIds.forEach(id => {
      const r = reports.find(x => x.id === id);
      if (r && D && D.bulkAssignEligible(r)) bulkSelected.add(id);
    });
    renderBulkBar(); loadReports();
  };
  const bulkClearBtn = $("sbBulkClear");
  if (bulkClearBtn) bulkClearBtn.onclick = () => {
    bulkSelected.clear(); bulkReasons.clear();
    const res = $("sbBulkResults"); if (res) res.textContent = "";
    renderBulkBar(); loadReports();
  };
  const bulkAssignBtn = $("sbBulkAssign");
  if (bulkAssignBtn) bulkAssignBtn.onclick = () => bulkAssign();
  const bulkStatusBtn = $("sbBulkApplyStatus");
  if (bulkStatusBtn) bulkStatusBtn.onclick = () => bulkApplyStatus();
  const saveViewBtn = $("sbSaveView");
  if (saveViewBtn) saveViewBtn.onclick = () => {
    const D = window.SealedScopeDashboard;
    const st = $("sbViewStatus");
    if (!isTriagerNow() || !D) return;
    const name = ($("sbViewName")?.value || "").trim();
    if (!name) { if (st) st.textContent = "Name the view first."; return; }
    const next = D.upsertView(loadViews(), currentView(name));
    if (!next) {
      if (st) st.textContent = "View limit reached (" + D.VIEW_LIMIT +
        " on this device) — delete one, or reuse an existing name to overwrite it.";
      return;
    }
    storeViews(next);
    if ($("sbViewName")) $("sbViewName").value = "";
    if (st) st.textContent = "Saved view: " + name + " (this device only).";
    renderSavedViews();
  };

  // Send stays disabled until there is text (all chat boxes).
  [["sbProjectChatInput","sbProjectChatSend"],["sbChatInput","sbSend"]].forEach(([inp,btn])=>{
    const i=$(inp), b=$(btn); if(!i||!b) return;
    const sync=()=>{ b.disabled=!i.value.trim(); };
    i.addEventListener("input",sync); sync();
  });
  const projectChatSendBtn = $("sbProjectChatSend");
  if (projectChatSendBtn) projectChatSendBtn.onclick = async () => {
    if (!me || !activeProjectChat) return;
    const input = $("sbProjectChatInput");
    const body = input.value.trim();
    if (!body) { projectChatSay("Write a message first."); return; }
    if (body.length > 1000) { projectChatSay("Message is too long (1000 characters max)."); return; }
    const project = activeProjectChat, uid = me.id;
    projectChatSendBtn.disabled = true;
    projectChatSay("Sending…");
    const { data, error } = await sb.from("project_messages")
      .insert({ project_id: project.id, sender_id: uid, body })
      .select("id,project_id,sender_id,sender_name,sender_role,body,created_at")
      .single();
    projectChatSendBtn.disabled = false;
    if (!me || me.id !== uid || !activeProjectChat || activeProjectChat.id !== project.id) return;
    if (error) {
      projectChatSay("Message failed: " + error.message +
        " — project chat needs migration-project-chat-email.sql and has a rate limit.");
      return;
    }
    input.value = "";
    projectChatSendBtn.disabled = true;
    projectChatSay("");
    const thread = $("sbProjectThread");
    if (thread && thread.textContent.startsWith("No messages yet")) thread.textContent = "";
    if (data) appendProjectMessage(data, project);
  };
  const projectChatInput = $("sbProjectChatInput");
  if (projectChatInput) projectChatInput.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); projectChatSendBtn.click(); }
  });

  $("sbSend").onclick = async () => {
    const body = $("sbChatInput").value.trim();
    if (!body || !activeReport) return;
    $("sbChatInput").value = "";
    $("sbSend").disabled = true;
    const { error } = await sb.from("messages")
      .insert({ report_id: activeReport, sender_id: me.id, body });
    if (error) say("Message failed: " + error.message);
    // Own message arrives back through realtime; loadMessages dedupes by id.
  };
  $("sbChatInput").addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); $("sbSend").click(); }
  });

  // ---- Triage lifecycle: duplicate / needs-info / retest ----------
  // Server is the guard (migration-triage-lifecycle.sql): transitions,
  // duplicate-of (same project, earlier, non-duplicate), written
  // reasons and assignment are re-checked in the database. This UI
  // only guides; approve/claim stay on-chain only.
  function populateDuplicateOptions() {
    const sel = $("sbDuplicateOf");
    if (!sel) return;
    const keep = sel.value;
    sel.textContent = "";
    const o = document.createElement("option");
    o.value = ""; o.textContent = "Pick the original report…";
    sel.appendChild(o);
    if (!activeReportRow) return;
    reports
      .filter(r => r.id !== activeReportRow.id &&
        r.project_id === activeReportRow.project_id &&
        r.status !== "duplicate" &&
        new Date(r.created_at) < new Date(activeReportRow.created_at))
      .forEach(r => {
        const op = document.createElement("option");
        op.value = r.id;
        op.textContent = `${r.title} · ${r.status} · ${fmtDate(r.created_at)}`;
        sel.appendChild(op);
      });
    if (keep) sel.value = keep;
    if (activeReportRow.duplicate_of) sel.value = activeReportRow.duplicate_of;
  }

  function renderRetestTools() {
    const panel = $("sbRetestTools");
    if (!panel) return;
    const r = activeReportRow;
    panel.hidden = !(me && r);
    if (!me || !r) return;
    const D = window.SealedScopeDashboard;
    const st = $("sbRetestStatus");
    if (st) st.textContent =
      `${r.title} · ${D ? D.statusLabel(r.status) : r.status}` +
      (r.fix_note ? " · Fix: " + r.fix_note : "") +
      (r.retest_count ? ` · Retests so far: ${r.retest_count}` : "") +
      (r.status === "retesting" ? " · Hunter/Triager: retest and record the result." :
       ["approved", "claimed"].includes(r.status)
         ? " · Fix deployed? Project Owner/Triager can request a retest."
         : " · Retest opens after blind approval.");
    const canRequest = ["program", "admin"].includes(me.role) &&
      ["approved", "claimed"].includes(r.status);
    const canConfirm = (me.role === "researcher" || me.role === "admin") &&
      r.status === "retesting";
    if ($("sbRequestRetest")) $("sbRequestRetest").disabled = !canRequest;
    if ($("sbFixNote")) $("sbFixNote").disabled = !canRequest;
    if ($("sbRetestPass")) $("sbRetestPass").disabled = !canConfirm;
    if ($("sbRetestFail")) $("sbRetestFail").disabled = !canConfirm;
    if ($("sbRetestReason")) $("sbRetestReason").disabled = !canConfirm;
  }

  async function rpcOrExplain(fn, args, okMsg) {
    const { error } = await sb.rpc(fn, args);
    if (error) {
      say(/function|schema cache|404/i.test(error.message || "")
        ? "Lifecycle tools need supabase/migration-triage-lifecycle.sql run once in the Supabase SQL Editor. (" + error.message + ")"
        : "Failed: " + error.message);
      return false;
    }
    say(okMsg);
    await loadReports();
    renderRetestTools();
    return true;
  }
  const reqRetestBtn = $("sbRequestRetest");
  if (reqRetestBtn) reqRetestBtn.onclick = async () => {
    if (!activeReport) { say("Pick a report first."); return; }
    const note = $("sbFixNote")?.value.trim() || "";
    if (note.length < 3) { say("Write the fix note first — what was fixed, where."); return; }
    reqRetestBtn.disabled = true;
    try {
      await rpcOrExplain("request_retest",
        { p_report_id: activeReport, p_fix_note: note },
        "Retest requested — Hunter notified in-app. Fix note is on the report.");
    } finally { renderRetestTools(); }
  };
  async function confirmRetest(passed) {
    if (!activeReport) { say("Pick a report first."); return; }
    const reason = $("sbRetestReason")?.value.trim() || "";
    if (!passed && reason.length < 3) {
      say("Write why it still reproduces — a failed retest needs evidence."); return;
    }
    await rpcOrExplain("confirm_retest",
      { p_report_id: activeReport, p_passed: passed, p_reason: reason },
      passed ? "Retest passed — report resolved. ✓"
             : "Retest failed — report back to its approved/claimed state; fix and request retest again.");
  }
  if ($("sbRetestPass")) $("sbRetestPass").onclick = () => confirmRetest(true);
  if ($("sbRetestFail")) $("sbRetestFail").onclick = () => confirmRetest(false);
  const assignMeBtn = $("sbAssignMe");
  if (assignMeBtn) assignMeBtn.onclick = async () => {
    if (!activeReport) { say("Pick a report first."); return; }
    await rpcOrExplain("assign_report",
      { p_report_id: activeReport, p_assigned_to: me.id },
      "Assigned to you — it is in your queue now.");
  };


  // Managed triage quick actions: templates fill for review;
  // escalate/reopen use existing server RPCs (assign_report +
  // triage_report) so assignment, CAS, second-reviewer reopen and
  // audit logging stay server-enforced. Owner cannot triage.
  ["sbManagedLane", "sbManagedCategory"].forEach(id => {
    const n = $(id); if (n) n.addEventListener("change", loadReports);
  });
  if ($("sbApplyTemplate")) $("sbApplyTemplate").onclick = () =>
    fillTriageTemplate($("sbTriageTemplate")?.value || "");
  if ($("sbEscalateReport")) $("sbEscalateReport").onclick = async () => {
    const t = fillTriageTemplate("escalate"); if (!t) return;
    const st = $("sbQuickStatus");
    if (me.role === "program") {
      if (st) st.textContent = "Escalation template filled in report chat. As Project Owner you do not triage — assign/approve Triagers in Project Triagers below, then Send the chat if it reads right.";
      $("sbAssignProject")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (me.role !== "admin") return;
    const a = await sb.rpc("assign_report",
      { p_report_id: activeReport, p_assigned_to: me.id });
    if (a.error && !/open queue/i.test(a.error.message || "")) {
      if (st) st.textContent = "Escalate assign failed: " + a.error.message; return;
    }
    if (["submitted", "triaging", "needs_info"].includes(activeReportRow.status)) {
      const r = await sb.rpc("triage_report", {
        p_report_id: activeReport, p_status: "triaging", p_reason: t.reason,
        p_duplicate_of: null, p_category: null,
        p_expected_status: activeReportRow.status });
      if (r.error) {
        if (st) st.textContent = "Escalated assignment, but status move failed: " + r.error.message;
        await loadReports(); return;
      }
    }
    await sb.from("report_internal_notes").insert({
      report_id: activeReport, author_id: me.id,
      body: "Escalated via managed triage: " + t.reason });
    if (st) st.textContent = "Escalated: assigned to you, moved to Triaging, internal note added. Chat template is filled for your review before Send.";
    await loadReports();
  };
  if ($("sbReopenReport")) $("sbReopenReport").onclick = () => {
    const t = fillTriageTemplate("reopen"); if (!t) return;
    const st = $("sbQuickStatus");
    if (me.role !== "admin") {
      if (st) st.textContent = "Reopen is a Triager action (second reviewer or overturned mediation). Template is in chat — ask the assigned Triager to reopen with a written reason.";
      return;
    }
    if (!["approved", "resolved"].includes(activeReportRow.status)) {
      if (st) st.textContent = "Only approved/resolved reports can reopen. Claimed/retesting stay locked by the server.";
      return;
    }
    if (st) st.textContent = "Reopen filled: status Triaging + written reason. Review, then press Apply lifecycle status — server requires an overturned dispute or a second Triager different from the decider.";
    $("sbApplyStatus")?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  if ($("sbMediationHelp")) $("sbMediationHelp").onclick = () => {
    const t = fillTriageTemplate("mediation_help"); if (!t) return;
    const st = $("sbQuickStatus");
    if (st) st.textContent = "Mediation help filled in chat. Dispute Center has the checklist/template; one appeal, second reviewer, amounts sealed.";
  };
  if ($("sbVaultCheck")) $("sbVaultCheck").onclick = () => {
    const t = fillTriageTemplate("vault_check"); if (!t) return;
    const st = $("sbQuickStatus");
    const vault = activeReportRow?.projects?.vault_address || "";
    if ($("sbOcRefresh") && !$("sbOnchain")?.hidden) $("sbOcRefresh").click();
    if (st) st.textContent = vault
      ? "Vault check: " + vault + " — on-chain status refreshed below; caps/Triager/Auditor binding reads from chain, amount stays sealed."
      : "Vault check: this project has no vault bound yet. Project Owner deploys/funds from My projects; Hunters cannot claim without a vault.";
    ($("sbOnchain") && !$("sbOnchain").hidden ? $("sbOnchain")
      : $("sbMyProjects"))?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  async function copyText(text, statusId, ok) {
    const st = $(statusId);
    try { await navigator.clipboard.writeText(text); if (st) st.textContent = ok; }
    catch (e) { if (st) st.textContent = "Copy failed — select the template text and copy manually."; }
  }
  if ($("sbCopyMediationTemplate")) $("sbCopyMediationTemplate").onclick = () =>
    copyText($("sbMediationTemplate")?.value || "", "sbMediationCopyStatus",
      "Mediation template copied.");
  if ($("audCopyTemplate")) $("audCopyTemplate").onclick = () =>
    copyText($("audTemplate")?.value || "", "audTemplateStatus",
      "Auditor receipt request copied.");
  if ($("audMediationTemplate")) $("audMediationTemplate").onclick = () => {
    if ($("audTemplate")) $("audTemplate").value =
      "Mediation boundary: Auditors do not mediate and cannot open severity, ask or tier. Please route the appeal to the Hunter/Triager dispute lane; I can verify receipt binding only.";
    if ($("audTemplateStatus")) $("audTemplateStatus").textContent =
      "Mediation boundary template filled — copy it before sending.";
  };
  if ($("audVaultTemplate")) $("audVaultTemplate").onclick = () => {
    const v = $("audVault")?.value.trim() || "";
    if ($("audTemplate")) $("audTemplate").value =
      "Vault check" + (v ? " for " + v : "") +
      ": caps, Owner/Triager/Auditor separation and receipt binding are verified from public BSC testnet data. Amount stays sealed; receipt decrypt needs the disclosed auditor wallet.";
    if ($("audTemplateStatus")) $("audTemplateStatus").textContent =
      "Vault check template filled — copy it before sending.";
  };

  $("sbApplyStatus").onclick = async () => {
    if (!activeReport) { say("Pick a report first."); return; }
    const status = $("sbStatusSelect").value;
    const cat = $("sbDecisionCategory")?.value || "";
    const reason = ($("sbDecisionReason")?.value.trim() || "");
    const dupOf = $("sbDuplicateOf")?.value || null;
    if (["needs_info", "duplicate", "rejected"].includes(status) && reason.length < 3) {
      say("Write the reason first — needs-info, duplicate and reject all need a written reason.");
      return;
    }
    if (status === "duplicate" && !dupOf) {
      say("Pick the original report — duplicate must link to the first report of the same root cause.");
      return;
    }
    if (status === "rejected" && activeReportRow?.sealed_ask_ref) {
      say("Use Reject on-chain — this report exists in the vault."); return;
    }
    const category = (status === "needs_info" ? "needs_info"
      : status === "duplicate" ? "duplicate"
      : status === "rejected" ? (cat || "not_applicable") : cat).replace(/-/g, "_");
    const { error } = await sb.rpc("triage_report", {
      p_report_id: activeReport, p_status: status, p_reason: reason,
      p_duplicate_of: status === "duplicate" ? dupOf : null,
      p_category: category || null,
      // CAS: fail stale if someone moved the report since we loaded it.
      p_expected_status: activeReportRow?.status || null,
    });
    if (error && /function|schema cache/i.test(error.message || "") &&
        ["submitted", "triaging", "rejected"].includes(status)) {
      // Pre-migration fallback: old direct update for the coarse states.
      const patch = { status, approved_tier: status === "rejected" ? 0 : null };
      const upd = await sb.from("reports").update(patch).eq("id", activeReport)
        .eq("status", activeReportRow?.status || "").select("id");
      if (upd.error) { say("Update failed: " + upd.error.message); return; }
      if (!upd.data?.length) { say("Stale report — someone moved it first. Refresh and retry."); await loadReports(); return; }
      await logDecision(activeReport, status, patch.approved_tier,
        (category ? "[" + category + "] " : "") + reason);
      say("Report updated (pre-migration path — run supabase/migration-triage-lifecycle.sql for needs-info/duplicate/retest).");
      await loadReports(); await loadMyProfile();
      return;
    }
    if (error) { say("Triage failed: " + error.message); return; }
    say(status === "needs_info"
      ? "Needs info — SLA clock paused, Hunter notified. Their reply moves it back to Triaging."
      : status === "duplicate"
        ? "Marked duplicate of the original report (first wins). Hunter notified with your reason."
        : "Report updated (blind — the ask was never shown). Decision logged.");
    await loadReports();
    await loadMyProfile();
  };

  // Session expiry or sign-out in another tab: hide features and drop
  // any loaded report/chat data right away.
  sb.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT" && me) {
      clearSession("Session ended. Sign in again to use the app.");
    }
    if (event === "SIGNED_IN" && session && !me) {
      loadProfileOnce(session.user)
        .then(ok => { if (ok) say("Signed in."); })
        .catch(e => clearSession("Signed in, but profile failed: " + e.message));
    }
  });

  // OAuth failure returns with ?error_description=... — show it
  // plainly and clean the URL (hash route is kept).
  let authUrlError = null;
  try {
    const q = new URLSearchParams(location.search);
    authUrlError = q.get("error_description") || q.get("error");
    if (authUrlError) history.replaceState(null, "", location.pathname + location.hash);
  } catch (e) { /* ignore */ }

  // Restore an existing session on page load. Features stay hidden while
  // this is loading, and stay hidden if it errors — no data leak on error.
  applyGate();
  syncPickerFromHash();
  loadProjects();
  loadLeaderboard();
  let sessionSettled = false;
  setTimeout(() => { if (!sessionSettled && !me)
    say("Connection is slow — you can still try signing in, or reload."); }, 8000);
  sb.auth.getSession().then(async ({ data }) => {
    sessionSettled = true;
    if (data.session) {
      try { if (await loadProfileOnce(data.session.user)) say("Signed in."); }
      catch (e) { clearSession("Session found, profile failed: " + e.message); }
    } else {
      renderAuth();
      say(authUrlError
        ? "Sign-in failed: " + authUrlError + " — try email, Google, or connect wallet again."
        : "");
    }
  });
})();
