import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import type { Cap, ConnectorEl, El, Pt, StickyEl, ShapeEl, TextEl, StrokeStyle } from '../types';
import { connectorGeom, penPath, shapePath, textInset } from '../geometry';
import { color, fitFont, measureText, wordFitFont } from '../defaults';
import { DocView } from './DocView';
import { EmbedCard } from './EmbedView';

type Theme = 'light' | 'dark';

export function dash(style: StrokeStyle, w: number) {
  if (style === 'dashed') return `${w * 4} ${w * 3}`;
  if (style === 'dotted') return `0.1 ${w * 2.5}`;
  return undefined;
}

// ---------- shadow ----------
/** A soft shadow from a few see-through layers. An SVG blur looks the same but Safari redraws it on
 *  every zoom step, which made zooming 2.5 times slower. */
export function SoftShadow({ w, h, dy = 4, alpha = 0.16 }: { w: number; h: number; dy?: number; alpha?: number }) {
  const layers = [6, 4, 2, 0.5];
  const a = alpha / 3;
  return (
    <g style={{ pointerEvents: 'none' }}>
      {layers.map((g) => (
        <rect key={g} x={2 - g} y={dy + 1 - g} width={w - 4 + g * 2} height={h - 4 + g * 2} rx={g + 1} fill={`rgba(20,10,60,${a.toFixed(3)})`} />
      ))}
    </g>
  );
}

// ---------- text ----------
interface TextBoxProps {
  el: StickyEl | ShapeEl | TextEl;
  box: { x: number; y: number; w: number; h: number };
  editing: boolean;
  theme: Theme;
  onDone: (text: string, h?: number) => void;
  onLiveHeight?: (h: number) => void;
}

function TextBox({ el, box, editing, theme, onDone, onLiveHeight }: TextBoxProps) {
  const ref = useRef<HTMLDivElement>(null);
  const auto = el.fontSize === 0;
  const fs = auto ? fitFont(el.text, box.w, box.h, el.bold, el.type === 'sticky' ? 48 : 64) : wordFitFont(el.text, box.w, el.fontSize, el.bold);
  const style: React.CSSProperties = {
    fontSize: fs,
    color: color(el.textColor, theme),
    fontWeight: el.bold ? 700 : 400,
    fontStyle: el.italic ? 'italic' : 'normal',
    textDecoration: [el.underline && 'underline', el.strike && 'line-through'].filter(Boolean).join(' ') || 'none',
    textAlign: el.align,
    alignItems: el.valign === 'top' ? 'flex-start' : el.valign === 'bottom' ? 'flex-end' : 'center',
  };

  useLayoutEffect(() => {
    if (!editing || !ref.current) return;
    const d = ref.current;
    d.innerText = el.text;
    d.focus();
    const r = document.createRange();
    r.selectNodeContents(d);
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  if (editing) {
    return (
      <foreignObject x={box.x} y={box.y} width={Math.max(box.w, 1)} height={el.type === "text" ? 4000 : Math.max(box.h, 1)} style={{ overflow: "visible" }}>
        {/* clicks in the text move the caret; they must not reach the board, which would end editing */}
        <div className="el-text" style={style} onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          <div
            ref={ref}
            contentEditable
            suppressContentEditableWarning
            spellCheck={false}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) (e.target as HTMLElement).blur();
            }}
            onPaste={(e) => {
              e.preventDefault();
              e.stopPropagation();
              document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
            }}
            onInput={() => {
              if (ref.current?.parentElement) {
                const t = ref.current.innerText;
                ref.current.parentElement.style.fontSize = (auto ? fitFont(t, box.w, box.h, el.bold, el.type === 'sticky' ? 48 : 64) : wordFitFont(t, box.w, el.fontSize, el.bold)) + 'px';
              }
              if (el.type === 'text' && ref.current && onLiveHeight) {
                onLiveHeight(Math.max(el.fontSize * 1.3, measureText(ref.current.innerText, el.fontSize, el.w, el.bold)));
              }
            }}
            onBlur={() => {
              const t = (ref.current?.innerText ?? '').replace(/\n$/, '');
              onDone(t, el.type === 'text' ? Math.max(el.fontSize * 1.3, measureText(t, el.fontSize, el.w, el.bold)) : undefined);
            }}
          />
        </div>
      </foreignObject>
    );
  }
  if (!el.text) return null;
  return (
    <foreignObject x={box.x} y={box.y} width={Math.max(box.w, 1)} height={Math.max(box.h, 1)} style={{ pointerEvents: 'none' }}>
      <div className="el-text" style={style}>
        <div>{el.text}</div>
      </div>
    </foreignObject>
  );
}

