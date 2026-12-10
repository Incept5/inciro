// Live co-editing of doc pages. Each page has its own Yjs document (a CRDT: edits from many people
// merge without conflicts). Updates go over the board's WebSocket; the server keeps and saves the state.
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import { send } from './store';

export interface DocRoom {
  id: string;
  doc: Y.Doc;
  awareness: Awareness;
  synced: boolean;
  /** true when this client must fill the empty shared doc from the saved HTML */
  seed: boolean;
  refs: number;
  listeners: Set<() => void>;
}

const REMOTE = 'remote';
const rooms = new Map<string, DocRoom>();

export function b64(u: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

function sendAwareness(r: DocRoom, ids: number[]) {
  send({ t: 'yaw', id: r.id, u: b64(encodeAwarenessUpdate(r.awareness, ids)) });
}

export function joinDoc(id: string): DocRoom {
  const had = rooms.get(id);
  if (had) { had.refs++; return had; }
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const r: DocRoom = { id, doc, awareness, synced: false, seed: false, refs: 1, listeners: new Set() };
  doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== REMOTE) send({ t: 'yupd', id, u: b64(u) });
  });
  awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin === REMOTE) return;
    sendAwareness(r, [...added, ...updated, ...removed]);
  });
  rooms.set(id, r);
  send({ t: 'yjoin', id, sv: b64(Y.encodeStateVector(doc)) });
  return r;
}

export function leaveDoc(id: string) {
  const r = rooms.get(id);
  if (!r) return;
  if (--r.refs > 0) return;
  removeAwarenessStates(r.awareness, [r.doc.clientID], 'leave');
  send({ t: 'yleave', id });
  r.awareness.destroy();
  r.doc.destroy();
  rooms.delete(id);
}

export function onCollabMessage(m: { t: string; id: string; u?: string; sv?: string; seed?: boolean }) {
  const r = rooms.get(m.id);
  if (!r) return;
  if (m.t === 'ysync') {
    if (m.u) Y.applyUpdate(r.doc, unb64(m.u), REMOTE);
    // send what the server does not have yet (edits made while offline)
    if (m.sv) {
      const diff = Y.encodeStateAsUpdate(r.doc, unb64(m.sv));
      if (diff.length > 2) send({ t: 'yupd', id: r.id, u: b64(diff) });
    }
    r.seed = !!m.seed;
    r.synced = true;
    if (r.awareness.getLocalState()) sendAwareness(r, [r.doc.clientID]);
    r.listeners.forEach((f) => f());
  } else if (m.t === 'yupd' && m.u) {
    Y.applyUpdate(r.doc, unb64(m.u), REMOTE);
  } else if (m.t === 'yaw' && m.u) {
    applyAwarenessUpdate(r.awareness, unb64(m.u), REMOTE);
  } else if (m.t === 'ypeer') {
    // someone opened this page: tell them where our caret is
    if (r.awareness.getLocalState()) sendAwareness(r, [r.doc.clientID]);
  }
}

/** After a reconnect, join every open page again. */
export function collabReconnect() {
  for (const r of rooms.values()) send({ t: 'yjoin', id: r.id, sv: b64(Y.encodeStateVector(r.doc)) });
}
