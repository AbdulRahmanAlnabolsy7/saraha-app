const root = document.querySelector('#app');
const profilePath = '/u/mariam-demo';
const endpoint = '/api/profile/mariam-demo';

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
async function request(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status });
  return data;
}
function action(label, work, style = 'secondary') {
  const button = element('button', label, { type: 'button', class: style });
  button.addEventListener('click', () => work(button));
  return button;
}
function home() {
  const page = card('Anonymous feedback prototype', 'Say what helps.', 'Send feedback to a demo profile without sharing your name with the recipient. No real accounts or messages belong in this prototype.');
  page.append(element('a', 'Try the public profile', { href: profilePath, class: 'button' }));
}
async function publicProfile() {
  const profile = await request(endpoint);
  const page = card('Public profile', 'Leave a note for ' + profile.name, 'Your name isn’t shown to the recipient. Please don’t include identifying details or anything sensitive.');
  if (!profile.open) {
    page.append(element('p', 'This profile isn’t accepting feedback right now.', { class: 'notice' }));
    return;
  }
  const form = element('form');
  const note = element('textarea', '', { id: 'feedback', name: 'feedback', maxlength: '500', required: '', 'aria-describedby': 'count' });
  const count = element('span', '0 / 500', { class: 'counter', id: 'count' });
  const feedback = status();
  const submit = element('button', 'Send feedback', { type: 'submit' });
  note.addEventListener('input', () => { count.textContent = note.value.length + ' / 500'; });
  form.append(element('label', 'Your message', { for: 'feedback' }), note, count, submit, feedback);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await request(endpoint + '/messages', { text: note.value });
      form.reset();
      count.textContent = '0 / 500';
      setStatus(feedback, 'Feedback sent.');
    } catch (error) { setStatus(feedback, error.message, true); }
    finally { submit.disabled = false; }
  });
  page.append(form);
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
  try { model = await request('/api/inbox'); }
  catch (error) { if (error.status === 401) return login(); throw error; }
  const page = card('Owner dashboard', 'Private inbox', 'Only signed-in demo owners can view or manage these messages.');
  const end = status();
  if (notice) setStatus(end, notice);
  async function operate(button, path, payload, message) {
    button.disabled = true;
    try {
      await request(path, payload);
      if (path === '/api/logout') { login(); root.focus(); return; }
      await inbox(message);
      root.focus();
    } catch (error) {
      if (error.status === 401) return login();
      setStatus(end, error.message, true);
    } finally { button.disabled = false; }
  }
  const state = element('p', model.profile.open ? 'Feedback is open.' : 'Feedback is paused.');
  const controls = element('div', '', { class: 'controls' });
  controls.append(action(model.profile.open ? 'Pause feedback' : 'Resume feedback', (button) => operate(button, '/api/inbox/reception', { open: !model.profile.open }, model.profile.open ? 'Feedback paused.' : 'Feedback resumed.')));
  if (model.messages.length) controls.append(action('Clear demo inbox', (button) => {
    if (window.confirm('Clear all messages in this demo inbox?')) return operate(button, '/api/inbox/clear', { confirm: true }, 'Inbox cleared.');
  }));
  controls.append(action('Sign out', (button) => operate(button, '/api/logout', {}, '')));
  page.append(state, element('a', 'Open your public share link', { href: profilePath }), controls, end, element('h2', 'Messages'));
  if (!model.messages.length) page.append(element('p', 'No messages yet.'));
  for (const message of model.messages) {
    const entry = element('article', '', { class: 'entry' });
    entry.append(element('p', new Date(message.createdAt).toLocaleString(), { class: 'meta' }), element('p', message.text, { dir: 'auto' }));
    if (message.reported) entry.append(element('p', 'Flagged locally for review', { class: 'meta danger' }));
    else entry.append(action('Flag for review', (button) => operate(button, '/api/inbox/messages/' + message.id + '/report', {}, 'Message flagged.')));
    page.append(entry);
  }
}
try {
  if (location.pathname === '/inbox') await inbox();
  else if (location.pathname === profilePath) await publicProfile();
  else home();
} catch (error) {
  card('Saraha demo', 'Page unavailable', error.message);
}
