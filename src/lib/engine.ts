import { randomBytes } from "node:crypto";
import { sql } from "@/lib/db";
import { hiddenHandles, parentsOnly } from "@/lib/hidden-products";
import { translate } from "@/lib/rules";
import { renderTemplate, instrument, textVersion, couponPools, type RenderCtx, withPreheader } from "@/lib/render";
import { getCoupon } from "@/lib/coupons";
import { sendEmail, defaultProvider, resolveProvider } from "@/lib/ses";
import { queueSig } from "@/lib/auth";
import { securityAlert } from "@/lib/alerts";
const LEGACY_SIGN_UNTIL = Date.parse("2026-11-12T07:05:37Z");
import { getSetting, setSetting } from "@/lib/settings";

const APP = () => process.env.APP_URL ?? "https://edm.bluebellscakery.co.nz";
type Email = { name: string; subject: string; previewText: string | null; templateId: number | null; status: string; ourTemplateId?: number | null; enabled?: boolean };
type Step = { id: string; type: string; links: Record<string, string | null>; email?: Email; variants?: Email[]; delay?: { unit: string; value: number; delay_until_time?: string; timezone?: string }; condition?: { profile_filter?: { condition_groups?: [] } }; waitUntil?: { days: number; from: string; time?: string } };
type Def = { entry: string; profileFilter?: { condition_groups?: [] } | null; steps: Step[] };

const unitMs: Record<string, number> = { minutes: 60e3, hours: 3600e3, days: 86400e3, weeks: 7 * 86400e3 };

/** Evaluate a Klaviyo-style profile filter for one contact; `since` resolves "flow-start" timeframes. */
async function evalFilter(filter: { condition_groups?: [] } | null | undefined, contactId: number, since: Date | null): Promise<boolean> {
  if (!filter?.condition_groups?.length) return true;
  const t = translate(filter);
  if (!t.sql) return true; // unsupported → don't block
  const where = t.sql.replace(/FLOWSTART/g, `'${(since ?? new Date()).toISOString()}'`);
  const r = await sql.query(`select 1 from contacts c where c.id = $1 and (${where}) limit 1`, [contactId]);
  return r.length > 0;
}

export async function startFlow(flowId: number, contactId: number, triggerRef: string | null, context: Record<string, unknown> = {}) {
  const [f] = await sql`select id, status, definition, name from flows where id = ${flowId}`;
  if (!f || f.status !== "live") return null;
  const def = f.definition as Def;
  const [c] = await sql`select status from contacts where id = ${contactId}`;
  if (!c || c.status !== "subscribed") return null;
  if (!(await evalFilter(def.profileFilter, contactId, new Date()))) return null; // "since flow start" = now
  try {
    const [run] = await sql`insert into flow_runs (flow_id, contact_id, step_id, trigger_ref, next_at, status, context)
      values (${flowId}, ${contactId}, ${def.entry}, ${triggerRef}, now(), 'active', ${JSON.stringify(context)}::jsonb)
      on conflict do nothing returning id`;
    return run?.id ?? null;
  } catch { return null; }
}

