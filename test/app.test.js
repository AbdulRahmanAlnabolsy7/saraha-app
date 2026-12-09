import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { createApp } from '../server.js';

const password = 'disposable-test-password';
const publicAPI = '/api/profile/mariam-demo';

async function client(t, now, dbPath) {
  const app = createApp({ password, now, dbPath });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const close = async () => { if (app.listening) await new Promise((done) => app.close(done)); };
  t.after(close);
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
  return { get, post, login, origin, close };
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
  assert.deepEqual(await (await c.get(publicAPI)).json(), { slug: 'mariam-demo', name: 'ABDULRAHMAN', open: true });
  assert.equal((await c.get('/api/inbox')).status, 401);
  assert.equal((await c.post('/api/inbox/reception', { open: false })).status, 401);
  assert.equal((await c.post(publicAPI + '/messages', { text: '   ' })).status, 400);
  assert.equal((await c.post(publicAPI + '/messages', { text: 'x'.repeat(501) })).status, 400);
  const fictional = '<img src=x onerror=alert(1)> Hi from a demo visitor.';
  assert.equal((await c.post(publicAPI + '/messages', { text: fictional, name: 'Not stored', ip: 'Not stored' })).status, 201);
  const owner = await c.login();
  const inbox = await (await c.get('/api/inbox', owner)).json();
  const note = inbox.messages[0];
  assert.deepEqual(Object.keys(note).sort(), ['archived', 'category', 'createdAt', 'id', 'priority', 'privateNote', 'reported', 'revision', 'text']);
  assert.equal(note.text, fictional);
  assert.equal(note.reported, false);
  const report = '/api/inbox/messages/' + note.id + '/report';
  assert.equal((await c.post(report, {})).status, 401);
  assert.equal((await c.post(report, {revision:1}, owner)).status, 200);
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

test('SQLite preserves inbox flags, archive, and pause across restarts; not sessions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'saraha-test-'));
  const db = join(dir, 'state.sqlite');
  try {
    const c = await client(t, undefined, db);
    const before = await c.login();
    assert.equal((await c.post(publicAPI + '/messages', { text: 'ملاحظة بدون اسم' })).status, 201);
    const id = (await (await c.get('/api/inbox', before)).json()).messages[0].id;
    const action = '/api/inbox/messages/' + id;
    assert.equal((await c.post(action + '/archive', {})).status, 401);
    assert.equal((await c.post(action + '/report', {revision:1}, before)).status, 200);
    assert.equal((await c.post(action + '/archive', {revision:2}, before)).status, 200);
    assert.equal((await c.post('/api/inbox/reception', {open:false}, before)).status, 200);
    await c.close();
    const after = await client(t, undefined, db);
    try {
      assert.equal((await after.get('/api/inbox', before)).status, 401);
      assert.equal((await (await after.get(publicAPI)).json()).open, false);
      const owner = await after.login();
      const {messages} = await (await after.get('/api/inbox', owner)).json();
      assert.equal(messages.length, 2);
      assert.deepEqual(messages[0], {id, text:'ملاحظة بدون اسم', createdAt:messages[0].createdAt, reported:true, archived:true, revision:3, category:'general', priority:'normal', privateNote:''});
      assert.equal((await after.post(action + '/restore', {revision:3}, owner)).status, 200);
      assert.equal((await after.post(action + '/delete', {confirm:true,revision:4}, owner)).status, 409);
      assert.equal((await after.post(action + '/unreport', {revision:4}, owner)).status, 200);
      assert.equal((await after.post(action + '/archive', {revision:5}, owner)).status, 200);
      assert.equal((await after.post(action + '/delete', {revision:6}, owner)).status, 400);
      assert.equal((await after.post(action + '/delete', {confirm:true,revision:6}, owner)).status, 200);
      assert.equal((await after.post(action + '/delete', {confirm:true,revision:6}, owner)).status, 404);
      assert.equal((await (await after.get('/api/inbox', owner)).json()).messages.length, 1);
    } finally { await after.close(); }
  } finally { await rm(dir, {recursive:true, force:true}); }
});

