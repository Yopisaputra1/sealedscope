// SealedScope real app: Supabase email auth + reports + realtime chat.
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
    ["wallet-card", "demo-login", "simulator"].forEach(id => {
      const el = $(id); if (el) el.hidden = false;
    });
    const auth = $("sbAuthForm"); if (auth) auth.hidden = true;
    statusEl.textContent =
      "Demo fallback active — Supabase config is empty, so the local demo above is used. " +
      "See SUPABASE-SETUP.md to switch on real login + chat.";
    return;
  }

  const sb = window.supabase.createClient(cfg.url, cfg.anonKey);
  const roleLabel = { program: "Program", admin: "Admin", researcher: "Researcher" };
  let me = null;        // { id, email, role, requested_role, role_status }
  let pickedRole = "researcher";
  let pickedDirty = false; // user explicitly clicked the picker this visit
  let reports = [];
  let activeReport = null;
  let channel = null;

  const say = t => { statusEl.textContent = t; };
  const esc = t => String(t ?? "");

  // Role picker (before login): the pick is only a REQUEST. Researcher is
  // active immediately; Admin stays pending until an approved Program
  // approves it in the UI, Program until the owner approves in SQL. The
  // client can never grant itself a privileged role — the
  // database trigger + RLS enforce that even against direct API calls.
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

  // UI gate: app features stay hidden until a session AND profile role are
  // loaded. This is presentation only, NOT the security boundary — RLS in
  // supabase/schema.sql (default-deny, per-row policies) is the real guard
  // against anon/direct-API access and client-side tampering.
  function applyGate() {
    const loggedIn = !!me;
    // Wallet + simulator unlock after login for every role. The demo role
    // switcher stays hidden once real login exists, so nobody can confuse
    // a demo role with their real profiles.role.
    ["wallet-card", "simulator"].forEach(id => {
      const el = $(id); if (el) el.hidden = !loggedIn;
    });
    const demo = $("demo-login"); if (demo) demo.hidden = true;
    $("sbAuthForm").hidden = loggedIn;
    $("sbApp").hidden = !loggedIn;
    if (!loggedIn) {
      // Never leave a previous user's data in the DOM after logout/expiry.
      $("sbReports").textContent = "";
      $("sbThread").textContent = "";
      $("sbWho").textContent = "";
      const pa = $("sbPendingAdmins"); if (pa) pa.textContent = "";
      const ca = $("sbCurrentAdmins"); if (ca) ca.textContent = "";
    }
    // Role features: researcher creates own reports; admin triages
    // (status + blind tier); program reads/chats only — no approve tools.
    $("sbNewReport").hidden = !(me && me.role === "researcher");
    $("sbStaffTools").hidden = !(me && me.role === "admin");
    const pn = $("sbProgramNote");
    if (pn) pn.hidden = !(me && me.role === "program");
    const pam = $("sbProgramAdmins");
    if (pam) pam.hidden = !(me && me.role === "program" &&
      me.role_status === "approved");
    const pend = $("sbPendingNote");
    if (pend) {
      const isPending = !!(me && me.role_status === "pending" &&
        me.requested_role && me.requested_role !== me.role);
      pend.hidden = !isPending;
      if (isPending) pend.textContent =
        `⏳ ${roleLabel[me.requested_role] || me.requested_role} role requested — pending ${me.requested_role === "admin" ? "Program" : "owner"} approval. ` +
        `Until it is approved you are signed in as ${roleLabel[me.role] || me.role} and privileged tools stay locked.`;
    }
  }

  function renderAuth() {
    applyGate();
    if (me) {
      $("sbWho").textContent =
        `${me.email} · ${roleLabel[me.role] || me.role}`;
    }
  }

  function clearSession(message) {
    if (channel) { sb.removeChannel(channel); channel = null; }
    me = null; reports = []; activeReport = null;
    renderAuth();
    if (message) say(message);
  }

  async function loadProfile(user) {
    let { data, error } = await sb.from("profiles")
      .select("id,email,role,requested_role,role_status").eq("id", user.id).single();
    if (error) {
      // Live DB may not have the role-request migration yet: fall back to
      // the basic profile and treat the current role as approved.
      const basic = await sb.from("profiles")
        .select("id,email,role").eq("id", user.id).single();
      if (basic.error) throw basic.error;
      data = { ...basic.data, requested_role: basic.data.role, role_status: "approved" };
    }
    me = data;
    // Existing account + explicit picker click this visit = new role
    // request. The DB trigger forces it to pending; it cannot self-approve.
    if (pickedDirty && pickedRole !== (me.requested_role || me.role)) {
      const upd = await sb.from("profiles")
        .update({ requested_role: pickedRole }).eq("id", me.id)
        .select("id,email,role,requested_role,role_status").single();
      if (!upd.error) me = upd.data;
      pickedDirty = false;
    }
    renderAuth();
    await loadReports();
    if (me.role === "program" && me.role_status === "approved") {
      await loadAdmins();
    }
  }

  // Program manages Admins. The RPCs re-check on the server that the
  // caller is an approved Program and the target is a pending Admin
  // request — hiding this panel is presentation, not the guard.
  async function loadAdmins() {
    const pendEl = $("sbPendingAdmins"), curEl = $("sbCurrentAdmins");
    if (!pendEl || !curEl) return;
    const [pend, cur] = await Promise.all([
      sb.rpc("list_pending_admin_requests"),
      sb.rpc("list_admins"),
    ]);
    if (pend.error || cur.error) {
      pendEl.textContent =
        "Admin list unavailable — run supabase/migration-program-adds-admin.sql once in the Supabase SQL Editor.";
      curEl.textContent = "";
      return;
    }
    pendEl.textContent = "";
    if (!pend.data.length) pendEl.textContent = "No pending Admin requests.";
    pend.data.forEach(r => {
      const row = document.createElement("div");
      row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `⏳ ${r.email} · requested ${new Date(r.role_requested_at).toLocaleDateString()}` +
        (r.expired ? " · expired — reject and ask them to re-request" : "");
      const acts = document.createElement("span");
      acts.className = "acts";
      const ok = document.createElement("button");
      ok.type = "button"; ok.textContent = "Approve";
      ok.disabled = !!r.expired;
      ok.onclick = () => decideAdmin("approve_admin_request", r, "Admin approved: ");
      const no = document.createElement("button");
      no.type = "button"; no.textContent = "Reject";
      no.onclick = () => decideAdmin("reject_admin_request", r, "Admin request rejected: ");
      acts.append(ok, no);
      row.append(label, acts);
      pendEl.appendChild(row);
    });
    curEl.textContent = "";
    if (!cur.data.length) curEl.textContent = "No approved Admins yet.";
    cur.data.forEach(r => {
      const row = document.createElement("div");
      row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `🛡️ ${r.email} · Admin`;
      const acts = document.createElement("span");
      acts.className = "acts";
      const rv = document.createElement("button");
      rv.type = "button"; rv.textContent = "Revoke";
      rv.onclick = () => decideAdmin("revoke_admin", r, "Admin revoked: ");
      acts.appendChild(rv);
      row.append(label, acts);
      curEl.appendChild(row);
    });
  }

  async function decideAdmin(fn, r, doneMsg) {
    const { error } = await sb.rpc(fn, { target: r.id });
    if (error) { say("Admin decision failed: " + error.message); return; }
    say(doneMsg + r.email + " (audit-logged).");
    await loadAdmins();
  }

  // A revoked/demoted role must hit already-open sessions too: RLS stops
  // staff data at once, and this refresh re-gates the UI within 30s.
  setInterval(async () => {
    if (!me) return;
    const { data, error } = await sb.from("profiles")
      .select("id,email,role,requested_role,role_status").eq("id", me.id).single();
    if (error || !data) return;
    if (data.role !== me.role || data.role_status !== me.role_status) {
      me = data;
      activeReport = null;
      renderAuth();
      say(`Your role is now ${roleLabel[me.role] || me.role}.`);
      await loadReports();
      if (me.role === "program" && me.role_status === "approved") await loadAdmins();
    }
  }, 30000);

  async function loadReports() {
    const { data, error } = await sb.from("reports")
      .select("id,title,status,approved_tier,created_at,researcher_id")
      .order("created_at", { ascending: false });
    if (error) { say("Could not load reports: " + error.message); return; }
    reports = data;
    const list = $("sbReports");
    list.textContent = "";
    if (!reports.length) {
      list.textContent = me.role === "researcher"
        ? "No reports yet — create your first sealed report below."
        : "No reports yet.";
    }
    reports.forEach(r => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sb-report" + (activeReport === r.id ? " on" : "");
      b.textContent = `${r.title} · ${r.status}` +
        (r.approved_tier != null ? ` · tier ${r.approved_tier}` : "");
      b.onclick = () => openReport(r.id);
      list.appendChild(b);
    });
    applyGate(); // role tools follow profiles.role, refreshed on every load
  }

  async function loadMessages() {
    const thread = $("sbThread");
    thread.textContent = "";
    if (!activeReport) { thread.textContent = "Pick a report to chat."; return; }
    const { data, error } = await sb.from("messages")
      .select("id,sender_id,body,created_at")
      .eq("report_id", activeReport)
      .order("created_at", { ascending: true });
    if (error) { say("Could not load chat: " + error.message); return; }
    data.forEach(m => appendMessage(m));
    thread.scrollTop = thread.scrollHeight;
  }

  function appendMessage(m) {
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

  async function openReport(id) {
    activeReport = id;
    await loadReports();
    await loadMessages();
    if (channel) sb.removeChannel(channel);
    // Realtime: new chat rows for this report stream in without refresh.
    channel = sb.channel("report-" + id)
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "messages",
          filter: "report_id=eq." + id },
        payload => appendMessage(payload.new))
      .on("postgres_changes",
        { event: "UPDATE", schema: "public", table: "reports",
          filter: "id=eq." + id },
        () => loadReports())
      .subscribe();
  }

  async function auth(mode) {
    const email = $("sbEmail").value.trim();
    const password = $("sbPassword").value;
    if (!email || !password) { say("Fill email and password first."); return; }
    say(mode === "up" ? "Creating account…" : "Signing in…");
    const fn = mode === "up" ? "signUp" : "signInWithPassword";
    const args = mode === "up"
      ? { email, password, options: { data: { requested_role: pickedRole } } }
      : { email, password };
    const { data, error } = await sb.auth[fn](args);
    if (error) { say("Auth failed: " + error.message); return; }
    if (!data.session) {
      say(pickedRole === "researcher"
        ? "Account created. Confirm your email, then sign in as Researcher."
        : `Account created. Confirm your email, then sign in — your ${roleLabel[pickedRole]} request will show as pending ${pickedRole === "admin" ? "Program" : "owner"} approval.`);
      return;
    }
    try { await loadProfile(data.session.user); say("Signed in."); }
    catch (e) { clearSession("Signed in, but profile failed: " + e.message); }
  }

  const refreshAdmins = $("sbRefreshAdmins");
  if (refreshAdmins) refreshAdmins.onclick = () => loadAdmins();
  $("sbSignIn").onclick = () => auth("in");
  $("sbSignUp").onclick = () => auth("up");
  $("sbSignOut").onclick = async () => {
    await sb.auth.signOut();
    clearSession("Signed out. App features are hidden again.");
  };

  $("sbCreateReport").onclick = async () => {
    const title = $("sbTitle").value.trim();
    const summary = $("sbSummary").value.trim();
    if (title.length < 3) { say("Report title needs at least 3 characters."); return; }
    // No plain ask/severity is sent or stored — sealed on-chain only.
    const { data, error } = await sb.from("reports")
      .insert({ researcher_id: me.id, title, summary })
      .select("id").single();
    if (error) { say("Could not create report: " + error.message); return; }
    $("sbTitle").value = ""; $("sbSummary").value = "";
    say("Report created.");
    await openReport(data.id);
  };

  $("sbSend").onclick = async () => {
    const body = $("sbChatInput").value.trim();
    if (!body || !activeReport) return;
    $("sbChatInput").value = "";
    const { error } = await sb.from("messages")
      .insert({ report_id: activeReport, sender_id: me.id, body });
    if (error) say("Message failed: " + error.message);
    // Own message arrives back through realtime; loadMessages dedupes by id.
  };
  $("sbChatInput").addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); $("sbSend").click(); }
  });

  $("sbApplyStatus").onclick = async () => {
    if (!activeReport) { say("Pick a report first."); return; }
    const status = $("sbStatusSelect").value;
    const tierRaw = $("sbTierSelect").value;
    const patch = { status, approved_tier: tierRaw === "" ? null : +tierRaw };
    const { error } = await sb.from("reports").update(patch).eq("id", activeReport);
    if (error) { say("Update failed: " + error.message); return; }
    say("Report updated (blind — the ask was never shown).");
    await loadReports();
  };

  // Session expiry or sign-out in another tab: hide features and drop
  // any loaded report/chat data right away.
  sb.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT" && me) {
      clearSession("Session ended. Sign in again to use the app.");
    }
  });

  // Restore an existing session on page load. Features stay hidden while
  // this is loading, and stay hidden if it errors — no data leak on error.
  applyGate();
  sb.auth.getSession().then(async ({ data }) => {
    if (data.session) {
      try { await loadProfile(data.session.user); say("Signed in."); }
      catch (e) { clearSession("Session found, profile failed: " + e.message); }
    } else {
      renderAuth();
      say("Real app ready — sign in or create an account.");
    }
  });
})();
