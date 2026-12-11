import { useCallback, useEffect, useRef, useState } from 'react';
import { BoardSettings } from './BoardSettings';
import { addEmbed, normalizeUrl, openEmbed } from './EmbedView';
import { Minus, Plus, Map as MapIcon, Grid3x3, Magnet, Moon, Sun, Keyboard, Maximize, ChevronDown, Link2, LayoutDashboard, LogOut, Copy as CopyIcon , Lock, Settings, Archive, ArchiveRestore } from 'lucide-react';
import { useStore, get, set, setSender, applyRemote, flush, select, undo, redo, removeEls, setTool, setTheme, updateEls, putEls } from '../store';
import type { El, Peer } from '../types';
import { Canvas } from './Canvas';
import { collabReconnect, onCollabMessage } from '../collab';
import { Toolbar } from './Toolbar';
import { SelectionToolbar } from './SelectionToolbar';
import {
  addImageFile, bringToFront, copySelection, duplicateSelection, pasteEls, selectAll, sendToBack, toggleLock, toWorld, viewCenter,
  zoomBy, zoomTo, zoomToFit, zoomToSelection, viewRect, fitRect, allBounds,
} from '../actions';
import { hasText, makeText, color, measureText } from '../defaults';
import { boundsOf, unionRects } from '../geometry';

function initials(name: string) {
  return name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
}

