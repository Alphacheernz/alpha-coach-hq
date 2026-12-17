// Alpha Coach HQ — account management (Supabase Edge Function "admin-users")
//
// Admins use this (from the "Users & Logins" page) to create logins with a username and a
// temporary password, reset passwords, link parents to their children, and switch accounts off.
// It also creates the very first admin account, but only while no admin exists yet.
//
// Deploy: Supabase Dashboard → Edge Functions → Deploy a new function → "Via editor",
// name it  admin-users , paste this file, Deploy. (SUPABASE_URL, SUPABASE_ANON_KEY and
// SUPABASE_SERVICE_ROLE_KEY are provided to Edge Functions automatically.)

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Usernames become hidden login emails, e.g. "jackie" → jackie@users.alphacoachhq.app
const DOMAIN = Deno.env.get("USERNAME_DOMAIN") ?? "users.alphacoachhq.app";
const cleanUser = (u: string) => (u || "").trim().toLowerCase();
const validUser = (u: string) => /^[a-z0-9][a-z0-9._-]{2,31}$/.test(u);
const validPass = (p: string) => typeof p === "string" && p.length >= 8;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const action = body.action as string;

  // ── First admin: only allowed while there is no admin at all ──
  if (action === "bootstrap") {
    const { count } = await admin.from("profiles").select("id", { count: "exact", head: true }).eq("role", "admin");
    if ((count ?? 0) > 0) return json({ error: "An admin already exists. Ask them to create your login." }, 403);
    return await createUser(admin, { ...body, role: "admin", must_change: false });
  }

  // ── Everything else: caller must be a signed-in, active admin ──
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const caller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
  });
  const { data: who } = await caller.auth.getUser();
  if (!who?.user) return json({ error: "Please log in again." }, 401);
  const { data: me } = await admin.from("profiles").select("role,active").eq("id", who.user.id).single();
  if (!me || me.role !== "admin" || !me.active) return json({ error: "Only admins can manage logins." }, 403);

  if (action === "create") return await createUser(admin, { ...body, must_change: true });

  if (action === "reset_password") {
    if (!validPass(body.password)) return json({ error: "Password must be at least 8 characters." }, 400);
    const { error } = await admin.auth.admin.updateUserById(body.id, { password: body.password });
    if (error) return json({ error: error.message }, 400);
    await admin.from("profiles").update({ must_change: true }).eq("id", body.id);
    return json({ ok: true });
  }

  if (action === "set_active") {
    if (body.id === who.user.id) return json({ error: "You can’t switch off your own login." }, 400);
    const active = !!body.active;
    const { error } = await admin.auth.admin.updateUserById(body.id, { ban_duration: active ? "none" : "876000h" });
    if (error) return json({ error: error.message }, 400);
    await admin.from("profiles").update({ active }).eq("id", body.id);
    return json({ ok: true });
  }

  if (action === "delete") {
    if (body.id === who.user.id) return json({ error: "You can’t delete your own login." }, 400);
    const { error } = await admin.auth.admin.deleteUser(body.id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  return json({ error: "Unknown action" }, 400);
});

async function createUser(admin: any, b: Record<string, any>) {
  const username = cleanUser(b.username);
  const role = b.role;
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username);
  if (role === "parent" ? !isEmail : !validUser(username)) return json({ error: role === "parent" ? "For parents, the username must be their email address." : "Usernames are 3–32 characters: letters, numbers, dots, dashes or underscores." }, 400);
  if (!validPass(b.password)) return json({ error: "Password must be at least 8 characters." }, 400);
  if (!["admin", "coach", "parent"].includes(role)) return json({ error: "Role must be admin, coach or parent." }, 400);
  const display = (b.display_name || username).toString().trim().slice(0, 80);

  const { data, error } = await admin.auth.admin.createUser({
    email: role === "parent" ? username : `${username}@${DOMAIN}`, password: b.password, email_confirm: true,
    user_metadata: { username, display_name: display },
  });
  if (error) {
    const taken = /already|exists|registered/i.test(error.message);
    return json({ error: taken ? (role === "parent" ? "There’s already a login for that email address." : "That username is already taken.") : error.message }, 400);
  }
  const { error: pErr } = await admin.from("profiles").insert({
    id: data.user.id, username, display_name: display, role,
    athlete_ids: Array.isArray(b.athlete_ids) ? b.athlete_ids.map(String) : [],
    must_change: b.must_change !== false,
  });
  if (pErr) {
    await admin.auth.admin.deleteUser(data.user.id);
    return json({ error: pErr.message }, 400);
  }
  return json({ ok: true, id: data.user.id, username });
}
