import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bold, Italic, Underline, Strikethrough, List, ListOrdered, IndentDecrease, IndentIncrease,
  AlignLeft, AlignCenter, AlignRight, RemoveFormatting, Undo2, Redo2, ChevronDown, Check, Quote,
} from 'lucide-react';
import { useEditor, useEditorState, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TextAlign from '@tiptap/extension-text-align';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import type { DocEl } from '../types';
import { get, live, set, useStore } from '../store';
import { toScreen, zoomAt } from '../actions';
import type { EditorView } from '@tiptap/pm/view';
import { joinDoc, leaveDoc, type DocRoom } from '../collab';

// An A4 page at 96 dpi. The page is laid out at this size and scaled to el.w.
export const PAGE_W = 794;
export const PAGE_H = 1123;

// ---------- sanitizer ----------
// Docs sync between people, so all HTML goes through an allowlist before it is rendered or saved.
const KEEP = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'LI', 'B', 'I', 'U', 'S', 'BR', 'BLOCKQUOTE', 'A', 'HR', 'CODE', 'PRE', 'SUB', 'SUP']);
const RENAME: Record<string, string> = { STRONG: 'B', EM: 'I', STRIKE: 'S', DEL: 'S', DIV: 'P', H5: 'H4', H6: 'H4' };
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD', 'TITLE', 'META', 'LINK', 'SVG', 'MATH', 'TEMPLATE', 'NOSCRIPT', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS']);
const BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'LI', 'BLOCKQUOTE', 'PRE']);

function cleanInto(src: Node, out: Node, doc: Document) {
  for (const n of Array.from(src.childNodes)) {
    if (n.nodeType === Node.TEXT_NODE) { out.appendChild(doc.createTextNode(n.textContent ?? '')); continue; }
    if (n.nodeType !== Node.ELEMENT_NODE) continue;
    const e = n as HTMLElement;
    const tag0 = e.tagName.toUpperCase();
    if (DROP.has(tag0)) continue;
    const tag = RENAME[tag0] ?? tag0;
    const st = e.style;
    // Google Docs wraps a whole paste in <b style="font-weight:normal">: that is not bold.
    const notBold = (tag === 'B') && /^(normal|[1-5]00)$/.test(st?.fontWeight ?? '');
    if (!KEEP.has(tag) || notBold) {
      // keep inline styling that a <span> carries, then unwrap
      let target: Node = out;
      if (tag0 === 'SPAN' && st) {
        if (st.fontWeight === 'bold' || Number(st.fontWeight) >= 600) target = target.appendChild(doc.createElement('b'));
        if (st.fontStyle === 'italic') target = target.appendChild(doc.createElement('i'));
        if ((st.textDecorationLine || st.textDecoration || '').includes('underline')) target = target.appendChild(doc.createElement('u'));
        if ((st.textDecorationLine || st.textDecoration || '').includes('line-through')) target = target.appendChild(doc.createElement('s'));
      }
      cleanInto(e, target, doc);
      continue;
    }
    const c = doc.createElement(tag.toLowerCase());
    if (BLOCKS.has(tag)) {
      const a = st?.textAlign || e.getAttribute('align') || '';
      if (a === 'center' || a === 'right' || a === 'justify') c.style.textAlign = a;
    }
    if (tag === 'A') {
      const href = e.getAttribute('href') ?? '';
      if (/^(https?:|mailto:)/i.test(href)) { c.setAttribute('href', href); c.setAttribute('target', '_blank'); c.setAttribute('rel', 'noopener noreferrer'); }
    }
    cleanInto(e, c, doc);
    out.appendChild(c);
  }
}

export function sanitize(html: string): string {
  if (!html) return '';
  const src = new DOMParser().parseFromString(html, 'text/html');
  const out = document.implementation.createHTMLDocument('');
  const root = out.createElement('div');
  cleanInto(src.body, root, out);
  return root.innerHTML;
}

// ---------- helpers ----------
function isEmptyHtml(html: string) {
  return !html || !html.replace(/<[^>]*>/g, '').trim();
}
// Safari draws absolutely positioned HTML inside SVG in the wrong place, so there the caret has no name tag.
const SAFARI = /^((?!chrome|chromium|android|crios|fxios).)*safari/i.test(navigator.userAgent);

// ---------- scrolling ----------
// A page keeps its size. Text longer than the page scrolls inside it (two-finger scroll over the page).
// The scroll position is local to each person. Units are page pixels (an A4 page is 794 wide).
const MARGIN = 96;
const contentH = new Map<string, number>(); // doc id -> height of its text

export function docScrollMax(el: DocEl): number {
  const view = el.h / (el.w / PAGE_W) - 2 * MARGIN;
  return Math.max(0, (contentH.get(el.id) ?? 0) - view);
}

