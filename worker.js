/* Streamora Cloudflare Worker.
   - Static files come from ./public through the ASSETS binding.
   - /api/source, /api/proxy, /api/live and /api/health are the same routes
     and rules as server.js, written with the Web Fetch API.
   Local run: npx wrangler dev      Deploy: npx wrangler deploy */

const API_BASE = 'https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main/';
const SOURCES = ['orion', 'kisskh', 'hls'];
const LABELS = { orion: 'Orion server', kisskh: 'KissKH server', hls: 'HLS index' };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const probeCache = new Map(); // key -> { time, result }
const CACHE_TTL = 10 * 60 * 1000;
/* Live TV channel list (m3u playlist). Refreshed lazily every LIVE_TTL. */
const LIVE_PLAYLIST_URL = 'https://raw.githubusercontent.com/saeidrahmanbd/BDIX-IPTV/main/IPTV-Playlist.m3u';
const LIVE_TTL = 15 * 60 * 1000;
const liveHosts = new Set();
const liveCache = { time: 0, channels: [], groups: [], updatedAt: 0 };
let liveFetchPromise = null;
const MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;
const SNIFF_BYTES = 2048;
const INDEX_BYTES = 64 * 1024;

const encoder = new TextEncoder();
const utf8 = new TextDecoder('utf-8');

function startsWithAscii(u8, s) {
  if (u8.length < s.length) return false;
  for (let i = 0; i < s.length; i++) if (u8[i] !== s.charCodeAt(i)) return false;
  return true;
}
function concatBytes(chunks, maxBytes) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(Math.min(total, maxBytes));
  let pos = 0;
  for (const c of chunks) {
    if (pos >= out.length) break;
    const take = Math.min(c.length, out.length - pos);
    out.set(c.subarray(0, take), pos);
    pos += take;
  }
  return out;
}

/* Read at most maxBytes from a fetch Response, then cancel the rest. */
async function readUpTo(r, maxBytes) {
  const reader = r && r.body && r.body.getReader ? r.body.getReader() : null;
  if (!reader) {
    const b = new Uint8Array(await r.arrayBuffer());
    return b.subarray(0, maxBytes);
  }
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  return concatBytes(chunks, maxBytes);
}
function cancelBody(r) {
  try { r && r.body && r.body.cancel && r.body.cancel().catch(() => {}); } catch {}
}

/* Proxy host policy: only known source hosts (and hosts learned from a successful
   /api/source probe) may be fetched. IP addresses, localhost, private/internal
   names and plain HTTP are always blocked. Redirects are checked hop by hop. */
const ALLOWED_HOST_SUFFIXES = [
  'rousav.tech',     // Orion (img.rousav.tech, gzip.rousav.tech)
  'rumble.cloud',    // KissKH (hugh.cdn.rumble.cloud)
  '1a-1791.com',     // KissKH
  'naver.com',       // KissKH (cloudstorage.naver.com)
  'sooplive.co.kr',  // KissKH
  'sooplive.com',    // KissKH
  'cloudfront.net'   // HLS index (d3sgzbosmwirao.cloudfront.net)
];
const learnedHosts = new Set();
const IP_LITERAL_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
function isPublicHostname(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h || !/^[a-z0-9.-]+$/.test(h)) return false;
  if (!h.includes('.') || h.includes(':')) return false;
  if (IP_LITERAL_RE.test(h)) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localdomain') || h === 'metadata.google.internal') return false;
  return true;
}
function hostAllowed(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!isPublicHostname(h)) return false;
  if (learnedHosts.has(h)) return true;
  return ALLOWED_HOST_SUFFIXES.some(s => h === s || h.endsWith('.' + s));
}
/* URL check for /api/proxy: https only, allowed host, no credentials, no custom port. */
function checkProxyUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  if (u.port && u.port !== '443') return null;
  if (!hostAllowed(u.hostname)) return null;
  return u;
}
/* Public host check for live TV: public IPv4 literals are allowed. Private,
   loopback, link-local and IPv6 literal hosts stay blocked. */
function isPrivateIPv4(h) {
  const p = h.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
  if (p[0] === 169 && p[1] === 254) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 192 && p[1] === 0 && p[2] === 0) return true;
  if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true;
  if (p[0] >= 224) return true;
  return false;
}
function isPublicLiveHost(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h || h.startsWith('[') || h.includes(':')) return false;
  if (IP_LITERAL_RE.test(h)) return !isPrivateIPv4(h);
  if (!isPublicHostname(h)) return false;
  return true;
}
/* Live streams may use http and non-443 ports. Every host must be public and
   must already be known from the live playlist, a redirect or a playlist child. */
function checkLiveUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  if (!isPublicLiveHost(u.hostname)) return null;
  if (!liveHosts.has(u.hostname.toLowerCase())) return null;
  return u;
}
function noteLiveHost(raw) {
  try {
    const u = new URL(raw);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && isPublicLiveHost(u.hostname)) {
      liveHosts.add(u.hostname.toLowerCase());
    }
  } catch {}
}
/* URL check for source probing: any public https host, learned only after success. */
function checkProbeUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  if (u.port && u.port !== '443') return null;
  if (!isPublicHostname(u.hostname)) return null;
  return u;
}
/* Fetch with manual redirects. Every hop must pass checkFn. */
async function checkedFetch(rawUrl, headers, checkFn, seen, timeoutMs) {
  let current = rawUrl;
  for (let i = 0; i < 5; i++) {
    const u = checkFn(current);
    if (!u) return { error: 'blocked', status: 403 };
    if (seen) seen.add(u.hostname.toLowerCase());
    if (checkFn === checkLiveUrl) noteLiveHost(u.href);
    let r;
    try {
      r = await fetch(u.href, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs || 15000) });
    } catch { return { error: 'unreachable', status: 502 }; }
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const loc = r.headers.get('location');
      if (!loc) return { error: 'bad redirect', status: 502 };
      current = new URL(loc, u).href;
      /* A live redirect may move to another public host; learn it, then the
         next loop still validates protocol, credentials and host. */
      if (checkFn === checkLiveUrl) noteLiveHost(current);
      continue;
    }
    return { r, finalUrl: u.href };
  }
  return { error: 'too many redirects', status: 502 };
}

function upstreamHeaders(extra) {
  return Object.assign({ 'User-Agent': UA, 'Accept': '*/*' }, extra || {});
}

function resolveRef(base, ref, keepQuery) {
  const abs = new URL(ref, base);
  if (keepQuery && !/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.includes('?')) {
    const parentQuery = new URL(base).search;
    if (parentQuery && !abs.search) abs.search = parentQuery;
  }
  return abs.href;
}

function proxyUrl(abs, live) {
  return '/api/proxy?url=' + encodeURIComponent(abs) + (live ? '&live=1' : '');
}

function rewritePlaylist(text, base, live) {
  return text.split(/\r?\n/).map(line => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (m, uri) => {
        if (/^[a-z][a-z0-9+.-]*:/i.test(uri) && !/^https?:/i.test(uri)) return m;
        const abs = resolveRef(base, uri, true);
        if (live) noteLiveHost(abs);
        return `URI="${proxyUrl(abs, live)}"`;
      });
    }
    const abs = resolveRef(base, t, true);
    if (live) noteLiveHost(abs);
    return proxyUrl(abs, live);
  }).join('\n');
}

/* --- Live TV playlist --- */
function parseLivePlaylist(text) {
  const channels = [];
  const groups = [];
  const seenGroups = new Set();
  let cur = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attr = name => { const m = line.match(new RegExp(name + '="([^"]*)"')); return m ? m[1].trim() : ''; };
      const comma = line.lastIndexOf(',');
      const name = (comma >= 0 ? line.slice(comma + 1).trim() : '') || attr('tvg-name') || 'Channel';
      cur = { name, logo: attr('tvg-logo'), group: attr('group-title') || 'Other' };
      continue;
    }
    if (line.startsWith('#') || !cur) continue;
    let u = null;
    try { u = new URL(line); } catch { cur = null; continue; }
    const ch = cur;
    cur = null;
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    if (u.username || u.password || !isPublicLiveHost(u.hostname)) continue;
    /* Direct .ts/.mp3 files cannot play in the browser player. */
    if (/\.(ts|mp3)$/i.test(u.pathname)) continue;
    if (!seenGroups.has(ch.group)) { seenGroups.add(ch.group); groups.push(ch.group); }
    channels.push({ name: ch.name, logo: ch.logo, group: ch.group, raw: u.href });
  }
  return { channels, groups };
}
async function fetchLivePlaylist() {
  const r = await fetch(LIVE_PLAYLIST_URL, { headers: upstreamHeaders(), redirect: 'follow', signal: AbortSignal.timeout(20000) });
  if (!r.ok) { cancelBody(r); throw new Error('playlist HTTP ' + r.status); }
  const text = utf8.decode(await readUpTo(r, MAX_PLAYLIST_BYTES));
  const { channels, groups } = parseLivePlaylist(text);
  if (!channels.length) throw new Error('playlist is empty');
  for (const ch of channels) noteLiveHost(ch.raw);
  liveCache.channels = channels.map((ch, i) => ({
    id: i, name: ch.name, logo: ch.logo, group: ch.group,
    url: proxyUrl(ch.raw, true)
  }));
  liveCache.groups = groups;
  liveCache.time = Date.now();
  liveCache.updatedAt = liveCache.time;
}
async function getLiveChannels(force) {
  if (!force && liveCache.channels.length && Date.now() - liveCache.time < LIVE_TTL) return liveCache;
  if (!liveFetchPromise) {
    liveFetchPromise = fetchLivePlaylist().finally(() => { liveFetchPromise = null; });
  }
  try { await liveFetchPromise; } catch (e) {
    /* Keep the old channel list if a refresh fails. */
    if (!liveCache.channels.length) throw e;
  }
  return liveCache;
}
async function handleLive() {
  try {
    const c = await getLiveChannels(false);
    return json(200, { ok: true, channels: c.channels, groups: c.groups, updatedAt: c.updatedAt });
  } catch (e) {
    return json(502, { ok: false, error: 'live playlist unavailable' });
  }
}

