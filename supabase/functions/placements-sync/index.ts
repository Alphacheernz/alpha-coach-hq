// Alpha Coach HQ — 2027 placements sync with the sign-up sheet
// (Supabase Edge Function "placements-sync")
//
// Called once a night by a small Google Apps Script in the "2027 Alpha Cheer Signup form (Responses)"
// sheet (see apps-script.gs next to this file). The script sends every row of the Placements tab here.
// This function:
//   1. adds new sign-ups to Placement Results (and fills in parent details for existing ones),
//   2. brings back each family's accept / decline (Status, Date Accepted, Accepted Placements),
//      and puts an accepted team on the athlete's profile so the family can see it,
//   3. answers with the teams that are marked final (status Done) for rows whose "Link Emailed" is
//      still empty, so the script can copy them into Tumble Placement / Placement Team 1 / 2.
// It never changes a team in the app, never touches a row that has been emailed, and never emails anyone.
//
// Deploy: Edge Functions → Deploy a new function → Via editor → name  placements-sync  → paste → Deploy.
//         Turn OFF "Verify JWT" for this function (the script signs in with the token below instead).
// Secret: PLACEMENTS_SYNC_TOKEN — any long random password. Put the same value in the Apps Script.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TOKEN = Deno.env.get("PLACEMENTS_SYNC_TOKEN") || "";
const admin = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

type Row = { code?: string; name?: string; dob?: string; cg?: string; email?: string; phone?: string;
  tumble?: string; team1?: string; team2?: string; emailed?: string; status?: string; dateAccepted?: string; accepted?: string;
  form?: { level?: string; exp?: string; pos?: string; flyer?: string; tumble?: string } };
type Rec = Record<string, any>;

const norm = (s: unknown) => String(s || "").toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z]/g, "");
const isTest = (r: Row) => /^test|delete me/i.test(String(r.name || "").trim()) || /hello@alphacheer\.co\.nz/i.test(r.email || "");
const accepted = (x: Rec) => /^accept/i.test(x.accStatus || "");
const t = (s: unknown) => String(s ?? "").trim();

