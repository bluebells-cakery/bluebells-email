/** Public website origin — switch here when the site moves to .co.nz (or set SITE_URL in Vercel). */
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? process.env.SITE_URL ?? "https://bluebellscakery.com";
/** Same address without the https:// — for showing in text. */
export const SITE_HOST = SITE_URL.replace(/^https?:\/\//, "").replace(/\/+$/, "");
