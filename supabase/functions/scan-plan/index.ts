// Alpha Coach HQ — read a handwritten lesson plan (Supabase Edge Function "scan-plan")
//
// A coach takes a photo of a handwritten plan in Lesson Plans → "Scan handwritten plan".
// The app sends the photo here, Gemini reads it, and we return the plan as structured data
// so the app can open a normal, editable plan for the coach to check and save.
//
// Deploy: Supabase Dashboard → Edge Functions → Deploy a new function → "Via editor",
// name it  scan-plan , paste this file, Deploy. Then in the function's Details, turn
// "Verify JWT" OFF (this function checks the login itself, like admin-users).
// Secret: Edge Functions → Secrets → add  GEMINI_API_KEY  (from aistudio.google.com).
// Optional secret GEMINI_MODEL to pin a model; otherwise the newest Flash model is tried first.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const MODELS = [
  Deno.env.get("GEMINI_MODEL"),
  "gemini-flash-latest",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-2.5-flash",
].filter(Boolean) as string[];

const OK_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) return json({ error: "Scanning isn't set up yet — the Gemini key hasn't been added in Supabase." }, 500);

  // ── Caller must be a signed-in, active coach or admin ──
  const url = Deno.env.get("SUPABASE_URL")!;
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const caller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
  });
  const { data: who } = await caller.auth.getUser();
  if (!who?.user) return json({ error: "Please log in again." }, 401);
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: me } = await admin.from("profiles").select("role,active").eq("id", who.user.id).single();
  if (!me || !me.active || !["admin", "coach"].includes(me.role)) return json({ error: "Only coaches and admins can scan." }, 403);

  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  // one file (image + mime) or several pages (files: [{data, mime}])
  const files: { data: string; mime: string }[] = Array.isArray(body.files) && body.files.length
    ? body.files.slice(0, 6).map((f: any) => ({ data: String(f.data || ""), mime: String(f.mime || "image/jpeg") }))
    : [{ data: String(body.image || ""), mime: String(body.mime || "image/jpeg") }];
  if (files.some((f) => !f.data || !OK_TYPES.includes(f.mime))) return json({ error: "Please choose a photo (JPG, PNG or HEIC) or a PDF." }, 400);
  if (files.reduce((t, f) => t + f.data.length, 0) > 18_000_000) return json({ error: "That file is too big — try a smaller photo." }, 413);

  const teams: string[] = (body.teams || []).slice(0, 80).map(String);
  const drills: string[] = (body.drills || []).slice(0, 400).map(String);
  const focuses: string[] = (body.focuses || []).slice(0, 40).map(String);
  const today = String(body.today || new Date().toISOString().slice(0, 10));

  const isScore = body.kind === "score";
  const planPrompt = `You are reading a photo of a HANDWRITTEN cheerleading / tumbling lesson plan written by a coach at Alpha Cheer NZ (New Zealand — dates are written day/month).
Transcribe it into the JSON structure below. Read carefully; coaches use abbreviations (e.g. "w/u" = warm up, "cond" = conditioning, "BHS" = back handspring, "RO" = round-off, "x3" = three times).

Today's date is ${today}. If a date has no year, choose the nearest sensible date to today.
Known team names (use these exact spellings when the plan clearly refers to one; otherwise leave teams empty): ${JSON.stringify(teams)}
Known focus options: ${JSON.stringify(focuses)}
Known drills in the club library (if a written activity clearly matches one, put its exact name in "drills"): ${JSON.stringify(drills)}

Rules:
- One row per activity / block, in the order written.
- "minutes" is the length of that block as a number (1.5 means 1 min 30 sec). If the plan writes clock times (e.g. 4:00–4:10) work out the minutes and put the first time in "start" (24-hour HH:MM; afternoon classes are pm). If no time is written, use 0.
- "description" keeps the coach's details for that block in plain words (skills, reps, coaching cues), expanding obvious abbreviations. Don't invent content.
- If a block is a rotation / stations, list each station in "stations" and the rotation interval in minutes in "every".
- Put anything that doesn't belong to a block (reminders, equipment, general notes) in "notes".
- List in "unclear" any words or times you couldn't read confidently, quoting what you think it says.
- If the image isn't a lesson plan, return rows as an empty list and explain in "unclear".

Return ONLY JSON in exactly this shape:
{"title":"","teams":[],"focus":"","date":"YYYY-MM-DD or empty","start":"HH:MM or empty",
 "rows":[{"activity":"","minutes":0,"description":"","drills":[],"stations":[{"name":"","drills":[]}],"every":0}],
 "notes":"","unclear":[]}`;

  // ── Competition scoresheet (Cheerbrandz NZ / United Scoring System / other) ──
  const cats: { group: string; label: string }[] = (body.categories || []).slice(0, 60).map((c: any) => ({ group: String(c.group || ""), label: String(c.label || "") }));
  const scorePrompt = `You are reading an official CHEERLEADING COMPETITION SCORESHEET (it may be several pages — one per judging panel — or a results summary) for a team from Alpha Cheer NZ, New Zealand (dates are day/month).
Scoring system: ${String(body.system || "unknown")}.
Today's date is ${today}.
Known team names at the club (use the exact spelling if the sheet clearly matches one, otherwise leave team empty): ${JSON.stringify(teams)}
The app's categories for this scoring system (match each score on the sheet to one of these labels when it clearly is the same thing; otherwise use the sheet's own wording and the closest group): ${JSON.stringify(cats)}

Rules:
- Copy numbers exactly as printed/written. Do not calculate or invent scores. If several judges score the same category, use the final/averaged figure shown on the sheet for that category; if only individual judge scores are shown, average them and say so in "unclear".
- "max" is the "out of" / maximum points for that category if printed (e.g. a range like 0–5 means max 5); otherwise 0.
- Deductions: list each type (e.g. Athlete Fall, Building Bobble, Building Fall, Major Building Fall, Boundary Violation, Time Limit Violation, Legality Infraction) with how many and the total points taken off as a positive number.
- "total" is the final score printed on the sheet (after deductions); 0 if not shown. "max_total" the maximum possible if printed, else 0.
- place / of: placing and number of teams in the division if shown, else 0.
- List anything you couldn't read confidently in "unclear".

Return ONLY JSON in exactly this shape:
{"competition":"","date":"YYYY-MM-DD or empty","team":"","division":"","round":"","place":0,"of":0,"total":0,"max_total":0,
 "scores":[{"group":"","label":"","score":0,"max":0}],
 "deductions":[{"label":"","count":0,"points":0}],"unclear":[]}`;
  const prompt = isScore ? scorePrompt : planPrompt;

  const payload = {
    contents: [{ role: "user", parts: [{ text: prompt }, ...files.map((f) => ({ inline_data: { mime_type: f.mime, data: f.data } }))] }],
    generationConfig: { responseMimeType: "application/json", temperature: 0.1 },
  };

  let lastErr = "";
  for (const model of MODELS) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(payload),
    });
    if (r.status === 404) { lastErr = `Model ${model} not available`; continue; }
    const out = await r.json().catch(() => ({}));
    if (r.status === 429) return json({ error: "Gemini's free daily limit has been reached — try again later or tomorrow." }, 429);
    if (r.status === 400 && /API key/i.test(out?.error?.message || "")) return json({ error: "The Gemini key in Supabase isn't valid — check it was copied fully." }, 500);
    if (r.status === 400 && /not found|not supported/i.test(out?.error?.message || "")) { lastErr = out.error.message; continue; }
    if (!r.ok) return json({ error: "Gemini couldn't read that: " + (out?.error?.message || r.status) }, 502);
    const text = (out?.candidates?.[0]?.content?.parts || []).filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join("");
    try {
      const plan = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
      return json({ plan, result: plan, model });
    } catch {
      return json({ error: "Gemini's answer couldn't be read — try a clearer, straight-on photo." }, 502);
    }
  }
  return json({ error: "No Gemini model was available (" + lastErr + "). Set a GEMINI_MODEL secret in Supabase." }, 502);
});
