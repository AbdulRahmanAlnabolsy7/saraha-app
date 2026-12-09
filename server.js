import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openStore } from './store.js';
import { ownerSessions, absoluteSessionAge } from './sessions.js';

const assets = new Map([
  ['/app.css', ['text/css; charset=utf-8', 'app.css']],
  ['/app.js', ['text/javascript; charset=utf-8', 'app.js']],
  ['/', ['text/html; charset=utf-8', 'index.html']],
].map(([route, [type, name]]) => [route, [type, readFileSync(new URL('./public/' + name, import.meta.url))]]));
const contract = readFileSync(new URL('./openapi.json', import.meta.url));
const views = new Set(['active', 'flagged', 'archived', 'priority']);
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const pageLimit = (params, fallback, maximum) => {
  const raw = params.get('limit');
  if (raw === null) return fallback;
  if (!/^[1-9][0-9]*$/.test(raw) || Number(raw) > maximum) throw problem(400, 'Invalid limit.');
  return Number(raw);
};
function readCursor(token) {
  if (token === null) return null;
  try {
    if (!/^[a-zA-Z0-9_-]{1,180}$/.test(token)) throw new Error();
    const [createdAt, id, ...extra] = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    if (extra.length || !uuidPattern.test(id) || new Date(createdAt).toISOString() !== createdAt) throw new Error();
    return { createdAt, id };
  } catch { throw problem(400, 'Invalid cursor.'); }
}

const profile = { slug: 'mariam-demo', name: 'ABDULRAHMAN' };
const maxBody = 4096;
const categories = new Set(['general','suggestion','question','concern','praise']);
const priorities = new Set(['normal','high']);
function linkToken(req) {
  const token = req.headers['x-feedback-link'];
  if (token !== undefined && (typeof token !== 'string' || !/^[a-zA-Z0-9_-]{32}$/.test(token))) {
    throw problem(400,'Invalid collection link.');
  }
  return token;
}
const hash = (value) => createHash('sha256').update(value).digest();
const problem = (status, message) => Object.assign(new Error(message), { status });
const requiredText = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= limit;
const cookieValue = (req) => (req.headers.cookie || '').match(/(?:^|;\s*)saraha_session=([a-f0-9]{64})(?:;|$)/)?.[1];

function limiter({ max, window, now }) {
  const buckets = new Map();
  return (key) => {
    const time = now();
    const bucket = buckets.get(key);
    if (bucket && time < bucket.expires) {
      if (bucket.count >= max) return false;
      bucket.count++;
      return true;
    }
    if (buckets.size >= 4096) {
      for (const [k, state] of buckets) if (state.expires <= time) buckets.delete(k);
      if (buckets.size >= 4096 && !buckets.has(key)) return false;
    }
    buckets.set(key, { count: 1, expires: time + window });
    return true;
  };
}

async function jsonBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    req.resume();
    throw problem(415, 'Use application/json.');
  }
  if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
    req.resume();
    throw problem(403, 'Cross-origin writes are not allowed.');
  }
  const origin = req.headers.origin;
  if (origin && origin !== (req.socket.encrypted ? 'https://' : 'http://') + req.headers.host) {
    req.resume();
    throw problem(403, 'Cross-origin writes are not allowed.');
  }
  if (Number(req.headers['content-length']) > maxBody) {
    req.resume();
    throw problem(413, 'Request is too large.');
  }
  return await new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= maxBody) chunks.push(chunk);
      else reject(problem(413, 'Request is too large.'));
    });
    req.once('end', () => {
      if (size > maxBody) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error();
        resolve(body);
      } catch { reject(problem(400, 'Send a valid JSON object.')); }
    });
    req.once('error', reject);
  });
}