async function sendStep(run: { id: number; flow_id: number; contact_id: number; created_at: Date; context: Record<string, unknown> }, step: Step, email: Email) {
  const tplId = email.ourTemplateId ?? email.templateId;
  if (!tplId) return;
  const [t] = await sql`select html, subject, preview_text, from_name, from_email, reply_to from templates where id = ${tplId}`;
  const [c] = await sql`select id, email, first_name, status, unsubscribe_token from contacts where id = ${run.contact_id}`;
  if (!t?.html || !c || c.status !== "subscribed") return;
  const token = randomBytes(10).toString("hex");
  const ctx: RenderCtx = {
    first_name: c.first_name, email: c.email, token, unsubscribe_url: `${APP()}/u/${c.unsubscribe_token}`,
    checkout: (run.context.checkout as RenderCtx["checkout"]) ?? null, order: (run.context.order as RenderCtx["order"]) ?? null, products: (run.context.products as RenderCtx["products"]) ?? [],
  };
  // Show parent products only (drop flavour/size/add-on child lines)
  const hidden = await hiddenHandles();
  if (ctx.order) ctx.order = { ...ctx.order, line_items: parentsOnly(ctx.order.line_items as { handle?: string | null }[], hidden) } as RenderCtx["order"];
  if (ctx.checkout) ctx.checkout = { ...ctx.checkout, line_items: parentsOnly(ctx.checkout.line_items as { handle?: string | null }[], hidden) } as RenderCtx["checkout"];
  // Review request with nothing to review (custom cake orders have no website products) → don't send
  if (/\{%\s*for item in order\.line_items\s*%\}/.test(t.html) && !(ctx.order?.line_items ?? []).some(i => i.handle)) return;
  const coupons: Record<string, string> = {};
  for (const pool of couponPools(t.html)) { try { coupons[pool] = await getCoupon(pool, c.id); } catch (e) { console.error("coupon", pool, (e as Error).message); } }
  ctx.coupons = coupons;
  const html = instrument(withPreheader(renderTemplate(t.html, ctx), renderTemplate(email.previewText ?? t.preview_text ?? "", ctx)), token);
  const subject = renderTemplate(email.subject ?? t.subject ?? "", ctx);
  await sql`insert into send_queue (contact_id, flow_id, flow_run_id, template_id, step_id, token, subject, preview_text, html, sig, from_name, from_email, status)
    values (${c.id}, ${run.flow_id}, ${run.id}, ${tplId}, ${step.id}, ${token}, ${subject}, ${email.previewText ?? t.preview_text ?? null}, ${html}, ${queueSig({ token, contact_id: c.id, subject, html })}, ${t.from_name ?? "Bluebells Cakery"}, ${process.env.SES_FROM_EMAIL ?? t.from_email}, 'queued')`;
}

/** Advance all due flow runs. */
export async function tickFlows(limit = 200) {
  const runs = await sql`select r.id, r.flow_id, r.contact_id, r.step_id, r.created_at, r.context, f.definition from flow_runs r join flows f on f.id = r.flow_id
    where r.status = 'active' and r.next_at <= now() and f.status = 'live' order by r.next_at limit ${limit}`;
  let n = 0;
  for (const run of runs) {
    const def = run.definition as Def; const byId = new Map(def.steps.map(s => [s.id, s]));
    let stepId: string | null = run.step_id; let guard = 0;
    while (stepId && guard++ < 50) {
      const s = byId.get(stepId); if (!s) { stepId = null; break; }
      if (s.type === "time-delay" && s.delay) {
        const ms = (unitMs[s.delay.unit] ?? 86400e3) * Number(s.delay.value);
        let next = new Date(Date.now() + ms);
        if (s.delay.delay_until_time) { // snap to NZ local time-of-day
          const [hh, mm] = s.delay.delay_until_time.split(":").map(Number);
          const nz = new Date(next.toLocaleString("en-US", { timeZone: "Pacific/Auckland" })); const diffMs = next.getTime() - nz.getTime();
          nz.setHours(hh, mm ?? 0, 0, 0); next = new Date(nz.getTime() + diffMs); if (next.getTime() < Date.now()) next = new Date(next.getTime() + 86400e3);
        }
        await sql`update flow_runs set step_id = ${s.links.next ?? null}, next_at = ${next.toISOString()} where id = ${run.id}`;
        if (!s.links.next) await sql`update flow_runs set status = 'done', finished_at = now() where id = ${run.id}`;
        stepId = null; break; // wait
      }
      if (s.type === "wait-until" && s.waitUntil) {
        // N days after a date in the run context (e.g. order.fulfil_date), at a local time; falls back to run start
        const ctx = run.context as { order?: { fulfil_date?: string | null } };
        const base = s.waitUntil.from === "order.fulfil_date" && ctx.order?.fulfil_date ? new Date(ctx.order.fulfil_date + "T00:00:00+13:00") : new Date(run.created_at);
        const [hh, mm] = (s.waitUntil.time ?? "10:00").split(":").map(Number);
        const nzMidnightOffset = base.getTime() - new Date(base.toLocaleString("en-US", { timeZone: "Pacific/Auckland" })).getTime();
        const local = new Date(base.toLocaleString("en-US", { timeZone: "Pacific/Auckland" })); local.setDate(local.getDate() + Number(s.waitUntil.days)); local.setHours(hh, mm ?? 0, 0, 0);
        let next = new Date(local.getTime() + nzMidnightOffset); if (next.getTime() < Date.now()) next = new Date(Date.now() + 60000);
        await sql`update flow_runs set step_id = ${s.links.next ?? null}, next_at = ${next.toISOString()} where id = ${run.id}`;
        if (!s.links.next) await sql`update flow_runs set status = 'done', finished_at = now() where id = ${run.id}`;
        stepId = null; break;
      }
      if (s.type === "send-email" || s.type === "ab-test") {
        const email = s.email;
        if (email && (email.enabled ?? email.status === "live")) await sendStep(run as never, s, email);
        stepId = s.links.next ?? null; continue;
      }
      if (s.type === "conditional-split" || s.type === "trigger-split") {
        const ok = await evalFilter(s.condition?.profile_filter, run.contact_id, new Date(run.created_at));
        stepId = (ok ? s.links.next_if_true : s.links.next_if_false) ?? null; continue;
      }
      stepId = s.links.next ?? null;
    }
    if (stepId === null) {
      const [cur] = await sql`select step_id, next_at from flow_runs where id = ${run.id}`;
      if (cur.next_at <= new Date()) await sql`update flow_runs set status = 'done', step_id = null, finished_at = now() where id = ${run.id}`;
    }
    n++;
  }
  return n;
}

