import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server.js';

const password = 'fictional-api-demo';
const app = createApp({ password });
app.listen(0, '127.0.0.1');
await once(app, 'listening');
const origin = 'http://127.0.0.1:' + app.address().port;
const get = (path, headers) => fetch(origin+path, {headers});
const post = (path, body, headers) => fetch(origin+path, {
  method:'POST', headers:{'content-type':'application/json',...headers}, body:JSON.stringify(body),
});
try {
  const readAttempt = await get('/api/inbox/page');
  assert.equal(readAttempt.status,401);
  console.log('01 Private inbox without an owner session: HTTP',readAttempt.status);
  const key = {'Idempotency-Key':randomUUID()};
  const submit = () => post('/api/profile/mariam-demo/messages',{text:'Fictional feedback: add a worked example.'},key);
  const retries = await Promise.all([submit(),submit()]);
  assert.deepEqual(retries.map(r=>r.status),[201,201]);
  assert.deepEqual(retries.map(r=>r.headers.get('idempotency-replayed')).sort(),['false','true']);
  const signIn = await post('/api/login',{password});
  assert.equal(signIn.status,200);
  const owner = {cookie:signIn.headers.get('set-cookie').split(';')[0]};
  const page = await (await get('/api/inbox/page?q=worked%20example',owner)).json();
  assert.equal(page.messages.length,1);
  console.log('02 Two requests, same key: one inbox note; retry marked replayed.');
  const [note] = page.messages;
  const path = '/api/inbox/messages/'+note.id;
  const writes = await Promise.all([
    post(path+'/report',{revision:note.revision},owner),
    post(path+'/archive',{revision:note.revision},owner),
  ]);
  const statuses = writes.map(r=>r.status).sort();
  assert.deepEqual(statuses,[200,409]);
  console.log('03 Two competing owner updates: HTTP',statuses.join(' / '));
  const { events } = await (await get('/api/inbox/audit',owner)).json();
  assert.equal(events.length,2);
  assert.ok(!JSON.stringify(events).includes('worked example'));
  console.log('04 Audit: one receipt, one owner mutation, no message text.');
  const linkReply = await post('/api/inbox/links',{label:'One slot demo',minutes:10,capacity:1},owner);
  assert.equal(linkReply.status,201);
  const link = await linkReply.json();
  const limited = {'X-Feedback-Link':new URL(link.path,origin).searchParams.get('k')};
  const sendToLink = (text) => post('/api/profile/mariam-demo/messages',{text},limited);
  const quota = (await Promise.all([sendToLink('First'),sendToLink('Second')])).map(r=>r.status).sort();
  assert.deepEqual(quota,[201,403]);
  console.log('05 One-slot link, two distinct requests: HTTP',quota.join(' / '));
  const second = await post('/api/login',{password});
  const other = {cookie:second.headers.get('set-cookie').split(';')[0]};
  const {sessions} = await (await get('/api/inbox/sessions',owner)).json();
  assert.equal(sessions.length,2);
  const otherId = sessions.find(s=>!s.current).id;
  assert.equal((await post('/api/inbox/sessions/'+otherId+'/revoke',{},owner)).status,200);
  const reads = await Promise.all([get('/api/inbox/page',owner),get('/api/inbox/page',other)]);
  assert.deepEqual(reads.map(r=>r.status),[200,401]);
  console.log('06 Revoked owner session: HTTP',reads[1].status,'/ current session: HTTP',reads[0].status);
  console.log('All six demo checks passed. No database file was created.');
} finally { await new Promise(done=>app.close(done)); }