export function createApp({ password, now = Date.now, dbPath = ':memory:' } = {}) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw new Error('Use a demo password between 12 and 256 characters.');
  const passwordDigest = hash(password);
  const sessions = ownerSessions(now);
  const store = openStore(dbPath, now);
  const allowMessage = limiter({ max: 6, window: 15 * 60_000, now });
  const allowGlobalMessage = limiter({ max: 25, window: 60_000, now });
  const allowLogin = limiter({ max: 8, window: 15 * 60_000, now });
  const allowGlobalLogin = limiter({ max: 30, window: 15 * 60_000, now });

  const signedIn = (req) => sessions.check(cookieValue(req));
  function sessionCookie(token, age, req) {
    return 'saraha_session=' + token + '; Max-Age=' + age + '; Path=/; HttpOnly; SameSite=Strict' + (req.socket.encrypted ? '; Secure' : '');
  }
  function json(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  }

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      const method = req.method;
      const who = req.socket.remoteAddress || 'unknown';

      if (method === 'GET') {
        const asset = assets.get(path === '/u/' + profile.slug || path === '/inbox' ? '/' : path);
        if (asset) {
          res.writeHead(200, { 'Content-Type': asset[0] });
          res.end(asset[1]);
          return;
        }
        if (path === '/api/profile/' + profile.slug) return json(res, 200, { ...profile, open: store.linkOpen(linkToken(req)) });
        if (path === '/openapi.json') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(contract);
        }
        if (['/api/inbox', '/api/inbox/page', '/api/inbox/stats', '/api/inbox/audit', '/api/inbox/links', '/api/inbox/sessions'].includes(path)) {
          if (!signedIn(req)) throw problem(401, 'Sign in to open the private inbox.');
          if (path === '/api/inbox/links') return json(res, 200, {linkOnly:store.linkOnly(),links:store.links()});
          if (path === '/api/inbox/sessions') return json(res, 200, {sessions:sessions.list(cookieValue(req))});
          if (path === '/api/inbox/stats') return json(res, 200, store.stats());
          if (path === '/api/inbox/audit') return json(res, 200, { events:store.history(pageLimit(url.searchParams, 15, 50)) });
          if (path === '/api/inbox/page') {
            const view = url.searchParams.get('view') ?? 'active';
            const q = (url.searchParams.get('q') ?? '').trim();
            const limit = pageLimit(url.searchParams, 12, 50);
            const after = readCursor(url.searchParams.get('cursor'));
            if (!views.has(view) || q.length > 100) throw problem(400, 'Invalid view or search.');
            const rows = store.page({view, q, limit, after});
            const messages = rows.slice(0, limit);
            const last = messages.at(-1);
            const nextCursor = rows.length > limit
              ? Buffer.from(JSON.stringify([last.createdAt, last.id])).toString('base64url') : null;
            return json(res, 200, { messages, nextCursor });
          }
          return json(res, 200, { profile: { ...profile, open: store.isOpen() }, messages: store.messages() });
        }
        throw problem(404, 'Not found.');
      }

      if (method !== 'POST') throw problem(405, 'Method not allowed.');
      if (path === '/api/profile/' + profile.slug + '/messages') {
        const key = req.headers['idempotency-key'];
        if (key !== undefined && (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{24,128}$/.test(key))) {
          throw problem(400, 'Invalid Idempotency-Key.');
        }
        const body = await jsonBody(req);
        if (!requiredText(body.text, 500)) throw problem(400, 'Write a message between 1 and 500 characters.');
        const result = store.submit(body.text.trim(), key, () => allowMessage(who) && allowGlobalMessage('global'), linkToken(req));
        if (result === 'limited') throw problem(429, 'Too many messages. Try again later.');
        if (result === 'unavailable') throw problem(403, 'This collection link is unavailable.');
        if (result === 'paused') throw problem(409, 'This profile is not accepting feedback.');
        if (result === 'full') throw problem(409, 'This inbox is full.');
        if (result === 'gone') throw problem(410, 'The previous submission is no longer available.');
        if (result === 'conflict') throw problem(409, 'This request key belongs to a different message.');
        res.setHeader('Idempotency-Replayed', String(result === 'replayed'));
        return json(res, 201, { message:'Feedback sent.' });
      }
      if (path === '/api/login') {
        if (!allowLogin(who) || !allowGlobalLogin('global')) throw problem(429, 'Too many sign-in attempts. Try again later.');
        const body = await jsonBody(req);
        if (!requiredText(body.password, 256) || !timingSafeEqual(hash(body.password), passwordDigest)) {
          throw problem(401, 'Incorrect demo password.');
        }
        const token = sessions.open(cookieValue(req));
        if (!token) throw problem(503, 'Too many active demo sessions.');
        res.setHeader('Set-Cookie', sessionCookie(token, absoluteSessionAge / 1000, req));
        return json(res, 200, { message: 'Signed in.' });
      }

      if (!signedIn(req)) throw problem(401, 'Sign in to manage the private inbox.');
      const body = await jsonBody(req);
      const session = signedIn(req);
      if (!session) throw problem(401, 'Sign in to manage the private inbox.');
      if (path === '/api/inbox/access') {
        if (typeof body.linkOnly !== 'boolean') throw problem(400,'Choose link-only mode.');
        store.changePolicy(body.linkOnly);
        return json(res, 200, {linkOnly:body.linkOnly});
      }
      if (path === '/api/inbox/links') {
        if (!requiredText(body.label,60) || !Number.isSafeInteger(body.minutes) || body.minutes < 5 || body.minutes > 1440
          || !Number.isSafeInteger(body.capacity) || body.capacity < 1 || body.capacity > 50) {
          throw problem(400,'Use a label, 5–1440 minutes, and 1–50 submissions.');
        }
        const link = store.createLink({...body,label:body.label.trim()});
        if (!link) throw problem(409,'Too many active or unreleased collection links.');
        const {id,token,expires} = link;
        return json(res, 201, {id,expires,path:'/u/' + profile.slug + '?k=' + token});
      }
      const linkId = path.split('/')[4];
      if (path === '/api/inbox/links/' + linkId + '/revoke' && uuidPattern.test(linkId)) {
        if (!store.revoke(linkId)) throw problem(404,'Active collection link not found.');
        return json(res, 200, {message:'Link revoked.'});
      }
      if (path === '/api/inbox/sessions/' + linkId + '/revoke' && uuidPattern.test(linkId)) {
        const result = sessions.revoke(linkId,session.id);
        if (result === 'current') throw problem(409,'Use Sign out to close this session.');
        if (result === 'missing') throw problem(404,'Active session not found.');
        return json(res, 200, {message:'Session revoked.'});
      }
      if (path === '/api/logout') {
        sessions.close(cookieValue(req));
        res.setHeader('Set-Cookie', sessionCookie('', 0, req));
        return json(res, 200, { message: 'Signed out.' });
      }
      if (path === '/api/inbox/reception') {
        if (typeof body.open !== 'boolean') throw problem(400, 'Choose whether feedback is open.');
        store.setOpen(body.open);
        return json(res, 200, { open: body.open });
      }
      if (path === '/api/inbox/clear') {
        if (body.confirm !== true) throw problem(400, 'Confirm before clearing messages.');
        store.clear();
        return json(res, 200, { message: 'Inbox cleared.' });
      }
      const change = path.match(/^\/api\/inbox\/messages\/([a-f0-9-]{36})\/(report|unreport|archive|restore|delete|triage)$/);
      if (change) {
        const [, id, action] = change;
        if (!Number.isSafeInteger(body.revision) || body.revision < 1) throw problem(400, 'Send the current message revision.');
        if (action === 'delete' && body.confirm !== true) throw problem(400, 'Confirm before permanently deleting.');
        let triage;
        if (action === 'triage') {
          if (!categories.has(body.category) || !priorities.has(body.priority)
            || typeof body.privateNote !== 'string' || body.privateNote.trim().length > 240) {
            throw problem(400,'Choose a valid category, priority, and note up to 240 characters.');
          }
          triage = {category:body.category,priority:body.priority,privateNote:body.privateNote.trim()};
        }
        const result = store.mutate(id, action, body.revision, triage);
        if (result.status === 'missing') throw problem(404, 'Message not found.');
        if (result.status === 'stale') {
          return json(res, 409, { message:'This message changed. Refresh and try again.', code:'STALE_REVISION', revision:result.revision });
        }
        if (result.status === 'active') throw problem(409, 'Archive the message before deleting.');
        if (result.status === 'archived') throw problem(409, 'Restore this message before changing its triage.');
        return json(res, 200, { message:'Message updated.', revision:result.revision, changed:result.status === 'updated' });
      }
      throw problem(404, 'Not found.');
    } catch (error) {
      req.resume();
      if (res.headersSent || res.destroyed) return;
      if (!error.status) console.error(error);
      json(res, error.status || 500, { message: error.status ? error.message : 'Something went wrong.' });
    }
  });
  server.once('close', () => store.close());
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const password = process.env.SARAHA_DEMO_PASSWORD || randomBytes(16).toString('hex');
  const directory = new URL('./.data/', import.meta.url);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const app = createApp({ password, dbPath: fileURLToPath(new URL('saraha.sqlite', directory)) });
  app.listen(Number(process.env.PORT || 4173), '127.0.0.1', () => {
    const origin = 'http://127.0.0.1:' + app.address().port;
    console.log('Public demo: ' + origin + '/u/' + profile.slug);
    console.log('Private inbox: ' + origin + '/inbox');
    if (!process.env.SARAHA_DEMO_PASSWORD) console.log('This run’s demo password: ' + password);
  });
}
