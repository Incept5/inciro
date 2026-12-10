import type { Camera, ConnectorEl, El, ImageEl, Pt, Rect } from './types';
import { boundsOf, connectorGeom, unionRects } from './geometry';
import { bottomZ, commit, get, putEls, select, set, topZ, uid, updateEls } from './store';

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;

export function viewport() {
  return { w: window.innerWidth, h: window.innerHeight };
}
export function toWorld(sx: number, sy: number, cam: Camera = get().camera): Pt {
  return { x: sx / cam.zoom + cam.x, y: sy / cam.zoom + cam.y };
}
export function toScreen(wx: number, wy: number, cam: Camera = get().camera): Pt {
  return { x: (wx - cam.x) * cam.zoom, y: (wy - cam.y) * cam.zoom };
}
export function viewRect(cam: Camera = get().camera): Rect {
  const { w, h } = viewport();
  return { x: cam.x, y: cam.y, w: w / cam.zoom, h: h / cam.zoom };
}
export function viewCenter(): Pt {
  const v = viewRect();
  return { x: v.x + v.w / 2, y: v.y + v.h / 2 };
}

export function zoomAt(newZoom: number, sx: number, sy: number) {
  const cam = get().camera;
  const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, newZoom));
  const w = toWorld(sx, sy, cam);
  set({ camera: { zoom: z, x: w.x - sx / z, y: w.y - sy / z } });
}
export function zoomBy(factor: number) {
  const { w, h } = viewport();
  zoomAt(get().camera.zoom * factor, w / 2, h / 2);
}
export function zoomTo(z: number) {
  const { w, h } = viewport();
  zoomAt(z, w / 2, h / 2);
}
export function fitRect(r: Rect | null, maxZoom = 1.5) {
  const { w, h } = viewport();
  if (!r) { set({ camera: { x: -w / 2, y: -h / 2, zoom: 1 } }); return; }
  const pad = 120;
  const z = Math.min(maxZoom, Math.max(MIN_ZOOM, Math.min((w - pad * 2) / Math.max(r.w, 1), (h - pad * 2) / Math.max(r.h, 1))));
  set({ camera: { zoom: z, x: r.x + r.w / 2 - w / 2 / z, y: r.y + r.h / 2 - h / 2 / z } });
}
export function allBounds(ids?: string[]): Rect | null {
  const els = get().els;
  const list = ids ? ids.map((id) => els[id]).filter(Boolean) : Object.values(els);
  return unionRects(list.map((e) => boundsOf(e, els)));
}
export function zoomToFit() { fitRect(allBounds()); }
export function zoomToSelection() {
  const s = get().selected;
  if (s.length) fitRect(allBounds(s), 2);
}

// ---------- clone ----------
export function cloneEls(list: El[], dx: number, dy: number): El[] {
  const els = get().els;
  const map = new Map<string, string>();
  for (const e of list) map.set(e.id, uid());
  let z = topZ();
  const sorted = [...list].sort((a, b) => a.z - b.z);
  return sorted.map((e) => {
    const c = structuredClone(e) as El;
    c.id = map.get(e.id)!;
    c.locked = false;
    c.z = c.type === 'frame' ? bottomZ() - 1 : z++;
    c.x += dx; c.y += dy;
    if (c.type === 'connector') {
      const g = connectorGeom(e as ConnectorEl, els);
      for (const [which, p] of [['start', g.start], ['end', g.end]] as const) {
        const end = c[which];
        if (end.id && map.has(end.id)) end.id = map.get(end.id);
        else { end.id = undefined; end.side = undefined; end.x = p.x + dx; end.y = p.y + dy; }
      }
      c.waypoints = c.waypoints?.map((w) => ({ x: w.x + dx, y: w.y + dy }));
    }
    return c;
  });
}

/** Elements to carry along with a selection: frame children and connectors between items. */
export function withAttached(ids: string[]): string[] {
  const els = get().els;
  const out = new Set(ids);
  for (const id of ids) {
    const f = els[id];
    if (f?.type === 'frame') for (const c of frameChildren(f)) out.add(c);
  }
  for (const e of Object.values(els)) {
    if (e.type === 'connector' && e.start.id && e.end.id && out.has(e.start.id) && out.has(e.end.id)) out.add(e.id);
  }
  return [...out];
}

export function frameChildren(frame: El): string[] {
  const els = get().els;
  const out: string[] = [];
  for (const e of Object.values(els)) {
    if (e.id === frame.id) continue;
    if (e.type === 'connector') continue;
    if (e.type === 'frame') continue;
    const cx = e.x + e.w / 2, cy = e.y + e.h / 2;
    if (cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h) out.push(e.id);
  }
  return out;
}

export function duplicateSelection() {
  const s = get();
  const ids = withAttached(s.selected);
  if (!ids.length) return;
  const clones = cloneEls(ids.map((id) => s.els[id]), 30, 30);
  putEls(clones, clones.map((c) => c.id));
}