async function readUpstreamText(url) {
  const r = await fetch(url, { headers: upstreamHeaders(), redirect: 'follow', signal: AbortSignal.timeout(12000) });
  if (!r.ok) { cancelBody(r); return null; }
  return utf8.decode(await readUpTo(r, INDEX_BYTES)).trim();
}

async function resolveKey(srv, kind, id, season, episode) {
  const rel = kind === 'movie' ? `${srv}/movie/${id}` : `${srv}/tv/${id}/S${season}.json`;
  const raw = await readUpstreamText(API_BASE + rel);
  if (!raw) return null;
  let key = raw;
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      key = String(obj[String(episode)] || obj[episode] || '').trim();
    } catch { return null; }
  }
  key = String(key || '').trim();
  if (!/^https?:\/\//i.test(key)) return null;
  if (key.toLowerCase().includes('bigf.imostatic')) return null;
  return key;
}

/* Check that a candidate URL really plays: playlist must load, a variant
   playlist must load, and the first segment must return real media bytes. */
async function probeStream(url) {
  const seen = new Set();
  const headers = upstreamHeaders();
  const first = await checkedFetch(url, headers, checkProbeUrl, seen, 12000);
  if (first.error) return { ok: false, error: first.error };
  const r = first.r;
  if (!r.ok) { cancelBody(r); return { ok: false, error: 'HTTP ' + r.status }; }
  const finalUrl = first.finalUrl;
  const okResult = extra => Object.assign({ ok: true, finalUrl, hosts: [...seen] }, extra || {});
  const buf = await readUpTo(r, MAX_PLAYLIST_BYTES);
  if (buf.length === 0) return { ok: false, error: 'empty response' };
  if (!startsWithAscii(buf, '#EXTM3U')) {
    if (buf[0] === 0x3c) return { ok: false, error: 'not a video stream' };
    return okResult({ hls: false });
  }
  const text = utf8.decode(buf);
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const isMaster = lines.some(l => l.startsWith('#EXT-X-STREAM-INF'));
  async function probeMedia(playlistUrl, playlistText) {
    const mapMatch = playlistText.match(/#EXT-X-MAP:URI="([^"]+)"/);
    const segLine = playlistText.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#'));
    if (!segLine) return false;
    const refs = [segLine];
    if (mapMatch) refs.push(mapMatch[1]);
    for (const ref of refs) {
      const su = resolveRef(playlistUrl, ref, true);
      const sr = await checkedFetch(su, upstreamHeaders({ 'Range': 'bytes=0-2047' }), checkProbeUrl, seen, 12000);
      if (sr.error || !sr.r.ok) { cancelBody(sr.r); return false; }
      const sb = await readUpTo(sr.r, SNIFF_BYTES);
      if (sb.length === 0 || sb[0] === 0x3c) return false;
    }
    return true;
  }
  if (!isMaster) {
    return (await probeMedia(finalUrl, text)) ? okResult({ hls: true }) : { ok: false, error: 'segments failed' };
  }
  const variants = lines.filter(l => !l.startsWith('#')).slice(0, 4);
  for (const v of variants) {
    const vu = resolveRef(finalUrl, v, true);
    const vr = await checkedFetch(vu, headers, checkProbeUrl, seen, 12000);
    if (vr.error || !vr.r.ok) { cancelBody(vr.r); continue; }
    const vt = utf8.decode(await readUpTo(vr.r, MAX_PLAYLIST_BYTES));
    if (!vt.startsWith('#EXTM3U')) continue;
    if (await probeMedia(vr.finalUrl, vt)) return okResult({ hls: true });
  }
  return { ok: false, error: 'no playable variant' };
}

async function handleSource(urlObj) {
  const q = urlObj.searchParams;
  const srv = q.get('srv') || '';
  const kind = q.get('kind') === 'tv' ? 'tv' : 'movie';
  const id = (q.get('id') || '').replace(/[^0-9]/g, '');
  const season = (q.get('s') || '1').replace(/[^0-9]/g, '') || '1';
  const episode = (q.get('e') || '1').replace(/[^0-9]/g, '') || '1';
  if (!SOURCES.includes(srv) || !id) return json(400, { ok: false, error: 'bad request' });
  const cacheKey = `${srv}|${kind}|${id}|${season}|${episode}`;
  const hit = probeCache.get(cacheKey);
  if (hit && Date.now() - hit.time < CACHE_TTL) return json(200, hit.result);

  let result = { ok: false, error: 'source has no stream for this title' };
  try {
    const candidate = await resolveKey(srv, kind, id, season, episode);
    if (candidate) {
      const probe = await probeStream(candidate);
      if (probe.ok) {
        for (const h of probe.hosts || []) learnedHosts.add(h);
        result = {
          ok: true, key: srv, label: LABELS[srv] || srv,
          url: proxyUrl(candidate), hls: probe.hls
        };
      } else {
        result = { ok: false, error: probe.error || 'source failed' };
      }
    }
  } catch (e) {
    result = { ok: false, error: 'lookup failed' };
  }
  if (result.ok) {
    if (probeCache.size > 500) {
      const now = Date.now();
      for (const [k, v] of probeCache) if (now - v.time >= CACHE_TTL) probeCache.delete(k);
      if (probeCache.size > 500) probeCache.delete(probeCache.keys().next().value);
    }
    probeCache.set(cacheKey, { time: Date.now(), result });
  }
  return json(200, result);
}

function proxyHead(extra) {
  return Object.assign({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, extra || {});
}
function textRes(status, text) {
  return new Response(text, { status, headers: proxyHead({ 'Content-Type': 'text/plain' }) });
}
/* Streams media straight to the client. Only playlists are buffered. */
async function handleProxy(request, urlObj) {
  const target = urlObj.searchParams.get('url');
  if (!target) return json(400, { error: 'bad url' });
  const live = urlObj.searchParams.get('live') === '1';
  const checkFn = live ? checkLiveUrl : checkProxyUrl;
  if (!checkFn(target)) return json(403, { error: 'host not allowed' });
  const extra = {};
  if (request.headers.get('range')) extra.Range = request.headers.get('range');
  const got = await checkedFetch(target, upstreamHeaders(extra), checkFn, null, 20000);
  if (got.error) return textRes(got.status, got.error === 'blocked' ? 'Host not allowed' : 'Upstream fetch failed');
  const up = got.r;
  if (up.status >= 400) {
    cancelBody(up);
    return textRes(up.status, 'Upstream error ' + up.status);
  }
  const ct = (up.headers.get('content-type') || '').toLowerCase();
  /* Never serve web pages or scripts through the proxy: this blocks phishing pages. */
  if (/html|javascript|ecmascript|xml/i.test(ct)) {
    cancelBody(up);
    return textRes(415, 'Blocked: not a media stream');
  }
  const finalUrl = got.finalUrl;
  const reader = up.body && up.body.getReader ? up.body.getReader() : null;
  let firstChunk = new Uint8Array(0);
  let done = false;
  try {
    if (reader) {
      const x = await reader.read();
      done = !!x.done;
      if (!done) firstChunk = x.value;
    } else {
      firstChunk = new Uint8Array(await up.arrayBuffer());
      done = true;
    }
  } catch {
    cancelBody(up);
    return textRes(502, 'Upstream read failed');
  }
  const isPlaylist = startsWithAscii(firstChunk, '#EXTM3U') || /mpegurl/i.test(ct);
  if (isPlaylist) {
    try {
      const chunks = [firstChunk];
      let total = firstChunk.length;
      while (reader && !done && total < MAX_PLAYLIST_BYTES) {
        const x = await reader.read();
        if (x.done) break;
        chunks.push(x.value);
        total += x.value.length;
      }
      if (reader) { try { await reader.cancel(); } catch {} }
      const text = rewritePlaylist(utf8.decode(concatBytes(chunks, MAX_PLAYLIST_BYTES)), finalUrl, live);
      const body = encoder.encode(text);
      const headers = proxyHead({ 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': String(body.length) });
      return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers });
    } catch {
      return textRes(502, 'Upstream read failed');
    }
  }
  if (firstChunk[0] === 0x3c) {
    if (reader) { try { await reader.cancel(); } catch {} }
    return textRes(415, 'Blocked: not a media stream');
  }
  const headers = proxyHead({
    'Content-Type': ct || 'application/octet-stream',
    'Accept-Ranges': up.headers.get('accept-ranges') || 'bytes'
  });
  if (up.headers.get('content-length')) headers['Content-Length'] = up.headers.get('content-length');
  if (up.headers.get('content-range')) headers['Content-Range'] = up.headers.get('content-range');
  if (request.method === 'HEAD' || !reader || done) {
    if (reader) { try { await reader.cancel(); } catch {} }
    return new Response(request.method === 'HEAD' ? null : firstChunk, { status: up.status, headers });
  }
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      if (firstChunk.length) controller.enqueue(firstChunk);
      (async () => {
        try {
          while (!cancelled) {
            const x = await reader.read();
            if (x.done) break;
            if (!cancelled) controller.enqueue(x.value);
          }
          if (!cancelled) controller.close();
        } catch {
          if (!cancelled) { try { controller.error(new Error('stream failed')); } catch {} }
        }
      })();
    },
    cancel() {
      cancelled = true;
      try { reader.cancel(); } catch {}
    }
  });
  return new Response(stream, { status: up.status, headers });
}

