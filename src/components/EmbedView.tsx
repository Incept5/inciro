// Web pages on the board.
// On the board a web page is a preview card drawn in SVG: it costs no more than a sticky note.
// A double-click makes it live for that person only: a real <iframe> in an HTML layer above the board.
// Only 1 page is live at a time, and it closes when you click the board or move it off screen.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Globe, X } from 'lucide-react';
import { useStore, get, set, live, putEls, uid, topZ } from '../store';
import type { EmbedEl, Pt } from '../types';
import { intersects, rectOf } from '../geometry';
import { toScreen, viewRect } from '../actions';
import { SoftShadow } from './ElementView';

export const CARD_W = 480;
export const CARD_H = 320;

/** "youtube.com/watch?v=x" or "https://x.y" → a full address, or null if it does not look like one. */
export function normalizeUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t || /\s/.test(t)) return null;
  try {
    const u = new URL(/^[a-z][\w+.-]*:\/\//i.test(t) ? t : 'https://' + t);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!u.hostname.includes('.')) return null;
    return u.href;
  } catch { return null; }
}

// ---------- the check (asks our server whether the site allows embedding) ----------
type Check = { status: EmbedEl['status'] | 'bad'; embedUrl?: string; site?: string; title?: string; image?: string; reason?: string };
const running = new Set<string>();

async function runCheck(id: string, onToast?: (s: string) => void) {
  if (running.has(id)) return;
  const el = get().els[id];
  if (!el || el.type !== 'embed') return;
  running.add(id);
  let r: Check;
  try {
    const res = await fetch('/api/embed-check?url=' + encodeURIComponent(el.url));
    r = res.ok ? await res.json() : { status: 'unknown', reason: 'We could not check this site.' };
  } catch {
    r = { status: 'unknown', reason: 'We could not check this site.' };
  }
  running.delete(id);
  const cur = get().els[id];
  if (!cur || cur.type !== 'embed') return;
  const status = r.status === 'bad' ? 'unknown' : r.status;
  live([{ ...cur, status, embedUrl: r.embedUrl || cur.embedUrl, site: r.site || cur.site, title: r.title || cur.title, image: r.image || '', reason: r.reason }]);
  if (status === 'no') onToast?.(`${r.site || cur.site} does not allow other sites to show it. Double-click the card to open it in a new tab.`);
}

export function addEmbed(url: string, at: Pt, onToast?: (s: string) => void) {
  const u = new URL(url);
  // videos get a wide 16:9 card, so the player fills it
  const video = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|loom\.com)$/.test(u.hostname);
  const w = video ? 512 : CARD_W, h = video ? 288 : CARD_H;
  const el: EmbedEl = {
    id: uid(), type: 'embed', x: at.x - w / 2, y: at.y - h / 2, w, h, z: topZ(),
    url, embedUrl: url, site: u.hostname.replace(/^www\./, ''), title: '', image: '', status: 'checking',
  };
  putEls([el], [el.id]);
  runCheck(el.id, onToast);
  return el;
}

/** Double-click on a card: open it here, or in a new tab if the site refuses. */
export function openEmbed(el: EmbedEl) {
  if (el.status === 'no') { window.open(el.url, '_blank', 'noopener,noreferrer'); return; }
  // too small to use: zoom in (only on this screen) so the page fills about 2/3 of the window
  const vw = window.innerWidth, vh = window.innerHeight;
  const cam = get().camera;
  if (el.w * cam.zoom < Math.min(640, vw * 0.5)) {
    const z = Math.min(2, (vw * 0.66) / el.w, (vh * 0.66) / el.h);
    set({ camera: { zoom: z, x: el.x + el.w / 2 - vw / 2 / z, y: el.y + el.h / 2 - vh / 2 / z } });
  }
  set({ openEmbed: el.id, selected: [el.id] });
}

// ---------- the card ----------
let measureCtx: CanvasRenderingContext2D | null = null;
function wrap(text: string, font: string, width: number, maxLines: number): string[] {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  const ctx = measureCtx!;
  ctx.font = `${font} ${getComputedStyle(document.body).fontFamily}`;
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? line + ' ' + word : word;
    if (ctx.measureText(next).width <= width || !line) { line = next; continue; }
    lines.push(line);
    line = word;
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && line) lines.push(line);
  else if (line && lines.length === maxLines) {
    let last = lines[maxLines - 1];
    while (last && ctx.measureText(last + '…').width > width) last = last.slice(0, -1);
    lines[maxLines - 1] = last.trimEnd() + '…';
  }
  // 1 word longer than the line
  return lines.map((l) => { if (ctx.measureText(l).width <= width) return l; let s = l; while (s && ctx.measureText(s + '…').width > width) s = s.slice(0, -1); return s + '…'; });
}

