// Time Management for Mohamed — notifications while the app is closed.
// A Cloudflare Worker. It needs:
//   • a D1 database bound to this Worker under the name  DB
//   • a Cron Trigger that runs every minute:  * * * * *
// Nothing else: it makes its own push keys the first time it runs.
//
// Free plan is enough: one run a minute, a few messages each time.
//
// The site sends it the reminders of the coming day and a half (signed in with Firebase).
// Every minute it sends the reminders that are due to every phone that turned notifications on.

const PROJECT = 'my-task-table';                       // Firebase project of the site
const SITE = 'https://my-task-table-by-mohammed.github.io';
const ORIGINS = [SITE, 'http://127.0.0.1:8790', 'http://localhost:8790'];
const MAX_ITEMS = 300;

export default {
  async fetch(req, env) {
    const cors = corsOf(req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    try {
      await setup(env);
      if (req.method === 'GET' && url.pathname === '/key') {
        const k = await vapid(env);
        return json({ key: k.pub }, 200, cors);
      }
      if (req.method === 'GET' && url.pathname === '/') {
        return new Response('Time Management notifications: running.', { headers: { 'content-type': 'text/plain; charset=utf-8', ...cors } });
      }
      if (req.method !== 'POST') return json({ error: 'not found' }, 404, cors);
      const body = await req.json().catch(() => null);
      if (!body || typeof body.token !== 'string') return json({ error: 'bad request' }, 400, cors);
      const uid = await firebaseUid(body.token);
      if (!uid) return json({ error: 'not signed in' }, 401, cors);

      if (url.pathname === '/sync') {
        if (body.sub) await saveSub(env, uid, body.sub);
        const n = await savePlan(env, uid, Array.isArray(body.items) ? body.items : []);
        return json({ ok: true, items: n }, 200, cors);
      }
      if (url.pathname === '/unsub') {
        if (body.endpoint) await env.DB.prepare('DELETE FROM subs WHERE uid=?1 AND endpoint=?2').bind(uid, String(body.endpoint)).run();
        return json({ ok: true }, 200, cors);
      }
      if (url.pathname === '/test') {
        const r = await sendTo(env, uid, { title: 'الإشعارات تعمل', body: 'سيصلك تنبيه كل مهمة في موعدها حتى لو كان التطبيق مغلقًا.', tag: 'test' });
        return json({ ok: true, sent: r }, 200, cors);
      }
      return json({ error: 'not found' }, 404, cors);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500, cors);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env, Date.now()));
  },
};

// ---------- storage ----------
async function setup(env) {
  if (setup.done) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, uid TEXT, p256dh TEXT, auth TEXT, at INTEGER)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS items (uid TEXT, id TEXT, at INTEGER, title TEXT, body TEXT, tag TEXT, sent INTEGER DEFAULT 0, PRIMARY KEY (uid, id))'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS items_due ON items (sent, at)'),
  ]);
  setup.done = true;
}