/** Scroll a page by dy page pixels. Returns false when the page has nothing to scroll. */
export function scrollDoc(el: DocEl, dy: number): boolean {
  const max = docScrollMax(el);
  if (max <= 0) return false;
  const cur = get().docScroll[el.id] ?? 0;
  const next = Math.max(0, Math.min(max, cur + dy));
  if (next !== cur) set({ docScroll: { ...get().docScroll, [el.id]: next } });
  return true;
}

// ---------- page on the board ----------
// The page is laid out at A4 size (794 px wide) and scaled with an SVG transform, not a CSS one:
// Safari puts CSS-transformed HTML inside SVG at the wrong place on the screen.
// For the same reason the text scrolls with a negative margin, not a transform.
export function DocView({ el, editing }: { el: DocEl; editing: boolean }) {
  const s = el.w / PAGE_W;
  const h = el.h / s;
  const viewH = h - 2 * MARGIN;
  const html = useMemo(() => sanitize(el.html), [el.html]);
  const scroll = useStore((st) => st.docScroll[el.id] ?? 0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [textH, setTextH] = useState(0);

  // measure the text, so the scroll stops at its end
  useLayoutEffect(() => {
    const n = bodyRef.current;
    if (!n) return;
    const upd = () => {
      const th = n.offsetHeight;
      contentH.set(el.id, th);
      setTextH(th);
      const max = Math.max(0, th - viewH);
      if ((get().docScroll[el.id] ?? 0) > max) set({ docScroll: { ...get().docScroll, [el.id]: max } });
    };
    upd();
    const ro = new ResizeObserver(upd);
    ro.observe(n);
    return () => ro.disconnect();
  }, [el.id, viewH, editing, html]);

  useLayoutEffect(() => {
    if (!editing) return;
    // zoom in so the page is readable while you write; keep the double-clicked point under the pointer
    const cam = get().camera;
    const vw = window.innerWidth;
    if (el.w * cam.zoom < 520) {
      const z = Math.min(4, Math.min(PAGE_W, vw - 160) / el.w);
      const click = get().docClick;
      if (click && click.id === el.id) {
        const sp = toScreen(el.x + click.x * s, el.y + click.y * s, cam);
        zoomAt(z, sp.x, sp.y);
      } else {
        set({ camera: { zoom: z, x: el.x + el.w / 2 - vw / 2 / z, y: el.y - 90 / z } });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const over = textH > viewH + 1;
  const thumbH = over ? Math.max(40, (viewH * viewH) / textH) : 0;
  const thumbY = over ? MARGIN + (scroll / (textH - viewH)) * (viewH - thumbH) : 0;
  return (
    <g data-id={el.id} transform={`translate(${el.x},${el.y}) scale(${s})`}>
      <rect x={2} y={4} width={PAGE_W - 4} height={h - 2} fill="rgba(20,10,60,.18)" filter="url(#stickyShadow)" />
      {/* the paper is SVG, not CSS: Safari does not always paint CSS backgrounds inside SVG */}
      <rect width={PAGE_W} height={h} fill="#ffffff" />
      <foreignObject width={PAGE_W} height={h} style={{ pointerEvents: editing ? 'auto' : 'none' }}>
        <div className="doc-page" style={{ height: h }}>
          <div className="doc-view" style={{ height: viewH }}>
            <div ref={bodyRef} style={{ marginTop: -scroll }}>
              {editing ? (
                <DocEditor el={el} html={html} />
              ) : isEmptyHtml(html) ? (
                <div className="doc-body doc-empty">Double-click to write</div>
              ) : (
                <div className="doc-body" dangerouslySetInnerHTML={{ __html: html }} />
              )}
            </div>
          </div>
        </div>
      </foreignObject>
      {over && <rect x={PAGE_W - 16} y={thumbY} width={7} height={thumbH} rx={3.5} fill="rgba(29,22,64,.28)" style={{ pointerEvents: 'none' }} />}
      {!editing && <rect width={PAGE_W} height={h} fill="rgba(0,0,0,0)" />}
    </g>
  );
}

/** Joins the shared document for this page, then shows the editor once it has the latest text. */
function DocEditor({ el, html }: { el: DocEl; html: string }) {
  const room = useMemo(() => joinDoc(el.id), [el.id]);
  const [synced, setSynced] = useState(room.synced);
  useEffect(() => {
    const f = () => setSynced(true);
    room.listeners.add(f);
    if (room.synced) setSynced(true);
    return () => { room.listeners.delete(f); leaveDoc(el.id); };
  }, [room, el.id]);
  if (!synced) return <div className="doc-body" style={{ opacity: 0.6 }} dangerouslySetInnerHTML={{ __html: html }} />;
  return <LiveEditor el={el} room={room} html={html} />;
}

/** Scroll the page so the caret stays inside it while you type. */
function keepCaretVisible(view: EditorView, id: string) {
  const el = get().els[id];
  if (!el || el.type !== 'doc') return;
  const box = view.dom.closest('.doc-view')?.getBoundingClientRect();
  if (!box) return;
  let c;
  try { c = view.coordsAtPos(view.state.selection.head); } catch { return; }
  const k = (box.height || 1) / (el.h / (el.w / PAGE_W) - 2 * MARGIN); // screen px per page px
  const pad = 24 * k;
  if (c.bottom > box.bottom - pad) scrollDoc(el, (c.bottom - box.bottom + pad) / k);
  else if (c.top < box.top + pad) scrollDoc(el, (c.top - box.top - pad) / k);
}

function LiveEditor({ el, room, html }: { el: DocEl; room: DocRoom; html: string }) {
  const timer = useRef<number | null>(null);
  const me = useStore((s) => s.me);

  /** Save the page as HTML on the board, so people who are not editing see it too. */
  const push = (ed: Editor) => {
    const cur = get().els[el.id];
    if (!cur || cur.type !== 'doc') return;
    const nextHtml = sanitize(ed.getHTML());
    if (nextHtml !== cur.html) live([{ ...cur, html: nextHtml }]);
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ undoRedo: false, heading: { levels: [1, 2, 3, 4] }, link: { openOnClick: false }, dropcursor: false }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Collaboration.configure({ document: room.doc }),
      CollaborationCaret.configure({
        provider: { awareness: room.awareness },
        user: { name: me?.name?.split(' ')[0] || me?.email || 'Someone', color: me?.color || '#633fc4' },
        render: (user: { name: string; color: string }) => {
          const c = document.createElement('span');
          c.className = SAFARI ? 'collab-caret' : 'collab-caret tagged';
          c.style.borderColor = user.color;
          if (SAFARI) c.title = user.name;
          else {
            const l = document.createElement('span');
            l.className = 'collab-caret-label';
            l.style.background = user.color;
            l.textContent = user.name;
            c.appendChild(l);
          }
          return c;
        },
      }),
    ],
    editorProps: {
      attributes: { class: 'doc-body', spellcheck: 'true' },
      // the board must not scroll; the page scrolls its own text instead
      handleScrollToSelection: (view) => { keepCaretVisible(view, el.id); return true; },
    },
    onCreate: ({ editor: ed }) => {
      if (room.seed && ed.isEmpty && !isEmptyHtml(html)) ed.commands.setContent(html);
      room.seed = false;
      // put the caret where the page was double-clicked
      const click = get().docClick;
      set({ docClick: null });
      let pos: number | null = null;
      if (click && click.id === el.id) {
        const cur = get().els[el.id];
        if (cur) {
          const sp = toScreen(cur.x + click.x * (cur.w / PAGE_W), cur.y + click.y * (cur.w / PAGE_W));
          const r = document.querySelector('svg.canvas')?.getBoundingClientRect();
          pos = ed.view.posAtCoords({ left: sp.x + (r?.left ?? 0), top: sp.y + (r?.top ?? 0) })?.pos ?? null;
        }
      }
      if (pos != null) ed.chain().setTextSelection(pos).focus(undefined, { scrollIntoView: false }).run();
      else ed.commands.focus('end', { scrollIntoView: false });
    },
    onUpdate: ({ editor: ed }) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = window.setTimeout(() => push(ed), 400);
    },
    onBlur: ({ editor: ed, event }) => {
      const to = event.relatedTarget as HTMLElement | null;
      if (to?.closest?.('.doc-toolbar')) return;
      // switching to another window keeps the page open; clicking elsewhere on the board closes it
      if (!document.hasFocus()) { push(ed); return; }
      if (timer.current) clearTimeout(timer.current);
      push(ed);
      if (get().editingId === el.id) set({ editingId: null });
    },
  });

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (editor && !editor.isDestroyed) push(editor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); editor?.commands.blur(); }
      }}
    >
      <EditorContent editor={editor} />
      {editor && createPortal(<DocToolbar el={el} editor={editor} />, document.body)}
    </div>
  );
}