// ---------- caps ----------
export function CapView({ cap, tip, angle, sw, stroke }: { cap: Cap; tip: Pt; angle: number; sw: number; stroke: string }) {
  if (cap === 'none') return null;
  const L = 8 + sw * 2.5;
  const p = (a: number, l: number) => ({ x: tip.x - Math.cos(angle + a) * l, y: tip.y - Math.sin(angle + a) * l });
  if (cap === 'arrow') {
    const a = p(0.5, L), b = p(-0.5, L);
    return <path d={`M${a.x},${a.y} L${tip.x},${tip.y} L${b.x},${b.y}`} fill="none" stroke={stroke} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />;
  }
  if (cap === 'triangle') {
    const a = p(0.42, L), b = p(-0.42, L);
    return <path d={`M${a.x},${a.y} L${tip.x},${tip.y} L${b.x},${b.y} Z`} fill={stroke} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />;
  }
  if (cap === 'circle') {
    const r = 3 + sw * 1.2;
    const c = p(0, r);
    return <circle cx={c.x} cy={c.y} r={r} fill={stroke} />;
  }
  const m = p(0, L * 0.6), e = p(0, L * 1.2), a = p(0.6, L * 0.7), b = p(-0.6, L * 0.7);
  void m;
  return <path d={`M${tip.x},${tip.y} L${a.x},${a.y} L${e.x},${e.y} L${b.x},${b.y} Z`} fill={stroke} stroke={stroke} strokeWidth={sw * 0.6} strokeLinejoin="round" />;
}

// ---------- connector ----------
function ConnectorView({ el, els, theme, zoom, editing, onLabelDone }: { el: ConnectorEl; els: Record<string, El>; theme: Theme; zoom: number; editing: boolean; onLabelDone: (t: string) => void }) {
  const g = connectorGeom(el, els);
  const stroke = color(el.stroke, theme);
  const sw = el.strokeWidth;
  return (
    <g data-id={el.id}>
      <path d={g.d} fill="none" stroke="transparent" strokeWidth={Math.max(14 / zoom, sw + 8)} style={{ pointerEvents: 'stroke' }} />
      <path d={g.d} fill="none" stroke={stroke} strokeWidth={sw} strokeDasharray={dash(el.strokeStyle, sw)} strokeLinecap="round" strokeLinejoin="round" style={{ pointerEvents: 'none' }} />
      <CapView cap={el.startCap} tip={g.start} angle={g.startAngle} sw={sw} stroke={stroke} />
      <CapView cap={el.endCap} tip={g.end} angle={g.endAngle} sw={sw} stroke={stroke} />
      {(el.label || editing) && <ConnectorLabel el={el} mid={g.mid} theme={theme} editing={editing} onDone={onLabelDone} />}
    </g>
  );
}

