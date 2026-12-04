// Alpha Coach HQ — store uploaded videos in Google Drive and play them back in the app
// (Supabase Edge Function "drive-media")
//
// • Admin connects the club's Google account once (Admin → Google Drive → Connect).
// • When a coach uploads a video, the app asks this function for an upload link and sends the
//   file straight to Google Drive, into  "Alpha Coach HQ Videos/<sub-folder>".
// • To play a video, the app asks for a short-lived signed link; this function then streams the
//   video from Drive in small pieces, so the Drive files never have to be shared publicly.
//
// Deploy: Edge Functions → Deploy a new function → Via editor → name  drive-media  → paste → Deploy,
//         then Details → turn "Verify JWT" OFF (Google redirects here, and <video> can't send a login).
// Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, APP_URL (e.g. https://alphacheernz.github.io/alpha-coach-hq/)
// Table:   public.app_private (see supabase/schema.sql) holds the Google refresh token.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CID = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const CSECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const APP_URL = Deno.env.get("APP_URL") || "https://alphacheernz.github.io/alpha-coach-hq/";
const SELF = `${SB_URL}/functions/v1/drive-media`;
const ROOT_NAME = "Alpha Coach HQ Videos";
const CHUNK = 8 * 1024 * 1024; // bytes streamed per playback request

const admin = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, range",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Expose-Headers": "content-range, content-length, accept-ranges",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

// ── small key/value store (service role only) ──
async function kvGet(k: string) { const { data } = await admin.from("app_private").select("v").eq("k", k).maybeSingle(); return data?.v ?? null; }
async function kvSet(k: string, v: string) { await admin.from("app_private").upsert({ k, v }); }
async function kvDel(k: string) { await admin.from("app_private").delete().eq("k", k); }

