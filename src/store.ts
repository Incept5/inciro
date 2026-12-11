import { create } from 'zustand';
import type { BoardMeta, Camera, El, Peer, ShapeKind, Tool, User } from './types';
import type { Guide } from './geometry';

type Snap = Record<string, El | null>; // id -> state (null = absent)
interface Entry { before: Snap; after: Snap; sel: string[] }

export interface State {
  boardId: string | null;
  meta: BoardMeta | null;
  me: User | null;
  peers: Record<string, Peer>;
  status: 'connecting' | 'online' | 'offline';
  els: Record<string, El>;
  selected: string[];
  editingId: string | null;
  tool: Tool;
  shapeKind: ShapeKind;
  stickyColor: string;
  penColor: string;
  penWidth: number;
  connectorRoute: 'straight' | 'elbow' | 'curved';
  camera: Camera;
  guides: Guide[];
  undoStack: Entry[];
  redoStack: Entry[];
  snapToGrid: boolean;
  showGrid: boolean;
  showMinimap: boolean;
  hoverId: string | null;
  theme: 'light' | 'dark';
  docScroll: Record<string, number>; // how far each doc page is scrolled (page px, local only)
  docClick: { id: string; x: number; y: number } | null; // where a doc was double-clicked (page px)
  openEmbed: string | null; // the web page that is live on this screen (only 1, only for this person)
}

export const useStore = create<State>(() => ({
  boardId: null,
  meta: null,
  me: null,
  peers: {},
  status: 'connecting',
  els: {},
  selected: [],
  editingId: null,
  tool: 'select',
  shapeKind: 'rect',
  stickyColor: '#E4DBFB',
  penColor: 'ink',
  penWidth: 3,
  connectorRoute: 'elbow',
  camera: { x: -200, y: -150, zoom: 1 },
  guides: [],
  undoStack: [],
  redoStack: [],
  snapToGrid: false,
  showGrid: true,
  showMinimap: false,
  hoverId: null,
  theme: (localStorage.getItem('inciro.theme') as 'light' | 'dark') || 'light',
  docScroll: {},
  docClick: null,
  openEmbed: null,
}));

export const get = useStore.getState;
export const set = useStore.setState;

// ---------- network ----------
let sender: ((msg: unknown) => void) | null = null;
export function setSender(fn: ((msg: unknown) => void) | null) { sender = fn; }
/** Send a message on the board connection now (dropped when offline). */
export function send(msg: unknown) { sender?.(msg); }

let pendingPut: Record<string, El> = {};
let pendingDel = new Set<string>();
let flushTimer: number | null = null;
function queue(put: El[], del: string[]) {
  for (const e of put) { pendingPut[e.id] = e; pendingDel.delete(e.id); }
  for (const id of del) { pendingDel.add(id); delete pendingPut[id]; }
  if (flushTimer == null) flushTimer = window.setTimeout(flush, 40);
}
export function flush() {
  if (flushTimer != null) { clearTimeout(flushTimer); flushTimer = null; }
  const put = Object.values(pendingPut), del = [...pendingDel];
  if (!put.length && !del.length) return;
  pendingPut = {}; pendingDel = new Set();
  sender?.({ t: 'ops', put, del });
}

// ---------- core mutation ----------
export function applyRemote(put: El[], del: string[]) {
  const els = { ...get().els };
  for (const e of put) els[e.id] = e;
  for (const id of del) delete els[id];
  const s = get();
  const selected = s.selected.filter((id) => els[id]);
  set({ els, selected, editingId: s.editingId && els[s.editingId] ? s.editingId : null });
}

function applySnap(snap: Snap, send = true) {
  const els = { ...get().els };
  const put: El[] = [], del: string[] = [];
  for (const [id, v] of Object.entries(snap)) {
    if (v) { els[id] = v; put.push(v); } else if (els[id]) { delete els[id]; del.push(id); }
  }
  set({ els });
  if (send) queue(put, del);
}

