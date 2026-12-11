// Inciro server: static files, email-link login for one domain, boards API, live sync over WebSocket.
import * as Y from 'yjs';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { checkEmbed } from './embed.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const DATA_DIR = path.resolve(process.env.DATA_DIR || './.data');
const STATIC_DIR = path.resolve(process.env.STATIC_DIR || path.join(HERE, '..', 'dist'));
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:5173`).replace(/\/$/, '');
const ALLOWED_DOMAIN = (process.env.ALLOWED_DOMAIN || 'incept5.com').toLowerCase();
const MAIL_FROM = process.env.MAIL_FROM || 'Inciro <noreply@incept5.com>';
const SES_REGION = process.env.SES_REGION || '';
const COOKIE = 'inciro_session';
const SESSION_DAYS = 400; // browsers cap cookie lifetime at 400 days
const SECURE = PUBLIC_URL.startsWith('https://');

fs.mkdirSync(path.join(DATA_DIR, 'boards'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });

// ---------- secret ----------
function loadSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const f = path.join(DATA_DIR, 'secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}
const SECRET = loadSecret();

// ---------- sessions (stateless signed cookie) ----------
const b64u = (b) => Buffer.from(b).toString('base64url');
const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');

function makeSession(email) {
  const body = b64u(JSON.stringify({ e: email, iat: Date.now() }));
  return `${body}.${sign(body)}`;
}
function readSession(value) {
  if (!value) return null;
  const [body, sig] = value.split('.');
  if (!body || !sig) return null;
  const good = sign(body);
  if (good.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(sig))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!p.e || !String(p.e).endsWith('@' + ALLOWED_DOMAIN)) return null;
    if (Date.now() - p.iat > SESSION_DAYS * 864e5) return null;
    return p;
  } catch { return null; }
}
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionCookie(value, maxAgeSec) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${SECURE ? '; Secure' : ''}`;
}
function userFrom(email) {
  const local = email.split('@')[0];
  const name = local.split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  let h = 0;
  for (const c of email) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const colors = ['#E5484D', '#F76B15', '#FFB224', '#30A46C', '#12A594', '#0090FF', '#3E63DD', '#8E4EC6', '#D6409F', '#AB4ABA'];
  return { email, name: name || email, color: colors[h % colors.length] };
}
function authUser(req, res) {
  const s = readSession(parseCookies(req)[COOKIE]);
  if (!s) return null;
  // Rolling refresh: re-issue the cookie once a week so active users never sign in again.
  if (res && Date.now() - s.iat > 7 * 864e5) {
    res.setHeader('Set-Cookie', sessionCookie(makeSession(s.e), SESSION_DAYS * 86400));
  }
  return userFrom(s.e);
}

// ---------- login tokens ----------
const tokens = new Map(); // sha256(token) -> { email, exp, next }
const lastSend = new Map(); // email -> time
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of tokens) if (v.exp < now) tokens.delete(k);
}, 60_000).unref();

const ses = SES_REGION ? new SESv2Client({ region: SES_REGION }) : null;

async function sendLoginEmail(email, link) {
  if (!ses) {
    console.log(`\n[login] no SES_REGION set; sign-in link for ${email}:\n${link}\n`);
    return;
  }
  const html = `<!doctype html><html><body style="margin:0;background:#f7f6fb;font-family:-apple-system,Segoe UI,Roboto,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 16px">
  <table width="440" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;padding:36px">
  <tr><td style="font-size:22px;font-weight:700;color:#1d1640">Sign in to Inciro</td></tr>
  <tr><td style="padding:12px 0 28px;color:#4b4668;font-size:15px;line-height:1.5">Click the button to sign in. The link works one time and stops in 20 minutes.</td></tr>
  <tr><td><a href="${link}" style="display:inline-block;background:#633fc4;color:#fff;text-decoration:none;padding:13px 26px;border-radius:10px;font-weight:600;font-size:15px">Sign in to Inciro</a></td></tr>
  <tr><td style="padding-top:28px;color:#8d89a6;font-size:12px">If you did not ask for this email, you can ignore it.</td></tr>
  </table></td></tr></table></body></html>`;
  await ses.send(new SendEmailCommand({
    FromEmailAddress: MAIL_FROM,
    Destination: { ToAddresses: [email] },
    Content: {
      Simple: {
        Subject: { Data: 'Your Inciro sign-in link' },
        Body: { Html: { Data: html }, Text: { Data: `Sign in to Inciro: ${link}\n\nThe link works one time and stops in 20 minutes.` } },
      },
    },
  }));
}

