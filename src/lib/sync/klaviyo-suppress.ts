import { sql } from "@/lib/db";

// Klaviyo is retired, but Shopify still creates a profile there for every new customer and each one counts
// toward Klaviyo's billing ("active profiles"). Once an hour this suppresses any new active profile so the
// count can't grow. Reversible in Klaviyo (profile-suppression-bulk-delete-jobs).
const REV = "2025-10-15";
const H = () => ({ Authorization: `Klaviyo-API-Key ${process.env.KLAVIYO_PRIVATE_KEY}`, revision: REV, accept: "application/vnd.api+json", "content-type": "application/vnd.api+json" });
const START = "2026-11-01T00:00:00Z";

async function k(url: string, init?: RequestInit) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { ...init, headers: H() });
    if ((r.status === 429 || r.status >= 500) && i < 5) { await new Promise(s => setTimeout(s, Math.min(Number(r.headers.get("retry-after") ?? 2), 10) * 1000)); continue; }
    if (!r.ok) throw new Error(`Klaviyo ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return r.status === 202 || r.status === 204 ? null : r.json();
  }
}

export async function suppressNewKlaviyoProfiles(log: (s: string) => void = () => {}) {
  try { return await run(log); }
  catch (e) {
    console.error(`[klaviyo-suppress] failed: ${(e as Error).message}`);
    await sql`update sync_state set updated_at = now() - interval '50 minutes' where key = 'klaviyo_suppress_run'`; // retry in ~5 minutes
    throw e;
  }
}

async function run(log: (s: string) => void) {
  if (!process.env.KLAVIYO_PRIVATE_KEY) return { skipped: "no key" };
  // At most once an hour.
  const due = await sql`insert into sync_state(key, value) values ('klaviyo_suppress_run', '') on conflict (key) do update set updated_at = now() where sync_state.updated_at < now() - interval '55 minutes' returning key`;
  if (!due.length) return { skipped: "not due" };
  console.log("[klaviyo-suppress] starting");
  const [c] = await sql`select value from sync_state where key = 'klaviyo_suppress_cursor'`;
  let cursor: string = c?.value || START;
  let url: string | null = `https://a.klaviyo.com/api/profiles?page[size]=100&sort=created&additional-fields[profile]=subscriptions&fields[profile]=email,created,subscriptions&filter=${encodeURIComponent(`greater-than(created,${cursor})`)}`;
  let seen = 0, suppressed = 0, pages = 0;
  while (url && pages < 20) {
    const page: { data: { attributes: { email: string | null; created: string; subscriptions?: { email?: { marketing?: { suppression?: unknown[] } } } } }[]; links: { next: string | null } } = await k(url);
    pages++;
    const emails: string[] = [];
    for (const p of page.data) {
      seen++;
      if (p.attributes.email && !(p.attributes.subscriptions?.email?.marketing?.suppression ?? []).length) emails.push(p.attributes.email);
    }
    if (emails.length) {
      await k("https://a.klaviyo.com/api/profile-suppression-bulk-create-jobs", { method: "POST", body: JSON.stringify({ data: { type: "profile-suppression-bulk-create-job", attributes: { profiles: { data: emails.map(email => ({ type: "profile", attributes: { email } })) } } } }) });
      suppressed += emails.length;
    }
    // Only move the cursor once that page's suppressions are in; stay a day behind "now" so late-arriving profiles are re-checked.
    const last = page.data.at(-1)?.attributes.created;
    if (last) cursor = new Date(Math.min(new Date(last).getTime(), Date.now() - 24 * 3600 * 1000)).toISOString().replace(/\.\d+Z$/, "Z");
    await sql`insert into sync_state(key, value) values ('klaviyo_suppress_cursor', ${cursor}) on conflict (key) do update set value = excluded.value, updated_at = now()`;
    url = page.links?.next ?? null;
  }
  log(`klaviyo: checked ${seen} new profiles, suppressed ${suppressed}`);
  console.log(`[klaviyo-suppress] checked ${seen}, suppressed ${suppressed}, cursor ${cursor}`);
  return { seen, suppressed };
}
