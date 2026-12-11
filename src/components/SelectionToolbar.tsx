import { useEffect, useRef, useState } from 'react';
import { openEmbed } from './EmbedView';
import {
  Bold, Italic, Underline, Strikethrough, AlignLeft, AlignCenter, AlignRight, Lock, Unlock, Copy, Trash2,
  BringToFront, SendToBack, AlignStartVertical, AlignCenterVertical, AlignEndVertical, AlignStartHorizontal,
  AlignCenterHorizontal, AlignEndHorizontal, AlignHorizontalSpaceAround, AlignVerticalSpaceAround, LayoutGrid,
  MoveUpRight, CornerDownRight, Waves, ArrowLeftRight, MoreHorizontal, AlignVerticalJustifyStart, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, Eraser, Play, ExternalLink,
} from 'lucide-react';
import { useStore, get, updateEls, removeEls } from '../store';
import type { Cap, El, StrokeStyle } from '../types';
import { boundsOf, unionRects } from '../geometry';
import { PALETTE, SHAPES, STICKY_COLORS, color, hasText, measureText } from '../defaults';
import { align, bringToFront, distribute, duplicateSelection, sendToBack, tidyGrid, toggleLock, toScreen } from '../actions';
import { ShapeIcon } from './Toolbar';
import { CapView } from './ElementView';

type Pop = null | 'fill' | 'stroke' | 'text' | 'size' | 'shape' | 'align' | 'startCap' | 'endCap' | 'line' | 'more';

function Swatches({ colors, value, onPick, cols = 6 }: { colors: string[]; value?: string; onPick: (c: string) => void; cols?: number }) {
  const theme = useStore((s) => s.theme);
  return (
    <div className="grid" style={{ gridTemplateColumns: `repeat(${cols}, 28px)`, gap: 6 }}>
      {colors.map((c) => (
        <button
          key={c}
          className={`swatch round ${value === c ? 'active' : ''} ${c === 'transparent' ? 'none' : ''}`}
          title={c === 'ink' ? 'Ink (follows theme)' : c === 'paper' ? 'Paper (follows theme)' : c}
          style={{ background: color(c, theme) }}
          onClick={() => onPick(c)}
        />
      ))}
    </div>
  );
}

const SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 64, 80, 96, 144];
const CAPS: Cap[] = ['none', 'arrow', 'triangle', 'circle', 'diamond'];

function CapIcon({ cap, flip }: { cap: Cap; flip?: boolean }) {
  return (
    <svg width="34" height="18" viewBox="0 0 34 18" style={{ transform: flip ? 'scaleX(-1)' : undefined }}>
      <line x1="3" y1="9" x2="28" y2="9" stroke="currentColor" strokeWidth="2" />
      <CapView cap={cap} tip={{ x: 30, y: 9 }} angle={0} sw={2} stroke="currentColor" />
    </svg>
  );
}