// ---------- boards ----------
const boardsDir = path.join(DATA_DIR, 'boards');
const metas = new Map(); // id -> meta
const loaded = new Map(); // id -> { meta, elements: Map }
const dirty = new Set();

for (const f of fs.readdirSync(boardsDir)) {
  if (!f.endsWith('.json')) continue;
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(boardsDir, f), 'utf8'));
    normMeta(doc.meta);
    metas.set(doc.meta.id, { ...doc.meta, count: doc.elements.length, preview: preview(doc.elements) });
  } catch (e) { console.error('bad board file', f, e.message); }
}

// ---------- access ----------
// owner: the creator, unless set. visibility 'team': everyone who can sign in. 'private': the owner and members.
function normMeta(meta) {
  meta.owner ||= meta.createdBy;
  meta.visibility = meta.visibility === 'private' ? 'private' : 'team';
  meta.members = Array.isArray(meta.members) ? meta.members : [];
  meta.archived = !!meta.archived;
  return meta;
}
const isOwner = (meta, email) => !!email && meta.owner === email;
function canAccess(meta, email) {
  if (!email) return false;
  return meta.visibility !== 'private' || meta.owner === email || meta.members.includes(email);
}
/** Close the live connections of people who can no longer open the board. */
function kickLostAccess(id, meta) {
  for (const c of rooms.get(id) ?? []) {
    if (!canAccess(meta, c.user.email)) {
      try { c.send(JSON.stringify({ t: 'noaccess' })); } catch {}
      c.close(4403, 'no access');
    }
  }
}

function preview(elements) {
  return elements
    .filter((e) => e.type !== 'connector' && e.type !== 'pen')
    .slice(0, 300)
    .map((e) => [Math.round(e.x), Math.round(e.y), Math.round(e.w), Math.round(e.h), e.type === 'sticky' ? e.color : e.type === 'frame' ? '#ffffff' : e.fill && e.fill !== 'transparent' ? e.fill : '#cfc8ef']);
}

function getBoard(id) {
  if (loaded.has(id)) return loaded.get(id);
  if (!metas.has(id)) return null;
  const doc = JSON.parse(fs.readFileSync(path.join(boardsDir, id + '.json'), 'utf8'));
  const b = { meta: normMeta(doc.meta), elements: new Map(doc.elements.map((e) => [e.id, e])), ydocs: new Map(), ysaved: doc.ydocs || {} };
  loaded.set(id, b);
  return b;
}
async function saveBoard(id) {
  const b = loaded.get(id);
  if (!b) return;
  const elements = [...b.elements.values()];
  // shared text of doc pages (Yjs state), only for pages that still exist
  const ydocs = {};
  for (const [id, v] of Object.entries(b.ysaved || {})) if (b.elements.has(id)) ydocs[id] = v;
  for (const [id, r] of b.ydocs || []) if (b.elements.has(id)) ydocs[id] = Buffer.from(Y.encodeStateAsUpdate(r.doc)).toString('base64');
  const doc = { meta: b.meta, elements, ydocs };
  const tmp = path.join(boardsDir, `${id}.json.tmp`);
  await fsp.writeFile(tmp, JSON.stringify(doc));
  await fsp.rename(tmp, path.join(boardsDir, id + '.json'));
  metas.set(id, { ...b.meta, count: elements.length, preview: preview(elements) });
}
setInterval(async () => {
  for (const id of [...dirty]) {
    dirty.delete(id);
    try { await saveBoard(id); } catch (e) { console.error('save failed', id, e); dirty.add(id); }
  }
}, 1000).unref();

