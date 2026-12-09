import type { ConnectorEl, El, End, Pt, Rect, ShapeKind, Side } from './types';

export const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];
const DIR: Record<Side, Pt> = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };

export function rectOf(el: El): Rect {
  return { x: el.x, y: el.y, w: el.w, h: el.h };
}

export function unionRects(rs: Rect[]): Rect | null {
  if (!rs.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const r of rs) {
    x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.w); y2 = Math.max(y2, r.y + r.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function intersects(a: Rect, b: Rect) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
export function contains(outer: Rect, inner: Rect) {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}
export function normRect(a: Pt, b: Pt): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

export function anchorPoint(el: El, side: Side): Pt {
  const { x, y, w, h } = el;
  if (el.type === 'shape' && el.shape === 'triangle') {
    if (side === 'left') return { x: x + w / 4, y: y + h / 2 };
    if (side === 'right') return { x: x + (3 * w) / 4, y: y + h / 2 };
  }
  if (el.type === 'shape' && el.shape === 'parallelogram') {
    if (side === 'left') return { x: x + w * 0.1, y: y + h / 2 };
    if (side === 'right') return { x: x + w * 0.9, y: y + h / 2 };
  }
  switch (side) {
    case 'top': return { x: x + w / 2, y };
    case 'bottom': return { x: x + w / 2, y: y + h };
    case 'left': return { x, y: y + h / 2 };
    case 'right': return { x: x + w, y: y + h / 2 };
  }
}

export function center(r: Rect): Pt {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

function autoSide(r: Rect, toward: Pt): Side {
  const c = center(r);
  const dx = (toward.x - c.x) / Math.max(r.w, 1);
  const dy = (toward.y - c.y) / Math.max(r.h, 1);
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'bottom' : 'top';
}

export function nearestSide(el: El, p: Pt): Side {
  let best: Side = 'top', bd = Infinity;
  for (const s of SIDES) {
    const a = anchorPoint(el, s);
    const d = Math.hypot(a.x - p.x, a.y - p.y);
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}

interface Resolved { p: Pt; dir: Pt; el?: El }

function endTarget(end: End, els: Record<string, El>): El | undefined {
  if (!end.id) return undefined;
  const t = els[end.id];
  return t && t.type !== 'connector' ? t : undefined;
}

function roughPoint(end: End, els: Record<string, El>): Pt {
  const t = endTarget(end, els);
  return t ? center(t) : { x: end.x, y: end.y };
}

function resolveEnd(end: End, other: End, els: Record<string, El>): Resolved {
  const t = endTarget(end, els);
  const otherP = roughPoint(other, els);
  if (t) {
    const side = !end.side || end.side === 'auto' ? autoSide(t, otherP) : end.side;
    return { p: anchorPoint(t, side), dir: DIR[side], el: t };
  }
  const p = { x: end.x, y: end.y };
  const dx = otherP.x - p.x, dy = otherP.y - p.y;
  const dir = Math.abs(dx) > Math.abs(dy) ? { x: Math.sign(dx) || 1, y: 0 } : { x: 0, y: Math.sign(dy) || 1 };
  return { p, dir };
}

export interface ConnGeom {
  d: string;
  points: Pt[]; // polyline (for straight/elbow) or [p1,c1,c2,p2] (curved)
  start: Pt;
  end: Pt;
  startAngle: number; // direction pointing out of the line at the start
  endAngle: number;
  mid: Pt;
  bounds: Rect;
}

const STUB = 24;

function elbowPoints(a: Resolved, b: Resolved): Pt[] {
  const p1 = a.p, p2 = b.p;
  const s = { x: p1.x + a.dir.x * STUB, y: p1.y + a.dir.y * STUB };
  const e = { x: p2.x + b.dir.x * STUB, y: p2.y + b.dir.y * STUB };
  const aH = a.dir.x !== 0, bH = b.dir.x !== 0;
  let mid: Pt[] = [];
  if (aH && bH) {
    const forward = (e.x - s.x) * a.dir.x >= 0 && a.dir.x === -b.dir.x;
    if (forward || a.dir.x !== -b.dir.x) {
      let mx = (s.x + e.x) / 2;
      if (a.dir.x === b.dir.x) mx = a.dir.x > 0 ? Math.max(s.x, e.x) : Math.min(s.x, e.x);
      mid = [{ x: mx, y: s.y }, { x: mx, y: e.y }];
    } else {
      const my = (s.y + e.y) / 2;
      mid = [{ x: s.x, y: my }, { x: e.x, y: my }];
    }
  } else if (!aH && !bH) {
    const forward = (e.y - s.y) * a.dir.y >= 0 && a.dir.y === -b.dir.y;
    if (forward || a.dir.y !== -b.dir.y) {
      let my = (s.y + e.y) / 2;
      if (a.dir.y === b.dir.y) my = a.dir.y > 0 ? Math.max(s.y, e.y) : Math.min(s.y, e.y);
      mid = [{ x: s.x, y: my }, { x: e.x, y: my }];
    } else {
      const mx = (s.x + e.x) / 2;
      mid = [{ x: mx, y: s.y }, { x: mx, y: e.y }];
    }
  } else if (aH) {
    // horizontal out of a, vertical into b
    const c = { x: e.x, y: s.y };
    const okA = (c.x - s.x) * a.dir.x >= 0;
    const okB = (c.y - e.y) * b.dir.y >= 0;
    mid = okA && okB ? [c] : [{ x: s.x, y: e.y }];
  } else {
    const c = { x: s.x, y: e.y };
    const okA = (c.y - s.y) * a.dir.y >= 0;
    const okB = (c.x - e.x) * b.dir.x >= 0;
    mid = okA && okB ? [c] : [{ x: e.x, y: s.y }];
  }
  return simplify([p1, s, ...mid, e, p2]);
}

function simplify(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) continue;
    out.push(p);
  }
  // drop collinear middle points
  let i = 1;
  while (i < out.length - 1) {
    const a = out[i - 1], b = out[i], c = out[i + 1];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
    if (Math.abs(cross) < 0.5 && dot >= 0) out.splice(i, 1);
    else i++;
  }
  return out;
}

function roundedPath(pts: Pt[], r: number): string {
  if (pts.length < 3) return pts.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ');
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const l1 = Math.hypot(b.x - a.x, b.y - a.y), l2 = Math.hypot(c.x - b.x, c.y - b.y);
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const p = { x: b.x - ((b.x - a.x) / l1) * rr, y: b.y - ((b.y - a.y) / l1) * rr };
    const q = { x: b.x + ((c.x - b.x) / l2) * rr, y: b.y + ((c.y - b.y) / l2) * rr };
    d += ` L${p.x},${p.y} Q${b.x},${b.y} ${q.x},${q.y}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L${last.x},${last.y}`;
}

function polyMid(pts: Pt[]): Pt {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  let half = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (half <= l && l > 0) {
      const t = half / l;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
    }
    half -= l;
  }
  return pts[0];
}

export function connectorGeom(c: ConnectorEl, els: Record<string, El>): ConnGeom {
  const a = resolveEnd(c.start, c.end, els);
  const b = resolveEnd(c.end, c.start, els);
  let d: string, points: Pt[], startAngle: number, endAngle: number, mid: Pt;
  if (c.route === 'curved') {
    const dist = Math.hypot(b.p.x - a.p.x, b.p.y - a.p.y);
    const k = Math.max(30, Math.min(dist * 0.45, 260));
    const c1 = { x: a.p.x + a.dir.x * k, y: a.p.y + a.dir.y * k };
    const c2 = { x: b.p.x + b.dir.x * k, y: b.p.y + b.dir.y * k };
    points = [a.p, c1, c2, b.p];
    d = `M${a.p.x},${a.p.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${b.p.x},${b.p.y}`;
    startAngle = Math.atan2(a.p.y - c1.y, a.p.x - c1.x);
    endAngle = Math.atan2(b.p.y - c2.y, b.p.x - c2.x);
    const t = 0.5, mt = 1 - t;
    mid = {
      x: mt ** 3 * a.p.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t ** 3 * b.p.x,
      y: mt ** 3 * a.p.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t ** 3 * b.p.y,
    };
  } else {
    points = c.route === 'elbow' ? elbowPoints(a, b) : [a.p, b.p];
    d = c.route === 'elbow' ? roundedPath(points, 10) : `M${a.p.x},${a.p.y} L${b.p.x},${b.p.y}`;
    const p0 = points[0], p1 = points[1] ?? points[0];
    const q0 = points[points.length - 1], q1 = points[points.length - 2] ?? q0;
    startAngle = Math.atan2(p0.y - p1.y, p0.x - p1.x);
    endAngle = Math.atan2(q0.y - q1.y, q0.x - q1.x);
    mid = polyMid(points);
  }
  const bounds = unionRects(points.map((p) => ({ x: p.x, y: p.y, w: 0, h: 0 })))!;
  return { d, points, start: a.p, end: b.p, startAngle, endAngle, mid, bounds };
}

export function boundsOf(el: El, els: Record<string, El>): Rect {
  if (el.type === 'connector') return connectorGeom(el, els).bounds;
  return rectOf(el);
}

// ---------- snapping ----------
export interface Guide { x1: number; y1: number; x2: number; y2: number }

export function snapRect(moving: Rect, others: Rect[], thr: number, axes: { x?: number[]; y?: number[] } = {}) {
  // axes: which lines of the moving rect may snap (fractions 0, .5, 1); default all
  const fx = axes.x ?? [0, 0.5, 1];
  const fy = axes.y ?? [0, 0.5, 1];
  let bestX: { d: number; v: number } | null = null;
  let bestY: { d: number; v: number } | null = null;
  for (const o of others) {
    const ox = [o.x, o.x + o.w / 2, o.x + o.w];
    const oy = [o.y, o.y + o.h / 2, o.y + o.h];
    for (const f of fx) {
      const mv = moving.x + moving.w * f;
      for (const v of ox) {
        const d = v - mv;
        if (Math.abs(d) <= thr && (!bestX || Math.abs(d) < Math.abs(bestX.d))) bestX = { d, v };
      }
    }
    for (const f of fy) {
      const mv = moving.y + moving.h * f;
      for (const v of oy) {
        const d = v - mv;
        if (Math.abs(d) <= thr && (!bestY || Math.abs(d) < Math.abs(bestY.d))) bestY = { d, v };
      }
    }
  }
  const dx = bestX?.d ?? 0;
  const dy = bestY?.d ?? 0;
  const m = { x: moving.x + dx, y: moving.y + dy, w: moving.w, h: moving.h };
  const guides: Guide[] = [];
  if (bestX) {
    const xs = [m.x, m.x + m.w / 2, m.x + m.w];
    for (const x of xs) {
      if (Math.abs(x - bestX.v) > 0.5) continue;
      let y1 = m.y, y2 = m.y + m.h;
      for (const o of others) {
        if ([o.x, o.x + o.w / 2, o.x + o.w].some((v) => Math.abs(v - x) < 0.5)) {
          y1 = Math.min(y1, o.y); y2 = Math.max(y2, o.y + o.h);
        }
      }
      guides.push({ x1: x, y1, x2: x, y2 });
    }
  }
  if (bestY) {
    const ys = [m.y, m.y + m.h / 2, m.y + m.h];
    for (const y of ys) {
      if (Math.abs(y - bestY.v) > 0.5) continue;
      let x1 = m.x, x2 = m.x + m.w;
      for (const o of others) {
        if ([o.y, o.y + o.h / 2, o.y + o.h].some((v) => Math.abs(v - y) < 0.5)) {
          x1 = Math.min(x1, o.x); x2 = Math.max(x2, o.x + o.w);
        }
      }
      guides.push({ x1, y1: y, x2, y2: y });
    }
  }
  return { dx, dy, guides, snappedX: !!bestX, snappedY: !!bestY };
}

// ---------- shapes ----------
export function shapePath(kind: ShapeKind, w: number, h: number): string {
  switch (kind) {
    case 'rect': return `M0,0 H${w} V${h} H0 Z`;
    case 'roundrect': {
      const r = Math.min(16, w / 4, h / 4);
      return `M${r},0 H${w - r} Q${w},0 ${w},${r} V${h - r} Q${w},${h} ${w - r},${h} H${r} Q0,${h} 0,${h - r} V${r} Q0,0 ${r},0 Z`;
    }
    case 'pill': {
      const r = Math.min(w, h) / 2;
      return `M${r},0 H${w - r} A${r},${r} 0 0 1 ${w - r},${h} H${r} A${r},${r} 0 0 1 ${r},0 Z`;
    }
    case 'ellipse': return `M${w / 2},0 A${w / 2},${h / 2} 0 1 1 ${w / 2},${h} A${w / 2},${h / 2} 0 1 1 ${w / 2},0 Z`;
    case 'diamond': return `M${w / 2},0 L${w},${h / 2} L${w / 2},${h} L0,${h / 2} Z`;
    case 'triangle': return `M${w / 2},0 L${w},${h} L0,${h} Z`;
    case 'parallelogram': return `M${w * 0.2},0 H${w} L${w * 0.8},${h} H0 Z`;
    case 'hexagon': return `M${w * 0.22},0 H${w * 0.78} L${w},${h / 2} L${w * 0.78},${h} H${w * 0.22} L0,${h / 2} Z`;
    case 'star': {
      const pts: string[] = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const r = i % 2 ? 0.4 : 1;
        pts.push(`${w / 2 + Math.cos(a) * (w / 2) * r},${h * 0.53 + Math.sin(a) * (h * 0.53) * r}`);
      }
      return `M${pts.join(' L')} Z`;
    }
    case 'cylinder': {
      const ry = Math.min(h * 0.15, 30);
      return `M0,${ry} A${w / 2},${ry} 0 0 1 ${w},${ry} V${h - ry} A${w / 2},${ry} 0 0 1 0,${h - ry} Z M0,${ry} A${w / 2},${ry} 0 0 0 ${w},${ry}`;
    }
    case 'document': {
      const wave = Math.min(h * 0.12, 22);
      return `M0,0 H${w} V${h - wave} C${w * 0.75},${h - wave * 2.6} ${w * 0.5},${h + wave * 0.8} 0,${h - wave * 0.6} Z`;
    }
    case 'arrowRight': {
      const head = Math.min(w * 0.4, h * 0.8);
      return `M0,${h * 0.25} H${w - head} V0 L${w},${h / 2} L${w - head},${h} V${h * 0.75} H0 Z`;
    }
  }
}

