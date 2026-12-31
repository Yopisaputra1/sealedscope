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
    statusEl.textContent =
      "Demo fallback active — Supabase config is empty, so the local demo above is used. " +
      "See SUPABASE-SETUP.md to switch on real login + chat.";
    return;
  }

  const sb = window.supabase.createClient(cfg.url, cfg.anonKey);
  const roleLabel = { program: "Penyelenggara", admin: "Admin Triager", researcher: "User Researcher" };
  let me = null;        // { id, email, role }
  let reports = [];
  let activeReport = null;
  let channel = null;

  const say = t => { statusEl.textContent = t; };
  const esc = t => String(t ?? "");

  function renderAuth() {
    $("sbAuthForm").hidden = !!me;
    $("sbApp").hidden = !me;
    if (me) {
      $("sbWho").textContent =
        `${me.email} · ${roleLabel[me.role] || me.role}`;
    }
  }

  async function loadProfile(user) {
    const { data, error } = await sb.from("profiles")
      .select("id,email,role").eq("id", user.id).single();
    if (error) throw error;
    me = data;
    renderAuth();
    await loadReports();
  }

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
    $("sbNewReport").hidden = me.role !== "researcher";
    $("sbStaffTools").hidden = !(me.role === "admin" || me.role === "program");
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
    const { data, error } = await sb.auth[fn]({ email, password });
    if (error) { say("Auth failed: " + error.message); return; }
    if (!data.session) {
      say("Account created. Confirm your email, then sign in.");
      return;
    }
    try { await loadProfile(data.session.user); say("Signed in."); }
    catch (e) { say("Signed in, but profile failed: " + e.message); }
  }

  $("sbSignIn").onclick = () => auth("in");
  $("sbSignUp").onclick = () => auth("up");
  $("sbSignOut").onclick = async () => {
    if (channel) sb.removeChannel(channel);
    await sb.auth.signOut();
    me = null; activeReport = null;
    renderAuth(); say("Signed out.");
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

  // Restore an existing session on page load.
  sb.auth.getSession().then(async ({ data }) => {
    if (data.session) {
      try { await loadProfile(data.session.user); say("Signed in."); }
      catch (e) { say("Session found, profile failed: " + e.message); }
    } else {
      renderAuth();
      say("Real app ready — sign in or create an account.");
    }
  });
})();