// ── HMAC signing for OAuth state and playback links ──
const enc = new TextEncoder();
let hkey: CryptoKey | null = null;
async function sign(s: string) {
  hkey ??= await crypto.subtle.importKey("raw", enc.encode("drive-media:" + SERVICE), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", hkey, enc.encode(s)));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ── Google access token (cached while this function instance is warm) ──
let tok = { v: "", exp: 0 };
async function gToken(): Promise<string> {
  if (tok.v && Date.now() < tok.exp - 60_000) return tok.v;
  const refresh = await kvGet("google_refresh");
  if (!refresh) throw new Error("NOT_CONNECTED");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CID, client_secret: CSECRET, refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const j = await r.json();
  if (!r.ok) { if (j.error === "invalid_grant") throw new Error("RECONNECT"); throw new Error("Google sign-in failed: " + (j.error_description || j.error)); }
  tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tok.v;
}
async function g(path: string, init: RequestInit = {}) {
  const t = await gToken();
  return fetch("https://www.googleapis.com/" + path, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${t}` } });
}

// ── folders: "Alpha Coach HQ Videos/<name>" (created by this app, so drive.file scope can see them) ──
async function folder(name: string, parent?: string): Promise<string> {
  const key = "folder:" + (parent || "root") + ":" + name;
  const cached = await kvGet(key);
  if (cached) {
    const c = await g(`drive/v3/files/${cached}?fields=id,trashed`);
    if (c.ok && !(await c.json()).trashed) return cached;
  }
  const q = `name='${name.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false` + (parent ? ` and '${parent}' in parents` : "");
  const s = await (await g(`drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)&spaces=drive`)).json();
  let id = s.files?.[0]?.id;
  if (!id) {
    const c = await g("drive/v3/files?fields=id", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", ...(parent ? { parents: [parent] } : {}) }),
    });
    id = (await c.json()).id;
  }
  await kvSet(key, id);
  return id;
}

async function caller(req: Request) {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data } = await admin.auth.getUser(token);
  if (!data?.user) return null;
  const { data: p } = await admin.from("profiles").select("id,role,active").eq("id", data.user.id).single();
  return p && p.active ? p : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);

  // ── Google redirects back here after the admin approves access ──
  if (req.method === "GET" && (url.searchParams.has("code") || url.searchParams.has("error"))) {
    const back = (s: string) => Response.redirect(APP_URL + (APP_URL.includes("?") ? "&" : "?") + "drive=" + s, 302);
    const state = url.searchParams.get("state") || "";
    const [exp, sig] = state.split(".");
    if (!exp || +exp < Date.now() || sig !== await sign("auth." + exp)) return back("expired");
    if (url.searchParams.has("error")) return back("cancelled");
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: url.searchParams.get("code")!, client_id: CID, client_secret: CSECRET, redirect_uri: SELF, grant_type: "authorization_code" }),
    });
    const j = await r.json();
    if (!r.ok || !j.refresh_token) return back("failed");
    await kvSet("google_refresh", j.refresh_token);
    await kvSet("google_connected_at", new Date().toISOString());
    tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    try { await folder(ROOT_NAME); } catch { /* created on first upload instead */ }
    return back("connected");
  }

  // ── play a video: signed, short-lived link, streamed in 8 MB pieces with Range support ──
  if (req.method === "GET" && url.searchParams.has("v")) {
    const id = url.searchParams.get("v")!, exp = url.searchParams.get("e") || "", sig = url.searchParams.get("s") || "";
    if (!/^[\w-]+$/.test(id) || +exp < Date.now() || sig !== await sign(`v.${id}.${exp}`)) return new Response("Link expired — reopen the video in the app", { status: 403, headers: cors });
    let start = 0, end = -1;
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get("Range") || "");
    if (m) { start = m[1] ? +m[1] : 0; end = m[2] ? +m[2] : -1; }
    if (end < 0 || end - start + 1 > CHUNK) end = start + CHUNK - 1;
    try {
      const r = await g(`drive/v3/files/${id}?alt=media&supportsAllDrives=true`, { headers: { Range: `bytes=${start}-${end}` } });
      if (r.status === 416) return new Response(null, { status: 416, headers: { ...cors, "Content-Range": r.headers.get("Content-Range") || "" } });
      if (!r.ok && r.status !== 206) return new Response("Video not found in Google Drive", { status: r.status === 404 ? 404 : 502, headers: cors });
      const h = new Headers(cors);
      for (const k of ["Content-Type", "Content-Length", "Content-Range"]) { const v = r.headers.get(k); if (v) h.set(k, v); }
      h.set("Accept-Ranges", "bytes");
      h.set("Cache-Control", "private, max-age=3600");
      return new Response(r.body, { status: r.status === 200 ? 200 : 206, headers: h });
    } catch (e) {
      return new Response(String((e as Error).message), { status: 502, headers: cors });
    }
  }

  if (req.method !== "POST") return json({ error: "Unsupported" }, 400);
  const me = await caller(req);
  if (!me) return json({ error: "Please log in again." }, 401);
  let b: Record<string, any> = {};
  try { b = await req.json(); } catch { /* empty */ }

  try {
    switch (b.action) {
      case "status": {
        const at = await kvGet("google_connected_at");
        return json({ connected: !!at && !!CID, configured: !!CID && !!CSECRET, since: at });
      }
      case "authUrl": {
        if (me.role !== "admin") return json({ error: "Only admins can connect Google Drive." }, 403);
        if (!CID || !CSECRET) return json({ error: "Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Supabase → Edge Functions → Secrets first." }, 400);
        const exp = String(Date.now() + 15 * 60_000);
        const state = exp + "." + await sign("auth." + exp);
        const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
        u.search = new URLSearchParams({ client_id: CID, redirect_uri: SELF, response_type: "code", scope: "https://www.googleapis.com/auth/drive.file", access_type: "offline", prompt: "consent", include_granted_scopes: "true", state }).toString();
        return json({ url: u.toString() });
      }
      case "disconnect": {
        if (me.role !== "admin") return json({ error: "Only admins can do that." }, 403);
        const refresh = await kvGet("google_refresh");
        if (refresh) await fetch("https://oauth2.googleapis.com/revoke?token=" + encodeURIComponent(refresh), { method: "POST" }).catch(() => {});
        await kvDel("google_refresh"); await kvDel("google_connected_at"); tok = { v: "", exp: 0 };
        return json({ ok: true });
      }
      case "start": { // begin a resumable upload; the browser then sends the file straight to Google
        if (!["admin", "coach"].includes(me.role)) return json({ error: "Only coaches can upload." }, 403);
        const name = String(b.name || "video").slice(0, 180), mime = String(b.mime || "video/mp4"), size = Number(b.size) || 0;
        const sub = String(b.folder || "Videos").replace(/[\\/]+/g, "-").slice(0, 80);
        const root = await folder(ROOT_NAME);
        let parent = root;
        for (const part of sub.split(" › ").filter(Boolean)) parent = await folder(part, parent);
        const origin = req.headers.get("Origin") || new URL(APP_URL).origin;
        const r = await g("upload/drive/v3/files?uploadType=resumable&fields=id", {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": mime, ...(size ? { "X-Upload-Content-Length": String(size) } : {}), Origin: origin },
          body: JSON.stringify({ name, parents: [parent], description: `Uploaded to Alpha Coach HQ by ${me.id}` }),
        });
        const loc = r.headers.get("Location");
        if (!r.ok || !loc) return json({ error: "Google Drive wouldn't start the upload (" + r.status + ")." }, 502);
        return json({ uploadUrl: loc });
      }
      case "sign": { // short-lived playback links for several videos at once
        const ids: string[] = (b.ids || []).filter((x: string) => /^[\w-]+$/.test(x)).slice(0, 200);
        const exp = String(Date.now() + 6 * 3600_000);
        const out: Record<string, string> = {};
        for (const id of ids) out[id] = `${SELF}?v=${id}&e=${exp}&s=${await sign(`v.${id}.${exp}`)}`;
        return json({ urls: out });
      }
      case "delete": {
        if (!["admin", "coach"].includes(me.role)) return json({ error: "Not allowed" }, 403);
        const id = String(b.id || "");
        if (!/^[\w-]+$/.test(id)) return json({ error: "Bad id" }, 400);
        await g(`drive/v3/files/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) });
        return json({ ok: true });
      }
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    const m = (e as Error).message;
    if (m === "NOT_CONNECTED") return json({ error: "Google Drive isn't connected yet.", code: m }, 409);
    if (m === "RECONNECT") return json({ error: "Google Drive needs reconnecting (Admin → Google Drive).", code: m }, 409);
    return json({ error: m }, 500);
  }
});
