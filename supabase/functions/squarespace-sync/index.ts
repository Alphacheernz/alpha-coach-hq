// Alpha Coach HQ — take website (Squarespace) sales off stock automatically
// (Supabase Edge Function "squarespace-sync")
//
// Every time it runs it fetches new orders from the Squarespace Orders API and, for each item sold,
// takes the quantity off the matching Stock & Merch item and size, and writes it to the stock history.
// Each order is only ever counted once (remembered in app_private).  Cancelled orders are skipped.
//
// Matching: a website product matches an app item when the item's "Website product name" (or its
// name) equals the Squarespace product name, ignoring capitals and spaces. The size is the variant
// option called Size (or the only option). Anything that can't be matched is listed in the app.
//
// Runs: when an admin opens Stock & Merch / taps "Check website sales", and (optionally) every
//       15 minutes from Supabase Cron — see supabase/schema.sql.
// Deploy: Edge Functions → Deploy a new function → Via editor → name  squarespace-sync  → paste → Deploy
// Secret: SQUARESPACE_API_KEY  (Squarespace → Settings → Advanced → Developer API Keys, permission:
//         Orders — Read only). Needs the Squarespace Commerce Advanced plan.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const KEY = Deno.env.get("SQUARESPACE_API_KEY") || "";
const admin = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
async function kvGet(k: string) { const { data } = await admin.from("app_private").select("v").eq("k", k).maybeSingle(); return data?.v ?? null; }
async function kvSet(k: string, v: string) { await admin.from("app_private").upsert({ k, v }); }
const norm = (s: string) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);

async function sq(path: string) {
  const r = await fetch("https://api.squarespace.com/1.0/" + path, { headers: { Authorization: "Bearer " + KEY, "User-Agent": "AlphaCoachHQ/1.0" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? "Squarespace didn’t accept the API key (it needs Orders permission and the Commerce Advanced plan)." : "Squarespace error " + r.status + ": " + (j.message || ""));
  return j;
}

async function sync() {
  if (!KEY) return { ok: false, error: "The SQUARESPACE_API_KEY secret hasn’t been added yet." };
  const now = new Date();
  const last = (await kvGet("sq_last")) || new Date(now.getTime() - 14 * 864e5).toISOString(); // first run: last 14 days
  const since = new Date(new Date(last).getTime() - 10 * 60e3).toISOString(); // small overlap; doubles are prevented below
  const seen: string[] = JSON.parse((await kvGet("sq_seen")) || "[]");
  const seenSet = new Set(seen);

  // fetch orders modified since the last run
  let orders: any[] = [];
  let page = await sq(`commerce/orders?modifiedAfter=${encodeURIComponent(since)}&modifiedBefore=${encodeURIComponent(now.toISOString())}`);
  orders.push(...(page.result || []));
  while (page.pagination?.hasNextPage && page.pagination?.nextPageCursor) {
    page = await sq(`commerce/orders?cursor=${encodeURIComponent(page.pagination.nextPageCursor)}`);
    orders.push(...(page.result || []));
  }
  orders = orders.filter((o) => o.fulfillmentStatus !== "CANCELED" && !seenSet.has(o.id));

  // load stock items
  const { data: rows } = await admin.from("docs").select("id,data").eq("collection", "stock");
  const items = (rows || []).map((r: any) => r.data).filter((x: any) => x && !x.gone);
  const byName = new Map<string, any>();
  for (const it of items) { byName.set(norm(it.web || it.name), it); if (it.web) byName.set(norm(it.name), byName.get(norm(it.name)) || it); }

  const changed = new Map<string, any>();
  const logs: any[] = [];
  const unmatched: any[] = JSON.parse((await kvGet("sq_unmatched")) || "[]");
  let sold = 0;
  for (const o of orders) {
    const lines: any[] = [];
    for (const li of o.lineItems || []) {
      if (li.lineItemType && li.lineItemType !== "PHYSICAL_PRODUCT") continue;
      const it = byName.get(norm(li.productName));
      const opts = li.variantOptions || [];
      const size = (opts.find((v: any) => /size/i.test(v.optionName)) || (opts.length === 1 ? opts[0] : null))?.value || "";
      const v = it && ((it.vars || []).find((x: any) => norm(x.size) === norm(size)) || ((it.vars || []).length === 1 ? it.vars[0] : null));
      const q = +li.quantity || 1;
      if (!it || !v) { unmatched.unshift({ order: o.orderNumber, date: (o.createdOn || "").slice(0, 10), product: li.productName, size, qty: q }); continue; }
      v.qty = Math.max(0, (+v.qty || 0) - q);
      changed.set(it.id, it);
      lines.push({ item: it.id, v: v.id, name: it.name + (v.size ? " · " + v.size : ""), qty: q });
      sold += q;
    }
    if (lines.length) logs.push({ id: uid(), type: "out", lines, note: `Website order #${o.orderNumber}`, date: (o.createdOn || now.toISOString()).slice(0, 10), by: "website", at: Date.now(), web: true });
    seen.push(o.id);
  }
  for (const it of changed.values()) await admin.from("docs").upsert({ collection: "stock", id: it.id, data: it });
  for (const g of logs) await admin.from("docs").upsert({ collection: "stocklog", id: g.id, data: g });
  await kvSet("sq_seen", JSON.stringify(seen.slice(-2000)));
  await kvSet("sq_unmatched", JSON.stringify(unmatched.slice(0, 50)));
  await kvSet("sq_last", now.toISOString());
  return { ok: true, orders: orders.length, sold, unmatched: unmatched.slice(0, 50), last: now.toISOString() };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const body = await req.json().catch(() => ({}));
    if (token !== SERVICE) { // called from the app: admins only
      const { data } = await admin.auth.getUser(token);
      if (!data?.user) return json({ error: "Please log in." }, 401);
      const { data: p } = await admin.from("profiles").select("role,active").eq("id", data.user.id).single();
      if (!p || p.role !== "admin" || p.active === false) return json({ error: "Only admins can do that." }, 403);
    }
    if (body.action === "status") return json({ configured: !!KEY, last: await kvGet("sq_last"), unmatched: JSON.parse((await kvGet("sq_unmatched")) || "[]") });
    if (body.action === "clear") { await kvSet("sq_unmatched", "[]"); return json({ ok: true }); }
    return json(await sync());
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message || e) }, 200);
  }
});