function ConnectorLabel({ el, mid, theme, editing, onDone }: { el: ConnectorEl; mid: Pt; theme: Theme; editing: boolean; onDone: (t: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (editing && ref.current) {
      ref.current.innerText = el.label;
      ref.current.focus();
      const r = document.createRange();
      r.selectNodeContents(ref.current);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(r);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  const W = 240, H = 80;
  return (
    <foreignObject x={mid.x - W / 2} y={mid.y - H / 2} width={W} height={H} style={{ overflow: 'visible', pointerEvents: editing ? 'auto' : 'none' }}>
      <div style={{ width: W, height: H, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div
          ref={ref}
          contentEditable={editing}
          suppressContentEditableWarning
          className="placeholder"
          data-ph="Label"
          onPointerDown={(e) => editing && e.stopPropagation()}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); (e.target as HTMLElement).blur(); } }}
          onBlur={() => editing && onDone((ref.current?.innerText ?? '').trim())}
          style={{
            background: theme === 'dark' ? '#15131d' : '#ffffff', color: color('ink', theme), fontSize: 14, padding: '2px 6px', borderRadius: 4,
            maxWidth: W, textAlign: 'center', outline: 'none', whiteSpace: 'pre-wrap', minWidth: editing ? 30 : 0,
          }}
        >
          {editing ? null : el.label}
        </div>
      </div>
    </foreignObject>
  );
}

// ---------- main ----------
interface Props {
  el: El;
  els: Record<string, El>;
  theme: Theme;
  zoom: number;
  editing: boolean;
  onText: (id: string, text: string, h?: number) => void;
  onLiveHeight: (id: string, h: number) => void;
}

function ElementViewInner({ el, els, theme, zoom, editing, onText, onLiveHeight }: Props) {
  switch (el.type) {
    case 'sticky':
      return (
        <g data-id={el.id} transform={`translate(${el.x},${el.y})`}>
          <SoftShadow w={el.w} h={el.h} />
          <rect width={el.w} height={el.h} fill={el.color} />
          <TextBox el={el} box={{ x: el.w * 0.08, y: el.h * 0.08, w: el.w * 0.84, h: el.h * 0.84 }} editing={editing} theme={theme} onDone={(t) => onText(el.id, t)} />
        </g>
      );
    case 'shape': {
      const fill = color(el.fill, theme);
      const inset = textInset(el.shape, el.w, el.h);
      return (
        <g data-id={el.id} transform={`translate(${el.x},${el.y})`}>
          <path
            d={shapePath(el.shape, el.w, el.h)}
            fill={fill === 'transparent' ? 'rgba(0,0,0,0)' : fill}
            stroke={el.strokeWidth ? color(el.stroke, theme) : 'none'}
            strokeWidth={el.strokeWidth}
            strokeDasharray={dash(el.strokeStyle, el.strokeWidth)}
            strokeLinejoin="round"
          />
          <TextBox el={el} box={inset} editing={editing} theme={theme} onDone={(t) => onText(el.id, t)} />
        </g>
      );
    }
    case 'text':
      return (
        <g data-id={el.id} transform={`translate(${el.x},${el.y})`}>
          <rect width={el.w} height={el.h} fill={el.fill === 'transparent' ? 'rgba(0,0,0,0)' : color(el.fill, theme)} />
          <TextBox
            el={el}
            box={{ x: 0, y: 0, w: el.w, h: el.h }}
            editing={editing}
            theme={theme}
            onDone={(t, h) => onText(el.id, t, h)}
            onLiveHeight={(h) => onLiveHeight(el.id, h)}
          />
          {!el.text && !editing && <rect width={el.w} height={el.h} fill="none" stroke={color('ink', theme)} strokeOpacity={0.25} strokeDasharray="4 4" />}
        </g>
      );
    case 'frame': {
      const fs = Math.min(14 / zoom, 120);
      return (
        <g data-id={el.id}>
          <rect x={el.x} y={el.y} width={el.w} height={el.h} fill={color(el.fill, theme)} stroke={theme === 'dark' ? '#3d3850' : '#dedbe8'} strokeWidth={1 / zoom} />
          <text data-frame-title={el.id} x={el.x} y={el.y - 8 / zoom} className="frame-title" style={{ fontSize: fs }}>{el.title}</text>
        </g>
      );
    }
    case 'pen':
      return (
        <g data-id={el.id} transform={`translate(${el.x},${el.y})`}>
          <path d={penPath(el.points)} fill="none" stroke="transparent" strokeWidth={Math.max(12 / zoom, el.strokeWidth + 6)} strokeLinecap="round" style={{ pointerEvents: 'stroke' }} />
          <path d={penPath(el.points)} fill="none" stroke={color(el.stroke, theme)} strokeOpacity={el.opacity} strokeWidth={el.strokeWidth} strokeLinecap="round" strokeLinejoin="round" style={{ pointerEvents: 'none' }} />
        </g>
      );
    case 'image':
      return (
        <g data-id={el.id} transform={`translate(${el.x},${el.y})`}>
          <image href={el.src} width={el.w} height={el.h} preserveAspectRatio="none" />
          <rect width={el.w} height={el.h} fill="rgba(0,0,0,0)" />
        </g>
      );
    case 'doc':
      return <DocView el={el} editing={editing} />;
    case 'embed':
      return <EmbedCard el={el} />;
    case 'connector':
      return <ConnectorView el={el} els={els} theme={theme} zoom={zoom} editing={editing} onLabelDone={(t) => onText(el.id, t)} />;
  }
}

// Connectors depend on other elements; everything else only on itself.
export const ElementView = memo(ElementViewInner, (a, b) =>
  a.el === b.el && a.theme === b.theme && a.editing === b.editing &&
  (a.el.type === 'connector' ? a.els === b.els : true) &&
  (a.el.type === 'frame' || a.el.type === 'connector' || a.el.type === 'pen' ? a.zoom === b.zoom : true),
);