test('clearing an inbox does not reinsert seed data on next start', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'saraha-empty-'));
  const db = join(dir, 'state.sqlite');
  try {
    const c = await client(t, undefined, db);
    const owner = await c.login();
    assert.equal((await c.post('/api/inbox/clear', {confirm:true}, owner)).status, 200);
    await c.close();
    const after = await client(t, undefined, db);
    try {
      const owner2 = await after.login();
      assert.deepEqual((await (await after.get('/api/inbox', owner2)).json()).messages, []);
    } finally { await after.close(); }
  } finally { await rm(dir, {recursive:true, force:true}); }
});

test('concurrent anonymous retries create one row and one event; restart preserves replay, payload mismatch is 409', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'saraha-retry-'));
  const db = join(dir, 'state.sqlite');
  const key = {'idempotency-key':'same-visitor-request-key-12345'};
  const submit = (c, text = 'Retry-safe demo') => c.post(publicAPI + '/messages', {text}, key);
  try {
    const first = await client(t, undefined, db);
    const responses = await Promise.all([submit(first), submit(first)]);
    assert.deepEqual(responses.map(r => r.status), [201, 201]);
    assert.deepEqual(responses.map(r => r.headers.get('idempotency-replayed')).sort(), ['false','true']);
    assert.deepEqual(await responses[0].json(), await responses[1].json());
    await first.close();
    const after = await client(t, undefined, db);
    try {
      assert.equal((await submit(after)).headers.get('idempotency-replayed'), 'true');
      assert.equal((await submit(after,'Different text')).status, 409);
      const owner = await after.login();
      assert.deepEqual(await (await after.get('/api/inbox/stats',owner)).json(),{active:2,flagged:0,archived:0,priority:0,open:true});
      const inbox = await (await after.get('/api/inbox',owner)).json();
      const note = inbox.messages.find(m => m.text === 'Retry-safe demo');
      const audit = await (await after.get('/api/inbox/audit',owner)).json();
      assert.deepEqual(audit.events.map(e => [e.action,e.messageId,e.revision]),[['message.received',note.id,1]]);
      assert.ok(!JSON.stringify(audit).includes('Retry-safe demo'));
      assert.ok(!JSON.stringify(audit).includes(key['idempotency-key']));
      assert.equal((await after.post('/api/inbox/messages/'+note.id+'/archive',{revision:1},owner)).status,200);
      assert.equal((await after.post('/api/inbox/messages/'+note.id+'/delete',{revision:2,confirm:true},owner)).status,200);
      assert.equal((await submit(after)).status,410);
    } finally { await after.close(); }
  } finally { await rm(dir, {recursive:true, force:true}); }
});

