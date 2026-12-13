// Alpha Coach HQ — send emails (Supabase Edge Function "send-email")
//
// The app's Admin → Email page (and automatic emails such as "your payslip is ready") call this
// function. It sends each email separately through Resend (resend.com), so families never see
// each other's addresses. Only signed-in admins can send.
//
// Setup (one-off):
//  1. Create a free account at resend.com → Domains → Add domain → alphacheer.co.nz.
//     Resend shows a few DNS records (TXT/MX/CNAME). Add them where your domain's DNS is managed
//     (e.g. Squarespace → Domains → DNS settings). Wait until Resend says "Verified".
//  2. Resend → API Keys → Create API key (Sending access).
//  3. Supabase → Edge Functions → Deploy a new function → Via editor → name  send-email  → paste → Deploy.
//     In the function's Details turn "Verify JWT" OFF (this function checks the login itself).
//  4. Edge Functions → Secrets:
//       RESEND_API_KEY   the key from step 2
//       MAIL_FROM        Alpha Cheer NZ <hello@alphacheer.co.nz>
//       MAIL_REPLY_TO    hello@alphacheer.co.nz   (optional — where replies go)
//
// Request: { messages: [{ to: "a@b.com", subject, text, html? }], test?: true }
// Response: { sent, failed: [{ to, error }] }

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const linkify = (s: string) => s.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
function toHtml(text: string) {
  const body = esc(text).split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${linkify(p).replace(/\n/g, "<br>")}</p>`).join("");
  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#111;max-width:600px">${body}</div>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const key = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("MAIL_FROM");
  if (!key || !from) return json({ error: "Email isn't set up yet — add RESEND_API_KEY and MAIL_FROM in Supabase." }, 500);
  const replyTo = Deno.env.get("MAIL_REPLY_TO") || undefined;

  // ── caller must be a signed-in, active admin ──
  const url = Deno.env.get("SUPABASE_URL")!;
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const caller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
  });
  const { data: who } = await caller.auth.getUser();
  if (!who?.user) return json({ error: "Please log in again." }, 401);
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: me } = await admin.from("profiles").select("role,active").eq("id", who.user.id).single();
  if (!me || !me.active || me.role !== "admin") return json({ error: "Only admins can send emails." }, 403);

  let body: { messages?: { to?: string; subject?: string; text?: string; html?: string }[] };
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const msgs = (Array.isArray(body.messages) ? body.messages : [])
    .map((m) => ({ to: String(m.to || "").trim().toLowerCase(), subject: String(m.subject || "").trim().slice(0, 200), text: String(m.text || ""), html: m.html ? String(m.html) : "" }))
    .filter((m) => m.to && m.subject && m.text);
  if (!msgs.length) return json({ error: "Nothing to send." }, 400);
  if (msgs.length > 500) return json({ error: "That's more than 500 emails at once — send in smaller groups." }, 413);

  const failed: { to: string; error: string }[] = [];
  const good = msgs.filter((m) => { if (EMAIL.test(m.to)) return true; failed.push({ to: m.to, error: "Not a valid email address" }); return false; });
  let sent = 0;
  for (let i = 0; i < good.length; i += 100) {
    const chunk = good.slice(i, i + 100);
    const payload = chunk.map((m) => ({ from, to: [m.to], subject: m.subject, text: m.text, html: m.html || toHtml(m.text), ...(replyTo ? { reply_to: replyTo } : {}) }));
    const r = await fetch("https://api.resend.com/emails/batch", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    if (r.ok) sent += chunk.length;
    else {
      const err = (await r.text()).slice(0, 300);
      chunk.forEach((m) => failed.push({ to: m.to, error: err }));
    }
  }
  return json({ sent, failed });
});