/** Send queued emails via SES, honouring engine mode: shadow (skip), test (allowlist only), live. */
export async function processQueue(limit = 50) {
  const mode = (await getSetting("engine_mode")) ?? "shadow";
  const allow = ((await getSetting("test_emails")) ?? "ryan@bluebellscakery.co.nz").split(/[,\s]+/).filter(Boolean).map(s => s.toLowerCase());
  const smartHours = Number((await getSetting("smart_send_hours")) ?? 16);
  // Smart sending: campaigns skip anyone emailed in the last N hours; flow emails wait until the window has passed (max 24h).
  await sql`update send_queue q set status = 'skipped', error = 'smart sending: emailed recently' from contacts c, campaigns ca
    where q.contact_id = c.id and q.campaign_id = ca.id and ca.smart_sending and q.status = 'queued' and q.send_after <= now() and c.last_sent_at > now() - (${smartHours} || ' hours')::interval`;
  await sql`update send_queue q set send_after = least(c.last_sent_at + (${smartHours} || ' hours')::interval, q.created_at + interval '24 hours') from contacts c
    where q.contact_id = c.id and q.flow_id is not null and q.status = 'queued' and q.send_after <= now() and c.last_sent_at > now() - (${smartHours} || ' hours')::interval and q.send_after < c.last_sent_at + (${smartHours} || ' hours')::interval and q.created_at + interval '24 hours' > now()`;
  // Circuit breaker: pause campaign sends (flows continue) if the last 24h look bad.
  const [h] = await sql`select count(*) filter (where status='sent' and sent_at > now() - interval '24 hours')::int sent,
      (select count(distinct send_id)::int from events where type='complaint' and occurred_at > now() - interval '24 hours') complaints,
      (select count(distinct send_id)::int from events where type='bounce' and occurred_at > now() - interval '24 hours') bounces from send_queue`;
  const paused = h.sent > 200 && (h.complaints / h.sent > 0.001 || h.bounces / h.sent > 0.05);
  if (paused) await setSetting("campaigns_paused", `${new Date().toISOString()} complaints ${h.complaints}/${h.sent} bounces ${h.bounces}/${h.sent}`); else await setSetting("campaigns_paused", "");
  // Hard daily cap (EDM_DAILY_SEND_CAP in Vercel, default 6,000 per rolling 24h). Not stored in the database, so database access alone can't raise it.
  const cap = Number(process.env.EDM_DAILY_SEND_CAP ?? 6000);
  const room = Math.max(0, cap - h.sent);
  if (room === 0) {
    // Expected while a campaign the owner approved is still working through its list — only alert when nothing explains it.
    const [busy] = await sql`select 1 from campaigns where status = 'sending' and approval_sig is not null limit 1`;
    if (!busy) await securityAlert("Daily send cap reached", `${h.sent.toLocaleString()} emails went out in the last 24 hours, which is the cap (${cap.toLocaleString()}). Sending is paused until that drops. If you didn't send this much, change your passwords.`);
    return { mode, sent: 0, skipped: 0, capped: true };
  }
  limit = Math.min(limit, room);
  // One-off: sign rows queued before signatures existed (window closes at LEGACY_SIGN_UNTIL).
  if (Date.now() < LEGACY_SIGN_UNTIL) for (const r of await sql`select id, token, contact_id, subject, html from send_queue where status = 'queued' and sig is null`) await sql`update send_queue set sig = ${queueSig(r as never)} where id = ${r.id}`;
  const rows = await sql`select q.id, q.contact_id, q.subject, q.html, q.token, q.sig, q.from_name, q.from_email, q.flow_id, q.campaign_id, c.email, c.status, c.unsubscribe_token, ca.provider
    from send_queue q join contacts c on c.id = q.contact_id left join campaigns ca on ca.id = q.campaign_id where q.status = 'queued' and q.send_after <= now() ${paused ? sql`and q.campaign_id is null` : sql``} order by (q.campaign_id is not null), q.id limit ${limit}`; // automatic (flow) emails always go ahead of campaign emails
  let sent = 0, skipped = 0, blocked = 0;
  const defProv = await defaultProvider();
  const work = async (r: (typeof rows)[number]) => {
    const suppressed = (await sql`select 1 from suppressions where email = ${r.email}`).length > 0;
    if (!/^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(String(r.email)) || String(r.email).includes("..")) { await sql`update send_queue set status = 'skipped', error = 'invalid email address' where id = ${r.id}`; skipped++; return; }
    // Every queued email carries a signature made with a secret that isn't in the database; rows inserted or edited directly are refused.
    if (!r.sig || r.sig !== queueSig(r as never)) { await sql`update send_queue set status = 'failed', error = 'blocked: not signed by the app' where id = ${r.id}`; blocked++; return; }
    if (r.status !== "subscribed" || suppressed) { await sql`update send_queue set status = 'skipped', error = 'not subscribed / suppressed' where id = ${r.id}`; skipped++; return; }
    if (mode === "shadow" || (mode === "test" && !allow.includes(String(r.email).toLowerCase()))) { await sql`update send_queue set status = 'skipped', error = ${"engine mode " + mode} where id = ${r.id}`; skipped++; return; }
    try {
      const prov = resolveProvider(r.provider, r.contact_id) ?? defProv;
      const id = await sendEmail({ to: r.email, subject: r.subject, html: r.html, text: textVersion(r.html), fromName: r.from_name ?? undefined, fromEmail: r.from_email ?? undefined, replyTo: "orders@bluebellscakery.co.nz", unsubscribeUrl: `${APP()}/u/${r.unsubscribe_token}`, tags: { flow: String(r.flow_id ?? ""), campaign: String(r.campaign_id ?? "") }, provider: prov });
      await sql`update send_queue set status = 'sent', sent_at = now(), ses_message_id = ${id}, provider = ${prov}, attempts = attempts + 1 where id = ${r.id}`;
      await sql`update contacts set last_sent_at = now() where id = ${r.contact_id}`;
      await sql`insert into events (contact_id, send_id, flow_id, campaign_id, type, source) values (${r.contact_id}, ${r.id}, ${r.flow_id}, ${r.campaign_id}, 'sent', 'app')`;
      sent++;
    } catch (e) {
      await sql`update send_queue set attempts = attempts + 1, error = ${(e as Error).message}, status = case when attempts >= 2 then 'failed' else 'queued' end, send_after = now() + interval '10 minutes' where id = ${r.id}`;
    }
  };
  for (let i = 0; i < rows.length; i += 8) await Promise.all(rows.slice(i, i + 8).map(work));
  if (blocked) await securityAlert("Emails blocked in the send queue", `${blocked} queued email(s) were not created by the app (missing or wrong signature) and were refused. Nothing from them was sent. If this wasn't expected, change your passwords.`);
  return { mode, sent, skipped, blocked };
}
