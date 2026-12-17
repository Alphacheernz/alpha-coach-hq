// Alpha Coach HQ — coach notes sync (Supabase Edge Function "notes-sync")
// Called by the Google Apps Script with the "Summaries" tab of the "Alpha Cheer coach notes" sheet.
// Puts each athlete's overall feedback on their HQ profile (coaches and admins only). Turn OFF "Verify JWT".
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const TOKEN = Deno.env.get("PLACEMENTS_SYNC_TOKEN") || "";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const norm = (s: unknown) => String(s || "").toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z]/g, "");
const t = (s: unknown) => String(s ?? "").trim();
Deno.serve(async (req) => {
if (req.method !== "POST") return json({ error: "POST only" }, 405);
const tk = req.headers.get("x-sync-token") || "";
if (!TOKEN || tk.length !== TOKEN.length || tk !== TOKEN) return json({ error: "Not allowed" }, 401);
let body: { rows?: Record<string, unknown>[] };
try { body = await req.json(); } catch { return json({ error: "Bad JSON" }, 400); }
const rows = (body.rows || []).filter((r) => t(r.athlete) && t(r.summary));
const { data, error } = await admin.from("docs").select("id,data").eq("collection", "athletes");
if (error) return json({ error: error.message }, 500);
const aths = (data || []).map((d) => d.data as Record<string, any>);
const byName = new Map<string, Record<string, any>>();
for (const a of aths) byName.set(norm(a.name), a);
const next = new Map<string, any[]>();
const missing: string[] = [];
for (const r of rows) {
const a = byName.get(norm(r.athlete));
if (!a) { missing.push(t(r.athlete)); continue; }
const list = next.get(a.id) || [];
const item = { key: t(r.key), team: t(r.team), text: t(r.summary), updated: t(r.updated), coaches: t(r.coaches) };
const i = list.findIndex((x) => x.key === item.key);
if (i >= 0) list[i] = item; else list.push(item);
next.set(a.id, list);
}
const ups: any[] = [];
for (const [id, list] of next) {
const a = aths.find((x) => x.id === id)!;
if (JSON.stringify(a.coachSum || null) !== JSON.stringify(list)) { a.coachSum = list; ups.push({ collection: "athletes", id, data: a }); }
}
for (let i = 0; i < ups.length; i += 200) {
const { error: e } = await admin.from("docs").upsert(ups.slice(i, i + 200));
if (e) return json({ error: e.message }, 500);
}
return json({ ok: true, updated: ups.length, notFound: missing });
});
