import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { createApp } from '../server.js';

const password = 'disposable-test-password';
const publicAPI = '/api/profile/mariam-demo';

async function client(t, now) {
  const app = createApp({ password, now });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise((done) => app.close(done)));
  const origin = 'http://127.0.0.1:' + app.address().port;
  const get = (path, headers = {}) => fetch(origin + path, { headers });
  const post = (path, body, headers = {}) => fetch(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  async function login() {
    const response = await post('/api/login', { password });
    assert.equal(response.status, 200);
    const setCookie = response.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly; SameSite=Strict/);
    return { cookie: setCookie.split(';')[0] };
  }
  return { get, post, login, origin };
}

test('portfolio pages and assets are served with browser safeguards', async (t) => {
  const c = await client(t);
  for (const path of ['/', '/u/mariam-demo', '/inbox']) {
    const response = await c.get(path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
    assert.match(await response.text(), /id="app"/);
  }
  assert.match((await c.get('/app.js')).headers.get('content-type'), /javascript/);
  assert.equal((await c.get('/u/unknown')).status, 404);
});

test('public visitor sends anonymous note; only signed-in owner can read and flag it', async (t) => {
  const c = await client(t);
  assert.deepEqual(await (await c.get(publicAPI)).json(), { slug: 'mariam-demo', name: 'Mariam (Demo)', open: true });
  assert.equal((await c.get('/api/inbox')).status, 401);
  assert.equal((await c.post('/api/inbox/reception', { open: false })).status, 401);
  assert.equal((await c.post(publicAPI + '/messages', { text: '   ' })).status, 400);
  assert.equal((await c.post(publicAPI + '/messages', { text: 'x'.repeat(501) })).status, 400);
  const fictional = '<img src=x onerror=alert(1)> Hi from a demo visitor.';
  assert.equal((await c.post(publicAPI + '/messages', { text: fictional, name: 'Not stored', ip: 'Not stored' })).status, 201);
  const owner = await c.login();
  const inbox = await (await c.get('/api/inbox', owner)).json();
  const note = inbox.messages[0];
  assert.deepEqual(Object.keys(note).sort(), ['createdAt', 'id', 'reported', 'text']);
  assert.equal(note.text, fictional);
  assert.equal(note.reported, false);
  const report = '/api/inbox/messages/' + note.id + '/report';
  assert.equal((await c.post(report, {})).status, 401);
  assert.equal((await c.post(report, {}, owner)).status, 200);
  assert.equal((await (await c.get('/api/inbox', owner)).json()).messages[0].reported, true);
});

test('owner can pause, reopen, and explicitly clear the inbox', async (t) => {
  const c = await client(t);
  const owner = await c.login();
  assert.equal((await c.post('/api/inbox/reception', { open: false }, owner)).status, 200);
  assert.equal((await (await c.get(publicAPI)).json()).open, false);
  assert.equal((await c.post(publicAPI + '/messages', { text: 'Blocked note' })).status, 409);
  assert.equal((await c.post('/api/inbox/reception', { open: true }, owner)).status, 200);
  assert.equal((await c.post(publicAPI + '/messages', { text: 'New demo note' })).status, 201);
  assert.equal((await c.post('/api/inbox/clear', {}, owner)).status, 400);
  assert.equal((await c.post('/api/inbox/clear', { confirm: true }, owner)).status, 200);
  assert.deepEqual((await (await c.get('/api/inbox', owner)).json()).messages, []);
  assert.equal((await c.post('/api/logout', {}, owner)).status, 200);
  assert.equal((await c.get('/api/inbox', owner)).status, 401);
});

test('browser cross-origin writes and oversized payloads are rejected', async (t) => {
  const c = await client(t);
  const send = publicAPI + '/messages';
  assert.equal((await c.post(send, { text: 'Demo' }, { origin: 'https://unrelated.example' })).status, 403);
  assert.equal((await c.post(send, {}, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await c.post(send, { text: 'x'.repeat(5000) })).status, 413);
  const chunked = await new Promise((resolve, reject) => {
    const request = http.request(c.origin + send, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
      response.once('error', reject);
    });
    request.once('error', reject);
    request.write('{"text":"');
    request.write('a'.repeat(4500));
    request.end('"}');
  });
  assert.equal(chunked, 413);
});

test('rate limits feedback and authentication attempts, not just UI controls', async (t) => {
  let time = 10_000;
  const c = await client(t, () => time);
  for (let i = 0; i < 6; i++) assert.equal((await c.post(publicAPI + '/messages', { text: 'Demo ' + i })).status, 201);
  assert.equal((await c.post(publicAPI + '/messages', { text: 'Limited' })).status, 429);
  for (let i = 0; i < 8; i++) assert.equal((await c.post('/api/login', { password: 'incorrect-password' })).status, 401);
  assert.equal((await c.post('/api/login', { password })).status, 429);
  time += 16 * 60_000;
  assert.equal((await c.post(publicAPI + '/messages', { text: 'New window' })).status, 201);
  assert.equal((await c.post('/api/login', { password })).status, 200);
});

test('inbox sessions expire after eight hours', async (t) => {
  let time = 10_000;
  const c = await client(t, () => time);
  const owner = await c.login();
  assert.equal((await c.get('/api/inbox', owner)).status, 200);
  time += 8 * 60 * 60_000;
  assert.equal((await c.get('/api/inbox', owner)).status, 401);
});
