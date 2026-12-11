// Embeds: turn a share link into its embed link, and find out whether a site lets other sites show it
// in a frame. Sites refuse with the X-Frame-Options header or with frame-ancestors in Content-Security-Policy.
import dns from 'node:dns/promises';
import net from 'node:net';

/** Share links of well-known sites, rewritten to the address that the site allows in a frame. */
export function toEmbedUrl(raw) {
  const u = new URL(raw);
  const h = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
  let m;
  if (h === 'youtube.com' && u.pathname === '/watch' && u.searchParams.get('v')) return `https://www.youtube.com/embed/${u.searchParams.get('v')}`;
  if (h === 'youtube.com' && (m = u.pathname.match(/^\/(?:shorts|live)\/([\w-]+)/))) return `https://www.youtube.com/embed/${m[1]}`;
  if (h === 'youtu.be' && (m = u.pathname.match(/^\/([\w-]+)/))) return `https://www.youtube.com/embed/${m[1]}`;
  if (h === 'vimeo.com' && (m = u.pathname.match(/^\/(\d+)/))) return `https://player.vimeo.com/video/${m[1]}`;
  if (h === 'loom.com' && (m = u.pathname.match(/^\/share\/(\w+)/))) return `https://www.loom.com/embed/${m[1]}`;
  if (h === 'figma.com' && /^\/(file|design|proto|board|slides)\//.test(u.pathname)) return `https://www.figma.com/embed?embed_host=inciro&url=${encodeURIComponent(u.href)}`;
  if (h === 'docs.google.com' && (m = u.pathname.match(/^\/(document|spreadsheets|presentation)\/d\/([\w-]+)/)) && !u.pathname.includes('/pub')) {
    return `https://docs.google.com/${m[1]}/d/${m[2]}/preview`;
  }
  if (h === 'miro.com' && (m = u.pathname.match(/^\/app\/board\/([\w=-]+)/))) return `https://miro.com/app/live-embed/${m[1]}/`;
  if (h === 'codepen.io' && (m = u.pathname.match(/^\/([\w-]+)\/pen\/(\w+)/))) return `https://codepen.io/${m[1]}/embed/${m[2]}?default-tab=result`;
  return u.href;
}

// ---------- safety: never fetch inside our own network ----------
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
}
async function assertPublic(u) {
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('only http and https addresses');
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('only the normal web ports');
  const addrs = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new Error('that address is not on the public internet');
}

// ---------- the check ----------
function frameAncestors(csp) {
  for (const part of String(csp || '').split(',').join(';').split(';')) {
    const t = part.trim().split(/\s+/);
    if (t[0]?.toLowerCase() === 'frame-ancestors') return t.slice(1);
  }
  return null;
}
function allowsUs(sources, ourOrigin) {
  const us = new URL(ourOrigin);
  return sources.some((s) => {
    const v = s.replace(/^'|'$/g, '').toLowerCase();
    if (v === '*' || v === 'https:' || v === `${us.protocol}`) return true;
    if (v === 'none' || v === 'self') return false;
    try {
      const pat = new URL(v.includes('://') ? v : `${us.protocol}//${v}`);
      if (pat.hostname.startsWith('*.')) return us.hostname.endsWith(pat.hostname.slice(1));
      return pat.hostname === us.hostname;
    } catch { return false; }
  });
}
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
function meta(html, prop) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0];
  return tag ? decode(tag.match(/content=["']([^"']*)["']/i)?.[1] ?? '').trim() : '';
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
function pageTitle(html) {
  return (meta(html, 'og:title') || decode(html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? '').trim()).slice(0, 200);
}
/** First 300 KB of a public page, following redirects (each one checked). Empty on an error status. */
async function readPage(start) {
  let cur = new URL(start);
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(cur);
    const r = await fetch(cur, { redirect: 'manual', signal: AbortSignal.timeout(6000), headers: { 'User-Agent': UA, Accept: 'text/html,*/*' } });
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) { r.body?.cancel(); cur = new URL(loc, cur); continue; }
    if (r.status >= 400) { r.body?.cancel(); return ''; }
    return await readBody(r);
  }
  return '';
}
async function readBody(r) {
  let html = '';
  try {
    const reader = r.body?.getReader();
    const dec = new TextDecoder();
    while (reader && html.length < 300_000) {
      const { done, value } = await reader.read();
      if (done) break;
      html += dec.decode(value, { stream: true });
    }
    reader?.cancel();
  } catch { /* keep what we have */ }
  return html;
}

/**
 * status: 'yes'     the site lets us show it in a frame
 *         'no'      the site refuses (reason says how)
 *         'unknown' we could not tell (the site blocked our check, or did not answer)
 */
export async function checkEmbed(raw, ourOrigin) {
  let u;
  try { u = new URL(raw.includes('://') ? raw : 'https://' + raw); } catch { return { status: 'bad', reason: 'This is not a web address.' }; }
  const embedUrl = toEmbedUrl(u.href);
  const site = new URL(embedUrl).hostname.replace(/^www\./, '');
  let cur = new URL(embedUrl);
  let res;
  try {
    for (let hop = 0; hop < 5; hop++) {
      await assertPublic(cur);
      res = await fetch(cur, {
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
        headers: { 'User-Agent': UA, Accept: 'text/html,*/*' },
      });
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) { res.body?.cancel(); cur = new URL(loc, cur); continue; }
      break;
    }
  } catch (e) {
    return { status: 'unknown', embedUrl, url: u.href, site, title: '', reason: `We could not reach the site (${e.message}).` };
  }
  const html = await readBody(res);
  const ok = res.status < 400;
  let title = ok ? pageTitle(html) : '';
  let image = ok ? meta(html, 'og:image') : '';
  // a converted link (YouTube, Figma...): the title of the original page is better than the player's
  if (embedUrl !== u.href) {
    const oembed = /(^|\.)youtube\.com$|^youtu\.be$/.test(u.hostname) ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u.href)}`
      : /(^|\.)vimeo\.com$/.test(u.hostname) ? `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(u.href)}` : '';
    const o = oembed ? await fetch(oembed, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
    if (o?.title) { title = String(o.title).slice(0, 200); image = String(o.thumbnail_url || image); }
    else {
      const orig = await readPage(u).catch(() => '');
      title = pageTitle(orig) || title;
      image = meta(orig, 'og:image') || image;
    }
  }
  const out = { embedUrl, url: u.href, site, title, image: /^https:\/\//.test(image) ? image.slice(0, 1000) : '' };
  // an error page (a robot check, a rate limit, a missing page) says nothing about the real page
  if (!ok) return { ...out, status: 'unknown', reason: `The site did not let our check in (error ${res.status}). It may still open.` };

  const movedToLogin = cur.hostname !== new URL(embedUrl).hostname && /login|signin|accounts\./i.test(cur.href);
  const xfo = (res.headers.get('x-frame-options') || '').trim().toUpperCase();
  const fa = frameAncestors(res.headers.get('content-security-policy'));
  if (fa) {
    if (allowsUs(fa, ourOrigin)) return { ...out, status: 'yes' };
    return { ...out, status: 'no', reason: movedToLogin ? 'The page asks for a login, and login pages cannot open inside the board.' : `${site} does not allow other sites to show its pages.` };
  }
  if (xfo === 'DENY' || xfo === 'SAMEORIGIN' || xfo.startsWith('ALLOW-FROM')) {
    return { ...out, status: 'no', reason: movedToLogin ? 'The page asks for a login, and login pages cannot open inside the board.' : `${site} does not allow other sites to show its pages.` };
  }
  return { ...out, status: 'yes' };
}
