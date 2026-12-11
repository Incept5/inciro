import { useEffect, useRef, useState } from 'react';
import {
  MousePointer2, Hand, StickyNote, Type, Shapes, Spline, PenLine, Frame, ImagePlus, Undo2, Redo2, Highlighter, Eraser,
  MoveUpRight, CornerDownRight, Waves, FileText, Globe,
} from 'lucide-react';
import { EmbedPrompt, addEmbed } from './EmbedView';
import { useStore, set, setTool, undo, redo } from '../store';
import type { Tool } from '../types';
import { SHAPES, STICKY_COLORS, color } from '../defaults';
import { shapePath } from '../geometry';
import { addImageFile, viewCenter } from '../actions';

export function ShapeIcon({ kind, size = 22 }: { kind: Parameters<typeof shapePath>[0]; size?: number }) {
  const w = size, h = kind === 'rect' || kind === 'roundrect' || kind === 'parallelogram' || kind === 'hexagon' || kind === 'pill' || kind === 'document' || kind === 'arrowRight' ? size * 0.7 : size;
  return (
    <svg width={size + 4} height={size + 4} viewBox={`-2 -2 ${size + 4} ${size + 4}`}>
      <g transform={`translate(0,${(size - h) / 2})`}>
        <path d={shapePath(kind, w, h)} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
      </g>
    </svg>
  );
}

export function Tip({ label, k }: { label: string; k?: string }) {
  return <span className="sr" title={k ? `${label} (${k})` : label} />;
}