const BADGE = {
  yes: { text: 'Opens on the board', fg: '#1d7a45', bg: '#e3f5ea', hint: 'Double-click to open the live page' },
  no: { text: 'Site blocks embedding', fg: '#b4302c', bg: '#fdeaea', hint: 'Double-click to open it in a new tab' },
  unknown: { text: 'Could not check', fg: '#8a5a00', bg: '#fff1d6', hint: 'Double-click to try it here' },
  checking: { text: 'Checking…', fg: '#6b6880', bg: '#efedf5', hint: 'Checking whether the site can show here' },
} as const;

let fontsLoaded = false;
document.fonts?.ready.then(() => { fontsLoaded = true; });

export function EmbedCard({ el }: { el: EmbedEl }) {
  const isOpen = useStore((s) => s.openEmbed === el.id);
  const [fontTick, setFontTick] = useState(fontsLoaded);
  useEffect(() => { if (!fontTick) document.fonts?.ready.then(() => setFontTick(true)); }, [fontTick]);
  useEffect(() => { if (el.status === 'checking') runCheck(el.id); }, [el.status, el.id]);
  // lay out at the card's own size, then scale evenly so text is never stretched
  const k = Math.min(el.w / CARD_W, el.h / CARD_H);
  const W = el.w / k, H = el.h / k;
  const bar = 40, foot = 78, pad = 16;
  const b = BADGE[el.status];
  const title = useMemo(() => wrap(el.title || el.url.replace(/^https?:\/\/(www\.)?/, ''), '600 17px', W - pad * 2 - 6, 2), [el.title, el.url, W, fontTick]);
  const [imgOk, setImgOk] = useState(true);
  const clip = `ec-${el.id}`;
  return (
    <g data-id={el.id} transform={`translate(${el.x},${el.y}) scale(${k})`}>
      <SoftShadow w={W} h={H} />
      <clipPath id={clip}><rect width={W} height={H} rx={10} /></clipPath>
      <g clipPath={`url(#${clip})`}>
        <rect width={W} height={H} fill="#ffffff" />
        {/* address bar */}
        <rect width={W} height={bar} fill="#f5f4f9" />
        <circle cx={18} cy={bar / 2} r={7} fill="none" stroke="#8d89a6" strokeWidth={1.4} />
        <ellipse cx={18} cy={bar / 2} rx={3} ry={7} fill="none" stroke="#8d89a6" strokeWidth={1.2} />
        <line x1={11} y1={bar / 2} x2={25} y2={bar / 2} stroke="#8d89a6" strokeWidth={1.2} />
        <text x={32} y={bar / 2 + 4.5} fontSize={13.5} fill="#5b5870">{el.site}</text>
        {/* preview */}
        {el.image && imgOk ? (
          <image href={el.image} y={bar} width={W} height={H - bar - foot} preserveAspectRatio="xMidYMid slice" onError={() => setImgOk(false)} />
        ) : (
          <g>
            <rect y={bar} width={W} height={H - bar - foot} fill="#efebfb" />
            <text x={W / 2} y={bar + (H - bar - foot) / 2 + 10} textAnchor="middle" fontSize={30} fontWeight={600} fill="#633fc4" opacity={0.85}>{el.site}</text>
          </g>
        )}
        {el.status === 'no' && (() => {
          const ph = H - bar - foot, msg = 'Opens in a new tab', mw = msg.length * 8.2 + 58;
          return (
            <g>
              <rect y={bar} width={W} height={ph} fill="#ffffff" opacity={0.72} />
              <g transform={`translate(${(W - mw) / 2},${bar + ph / 2 - 20})`}>
                <rect width={mw} height={40} rx={20} fill="#ffffff" stroke="#f0c9c7" />
                <g transform="translate(18,12)" stroke="#b4302c" strokeWidth={1.8} fill="none" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10 2h6v6M16 2l-8 8M13 10v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
                </g>
                <text x={44} y={25.5} fontSize={14.5} fontWeight={600} fill="#b4302c">{msg}</text>
              </g>
            </g>
          );
        })()}
        {isOpen && <rect y={bar} width={W} height={H - bar} fill="#ffffff" />}
        {/* title and status */}
        <line x1={0} y1={H - foot} x2={W} y2={H - foot} stroke="#ebe9f2" />
        {title.map((t, i) => (
          <text key={i} x={pad} y={H - foot + 24 + i * 21} fontSize={17} fontWeight={600} fill="#1d1a2e">{t}</text>
        ))}
        <text x={pad} y={H - 12} fontSize={12.5} fill="#7a7690">{el.status === 'no' && el.reason?.includes('login') ? 'Needs a login · double-click to open it in a new tab' : b.hint}</text>
      </g>
      <rect width={W} height={H} rx={10} fill="none" stroke="#dedbe8" />
      {/* status badge, top right */}
      {(() => {
        const bw = b.text.length * 7.6 + 38;
        return (
          <g transform={`translate(${W - bw - 8},${(bar - 28) / 2})`}>
            <title>{el.reason || b.text}</title>
            <rect width={bw} height={28} rx={14} fill={b.bg} />
            {el.status === 'yes' && <circle cx={15} cy={14} r={5} fill={b.fg} />}
            {el.status === 'no' && <g stroke={b.fg} strokeWidth={1.8} fill="none"><circle cx={15} cy={14} r={6} /><line x1={10.8} y1={18.2} x2={19.2} y2={9.8} /></g>}
            {el.status === 'unknown' && <text x={15} y={19} fontSize={14} fontWeight={700} textAnchor="middle" fill={b.fg}>?</text>}
            {el.status === 'checking' && <circle cx={15} cy={14} r={5} fill="none" stroke={b.fg} strokeWidth={1.8} strokeDasharray="7 5"><animateTransform attributeName="transform" type="rotate" from="0 15 14" to="360 15 14" dur="1s" repeatCount="indefinite" /></circle>}
            <text x={27} y={18.5} fontSize={13} fontWeight={600} fill={b.fg}>{b.text}</text>
          </g>
        );
      })()}
    </g>
  );
}

