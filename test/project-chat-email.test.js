// Project chat (login only) + chat email notifications.
// (node test/project-chat-email.test.js)
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const read = p => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const html = read("frontend/index.html");
const js = read("frontend/supabase-app.js");
const mig = read("supabase/migration-project-chat-email.sql");
const schema = read("supabase/schema.sql");
const fn = read("supabase/functions/chat-email-notifications/index.ts");

// UI: chat inside the project page, login only.
ok(html.includes('id="sbProjectChat" hidden') &&
   html.includes("Project chat") && html.includes("Sign-in only"),
   "project chat block hidden until login/detail");
ok(html.indexOf('id="sbProjectChat"') > html.indexOf('id="project-directory"') &&
   html.indexOf('id="sbProjectChat"') < html.indexOf('id="real-app"'),
   "project chat parked inside Projects, not Hunter page");
ok(html.includes("never post report details, proof, ask amounts or secrets"),
   "project chat warns against leaking report details/amounts");
ok(js.includes("if(me) {") && js.includes("openProjectChat(pr)") &&
   js.includes("Sign in to join the chat") && js.includes("Sign in to chat"),
   "chat opens only signed-in; anon gets sign-in panel CTA");
ok(js.includes("clearProjectChat()") && js.includes("projectChatSeq++"),
   "logout/hide clears project chat + invalidates in-flight loads");
ok(js.includes('sb.from("project_messages")') &&
   js.includes("sender_id: uid") && js.includes("body.length > 1000"),
   "send inserts own message with length guard");
ok(html.includes('id="sbEmailChatNotifications"') &&
   js.includes("email_chat_notifications"),
   "profile email chat opt-out checkbox wired");

// DB: RLS login-only, stamped sender, rate limit, moderation.
ok(mig.includes("enable row level security") &&
   mig.includes("for select to authenticated") &&
   mig.includes("sender_id = auth.uid()"),
   "project_messages RLS authenticated + own sender");
ok(!/grant[^;]*project_messages[^;]*anon/.test(mig),
   "no anon grant on project chat");
ok(mig.includes("new.sender_name :=") && mig.includes("new.sender_role :="),
   "sender name/role stamped server-side");
ok(mig.includes("interval '1 minute'") && mig.includes(">= 10") &&
   mig.includes("interval '1 day'") && mig.includes(">= 100"),
   "rate limit 10/min + 100/day");
ok(mig.includes("owns_project(project_id)") &&
   mig.includes("is_project_admin(project_id)"),
   "owner/assigned Triager moderation delete");
ok(mig.includes("'project_message'") && mig.includes("notify_project_message"),
   "project chat creates in-app notifications");

// Email: outbox throttle/opt-out, no body, service-role claim.
ok(mig.includes("create table if not exists public.email_outbox") &&
   mig.includes("Rolling 15-minute window") &&
   mig.includes("interval '15 minutes'"),
   "email outbox with rolling 15-minute dedupe");
ok(mig.includes("email_chat_notifications is not true") &&
   mig.includes("p.email is null"),
   "opt-out / no-email profiles get no queued email");
ok(!/email_outbox[\s\S]{0,400}body text/.test(mig),
   "outbox stores no message body");
ok(mig.includes("revoke all on public.email_outbox from public, anon, authenticated") &&
   mig.includes("grant execute on function public.claim_email_outbox(int) to service_role"),
   "outbox + claim are server-side only");
ok(fn.includes("api.brevo.com/v3/smtp/email") &&
   fn.includes("does not include report/chat text") &&
   fn.includes("report_submitted") && fn.includes("status_changed") &&
   !fn.includes("row.body") && !fn.includes("profile.email,"),
   "edge function sends via Brevo without chat text");
ok(fn.includes("CRON_SECRET") && fn.includes("email delivery not configured"),
   "edge function requires cron secret, honest 503 unconfigured");
ok(schema.includes("migration-project-chat-email") ||
   schema.includes("public.project_messages"),
   "schema.sql carries project chat for fresh installs");

// QC race fix stays: notifications uid+sequence guard.
ok(js.includes("const uid = me.id, seq = ++notifSeq") &&
   js.includes("seq !== notifSeq || !me || me.id !== uid"),
   "notification load race guard (user switch/out-of-order)");

console.log(`project-chat-email.test.js: ${n}/${n} PASS`);
