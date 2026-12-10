import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Bold, Italic, Underline, Strikethrough, List, ListOrdered, IndentDecrease, IndentIncrease,
  AlignLeft, AlignCenter, AlignRight, RemoveFormatting, Undo2, Redo2, ChevronDown, Check, Quote,
} from 'lucide-react';
import type { DocEl } from '../types';
import { commitFrom, get, live, set, snapshot, useStore } from '../store';
import { toScreen } from '../actions';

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

// ---------- editing helpers ----------
function exec(cmd: string, value?: string) {
  document.execCommand(cmd, false, value);
}

function currentBlock(root: HTMLElement): HTMLElement | null {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  let n: Node | null = sel.getRangeAt(0).startContainer;
  while (n && n !== root) {
    if (n.nodeType === 1 && BLOCKS.has((n as HTMLElement).tagName)) return n as HTMLElement;
    n = n.parentNode;
  }
  return null;
}

/** Markdown-style shortcuts typed at the start of a line, then space: #, ##, ###, -, *, 1., > */
function markdownShortcut(root: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const r = sel.getRangeAt(0);
  const block = currentBlock(root) ?? root;
  if (block.tagName === 'LI') return false;
  const pre = document.createRange();
  pre.setStart(block, 0);
  pre.setEnd(r.startContainer, r.startOffset);
  const t = pre.toString();
  const act = ({ '#': 'h2', '##': 'h3', '###': 'h4', '-': 'ul', '*': 'ul', '1.': 'ol', '>': 'blockquote' } as Record<string, string>)[t];
  if (!act) return false;
  sel.removeAllRanges();
  sel.addRange(pre);
  exec('delete');
  if (act === 'ul') exec('insertUnorderedList');
  else if (act === 'ol') exec('insertOrderedList');
  else exec('formatBlock', `<${act}>`);
  return true;
}

function pagesHeight(contentH: number) {
  return Math.max(1, Math.ceil((contentH - 1) / PAGE_H)) * PAGE_H;
}