/** Apply a change without recording history (drag in progress). */
export function live(changes: El[]) {
  applySnap(Object.fromEntries(changes.map((e) => [e.id, e])));
}

/** Snapshot the current state of some ids (for a later commitFrom). */
export function snapshot(ids: Iterable<string>): Snap {
  const els = get().els;
  const out: Snap = {};
  for (const id of ids) out[id] = els[id] ? els[id] : null;
  return out;
}

/** Remove elements without history (cancelled drafts). */
export function discard(ids: string[]) {
  applySnap(Object.fromEntries(ids.map((id) => [id, null])));
  flush();
}

/** Record history from a before-snapshot to the current state of the same ids. */
export function commitFrom(before: Snap) {
  const after = snapshot(Object.keys(before));
  const ids = Object.keys(before).filter((id) => before[id] !== after[id]);
  if (!ids.length) return;
  queue(ids.map((id) => after[id]).filter((e): e is El => !!e), ids.filter((id) => !after[id]));
  pushHistory({ before, after, sel: get().selected });
  flush();
}

function pushHistory(e: Entry) {
  const s = get();
  set({ undoStack: [...s.undoStack.slice(-199), e], redoStack: [] });
}

/** Apply a full change set with history. */
export function commit(after: Snap, select?: string[]) {
  const before = snapshot(Object.keys(after));
  applySnap(after);
  pushHistory({ before, after, sel: get().selected });
  if (select) set({ selected: select });
  flush();
}

export function putEls(list: El[], select?: string[]) {
  commit(Object.fromEntries(list.map((e) => [e.id, e])), select);
}

export function updateEls(ids: string[], fn: (e: El) => Partial<El> | null | undefined) {
  const els = get().els;
  const after: Snap = {};
  for (const id of ids) {
    const e = els[id];
    if (!e) continue;
    const patch = fn(e);
    if (patch) after[id] = { ...e, ...patch } as El;
  }
  if (Object.keys(after).length) commit(after);
}

export function removeEls(ids: string[]) {
  const els = get().els;
  const kill = new Set(ids.filter((id) => els[id] && !els[id].locked));
  // connectors attached to removed elements go too
  for (const e of Object.values(els)) {
    if (e.type === 'connector' && ((e.start.id && kill.has(e.start.id)) || (e.end.id && kill.has(e.end.id)))) kill.add(e.id);
  }
  if (!kill.size) return;
  commit(Object.fromEntries([...kill].map((id) => [id, null])), get().selected.filter((id) => !kill.has(id)));
}

export function undo() {
  const s = get();
  const e = s.undoStack[s.undoStack.length - 1];
  if (!e) return;
  applySnap(e.before);
  flush();
  const els = get().els;
  set({ undoStack: s.undoStack.slice(0, -1), redoStack: [...s.redoStack, e], selected: e.sel.filter((id) => els[id]), editingId: null });
}
export function redo() {
  const s = get();
  const e = s.redoStack[s.redoStack.length - 1];
  if (!e) return;
  applySnap(e.after);
  flush();
  const els = get().els;
  set({ redoStack: s.redoStack.slice(0, -1), undoStack: [...s.undoStack, e], selected: Object.keys(e.after).filter((id) => els[id]), editingId: null });
}

// ---------- helpers ----------
export function uid() {
  const a = new Uint8Array(10);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
}

export function topZ() {
  let z = 0;
  for (const e of Object.values(get().els)) z = Math.max(z, e.z);
  return z + 1;
}
export function bottomZ() {
  let z = 0;
  for (const e of Object.values(get().els)) z = Math.min(z, e.z);
  return z - 1;
}

export function setTool(tool: Tool) {
  set({ tool, editingId: tool === 'select' ? get().editingId : null });
}

export function select(ids: string[]) {
  set({ selected: ids });
  sender?.({ t: 'sel', ids });
}

export function setTheme(theme: 'light' | 'dark') {
  localStorage.setItem('inciro.theme', theme);
  document.documentElement.dataset.theme = theme;
  set({ theme });
}