test('competing owner writes accept one revision; stale write is rejected without an audit event', async (t) => {
  const c = await client(t);
  const owner = await c.login();
  const second = await c.login();
  const { messages:[note] } = await (await c.get('/api/inbox',owner)).json();
  const path = '/api/inbox/messages/' + note.id;
  const results = await Promise.all([
    c.post(path + '/report',{revision:1},owner),
    c.post(path + '/archive',{revision:1},second)
  ]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(await results.find(r=>r.status===409).json(),{
    message:'This message changed. Refresh and try again.',code:'STALE_REVISION',revision:2
  });
  const {events} = await (await c.get('/api/inbox/audit',owner)).json();
  assert.equal(events.length,1);
  assert.equal(events[0].revision,2);
  assert.equal((await c.post(path+'/restore',{},owner)).status,400);
});

test('owner-only server-side filters, search, cursor pagination and stats', async (t) => {
  const c = await client(t, () => 10_000);
  for (const term of ['Demo Mercury','Demo Venus','Demo Mars','Distinct']) {
    assert.equal((await c.post(publicAPI+'/messages',{text:term})).status,201);
  }
  for (const resource of ['page','stats','audit']) assert.equal((await c.get('/api/inbox/'+resource)).status,401);
  const owner = await c.login();
  const api = '/api/inbox/page?view=active&q=Demo&limit=2';
  const one = await (await c.get(api,owner)).json();
  assert.equal(one.messages.length,2);
  assert.ok(one.nextCursor);
  const two = await (await c.get(api+'&cursor='+one.nextCursor,owner)).json();
  assert.equal(two.messages.length,1);
  assert.equal(two.nextCursor,null);
  assert.equal(new Set([...one.messages,...two.messages].map(m=>m.id)).size,3);
  assert.equal((await c.get(api+'&cursor=bad',owner)).status,400);
  assert.equal((await c.get('/api/inbox/page?limit=51',owner)).status,400);
  assert.equal((await c.get('/api/inbox/page?view=other',owner)).status,400);
  const doc = await (await c.get('/openapi.json')).json();
  assert.ok(doc.paths['/api/inbox/page']);
});

test('existing V2 database is migrated without losing a message, flag or pause', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'saraha-migration-'));
  const dbPath = join(dir,'state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE reception (id INTEGER PRIMARY KEY CHECK(id = 1), open INTEGER NOT NULL CHECK(open IN (0,1))) STRICT;
    CREATE TABLE messages (id TEXT NOT NULL UNIQUE, text TEXT NOT NULL, createdAt TEXT NOT NULL,
      reported INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0) STRICT;
    INSERT INTO reception VALUES (1,0);
    INSERT INTO messages VALUES ('12345678-1111-1111-1111-123456789abc','Migrated note','2026-12-08T12:00:00.000Z',1,0);
  `);
  db.close();
  try {
    const c = await client(t, undefined, dbPath);
    try {
      const owner = await c.login();
      const got = await (await c.get('/api/inbox',owner)).json();
      assert.equal(got.profile.open,false);
      assert.equal(got.messages.length,1);
      assert.deepEqual([got.messages[0].text,got.messages[0].reported,got.messages[0].revision],['Migrated note',true,1]);
    } finally { await c.close(); }
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('a retry can acknowledge an earlier delivery while paused, but a new key cannot create a note', async (t) => {
  let time = 10_000;
  const c = await client(t, () => time);
  const key = {'idempotency-key':'passed-before-pause-123456789'};
  const owner = await c.login();
  const send = publicAPI+'/messages';
  const text = {text:'Delivered before pause'};
  assert.equal((await c.post(send,text,key)).status,201);
  assert.equal((await c.post('/api/inbox/reception',{open:false},owner)).status,200);
  assert.equal((await c.post(send,text,key)).headers.get('idempotency-replayed'),'true');
  assert.equal((await c.post(send,text,{'idempotency-key':'new-request-while-paused-1234'})).status,409);
  time += 24 * 60 * 60 * 1000 + 1;
  assert.equal((await c.post(send,text,key)).status,409);
  const owner2 = await c.login();
  const stats = await (await c.get('/api/inbox/stats',owner2)).json();
  assert.deepEqual(stats,{active:2,flagged:0,archived:0,priority:0,open:false});
});

const linksAPI = '/api/inbox/links';
const linkHeaders = (issue) => ({'x-feedback-link':new URL(issue.path,'http://localhost').searchParams.get('k')});

test('link-only mode and an atomic one-note quota hold under competing submissions', async (t) => {
  const c = await client(t);
  const owner = await c.login();
  assert.equal((await c.get(linksAPI)).status,401);
  assert.equal((await c.post('/api/inbox/access',{linkOnly:true})).status,401);
  assert.equal((await c.post('/api/inbox/access',{linkOnly:true},owner)).status,200);
  assert.equal((await (await c.get(publicAPI)).json()).open,false);
  assert.equal((await c.post(publicAPI+'/messages',{text:'No link'})).status,403);
  const issued = await c.post(linksAPI,{label:'Single response',minutes:5,capacity:1},owner);
  assert.equal(issued.status,201);
  const link = await issued.json();
  const token = linkHeaders(link);
  assert.equal((await (await c.get(publicAPI,token)).json()).open,true);
  const text = ['First candidate','Second candidate'];
  const results = await Promise.all(text.map((message,i)=>c.post(publicAPI+'/messages',{text:message},
    {...token,'idempotency-key':'test-collection-request-key-'+i})));
  assert.deepEqual(results.map(x=>x.status).sort(),[201,403]);
  const winner = results.findIndex(x=>x.status===201);
  assert.equal((await c.post(publicAPI+'/messages',{text:text[winner]},{...token,'idempotency-key':'test-collection-request-key-'+winner})).headers.get('idempotency-replayed'),'true');
  const list = await (await c.get(linksAPI,owner)).json();
  assert.equal(list.links[0].used,1);
  assert.ok(!JSON.stringify(list).includes(token['x-feedback-link']));
  assert.equal((await (await c.get(publicAPI,token)).json()).open,false);
});

test('collection links expire and can be revoked without invalidating unrelated links', async (t) => {
  let time = 10_000;
  const c = await client(t,()=>time);
  const owner = await c.login();
  const issue = async (label,minutes) => (await c.post(linksAPI,{label,minutes,capacity:3},owner)).json();
  const one=await issue('Revoke this',30), two=await issue('Expires early',5), three=await issue('Kept',30);
  assert.equal((await c.post(linksAPI+'/'+one.id+'/revoke',{},owner)).status,200);
  assert.equal((await c.post(publicAPI+'/messages',{text:'Revoked'},linkHeaders(one))).status,403);
  time += 5 * 60_000;
  assert.equal((await c.post(publicAPI+'/messages',{text:'Expired'},linkHeaders(two))).status,403);
  assert.equal((await c.post(publicAPI+'/messages',{text:'Still valid'},linkHeaders(three))).status,201);
});

test('priority and private review note are versioned, filterable, and not included in the activity log', async (t) => {
  const c = await client(t);
  const owner = await c.login();
  const {messages:[note]} = await (await c.get('/api/inbox',owner)).json();
  const route='/api/inbox/messages/'+note.id+'/triage';
  const fields={revision:1,category:'question',priority:'high',privateNote:'Internal demo note'};
  assert.equal((await c.post(route,fields)).status,401);
  assert.equal((await c.post(route,{...fields,category:'unknown'},owner)).status,400);
  assert.equal((await c.post(route,fields,owner)).status,200);
  assert.equal((await c.post(route,fields,owner)).status,409);
  const {messages} = await (await c.get('/api/inbox/page?view=priority',owner)).json();
  assert.deepEqual([messages[0].category,messages[0].priority,messages[0].privateNote,messages[0].revision],['question','high','Internal demo note',2]);
  const audit = await (await c.get('/api/inbox/audit',owner)).json();
  assert.deepEqual(audit.events.map(x=>x.action),['message.triage']);
  assert.ok(!JSON.stringify(audit).includes(fields.privateNote));
  assert.equal((await c.get('/api/inbox/page?view=priority')).status,401);
});

test('one owner session can revoke another, and idle expiry is enforced by the server', async (t) => {
  let time = 10_000;
  const c = await client(t,()=>time);
  const mine = await c.login(), other = await c.login();
  const route = '/api/inbox/sessions';
  assert.equal((await c.get(route)).status,401);
  const {sessions} = await (await c.get(route,mine)).json();
  assert.equal(sessions.length,2);
  assert.ok(!JSON.stringify(sessions).includes(mine.cookie.split('=')[1]));
  assert.equal((await c.post(route+'/'+sessions.find(x=>x.current).id+'/revoke',{},mine)).status,409);
  assert.equal((await c.post(route+'/'+sessions.find(x=>!x.current).id+'/revoke',{},mine)).status,200);
  assert.equal((await c.get('/api/inbox',other)).status,401);
  assert.equal((await c.get('/api/inbox',mine)).status,200);
  time += 30*60_000;
  assert.equal((await c.get('/api/inbox',mine)).status,401);
});

test('link quota and link-only policy survive a restart of the local database', async (t) => {
  const dir=await mkdtemp(join(tmpdir(),'saraha-links-'));
  const db=join(dir,'state.sqlite');
  try {
    const c=await client(t,undefined,db);
    const owner=await c.login();
    await c.post('/api/inbox/access',{linkOnly:true},owner);
    const issued=await (await c.post(linksAPI,{label:'Restart',minutes:10,capacity:1},owner)).json();
    const headers=linkHeaders(issued);
    assert.equal((await c.post(publicAPI+'/messages',{text:'One'},headers)).status,201);
    await c.close();
    const after = await client(t,undefined,db);
    try {
      assert.equal((await (await after.get(publicAPI)).json()).open,false);
      assert.equal((await after.post(publicAPI+'/messages',{text:'Two'},headers)).status,403);
      const owner2=await after.login();
      assert.equal((await (await after.get(linksAPI,owner2)).json()).links[0].used,1);
    } finally { await after.close(); }
  } finally { await rm(dir,{recursive:true,force:true}); }
});
