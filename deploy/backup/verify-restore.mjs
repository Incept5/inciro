// Restore test: prove that a backup can run Inciro again.
// usage: node verify-restore.mjs <restored DATA_DIR> <server bundle> [uploads list file]
// 1. every board file parses and has meta + elements
// 2. every image a board uses is in the image backup
// 3. a second Inciro server starts on the restored data, signs in, lists the boards,
//    and opens every board over its live connection: each must load with the same objects
// Prints one JSON line with the results; exits 1 on any failure.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const [dataDir, bundle, uploadsList] = process.argv.slice(2);
const PORT = 8799;
const problems = [];
const boardsDir = path.join(dataDir, 'boards');

// ---- 1. files ----
const files = {};
for (const f of fs.readdirSync(boardsDir)) {
  if (!f.endsWith('.json')) continue;
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(boardsDir, f), 'utf8'));
    if (!doc.meta?.id || !Array.isArray(doc.elements)) throw new Error('no meta or elements');
    files[doc.meta.id] = doc;
  } catch (e) { problems.push(`board file ${f}: ${e.message}`); }
}
const deleted = fs.readdirSync(boardsDir).filter((f) => f.endsWith('.json.deleted')).length;

// ---- 2. images ----
let images = 0;
if (uploadsList) {
  const have = new Set(fs.readFileSync(uploadsList, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean));
  for (const [id, doc] of Object.entries(files)) {
    for (const e of doc.elements) {
      const m = e.type === 'image' && typeof e.src === 'string' && e.src.match(/^\/uploads\/([\w-]+\.\w+)$/);
      if (!m) continue;
      images++;
      if (!have.has(m[1])) problems.push(`board ${id}: image ${m[1]} is not in the image backup`);
    }
  }
}

// ---- 3. run the app on the restored data ----
const log = [];
const child = spawn(process.execPath, [bundle], {
  env: { PATH: process.env.PATH, PORT: String(PORT), DATA_DIR: dataDir, STATIC_DIR: '/nonexistent', PUBLIC_URL: `http://127.0.0.1:${PORT}`, ALLOWED_DOMAIN: 'incept5.com' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (d) => log.push(String(d)));
child.stderr.on('data', (d) => log.push(String(d)));
const base = `http://127.0.0.1:${PORT}`;
let opened = 0;
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 250));
    up = await fetch(base + '/healthz').then((r) => r.ok, () => false);
  }
  if (!up) throw new Error('restored server did not start');
  if (log.join('').includes('bad board file')) problems.push('restored server could not read a board file');

  // sign in with the restored secret, as the server itself would
  const secret = fs.readFileSync(path.join(dataDir, 'secret'), 'utf8').trim();
  // each board is opened as its owner, because a private board opens only for its owner and members
  const cookieFor = (email) => {
    const body = Buffer.from(JSON.stringify({ e: email, iat: Date.now() })).toString('base64url');
    return `inciro_session=${body}.${crypto.createHmac('sha256', secret).update(body).digest('base64url')}`;
  };
  const ownerOf = (doc) => doc.meta.owner || doc.meta.createdBy || 'backup-check@incept5.com';

  for (const owner of new Set(Object.values(files).map(ownerOf))) {
    const list = await fetch(base + '/api/boards', { headers: { cookie: cookieFor(owner) } }).then((r) => {
      if (!r.ok) throw new Error(`board list: HTTP ${r.status} (is the session secret in the backup?)`);
      return r.json();
    });
    const listed = new Set(list.map((b) => b.id));
    for (const [id, doc] of Object.entries(files)) if (ownerOf(doc) === owner && !listed.has(id)) problems.push(`board ${id} is missing from the restored board list`);
  }

  for (const [id, doc] of Object.entries(files)) {
    const got = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?board=${encodeURIComponent(id)}`, { headers: { cookie: cookieFor(ownerOf(doc)) } });
      const t = setTimeout(() => { ws.close(); resolve(null); }, 10000);
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.t === 'init') { clearTimeout(t); ws.close(); resolve(m); }
      };
      ws.onerror = () => { clearTimeout(t); resolve(null); };
    });
    if (!got) { problems.push(`board ${id} ("${doc.meta.name}") did not open`); continue; }
    if (got.elements.length !== doc.elements.length) problems.push(`board ${id}: opened with ${got.elements.length} objects, file has ${doc.elements.length}`);
    else opened++;
  }
} catch (e) {
  problems.push(e.message);
} finally {
  child.kill();
}

const objects = Object.values(files).reduce((n, d) => n + d.elements.length, 0);
console.log(JSON.stringify({ ok: problems.length === 0, boards: Object.keys(files).length, opened, objects, images, deleted, problems }));
process.exit(problems.length ? 1 : 0);
