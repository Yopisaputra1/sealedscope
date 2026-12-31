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
  let projects = []; let myProjects = []; let adminsList = []; let editingProject = null;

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
      const mp = $("sbMyProjects"); if (mp) mp.textContent = "";
      myProjects = []; adminsList = []; editingProject = null;
    }
    // Role features: researcher creates own reports; admin triages
    // (status + blind tier); program reads/chats only — no approve tools.
    $("sbNewReport").hidden = !(me && me.role === "researcher");
    $("sbStaffTools").hidden = !(me && me.role === "admin");
    const pn = $("sbProgramNote");
    if (pn) pn.hidden = !(me && me.role === "program");
    const pp = $("sbProgramProjects");
    if (pp) pp.hidden = !(me && me.role === "program" && me.role_status === "approved");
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
    await loadProjects();
    await loadReports();
    if (me.role === "program" && me.role_status === "approved") {
      await loadAdmins();
      await loadMyProjects();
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
    adminsList = cur.data;
    const sel = $("sbAssignAdmin");
    if (sel) { sel.textContent = ""; const o=document.createElement("option"); o.value=""; o.textContent="Pick an approved Admin…"; sel.appendChild(o);
      adminsList.forEach(a=>{ const op=document.createElement("option"); op.value=a.id; op.textContent=a.email; sel.appendChild(op); }); }
  }

  async function decideAdmin(fn, r, doneMsg) {
    const { error } = await sb.rpc(fn, { target: r.id });
    if (error) { say("Admin decision failed: " + error.message); return; }
    say(doneMsg + r.email + " (audit-logged).");
    await loadAdmins();
  }


  // Public directory: RLS exposes only ACTIVE projects' public fields to
  // anon. Reports/chat/ask have no anon grant and stay private.
  const capsText = c => Array.isArray(c) ? c.join("/") : "0/100/500/2000/10000";
  function showProjectDetail(pr, example) {
    const d = $("sbProjectDetail"); if (!d) return;
    d.hidden = false; d.textContent = "";
    const h = document.createElement("h3");
    h.textContent = pr.name + (example ? " (example/demo)" : "");
    const body = document.createElement("p"); body.className = "hint";
    body.textContent = example
      ? "Example made by the SealedScope team. Not an official program and not open for reports. Scope: " + pr.scope + " · Tier caps: " + capsText(pr.tier_caps)
      : (pr.description || "") + " Scope: " + (pr.scope || "—") + " · Tier caps: " + capsText(pr.tier_caps) +
        " · Status: " + pr.status + (pr.vault_address ? " · Vault: " + pr.vault_address : " · Vault: not deployed/recorded yet (no auto-deploy)");
    d.append(h, body);
    if (!example && me && me.role === "researcher") {
      const b = document.createElement("button"); b.type = "button";
      b.textContent = "Report to this project";
      b.onclick = () => { const sel = $("sbReportProject"); if (sel) sel.value = pr.id; say("Project selected: " + pr.name); };
      d.appendChild(b);
    }
  }
  document.querySelectorAll("[data-example-project]").forEach(btn => {
    btn.onclick = () => showProjectDetail({
      name: btn.dataset.exampleProject,
      scope: btn.dataset.exampleProject.startsWith("Solana") ? "example programs & wallets" : "example nodes & wallets",
      tier_caps: [0,100,500,2000,10000]
    }, true);
  });
  function renderProjects() {
    const q = ($("sbProjectSearch")?.value || "").toLowerCase();
    const list = $("sbProjects"); if (!list) return;
    list.textContent = "";
    const shown = projects.filter(pr => !q ||
      (pr.name + " " + (pr.scope||"") + " " + (pr.description||"")).toLowerCase().includes(q));
    if (!shown.length) list.textContent = "No active projects yet. A Program can create Project A / Project B after login.";
    shown.forEach(pr => {
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `🏛️ ${pr.name} · ${pr.status} · caps ${capsText(pr.tier_caps)}`;
      const acts = document.createElement("span"); acts.className = "acts";
      const v = document.createElement("button"); v.type = "button"; v.textContent = "View";
      v.onclick = () => showProjectDetail(pr, false);
      acts.appendChild(v); row.append(label, acts); list.appendChild(row);
    });
    const sel = $("sbReportProject");
    if (sel) { const cur = sel.value; sel.textContent = "";
      const o = document.createElement("option"); o.value = ""; o.textContent = "Pick a project…"; sel.appendChild(o);
      projects.forEach(pr => { const op = document.createElement("option"); op.value = pr.id; op.textContent = pr.name; sel.appendChild(op); });
      sel.value = cur; }
  }
  async function loadProjects() {
    const { data, error } = await sb.from("projects")
      .select("id,slug,name,description,scope,tier_caps,status,vault_address")
      .eq("status", "active").order("created_at", { ascending: false });
    if (error) {
      const list = $("sbProjects");
      if (list) list.textContent = "Project directory unavailable — run supabase/migration-multi-project.sql once in the Supabase SQL Editor.";
      return;
    }
    projects = data; renderProjects();
  }
  const searchEl = $("sbProjectSearch");
  if (searchEl) searchEl.addEventListener("input", renderProjects);

  async function loadMyProjects() {
    const { data, error } = await sb.from("projects")
      .select("id,slug,name,description,scope,tier_caps,status,vault_address")
      .eq("owner_id", me.id).order("created_at", { ascending: false });
    const list = $("sbMyProjects"); if (!list) return;
    if (error) { list.textContent = "My projects unavailable — run supabase/migration-multi-project.sql once."; return; }
    myProjects = data; list.textContent = "";
    if (!data.length) list.textContent = "No projects yet — create Project A below.";
    data.forEach(pr => {
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `${pr.name} · ${pr.status} · /${pr.slug}`;
      const acts = document.createElement("span"); acts.className = "acts";
      const e = document.createElement("button"); e.type = "button"; e.textContent = "Edit";
      e.onclick = () => { editingProject = pr.id;
        $("sbProjName").value = pr.name; $("sbProjSlug").value = pr.slug;
        $("sbProjDesc").value = pr.description || ""; $("sbProjScope").value = pr.scope || "";
        $("sbProjCaps").value = capsText(pr.tier_caps).replaceAll("/", ",");
        $("sbProjVault").value = pr.vault_address || ""; $("sbProjStatus").value = pr.status;
        $("sbSaveProject").textContent = "Save project"; };
      acts.appendChild(e); row.append(label, acts); list.appendChild(row);
    });
    const sel = $("sbAssignProject");
    if (sel) { sel.textContent = ""; const o=document.createElement("option"); o.value=""; o.textContent="Pick your project…"; sel.appendChild(o);
      myProjects.forEach(pr=>{ const op=document.createElement("option"); op.value=pr.id; op.textContent=pr.name; sel.appendChild(op); }); }
    await loadProjectAdmins();
  }
  async function loadProjectAdmins() {
    const el = $("sbProjectAdmins"); if (!el || !myProjects.length) return;
    const { data, error } = await sb.from("project_admins")
      .select("project_id,admin_id").in("project_id", myProjects.map(p=>p.id));
    if (error) { el.textContent = ""; return; }
    el.textContent = data.length ? "" : "No Admins assigned yet.";
    data.forEach(r => {
      const pr = myProjects.find(p=>p.id===r.project_id);
      const ad = adminsList.find(a=>a.id===r.admin_id);
      const row = document.createElement("div"); row.className = "sb-admin-row";
      const label = document.createElement("span");
      label.textContent = `🛡️ ${ad ? ad.email : r.admin_id} → ${pr ? pr.name : r.project_id}`;
      const acts = document.createElement("span"); acts.className = "acts";
      const rm = document.createElement("button"); rm.type="button"; rm.textContent="Remove";
      rm.onclick = async () => {
        const { error } = await sb.from("project_admins").delete()
          .eq("project_id", r.project_id).eq("admin_id", r.admin_id);
        if (error) { say("Remove failed: " + error.message); return; }
        say("Admin removed from project."); await loadProjectAdmins();
      };
      acts.appendChild(rm); row.append(label, acts); el.appendChild(row);
    });
  }
  const saveBtn = $("sbSaveProject");
  if (saveBtn) saveBtn.onclick = async () => {
    const caps = $("sbProjCaps").value.split(",").map(x=>Number(x.trim()));
    if (caps.length !== 5 || caps.some(n=>!Number.isFinite(n)||n<0)) { say("Tier caps need 5 numbers, e.g. 0,100,500,2000,10000."); return; }
    const row = { owner_id: me.id, name: $("sbProjName").value.trim(),
      slug: $("sbProjSlug").value.trim().toLowerCase(),
      description: $("sbProjDesc").value.trim(), scope: $("sbProjScope").value.trim(),
      tier_caps: caps, vault_address: $("sbProjVault").value.trim() || null,
      status: $("sbProjStatus").value };
    const q = editingProject
      ? sb.from("projects").update(row).eq("id", editingProject)
      : sb.from("projects").insert(row);
    const { error } = await q;
    if (error) { say("Project save failed: " + error.message); return; }
    say(editingProject ? "Project saved." : "Project created. No vault was deployed automatically.");
    editingProject = null; saveBtn.textContent = "Create project";
    await loadMyProjects(); await loadProjects();
  };
  const newBtn = $("sbNewProjectForm");
  if (newBtn) newBtn.onclick = () => { editingProject = null;
    ["sbProjName","sbProjSlug","sbProjDesc","sbProjScope","sbProjVault"].forEach(id=>{ $(id).value=""; });
    $("sbProjCaps").value = "0,100,500,2000,10000"; $("sbProjStatus").value = "draft";
    if (saveBtn) saveBtn.textContent = "Create project"; };
  const assignBtn = $("sbAssignBtn");
  if (assignBtn) assignBtn.onclick = async () => {
    const pid = $("sbAssignProject").value, aid = $("sbAssignAdmin").value;
    if (!pid || !aid) { say("Pick a project and an Admin first."); return; }
    const { error } = await sb.from("project_admins")
      .insert({ project_id: pid, admin_id: aid, assigned_by: me.id });
    if (error) { say("Assign failed: " + error.message); return; }
    say("Admin assigned to project."); await loadProjectAdmins();
  };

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
      if (me.role === "program" && me.role_status === "approved") { await loadAdmins(); await loadMyProjects(); }
    }
  }, 30000);

  async function loadReports() {
    const { data, error } = await sb.from("reports")
      .select("id,title,status,approved_tier,created_at,researcher_id,project_id,projects(name)")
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
      b.textContent = `${r.projects?.name ? r.projects.name + " · " : ""}${r.title} · ${r.status}` +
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
    const projectId = $("sbReportProject")?.value;
    if (!projectId) { say("Pick a project first — reports are bound to one project."); return; }
    // No plain ask/severity is sent or stored — sealed on-chain only.
    const { data, error } = await sb.from("reports")
      .insert({ researcher_id: me.id, project_id: projectId, title, summary })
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
  loadProjects();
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