// ---------- page on the board ----------
export function DocView({ el, editing }: { el: DocEl; editing: boolean }) {
  const s = el.w / PAGE_W;
  const innerH = el.h / s;
  const html = useMemo(() => sanitize(el.html), [el.html]);
  const pageRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [liveH, setLiveH] = useState<number | null>(null);
  const before = useRef<ReturnType<typeof snapshot> | null>(null);
  const timer = useRef<number | null>(null);

  const measure = () => {
    const body = pageRef.current?.querySelector<HTMLElement>('.doc-body');
    return pagesHeight(body ? body.offsetHeight + 2 * 96 : innerH);
  };

  /** Send the current text to the board (and to other people) without an undo step. */
  const push = () => {
    const cur = get().els[el.id];
    if (!cur || cur.type !== 'doc' || !bodyRef.current) return;
    const nextHtml = sanitize(bodyRef.current.innerHTML);
    const nextH = measure() * (cur.w / PAGE_W);
    if (nextHtml !== cur.html || Math.abs(nextH - cur.h) > 0.5) live([{ ...cur, html: nextHtml, h: nextH }]);
  };

  useLayoutEffect(() => {
    if (!editing || !bodyRef.current) return;
    const b = bodyRef.current;
    before.current = snapshot([el.id]);
    b.innerHTML = html || '<p><br></p>';
    b.focus({ preventScroll: true });
    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* ignore */ }
    // put the caret at the end
    const r = document.createRange();
    r.selectNodeContents(b);
    r.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    setLiveH(measure());
    // zoom in so the page is readable while you write
    const cam = get().camera;
    const vw = window.innerWidth;
    if (el.w * cam.zoom < 520) {
      const z = Math.min(4, Math.min(PAGE_W, vw - 160) / el.w);
      set({ camera: { zoom: z, x: el.x + el.w / 2 - vw / 2 / z, y: el.y - 90 / z } });
    }
    return () => { if (timer.current) clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const finish = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    push();
    if (before.current) commitFrom(before.current);
    before.current = null;
    setLiveH(null);
    if (get().editingId === el.id) set({ editingId: null });
  };

  const h = editing ? (liveH ?? innerH) : innerH;
  return (
    <g data-id={el.id} transform={`translate(${el.x},${el.y})`}>
      <rect x={2 * s} y={4 * s} width={el.w - 4 * s} height={h * s - 2 * s} fill="rgba(20,10,60,.18)" filter="url(#stickyShadow)" />
      <foreignObject width={el.w} height={h * s} style={{ overflow: 'visible', pointerEvents: editing ? 'auto' : 'none' }}>
        <div ref={pageRef} className="doc-page" style={{ transform: `scale(${s})`, minHeight: h }}>
          {editing ? (
            <div
              ref={bodyRef}
              className="doc-body"
              data-doc-editor={el.id}
              contentEditable
              suppressContentEditableWarning
              spellCheck
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                const mod = e.metaKey || e.ctrlKey;
                if (e.key === 'Escape') { e.preventDefault(); bodyRef.current?.blur(); return; }
                if (e.key === ' ' && !mod && bodyRef.current && markdownShortcut(bodyRef.current)) { e.preventDefault(); return; }
                if (e.key === 'Tab') {
                  e.preventDefault();
                  if (bodyRef.current && currentBlock(bodyRef.current)?.tagName === 'LI') exec(e.shiftKey ? 'outdent' : 'indent');
                  else if (!e.shiftKey) exec('insertText', '    ');
                  return;
                }
                if (mod && e.shiftKey && (e.key === '7' || e.key === '&')) { e.preventDefault(); exec('insertOrderedList'); return; }
                if (mod && e.shiftKey && (e.key === '8' || e.key === '*')) { e.preventDefault(); exec('insertUnorderedList'); return; }
                if (mod && e.altKey && /^Digit[0-4]$/.test(e.code)) {
                  e.preventDefault();
                  exec('formatBlock', ['<p>', '<h1>', '<h2>', '<h3>', '<h4>'][Number(e.code.slice(5))]);
                }
              }}
              onPaste={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const rich = e.clipboardData.getData('text/html');
                if (rich) exec('insertHTML', sanitize(rich));
                else exec('insertText', e.clipboardData.getData('text/plain'));
              }}
              onInput={() => {
                setLiveH(measure());
                if (timer.current) clearTimeout(timer.current);
                timer.current = window.setTimeout(push, 600);
              }}
              onBlur={() => {
                // switching to another window keeps the doc open; clicking elsewhere on the board closes it
                if (!document.hasFocus()) { push(); return; }
                finish();
              }}
            />
          ) : html ? (
            <div className="doc-body" dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <div className="doc-body doc-empty">Double-click to write</div>
          )}
        </div>
      </foreignObject>
      {!editing && <rect width={el.w} height={el.h} fill="rgba(0,0,0,0)" />}
    </g>
  );
}

// ---------- formatting toolbar (shown while a doc is open) ----------
const STYLES: { tag: string; label: string }[] = [
  { tag: 'p', label: 'Normal text' },
  { tag: 'h1', label: 'Title' },
  { tag: 'h2', label: 'Heading 1' },
  { tag: 'h3', label: 'Heading 2' },
  { tag: 'h4', label: 'Heading 3' },
];