function newId() { return crypto.randomBytes(9).toString('base64url'); }

function createBoard(name, user, elements = [], access = {}) {
  const id = newId();
  const now = Date.now();
  const meta = normMeta({
    id, name: name || 'Untitled board', createdAt: now, updatedAt: now, createdBy: user.email, updatedBy: user.email,
    owner: user.email, visibility: access.visibility, members: access.members,
  });
  loaded.set(id, { meta, elements: new Map(elements.map((e) => [e.id, e])), ydocs: new Map(), ysaved: {} });
  metas.set(id, { ...meta, count: elements.length, preview: preview(elements) });
  dirty.add(id);
  return meta;
}

// ---------- http helpers ----------
function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'Content-Type': isObj ? 'application/json' : 'text/plain; charset=utf-8', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
async function readBody(req, limit = 2e6) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  const b = await readBody(req);
  try { return JSON.parse(b.toString() || '{}'); } catch { throw Object.assign(new Error('bad json'), { status: 400 }); }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
async function serveFile(res, file, cache) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return false;
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': cache });
    fs.createReadStream(file).pipe(res);
    return true;
  } catch { return false; }
}

function loginPage(next, msg = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in · Inciro</title><link rel="icon" href="/favicon.svg">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
background:#f6f4fd;background-image:radial-gradient(#d9d2f5 1.2px,transparent 1.2px);background-size:22px 22px;color:#1d1640}
.card{width:min(420px,92vw);background:#fff;border-radius:20px;padding:40px 36px;box-shadow:0 20px 60px rgba(60,30,150,.14),0 2px 6px rgba(60,30,150,.08)}
.logo{display:flex;align-items:center;gap:10px;font-weight:800;font-size:22px;margin-bottom:28px}
.logo i{width:36px;height:36px;border-radius:10px;background:#633fc4;display:grid;place-items:center;color:#fff;font-style:normal;font-size:20px}
h1{font-size:24px;margin:0 0 8px}p{color:#5d587a;margin:0 0 24px;line-height:1.5;font-size:15px}
label{font-size:13px;font-weight:600;color:#4b4668}input{width:100%;margin:8px 0 16px;padding:13px 14px;border:1.5px solid #ddd8f0;border-radius:10px;font-size:15px;outline:none}
input:focus{border-color:#633fc4;box-shadow:0 0 0 4px rgba(99,63,196,.14)}
button{width:100%;padding:13px;border:0;border-radius:10px;background:#633fc4;color:#fff;font-weight:600;font-size:15px;cursor:pointer}
button:hover{background:#52329f}button:disabled{opacity:.6;cursor:default}
.msg{margin-top:16px;padding:12px 14px;border-radius:10px;font-size:14px;line-height:1.45;display:none}.msg.ok{display:block;background:#eefaf3;color:#1d6b43}.msg.err{display:block;background:#fdeeee;color:#a3262b}
</style></head><body><form class="card" id="f">
<div class="logo"><i>✦</i>Inciro</div>
<h1>Sign in</h1><p>Use your <b>@${ALLOWED_DOMAIN}</b> email. We send you a sign-in link. After that, this browser keeps you signed in.</p>
<label for="e">Work email</label><input id="e" type="email" autocomplete="email" required placeholder="you@${ALLOWED_DOMAIN}" autofocus>
<button id="b">Email me a sign-in link</button><div class="msg ${msg ? 'err' : ''}" id="m">${msg}</div></form>
<script>
const f=document.getElementById('f'),e=document.getElementById('e'),b=document.getElementById('b'),m=document.getElementById('m');
f.onsubmit=async(ev)=>{ev.preventDefault();b.disabled=true;m.className='msg';
try{const r=await fetch('/api/auth/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:e.value,next:${JSON.stringify(next)}})});
const j=await r.json();if(!r.ok)throw new Error(j.error||'Something went wrong');
m.className='msg ok';m.textContent='Check your inbox. We sent a sign-in link to '+e.value.trim().toLowerCase()+'.';}
catch(err){m.className='msg err';m.textContent=err.message;}finally{b.disabled=false;}};
</script></body></html>`;
}

function verifyPage(token, ok) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Inciro</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f6f4fd;color:#1d1640}
.card{width:min(420px,92vw);background:#fff;border-radius:20px;padding:40px 36px;box-shadow:0 20px 60px rgba(60,30,150,.14);text-align:center}
button,a{display:inline-block;padding:13px 26px;border:0;border-radius:10px;background:#633fc4;color:#fff;font-weight:600;font-size:15px;cursor:pointer;text-decoration:none}</style></head><body>
<div class="card">${ok
    ? `<h2>Sign in to Inciro</h2><form method="post" action="/api/auth/verify"><input type="hidden" name="token" value="${token}"><button>Continue</button></form>
<script>document.forms[0].submit()</script>`
    : `<h2>This link does not work</h2><p>It was used before or it is too old.</p><a href="/login">Get a new link</a>`}</div></body></html>`;
}

const embedCache = new Map(); // url -> { at, result }

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (p === '/healthz') return send(res, 200, 'ok');
    if (p === '/favicon.svg') return (await serveFile(res, path.join(STATIC_DIR, 'favicon.svg'), 'public, max-age=86400')) || send(res, 404, 'not found');

    // --- auth ---
    if (p === '/login') {
      if (authUser(req)) return send(res, 302, '', { Location: url.searchParams.get('next') || '/' });
      return send(res, 200, loginPage(url.searchParams.get('next') || '/'), { 'Content-Type': 'text/html; charset=utf-8' });
    }
    if (p === '/api/auth/request' && req.method === 'POST') {
      const { email: raw, next } = await readJson(req);
      const email = String(raw || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+$/.test(email)) return send(res, 400, { error: 'Type a valid email address.' });
      if (!email.endsWith('@' + ALLOWED_DOMAIN)) return send(res, 403, { error: `Only @${ALLOWED_DOMAIN} emails can sign in.` });
      const last = lastSend.get(email) || 0;
      if (Date.now() - last < 20_000) return send(res, 429, { error: 'We sent a link a moment ago. Wait 20 seconds, then try again.' });
      lastSend.set(email, Date.now());
      const token = crypto.randomBytes(32).toString('base64url');
      const safeNext = typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') ? next : '/';
      tokens.set(hash(token), { email, exp: Date.now() + 20 * 60_000, next: safeNext });
      await sendLoginEmail(email, `${PUBLIC_URL}/api/auth/verify?token=${token}`);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/auth/verify') {
      // GET shows a page that POSTs, so mail scanners that open links do not spend the token.
      if (req.method === 'GET') {
        const t = url.searchParams.get('token') || '';
        const ok = tokens.has(hash(t));
        return send(res, ok ? 200 : 400, verifyPage(t.replace(/[^\w-]/g, ''), ok), { 'Content-Type': 'text/html; charset=utf-8' });
      }
      if (req.method === 'POST') {
        const form = new URLSearchParams((await readBody(req, 4096)).toString());
        const key = hash(form.get('token') || '');
        const entry = tokens.get(key);
        if (!entry || entry.exp < Date.now()) return send(res, 400, verifyPage('', false), { 'Content-Type': 'text/html; charset=utf-8' });
        tokens.delete(key);
        return send(res, 303, '', { Location: entry.next, 'Set-Cookie': sessionCookie(makeSession(entry.email), SESSION_DAYS * 86400) });
      }
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
    }

    // --- everything below needs a session ---
    const user = authUser(req, res);
    if (!user) {
      if (p.startsWith('/api/') || p.startsWith('/uploads/')) return send(res, 401, { error: 'unauthorized' });
      if (p.startsWith('/assets/')) return send(res, 401, 'unauthorized');
      return send(res, 302, '', { Location: '/login?next=' + encodeURIComponent(url.pathname + url.search) });
    }

    if (p === '/api/me') return send(res, 200, user);

    if (p === '/api/boards' && req.method === 'GET') {
      const list = [...metas.values()].filter((m) => canAccess(m, user.email)).sort((a, b) => b.updatedAt - a.updatedAt);
      return send(res, 200, list);
    }
    if (p === '/api/boards' && req.method === 'POST') {
      const body = await readJson(req);
      const meta = createBoard(String(body.name || '').slice(0, 120), user, [], { visibility: body.visibility });
      return send(res, 200, meta);
    }
    let m = p.match(/^\/api\/boards\/([\w-]+)$/);
    if (m) {
      const id = m[1];
      const b = getBoard(id);
      // a board you cannot open looks the same as one that does not exist
      if (!b || !canAccess(b.meta, user.email)) return send(res, 404, { error: 'not found' });
      if (req.method === 'GET') return send(res, 200, { meta: b.meta, elements: [...b.elements.values()] });
      if ((req.method === 'PATCH' || req.method === 'DELETE') && !isOwner(b.meta, user.email)) {
        return send(res, 403, { error: `Only the owner (${b.meta.owner}) can change or delete this board.` });
      }
      if (req.method === 'PATCH') {
        const body = await readJson(req);
        if (typeof body.name === 'string') b.meta.name = body.name.trim().slice(0, 120) || 'Untitled board';
        if (body.visibility === 'team' || body.visibility === 'private') b.meta.visibility = body.visibility;
        if (Array.isArray(body.members)) {
          const emails = body.members.map((e) => String(e).trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+$/.test(e));
          const bad = emails.find((e) => !e.endsWith('@' + ALLOWED_DOMAIN));
          if (bad) return send(res, 400, { error: `Only @${ALLOWED_DOMAIN} emails can sign in, so ${bad} cannot be added.` });
          b.meta.members = [...new Set(emails)].filter((e) => e !== b.meta.owner).slice(0, 200);
        }
        if (typeof body.archived === 'boolean') b.meta.archived = body.archived;
        b.meta.updatedAt = Date.now();
        dirty.add(id);
        metas.set(id, { ...metas.get(id), ...b.meta });
        broadcast(id, { t: 'meta', meta: b.meta });
        kickLostAccess(id, b.meta);
        return send(res, 200, b.meta);
      }
      if (req.method === 'DELETE') {
        // the person must type the board name: the server checks it too, so a stray request cannot delete
        const body = await readJson(req).catch(() => ({}));
        if (String(body.confirm ?? '').trim() !== b.meta.name.trim()) return send(res, 400, { error: 'Type the board name to delete it.' });
        metas.delete(id); loaded.delete(id); dirty.delete(id);
        await fsp.rename(path.join(boardsDir, id + '.json'), path.join(boardsDir, id + '.json.deleted')).catch(() => {});
        broadcast(id, { t: 'deleted' });
        return send(res, 200, { ok: true });
      }
    }
    m = p.match(/^\/api\/boards\/([\w-]+)\/duplicate$/);
    if (m && req.method === 'POST') {
      const b = getBoard(m[1]);
      if (!b || !canAccess(b.meta, user.email)) return send(res, 404, { error: 'not found' });
      // the copy belongs to you, and is shared with the same people as the original
      const members = b.meta.visibility === 'private' ? [...b.meta.members, b.meta.owner].filter((e) => e !== user.email) : [];
      const meta = createBoard(b.meta.name + ' (copy)', user, structuredClone([...b.elements.values()]), { visibility: b.meta.visibility, members });
      return send(res, 200, meta);
    }

    if (p === '/api/embed-check' && req.method === 'GET') {
      const target = String(url.searchParams.get('url') || '').slice(0, 2000);
      const hit = embedCache.get(target);
      if (hit && hit.at > Date.now() - 10 * 60e3) return send(res, 200, hit.result);
      const result = await checkEmbed(target, PUBLIC_URL);
      embedCache.set(target, { at: Date.now(), result });
      if (embedCache.size > 500) embedCache.delete(embedCache.keys().next().value);
      return send(res, 200, result);
    }
    if (p === '/api/upload' && req.method === 'POST') {
      const type = String(req.headers['content-type'] || '');
      const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg' }[type];
      if (!ext) return send(res, 415, { error: 'Only PNG, JPEG, GIF, WebP and SVG images.' });
      const buf = await readBody(req, 15e6);
      const name = newId() + ext;
      await fsp.writeFile(path.join(DATA_DIR, 'uploads', name), buf);
      return send(res, 200, { url: '/uploads/' + name });
    }
    m = p.match(/^\/uploads\/([\w-]+\.\w+)$/);
    if (m) return (await serveFile(res, path.join(DATA_DIR, 'uploads', m[1]), 'private, max-age=31536000, immutable')) || send(res, 404, 'not found');

    if (p.startsWith('/api/')) return send(res, 404, { error: 'not found' });

    // --- static app ---
    if (p.startsWith('/assets/')) {
      const f = path.join(STATIC_DIR, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
      if (f.startsWith(STATIC_DIR) && (await serveFile(res, f, 'public, max-age=31536000, immutable'))) return;
      return send(res, 404, 'not found');
    }
    const index = path.join(STATIC_DIR, 'index.html');
    if (!(await serveFile(res, index, 'no-cache'))) send(res, 200, 'Inciro server is up. Build the client with npm run build.');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'server error' });
  }
});

// ---------- live co-editing of doc pages ----------
// Each doc page has a Yjs document. The server merges every update, sends it on to the other
// people who have the page open, and saves the state with the board.
function yroom(board, id) {
  let r = board.ydocs.get(id);
  if (!r) {
    const doc = new Y.Doc();
    const saved = board.ysaved[id];
    if (saved) { try { Y.applyUpdate(doc, Buffer.from(saved, 'base64')); } catch (e) { console.error('bad ydoc', id, e.message); } }
    delete board.ysaved[id];
    r = { doc, subs: new Set(), seeder: null };
    board.ydocs.set(id, r);
  }
  return r;
}
function ysend(set, msg, except) {
  const data = JSON.stringify(msg);
  for (const c of set) if (c !== except && c.readyState === 1) c.send(data);
}
function yleave(board, id, ws) {
  const r = board.ydocs.get(id);
  if (!r) return;
  r.subs.delete(ws);
  if (r.seeder === ws) r.seeder = null;
  ws.ydocs?.delete(id);
}

// ---------- live sync ----------
const rooms = new Map(); // boardId -> Set<ws>
const wss = new WebSocketServer({ noServer: true, maxPayload: 8e6 });

function broadcast(boardId, msg, except) {
  const room = rooms.get(boardId);
  if (!room) return;
  const data = JSON.stringify(msg);
  for (const c of room) if (c !== except && c.readyState === 1) c.send(data);
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const user = authUser(req);
  const boardId = url.searchParams.get('board') || '';
  const target = url.pathname === '/ws' && user ? getBoard(boardId) : null;
  if (!target || !canAccess(target.meta, user.email)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.user = user;
    ws.peerId = newId();
    ws.boardId = boardId;
    ws.isAlive = true;
    if (!rooms.has(boardId)) rooms.set(boardId, new Set());
    const room = rooms.get(boardId);
    room.add(ws);
    const b = getBoard(boardId);
    const peers = [...room].filter((c) => c !== ws).map((c) => ({ id: c.peerId, ...c.user, cursor: c.cursor || null }));
    ws.send(JSON.stringify({ t: 'init', meta: b.meta, elements: [...b.elements.values()], peers, you: { id: ws.peerId, ...user } }));
    broadcast(boardId, { t: 'join', peer: { id: ws.peerId, ...user } }, ws);

    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      const board = getBoard(boardId);
      if (!board) return;
      if (msg.t === 'ops') {
        const put = Array.isArray(msg.put) ? msg.put.filter((e) => e && typeof e.id === 'string') : [];
        const del = Array.isArray(msg.del) ? msg.del.filter((d) => typeof d === 'string') : [];
        for (const e of put) board.elements.set(e.id, e);
        for (const id of del) board.elements.delete(id);
        board.meta.updatedAt = Date.now();
        board.meta.updatedBy = user.email;
        dirty.add(boardId);
        broadcast(boardId, { t: 'ops', put, del, from: ws.peerId }, ws);
      } else if (msg.t === 'yjoin' && typeof msg.id === 'string') {
        if (!board.elements.has(msg.id)) return;
        const r = yroom(board, msg.id);
        r.subs.add(ws);
        (ws.ydocs ||= new Set()).add(msg.id);
        let sv;
        try { sv = msg.sv ? Buffer.from(msg.sv, 'base64') : undefined; } catch { sv = undefined; }
        const empty = r.doc.getXmlFragment('default').length === 0;
        // one person fills an empty page from its saved HTML; the others wait for that update
        const seed = empty && (!r.seeder || !r.subs.has(r.seeder));
        if (seed) r.seeder = ws;
        ws.send(JSON.stringify({
          t: 'ysync', id: msg.id, seed,
          u: Buffer.from(Y.encodeStateAsUpdate(r.doc, sv)).toString('base64'),
          sv: Buffer.from(Y.encodeStateVector(r.doc)).toString('base64'),
        }));
        ysend(r.subs, { t: 'ypeer', id: msg.id }, ws);
      } else if (msg.t === 'yupd' && typeof msg.id === 'string' && typeof msg.u === 'string') {
        const r = board.ydocs.get(msg.id);
        if (!r || !r.subs.has(ws)) return;
        try { Y.applyUpdate(r.doc, Buffer.from(msg.u, 'base64')); } catch (e) { console.error('bad yupd', e.message); return; }
        if (r.seeder === ws) r.seeder = null;
        dirty.add(boardId);
        ysend(r.subs, { t: 'yupd', id: msg.id, u: msg.u }, ws);
      } else if (msg.t === 'yaw' && typeof msg.id === 'string' && typeof msg.u === 'string') {
        const r = board.ydocs.get(msg.id);
        if (r && r.subs.has(ws)) ysend(r.subs, { t: 'yaw', id: msg.id, u: msg.u }, ws);
      } else if (msg.t === 'yleave' && typeof msg.id === 'string') {
        yleave(board, msg.id, ws);
      } else if (msg.t === 'cursor') {
        ws.cursor = { x: +msg.x || 0, y: +msg.y || 0 };
        broadcast(boardId, { t: 'cursor', id: ws.peerId, x: ws.cursor.x, y: ws.cursor.y }, ws);
      } else if (msg.t === 'sel') {
        broadcast(boardId, { t: 'sel', id: ws.peerId, ids: Array.isArray(msg.ids) ? msg.ids.slice(0, 500) : [] }, ws);
      }
    });
    ws.on('close', () => {
      const board = getBoard(boardId);
      if (board) for (const id of [...(ws.ydocs || [])]) yleave(board, id, ws);
      room.delete(ws);
      if (!room.size) rooms.delete(boardId);
      broadcast(boardId, { t: 'leave', id: ws.peerId });
    });
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000).unref();

async function shutdown() {
  for (const id of [...dirty]) await saveBoard(id).catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, () => console.log(`inciro listening on :${PORT} (data ${DATA_DIR}, static ${STATIC_DIR}, url ${PUBLIC_URL})`));
