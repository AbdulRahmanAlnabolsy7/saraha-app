const root = document.querySelector('#app');
const profilePath = '/u/mariam-demo';
const endpoint = '/api/profile/mariam-demo';
let inboxView = 'active';
let inboxQuery = '';

function element(tag, text = '', attrs = {}) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}
function card(tag, title, description) {
  const node = element('section', '', { class: 'card' });
  node.append(element('p', tag, { class: 'tag' }), element('h1', title), element('p', description));
  root.replaceChildren(node);
  return node;
}
function status() {
  return element('p', '', { class: 'status', role: 'status', 'aria-live': 'polite' });
}
function setStatus(node, message, isError = false) {
  node.textContent = message;
  node.classList.toggle('notice', isError);
}
async function request(path, body, extra = {}) {
  const response = await fetch(path, body === undefined ? { headers:extra } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status, code:data.code });
  return data;
}
function action(label, work, style = 'secondary') {
  const button = element('button', label, { type: 'button', class: style });
  button.addEventListener('click', () => work(button));
  return button;
}
function home() {
  const page = card('Anonymous feedback prototype', 'Say what helps.', 'Send feedback to a demo profile without sharing your name with the recipient. No real accounts or messages belong in this prototype.');
  const actions = element('div', '', {class:'controls'});
  actions.append(element('a', 'Try the public profile', { href: profilePath, class: 'button' }),
    element('a', 'Open the private inbox', { href: '/inbox', class: 'button secondary' }));
  page.append(actions, element('p', 'Send without signing in. Read and organize from a separate, private inbox.', {class:'help'}));
}
async function publicProfile() {
  const token = new URLSearchParams(location.search).get('k');
  const linkHeaders = token === null ? {} : {'X-Feedback-Link': token};
  const profile = await request(endpoint, undefined, linkHeaders);
  const page = element('section', '', { class: 'send-screen', 'aria-labelledby': 'send-title' });
  const intro = element('div', '', { class: 'send-intro' });
  const mark = element('div', '', { class: 'send-mark', 'aria-hidden': 'true' });
  const heading = element('h1', 'Leave a note for ', { id: 'send-title' });
  heading.append(element('span', profile.name, { class: 'send-name', dir: 'auto' }));
  intro.append(mark, element('p', 'SARAHA / ANONYMOUS FEEDBACK', { class: 'send-eyebrow' }), heading,
    element('p', 'Something they did well? Something they could do better? A small, honest note can help.', { class: 'send-intro-copy' }),
    element('p', 'Your name isn’t shown to the recipient.', { class: 'send-privacy' }));
  const panel = element('div', '', { class: 'send-panel' });
  page.append(intro, panel);
  root.replaceChildren(page);
  if (!profile.open) {
    panel.append(element('p', 'DELIVERY CLOSED', { class: 'send-kicker' }),
      element('h2', 'Feedback is closed'),
      element('p', token ? 'This collection link is no longer accepting feedback.' : 'This profile isn’t accepting feedback right now.', { class: 'send-closed' }));
    return;
  }
  panel.append(element('p', '01 / WRITE A NOTE', { class: 'send-kicker' }), element('h2', 'Share your feedback'));
  const form = element('form', '', { class: 'send-form' });
  const note = element('textarea', '', { id: 'feedback', name: 'feedback', dir: 'auto', maxlength: '500', required: '',
    placeholder: 'One thing I appreciated was…', 'aria-describedby': 'send-help count' });
  const count = element('span', '0 / 500', { class: 'counter send-count', id: 'count' });
  const feedback = status();
  const submit = element('button', 'Send feedback', { type: 'submit', class: 'send-submit' });
  const fields = element('div', '', { class: 'send-field-header' });
  fields.append(element('label', 'Your message', { for: 'feedback' }), count);
  const help = element('p', 'Keep it constructive. Leave out names and sensitive details.', { id: 'send-help', class: 'send-help' });
  note.addEventListener('input', () => { count.textContent = note.value.length + ' / 500'; });
  form.append(fields, note, help, submit, feedback);
  let attempt;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    submit.textContent = 'Sending…';
    setStatus(feedback, '');
    const text = note.value.trim();
    if (!attempt || attempt.text !== text) attempt = {text,key:crypto.randomUUID()};
    try {
      await request(endpoint + '/messages', { text }, {...linkHeaders,'Idempotency-Key':attempt.key});
      attempt = null;
      form.reset();
      count.textContent = '0 / 500';
      setStatus(feedback, 'Feedback sent.');
    } catch (error) { setStatus(feedback, error.message, true); }
    finally {
      submit.disabled = false;
      submit.textContent = 'Send feedback';
    }
  });
  panel.append(form);
}
function login() {
  const page = card('Owner only', 'Open your inbox', 'Use the disposable demo password printed when the server starts.');
  const form = element('form');
  const input = element('input', '', { type: 'password', id: 'password', required: '', autocomplete: 'current-password', maxlength: '256' });
  const submit = element('button', 'Open private inbox', { type: 'submit' });
  const feedback = status();
  form.append(element('label', 'Demo password', { for: 'password' }), input, submit, feedback);
  page.append(form);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await request('/api/login', { password: input.value });
      await inbox('Signed in.');
      root.focus();
    } catch (error) { setStatus(feedback, error.message, true); }
    finally { submit.disabled = false; }
  });
}
async function inbox(notice = '') {
  let model;
  try { model = await request('/api/inbox/stats'); }
  catch (error) { if (error.status === 401) return login(); throw error; }
  const page = card('Owner workspace', 'Private inbox', 'Read anonymous feedback, keep a review queue, and decide when your link accepts new messages.');
  page.classList.add('inbox');
  const end = status();
  if (notice) setStatus(end, notice);
  let working = false;
  async function operate(button, path, payload, message, focusId) {
    if (working) return;
    working = true;
    button.disabled = true;
    try {
      await request(path, payload);
      if (path === '/api/logout') {
        inboxView = 'active'; inboxQuery = ''; login(); root.focus(); return;
      }
      await inbox(message);
      (document.getElementById(focusId) ?? document.getElementById('filter-' + inboxView) ?? root).focus();
    } catch (error) {
      if (error.status === 401) return login();
      if (error.code === 'STALE_REVISION') { await inbox('Someone updated that message. Showing the latest version.'); root.focus(); return; }
      setStatus(end, error.message, true);
    } finally { working = false; button.disabled = false; }
  }
  const bar = element('div', '', {class:'inbox-bar'});
  const reception = element('div', '', {class:'reception'});
  reception.append(element('span', model.open ? 'Feedback open' : 'Feedback paused',
    {class:'pill ' + (model.open ? 'live' : 'paused')}));
  const toggle = action(model.open ? 'Pause feedback' : 'Resume feedback',
    (button) => operate(button, '/api/inbox/reception', { open: !model.open }, model.open ? 'Feedback paused.' : 'Feedback resumed.', 'reception-toggle'));
  toggle.id = 'reception-toggle';
  reception.append(toggle);
  const share = element('div', '', {class:'controls compact'});
  share.append(element('a', 'Open share link', {href:profilePath}),
    action('Copy link', async () => {
      try { await navigator.clipboard.writeText(new URL(profilePath, location.origin).href); setStatus(end, 'Link copied.'); }
      catch { setStatus(end, 'Copy the address from the public share link.', true); }
    }),
    action('Sign out', (button) => operate(button, '/api/logout', {}, '')));
  bar.append(reception, share);

  const panel = element('div', '', {class:'toolbar'});
  const filters = element('div', '', {class:'filters',role:'group','aria-label':'Message filters'});
  const search = element('input', '', {type:'search',id:'inbox-search',placeholder:'Search messages',maxlength:'100',autocomplete:'off'});
  search.value = inboxQuery;
  const searchBox = element('div', '', {class:'searchbox'});
  searchBox.append(element('label', 'Find feedback', {for:'inbox-search'}), search);
  const list = element('section', '', {'aria-label':'Feedback messages'});
  const labels = {active:'Inbox',flagged:'For review',priority:'High priority',archived:'Archive'};
  const filterButtons = [];
  for (const [key,label] of Object.entries(labels)) {
    const button = action(label + ' · ' + model[key], () => { inboxView = key; void render(); }, 'filter');
    button.id = 'filter-' + key;
    filterButtons.push([key,button]);
    filters.append(button);
  }
  let requestVersion = 0;
  let rows = [], nextCursor = null;
  async function render(cursor = null) {
    const version = ++requestVersion;
    for (const [key,button] of filterButtons) button.setAttribute('aria-pressed', String(key === inboxView));
    if (!cursor) list.replaceChildren(element('p','Loading messages…',{role:'status'}));
    try {
      const params = new URLSearchParams({view:inboxView, q:inboxQuery,limit:'8'});
      if (cursor) params.set('cursor',cursor);
      const result = await request('/api/inbox/page?' + params);
      if (version !== requestVersion || !list.isConnected) return;
      const ids = cursor ? new Set(rows.map(row => row.id)) : new Set();
      rows = [...(cursor ? rows : []),...result.messages.filter(row => !ids.has(row.id))];
      nextCursor = result.nextCursor;
      draw();
    } catch (error) {
      if (version !== requestVersion || !list.isConnected) return;
      if (error.status === 401) return login();
      list.replaceChildren(element('p',error.message,{role:'alert'}));
    }
  }
  function draw() {
    const query = inboxQuery.trim();
    const visible = rows;
    list.replaceChildren(element('h2', labels[inboxView] + ' messages', {class:'visually-hidden'}),
      element('p', visible.length + (visible.length === 1 ? ' message' : ' messages'), {class:'result-count',role:'status'}));
    if (!visible.length) list.append(element('p', query ? 'No messages match that search.' : 'Nothing here yet.', {class:'empty'}));
    for (const message of visible) {
      const entry = element('article', '', { class: 'entry' });
      const header = element('div','',{class:'entry-head'});
      header.append(element('span','Anonymous note',{class:'entry-title'}), element('time',new Date(message.createdAt).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}),{class:'meta',datetime:message.createdAt}));
      if (message.reported) header.append(element('span','Flagged for review',{class:'pill paused'}));
      if (message.priority === 'high') header.append(element('span','High priority',{class:'pill paused'}));
      if (message.category !== 'general') header.append(element('span',message.category,{class:'pill category-pill'}));
      const operations = element('div','',{class:'controls compact'});
      const url = '/api/inbox/messages/' + message.id + '/';
      if (!message.archived) {
        operations.append(action(message.reported ? 'Clear flag' : 'Flag for review', button =>
          operate(button,url + (message.reported ? 'unreport' : 'report'),{revision:message.revision},message.reported ? 'Flag cleared.' : 'Message flagged.')));
        operations.append(action('Archive', button => operate(button,url+'archive',{revision:message.revision},'Message archived.')));
      } else {
        operations.append(action('Restore', button => operate(button,url+'restore',{revision:message.revision},'Message restored.')));
        operations.append(action('Delete permanently', button => {
          if (window.confirm('Permanently delete this message? This cannot be undone.')) {
            return operate(button,url+'delete',{confirm:true,revision:message.revision},'Message deleted.');
          }
        },'secondary danger'));
      }
      entry.append(header,element('p', message.text, {dir:'auto',class:'entry-text'}));
      if (!message.archived) entry.append(triagePanel(message, url));
      entry.append(operations);
      list.append(entry);
    }
    if (nextCursor) list.append(action('Load more', async (button) => {
      button.disabled = true;
      await render(nextCursor);
    }));
  }
  function triagePanel(message, url) {
    const box = element('details','',{class:'triage-box'});
    const form = element('form','',{class:'triage-form'});
    box.append(element('summary','Review details'),form);
    const category = element('select','',{id:'category-'+message.id});
    for (const value of ['general','suggestion','question','concern','praise']) {
      category.append(element('option',value[0].toUpperCase()+value.slice(1),{value}));
    }
    category.value = message.category;
    const priority = element('select','',{id:'priority-'+message.id});
    priority.append(element('option','Normal',{value:'normal'}),element('option','High',{value:'high'}));
    priority.value = message.priority;
    const row = element('div','',{class:'triage-row'});
    for (const [label,input] of [['Category',category],['Priority',priority]]) {
      const cell = element('div');
      cell.append(element('label',label,{for:input.id}),input);
      row.append(cell);
    }
    const note = element('textarea','',{maxlength:'240',id:'private-'+message.id,placeholder:'Visible only to the owner'});
    note.value = message.privateNote;
    const submit = element('button','Save review',{type:'submit'});
    form.append(row,element('label','Private note',{for:note.id}),note,submit);
    form.addEventListener('submit',event => {
      event.preventDefault();
      void operate(submit,url+'triage',{revision:message.revision,category:category.value,priority:priority.value,privateNote:note.value},'Review saved.');
    });
    return box;
  }

  function settingsPanel(title, load, paint) {
    const details = element('details','',{class:'activity-log'});
    const content = element('div','',{class:'settings-content'});
    details.append(element('summary',title),content);
    async function refresh() {
      content.replaceChildren(element('p','Loading…',{role:'status'}));
      try { paint(content,await load(),refresh); }
      catch (error) { content.replaceChildren(element('p',error.message,{role:'alert'})); }
    }
    details.addEventListener('toggle',()=>{if (details.open) void refresh();});
    return details;
  }
  const links = settingsPanel('Collection links',()=>request('/api/inbox/links'),(content,data,refresh)=>{
    const notice = status();
    const policy = action(data.linkOnly ? 'Allow public profile' : 'Require collection links', async button => {
      button.disabled = true;
      try { await request('/api/inbox/access',{linkOnly:!data.linkOnly}); await refresh(); }
      catch(error) {setStatus(notice,error.message,true);button.disabled=false;}
    });
    const form = element('form','',{class:'links-form'});
    const label = element('input','',{id:'link-label',maxlength:'60',required:'',placeholder:'Example: Course feedback'});
    const minutes = element('input','',{id:'link-minutes',type:'number',min:'5',max:'1440',value:'30',required:''});
    const capacity = element('input','',{id:'link-cap',type:'number',min:'1',max:'50',value:'1',required:''});
    const submit = element('button','Create limited link',{type:'submit'});
    const issued = element('div','',{class:'issued'});
    const listed = element('ul','',{class:'audit-list'});
    function drawLinks(records) {
      listed.replaceChildren();
      for (const link of records) {
        const li = element('li',link.label+' · '+link.used+'/'+link.capacity+' used');
        if (link.revoked || link.expired) li.append(element('span',link.revoked?' · Revoked':' · Expired'));
        else li.append(element('span',' · Expires '+new Date(link.expires).toLocaleTimeString()), action('Revoke link',async b=>{
          b.disabled=true;
          try { await request('/api/inbox/links/'+link.id+'/revoke',{}); await refresh(); }
          catch(error) {setStatus(notice,error.message,true); b.disabled=false;}
        }));
        listed.append(li);
      }
      if (!records.length) listed.append(element('li','No collection links yet.'));
    }
    form.append(element('label','Link label',{for:label.id}),label);
    const row = element('div','',{class:'triage-row'});
    for (const [name,input] of [['Valid for (minutes)',minutes],['Max submissions',capacity]]) {
      const cell=element('div');cell.append(element('label',name,{for:input.id}),input);row.append(cell);
    }
    form.append(row,submit);
    form.addEventListener('submit',async event=>{
      event.preventDefault();submit.disabled=true;
      try {
        const link = await request('/api/inbox/links',{label:label.value,minutes:Number(minutes.value),capacity:Number(capacity.value)});
        const url = new URL(link.path,location.origin).href;
        issued.replaceChildren(element('p','Copy this link now. The raw token is not stored.'),element('a','Open new collection link',{href:link.path}),action('Copy collection link',async ()=>{
          try { await navigator.clipboard.writeText(url);setStatus(notice,'Collection link copied.'); }
          catch {setStatus(notice,'Copy the address of the link above.',true);}
        }));
        drawLinks((await request('/api/inbox/links')).links);
        form.reset();
      } catch(error) {setStatus(notice,error.message,true);}
      finally {submit.disabled=false;}
    });
    drawLinks(data.links);
    content.replaceChildren(element('p',data.linkOnly?'Only active collection links can receive feedback.':'The public profile and limited collection links can receive feedback.'),policy,form,issued,listed,notice);
  });
  const sessions = settingsPanel('Owner sessions',()=>request('/api/inbox/sessions'),(content,data,refresh)=>{
    const notice=status();
    content.replaceChildren(element('p','Other sign-ins can be closed from here. Sessions expire after 30 minutes idle or eight hours total.'));
    for (const s of data.sessions) {
      const row=element('div','',{class:'session-row'});
      row.append(element('span',(s.current?'Current session':'Other session')+' · '+new Date(s.startedAt).toLocaleString()));
      if (!s.current) row.append(action('Revoke session',async button=>{
        button.disabled=true;
        try {await request('/api/inbox/sessions/'+s.id+'/revoke',{});await refresh();}
        catch(error) {setStatus(notice,error.message,true);button.disabled=false;}
      }));
      content.append(row);
    }
    content.append(notice);
  });
  let timer;
  search.addEventListener('input', () => {
    inboxQuery = search.value;
    clearTimeout(timer);
    timer = setTimeout(() => { if (list.isConnected) void render(); },180);
  });
  const activity = element('details','',{class:'activity-log'});
  activity.append(element('summary','Activity log'));
  const log = element('ol','',{class:'audit-list','aria-label':'Recent activity'});
  activity.append(log);
  const eventLabels = {
    'message.received':'Anonymous note received',
    'message.report':'Flagged for review',
    'message.unreport':'Review flag cleared',
    'message.archive':'Message archived',
    'message.restore':'Message restored',
    'message.delete':'Message permanently deleted',
    'reception.paused':'Feedback paused',
    'reception.resumed':'Feedback resumed',
    'inbox.cleared':'Inbox cleared',
    'message.triage':'Review details saved',
    'access.link_only':'Collection-link mode enabled',
    'access.public':'Public profile enabled',
    'link.created':'Collection link created',
    'link.revoked':'Collection link revoked',
  };
  activity.addEventListener('toggle', async () => {
    if (!activity.open) return;
    log.replaceChildren(element('li','Loading activity…'));
    try {
      const {events} = await request('/api/inbox/audit?limit=8');
      log.replaceChildren(...events.map(event => {
        const at = new Date(event.createdAt).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
        return element('li',at + ' · ' + (eventLabels[event.action] ?? 'Inbox updated')
          + (event.revision ? ' · v' + event.revision : ''));
      }));
      if (!events.length) log.append(element('li','No activity yet.'));
    } catch (error) { log.replaceChildren(element('li',error.message)); }
  });
  panel.append(filters,searchBox);
  const settings = element('div','',{class:'settings-grid'});
  settings.append(links,sessions,activity);
  page.append(bar,end,settings,panel,list);
  await render();
}
try {
  if (location.pathname === '/inbox') await inbox();
  else if (location.pathname === profilePath) await publicProfile();
  else home();
} catch (error) {
  card('Saraha demo', 'Page unavailable', error.message);
}
