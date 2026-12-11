import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore, get, set, live, snapshot, commitFrom, putEls, select, uid, topZ, removeEls, updateEls, commit, discard } from '../store';
import type { ConnectorEl, El, End, PenEl, Pt, Rect, Side, ShapeEl } from '../types';
import { anchorPoint, boundsOf, connectorGeom, intersects, nearestSide, normRect, rectOf, SIDES, snapRect, unionRects, type Guide } from '../geometry';
import { color, hasText, makeConnector, makeDoc, makeFrame, makeShape, makeSticky, makeText, measureText } from '../defaults';
import { ElementView } from './ElementView';
import { PAGE_W, scrollDoc } from './DocView';
import { EmbedLayer, openEmbed } from './EmbedView';
import { addImageFile, cloneEls, frameChildren, toScreen, toWorld, viewRect, zoomAt, withAttached } from '../actions';

type Snap = Record<string, El | null>;
type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

type Drag =
  | { kind: 'pan'; sx: number; sy: number; cam: { x: number; y: number } }
  | { kind: 'move'; start: Pt; before: Snap; orig: Record<string, El>; ids: string[]; box0: Rect; others: Rect[]; moved: boolean; clicked?: string; mod?: boolean }
  | { kind: 'marquee'; start: Pt; cur: Pt; base: string[] }
  | { kind: 'resize'; handle: Handle; before: Snap; orig: Record<string, El>; box0: Rect; others: Rect[] }
  | { kind: 'connect'; draft: ConnectorEl; startS: Pt; moved: boolean; fromId?: string; fromSide?: Side; quick: boolean }
  | { kind: 'endpoint'; id: string; which: 'start' | 'end'; before: Snap }
  | { kind: 'waypoint'; id: string; index: number; before: Snap; added: boolean; moved: boolean; startS: Pt }
  | { kind: 'create'; id: string; start: Pt; before: Snap; what: 'shape' | 'frame'; moved: boolean }
  | { kind: 'pen'; id: string; pts: number[] }
  | { kind: 'erase'; before: Snap; hit: Set<string> };

const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const GRID = 20;

function handlePos(h: Handle, r: Rect): Pt {
  const x = h.includes('w') ? r.x : h.includes('e') ? r.x + r.w : r.x + r.w / 2;
  const y = h.includes('n') ? r.y : h.includes('s') ? r.y + r.h : r.y + r.h / 2;
  return { x, y };
}
const CURSOR: Record<Handle, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };

function selectionBox(ids: string[], els: Record<string, El>): Rect | null {
  return unionRects(ids.map((id) => els[id]).filter(Boolean).map((e) => boundsOf(e, els)));
}

/** Topmost element (not connector, not the excluded id) whose box holds the point. */
function hitTarget(p: Pt, els: Record<string, El>, exclude?: string, pad = 0): El | undefined {
  let best: El | undefined;
  for (const e of Object.values(els)) {
    if (e.type === 'connector' || e.type === 'pen' || e.id === exclude) continue;
    if (p.x >= e.x - pad && p.x <= e.x + e.w + pad && p.y >= e.y - pad && p.y <= e.y + e.h + pad) {
      // frames rank below everything else
      if (!best || (best.type === 'frame' && e.type !== 'frame') || ((best.type === 'frame') === (e.type === 'frame') && e.z > best.z)) best = e;
    }
  }
  return best;
}

function endAt(p: Pt, els: Record<string, El>, zoom: number, exclude?: string): End {
  const t = hitTarget(p, els, exclude, 8 / zoom);
  if (!t || t.type === 'frame') return { x: p.x, y: p.y };
  const side = nearestSide(t, p);
  const a = anchorPoint(t, side);
  const close = Math.hypot(a.x - p.x, a.y - p.y) < 18 / zoom;
  return { id: t.id, side: close ? side : 'auto', x: p.x, y: p.y };
}