// ---------- formatting toolbar (shown while a page is open) ----------
const STYLES: { level: 0 | 1 | 2 | 3; label: string; cls: string }[] = [
  { level: 0, label: 'Normal text', cls: 'p' },
  { level: 1, label: 'Title', cls: 'h1' },
  { level: 2, label: 'Heading', cls: 'h2' },
  { level: 3, label: 'Subheading', cls: 'h3' },
];

function DocToolbar({ el, editor }: { el: DocEl; editor: Editor }) {
  const camera = useStore((s) => s.camera);
  const live = useStore((s) => s.els[el.id]) as DocEl | undefined;
  const [menu, setMenu] = useState(false);
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      level: ([1, 2, 3, 4].find((l) => e.isActive('heading', { level: l })) ?? 0) as number,
      quote: e.isActive('blockquote'),
      b: e.isActive('bold'), i: e.isActive('italic'), u: e.isActive('underline'), s: e.isActive('strike'),
      ul: e.isActive('bulletList'), ol: e.isActive('orderedList'),
      center: e.isActive({ textAlign: 'center' }), right: e.isActive({ textAlign: 'right' }),
    }),
  });
  const cur = live ?? el;
  const top = toScreen(cur.x + cur.w / 2, cur.y, camera);
  const pos = { left: Math.max(330, Math.min(window.innerWidth - 330, top.x)), top: Math.max(68, top.y - 14) };
  const c = () => editor.chain().focus(undefined, { scrollIntoView: false });

  // mousedown preventDefault keeps the caret in the page
  const keep = (e: React.MouseEvent | React.PointerEvent) => { e.preventDefault(); e.stopPropagation(); };
  const b = (on: boolean, title: string, icon: React.ReactNode, run: () => void) => (
    <button className={`icon-btn sm ${on ? 'active' : ''}`} title={title} onMouseDown={keep} onClick={run}>{icon}</button>
  );
  const label = st.quote ? 'Quote' : (STYLES.find((x) => x.level === st.level)?.label ?? 'Heading');

  return (
    <div className="panel doc-toolbar" style={pos} onPointerDown={(e) => e.stopPropagation()} onMouseDown={keep} onDoubleClick={(e) => e.stopPropagation()}>
      {b(false, 'Undo (⌘Z)', <Undo2 size={17} />, () => c().undo().run())}
      {b(false, 'Redo (⇧⌘Z)', <Redo2 size={17} />, () => c().redo().run())}
      <div className="vsep" />
      <div style={{ position: 'relative' }}>
        <button className="doc-style-btn" onMouseDown={keep} onClick={() => setMenu(!menu)} title="Text style">
          <span>{label}</span><ChevronDown size={14} />
        </button>
        {menu && (
          <div className="panel doc-style-menu" onMouseDown={keep}>
            {STYLES.map((x) => (
              <button key={x.cls} className={`doc-style-item ${x.cls}`} onMouseDown={keep}
                onClick={() => { if (x.level) c().setHeading({ level: x.level as 1 | 2 | 3 }).run(); else c().setParagraph().run(); setMenu(false); }}>
                <span className="tick">{st.level === x.level && !st.quote && <Check size={14} />}</span>
                <span className={`doc-sample ${x.cls}`}>{x.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="vsep" />
      {b(st.b, 'Bold (⌘B)', <Bold size={17} />, () => c().toggleBold().run())}
      {b(st.i, 'Italic (⌘I)', <Italic size={17} />, () => c().toggleItalic().run())}
      {b(st.u, 'Underline (⌘U)', <Underline size={17} />, () => c().toggleUnderline().run())}
      {b(st.s, 'Strikethrough (⇧⌘S)', <Strikethrough size={17} />, () => c().toggleStrike().run())}
      <div className="vsep" />
      {b(st.ul, 'Bulleted list (⇧⌘8)', <List size={17} />, () => c().toggleBulletList().run())}
      {b(st.ol, 'Numbered list (⇧⌘7)', <ListOrdered size={17} />, () => c().toggleOrderedList().run())}
      {b(st.quote, 'Quote (⇧⌘B)', <Quote size={17} />, () => c().toggleBlockquote().run())}
      {b(false, 'Decrease indent (⇧Tab)', <IndentDecrease size={17} />, () => c().liftListItem('listItem').run())}
      {b(false, 'Increase indent (Tab)', <IndentIncrease size={17} />, () => c().sinkListItem('listItem').run())}
      <div className="vsep" />
      {b(!st.center && !st.right, 'Align left', <AlignLeft size={17} />, () => c().setTextAlign('left').run())}
      {b(st.center, 'Center', <AlignCenter size={17} />, () => c().setTextAlign('center').run())}
      {b(st.right, 'Align right', <AlignRight size={17} />, () => c().setTextAlign('right').run())}
      <div className="vsep" />
      {b(false, 'Clear formatting', <RemoveFormatting size={17} />, () => c().unsetAllMarks().clearNodes().run())}
      <button className="doc-done" onMouseDown={keep} onClick={() => editor.commands.blur()}>Done</button>
    </div>
  );
}
