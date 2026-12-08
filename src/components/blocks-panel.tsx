"use client";
import { useState } from "react";
import { MediaLibrary, type MediaItem } from "@/components/media-library";
import { brand, SWATCHES, CREAM } from "@/lib/brand";
import { waveRow, productRow, imageRow, roundedImageRow, footerRow, type Product } from "@/lib/blocks";
import { PhotoCropper } from "@/components/photo-cropper";
import { WavyCircle } from "@/app/brand/wavy-circle";
import { WavyClip } from "@/app/brand/wavy-clip";
import { BrandIcons } from "@/app/brand/brand-icons";

type Row = Record<string, unknown>;
const SW = SWATCHES;
const Pick = ({ v, set, label }: { v: string; set: (s: string) => void; label: string }) => (
  <label className="flex items-center gap-2 text-xs">{label} <input type="color" value={v} onChange={e => set(e.target.value)} />
    <span className="flex gap-1">{SW.map(c => <button key={c} onClick={() => set(c)} className="h-4 w-4 rounded border border-black/10" style={{ background: c }} />)}</span></label>
);

export function BlocksPanel({ onInsert, onClose }: { onInsert: (rows: Row[]) => void; onClose: () => void }) {
  const [tab, setTab] = useState<"wave" | "badge" | "circle" | "icons" | "image" | "product" | "footer">("wave");
  const [waveFill, setWaveFill] = useState("#f7d1d4"); const [waveBg, setWaveBg] = useState(CREAM);
  const [flip, setFlip] = useState(false);
  const [q, setQ] = useState(""); const [results, setResults] = useState<Product[]>([]); const [picked, setPicked] = useState<Product[]>([]);
  const [cardBg, setCardBg] = useState("#ffffff"); const [rowBg, setRowBg] = useState(CREAM); const [btn, setBtn] = useState("Order now");
  const [rounded, setRounded] = useState(true); const [radius, setRadius] = useState(16); const [maxW, setMaxW] = useState(520);
  const [photo, setPhoto] = useState<{ url: string; w: number; h: number } | null>(null); const [uploading, setUploading] = useState(false); const [link, setLink] = useState(""); const [upErr, setUpErr] = useState(""); const [cropFile, setCropFile] = useState<File | null>(null); const [fromLib, setFromLib] = useState(false);
  const [busy, setBusy] = useState(false);

  const waveSvg = (w: number, h: number) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 1158 40" preserveAspectRatio="none"><rect width="1158" height="40" fill="${waveBg}"/><g transform="${flip ? "translate(0,40) scale(1,-1) " : ""}translate(0,40) scale(0.1,-0.1)" fill="${waveFill}"><path d="${brand.wavePath}"/></g></svg>`;

  const insertWave = async () => {
    setBusy(true);
    const r = await fetch("/api/brand/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ svg: waveSvg(1200, 41), filename: `wave2-${waveFill.slice(1)}-on-${waveBg.slice(1)}${flip ? "-flipped" : ""}`, width: 1200 }) });
    const m = await r.json(); setBusy(false);
    onInsert([waveRow(m.url, 1200, 41, flip ? waveFill : waveBg)]);
  };
  const search = async (s: string) => { setQ(s); if (s.length < 2) return setResults([]); const r = await fetch(`/api/products/search?q=${encodeURIComponent(s)}`); setResults((await r.json()).products); };

  return (
    <div className="flex h-full w-[500px] flex-col border-l border-black/10 bg-white">
      <div className="flex flex-wrap items-center gap-1 border-b border-black/10 px-3 py-2">
        {([["wave", "Wave"], ["badge", "Badge"], ["circle", "Photo circle"], ["icons", "Logo & icons"], ["image", "Photo"], ["product", "Products"], ["footer", "Footer"]] as const).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`rounded px-2 py-1 text-xs font-medium ${tab === k ? "bg-brand/10 text-brand" : "text-black/60 hover:bg-black/5"}`}>{l}</button>
        ))}
        <div className="flex-1" /><button onClick={onClose} className="text-xs text-black/50 hover:text-black">Close</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3 text-sm">
        {tab === "wave" && (<div className="space-y-3">
          <Pick v={waveFill} set={setWaveFill} label="Wave" /><Pick v={waveBg} set={setWaveBg} label="Behind" />
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={flip} onChange={e => setFlip(e.target.checked)} /> Flip (wave at the bottom of a section)</label>
          <div className="overflow-hidden rounded border border-black/10" dangerouslySetInnerHTML={{ __html: waveSvg(1158, 50).replace('width="1158" height="50"', 'width="100%" height="50"') }} />
          <p className="text-xs text-black/50">Place after a section whose background is the “Wave” colour (or before it when flipped).</p>
          <button disabled={busy} onClick={insertWave} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">{busy ? "Rendering…" : "Insert wave"}</button>
        </div>)}
        {tab === "product" && (<div className="space-y-3">
          <input value={q} onChange={e => search(e.target.value)} placeholder="Search products…" className="w-full rounded border border-black/10 px-2 py-1.5" />
          {results.length > 0 && <ul className="max-h-56 overflow-y-auto rounded border border-black/10">{results.map(p => (
            <li key={p.url}><button onClick={() => { if (picked.length < 3 && !picked.find(x => x.url === p.url)) setPicked([...picked, p]); }} className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-black/5">
              {p.image && <img src={p.image} alt="" className="h-8 w-8 rounded object-cover" />}<span className="flex-1 truncate">{p.title}</span><span className="text-xs text-black/50">${p.price}</span></button></li>))}</ul>}
          <div className="text-xs text-black/60">Selected ({picked.length}/3):</div>
          <ul className="space-y-1">{picked.map(p => <li key={p.url} className="flex items-center gap-2 rounded bg-black/5 px-2 py-1 text-xs"><span className="flex-1 truncate">{p.title}</span><button onClick={() => setPicked(picked.filter(x => x !== p))} className="text-black/50">✕</button></li>)}</ul>
          <input value={btn} onChange={e => setBtn(e.target.value)} className="w-full rounded border border-black/10 px-2 py-1 text-xs" placeholder="Button text" />
          <Pick v={cardBg} set={setCardBg} label="Card" /><Pick v={rowBg} set={setRowBg} label="Row" />
          <button disabled={!picked.length} onClick={() => { onInsert([productRow(picked, { cardBg, bg: rowBg, buttonText: btn })]); setPicked([]); }} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">Insert {picked.length || ""} product card{picked.length === 1 ? "" : "s"}</button>
        </div>)}
        {tab === "image" && (<div className="space-y-3">
          <div className="flex gap-2 text-xs">
            <button onClick={() => setRounded(true)} className={`rounded-md border px-2 py-1 ${rounded ? "border-brand text-brand" : "border-black/15"}`}>Photo</button>
            <button onClick={() => setRounded(false)} className={`rounded-md border px-2 py-1 ${!rounded ? "border-brand text-brand" : "border-black/15"}`}>Any image from Media</button>
          </div>
          {rounded ? (<>
            {cropFile ? <PhotoCropper file={cropFile} onCancel={() => setCropFile(null)} onDone={async (blob, w, h) => {
                setCropFile(null); setUploading(true); setUpErr("");
                try {
                  const fd = new FormData(); fd.append("files", new File([blob], cropFile.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" })); fd.append("folder", "uploads");
                  const r = await fetch("/api/media", { method: "POST", body: fd });
                  if (!r.ok) throw new Error(`Upload failed (${r.status}): ${(await r.text()).slice(0, 120)}`);
                  const m = (await r.json()).items?.[0]; if (!m?.url) throw new Error("Upload returned no image URL");
                  setPhoto({ url: m.url, w: m.width ?? w, h: m.height ?? h });
                } catch (err) { setUpErr((err as Error).message); } finally { setUploading(false); } }} />
            : <label className="flex cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed border-black/15 px-3 py-6 text-center text-xs hover:border-brand">
              <input type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) setCropFile(f); e.target.value = ""; }} />
              {uploading ? "Uploading…" : photo ? <img src={photo.url} alt="" className="max-h-28 rounded object-contain" style={{ borderRadius: radius / 2 }} /> : <><span className="font-medium">Upload a photo</span><span className="text-black/50">Any size — you'll crop and zoom it next</span></>}
            </label>}
            {upErr && <div className="text-xs text-red-600">{upErr}</div>}
            <div className="flex gap-1">
              <input value={photo?.url ?? ""} onChange={e => setPhoto(e.target.value ? { url: e.target.value, w: 1200, h: 800 } : null)} placeholder="…or paste an image URL" className="min-w-0 flex-1 rounded border border-black/10 px-2 py-1 text-xs" />
              <button onClick={() => setFromLib(v => !v)} className={`whitespace-nowrap rounded border px-2 py-1 text-xs ${fromLib ? "border-brand text-brand" : "border-black/15"}`}>From library</button>
            </div>
            {fromLib && <div className="h-64 overflow-hidden rounded border border-black/10"><MediaLibrary compact onSelect={(m: MediaItem) => { setPhoto({ url: m.url, w: m.width ?? 1200, h: m.height ?? 800 }); setFromLib(false); }} /></div>}
            <div className="flex items-center gap-2 text-xs"><span>Corners</span><input type="range" min={0} max={40} value={radius} onChange={e => setRadius(Number(e.target.value))} className="flex-1" /><span className="w-10 text-right">{radius}px</span></div>
            <div className="flex items-center gap-2 text-xs"><span>Width</span><input type="range" min={200} max={600} step={20} value={maxW} onChange={e => setMaxW(Number(e.target.value))} className="flex-1" /><span className="w-10 text-right">{maxW}px</span></div>
            <input value={link} onChange={e => setLink(e.target.value)} placeholder="Link (optional)" className="w-full rounded border border-black/10 px-2 py-1 text-xs" />
            <button disabled={!photo} onClick={() => photo && onInsert([roundedImageRow(photo.url, photo.w, photo.h, { radius, maxWidth: maxW, href: link || undefined })])} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">Insert photo</button>
            <p className="text-xs text-black/50">Inserted as a new row at the bottom — drag it into place. Outlook desktop shows square corners.</p>
          </>) : (<div className="flex h-[50vh] flex-col">
            <p className="mb-2 text-xs text-black/50">Pick any saved image — inserted as a centred row.</p>
            <div className="min-h-0 flex-1 overflow-hidden rounded border border-black/10"><MediaLibrary compact onSelect={(m: MediaItem) => onInsert([imageRow(m.url, m.width ?? 600, m.height ?? 600, { maxWidth: Math.min(m.width ?? 600, 300) })])} /></div>
          </div>)}
        </div>)}
        {tab === "badge" && (<div className="space-y-3">
          <p className="text-xs text-black/60">Make a wavy badge and drop it straight into the email as a centred image. It's also kept in Media.</p>
          <WavyCircle compact onAdd={m => onInsert([imageRow(m.url, m.width, m.height, { maxWidth: 200, padding: "16px" })])} />
        </div>)}
        {tab === "circle" && (<div className="space-y-3">
          <WavyClip compact onAdd={m => onInsert([imageRow(m.url, m.width, m.height, { maxWidth: 300, padding: "16px" })])} />
        </div>)}
        {tab === "icons" && (<div className="space-y-3">
          <p className="text-xs text-black/60">Logo, icons and stickers in any brand colour.</p>
          <BrandIcons onAdd={(m, id) => onInsert([imageRow(m.url, m.width, m.height, { maxWidth: id === "logo" ? 180 : 110, padding: "16px" })])} />
        </div>)}
        {tab === "footer" && (<div className="space-y-3">
          <p className="text-xs text-black/60">Standard footer with the three stores, website link, unsubscribe link and business address (required for compliance).</p>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => onInsert([footerRow("cream")])} className="rounded-md border border-black/15 px-3 py-1.5 text-xs font-medium" style={{ background: "#f4f2df", color: "#262967" }}>Insert cream footer</button>
            <button onClick={() => onInsert([footerRow("navy")])} className="rounded-md px-3 py-1.5 text-xs font-medium" style={{ background: "#262967", color: "#f4f2df" }}>Insert navy footer</button>
          </div>
        </div>)}
      </div>
    </div>
  );
}
