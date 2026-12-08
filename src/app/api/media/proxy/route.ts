import { NextRequest, NextResponse } from "next/server";

/** Fetches a picture for the crop tool when its host won't let the browser read it (no CORS). Logged-in users only (proxy.ts). */
export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("url") ?? "";
  let u: URL; try { u = new URL(raw); } catch { return NextResponse.json({ error: "bad url" }, { status: 400 }); }
  if (u.protocol !== "https:" || /^(localhost|\d+\.\d+\.\d+\.\d+|\[.*\])$/i.test(u.hostname) || u.hostname.endsWith(".internal") || u.hostname.endsWith(".local"))
    return NextResponse.json({ error: "not allowed" }, { status: 400 });
  const r = await fetch(u, { redirect: "follow" }).catch(() => null);
  if (!r?.ok) return NextResponse.json({ error: `couldn't fetch (${r?.status ?? "network"})` }, { status: 502 });
  const type = r.headers.get("content-type") ?? "";
  if (!type.startsWith("image/")) return NextResponse.json({ error: "not an image" }, { status: 415 });
  const buf = await r.arrayBuffer();
  if (buf.byteLength > 25 * 1024 * 1024) return NextResponse.json({ error: "too big" }, { status: 413 });
  return new NextResponse(buf, { headers: { "content-type": type, "cache-control": "private, max-age=600" } });
}