export function Toolbar({ onToast }: { onToast: (s: string) => void }) {
  const tool = useStore((s) => s.tool);
  const shapeKind = useStore((s) => s.shapeKind);
  const stickyColor = useStore((s) => s.stickyColor);
  const [embedAsk, setEmbedAsk] = useState(false);
  useEffect(() => {
    const ask = () => setEmbedAsk(true);
    window.addEventListener('inciro:embed', ask);
    return () => window.removeEventListener('inciro:embed', ask);
  }, []);
  const penColor = useStore((s) => s.penColor);
  const penWidth = useStore((s) => s.penWidth);
  const route = useStore((s) => s.connectorRoute);
  const theme = useStore((s) => s.theme);
  const canUndo = useStore((s) => s.undoStack.length > 0);
  const canRedo = useStore((s) => s.redoStack.length > 0);
  const fileRef = useRef<HTMLInputElement>(null);

  const btn = (t: Tool, icon: React.ReactNode, label: string, k: string, active = tool === t) => (
    <button className={`icon-btn ${active ? 'active' : ''}`} title={`${label} (${k})`} onClick={() => setTool(tool === t && t !== 'select' ? 'select' : t)}>
      {icon}
    </button>
  );

  const drawing = tool === 'pen' || tool === 'highlighter' || tool === 'eraser';
  const penColors = ['ink', '#633fc4', '#3E63DD', '#0090FF', '#30A46C', '#FFB224', '#F76B15', '#E5484D', '#D6409F', '#8d89a6'];

  return (
    <div className="panel toolbar" onPointerDown={(e) => e.stopPropagation()}>
      {btn('select', <MousePointer2 size={20} />, 'Select', 'V')}
      {btn('hand', <Hand size={20} />, 'Hand', 'H')}
      <div className="hsep" />
      {btn('sticky', <StickyNote size={20} fill={tool === 'sticky' ? 'none' : 'none'} />, 'Sticky note', 'N')}
      {btn('text', <Type size={20} />, 'Text', 'T')}
      {btn('shape', <Shapes size={20} />, 'Shapes', 'S')}
      {btn('connector', <Spline size={20} />, 'Connection line', 'L')}
      {btn('pen', <PenLine size={20} />, 'Pen', 'P', drawing)}
      {btn('frame', <Frame size={20} />, 'Frame', 'F')}
      {btn('doc', <FileText size={20} />, 'Document (A4 page)', 'D')}
      <button className={`icon-btn ${embedAsk ? 'active' : ''}`} title="Web page (W)" onClick={() => setEmbedAsk(!embedAsk)}><Globe size={20} /></button>
      {embedAsk && (
        <EmbedPrompt
          onClose={() => setEmbedAsk(false)}
          onAdd={(url) => { setEmbedAsk(false); setTool('select'); addEmbed(url, viewCenter(), onToast); }}
        />
      )}
      <button className="icon-btn" title="Upload image" onClick={() => fileRef.current?.click()}><ImagePlus size={20} /></button>
      <input
        ref={fileRef} type="file" accept="image/*" multiple hidden
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          const c = viewCenter();
          let i = 0;
          for (const f of files) {
            try { await addImageFile(f, { x: c.x + i * 40, y: c.y + i * 40 }); } catch (err) { onToast((err as Error).message); }
            i++;
          }
        }}
      />
      <div className="hsep" />
      <button className="icon-btn" title="Undo (⌘Z)" disabled={!canUndo} onClick={undo}><Undo2 size={20} /></button>
      <button className="icon-btn" title="Redo (⇧⌘Z)" disabled={!canRedo} onClick={redo}><Redo2 size={20} /></button>

      {tool === 'sticky' && (
        <div className="tool-flyout" style={{ top: 96 }}>
          <h4>Sticky notes</h4>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(4, 34px)' }}>
            {STICKY_COLORS.map((c) => (
              <button key={c} className={`swatch ${stickyColor === c ? 'active' : ''}`} style={{ background: c, width: 34, height: 34, borderRadius: 4 }} onClick={() => set({ stickyColor: c })} title="Click on the board to place" />
            ))}
          </div>
        </div>
      )}
      {tool === 'shape' && (
        <div className="tool-flyout" style={{ top: 150 }}>
          <h4>Shapes</h4>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(4, 40px)' }}>
            {SHAPES.map((s) => (
              <button key={s.kind} className={`icon-btn ${shapeKind === s.kind ? 'active' : ''}`} title={s.label} onClick={() => set({ shapeKind: s.kind })}>
                <ShapeIcon kind={s.kind} />
              </button>
            ))}
          </div>
          <div className="label-sm" style={{ marginTop: 8 }}>Click or drag on the board</div>
        </div>
      )}
      {tool === 'connector' && (
        <div className="tool-flyout" style={{ top: 176 }}>
          <h4>Line type</h4>
          <div className="seg">
            <button className={`icon-btn ${route === 'elbow' ? 'active' : ''}`} title="Elbowed" onClick={() => set({ connectorRoute: 'elbow' })}><CornerDownRight size={20} /></button>
            <button className={`icon-btn ${route === 'straight' ? 'active' : ''}`} title="Straight" onClick={() => set({ connectorRoute: 'straight' })}><MoveUpRight size={20} /></button>
            <button className={`icon-btn ${route === 'curved' ? 'active' : ''}`} title="Curved" onClick={() => set({ connectorRoute: 'curved' })}><Waves size={20} /></button>
          </div>
          <div className="label-sm" style={{ marginTop: 8 }}>Drag from one object to another</div>
        </div>
      )}
      {drawing && (
        <div className="tool-flyout" style={{ top: 200 }}>
          <div className="seg" style={{ marginBottom: 8 }}>
            <button className={`icon-btn ${tool === 'pen' ? 'active' : ''}`} title="Pen (P)" onClick={() => setTool('pen')}><PenLine size={20} /></button>
            <button className={`icon-btn ${tool === 'highlighter' ? 'active' : ''}`} title="Highlighter" onClick={() => setTool('highlighter')}><Highlighter size={20} /></button>
            <button className={`icon-btn ${tool === 'eraser' ? 'active' : ''}`} title="Eraser (E)" onClick={() => setTool('eraser')}><Eraser size={20} /></button>
          </div>
          {tool === 'pen' && (
            <>
              <div className="grid" style={{ gridTemplateColumns: 'repeat(5, 28px)', gap: 6 }}>
                {penColors.map((c) => (
                  <button key={c} className={`swatch round ${penColor === c ? 'active' : ''}`} style={{ background: color(c, theme) }} onClick={() => set({ penColor: c })} />
                ))}
              </div>
              <div className="seg" style={{ marginTop: 10, justifyContent: 'space-between' }}>
                {[2, 3, 6, 10].map((w) => (
                  <button key={w} className={`icon-btn sm ${penWidth === w ? 'active' : ''}`} onClick={() => set({ penWidth: w })}>
                    <span style={{ width: w + 2, height: w + 2, borderRadius: '50%', background: 'currentColor' }} />
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
