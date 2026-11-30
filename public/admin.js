const $ = (id) => document.getElementById(id);
const STORE = 'dawgs-admin-key';
const ago = (iso) => {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

let key = '';
try { key = sessionStorage.getItem(STORE) ?? ''; } catch {}
let poll = null;

function say(id, text, kind = '') {
  $(id).textContent = text;
  $(id).className = `msg ${kind && `msg--${kind}`}`;
}

async function api(method, path, body) {
  const r = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error ?? `The server answered ${r.status}.`), { status: r.status });
  return data;
}

function busy(button, on, label) {
  button.disabled = on;
  button.setAttribute('aria-busy', on);
  if (label) button.textContent = label;
}

function showSync(data) {
  const s = data.sync;
  $('sync-line').textContent = s.running
    ? `Syncing, ${s.done} of ${s.total || '?'} matches checked.`
    : s.lastError ?? (s.lastSync ? `Last synced ${ago(s.lastSync)}.` : 'Not synced yet.');
  $('sync-line').className = s.lastError && !s.running ? 'msg--error' : '';
  $('sync-bar').hidden = !(s.running && s.total);
  $('sync-bar').firstElementChild.style.setProperty('--v', s.total ? s.done / s.total : 0);
  $('refresh').disabled = !data.canSync || s.running;
  $('refresh').textContent = s.running ? 'Syncing…' : 'Refresh now';
  // Follow a running sync closely, otherwise check now and then.
  clearTimeout(poll);
  poll = setTimeout(load, s.running ? 2000 : 30000);
}

async function load() {
  try {
    const data = await api('GET', '/api/admin/players');
    $('unlock').hidden = true;
    $('tools').hidden = false;
    if (document.activeElement !== $('players')) $('players').value = data.players.join('\n');
    showSync(data);
  } catch (err) {
    clearTimeout(poll);
    if (err.status === 401 || err.status === 403) lock(err.message);
    else say('sync-msg', `${err.message} Try again in a moment.`, 'error');
  }
}

function lock(message = '') {
  key = '';
  try { sessionStorage.removeItem(STORE); } catch {}
  clearTimeout(poll);
  $('tools').hidden = true;
  $('unlock').hidden = false;
  $('key').value = '';
  say('unlock-msg', message, message ? 'error' : '');
  $('key').focus();
}

$('unlock').addEventListener('submit', async (e) => {
  e.preventDefault();
  key = $('key').value.trim();
  const button = e.submitter;
  busy(button, true, 'Checking…');
  say('unlock-msg', '');
  await load();
  busy(button, false, 'Open admin');
  if (!$('tools').hidden) {
    try { sessionStorage.setItem(STORE, key); } catch {}
    $('players').focus();
  }
});

$('players-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const players = $('players').value.split('\n').map((p) => p.trim()).filter(Boolean);
  busy($('save'), true, 'Saving…');
  say('players-msg', '');
  try {
    const data = await api('PUT', '/api/admin/players', { players });
    $('players').value = data.players.join('\n');
    say('players-msg', `Saved ${data.players.length} players. ${data.canSync ? 'A full sync has started.' : ''}`, 'ok');
    showSync(data);
  } catch (err) {
    if (err.status === 401) return lock(err.message);
    say('players-msg', err.message, 'error');
    $('players').setAttribute('aria-invalid', 'true');
  } finally {
    busy($('save'), false, 'Save players');
  }
});
$('players').addEventListener('input', () => $('players').removeAttribute('aria-invalid'));

$('refresh').addEventListener('click', async () => {
  busy($('refresh'), true, 'Starting…');
  say('sync-msg', '');
  try {
    showSync(await api('POST', '/api/admin/sync'));
    say('sync-msg', 'Sync started.', 'ok');
  } catch (err) {
    if (err.status === 401) return lock(err.message);
    say('sync-msg', err.message, 'error');
    busy($('refresh'), false, 'Refresh now');
  }
});

$('lock').addEventListener('click', () => lock());

if (key) load();
else $('key').focus();