function json(status, obj) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  };
  return new Response(JSON.stringify(obj), { status, headers });
}

/* --- Cross-device sync ---
   Needs a KV namespace bound as SYNC (see README). The user's private sync
   code is hashed before it becomes a key, so the raw code is never stored. */
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function handleSync(request, urlObj, env) {
  const kv = env && env.SYNC;
  if (!kv) return json(503, { ok: false, error: 'Sync is not set up on this server yet.' });
  const valid = c => /^[A-Za-z0-9_-]{8,64}$/.test(c);
  if (request.method === 'GET') {
    const code = String(urlObj.searchParams.get('code') || '').trim();
    if (!valid(code)) return json(400, { ok: false, error: 'Use a code of 8 to 64 letters, numbers, - or _.' });
    const raw = await kv.get('sync:' + await sha256Hex(code));
    if (!raw) return json(404, { ok: false, error: 'No saved data for this code.' });
    return new Response(raw, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
    });
  }
  if (request.method !== 'POST') return json(405, { ok: false, error: 'method not allowed' });
  let body;
  try { body = await request.json(); } catch { return json(400, { ok: false, error: 'bad json' }); }
  const code = String((body && body.code) || '').trim();
  if (!valid(code)) return json(400, { ok: false, error: 'Use a code of 8 to 64 letters, numbers, - or _.' });
  if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) return json(400, { ok: false, error: 'bad data' });
  const payload = JSON.stringify({ data: body.data, updatedAt: Date.now() });
  if (payload.length > 200000) return json(413, { ok: false, error: 'Data is too large.' });
  await kv.put('sync:' + await sha256Hex(code), payload);
  return json(200, { ok: true, updatedAt: Date.now() });
}

export default {
  async fetch(request, env) {
    const urlObj = new URL(request.url);
    const pathname = urlObj.pathname;
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }
      });
    }
    try {
      if (pathname === '/api/source') return await handleSource(urlObj);
      if (pathname === '/api/live') return await handleLive();
      if (pathname === '/api/proxy') return await handleProxy(request, urlObj);
      if (pathname === '/api/health') return json(200, { ok: true, sources: SOURCES });
      if (pathname === '/api/sync') return await handleSync(request, urlObj, env);
      if (pathname.startsWith('/api/')) return json(404, { ok: false, error: 'not found' });
      /* Static files (security headers come from public/_headers). */
      return await env.ASSETS.fetch(request);
    } catch (e) {
      console.error('streamora worker error:', pathname, e && e.message ? e.message : e);
      return json(500, { ok: false, error: 'server error' });
    }
  }
};
