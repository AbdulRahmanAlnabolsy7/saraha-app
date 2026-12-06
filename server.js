import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const assets = new Map([
  ['/app.css', ['text/css; charset=utf-8', 'app.css']],
  ['/app.js', ['text/javascript; charset=utf-8', 'app.js']],
  ['/', ['text/html; charset=utf-8', 'index.html']],
].map(([route, [type, name]]) => [route, [type, readFileSync(new URL('./public/' + name, import.meta.url))]]));
const profile = { slug: 'mariam-demo', name: 'Mariam (Demo)' };
const maxBody = 4096;
const sessionAge = 8 * 60 * 60 * 1000;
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

export function createApp({ password, now = Date.now } = {}) {
  if (typeof password !== 'string' || password.length < 12) throw new Error('Use a demo password of at least 12 characters.');
  const passwordDigest = hash(password);
  const sessions = new Map();
  let open = true;
  let messages = [
    { id: randomUUID(), text: 'Your study group notes helped me understand the assignment. Thanks!', createdAt: new Date(now()).toISOString(), reported: false },
  ];
  const allowMessage = limiter({ max: 6, window: 15 * 60_000, now });
  const allowGlobalMessage = limiter({ max: 25, window: 60_000, now });
  const allowLogin = limiter({ max: 8, window: 15 * 60_000, now });
  const allowGlobalLogin = limiter({ max: 30, window: 15 * 60_000, now });

  function signedIn(req) {
    const token = cookieValue(req);
    if (!token) return false;
    const until = sessions.get(token);
    if (until > now()) return true;
    sessions.delete(token);
    return false;
  }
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
      const path = new URL(req.url, 'http://localhost').pathname;
      const method = req.method;
      const who = req.socket.remoteAddress || 'unknown';

      if (method === 'GET') {
        const asset = assets.get(path === '/u/' + profile.slug || path === '/inbox' ? '/' : path);
        if (asset) {
          res.writeHead(200, { 'Content-Type': asset[0] });
          res.end(asset[1]);
          return;
        }
        if (path === '/api/profile/' + profile.slug) return json(res, 200, { ...profile, open });
        if (path === '/api/inbox') {
          if (!signedIn(req)) throw problem(401, 'Sign in to open the private inbox.');
          return json(res, 200, { profile: { ...profile, open }, messages });
        }
        throw problem(404, 'Not found.');
      }

      if (method !== 'POST') throw problem(405, 'Method not allowed.');
      if (path === '/api/profile/' + profile.slug + '/messages') {
        if (!allowMessage(who) || !allowGlobalMessage('global')) throw problem(429, 'Too many messages. Try again later.');
        const body = await jsonBody(req);
        if (!open) throw problem(409, 'This profile is not accepting feedback.');
        if (!requiredText(body.text, 500)) throw problem(400, 'Write a message between 1 and 500 characters.');
        if (messages.length >= 200) throw problem(409, 'This inbox is full.');
        messages.unshift({ id: randomUUID(), text: body.text.trim(), createdAt: new Date(now()).toISOString(), reported: false });
        return json(res, 201, { message: 'Feedback sent.' });
      }
      if (path === '/api/login') {
        if (!allowLogin(who) || !allowGlobalLogin('global')) throw problem(429, 'Too many sign-in attempts. Try again later.');
        const body = await jsonBody(req);
        if (!requiredText(body.password, 256) || !timingSafeEqual(hash(body.password), passwordDigest)) {
          throw problem(401, 'Incorrect demo password.');
        }
        for (const [token, until] of sessions) if (until <= now()) sessions.delete(token);
        const existing = cookieValue(req);
        if (existing) sessions.delete(existing);
        if (sessions.size >= 100) throw problem(503, 'Too many active demo sessions.');
        const token = randomBytes(32).toString('hex');
        sessions.set(token, now() + sessionAge);
        res.setHeader('Set-Cookie', sessionCookie(token, sessionAge / 1000, req));
        return json(res, 200, { message: 'Signed in.' });
      }

      if (!signedIn(req)) throw problem(401, 'Sign in to manage the private inbox.');
      const body = await jsonBody(req);
      if (path === '/api/logout') {
        sessions.delete(cookieValue(req));
        res.setHeader('Set-Cookie', sessionCookie('', 0, req));
        return json(res, 200, { message: 'Signed out.' });
      }
      if (path === '/api/inbox/reception') {
        if (typeof body.open !== 'boolean') throw problem(400, 'Choose whether feedback is open.');
        open = body.open;
        return json(res, 200, { open });
      }
      if (path === '/api/inbox/clear') {
        if (body.confirm !== true) throw problem(400, 'Confirm before clearing messages.');
        messages = [];
        return json(res, 200, { message: 'Inbox cleared.' });
      }
      const reportId = path.match(/^\/api\/inbox\/messages\/([a-f0-9-]{36})\/report$/)?.[1];
      if (reportId) {
        const message = messages.find((entry) => entry.id === reportId);
        if (!message) throw problem(404, 'Message not found.');
        message.reported = true;
        return json(res, 200, { message: 'Marked for review.' });
      }
      throw problem(404, 'Not found.');
    } catch (error) {
      req.resume();
      if (res.headersSent || res.destroyed) return;
      if (!error.status) console.error(error);
      json(res, error.status || 500, { message: error.status ? error.message : 'Something went wrong.' });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const password = process.env.SARAHA_DEMO_PASSWORD || randomBytes(16).toString('hex');
  const app = createApp({ password });
  app.listen(Number(process.env.PORT || 4173), '127.0.0.1', () => {
    const origin = 'http://127.0.0.1:' + app.address().port;
    console.log('Public demo: ' + origin + '/u/' + profile.slug);
    console.log('Private inbox: ' + origin + '/inbox');
    if (!process.env.SARAHA_DEMO_PASSWORD) console.log('This run’s demo password: ' + password);
  });
}