function safeEqual(a: string, b: string) {
  if (!a || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0;
}

// ── video comments: the app's "Scan videos for comments" button queues a request; the Apps Script reads the
//    Drive comments on that athlete's assessment videos and sends them here; Gemini sorts them into the form's note boxes ──
type VC = { file?: string; text?: string; quote?: string; by?: string; at?: string };
async function scanQueue() {
  const { data, error } = await admin.from("docs").select("id,data").eq("collection", "presults");
  if (error) return json({ error: error.message }, 500);
  const q = (data || []).map((d) => d.data as Rec).filter((x) => x.scanReq && !x.removed && (!x.scanAt || x.scanAt < x.scanReq))
    .map((x) => ({ id: x.id, name: x.name, folder: x.folder || "" }));
  return json({ ok: true, queue: q });
}
const SECS = ["st", "rt", "jp", "stunt", "dance", "general"] as const;
async function sortComments(cs: VC[]) {
  const key = Deno.env.get("GEMINI_API_KEY");
  const lines = cs.map((c) => `- (${c.file || "video"}) ${c.text}${c.quote ? " [about: " + c.quote + "]" : ""}`).join("\n");
  const fallback = { general: cs.map((c) => c.text).join("\n") } as Record<string, string>;
  if (!key || !lines) return fallback;
  const prompt = `You help a cheerleading coach fill in an athlete assessment sheet. Below are the coach's comments left on the athlete's assessment videos. Sort them into these sections and tidy each into short, clear coaching notes (keep the coach's meaning and wording, no new opinions, no names of other athletes):
st = standing tumbling, rt = running tumbling, jp = jumps, stunt = stunting, dance = dance/choreography/performance, general = anything else or overall comments.
Return JSON only: {"st":"","rt":"","jp":"","stunt":"","dance":"","general":""}. The coach labels comments with codes: a comment starting with "ST" is standing tumbling, "RT" is running tumbling (strip the code from the note). Unlabelled comments: decide from the content. Leave a section "" if nothing fits.
Comments:\n${lines}`;
  for (const model of [Deno.env.get("GEMINI_MODEL"), "gemini-flash-latest", "gemini-2.5-flash"].filter(Boolean) as string[]) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.1 } }),
    });
    if (r.status === 404) continue;
    if (!r.ok) return fallback;
    const out = await r.json().catch(() => ({}));
    const text = (out?.candidates?.[0]?.content?.parts || []).filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join("");
    try { return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return fallback; }
  }
  return fallback;
}
async function scanResult(id: string, cs: VC[]) {
  if (!id) return json({ error: "Missing id" }, 400);
  const { data } = await admin.from("docs").select("data").eq("collection", "presults").eq("id", id).single();
  if (!data) return json({ error: "Not found" }, 404);
  const x = data.data as Rec;
  const clean = cs.map((c) => ({ file: t(c.file), text: t(c.text).slice(0, 2000), quote: t(c.quote).slice(0, 300), by: t(c.by), at: t(c.at) })).filter((c) => c.text);
  x.vcomments = clean;
  x.scanAt = Date.now();
  if (clean.length) {
    const sorted = await sortComments(clean) as Record<string, string>;
    const notes = { ...(x.notes || {}) } as Record<string, string>;
    const prev = (x.vauto || {}) as Record<string, string>;
    const auto: Record<string, string> = {};
    for (const k of SECS) {
      const v = t(sorted[k]);
      if (!v) continue;
      auto[k] = v;
      if (k === "general") {
        if (!t(x.comments) || t(x.comments) === t(prev.general)) x.comments = v;
        else if (!t(x.comments).includes(v)) x.comments = t(x.comments) + "\n\nFrom video comments: " + v;
        continue;
      }
      const cur = t(notes[k]);
      if (!cur || cur === t(prev[k])) notes[k] = v;
      else if (!cur.includes(v)) notes[k] = cur + "\n\nFrom video comments: " + v;
    }
    x.notes = notes;
    x.vauto = auto;
    if (!x.status || x.status === "Not started") x.status = "In progress";
  }
  x.at = Date.now();
  const { error } = await admin.from("docs").upsert({ collection: "presults", id, data: x });
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true, comments: clean.length });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!TOKEN || !safeEqual(req.headers.get("x-sync-token") || "", TOKEN)) return json({ error: "Not allowed" }, 401);
  let body: { rows?: Row[]; action?: string; id?: string; comments?: VC[] };
  try { body = await req.json(); } catch { return json({ error: "Bad JSON" }, 400); }
  if (body.action === "scanQueue") return scanQueue();
  if (body.action === "scanResult") return scanResult(String(body.id || ""), Array.isArray(body.comments) ? body.comments : []);
  const rows = (Array.isArray(body.rows) ? body.rows : []).filter((r) => t(r.code) && t(r.name) && !isTest(r));

  const { data: pr, error: e1 } = await admin.from("docs").select("id,data").eq("collection", "presults");
  if (e1) return json({ error: e1.message }, 500);
  const { data: ath, error: e2 } = await admin.from("docs").select("id,data").eq("collection", "athletes");
  if (e2) return json({ error: e2.message }, 500);
  const recs = new Map<string, Rec>((pr || []).map((d) => [d.id, d.data as Rec]));
  const aths = new Map<string, Rec>((ath || []).map((d) => [d.id, d.data as Rec]));
  const changedRec = new Set<string>(), changedAth = new Set<string>();
  let added = 0, updated = 0;
  const removed: string[] = [];

  for (const r of rows) {
    const code = t(r.code);
    let x = recs.get(code);
    const before = JSON.stringify(x || null);
    if (!x) {
      // someone added in the app before they signed up ("hq-…" record): carry their record over to the sign-up code
      const old = [...recs.values()].find((y) => String(y.id).startsWith("hq-") && norm(y.name) === norm(r.name));
      if (old) { recs.delete(old.id); removed.push(old.id); x = { ...old, id: code, syncNote: "" }; recs.set(code, x); changedRec.add(code); }
    }
    if (!x) {
      x = { id: code, name: t(r.name), status: "Not started", hq: "" };
      const m = [...aths.values()].find((a) => norm(a.name) === norm(r.name));
      if (m) x.hq = m.id;
      recs.set(code, x); added++;
    }
    for (const [k, v] of [["dob", r.dob], ["cg", r.cg], ["email", r.email], ["phone", r.phone]] as const) if (t(v)) x[k] = t(v);
    // teams only come from the sheet for a brand-new athlete; after that the app is in charge of them
    if (before === "null") for (const k of ["tumble", "team1", "team2"] as const) if (t(r[k])) x[k] = t(r[k]);
    if (r.form && (r.form.tumble || r.form.pos || r.form.level || r.form.exp || r.form.flyer)) {
      const f = { level: t(r.form.level), exp: t(r.form.exp), pos: t(r.form.pos), flyer: t(r.form.flyer), tumble: t(r.form.tumble) };
      if (JSON.stringify(f) !== JSON.stringify(x.form || null)) x.form = f;
    }
    if (/^accept|^declin/i.test(t(r.status))) x.accStatus = t(r.status);
    if (t(r.dateAccepted)) x.accDate = t(r.dateAccepted);
    if (t(r.accepted)) x.accTeams = t(r.accepted);
    if (t(r.emailed)) x.syncNote = "Invite emailed " + t(r.emailed);
    if (JSON.stringify(x) !== before) { x.at = Date.now(); changedRec.add(code); if (before !== "null") updated++; }

    // keep the athlete profile's placement in step (a team shows to the family only once accepted)
    const a = x.hq && aths.get(x.hq);
    if (a && x.form && JSON.stringify(a.form27 || null) !== JSON.stringify(x.form)) { a.form27 = x.form; changedAth.add(a.id); }
    if (a && a.placement2027) {
      const acc = accepted(x);
      const n = { ...a.placement2027, status: acc ? "Accepted" : (x.accStatus || ""), accepted: acc ? (x.accTeams || "") : "",
        team1: acc ? x.team1 || "" : "", team2: acc ? x.team2 || "" : "", tumble: acc ? x.tumble || "" : "", nt: acc ? !!x.nt : false };
      if (JSON.stringify(n) !== JSON.stringify(a.placement2027)) { a.placement2027 = n; changedAth.add(a.id); }
    }
  }

  const ups = [...changedRec].map((id) => ({ collection: "presults", id, data: recs.get(id) }))
    .concat([...changedAth].map((id) => ({ collection: "athletes", id, data: aths.get(id) })));
  for (const id of removed) {
    const { error } = await admin.from("docs").delete().match({ collection: "presults", id });
    if (error) return json({ error: error.message }, 500);
  }
  for (let i = 0; i < ups.length; i += 200) {
    const { error } = await admin.from("docs").upsert(ups.slice(i, i + 200));
    if (error) return json({ error: error.message }, 500);
  }

  // final teams to copy into the sheet — only rows that have not been emailed yet
  const write: { code: string; tumble: string; team1: string; team2: string }[] = [];
  for (const r of rows) {
    if (t(r.emailed)) continue;
    const x = recs.get(t(r.code));
    if (!x || x.removed || x.status !== "Done") continue;
    const w = { code: x.id, tumble: x.tumble || "", team1: x.team1 || "", team2: x.team2 || "" };
    if (w.tumble !== t(r.tumble) || w.team1 !== t(r.team1) || w.team2 !== t(r.team2)) write.push(w);
  }
  return json({ ok: true, added, updated, profiles: changedAth.size, write });
});