export function DocToolbar({ id }: { id: string }) {
  const el = useStore((s) => s.els[id]) as DocEl | undefined;
  const camera = useStore((s) => s.camera);
  const [state, setState] = useState({ block: 'p', b: false, i: false, u: false, s: false, ul: false, ol: false, align: 'left' });
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    const upd = () => {
      const root = document.querySelector<HTMLElement>(`[data-doc-editor="${id}"]`);
      const sel = window.getSelection();
      if (!root || !sel || !sel.rangeCount || !root.contains(sel.anchorNode)) return;
      const blk = currentBlock(root);
      let block = blk?.tagName.toLowerCase() ?? 'p';
      if (block === 'li') block = 'p';
      const q = (c: string) => { try { return document.queryCommandState(c); } catch { return false; } };
      const align = blk?.closest<HTMLElement>('[style*="text-align"]')?.style.textAlign || 'left';
      setState({ block, b: q('bold'), i: q('italic'), u: q('underline'), s: q('strikeThrough'), ul: q('insertUnorderedList'), ol: q('insertOrderedList'), align });
    };
    document.addEventListener('selectionchange', upd);
    upd();
    return () => document.removeEventListener('selectionchange', upd);
  }, [id]);

  if (!el) return null;
  const top = toScreen(el.x + el.w / 2, el.y, camera);
  const pos = { left: Math.max(330, Math.min(window.innerWidth - 330, top.x)), top: Math.max(68, top.y - 14) };

  // mousedown preventDefault keeps the caret in the page
  const keep = (e: React.MouseEvent | React.PointerEvent) => { e.preventDefault(); e.stopPropagation(); };
  const b = (on: boolean, title: string, icon: React.ReactNode, run: () => void) => (
    <button className={`icon-btn sm ${on ? 'active' : ''}`} title={title} onMouseDown={keep} onClick={run}>{icon}</button>
  );
  const cur = STYLES.find((x) => x.tag === state.block) ?? (state.block === 'blockquote' ? { label: 'Quote' } : STYLES[0]);

  return (
    <div className="panel doc-toolbar" style={pos} onPointerDown={(e) => e.stopPropagation()} onMouseDown={keep} onDoubleClick={(e) => e.stopPropagation()}>
      {b(false, 'Undo (⌘Z)', <Undo2 size={17} />, () => exec('undo'))}
      {b(false, 'Redo (⇧⌘Z)', <Redo2 size={17} />, () => exec('redo'))}
      <div className="vsep" />
      <div style={{ position: 'relative' }}>
        <button className="doc-style-btn" onMouseDown={keep} onClick={() => setMenu(!menu)} title="Text style">
          <span>{cur.label}</span><ChevronDown size={14} />
        </button>
        {menu && (
          <div className="panel doc-style-menu" onMouseDown={keep}>
            {STYLES.map((x) => (
              <button key={x.tag} className={`doc-style-item ${x.tag}`} onMouseDown={keep} onClick={() => { exec('formatBlock', `<${x.tag}>`); setMenu(false); }}>
                <span className="tick">{state.block === x.tag && <Check size={14} />}</span>
                <span className={`doc-sample ${x.tag}`}>{x.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="vsep" />
      {b(state.b, 'Bold (⌘B)', <Bold size={17} />, () => exec('bold'))}
      {b(state.i, 'Italic (⌘I)', <Italic size={17} />, () => exec('italic'))}
      {b(state.u, 'Underline (⌘U)', <Underline size={17} />, () => exec('underline'))}
      {b(state.s, 'Strikethrough', <Strikethrough size={17} />, () => exec('strikeThrough'))}
      <div className="vsep" />
      {b(state.ul, 'Bulleted list (⇧⌘8)', <List size={17} />, () => exec('insertUnorderedList'))}
      {b(state.ol, 'Numbered list (⇧⌘7)', <ListOrdered size={17} />, () => exec('insertOrderedList'))}
      {b(state.block === 'blockquote', 'Quote', <Quote size={17} />, () => exec('formatBlock', state.block === 'blockquote' ? '<p>' : '<blockquote>'))}
      {b(false, 'Decrease indent (⇧Tab)', <IndentDecrease size={17} />, () => exec('outdent'))}
      {b(false, 'Increase indent (Tab)', <IndentIncrease size={17} />, () => exec('indent'))}
      <div className="vsep" />
      {b(state.align === 'left' || state.align === 'start', 'Align left', <AlignLeft size={17} />, () => exec('justifyLeft'))}
      {b(state.align === 'center', 'Center', <AlignCenter size={17} />, () => exec('justifyCenter'))}
      {b(state.align === 'right', 'Align right', <AlignRight size={17} />, () => exec('justifyRight'))}
      <div className="vsep" />
      {b(false, 'Clear formatting', <RemoveFormatting size={17} />, () => { exec('removeFormat'); exec('formatBlock', '<p>'); })}
      <button className="doc-done" onMouseDown={keep} onClick={() => (document.activeElement as HTMLElement | null)?.blur()}>Done</button>
    </div>
  );
}
