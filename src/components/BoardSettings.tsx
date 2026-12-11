// Board settings: name, who can open it, archive, delete. Only the owner can change them; others can read them.
import { useState } from 'react';
import { Archive, ArchiveRestore, Globe2, Link2, Lock, Trash2, X } from 'lucide-react';
import type { BoardMeta } from '../types';

const DOMAIN = 'incept5.com';

async function patch(id: string, body: Partial<BoardMeta>): Promise<BoardMeta> {
  const r = await fetch(`/api/boards/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'The change was not saved.');
  return j;
}

export function BoardSettings({ meta, me, onClose, onChange, onDeleted, onToast, startDelete = false }: {
  meta: BoardMeta;
  startDelete?: boolean;
  me: string | undefined;
  onClose: () => void;
  onChange: (m: BoardMeta) => void;
  onDeleted: () => void;
  onToast: (s: string) => void;
}) {
  const owner = me === meta.owner;
  const [name, setName] = useState(meta.name);
  const [email, setEmail] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(startDelete);
  const [typed, setTyped] = useState('');

  const save = async (body: Partial<BoardMeta>) => {
    setBusy(true); setErr('');
    try { onChange(await patch(meta.id, body)); return true; } catch (e) { setErr((e as Error).message); return false; } finally { setBusy(false); }
  };
  const addEmail = async () => {
    let e = email.trim().toLowerCase();
    if (!e) return;
    if (!e.includes('@')) e += '@' + DOMAIN;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { setErr('That is not an email address.'); return; }
    if (!e.endsWith('@' + DOMAIN)) { setErr(`Only @${DOMAIN} emails can sign in to Inciro.`); return; }
    if (e === meta.owner || meta.members.includes(e)) { setEmail(''); return; }
    if (await save({ members: [...meta.members, e] })) setEmail('');
  };
  const del = async () => {
    setBusy(true);
    const r = await fetch(`/api/boards/${meta.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: typed }) });
    setBusy(false);
    if (!r.ok) { setErr((await r.json().catch(() => ({}))).error || 'The board was not deleted.'); return; }
    onToast(`“${meta.name}” was deleted.`);
    onDeleted();
  };
  const nameMatches = typed.trim() === meta.name.trim() && typed.trim() !== '';

  if (deleting) {
    return (
      <div className="modal-bg" onPointerDown={() => (startDelete ? onClose() : setDeleting(false))}>
        <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
          <h3>Delete “{meta.name}”?</h3>
          <p>The board goes away for everyone who can open it. To archive it instead, cancel and choose <b>Archive</b>.</p>
          <label className="bs-label" htmlFor="bs-confirm">Type <b>{meta.name}</b> to confirm</label>
          <input id="bs-confirm" className="bs-input" autoFocus value={typed} placeholder={meta.name} autoComplete="off"
            onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && nameMatches) del(); if (e.key === 'Escape') (startDelete ? onClose() : setDeleting(false)); }} />
          {err && <div className="bs-err">{err}</div>}
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn ghost" onClick={() => { if (startDelete) onClose(); setDeleting(false); setTyped(''); }}>Cancel</button>
            <button className="btn danger" disabled={!nameMatches || busy} onClick={del}><Trash2 size={16} /> Delete forever</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-bg" onPointerDown={onClose}>
      <div className="modal bs" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="bs-head">
          <h3>Board settings</h3>
          <button className="icon-btn sm" title="Close" onClick={onClose}><X size={18} /></button>
        </div>
        {!owner && <div className="bs-note">Only the owner, <b>{meta.owner}</b>, can change these settings.</div>}

        <label className="bs-label" htmlFor="bs-name">Name</label>
        <input id="bs-name" className="bs-input" value={name} disabled={!owner} maxLength={120}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => { const n = name.trim(); if (owner && n && n !== meta.name) save({ name: n }); else setName(meta.name); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />

        <div className="bs-label">Who can open it</div>
        <div className="bs-vis">
          <button className={meta.visibility === 'team' ? 'on' : ''} disabled={!owner || busy} onClick={() => meta.visibility !== 'team' && save({ visibility: 'team' })}>
            <Globe2 size={18} /><span><b>Everyone at {DOMAIN}</b><small>Anyone who signs in can find, open and edit it</small></span>
          </button>
          <button className={meta.visibility === 'private' ? 'on' : ''} disabled={!owner || busy} onClick={() => meta.visibility !== 'private' && save({ visibility: 'private' })}>
            <Lock size={18} /><span><b>Private</b><small>Only you and the people below can open and edit it</small></span>
          </button>
        </div>

        {meta.visibility === 'private' && (
          <div className="bs-people">
            <div className="bs-person"><span>{meta.owner}</span><span className="bs-role">Owner</span></div>
            {meta.members.map((m) => (
              <div key={m} className="bs-person">
                <span>{m}</span>
                {owner ? <button className="bs-remove" title={`Remove ${m}`} disabled={busy} onClick={() => save({ members: meta.members.filter((x) => x !== m) })}>Remove</button> : <span className="bs-role">Can edit</span>}
              </div>
            ))}
            {owner && (
              <div className="bs-add">
                <input className="bs-input" placeholder={`name@${DOMAIN}`} value={email}
                  onChange={(e) => { setEmail(e.target.value); setErr(''); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') addEmail(); }} />
                <button className="btn" disabled={busy || !email.trim()} onClick={addEmail}>Add</button>
              </div>
            )}
          </div>
        )}
        {err && <div className="bs-err">{err}</div>}

        <div className="bs-foot">
          <button className="btn ghost" onClick={() => { navigator.clipboard.writeText(`${location.origin}/b/${meta.id}`); onToast(meta.visibility === 'private' ? 'Link copied. Only the people on the list can open it.' : `Link copied. Anyone with an @${DOMAIN} email can open it.`); }}>
            <Link2 size={16} /> Copy link
          </button>
          <span style={{ flex: 1 }} />
          {owner && (
            <>
              <button className="btn ghost" disabled={busy} onClick={async () => { if (await save({ archived: !meta.archived })) onToast(meta.archived ? 'The board is back in the list.' : 'The board is archived. Find it under “Archived”.'); }}>
                {meta.archived ? <><ArchiveRestore size={16} /> Restore</> : <><Archive size={16} /> Archive</>}
              </button>
              <button className="btn ghost danger-text" onClick={() => { setErr(''); setDeleting(true); }}><Trash2 size={16} /> Delete</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