export function SelectionToolbar() {
  const selected = useStore((s) => s.selected);
  const els = useStore((s) => s.els);
  const camera = useStore((s) => s.camera);
  const editingId = useStore((s) => s.editingId);
  const theme = useStore((s) => s.theme);
  const [pop, setPop] = useState<Pop>(null);
  const ref = useRef<HTMLDivElement>(null);

  const openId = useStore((s) => s.openEmbed);
  useEffect(() => { setPop(null); }, [selected.join()]);
  useEffect(() => {
    const h = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setPop(null); };
    window.addEventListener('pointerdown', h, true);
    return () => window.removeEventListener('pointerdown', h, true);
  }, []);

  const items = selected.map((id) => els[id]).filter(Boolean) as El[];
  if (!items.length) return null;
  if (editingId && els[editingId]?.type === 'doc') return null;
  if (openId && selected.includes(openId)) return null; // the live web page has its own bar
  const box = unionRects(items.map((e) => boundsOf(e, els)))!;
  const top = toScreen(box.x + box.w / 2, box.y, camera);
  const bottom = toScreen(box.x, box.y + box.h, camera);
  const placeBelow = top.y < 120;
  const pos = { left: Math.max(260, Math.min(window.innerWidth - 260, top.x)), top: placeBelow ? Math.min(bottom.y + 60, window.innerHeight - 70) : top.y - 16 };

  const locked = items.every((e) => e.locked);
  const types = new Set(items.map((e) => e.type));
  const one = items.length === 1 ? items[0] : null;
  const first = items[0];
  const ids = items.map((e) => e.id);
  const textEls = items.filter(hasText);
  const shapes = items.filter((e) => e.type === 'shape');
  const stickies = items.filter((e) => e.type === 'sticky');
  const conns = items.filter((e) => e.type === 'connector');
  const pens = items.filter((e) => e.type === 'pen');
  const frames = items.filter((e) => e.type === 'frame');
  const multi = items.filter((e) => e.type !== 'connector').length > 1;

  const patch = (pred: (e: El) => boolean, p: Partial<El> | ((e: El) => Partial<El>)) =>
    updateEls(ids.filter((id) => pred(get().els[id]) && !get().els[id].locked), (e) => (typeof p === 'function' ? p(e) : p));
  const patchText = (p: Record<string, unknown>) =>
    patch(hasText, (e) => {
      const n = { ...e, ...p } as El;
      if (n.type === 'text') return { ...p, h: Math.max(n.fontSize * 1.3, measureText(n.text, n.fontSize, n.w, n.bold)) } as Partial<El>;
      return p as Partial<El>;
    });

  const toggle = (p: Pop) => setPop(pop === p ? null : p);
  const ft = textEls[0];

  return (
    <div ref={ref} className="panel seltoolbar" style={{ ...pos, transform: placeBelow ? 'translate(-50%, 0)' : undefined }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      {locked ? (
        <button className="icon-btn" title="Unlock (⌘L)" onClick={toggleLock}><Unlock size={18} /></button>
      ) : (
        <>
          {one?.type === 'embed' && (
            <>
              {one.status !== 'no' && <button className="icon-btn" title="Open the page here (Enter)" onClick={() => openEmbed(one)}><Play size={18} /></button>}
              <button className="icon-btn" title="Open in a new tab" onClick={() => window.open(one.url, '_blank', 'noopener,noreferrer')}><ExternalLink size={18} /></button>
            </>
          )}
          {shapes.length > 0 && types.size === 1 && (
            <button className="icon-btn" title="Shape" onClick={() => toggle('shape')}><ShapeIcon kind={(shapes[0] as Extract<El, { type: 'shape' }>).shape} size={18} /></button>
          )}
          {stickies.length > 0 && (
            <button className="icon-btn" title="Color" onClick={() => toggle('fill')}>
              <span className="color-dot" style={{ background: (stickies[0] as Extract<El, { type: 'sticky' }>).color, borderRadius: 4 }} />
            </button>
          )}
          {(shapes.length > 0 || frames.length > 0 || types.has('text')) && stickies.length === 0 && (
            <button className="icon-btn" title="Fill color" onClick={() => toggle('fill')}>
              <span className={`color-dot ${'fill' in first && first.fill === 'transparent' ? 'swatch none' : ''}`} style={{ background: color(('fill' in first && first.fill) || 'paper', theme) }} />
            </button>
          )}
          {(shapes.length > 0 || conns.length > 0 || pens.length > 0) && (
            <button className="icon-btn" title="Line" onClick={() => toggle('line')}>
              <span className="color-dot ring" style={{ borderColor: color(((shapes[0] ?? conns[0] ?? pens[0]) as { stroke: string }).stroke, theme) }} />
            </button>
          )}
          {conns.length > 0 && (
            <>
              <div className="sep" />
              {(['elbow', 'straight', 'curved'] as const).map((r) => (
                <button key={r} className={`icon-btn sm ${(conns[0] as Extract<El, { type: 'connector' }>).route === r ? 'active' : ''}`} title={r[0].toUpperCase() + r.slice(1)}
                  onClick={() => patch((e) => e.type === 'connector', { route: r } as Partial<El>)}>
                  {r === 'elbow' ? <CornerDownRight size={17} /> : r === 'straight' ? <MoveUpRight size={17} /> : <Waves size={17} />}
                </button>
              ))}
              {conns.some((e) => (e as Extract<El, { type: 'connector' }>).waypoints?.length) && (
                <button className="icon-btn sm" title="Remove bend points"
                  onClick={() => patch((e) => e.type === 'connector', { waypoints: [] } as Partial<El>)}>
                  <Eraser size={16} />
                </button>
              )}
              <div className="sep" />
              <button className="icon-btn" style={{ width: 44 }} title="Start" onClick={() => toggle('startCap')}><CapIcon cap={(conns[0] as Extract<El, { type: 'connector' }>).startCap} flip /></button>
              <button className="icon-btn sm" title="Swap ends"
                onClick={() => patch((e) => e.type === 'connector', (e) => { const c = e as Extract<El, { type: 'connector' }>; return { startCap: c.endCap, endCap: c.startCap } as Partial<El>; })}>
                <ArrowLeftRight size={15} />
              </button>
              <button className="icon-btn" style={{ width: 44 }} title="End" onClick={() => toggle('endCap')}><CapIcon cap={(conns[0] as Extract<El, { type: 'connector' }>).endCap} /></button>
            </>
          )}
          {textEls.length > 0 && ft && (
            <>
              <div className="sep" />
              <button className="icon-btn" title="Text color" onClick={() => toggle('text')}>
                <span style={{ fontWeight: 700, fontSize: 16, borderBottom: `3px solid ${color(ft.textColor, theme)}`, lineHeight: '16px' }}>A</span>
              </button>
              <button className="zoom-label" title="Font size" onClick={() => toggle('size')} style={{ minWidth: 46 }}>
                {ft.fontSize === 0 ? 'Auto' : Math.round(ft.fontSize)}
              </button>
              <button className={`icon-btn sm ${ft.bold ? 'active' : ''}`} title="Bold (⌘B)" onClick={() => patchText({ bold: !ft.bold })}><Bold size={16} /></button>
              <button className={`icon-btn sm ${ft.italic ? 'active' : ''}`} title="Italic (⌘I)" onClick={() => patchText({ italic: !ft.italic })}><Italic size={16} /></button>
              <button className={`icon-btn sm ${ft.underline ? 'active' : ''}`} title="Underline (⌘U)" onClick={() => patchText({ underline: !ft.underline })}><Underline size={16} /></button>
              <button className={`icon-btn sm ${ft.strike ? 'active' : ''}`} title="Strikethrough" onClick={() => patchText({ strike: !ft.strike })}><Strikethrough size={16} /></button>
              <button className="icon-btn sm" title="Text alignment"
                onClick={() => patchText({ align: ft.align === 'left' ? 'center' : ft.align === 'center' ? 'right' : 'left' })}>
                {ft.align === 'left' ? <AlignLeft size={16} /> : ft.align === 'center' ? <AlignCenter size={16} /> : <AlignRight size={16} />}
              </button>
              {ft.type !== 'text' && (
                <button className="icon-btn sm" title="Vertical alignment"
                  onClick={() => patchText({ valign: ft.valign === 'top' ? 'middle' : ft.valign === 'middle' ? 'bottom' : 'top' })}>
                  {ft.valign === 'top' ? <AlignVerticalJustifyStart size={16} /> : ft.valign === 'middle' ? <AlignVerticalJustifyCenter size={16} /> : <AlignVerticalJustifyEnd size={16} />}
                </button>
              )}
            </>
          )}
          {multi && (
            <>
              <div className="sep" />
              <button className="icon-btn" title="Align and distribute" onClick={() => toggle('align')}><AlignStartVertical size={18} /></button>
            </>
          )}
          <div className="sep" />
          <button className="icon-btn" title="More" onClick={() => toggle('more')}><MoreHorizontal size={18} /></button>
        </>
      )}

      {/* ---------- popovers ---------- */}
      {pop === 'shape' && (
        <div className="popover">
          <div className="grid" style={{ gridTemplateColumns: 'repeat(4, 40px)' }}>
            {SHAPES.map((s) => (
              <button key={s.kind} className="icon-btn" title={s.label} onClick={() => patch((e) => e.type === 'shape', { shape: s.kind } as Partial<El>)}><ShapeIcon kind={s.kind} /></button>
            ))}
          </div>
        </div>
      )}
      {pop === 'fill' && (
        <div className="popover">
          {stickies.length > 0 ? (
            <Swatches colors={STICKY_COLORS} value={(stickies[0] as Extract<El, { type: 'sticky' }>).color} onPick={(c) => patch((e) => e.type === 'sticky', { color: c } as Partial<El>)} />
          ) : (
            <Swatches colors={PALETTE} value={'fill' in first ? (first.fill as string) : undefined} onPick={(c) => patch((e) => 'fill' in e, { fill: c } as Partial<El>)} />
          )}
        </div>
      )}
      {pop === 'line' && (() => {
        const ref0 = (shapes[0] ?? conns[0] ?? pens[0]) as { stroke: string; strokeWidth: number; strokeStyle?: StrokeStyle };
        const pred = (e: El) => e.type === 'shape' || e.type === 'connector' || e.type === 'pen';
        return (
          <div className="popover" style={{ width: 230 }}>
            <Swatches colors={PALETTE.filter((c) => c !== 'paper')} value={ref0.stroke} onPick={(c) => patch(pred, { stroke: c } as Partial<El>)} />
            <div className="label-sm">Thickness</div>
            <div className="seg">
              {(shapes.length ? [0, 1, 2, 4, 6, 8] : [1, 2, 3, 4, 6, 8]).map((w) => (
                <button key={w} className={`icon-btn sm ${ref0.strokeWidth === w ? 'active' : ''}`} onClick={() => patch(pred, { strokeWidth: w } as Partial<El>)}>
                  {w === 0 ? <span style={{ fontSize: 11 }}>None</span> : <span style={{ width: 18, height: w, background: 'currentColor', borderRadius: 2 }} />}
                </button>
              ))}
            </div>
            {pens.length === 0 && (
              <>
                <div className="label-sm">Style</div>
                <div className="seg">
                  {(['solid', 'dashed', 'dotted'] as StrokeStyle[]).map((st) => (
                    <button key={st} className={`icon-btn sm ${ref0.strokeStyle === st ? 'active' : ''}`} style={{ width: 52 }} onClick={() => patch((e) => e.type === 'shape' || e.type === 'connector', { strokeStyle: st } as Partial<El>)}>
                      <svg width="36" height="6"><line x1="2" y1="3" x2="34" y2="3" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={st === 'dashed' ? '7 5' : st === 'dotted' ? '0.1 5' : undefined} /></svg>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        );
      })()}
      {pop === 'text' && ft && (
        <div className="popover"><Swatches colors={PALETTE.filter((c) => c !== 'transparent' && c !== 'paper')} value={ft.textColor} onPick={(c) => patchText({ textColor: c })} /></div>
      )}
      {pop === 'size' && ft && (
        <div className="popover" style={{ maxHeight: 300, overflow: 'auto', padding: 6 }}>
          <div className="menu" style={{ position: 'static', boxShadow: 'none', padding: 0, minWidth: 90 }}>
            {ft.type !== 'text' && <button onClick={() => { patchText({ fontSize: 0 }); setPop(null); }}>Auto</button>}
            {SIZES.map((sz) => <button key={sz} onClick={() => { patchText({ fontSize: sz }); setPop(null); }}>{sz}</button>)}
          </div>
        </div>
      )}
      {(pop === 'startCap' || pop === 'endCap') && (
        <div className="popover" style={{ padding: 6 }}>
          {CAPS.map((c) => (
            <button key={c} className="icon-btn" style={{ width: 56 }} onClick={() => { patch((e) => e.type === 'connector', { [pop]: c } as Partial<El>); setPop(null); }}>
              <CapIcon cap={c} flip={pop === 'startCap'} />
            </button>
          ))}
        </div>
      )}
      {pop === 'align' && (
        <div className="popover" style={{ padding: 6 }}>
          <div className="seg">
            <button className="icon-btn" title="Align left" onClick={() => align('left')}><AlignStartVertical size={18} /></button>
            <button className="icon-btn" title="Align center" onClick={() => align('hcenter')}><AlignCenterVertical size={18} /></button>
            <button className="icon-btn" title="Align right" onClick={() => align('right')}><AlignEndVertical size={18} /></button>
            <button className="icon-btn" title="Align top" onClick={() => align('top')}><AlignStartHorizontal size={18} /></button>
            <button className="icon-btn" title="Align middle" onClick={() => align('vmiddle')}><AlignCenterHorizontal size={18} /></button>
            <button className="icon-btn" title="Align bottom" onClick={() => align('bottom')}><AlignEndHorizontal size={18} /></button>
          </div>
          <div className="seg">
            <button className="icon-btn" title="Distribute horizontally" onClick={() => distribute('h')}><AlignHorizontalSpaceAround size={18} /></button>
            <button className="icon-btn" title="Distribute vertically" onClick={() => distribute('v')}><AlignVerticalSpaceAround size={18} /></button>
            <button className="icon-btn" title="Arrange in a grid" onClick={tidyGrid}><LayoutGrid size={18} /></button>
          </div>
        </div>
      )}
      {pop === 'more' && (
        <div className="menu" style={{ top: 50, right: 0 }}>
          <button onClick={() => { duplicateSelection(); setPop(null); }}><Copy size={16} /> Duplicate <span className="kbd">⌘D</span></button>
          <button onClick={() => { bringToFront(); setPop(null); }}><BringToFront size={16} /> Bring to front <span className="kbd">⌘]</span></button>
          <button onClick={() => { sendToBack(); setPop(null); }}><SendToBack size={16} /> Send to back <span className="kbd">⌘[</span></button>
          <button onClick={() => { toggleLock(); setPop(null); }}><Lock size={16} /> Lock <span className="kbd">⌘L</span></button>
          <div className="msep" />
          <button className="danger" onClick={() => { removeEls(selected); setPop(null); }}><Trash2 size={16} /> Delete <span className="kbd">⌫</span></button>
        </div>
      )}
      {editingId && null}
      {one && null}
    </div>
  );
}
