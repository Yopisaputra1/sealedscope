// SealedScope chat email notifications (Supabase Edge Function).
//
// Drains public.email_outbox (filled by the enqueue_chat_email trigger
// on notifications: chat, report submitted, status changed, dispute,
// attachment) and sends via the Brevo transactional API.
// The email contains NO chat/report text, NO report title and NO
// amounts — only the activity kind plus a link back to the site.
//
// Secrets (supabase secrets set ...): BREVO_API_KEY (API key, not the
// SMTP key), EMAIL_FROM (verified Brevo sender), EMAIL_FROM_NAME,
// SITE_URL, CRON_SECRET. SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are
// injected by the platform. A Database Webhook on email_outbox INSERT
// invokes this immediately per chat email (plus a slow cron fallback
// for retries), header: Authorization: Bearer <CRON_SECRET>.
// Until Brevo + these secrets exist this returns 503 and sends nothing.

import { createClient } from "jsr:@supabase/supabase-js@2";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

Deno.serve(async (req) => {
  const cronSecret = Deno.env.get("CRON_SECRET") || "";
  const auth = req.headers.get("authorization") || "";
  if (!cronSecret || auth !== `Bearer ${cronSecret}`) {
    return json({ error: "unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const brevoKey = Deno.env.get("BREVO_API_KEY") || "";
  const fromEmail = Deno.env.get("EMAIL_FROM") || "";
  const fromName = Deno.env.get("EMAIL_FROM_NAME") || "SealedScope";
  const siteUrl = (Deno.env.get("SITE_URL") ||
    "https://yopisaputra1.github.io/sealedscope/").replace(/\/?$/, "/");
  if (!supabaseUrl || !serviceKey || !brevoKey || !fromEmail) {
    return json({ error: "email delivery not configured" }, 503);
  }

  const sb = createClient(supabaseUrl, serviceKey);
  const { data: rows, error } = await sb.rpc("claim_email_outbox", {
    p_limit: 20,
  });
  if (error) return json({ error: error.message }, 500);

  let sent = 0;
  let failed = 0;
  for (const row of rows || []) {
    let emailSent = false;
    try {
      const { data: profile, error: profileError } = await sb.from("profiles")
        .select("email,display_name,role,email_chat_notifications")
        .eq("id", row.user_id).single();
      if (profileError) throw new Error("profile lookup: " + profileError.message);
      if (!profile?.email || profile.email_chat_notifications !== true) {
        const done = await sb.rpc("complete_email_outbox", {
          p_id: row.id, p_sent: true, p_error: null,
        });
        if (done.error) throw new Error("complete outbox: " + done.error.message);
        continue;
      }
      let link = siteUrl + "#/" + (profile.role || "researcher");
      const activity: Record<string, string> = {
        message: "a new message in a report chat",
        project_message: "a new message in a project chat",
        report_submitted: "a new sealed report in your triage queue",
        status_changed: "a status change on your report",
        dispute_filed: "a dispute filed on a report",
        attachment_added: "a new attachment on a report",
      };
      const where = activity[row.kind] || "new activity";
      if (row.kind === "project_message" && row.project_id) {
        const { data: project } = await sb.from("projects")
          .select("slug").eq("id", row.project_id).single();
        if (project?.slug) link = siteUrl + "#/projects/" + project.slug;
      }
      const res = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "api-key": brevoKey,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          sender: { name: fromName, email: fromEmail },
          to: [{ email: profile.email }],
          subject: "New activity on SealedScope",
          textContent:
            `You have ${where} on SealedScope.\n\n` +
            `Open it here: ${link}\n\n` +
            "For privacy this email does not include report/chat text " +
            "or any amounts. You can turn activity emails off in your " +
            "SealedScope profile (Edit profile).",
        }),
      });
      if (!res.ok) {
        throw new Error(`Brevo HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      }
      emailSent = true;
      const done = await sb.rpc("complete_email_outbox", {
        p_id: row.id, p_sent: true, p_error: null,
      });
      if (done.error) throw new Error("complete outbox: " + done.error.message);
      sent++;
    } catch (e) {
      if (emailSent) {
        // Brevo accepted it; marking failed would resend a duplicate.
        // Retry only the bookkeeping once, else leave the stale claim
        // for reclaim rather than queueing a second email now.
        const retry = await sb.rpc("complete_email_outbox", {
          p_id: row.id, p_sent: true, p_error: null,
        });
        if (!retry.error) { sent++; continue; }
        console.error("sent but complete failed", retry.error.message);
        failed++;
        continue;
      }
      failed++;
      const done = await sb.rpc("complete_email_outbox", {
        p_id: row.id,
        p_sent: false,
        p_error: String((e as Error)?.message || e).slice(0, 500),
      });
      if (done.error) console.error("complete outbox failed", done.error.message);
    }
  }
  return json({ claimed: (rows || []).length, sent, failed });
});
