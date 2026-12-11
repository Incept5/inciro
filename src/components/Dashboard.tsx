import { useEffect, useState } from 'react';
import { Plus, MoreHorizontal, Moon, Sun, LogOut, Search, Lock } from 'lucide-react';
import { BoardSettings } from './BoardSettings';
import type { BoardMeta, User } from '../types';
import { useStore, setTheme } from '../store';

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}

function Thumb({ b }: { b: BoardMeta }) {
  const p = b.preview ?? [];
  if (!p.length) return <div className="thumb" />;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const [x, y, w, h] of p) { x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x + w); y2 = Math.max(y2, y + h); }
  const pad = Math.max(x2 - x1, y2 - y1) * 0.08 + 10;
  return (
    <div className="thumb">
      <svg viewBox={`${x1 - pad} ${y1 - pad} ${x2 - x1 + pad * 2} ${y2 - y1 + pad * 2}`} preserveAspectRatio="xMidYMid meet">
        {p.map(([x, y, w, h, c], i) => <rect key={i} x={x} y={y} width={w} height={h} fill={c === 'paper' ? '#ffffff' : c === 'ink' ? '#1d1640' : c} stroke="#b9b3d6" strokeWidth={Math.max(1, (x2 - x1) / 300)} />)}
      </svg>
    </div>
  );
}

export function Dashboard({ navigate, me }: { navigate: (p: string) => void; me: User | null }) {
  const [boards, setBoards] = useState<BoardMeta[] | null>(null);
  const [q, setQ] = useState('');
  const [menu, setMenu] = useState<string | null>(null);
  const [settings, setSettings] = useState<(BoardMeta & { _delete?: boolean }) | null>(null);
  const [tab, setTab] = useState<'active' | 'archived'>('active');
  const [toast, setToast] = useState('');
  const onToast = (t: string) => { setToast(t); window.setTimeout(() => setToast(''), 2600); };
  const mine = (b: BoardMeta) => !!me && b.owner === me.email;
  const setArchived = async (b: BoardMeta, archived: boolean) => {
    const r = await fetch(`/api/boards/${b.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived }) });
    if (r.ok) { onToast(archived ? `“${b.name}” is archived.` : `“${b.name}” is back in the list.`); load(); }
  };
  const theme = useStore((s) => s.theme);

  const load = () => fetch('/api/boards').then((r) => r.json()).then(setBoards);
  useEffect(() => {
    load(); document.title = 'Inciro';
    const flash = sessionStorage.getItem('inciro.flash');
    if (flash) { sessionStorage.removeItem('inciro.flash'); setToast(flash); window.setTimeout(() => setToast(''), 5000); }
  }, []);
  useEffect(() => {
    const h = () => setMenu(null);
    window.addEventListener('pointerdown', h);
    return () => window.removeEventListener('pointerdown', h);
  }, []);

  const create = async () => {
    const r = await fetch('/api/boards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Untitled board' }) });
    const m = await r.json();
    navigate('/b/' + m.id);
  };

  const archivedCount = (boards ?? []).filter((b) => b.archived).length;
  const list = (boards ?? []).filter((b) => !!b.archived === (tab === 'archived') && b.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="dash">
      <div className="dash-top">
        <div className="logo">
          <span className="logo-mark"><svg width="16" height="16" viewBox="0 0 64 64"><path d="M32 6l6.5 19.5L58 32l-19.5 6.5L32 58l-6.5-19.5L6 32l19.5-6.5z" fill="currentColor" /></svg></span>
          Inciro
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button className="icon-btn sm" title="Theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
          {me && <div className="avatar" style={{ background: me.color, marginLeft: 0 }} title={me.email}>{me.name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</div>}
          <button className="icon-btn sm" title="Sign out" onClick={async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.href = '/login'; }}><LogOut size={18} /></button>
        </div>
      </div>
      <div className="dash-main">
        <h1>Boards</h1>
        <p className="sub">Boards are open to everyone at incept5.com, unless the owner makes them private <Lock size={13} style={{ verticalAlign: -1 }} />.</p>
        <div className="dash-tabs">
          <button className={tab === 'active' ? 'on' : ''} onClick={() => setTab('active')}>Boards</button>
          <button className={tab === 'archived' ? 'on' : ''} onClick={() => setTab('archived')}>Archived{archivedCount ? ` (${archivedCount})` : ''}</button>
        </div>
        <div className="dash-actions">
          <button className="btn" onClick={create}><Plus size={16} /> New board</button>
          <div style={{ position: 'relative' }}>
            <Search size={16} style={{ position: 'absolute', left: 10, top: 11, color: 'var(--text-3)' }} />
            <input className="search" style={{ paddingLeft: 32 }} placeholder="Search boards" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {boards === null ? <div className="empty">Loading…</div> : (
          <div className="cards">
            {tab === 'archived' && !list.length && <div className="empty">No archived boards. The owner of a board can archive it from its ⋯ menu.</div>}
            {tab === 'active' && <div className="card new" onClick={create}><div style={{ textAlign: 'center' }}><Plus size={28} /><div>New board</div></div></div>}
            {list.map((b) => (
              <div key={b.id} className="card" onClick={() => navigate('/b/' + b.id)}>
                <Thumb b={b} />
                <div className="info">
                  <div className="title">{b.visibility === 'private' && <Lock size={13} className="lock" />}{b.name}</div>
                  <div className="meta">Changed {ago(b.updatedAt)}{b.updatedBy ? ` by ${b.updatedBy.split('@')[0]}` : ''}</div>
                  <div className="meta">{mine(b) ? 'Owned by you' : `Owner: ${b.owner.split('@')[0]}`}{b.visibility === 'private' ? ` · Private, ${b.members.length + 1} ${b.members.length ? 'people' : 'person'}` : ''}</div>
                </div>
                <button className="icon-btn sm more" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setMenu(menu === b.id ? null : b.id); }}><MoreHorizontal size={16} /></button>
                {menu === b.id && (
                  <div className="menu" style={{ top: 44, right: 8 }} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
                    <button onClick={() => window.open('/b/' + b.id, '_blank')}>Open in new tab</button>
                    <button onClick={async () => { setMenu(null); await fetch(`/api/boards/${b.id}/duplicate`, { method: 'POST' }); load(); }}>Duplicate</button>
                    <button onClick={() => { setMenu(null); setSettings(b); }}>{mine(b) ? 'Settings and sharing' : 'Who can open it'}</button>
                    {mine(b) && (
                      <>
                        <button onClick={() => { setMenu(null); setArchived(b, !b.archived); }}>{b.archived ? 'Restore from archive' : 'Archive'}</button>
                        <div className="msep" />
                        <button className="danger" onClick={() => { setMenu(null); setSettings({ ...b, _delete: true }); }}>Delete…</button>
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {settings && (
        <BoardSettings meta={boards?.find((b) => b.id === settings.id) ?? settings} me={me?.email} onToast={onToast}
          startDelete={!!settings._delete}
          onClose={() => setSettings(null)}
          onChange={(m) => setBoards((bs) => bs?.map((b) => (b.id === m.id ? { ...b, ...m } : b)) ?? null)}
          onDeleted={() => { setSettings(null); load(); }} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