// inner text box of a shape (relative)
export function textInset(kind: ShapeKind, w: number, h: number): Rect {
  switch (kind) {
    case 'diamond': return { x: w * 0.22, y: h * 0.22, w: w * 0.56, h: h * 0.56 };
    case 'ellipse': return { x: w * 0.15, y: h * 0.15, w: w * 0.7, h: h * 0.7 };
    case 'triangle': return { x: w * 0.25, y: h * 0.45, w: w * 0.5, h: h * 0.5 };
    case 'star': return { x: w * 0.3, y: h * 0.35, w: w * 0.4, h: h * 0.4 };
    case 'parallelogram': return { x: w * 0.2, y: 6, w: w * 0.6, h: h - 12 };
    case 'hexagon': return { x: w * 0.2, y: 6, w: w * 0.6, h: h - 12 };
    case 'cylinder': { const ry = Math.min(h * 0.15, 30); return { x: 10, y: ry * 2, w: w - 20, h: h - ry * 3 }; }
    case 'arrowRight': return { x: 8, y: h * 0.25, w: w * 0.7, h: h * 0.5 };
    default: return { x: 10, y: 8, w: w - 20, h: h - 16 };
  }
}

export function penPath(pts: number[]): string {
  if (pts.length < 4) return pts.length >= 2 ? `M${pts[0]},${pts[1]} l0.01,0` : '';
  let d = `M${pts[0]},${pts[1]}`;
  for (let i = 2; i < pts.length - 2; i += 2) {
    const mx = (pts[i] + pts[i + 2]) / 2, my = (pts[i + 1] + pts[i + 3]) / 2;
    d += ` Q${pts[i]},${pts[i + 1]} ${mx},${my}`;
  }
  d += ` L${pts[pts.length - 2]},${pts[pts.length - 1]}`;
  return d;
}

export function distToSegment(p: Pt, a: Pt, b: Pt) {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  if (!l2) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * (b.x - a.x)), p.y - (a.y + t * (b.y - a.y)));
}