// ---------- clipboard ----------
let clip: El[] = [];
let pasteCount = 0;
export function copySelection(cut = false) {
  const s = get();
  const ids = withAttached(s.selected);
  if (!ids.length) return;
  clip = structuredClone(ids.map((id) => s.els[id]));
  pasteCount = 0;
  try { navigator.clipboard?.writeText('inciro:' + JSON.stringify(clip)).catch(() => {}); } catch { /* ignore */ }
  if (cut) {
    commit(Object.fromEntries(ids.filter((id) => !s.els[id].locked).map((id) => [id, null])), []);
  }
}
export function pasteEls(list: El[] | null, at?: Pt) {
  const src = list ?? clip;
  if (!src.length) return;
  const b = unionRects(src.filter((e) => e.type !== 'connector').map((e) => ({ x: e.x, y: e.y, w: e.w, h: e.h }))) ?? { x: 0, y: 0, w: 0, h: 0 };
  let dx: number, dy: number;
  if (at) { dx = at.x - (b.x + b.w / 2); dy = at.y - (b.y + b.h / 2); }
  else { pasteCount++; dx = 30 * pasteCount; dy = 30 * pasteCount; }
  // clone using the source list (may not exist on this board)
  const map = new Map<string, string>();
  for (const e of src) map.set(e.id, uid());
  let z = topZ();
  const out = [...src].sort((a, c) => a.z - c.z).map((e) => {
    const c = structuredClone(e) as El;
    c.id = map.get(e.id)!;
    c.x += dx; c.y += dy;
    c.z = c.type === 'frame' ? bottomZ() : z++;
    if (c.type === 'connector') {
      for (const which of ['start', 'end'] as const) {
        const end = c[which];
        if (end.id && map.has(end.id)) end.id = map.get(end.id);
        else { end.id = undefined; end.x += dx; end.y += dy; }
      }
      c.waypoints = c.waypoints?.map((w) => ({ x: w.x + dx, y: w.y + dy }));
    }
    return c;
  });
  putEls(out, out.map((e) => e.id));
}

// ---------- arrange ----------
export function align(kind: 'left' | 'hcenter' | 'right' | 'top' | 'vmiddle' | 'bottom') {
  const s = get();
  const items = s.selected.map((id) => s.els[id]).filter((e) => e && e.type !== 'connector' && !e.locked);
  if (items.length < 2) return;
  const b = unionRects(items)!;
  updateEls(items.map((e) => e.id), (e) => {
    switch (kind) {
      case 'left': return { x: b.x };
      case 'hcenter': return { x: b.x + b.w / 2 - e.w / 2 };
      case 'right': return { x: b.x + b.w - e.w };
      case 'top': return { y: b.y };
      case 'vmiddle': return { y: b.y + b.h / 2 - e.h / 2 };
      case 'bottom': return { y: b.y + b.h - e.h };
    }
  });
}

export function distribute(axis: 'h' | 'v') {
  const s = get();
  const items = s.selected.map((id) => s.els[id]).filter((e) => e && e.type !== 'connector' && !e.locked);
  if (items.length < 3) return;
  const k = axis === 'h' ? 'x' : 'y', d = axis === 'h' ? 'w' : 'h';
  const sorted = [...items].sort((a, b) => a[k] - b[k]);
  const first = sorted[0], last = sorted[sorted.length - 1];
  const total = last[k] + last[d] - first[k];
  const sizes = sorted.reduce((acc, e) => acc + e[d], 0);
  const gap = (total - sizes) / (sorted.length - 1);
  const pos: Record<string, number> = {};
  let cur = first[k];
  for (const e of sorted) { pos[e.id] = cur; cur += e[d] + gap; }
  updateEls(sorted.map((e) => e.id), (e) => ({ [k]: pos[e.id] }) as Partial<El>);
}

export function tidyGrid() {
  const s = get();
  const items = s.selected.map((id) => s.els[id]).filter((e) => e && e.type !== 'connector' && e.type !== 'frame' && !e.locked);
  if (items.length < 2) return;
  const b = unionRects(items)!;
  const cols = Math.ceil(Math.sqrt(items.length));
  const cw = Math.max(...items.map((e) => e.w)), ch = Math.max(...items.map((e) => e.h));
  const gap = 24;
  const sorted = [...items].sort((a, c) => a.y - c.y || a.x - c.x);
  const pos: Record<string, Pt> = {};
  sorted.forEach((e, i) => { pos[e.id] = { x: b.x + (i % cols) * (cw + gap), y: b.y + Math.floor(i / cols) * (ch + gap) }; });
  updateEls(sorted.map((e) => e.id), (e) => pos[e.id]);
}

export function bringToFront() {
  const s = get();
  let z = topZ();
  const ids = [...s.selected].sort((a, b) => s.els[a].z - s.els[b].z);
  updateEls(ids, () => ({ z: z++ }));
}
export function sendToBack() {
  const s = get();
  const ids = [...s.selected].sort((a, b) => s.els[b].z - s.els[a].z);
  let z = bottomZ();
  updateEls(ids, () => ({ z: z-- }));
}
export function toggleLock() {
  const s = get();
  const anyUnlocked = s.selected.some((id) => !s.els[id]?.locked);
  updateEls(s.selected, () => ({ locked: anyUnlocked }));
}

export function selectAll() {
  select(Object.keys(get().els));
}

// ---------- images ----------
export async function uploadImage(file: Blob): Promise<string> {
  const r = await fetch('/api/upload', { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'upload failed');
  return j.url;
}
export async function addImageFile(file: File | Blob, at: Pt) {
  const url = await uploadImage(file);
  const size = await new Promise<{ w: number; h: number }>((res) => {
    const img = new Image();
    img.onload = () => res({ w: img.naturalWidth || 400, h: img.naturalHeight || 300 });
    img.onerror = () => res({ w: 400, h: 300 });
    img.src = url;
  });
  const scale = Math.min(1, 600 / Math.max(size.w, size.h));
  const w = size.w * scale, h = size.h * scale;
  const el: ImageEl = { id: uid(), type: 'image', src: url, x: at.x - w / 2, y: at.y - h / 2, w, h, z: topZ() };
  putEls([el], [el.id]);
}