// ---------- the live page ----------
export function EmbedLayer() {
  const id = useStore((s) => s.openEmbed);
  const el = useStore((s) => (s.openEmbed ? s.els[s.openEmbed] : undefined));
  const camera = useStore((s) => s.camera);
  const [loaded, setLoaded] = useState(false);
  const shownAt = useRef(0);
  useEffect(() => { setLoaded(false); shownAt.current = Date.now(); }, [id]);

  const gone = !el || el.type !== 'embed' || el.status === 'no' || !intersects(rectOf(el), viewRect(camera));
  useEffect(() => { if (id && gone) set({ openEmbed: null }); }, [id, gone]);
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') set({ openEmbed: null }); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id]);
  if (!id || gone || el.type !== 'embed') return null;

  const p = toScreen(el.x, el.y, camera);
  const z = camera.zoom;
  // the bar sits above the page, but never leaves the screen: it holds the close button
  const vw = window.innerWidth, vh = window.innerHeight;
  const left = Math.min(Math.max(72, p.x), vw - 272);
  const right = Math.min(vw - 12, Math.max(left + 260, p.x + el.w * z));
  const bar = { left, top: Math.min(Math.max(72, p.y - 40), vh - 44), width: right - left };
  return (
    <>
      <div className="embed-bar" style={bar} onPointerDown={(e) => e.stopPropagation()}>
        <Globe size={14} />
        <span className="embed-site">{el.site}</span>
        {el.status === 'unknown' && <span className="embed-warn" title={el.reason}>Blank? The site may block embedding</span>}
        <span style={{ flex: 1 }} />
        <a href={el.url} target="_blank" rel="noopener noreferrer" title="Open in a new tab"><ExternalLink size={15} /></a>
        <button title="Close the page (Esc)" onClick={() => set({ openEmbed: null })}><X size={16} /></button>
      </div>
      <div className="embed-live" style={{ left: p.x, top: p.y, width: el.w, height: el.h, transform: `scale(${z})` }}>
        {!loaded && <div className="embed-loading">Loading {el.site}…</div>}
        <iframe
          key={el.embedUrl}
          src={el.embedUrl}
          title={el.title || el.site}
          onLoad={() => setLoaded(true)}
          allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
        />
      </div>
    </>
  );
}

// ---------- "add a web page" box ----------
export function EmbedPrompt({ onAdd, onClose }: { onAdd: (url: string) => void; onClose: () => void }) {
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  const submit = () => {
    const u = normalizeUrl(v);
    if (!u) { setErr('Paste a web address, for example youtube.com/watch?v=…'); return; }
    onAdd(u);
  };
  return (
    <div className="panel embed-prompt" onPointerDown={(e) => e.stopPropagation()}>
      <div className="embed-prompt-title">Add a web page</div>
      <div className="embed-prompt-row">
        <input
          autoFocus value={v} placeholder="Paste a link"
          onChange={(e) => { setV(e.target.value); setErr(''); }}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') submit(); if (e.key === 'Escape') onClose(); }}
        />
        <button className="btn-primary" onClick={submit}>Add</button>
      </div>
      {err && <div className="embed-err">{err}</div>}
      <div className="embed-help">
        <div><b className="ok">Opens on the board:</b> YouTube, Vimeo, Loom, Figma, Miro, CodePen, Google Docs, Sheets and Slides shared with “anyone with the link”, and many docs and portfolio sites.</div>
        <div><b className="no">Usually blocked:</b> Google Search, Gmail, GitHub, BBC, banks and most sites that need a login. These show a red badge, and a double-click opens them in a new tab.</div>
        <div className="embed-note">Each person sees their own copy of the page. You can also paste a link straight onto the board.</div>
      </div>
    </div>
  );
}