export function Board({ id, navigate }: { id: string; navigate: (p: string) => void }) {
  const meta = useStore((s) => s.meta);
  const me = useStore((s) => s.me);
  const peers = useStore((s) => s.peers);
  const status = useStore((s) => s.status);
  const tool = useStore((s) => s.tool);
  const zoom = useStore((s) => s.camera.zoom);
  const theme = useStore((s) => s.theme);
  const showMinimap = useStore((s) => s.showMinimap);
  const showGrid = useStore((s) => s.showGrid);
  const snapToGrid = useStore((s) => s.snapToGrid);
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState<null | 'board' | 'zoom'>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const mouse = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
  const toastTimer = useRef<number | undefined>(undefined);

  const onToast = useCallback((s: string) => {
    setToast(s);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  // ---------- live connection ----------
  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retry = 0;
    let first = true;
    set({ boardId: id, els: {}, selected: [], editingId: null, undoStack: [], redoStack: [], peers: {}, status: 'connecting', meta: null });

    const leave = (msg: string) => { closed = true; sessionStorage.setItem('inciro.flash', msg); ws?.close(); navigate('/'); };
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/ws?board=${encodeURIComponent(id)}`);
      ws.onopen = () => { retry = 0; };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.t === 'init') {
          const els: Record<string, El> = {};
          for (const e of m.elements) els[e.id] = e;
          const peers: Record<string, Peer> = {};
          for (const p of m.peers) peers[p.id] = p;
          set({ els, peers, meta: m.meta, me: m.you, status: 'online' });
          setSender((msg) => ws?.readyState === 1 && ws.send(JSON.stringify(msg)));
          if (first) {
            first = false;
            const saved = localStorage.getItem('inciro.cam.' + id);
            if (saved) set({ camera: JSON.parse(saved) });
            else fitRect(allBounds(), 1);
          }
          document.title = `${m.meta.name} · Inciro`;
          collabReconnect();
        } else if (m.t === 'ops') applyRemote(m.put, m.del);
        else if (m.t === 'ysync' || m.t === 'yupd' || m.t === 'yaw' || m.t === 'ypeer') onCollabMessage(m);
        else if (m.t === 'join') set({ peers: { ...get().peers, [m.peer.id]: m.peer } });
        else if (m.t === 'leave') { const p = { ...get().peers }; delete p[m.id]; set({ peers: p }); }
        else if (m.t === 'cursor') { const p = get().peers[m.id]; if (p) set({ peers: { ...get().peers, [m.id]: { ...p, cursor: { x: m.x, y: m.y } } } }); }
        else if (m.t === 'sel') { const p = get().peers[m.id]; if (p) set({ peers: { ...get().peers, [m.id]: { ...p, sel: m.ids } } }); }
        else if (m.t === 'meta') { set({ meta: m.meta }); document.title = `${m.meta.name} · Inciro`; }
        else if (m.t === 'deleted') { leave('This board was deleted.'); }
        else if (m.t === 'noaccess') { leave('The owner made this board private. You no longer have access.'); }
      };
      ws.onclose = (ev) => {
        setSender(null);
        if (closed) return;
        set({ status: 'offline' });
        if (ev.code === 4403) return;
        if (retry === 0 && ev.code === 1006) {
          // refused: the board is private or does not exist (or the session ended)
          fetch(`/api/boards/${encodeURIComponent(id)}`).then((r) => {
            if (r.status === 401) location.href = '/login?next=' + encodeURIComponent(location.pathname);
            else if (r.status === 404) leave('This board is private, or it does not exist. Ask its owner for access.');
          });
        }
        if (ev.code === 1006 && retry > 3) {
          // maybe the session ended: check and send to login
          fetch('/api/me').then((r) => { if (r.status === 401) location.href = '/login?next=' + encodeURIComponent(location.pathname); });
        }
        retry++;
        setTimeout(connect, Math.min(8000, 500 * 2 ** retry));
      };
    };
    connect();

    const onCursor = (e: Event) => {
      const p = (e as CustomEvent).detail;
      if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'cursor', x: Math.round(p.x), y: Math.round(p.y) }));
    };
    window.addEventListener('inciro:cursor', onCursor);
    const saveCam = setInterval(() => localStorage.setItem('inciro.cam.' + id, JSON.stringify(get().camera)), 1500);
    const beforeUnload = () => flush();
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      closed = true;
      flush();
      ws?.close();
      setSender(null);
      clearInterval(saveCam);
      window.removeEventListener('inciro:cursor', onCursor);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [id, navigate, onToast]);

  // ---------- keyboard ----------
  useEffect(() => {
    const onMove = (e: PointerEvent) => { mouse.current = { x: e.clientX, y: e.clientY }; };
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input,textarea,[contenteditable="true"]')) return;
      const s = get();
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && k === 'y') { e.preventDefault(); redo(); return; }
      if (mod && k === 'a') { e.preventDefault(); selectAll(); return; }
      if (mod && k === 'd') { e.preventDefault(); duplicateSelection(); return; }
      if (mod && k === 'c') { copySelection(); return; }
      if (mod && k === 'x') { copySelection(true); return; }
      if (mod && k === 'l') { e.preventDefault(); toggleLock(); return; }
      if (mod && e.key === ']') { e.preventDefault(); bringToFront(); return; }
      if (mod && e.key === '[') { e.preventDefault(); sendToBack(); return; }
      if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomBy(1.25); return; }
      if (mod && e.key === '-') { e.preventDefault(); zoomBy(0.8); return; }
      if (mod && e.key === '0') { e.preventDefault(); zoomTo(1); return; }
      if (mod && (k === 'b' || k === 'i' || k === 'u')) {
        e.preventDefault();
        const key = k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'underline';
        const first = s.selected.map((id) => s.els[id]).find(hasText);
        if (first) updateEls(s.selected, (el) => (hasText(el) ? { [key]: !first[key] } : null));
        return;
      }
      if (mod) return;
      if (e.shiftKey && (e.code === 'Digit1')) { zoomToFit(); return; }
      if (e.shiftKey && (e.code === 'Digit2')) { zoomToSelection(); return; }
      if (e.shiftKey && (e.code === 'Digit0')) { zoomTo(1); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeEls(s.selected); return; }
      if (e.key === 'Escape') {
        if (s.tool !== 'select') setTool('select');
        else select([]);
        return;
      }
      if (e.key === 'Enter' && s.selected.length === 1) {
        const el = s.els[s.selected[0]];
        if (el?.type === 'embed') { e.preventDefault(); openEmbed(el); }
        else if (el && (hasText(el) || el.type === 'connector' || el.type === 'doc') && !el.locked) { e.preventDefault(); set({ editingId: el.id }); }
        return;
      }
      if (e.key.startsWith('Arrow') && s.selected.length) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
        const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
        updateEls(s.selected, (el) => (el.locked ? null : el.type === 'connector'
          ? { start: el.start.id ? el.start : { ...el.start, x: el.start.x + dx, y: el.start.y + dy }, end: el.end.id ? el.end : { ...el.end, x: el.end.x + dx, y: el.end.y + dy }, waypoints: el.waypoints?.map((w) => ({ x: w.x + dx, y: w.y + dy })) }
          : { x: el.x + dx, y: el.y + dy }));
        return;
      }
      if (e.key === '?') { setHelp(true); return; }
      const tools: Record<string, Parameters<typeof setTool>[0]> = { v: 'select', h: 'hand', n: 'sticky', t: 'text', s: 'shape', r: 'shape', o: 'shape', l: 'connector', p: 'pen', e: 'eraser', f: 'frame', d: 'doc' };
      if (tools[k] && !e.altKey) {
        if (k === 'r') set({ shapeKind: 'rect' });
        if (k === 'o') set({ shapeKind: 'ellipse' });
        setTool(tools[k]);
      }
      else if (k === 'w' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); window.dispatchEvent(new Event('inciro:embed')); }
    };
    const onPaste = async (e: ClipboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest?.('input,textarea,[contenteditable="true"]')) return;
      const dt = e.clipboardData;
      if (!dt) return;
      e.preventDefault();
      const at = toWorld(mouse.current.x, mouse.current.y);
      const img = [...dt.files].find((f) => f.type.startsWith('image/'));
      if (img) { try { await addImageFile(img, at); } catch (err) { onToast((err as Error).message); } return; }
      const text = dt.getData('text/plain');
      if (text.startsWith('inciro:')) {
        try { pasteEls(JSON.parse(text.slice(7))); } catch { pasteEls(null); }
        return;
      }
      const link = /^https?:\/\/\S+$/i.test(text.trim()) ? normalizeUrl(text) : null;
      if (link) { addEmbed(link, at, onToast); return; }
      if (text.trim()) {
        const el = makeText(at.x, at.y);
        el.text = text.trim().slice(0, 5000);
        el.w = Math.min(480, Math.max(80, Math.max(...el.text.split('\n').map((l) => l.length)) * 11));
        el.h = measureText(el.text, el.fontSize, el.w);
        putEls([el], [el.id]);
        return;
      }
      pasteEls(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('paste', onPaste);
    };
  }, [onToast]);

  useEffect(() => {
    const h = () => setMenu(null);
    window.addEventListener('pointerdown', h);
    return () => window.removeEventListener('pointerdown', h);
  }, []);

  const owner = !!meta && me?.email === meta.owner;
  const [settings, setSettings] = useState(false);
  const rename = async (name: string) => {
    setRenaming(false);
    name = name.trim();
    if (!name || name === meta?.name) return;
    const r = await fetch(`/api/boards/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    if (r.ok) { const m = await r.json(); set({ meta: m }); document.title = `${m.name} · Inciro`; }
  };

  const peerList = Object.values(peers);
  const uniquePeers = peerList.filter((p, i) => peerList.findIndex((q) => q.email === p.email) === i && p.email !== me?.email);

  return (
    <div className={`board tool-${tool}`}>
      <Canvas onToast={onToast} />

      <div className="panel topleft" onPointerDown={(e) => e.stopPropagation()}>
        <a className="logo" onClick={() => navigate('/')} title="All boards">
          <span className="logo-mark"><svg width="16" height="16" viewBox="0 0 64 64"><path d="M32 6l6.5 19.5L58 32l-19.5 6.5L32 58l-6.5-19.5L6 32l19.5-6.5z" fill="currentColor" /></svg></span>
          Inciro
        </a>
        <div className="sep" />
        {renaming ? (
          <input className="board-name" autoFocus defaultValue={meta?.name} onFocus={(e) => e.target.select()}
            onKeyDown={(e) => { if (e.key === 'Enter') rename((e.target as HTMLInputElement).value); if (e.key === 'Escape') setRenaming(false); }}
            onBlur={(e) => rename(e.target.value)} />
        ) : (
          <button className="board-name" onClick={() => (owner ? setRenaming(true) : setSettings(true))} title={owner ? 'Rename board' : `Owned by ${meta?.owner ?? ''}`}>
            {meta?.visibility === 'private' && <Lock size={13} style={{ marginRight: 5, verticalAlign: -1 }} />}
            {meta?.name ?? 'Loading…'}
          </button>
        )}
        <div style={{ position: 'relative' }}>
          <button className="icon-btn sm" onPointerDown={(e) => e.stopPropagation()} onClick={() => setMenu(menu === 'board' ? null : 'board')}><ChevronDown size={18} /></button>
          {menu === 'board' && (
            <div className="menu" style={{ top: 42, left: 0 }} onPointerDown={(e) => e.stopPropagation()}>
              <button onClick={() => { setMenu(null); navigate('/'); }}><LayoutDashboard size={16} /> All boards</button>
              {owner && <button onClick={() => { setMenu(null); setRenaming(true); }}>Rename board</button>}
              <button onClick={() => { setMenu(null); setSettings(true); }}><Settings size={16} /> Board settings</button>
              <button onClick={async () => {
                setMenu(null);
                const r = await fetch(`/api/boards/${id}/duplicate`, { method: 'POST' });
                if (r.ok) navigate('/b/' + (await r.json()).id);
              }}><CopyIcon size={16} /> Duplicate board</button>
              <div className="msep" />
              <button onClick={() => { setMenu(null); setHelp(true); }}><Keyboard size={16} /> Keyboard shortcuts <span className="kbd">?</span></button>
              <button onClick={async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.href = '/login'; }}><LogOut size={16} /> Sign out</button>
            </div>
          )}
        </div>
      </div>

      <div className="panel topright" onPointerDown={(e) => e.stopPropagation()}>
        <div className="avatars">
          {uniquePeers.slice(0, 6).map((p) => (
            <div key={p.id} className="avatar" style={{ background: p.color }} title={`${p.name} (${p.email})`}
              onClick={() => { if (p.cursor) { const v = viewRect(); set({ camera: { ...get().camera, x: p.cursor.x - v.w / 2, y: p.cursor.y - v.h / 2 } }); } }}>
              {initials(p.name)}
            </div>
          ))}
          {me && <div className="avatar" style={{ background: me.color }} title={`${me.name} (you)`}>{initials(me.name)}</div>}
        </div>
        <button className="icon-btn sm" title={theme === 'dark' ? 'Light theme' : 'Dark theme'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <button className="btn" onClick={() => setSettings(true)} title={meta?.visibility === 'private' ? 'Private board' : 'Everyone at incept5.com can open it'}>
          {meta?.visibility === 'private' ? <Lock size={16} /> : <Link2 size={16} />} Share
        </button>
      </div>

      {meta?.archived && (
        <div className="panel archived-banner" onPointerDown={(e) => e.stopPropagation()}>
          <Archive size={16} /> This board is archived. It is hidden from the board list.
          {owner && <button className="btn ghost sm" onClick={async () => {
            const r = await fetch(`/api/boards/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: false }) });
            if (r.ok) set({ meta: await r.json() });
          }}><ArchiveRestore size={15} /> Restore</button>}
        </div>
      )}

      {settings && meta && (
        <BoardSettings meta={meta} me={me?.email} onToast={onToast} onClose={() => setSettings(false)}
          onChange={(m) => { set({ meta: m }); document.title = `${m.name} · Inciro`; }}
          onDeleted={() => navigate('/')} />
      )}

      <Toolbar onToast={onToast} />
      <SelectionToolbar />

      <div className="panel bottomleft" onPointerDown={(e) => e.stopPropagation()}>
        <button className={`icon-btn sm ${showGrid ? 'active' : ''}`} title="Show grid" onClick={() => set({ showGrid: !showGrid })}><Grid3x3 size={18} /></button>
        <button className={`icon-btn sm ${snapToGrid ? 'active' : ''}`} title="Snap to grid" onClick={() => set({ snapToGrid: !snapToGrid })}><Magnet size={18} /></button>
        <button className="icon-btn sm" title="Keyboard shortcuts (?)" onClick={() => setHelp(true)}><Keyboard size={18} /></button>
      </div>

      <div className="panel bottomright" onPointerDown={(e) => e.stopPropagation()}>
        <button className={`icon-btn sm ${showMinimap ? 'active' : ''}`} title="Minimap" onClick={() => set({ showMinimap: !showMinimap })}><MapIcon size={18} /></button>
        <div className="sep" />
        <button className="icon-btn sm" title="Zoom out (⌘-)" onClick={() => zoomBy(1 / 1.25)}><Minus size={18} /></button>
        <div style={{ position: 'relative' }}>
          <button className="zoom-label" onPointerDown={(e) => e.stopPropagation()} onClick={() => setMenu(menu === 'zoom' ? null : 'zoom')}>{Math.round(zoom * 100)}%</button>
          {menu === 'zoom' && (
            <div className="menu" style={{ bottom: 44, right: -40 }} onPointerDown={(e) => e.stopPropagation()}>
              <button onClick={() => { zoomToFit(); setMenu(null); }}><Maximize size={16} /> Zoom to fit <span className="kbd">⇧1</span></button>
              <button onClick={() => { zoomToSelection(); setMenu(null); }}>Zoom to selection <span className="kbd">⇧2</span></button>
              <div className="msep" />
              {[0.25, 0.5, 1, 2, 4].map((z) => <button key={z} onClick={() => { zoomTo(z); setMenu(null); }}>{z * 100}%</button>)}
            </div>
          )}
        </div>
        <button className="icon-btn sm" title="Zoom in (⌘+)" onClick={() => zoomBy(1.25)}><Plus size={18} /></button>
        <button className="icon-btn sm" title="Zoom to fit (⇧1)" onClick={zoomToFit}><Maximize size={16} /></button>
      </div>

      {showMinimap && <Minimap />}
      {status === 'offline' && <div className="status-pill">Connection lost. Trying again…</div>}
      {toast && <div className="toast">{toast}</div>}
      {help && <Shortcuts onClose={() => setHelp(false)} />}
    </div>
  );
}

function Minimap() {
  const els = useStore((s) => s.els);
  const camera = useStore((s) => s.camera);
  const theme = useStore((s) => s.theme);
  const view = viewRect(camera);
  const content = unionRects(Object.values(els).filter((e) => e.type !== 'connector').map((e) => boundsOf(e, els)));
  const world = unionRects([view, ...(content ? [content] : [])])!;
  const pad = Math.max(world.w, world.h) * 0.08;
  const W = 220, H = 150;
  const sc = Math.min(W / (world.w + pad * 2), H / (world.h + pad * 2));
  const ox = world.x - pad - (W / sc - world.w - pad * 2) / 2, oy = world.y - pad - (H / sc - world.h - pad * 2) / 2;
  const go = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const wx = (e.clientX - r.left) / sc + ox, wy = (e.clientY - r.top) / sc + oy;
    set({ camera: { ...camera, x: wx - view.w / 2, y: wy - view.h / 2 } });
  };
  return (
    <div className="panel minimap" onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); go(e); }}
      onPointerMove={(e) => { if (e.buttons) go(e); }}>
      <svg>
        {Object.values(els).filter((e) => e.type !== 'connector').map((e) => (
          <rect key={e.id} x={(e.x - ox) * sc} y={(e.y - oy) * sc} width={Math.max(1, e.w * sc)} height={Math.max(1, e.h * sc)}
            fill={e.type === 'sticky' ? e.color : e.type === 'frame' ? 'none' : color('fill' in e && e.fill !== 'transparent' ? e.fill : 'ink', theme)}
            stroke={e.type === 'frame' ? 'var(--text-3)' : 'none'} strokeWidth={0.5} opacity={e.type === 'pen' || e.type === 'text' ? 0.4 : 0.9} />
        ))}
        <rect x={(view.x - ox) * sc} y={(view.y - oy) * sc} width={view.w * sc} height={view.h * sc} fill="var(--accent)" fillOpacity={0.08} stroke="var(--accent)" strokeWidth={1.5} rx={2} />
      </svg>
    </div>
  );
}

function Shortcuts({ onClose }: { onClose: () => void }) {
  const rows: [string, string][] = [
    ['Select', 'V'], ['Hand (pan)', 'H, or hold Space'], ['Sticky note', 'N'], ['Text', 'T'], ['Shapes', 'S'], ['Rectangle / circle', 'R / O'],
    ['Connection line', 'L'], ['Pen', 'P'], ['Eraser', 'E'], ['Frame', 'F'],
    ['Zoom in / out', '⌘+ / ⌘−, ⌘ scroll, pinch'], ['Zoom to fit', '⇧1'], ['Zoom to selection', '⇧2'], ['Zoom to 100%', '⇧0'],
    ['Undo / redo', '⌘Z / ⇧⌘Z'], ['Copy / cut / paste', '⌘C / ⌘X / ⌘V'], ['Duplicate', '⌘D, or Option-drag'], ['Select all', '⌘A'],
    ['Add or edit text on any object', 'Double-click it (any tool), or Enter'], ['Add sticky note', 'Double-click on empty board'], ['Stop a tool (tools stay on)', 'Esc or V'], ['Nudge', 'Arrows (⇧ for 10px)'], ['Lock / unlock', '⌘L'],
    ['Bring to front / send to back', '⌘] / ⌘['], ['Turn off snapping while dragging', 'Hold ⌘'], ['Move on one axis', 'Hold ⇧ while dragging'],
    ['Resize from center', 'Hold Option while resizing'], ['Add connected shape', 'Click a + dot on a selected shape'], ['Delete', 'Delete / Backspace'],
  ];
  return (
    <div className="modal-bg" onPointerDown={onClose}>
      <div className="modal shortcuts" onPointerDown={(e) => e.stopPropagation()}>
        <h3>Keyboard shortcuts</h3>
        <table><tbody>{rows.map(([a, b]) => <tr key={a}><td>{a}</td><td>{b}</td></tr>)}</tbody></table>
        <div className="row" style={{ marginTop: 16 }}><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

export { viewCenter };