async function saveSub(env, uid, sub) {
  const ep = String(sub.endpoint || ''), k = sub.keys || {};
  if (!/^https:\/\//.test(ep) || !k.p256dh || !k.auth) return;
  await env.DB.prepare('INSERT OR REPLACE INTO subs (endpoint, uid, p256dh, auth, at) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(ep, uid, String(k.p256dh), String(k.auth), Date.now()).run();
}

async function savePlan(env, uid, items) {
  const now = Date.now();
  const clean = items
    .filter(x => x && typeof x.id === 'string' && Number.isFinite(x.at) && x.at > now - 60e3 && x.at < now + 3 * 864e5)
    .slice(0, MAX_ITEMS)
    .map(x => [String(x.id).slice(0, 120), Math.round(x.at), String(x.title || '').slice(0, 120), String(x.body || '').slice(0, 300), String(x.tag || '').slice(0, 80)]);
  const st = [env.DB.prepare('DELETE FROM items WHERE uid=?1 AND sent=0').bind(uid)];
  for (const [id, at, title, body, tag] of clean)
    st.push(env.DB.prepare('INSERT OR IGNORE INTO items (uid, id, at, title, body, tag, sent) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)').bind(uid, id, at, title, body, tag));
  st.push(env.DB.prepare('DELETE FROM items WHERE at < ?1').bind(now - 2 * 864e5));
  await env.DB.batch(st);
  return clean.length;
}

// ---------- every minute ----------
async function tick(env, now) {
  await setup(env);
  const due = (await env.DB.prepare('SELECT uid, id, title, body, tag FROM items WHERE sent=0 AND at <= ?1 AND at > ?2 ORDER BY at LIMIT 15')
    .bind(now + 30e3, now - 15 * 60e3).all()).results || [];
  if (!due.length) return 0;
  await env.DB.batch(due.map(d => env.DB.prepare('UPDATE items SET sent=1 WHERE uid=?1 AND id=?2').bind(d.uid, d.id)));
  let n = 0;
  for (const d of due) n += await sendTo(env, d.uid, { title: d.title, body: d.body, tag: d.tag || d.id });
  return n;
}

async function sendTo(env, uid, msg) {
  const subs = (await env.DB.prepare('SELECT endpoint, p256dh, auth FROM subs WHERE uid=?1').bind(uid).all()).results || [];
  const key = await vapid(env);
  let n = 0;
  for (const s of subs) {
    try {
      const r = await webPush(s, JSON.stringify(msg), key);
      if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM subs WHERE endpoint=?1').bind(s.endpoint).run();
      else if (r.ok) n++;
    } catch (e) {}
  }
  return n;
}

// ---------- push keys (VAPID), made once and kept in the database ----------
async function vapid(env) {
  if (vapid.k) return vapid.k;
  const row = await env.DB.prepare("SELECT v FROM kv WHERE k='vapid'").first();
  let jwk;
  if (row) jwk = JSON.parse(row.v);
  else {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
    await env.DB.prepare("INSERT OR IGNORE INTO kv (k, v) VALUES ('vapid', ?1)").bind(JSON.stringify(jwk)).run();
    const again = await env.DB.prepare("SELECT v FROM kv WHERE k='vapid'").first();
    jwk = JSON.parse(again.v);
  }
  const priv = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const pub = b64u(concat(new Uint8Array([4]), unb64u(jwk.x), unb64u(jwk.y)));
  vapid.k = { priv, pub };
  return vapid.k;
}

// signed once for each push service and reused for 6 hours (the free plan allows little work per request)
const authCache = new Map();
async function vapidAuth(endpoint, key) {
  const aud = new URL(endpoint).origin;
  const c = authCache.get(aud);
  if (c && c.until > Date.now()) return c.value;
  const value = await vapidSign(aud, key);
  authCache.set(aud, { value, until: Date.now() + 6 * 3600e3 });
  return value;
}
async function vapidSign(aud, key) {
  const enc = s => b64u(new TextEncoder().encode(JSON.stringify(s)));
  const unsigned = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE });
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.priv, new TextEncoder().encode(unsigned)));
  return 'vapid t=' + unsigned + '.' + b64u(sig) + ', k=' + key.pub;
}

// ---------- the message itself, encrypted for that phone (RFC 8291, aes128gcm) ----------
async function encrypt(sub, text) {
  const uaPub = unb64u(sub.p256dh), authSecret = unb64u(sub.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const te = new TextEncoder();
  const ikm = await hkdf(authSecret, shared, concat(te.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plain = concat(te.encode(text), new Uint8Array([2]));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  const head = new Uint8Array(21);
  head.set(salt, 0);
  new DataView(head.buffer).setUint32(16, 4096);
  head[20] = asPub.length;
  return concat(head, asPub, ct);
}

async function webPush(sub, text, key) {
  return fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '3600',
      Urgency: 'high',
      Authorization: await vapidAuth(sub.endpoint, key),
    },
    body: await encrypt(sub, text),
  });
}

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

// ---------- who is asking: a Firebase sign-in token of the site ----------
let jwks = null, jwksAt = 0;
async function firebaseUid(token) {
  const p = token.split('.');
  if (p.length !== 3) return null;
  let head, claims;
  try { head = JSON.parse(new TextDecoder().decode(unb64u(p[0]))); claims = JSON.parse(new TextDecoder().decode(unb64u(p[1]))); } catch (e) { return null; }
  if (head.alg !== 'RS256') return null;
  const now = Math.floor(Date.now() / 1000);
  if (claims.aud !== PROJECT || claims.iss !== 'https://securetoken.google.com/' + PROJECT) return null;
  if (!(claims.exp > now) || !(claims.iat <= now + 300) || typeof claims.sub !== 'string' || !claims.sub) return null;
  if (!jwks || Date.now() - jwksAt > 3600e3 || !jwks.find(k => k.kid === head.kid)) {
    const r = await firebaseUid.fetchKeys();
    jwks = r.keys || [];
    jwksAt = Date.now();
  }
  const jwk = jwks.find(k => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64u(p[2]), new TextEncoder().encode(p[0] + '.' + p[1]));
  return ok ? claims.sub : null;
}
firebaseUid.fetchKeys = async () => (await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')).json();

// ---------- small helpers ----------
function corsOf(req) {
  const o = req.headers.get('Origin') || '';
  return {
    'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : SITE,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
function json(o, status, extra) {
  return new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...extra } });
}
function concat(...a) {
  const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
  let i = 0;
  for (const x of a) { out.set(x, i); i += x.length; }
  return out;
}
function b64u(u8) {
  let s = '';
  for (const c of u8) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const b = atob(s), out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

