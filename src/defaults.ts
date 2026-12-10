import type { ConnectorEl, DocEl, El, End, FrameEl, ShapeEl, ShapeKind, StickyEl, TextEl } from './types';
import { topZ, bottomZ, uid } from './store';

// Theme-aware color tokens: 'ink' is the main text/line color, 'paper' the shape fill.
export function color(c: string | undefined, theme: 'light' | 'dark'): string {
  if (!c) return 'none';
  if (c === 'ink') return theme === 'dark' ? '#ecebf3' : '#1d1640';
  if (c === 'paper') return theme === 'dark' ? '#2a2636' : '#ffffff';
  if (c === 'transparent') return 'transparent';
  return c;
}

export const STICKY_COLORS = [
  '#E4DBFB', '#C9B8F5', '#FFF389', '#FFD8A8', '#FFB8C6', '#F5C2F0',
  '#C3F0CA', '#B8F0E6', '#BDE0FF', '#D7DCE6', '#FFFFFF', '#F4E6CF',
];

export const PALETTE = [
  'ink', '#5d587a', '#a19dba', '#ffffff', 'paper', 'transparent',
  '#633fc4', '#a58cf0', '#3E63DD', '#0090FF', '#12A594', '#30A46C',
  '#FFB224', '#F76B15', '#E5484D', '#D6409F', '#E4DBFB', '#FFF389',
  '#C3F0CA', '#BDE0FF', '#FFD8A8', '#FFB8C6', '#D7DCE6', '#1d1640',
];

export const SHAPES: { kind: ShapeKind; label: string }[] = [
  { kind: 'rect', label: 'Rectangle' },
  { kind: 'roundrect', label: 'Rounded rectangle' },
  { kind: 'ellipse', label: 'Circle' },
  { kind: 'diamond', label: 'Decision' },
  { kind: 'triangle', label: 'Triangle' },
  { kind: 'parallelogram', label: 'Input / output' },
  { kind: 'hexagon', label: 'Preparation' },
  { kind: 'pill', label: 'Start / end' },
  { kind: 'cylinder', label: 'Database' },
  { kind: 'document', label: 'Document' },
  { kind: 'star', label: 'Star' },
  { kind: 'arrowRight', label: 'Block arrow' },
];

export function makeSticky(x: number, y: number, colorHex: string): StickyEl {
  return {
    id: uid(), type: 'sticky', x: x - 100, y: y - 100, w: 200, h: 200, z: topZ(),
    color: colorHex, text: '', fontSize: 0, textColor: '#1d1640', align: 'center', valign: 'middle',
  };
}

export function makeShape(kind: ShapeKind, x: number, y: number, w = 0, h = 0): ShapeEl {
  const dw = kind === 'ellipse' || kind === 'star' || kind === 'triangle' ? 140 : kind === 'diamond' ? 160 : kind === 'cylinder' ? 120 : 180;
  const dh = kind === 'ellipse' || kind === 'star' || kind === 'triangle' ? 140 : kind === 'diamond' ? 120 : kind === 'cylinder' ? 140 : 100;
  const ww = w || dw, hh = h || dh;
  return {
    id: uid(), type: 'shape', shape: kind, x: w ? x : x - ww / 2, y: h ? y : y - hh / 2, w: ww, h: hh, z: topZ(),
    fill: 'paper', stroke: 'ink', strokeWidth: 2, strokeStyle: 'solid',
    text: '', fontSize: 16, textColor: 'ink', align: 'center', valign: 'middle',
  };
}

export function makeText(x: number, y: number): TextEl {
  return {
    id: uid(), type: 'text', x, y: y - 14, w: 240, h: 30, z: topZ(), fill: 'transparent',
    text: '', fontSize: 20, textColor: 'ink', align: 'left', valign: 'top',
  };
}

// A4 page, shown at half size; double-click it to write
export function makeDoc(x: number, y: number): DocEl {
  const w = 397, h = 561.5;
  return { id: uid(), type: 'doc', x: x - w / 2, y: y - 40, w, h, z: topZ(), html: '', fill: '#ffffff' };
}

export function makeFrame(x: number, y: number, w: number, h: number, n: number): FrameEl {
  return { id: uid(), type: 'frame', x, y, w, h, z: bottomZ(), title: `Frame ${n}`, fill: 'paper' };
}

export function makeConnector(start: End, end: End, route: ConnectorEl['route']): ConnectorEl {
  return {
    id: uid(), type: 'connector', x: 0, y: 0, w: 0, h: 0, z: topZ(), start, end, route,
    stroke: 'ink', strokeWidth: 2, strokeStyle: 'solid', startCap: 'none', endCap: 'arrow', label: '',
  };
}

export function hasText(e: El): e is StickyEl | ShapeEl | TextEl {
  return e.type === 'sticky' || e.type === 'shape' || e.type === 'text';
}

// ---------- text measurement ----------
let measurer: HTMLDivElement | null = null;
function getMeasurer() {
  if (!measurer) {
    measurer = document.createElement('div');
    measurer.style.cssText = 'position:absolute;left:-99999px;top:0;visibility:hidden;white-space:pre-wrap;word-break:normal;overflow-wrap:normal;line-height:1.3;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif';
    document.body.appendChild(measurer);
  }
  return measurer;
}
const fitCache = new Map<string, number>();
export function fitFont(text: string, w: number, h: number, bold?: boolean, max = 64, min = 6): number {
  const key = `${text}|${Math.round(w)}|${Math.round(h)}|${bold ? 1 : 0}|${max}`;
  const hit = fitCache.get(key);
  if (hit) return hit;
  const m = getMeasurer();
  m.style.width = w + 'px';
  m.style.fontWeight = bold ? '700' : '400';
  m.textContent = (text || 'M') + '​';
  let lo = min, hi = max;
  while (hi - lo > 0.5) {
    const mid = (lo + hi) / 2;
    m.style.fontSize = mid + 'px';
    if (m.scrollHeight <= h && m.scrollWidth <= w + 1) lo = mid; else hi = mid;
  }
  const r = Math.floor(lo * 2) / 2;
  if (fitCache.size > 4000) fitCache.clear();
  fitCache.set(key, r);
  return r;
}
// Words never break across lines: when the longest word is wider than the box, the font gets smaller.
const FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif';
let ctx2d: CanvasRenderingContext2D | null = null;
const wordCache = new Map<string, number>();
export function wordFitFont(text: string, width: number, fontSize: number, bold?: boolean): number {
  if (!text || width <= 0) return fontSize;
  const key = `${text}|${Math.round(width)}|${fontSize}|${bold ? 1 : 0}`;
  const hit = wordCache.get(key);
  if (hit) return hit;
  if (!ctx2d) ctx2d = document.createElement('canvas').getContext('2d');
  let r = fontSize;
  if (ctx2d) {
    ctx2d.font = `${bold ? 700 : 400} ${fontSize}px ${FONT}`;
    let widest = 0;
    for (const w of text.split(/\s+/)) if (w) widest = Math.max(widest, ctx2d.measureText(w).width);
    if (widest > width) r = Math.max(4, Math.floor((fontSize * width / widest) * 0.97 * 2) / 2);
  }
  if (wordCache.size > 4000) wordCache.clear();
  wordCache.set(key, r);
  return r;
}

export function measureText(text: string, fontSize: number, width: number, bold?: boolean): number {
  const m = getMeasurer();
  m.style.width = width + 'px';
  m.style.fontWeight = bold ? '700' : '400';
  m.style.fontSize = wordFitFont(text, width, fontSize, bold) + 'px';
  m.textContent = (text || 'M') + '​';
  return m.scrollHeight;
}