export function Canvas({ onToast }: { onToast: (s: string) => void }) {
  const els = useStore((s) => s.els);
  const camera = useStore((s) => s.camera);
  const selected = useStore((s) => s.selected);
  const editingId = useStore((s) => s.editingId);
  const tool = useStore((s) => s.tool);
  const theme = useStore((s) => s.theme);
  const guides = useStore((s) => s.guides);
  const showGrid = useStore((s) => s.showGrid);
  const peers = useStore((s) => s.peers);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [connectHover, setConnectHover] = useState<string | null>(null);
  const [space, setSpace] = useState(false);
  const [frameEdit, setFrameEdit] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const pointers = useRef(new Map<number, Pt>());
  const pinch = useRef<{ d: number; zoom: number; mid: Pt } | null>(null);
  const lastCursorSend = useRef(0);

  const setD = (d: Drag | null) => { dragRef.current = d; setDrag(d); };

  // ---------- keyboard: space to pan ----------
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !get().editingId && !(e.target as HTMLElement).closest('input,textarea,[contenteditable="true"]')) {
        e.preventDefault();
        setSpace(true);
      }
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpace(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  // ---------- wheel zoom / pan ----------
  useEffect(() => {
    const svg = svgRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      // two-finger scroll over a doc page scrolls its text, when the text is longer than the page
      if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
        const g = (e.target as Element).closest?.('g[data-id]') as SVGGElement | null;
        const el = g?.dataset.id ? get().els[g.dataset.id] : undefined;
        if (el?.type === 'doc' && scrollDoc(el, (e.deltaY * unit) / (get().camera.zoom * (el.w / PAGE_W)))) return;
      }
      if (e.ctrlKey || e.metaKey) {
        const z = get().camera.zoom * Math.exp(-e.deltaY * unit * (e.ctrlKey && !e.metaKey ? 0.012 : 0.004));
        zoomAt(z, sx, sy);
      } else {
        const cam = get().camera;
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
        set({ camera: { ...cam, x: cam.x + (dx * unit) / cam.zoom, y: cam.y + (dy * unit) / cam.zoom } });
      }
    };
    // Safari pinch
    let gz = 1;
    const gs = (e: Event) => { e.preventDefault(); gz = get().camera.zoom; };
    const gc = (e: Event) => {
      e.preventDefault();
      const ge = e as unknown as { scale: number; clientX: number; clientY: number };
      zoomAt(gz * ge.scale, ge.clientX, ge.clientY);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    svg.addEventListener('gesturestart', gs);
    svg.addEventListener('gesturechange', gc);
    return () => {
      svg.removeEventListener('wheel', onWheel);
      svg.removeEventListener('gesturestart', gs);
      svg.removeEventListener('gesturechange', gc);
    };
  }, []);

  // ---------- drop images ----------
  useEffect(() => {
    const over = (e: DragEvent) => { e.preventDefault(); };
    const drop = async (e: DragEvent) => {
      e.preventDefault();
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      let i = 0;
      for (const f of files) {
        const p = toWorld(e.clientX + i * 30, e.clientY + i * 30);
        i++;
        try { await addImageFile(f, p); } catch (err) { onToast((err as Error).message); }
      }
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('drop', drop); };
  }, [onToast]);

  const worldOf = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return toWorld(e.clientX - r.left, e.clientY - r.top);
  };

  const snapOthers = useCallback((exclude: Set<string>): Rect[] => {
    const s = get();
    const v = viewRect();
    const pad = { x: v.x - v.w, y: v.y - v.h, w: v.w * 3, h: v.h * 3 };
    const out: Rect[] = [];
    for (const e of Object.values(s.els)) {
      if (exclude.has(e.id) || e.type === 'connector' || e.type === 'pen') continue;
      const r = rectOf(e);
      if (intersects(r, pad)) out.push(r);
    }
    return out;
  }, []);

  // ---------- pointer down ----------
  const onPointerDown = (e: React.PointerEvent) => {
    const s = get();
    svgRef.current?.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      // two-finger pinch on touch screens
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: s.camera.zoom, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      const d = dragRef.current;
      if (d?.kind === 'pen') removeEls([d.id]);
      setD({ kind: 'pan', sx: pinch.current.mid.x, sy: pinch.current.mid.y, cam: { x: s.camera.x, y: s.camera.y } });
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body) active.blur();
    if (frameEdit) setFrameEdit(null);
    const p = worldOf(e);
    const target = (e.target as Element).closest('[data-handle],[data-id],[data-frame-title],[data-dot],[data-end],[data-wp],[data-addwp]') as HTMLElement | SVGElement | null;
    const tgt = target?.dataset ?? {};

    // pan: middle button, space, hand tool
    if (e.button === 1 || space || s.tool === 'hand' || (e.button === 0 && e.pointerType === 'mouse' && e.altKey && e.shiftKey)) {
      setD({ kind: 'pan', sx: e.clientX, sy: e.clientY, cam: { x: s.camera.x, y: s.camera.y } });
      return;
    }
    if (get().openEmbed) set({ openEmbed: null }); // a click on the board closes the live web page
    if (e.button === 2) return;

    // ----- creation tools (they stay on until Esc or V) -----
    // A click on an existing object (not a frame body) selects it instead, so it can be moved or double-clicked.
    const creating = s.tool === 'sticky' || s.tool === 'text' || s.tool === 'shape' || s.tool === 'frame' || s.tool === 'doc';
    const hitEl = tgt.id && s.els[tgt.id] && s.els[tgt.id].type !== 'frame' ? tgt.id : tgt.frameTitle;
    const onUi = !!(tgt.handle || tgt.end || tgt.dot || tgt.wp || tgt.addwp);
    if (creating && !hitEl && !onUi) {
      if (s.tool === 'sticky') {
        const el = makeSticky(p.x, p.y, s.stickyColor);
        putEls([el], [el.id]);
        set({ editingId: el.id });
        return;
      }
      if (s.tool === 'doc') {
        const el = makeDoc(p.x, p.y);
        putEls([el], [el.id]);
        set({ editingId: el.id, tool: 'select' });
        return;
      }
      if (s.tool === 'text') {
        const el = makeText(p.x, p.y);
        putEls([el], [el.id]);
        set({ editingId: el.id });
        return;
      }
      const id = uid();
      setD({ kind: 'create', id, start: p, before: { [id]: null }, what: s.tool as 'shape' | 'frame', moved: false });
      return;
    }
    if (s.tool === 'pen' || s.tool === 'highlighter') {
      const hl = s.tool === 'highlighter';
      const el: PenEl = {
        id: uid(), type: 'pen', x: p.x, y: p.y, w: 1, h: 1, z: topZ(), points: [0, 0],
        stroke: hl ? '#FFE14D' : s.penColor, strokeWidth: hl ? 18 : s.penWidth, opacity: hl ? 0.5 : 1,
      };
      live([el]);
      setD({ kind: 'pen', id: el.id, pts: [p.x, p.y] });
      return;
    }
    if (s.tool === 'eraser') {
      setD({ kind: 'erase', before: {}, hit: new Set() });
      eraseAt(p, { kind: 'erase', before: {}, hit: new Set() });
      return;
    }
    if (s.tool === 'connector') {
      const start = endAt(p, s.els, s.camera.zoom);
      const draft = makeConnector(start, { x: p.x, y: p.y }, s.connectorRoute);
      setD({ kind: 'connect', draft, startS: { x: e.clientX, y: e.clientY }, moved: false, quick: false });
      return;
    }

    // ----- select tool -----
    if (tgt.handle) {
      const ids = s.selected.filter((id) => s.els[id] && !s.els[id].locked);
      const box0 = selectionBox(ids, s.els);
      if (!box0) return;
      const all = withAttached(ids);
      setD({ kind: 'resize', handle: tgt.handle as Handle, before: snapshot(all), orig: Object.fromEntries(ids.map((id) => [id, s.els[id]])), box0, others: snapOthers(new Set(all)) });
      return;
    }
    if (tgt.wp || tgt.addwp) {
      // drag a bend point, or drag a "+" dot to add a new bend point there
      const id = s.selected[0];
      const c = s.els[id];
      if (!c || c.type !== 'connector') return;
      const before = snapshot([id]);
      const wps = [...(c.waypoints ?? [])];
      let index: number;
      if (tgt.addwp) {
        index = Number(tgt.addwp);
        wps.splice(index, 0, p);
        live([{ ...c, waypoints: wps }]);
      } else index = Number(tgt.wp);
      setD({ kind: 'waypoint', id, index, before, added: !!tgt.addwp, moved: false, startS: { x: e.clientX, y: e.clientY } });
      return;
    }
    if (tgt.end) {
      const id = s.selected[0];
      setD({ kind: 'endpoint', id, which: tgt.end as 'start' | 'end', before: snapshot([id]) });
      return;
    }
    if (tgt.dot) {
      const fromId = s.selected[0];
      const from = s.els[fromId];
      const side = tgt.dot as Side;
      const draft = makeConnector({ id: fromId, side, x: p.x, y: p.y }, { x: p.x, y: p.y }, s.connectorRoute);
      setD({ kind: 'connect', draft, startS: { x: e.clientX, y: e.clientY }, moved: false, fromId: from.id, fromSide: side, quick: true });
      return;
    }

    let id = tgt.id || tgt.frameTitle;
    if (id && !s.els[id]) id = undefined;
    if (id) {
      const el = s.els[id];
      let sel = s.selected;
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        sel = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
        select(sel);
        if (!sel.includes(id)) return;
      } else if (!sel.includes(id)) {
        sel = [id];
        select(sel);
      }
      if (el.locked) return;
      let ids = withAttached(sel.filter((x) => s.els[x] && !s.els[x].locked));
      // Option/Alt drag duplicates
      if (e.altKey) {
        const clones = cloneEls(ids.map((x) => s.els[x]), 0, 0);
        live(clones);
        const before: Snap = Object.fromEntries(clones.map((c) => [c.id, null]));
        const newSel = clones.filter((_, i) => sel.includes(ids[i])).map((c) => c.id);
        select(newSel.length ? newSel : clones.map((c) => c.id));
        ids = clones.map((c) => c.id);
        const els2 = get().els;
        setD({ kind: 'move', start: p, before, orig: Object.fromEntries(ids.map((x) => [x, els2[x]])), ids, box0: selectionBox(ids, els2)!, others: snapOthers(new Set(ids)), moved: false });
        return;
      }
      const box0 = selectionBox(ids.filter((x) => s.els[x].type !== 'connector'), s.els) ?? selectionBox(ids, s.els)!;
      setD({ kind: 'move', start: p, before: snapshot(ids), orig: Object.fromEntries(ids.map((x) => [x, s.els[x]])), ids, box0, others: snapOthers(new Set(ids)), moved: false, clicked: id, mod: e.shiftKey || e.metaKey || e.ctrlKey });
      return;
    }

    // empty canvas: marquee
    const base = e.shiftKey || e.metaKey || e.ctrlKey ? s.selected : [];
    if (!base.length && s.selected.length) select([]);
    setD({ kind: 'marquee', start: p, cur: p, base });
  };

  const eraseAt = (p: Pt, d: Extract<Drag, { kind: 'erase' }>) => {
    const s = get();
    const r = 8 / s.camera.zoom;
    for (const e of Object.values(s.els)) {
      if (e.type !== 'pen' || d.hit.has(e.id) || e.locked) continue;
      if (p.x < e.x - r - e.strokeWidth || p.x > e.x + e.w + r + e.strokeWidth || p.y < e.y - r - e.strokeWidth || p.y > e.y + e.h + r + e.strokeWidth) continue;
      for (let i = 0; i < e.points.length; i += 2) {
        if (Math.hypot(e.x + e.points[i] - p.x, e.y + e.points[i + 1] - p.y) < r + e.strokeWidth / 2) {
          d.hit.add(e.id);
          d.before[e.id] = e;
          break;
        }
      }
    }
    if (d.hit.size) {
      const els = { ...get().els };
      for (const id of d.hit) delete els[id];
      set({ els });
    }
  };

  // ---------- pointer move ----------
  const onPointerMove = (e: React.PointerEvent) => {
    const s = get();
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = worldOf(e);
    const now = performance.now();
    if (now - lastCursorSend.current > 50) {
      lastCursorSend.current = now;
      window.dispatchEvent(new CustomEvent('inciro:cursor', { detail: p }));
    }
    const d = dragRef.current;
    if (!d) {
      if (s.tool === 'connector') {
        const t = hitTarget(p, s.els, undefined, 8 / s.camera.zoom);
        setConnectHover(t && t.type !== 'frame' ? t.id : null);
      }
      return;
    }

    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const z = pinch.current.zoom * (dist / pinch.current.d);
      const cam = get().camera;
      set({ camera: { ...cam, x: cam.x - (mid.x - pinch.current.mid.x) / cam.zoom, y: cam.y - (mid.y - pinch.current.mid.y) / cam.zoom } });
      pinch.current.mid = mid;
      zoomAt(z, mid.x, mid.y);
      return;
    }

    switch (d.kind) {
      case 'pan': {
        const z = s.camera.zoom;
        set({ camera: { zoom: z, x: d.cam.x - (e.clientX - d.sx) / z, y: d.cam.y - (e.clientY - d.sy) / z } });
        return;
      }
      case 'marquee': {
        const nd = { ...d, cur: p };
        setD(nd);
        const r = normRect(d.start, p);
        const hits = Object.values(s.els).filter((el) => {
          const b = boundsOf(el, s.els);
          // frames need to be fully covered; others only touched
          return el.type === 'frame' ? b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h : intersects(r, b);
        }).map((el) => el.id);
        const next = [...new Set([...d.base, ...hits])];
        if (next.join() !== s.selected.join()) set({ selected: next });
        return;
      }
      case 'move': {
        let dx = p.x - d.start.x, dy = p.y - d.start.y;
        if (!d.moved && Math.hypot(dx * s.camera.zoom, dy * s.camera.zoom) < 3) return;
        d.moved = true;
        let gs: Guide[] = [];
        if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
        const moving = { ...d.box0, x: d.box0.x + dx, y: d.box0.y + dy };
        if (!(e.metaKey || e.ctrlKey)) {
          const sn = snapRect(moving, d.others, 6 / s.camera.zoom);
          dx += sn.dx; dy += sn.dy; gs = sn.guides;
          if (s.snapToGrid) {
            if (!sn.snappedX) dx = Math.round((d.box0.x + dx) / GRID) * GRID - d.box0.x;
            if (!sn.snappedY) dy = Math.round((d.box0.y + dy) / GRID) * GRID - d.box0.y;
          }
        }
        const changes: El[] = d.ids.map((id) => {
          const o = d.orig[id];
          if (o.type === 'connector') {
            const mv = (end: End): End => (end.id && s.els[end.id] ? end : { ...end, x: end.x + dx, y: end.y + dy });
            return { ...o, start: mv(o.start), end: mv(o.end), waypoints: o.waypoints?.map((w) => ({ x: w.x + dx, y: w.y + dy })) };
          }
          return { ...o, x: o.x + dx, y: o.y + dy };
        });
        live(changes);
        set({ guides: gs });
        return;
      }
      case 'resize': {
        doResize(d, p, e.shiftKey, e.altKey, e.metaKey || e.ctrlKey);
        return;
      }
      case 'connect': {
        if (!d.moved && Math.hypot(e.clientX - d.startS.x, e.clientY - d.startS.y) < 5) return;
        d.moved = true;
        const end = endAt(p, s.els, s.camera.zoom, d.fromId ?? d.draft.start.id);
        setConnectHover(end.id ?? null);
        setD({ ...d, draft: { ...d.draft, end } });
        return;
      }
      case 'waypoint': {
        if (!d.moved && Math.hypot(e.clientX - d.startS.x, e.clientY - d.startS.y) < 3) return;
        d.moved = true;
        const c = s.els[d.id] as ConnectorEl;
        if (!c) return;
        const wps = [...(c.waypoints ?? [])];
        // line up with the next node when close (hold ⌘/Ctrl to stop that)
        const q = { ...p };
        if (!(e.metaKey || e.ctrlKey)) {
          const g = connectorGeom({ ...c, waypoints: undefined }, s.els);
          const near = [d.index > 0 ? wps[d.index - 1] : g.start, d.index < wps.length - 1 ? wps[d.index + 1] : g.end];
          const thr = 8 / s.camera.zoom;
          for (const n of near) {
            if (Math.abs(q.x - n.x) < thr) q.x = n.x;
            if (Math.abs(q.y - n.y) < thr) q.y = n.y;
          }
        }
        wps[d.index] = q;
        live([{ ...c, waypoints: wps }]);
        return;
      }
      case 'endpoint': {
        const c = s.els[d.id] as ConnectorEl;
        const other = d.which === 'start' ? c.end.id : c.start.id;
        const end = endAt(p, s.els, s.camera.zoom, other);
        setConnectHover(end.id ?? null);
        live([{ ...c, [d.which]: end }]);
        return;
      }
      case 'create': {
        const r = normRect(d.start, p);
        if (!d.moved && Math.max(r.w, r.h) * s.camera.zoom < 6) return;
        d.moved = true;
        let rr = r;
        if (e.shiftKey) { const m = Math.max(r.w, r.h); rr = { x: p.x < d.start.x ? d.start.x - m : d.start.x, y: p.y < d.start.y ? d.start.y - m : d.start.y, w: m, h: m }; }
        const prev = s.els[d.id];
        const el: El = d.what === 'shape'
          ? { ...makeShape(s.shapeKind, rr.x, rr.y, Math.max(rr.w, 4), Math.max(rr.h, 4)), id: d.id }
          : { ...makeFrame(rr.x, rr.y, Math.max(rr.w, 4), Math.max(rr.h, 4), frameCount() + 1), id: d.id };
        if (prev) { el.z = prev.z; if (el.type === 'frame' && prev.type === 'frame') el.title = prev.title; }
        live([el]);
        return;
      }
      case 'pen': {
        const last = d.pts.length - 2;
        if (Math.hypot(p.x - d.pts[last], p.y - d.pts[last + 1]) * s.camera.zoom < 2) return;
        d.pts.push(p.x, p.y);
        const xs = d.pts.filter((_, i) => i % 2 === 0), ys = d.pts.filter((_, i) => i % 2 === 1);
        const x = Math.min(...xs), y = Math.min(...ys);
        const el = s.els[d.id] as PenEl;
        if (!el) return;
        const points = d.pts.map((v, i) => (i % 2 === 0 ? v - x : v - y));
        set({ els: { ...s.els, [d.id]: { ...el, x, y, w: Math.max(...xs) - x || 1, h: Math.max(...ys) - y || 1, points } } });
        return;
      }
      case 'erase': {
        eraseAt(p, d);
        return;
      }
    }
  };

  function frameCount() {
    return Object.values(get().els).filter((e) => e.type === 'frame').length;
  }

  function doResize(d: Extract<Drag, { kind: 'resize' }>, p: Pt, shift: boolean, alt: boolean, noSnap: boolean) {
    const s = get();
    const b0 = d.box0;
    const h = d.handle;
    const ids = Object.keys(d.orig);
    const single = ids.length === 1 ? d.orig[ids[0]] : null;
    const corner = h.length === 2;
    const keepAspect = corner && (shift !== !!(single && (single.type === 'sticky' || single.type === 'image' || single.type === 'pen' || single.type === 'doc' || (single.type === 'text'))) || (!single && !shift));
    let x1 = b0.x, y1 = b0.y, x2 = b0.x + b0.w, y2 = b0.y + b0.h;
    if (h.includes('w')) x1 = p.x;
    if (h.includes('e')) x2 = p.x;
    if (h.includes('n')) y1 = p.y;
    if (h.includes('s')) y2 = p.y;
    if (alt) { // resize from center
      const cx = b0.x + b0.w / 2, cy = b0.y + b0.h / 2;
      if (h.includes('w')) x2 = 2 * cx - x1;
      if (h.includes('e')) x1 = 2 * cx - x2;
      if (h.includes('n')) y2 = 2 * cy - y1;
      if (h.includes('s')) y1 = 2 * cy - y2;
    }
    const min = 8;
    if (x2 - x1 < min) { if (h.includes('w')) x1 = x2 - min; else x2 = x1 + min; }
    if (y2 - y1 < min) { if (h.includes('n')) y1 = y2 - min; else y2 = y1 + min; }
    let box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    let gs: Guide[] = [];
    if (!noSnap && !keepAspect) {
      const fx = h.includes('w') ? [0] : h.includes('e') ? [1] : [];
      const fy = h.includes('n') ? [0] : h.includes('s') ? [1] : [];
      const sn = snapRect(box, d.others, 6 / s.camera.zoom, { x: fx, y: fy });
      if (h.includes('w')) { box.x += sn.dx; box.w -= sn.dx; } else if (h.includes('e')) box.w += sn.dx;
      if (h.includes('n')) { box.y += sn.dy; box.h -= sn.dy; } else if (h.includes('s')) box.h += sn.dy;
      gs = sn.guides;
    }
    if (keepAspect) {
      const sc = Math.max(box.w / b0.w, box.h / b0.h);
      const w = b0.w * sc, hh = b0.h * sc;
      box = {
        x: h.includes('w') ? b0.x + b0.w - w : alt ? b0.x + b0.w / 2 - w / 2 : b0.x,
        y: h.includes('n') ? b0.y + b0.h - hh : alt ? b0.y + b0.h / 2 - hh / 2 : b0.y,
        w, h: hh,
      };
    }
    const sx = box.w / b0.w, sy = box.h / b0.h;
    const changes: El[] = ids.map((id) => {
      const o = d.orig[id];
      const nx = box.x + (o.x - b0.x) * sx, ny = box.y + (o.y - b0.y) * sy;
      const nw = Math.max(4, o.w * sx), nh = Math.max(4, o.h * sy);
      switch (o.type) {
        case 'connector': {
          const mv = (end: End): End => (end.id && s.els[end.id] ? end : { ...end, x: box.x + (end.x - b0.x) * sx, y: box.y + (end.y - b0.y) * sy });
          return { ...o, start: mv(o.start), end: mv(o.end), waypoints: o.waypoints?.map((w) => ({ x: box.x + (w.x - b0.x) * sx, y: box.y + (w.y - b0.y) * sy })) };
        }
        case 'pen':
          return { ...o, x: nx, y: ny, w: nw, h: nh, points: o.points.map((v, i) => (i % 2 === 0 ? v * (nw / o.w) : v * (nh / o.h))) };
        case 'text': {
          if (single && !corner) {
            const w = Math.max(20, nw);
            return { ...o, x: nx, w, h: Math.max(o.fontSize * 1.3, measureText(o.text, o.fontSize, w, o.bold)) };
          }
          const fs = Math.max(4, Math.round(o.fontSize * sx * 10) / 10);
          return { ...o, x: nx, y: ny, w: nw, h: Math.max(fs * 1.3, measureText(o.text, fs, nw, o.bold)), fontSize: fs };
        }
        default:
          return { ...o, x: nx, y: ny, w: nw, h: nh } as El;
      }
    });
    live(changes);
    set({ guides: gs });
  }

  // ---------- pointer up ----------
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    const d = dragRef.current;
    if (!d) return;
    const s = get();
    setD(null);
    setConnectHover(null);
    set({ guides: [] });
    switch (d.kind) {
      case 'move':
        if (d.moved) commitFrom(d.before);
        else if (Object.values(d.before).every((v) => v === null)) {
          // alt-click without moving: drop the clones
          discard(d.ids);
        } else if (d.clicked && !d.mod && s.selected.length > 1) {
          select([d.clicked]);
        }
        return;
      case 'resize':
        commitFrom(d.before);
        return;
      case 'endpoint':
        commitFrom(d.before);
        return;
      case 'waypoint':
        if (d.moved) commitFrom(d.before);
        else if (d.added && d.before[d.id]) live([d.before[d.id]!]); // a click on "+" without a drag adds nothing
        return;
      case 'marquee':
        select(get().selected);
        return;
      case 'create': {
        const p = worldOf(e);
        if (!d.moved) {
          const el = d.what === 'shape' ? { ...makeShape(s.shapeKind, p.x, p.y), id: d.id } : { ...makeFrame(p.x - 500, p.y - 300, 1000, 600, frameCount() + 1), id: d.id };
          live([el]);
        }
        commitFrom(d.before);
        select([d.id]);
        set({ editingId: d.what === 'shape' ? d.id : null });
        return;
      }
      case 'pen': {
        const el = s.els[d.id];
        if (el) commitFrom({ [d.id]: null });
        return;
      }
      case 'erase': {
        if (d.hit.size) {
          // restore, then commit the deletion so it is undoable and synced
          const els = { ...get().els };
          for (const id of d.hit) els[id] = d.before[id]!;
          set({ els });
          commit(Object.fromEntries([...d.hit].map((id) => [id, null])));
        }
        return;
      }
      case 'connect': {
        const p = worldOf(e);
        if (!d.moved) {
          if (d.quick && d.fromId && d.fromSide) quickCreate(d.fromId, d.fromSide);
          return;
        }
        const draft = d.draft;
        if (d.quick && !draft.end.id && d.fromId) {
          // dropped on empty canvas: create a copy of the source there and connect to it
          const src = s.els[d.fromId];
          if (src && (src.type === 'shape' || src.type === 'sticky')) {
            const clone = { ...structuredClone(src), id: uid(), x: p.x - src.w / 2, y: p.y - src.h / 2, z: topZ(), text: '', locked: false } as El;
            const conn = { ...draft, z: topZ() + 1, end: { id: clone.id, side: 'auto' as const, x: p.x, y: p.y } };
            putEls([clone, conn], [clone.id]);
            set({ editingId: clone.id });
            return;
          }
        }
        if (!draft.start.id && !draft.end.id && Math.hypot(draft.start.x - draft.end.x, draft.start.y - draft.end.y) * s.camera.zoom < 8) return;
        putEls([{ ...draft, z: topZ() }], s.tool === 'connector' ? [] : [draft.id]);
        return;
      }
    }
  };

  function quickCreate(fromId: string, side: Side) {
    const s = get();
    const src = s.els[fromId];
    if (!src || src.type === 'connector') return;
    const gap = 100;
    const dir = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } }[side];
    let x = src.x + dir.x * (src.w + gap), y = src.y + dir.y * (src.h + gap);
    // step sideways while the spot is taken
    for (let i = 0; i < 8; i++) {
      const r = { x, y, w: src.w, h: src.h };
      const taken = Object.values(s.els).some((o) => o.type !== 'connector' && o.type !== 'frame' && o.type !== 'pen' && o.id !== fromId && intersects(r, rectOf(o)));
      if (!taken) break;
      if (dir.x) y += src.h + 40; else x += src.w + 40;
    }
    const base = src.type === 'shape' || src.type === 'sticky' ? src : makeShape('roundrect', 0, 0);
    const clone = { ...structuredClone(base), id: uid(), x, y, w: src.w, h: src.h, z: topZ(), locked: false, text: '' } as El;
    const opposite = { top: 'bottom', right: 'left', bottom: 'top', left: 'right' }[side] as Side;
    const conn = makeConnector({ id: fromId, side, x: 0, y: 0 }, { id: clone.id, side: opposite, x: 0, y: 0 }, s.connectorRoute);
    conn.z = topZ() + 1;
    putEls([clone, conn], [clone.id]);
    set({ editingId: hasText(clone) ? clone.id : null });
  }

  // ---------- double click ----------
  const onDoubleClick = (e: React.MouseEvent) => {
    const s = get();
    if (s.tool === 'pen' || s.tool === 'highlighter' || s.tool === 'eraser' || s.tool === 'hand') return;
    // Pointer capture sends dblclick to the <svg> itself, so look up what is under the pointer.
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const wpEl = under?.closest('[data-wp]') as SVGElement | null;
    if (wpEl && s.selected.length === 1) {
      const i = Number(wpEl.dataset.wp);
      updateEls([s.selected[0]], (c) => (c.type === 'connector' ? { waypoints: (c.waypoints ?? []).filter((_, k) => k !== i) } : null));
      return;
    }
    const t = under?.closest('[data-id],[data-frame-title]') as SVGElement | null;
    // on thin objects the resize handles cover the object: a handle means the selected object
    const onHandle = under?.closest('[data-handle]') && s.selected.length === 1 ? s.selected[0] : undefined;
    const id = t?.dataset.id || t?.dataset.frameTitle || onHandle;
    const p = worldOf(e);
    if (!id || !s.els[id]) {
      // double-click on empty canvas adds a sticky note (with a creation tool on, the first click already made one)
      if (s.tool !== 'select') return;
      const el = makeSticky(p.x, p.y, s.stickyColor);
      putEls([el], [el.id]);
      set({ editingId: el.id });
      return;
    }
    const el = s.els[id];
    if (el.locked) return;
    if (el.type === 'frame') {
      if (t?.dataset.frameTitle) { setFrameEdit(id); select([id]); return; }
    }
    if (el.type === 'embed') { select([id]); openEmbed(el); return; }
    if (el.type === 'doc') {
      // remember where on the page you double-clicked, to put the caret there
      const k = el.w / PAGE_W;
      select([id]);
      set({ docClick: { id, x: (p.x - el.x) / k, y: (p.y - el.y) / k }, editingId: id });
      return;
    }
    if (hasText(el) || el.type === 'connector') { select([id]); set({ editingId: id }); return; }
    // objects without their own text (frame body, image, drawing): put a text box where you clicked
    const tx = makeText(p.x - 20, p.y);
    tx.w = 200;
    putEls([tx], [tx.id]);
    set({ editingId: tx.id });
  };

  const onText = useCallback((id: string, text: string, h?: number) => {
    const el = get().els[id];
    set({ editingId: null });
    if (!el) return;
    if (el.type === 'connector') {
      if (el.label !== text) updateEls([id], () => ({ label: text }));
      return;
    }
    if (el.type === 'text' && !text.trim()) { removeEls([id]); return; }
    if (hasText(el) && (el.text !== text || (h && Math.abs(h - el.h) > 0.5))) {
      updateEls([id], () => (h ? { text, h } : { text }));
    }
  }, []);
  const noop = useCallback(() => {}, []);

  // ---------- render ----------
  const { w: vw, h: vh } = { w: window.innerWidth, h: window.innerHeight };
  const view = viewRect(camera);
  const sorted = useMemo(() => {
    const list = Object.values(els);
    return list.sort((a, b) => (a.type === 'frame' ? 0 : 1) - (b.type === 'frame' ? 0 : 1) || a.z - b.z);
  }, [els]);
  const margin = 200 / camera.zoom;
  const vis = { x: view.x - margin, y: view.y - margin, w: view.w + margin * 2, h: view.h + margin * 2 };

  const d = drag;
  const draft = d?.kind === 'connect' && d.moved ? d.draft : null;
  const selBox = selectionBox(selected, els);
  const single = selected.length === 1 ? els[selected[0]] : null;
  const showHandles = selBox && !(single?.type === 'connector') && !selected.some((id) => els[id]?.locked) && !(d && (d.kind === 'move' || d.kind === 'connect')) && !editingId;
  const showDots = single && (single.type === 'shape' || single.type === 'sticky' || single.type === 'image' || single.type === 'text' || single.type === 'doc' || single.type === 'embed') && !single.locked && !d && !editingId && tool === 'select';
  const sel = new Set(selected);

  const z = camera.zoom;
  const gridSize = GRID * z * (z < 0.25 ? 8 : z < 0.5 ? 4 : z < 1 ? 2 : 1) * (z > 2 ? 0.5 : 1);
  const ox = (-camera.x * z) % gridSize, oy = (-camera.y * z) % gridSize;
  const stroke = theme === 'dark' ? '#a58cf0' : '#633fc4';
  const connectTarget = connectHover ? els[connectHover] : null;

  const peerSel = Object.values(peers).flatMap((p) => (p.sel ?? []).map((id) => ({ id, color: p.color })));

  return (
    <>
      <svg
        ref={svgRef}
        className="canvas"
        onPointerDown={onPointerDown}
        onMouseDown={(e) => e.preventDefault()}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
        onPointerLeave={() => setHoverId(null)}
        onPointerOver={(e) => {
          const t = (e.target as Element).closest('[data-id]') as SVGElement | null;
          setHoverId(t?.dataset.id ?? null);
        }}
      >
        <defs>
          <pattern id="dots" width={gridSize} height={gridSize} patternUnits="userSpaceOnUse" x={ox} y={oy}>
            <circle cx={1} cy={1} r={1} fill="var(--dot)" />
          </pattern>
        </defs>
        {showGrid && <rect width="100%" height="100%" fill="url(#dots)" />}
        <g transform={`scale(${z}) translate(${-camera.x},${-camera.y})`}>
          {sorted.map((el) =>
            el.type === 'connector' || intersects(rectOf(el), vis) || el.id === editingId ? (
              <ElementView key={el.id} el={el} els={els} theme={theme} zoom={z} editing={editingId === el.id} onText={onText} onLiveHeight={noop} />
            ) : null,
          )}
          {draft && <ElementView el={draft} els={els} theme={theme} zoom={z} editing={false} onText={onText} onLiveHeight={noop} />}
        </g>

        {/* overlay in screen space */}
        <g>
          {peerSel.map(({ id, color: c }) => {
            const el = els[id];
            if (!el) return null;
            const b = boundsOf(el, els);
            const p = toScreen(b.x, b.y, camera);
            return <rect key={id + c} x={p.x - 3} y={p.y - 3} width={b.w * z + 6} height={b.h * z + 6} fill="none" stroke={c} strokeWidth={2} pointerEvents="none" />;
          })}
          {hoverId && !sel.has(hoverId) && els[hoverId] && tool === 'select' && !d && (() => {
            const el = els[hoverId];
            if (el.type === 'connector') {
              const g = connectorGeom(el, els);
              return <path d={g.d} transform={`scale(${z}) translate(${-camera.x},${-camera.y})`} fill="none" stroke={stroke} strokeOpacity={0.5} strokeWidth={(el.strokeWidth + 4) / z} pointerEvents="none" />;
            }
            const b = rectOf(el);
            const p = toScreen(b.x, b.y, camera);
            return <rect x={p.x} y={p.y} width={b.w * z} height={b.h * z} fill="none" stroke={stroke} strokeWidth={1.5} pointerEvents="none" />;
          })()}
          {selected.length > 1 && selected.map((id) => {
            const el = els[id];
            if (!el) return null;
            if (el.type === 'connector') {
              const g = connectorGeom(el, els);
              return <path key={id} d={g.d} transform={`scale(${z}) translate(${-camera.x},${-camera.y})`} fill="none" stroke={stroke} strokeOpacity={0.6} strokeWidth={(el.strokeWidth + 4) / z} pointerEvents="none" />;
            }
            const p = toScreen(el.x, el.y, camera);
            return <rect key={id} x={p.x} y={p.y} width={el.w * z} height={el.h * z} fill="none" stroke={stroke} strokeWidth={1} pointerEvents="none" />;
          })}
          {selBox && single?.type !== 'connector' && (() => {
            const p = toScreen(selBox.x, selBox.y, camera);
            const locked = selected.some((id) => els[id]?.locked);
            return (
              <rect x={p.x} y={p.y} width={selBox.w * z} height={selBox.h * z} fill="none" stroke={locked ? '#8d89a6' : stroke} strokeWidth={2} strokeDasharray={locked ? '5 4' : undefined} pointerEvents="none" />
            );
          })()}
          {showHandles && selBox && HANDLES.filter((h) => {
            if (single?.type === 'text') return h === 'e' || h === 'w' || h.length === 2;
            if (single?.type === 'doc') return h.length === 2;
            if (selBox.w * z < 40 && (h === 'n' || h === 's')) return false;
            if (selBox.h * z < 40 && (h === 'e' || h === 'w')) return false;
            return true;
          }).map((h) => {
            const hp = handlePos(h, selBox);
            const p = toScreen(hp.x, hp.y, camera);
            const side = h.length === 1;
            const W = side ? (h === 'n' || h === 's' ? 16 : 6) : 11, H = side ? (h === 'n' || h === 's' ? 6 : 16) : 11;
            return (
              <rect key={h} data-handle={h} x={p.x - W / 2} y={p.y - H / 2} width={W} height={H} rx={side ? 3 : 2.5}
                fill="var(--panel)" stroke={stroke} strokeWidth={1.5} style={{ cursor: CURSOR[h] }} />
            );
          })}
          {showDots && single && SIDES.map((sd) => {
            const a = anchorPoint(single, sd);
            const sp = toScreen(a.x, a.y, camera);
            const off = { top: [0, -22], right: [22, 0], bottom: [0, 22], left: [-22, 0] }[sd];
            return (
              <g key={sd} data-dot={sd} style={{ cursor: 'pointer' }} className="conn-dot">
                <circle cx={sp.x + off[0]} cy={sp.y + off[1]} r={11} fill="transparent" />
                <circle cx={sp.x + off[0]} cy={sp.y + off[1]} r={6} fill="var(--panel)" stroke={stroke} strokeWidth={1.5} />
                <path d={`M${sp.x + off[0] - 3},${sp.y + off[1]} h6 M${sp.x + off[0]},${sp.y + off[1] - 3} v6`} stroke={stroke} strokeWidth={1.5} />
              </g>
            );
          })}
          {single?.type === 'connector' && (!d || d.kind === 'waypoint') && (() => {
            const g = connectorGeom(single, els);
            return (
              <>
                <path d={g.d} transform={`scale(${z}) translate(${-camera.x},${-camera.y})`} fill="none" stroke={stroke} strokeOpacity={0.35} strokeWidth={(single.strokeWidth + 6) / z} pointerEvents="none" />
                {g.segMids.map((m, i) => {
                  const pt = toScreen(m.x, m.y, camera);
                  return (
                    <g key={'add' + i} data-addwp={i} className="wp-add" style={{ cursor: 'grab' }}>
                      <circle cx={pt.x} cy={pt.y} r={10} fill="transparent" />
                      <circle cx={pt.x} cy={pt.y} r={4.5} fill="var(--panel)" stroke={stroke} strokeWidth={1.5} />
                    </g>
                  );
                })}
                {(single.waypoints ?? []).map((w, i) => {
                  const pt = toScreen(w.x, w.y, camera);
                  return <circle key={'wp' + i} data-wp={i} cx={pt.x} cy={pt.y} r={6} fill={stroke} stroke="var(--panel)" strokeWidth={2} style={{ cursor: 'move' }}><title>Drag to bend · double-click to remove</title></circle>;
                })}
                {(['start', 'end'] as const).map((w) => {
                  const pt = toScreen(g[w].x, g[w].y, camera);
                  const attached = !!single[w].id && !!els[single[w].id!];
                  return <circle key={w} data-end={w} cx={pt.x} cy={pt.y} r={7} fill={attached ? stroke : 'var(--panel)'} stroke={stroke} strokeWidth={2} style={{ cursor: 'move' }} />;
                })}
              </>
            );
          })()}
          {(connectTarget || (tool === 'connector' && connectHover)) && connectTarget && connectTarget.type !== 'connector' && (
            <g pointerEvents="none">
              {(() => { const p = toScreen(connectTarget.x, connectTarget.y, camera); return <rect x={p.x - 2} y={p.y - 2} width={connectTarget.w * z + 4} height={connectTarget.h * z + 4} fill="none" stroke={stroke} strokeWidth={2} strokeOpacity={0.5} rx={4} />; })()}
              {SIDES.map((sd) => {
                const a = toScreen(anchorPoint(connectTarget, sd).x, anchorPoint(connectTarget, sd).y, camera);
                return <circle key={sd} cx={a.x} cy={a.y} r={5} fill="var(--panel)" stroke={stroke} strokeWidth={2} />;
              })}
            </g>
          )}
          {guides.map((g, i) => {
            const a = toScreen(g.x1, g.y1, camera), b = toScreen(g.x2, g.y2, camera);
            return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--guide)" strokeWidth={1} strokeDasharray="4 3" pointerEvents="none" />;
          })}
          {d?.kind === 'marquee' && (() => {
            const r = normRect(toScreen(d.start.x, d.start.y, camera), toScreen(d.cur.x, d.cur.y, camera));
            return <rect x={r.x} y={r.y} width={r.w} height={r.h} fill={stroke} fillOpacity={0.08} stroke={stroke} strokeWidth={1} pointerEvents="none" />;
          })()}
        </g>
      </svg>

      <EmbedLayer />

      {frameEdit && els[frameEdit] && els[frameEdit].type === 'frame' && (() => {
        const f = els[frameEdit] as Extract<El, { type: 'frame' }>;
        const p = toScreen(f.x, f.y, camera);
        return (
          <input
            autoFocus
            defaultValue={f.title}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur(); }}
            onBlur={(e) => { const v = e.target.value.trim() || f.title; if (v !== f.title) updateEls([f.id], () => ({ title: v })); setFrameEdit(null); }}
            style={{ position: 'absolute', left: p.x, top: p.y - 30, height: 24, fontSize: 14, padding: '0 6px', border: `1.5px solid ${stroke}`, borderRadius: 4, outline: 'none', background: 'var(--panel)', zIndex: 20, width: 220 }}
          />
        );
      })()}

      {Object.values(peers).map((p) =>
        p.cursor ? (() => {
          const sp = toScreen(p.cursor.x, p.cursor.y, camera);
          if (sp.x < -20 || sp.y < -20 || sp.x > vw + 20 || sp.y > vh + 20) return null;
          return (
            <div key={p.id} className="cursor" style={{ transform: `translate(${sp.x}px, ${sp.y}px)` }}>
              <svg width="18" height="20" viewBox="0 0 18 20"><path d="M1 1l6.5 17 2.5-7 7-2.5z" fill={p.color} stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" /></svg>
              <span className="tag" style={{ background: p.color }}>{p.name.split(' ')[0]}</span>
            </div>
          );
        })() : null,
      )}
    </>
  );
}

export { color };
