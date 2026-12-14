// Admin tables for the save-the-date addresses and the RSVP replies.
// Access is enforced by Supabase row-level security, not by this page: without a
// signed-in user the database returns no rows. The key below is the public one.
const SUPABASE_URL = 'https://bbzhzmtewslqanvovhcn.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_oGLRYHaUHs3eHIsOBHZR9A_Eve850Zz';
// Each tab edits one table. kind: 'number' and 'yesno' (a boolean) get their own inputs.
const TABS = {
  addresses: {
    table: 'addresses', select: '*', title: 'Addresses', kicker: 'Mailing addresses',
    link: ['/save-the-date/', 'Save the date page'],
    fields: ['name', 'email', 'address1', 'address2', 'city', 'state', 'zip', 'country', 'invited'],
    labels: { name: 'Name', email: 'Email', address1: 'Street', address2: 'Apt / Unit', city: 'City', state: 'State', zip: 'ZIP', country: 'Country', invited: 'Invited' },
    kinds: { invited: 'number' },
  },
  rsvps: {
    table: 'rsvps', select: '*, addresses(name)', title: 'RSVPs', kicker: 'Replies',
    link: ['/rsvp/', 'Preview RSVP page'],
    fields: ['name', 'email', 'attending', 'party', 'guest_names', 'dietary', 'note'],
    labels: { name: 'Name', email: 'Email', attending: 'Attending', party: 'Guests', guest_names: 'Names', dietary: 'For the kitchen', note: 'Note' },
    kinds: { attending: 'yesno', party: 'number' },
  },
};
const REQUIRED_ADDRESS = ['name', 'address1', 'city', 'state', 'zip', 'country'];

const db = supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const $ = id => document.getElementById(id);
const loginForm = $('login'), setpwForm = $('setpw'), app = $('app'), rows = $('rows'), msg = $('msg');
let data = [];
let households = [];
let tab = TABS.addresses;
// A reset-email link lands here with type=recovery in the URL hash.
let recovering = location.hash.includes('type=recovery');

const text = value => value == null ? '' : String(value);
function parse(field, value) {
  const kind = tab.kinds[field];
  if (kind === 'number') return Number(value);
  if (kind === 'yesno') return value === 'true';
  if (field === 'email' && tab === TABS.addresses) return value || null; // households you add may have no email
  return value;
}

function say(text, isError = false) {
  msg.textContent = text;
  msg.className = isError ? 'msg err' : 'msg';
}

function show(signedIn) {
  loginForm.hidden = signedIn;
  setpwForm.hidden = !(signedIn && recovering);
  app.hidden = !signedIn || recovering;
}

function chooseTab() {
  tab = location.hash === '#rsvps' ? TABS.rsvps : TABS.addresses;
  for (const link of document.querySelectorAll('.tabs a')) {
    if (link.hash === (tab === TABS.rsvps ? '#rsvps' : '#addresses')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('kicker').textContent = tab.kicker;
  $('title').textContent = tab.title;
  $('page-link').href = tab.link[0];
  $('page-link').textContent = tab.link[1];
  $('add').hidden = tab !== TABS.addresses;
  $('summary').hidden = tab !== TABS.rsvps;
  $('table-region').setAttribute('aria-label', `${tab.title} table`);
  $('head').replaceChildren(...['Received', ...(tab === TABS.rsvps ? ['Household'] : []),
    ...tab.fields.map(f => tab.labels[f]), ''].map(label => Object.assign(document.createElement('th'), { textContent: label })));
  data = [];
  rows.replaceChildren();
}

async function load() {
  say('Loading…');
  const current = tab;
  const [result, all] = await Promise.all([
    db.from(tab.table).select(tab.select).order('created_at', { ascending: false }),
    tab === TABS.rsvps ? db.from('addresses').select('id').order('created_at') : null,
  ]);
  if (current !== tab) return; // switched tabs while loading
  const error = result.error || all?.error;
  if (error) return say(`Could not load ${tab.title.toLowerCase()}: ${error.message}`, true);
  data = result.data;
  households = all ? all.data : [];
  render();
  say('');
}

function render() {
  const q = $('filter').value.trim().toLowerCase();
  const shown = data.filter(r => !q || [...tab.fields.map(f => r[f]), r.addresses?.name]
    .some(v => text(v).toLowerCase().includes(q)));
  $('count').textContent = `(${shown.length}${shown.length === data.length ? '' : ` of ${data.length}`})`;
  // Rows are newest first, so a household's first row is its current reply.
  const replied = new Set(), latest = new Set();
  for (const r of data) if (r.address_id && !replied.has(r.address_id)) { replied.add(r.address_id); latest.add(r.id); }
  if (tab === TABS.rsvps) {
    const current = data.filter(r => latest.has(r.id));
    const yes = current.filter(r => r.attending);
    const awaiting = households.filter(h => !replied.has(h.id)).length;
    $('summary').textContent = `Attending: ${yes.reduce((sum, r) => sum + r.party, 0)} guests ` +
      `(${yes.length} ${yes.length === 1 ? 'household' : 'households'}) · Declined: ${current.length - yes.length} · Awaiting reply: ${awaiting}`;
  }
  rows.replaceChildren(...shown.map(r => rowFor(r, { replaced: tab === TABS.rsvps && !latest.has(r.id) })));
}

function rowFor(record, { replaced = false, isNew = false } = {}) {
  const tr = document.createElement('tr');
  if (replaced) tr.className = 'replaced';
  const date = tr.insertCell();
  date.className = 'date';
  if (isNew) date.textContent = 'New household';
  else {
    date.textContent = new Date(record.created_at).toLocaleString() + (replaced ? ' · Replaced' : '');
    date.title = `Originally received: ${new Date(record.created_at).toISOString()} (UTC). Shown in your device's local time.`;
  }
  if (tab === TABS.rsvps) {
    const cell = tr.insertCell();
    cell.dataset.label = 'Household';
    cell.className = 'household';
    cell.textContent = record.addresses?.name ?? '';
  }

  const inputs = {};
  for (const f of tab.fields) {
    let input;
    if (tab.kinds[f] === 'yesno') {
      input = document.createElement('select');
      input.append(new Option('Yes', 'true'), new Option('No', 'false'));
    } else {
      input = document.createElement('input');
      if (tab.kinds[f] === 'number') Object.assign(input, { type: 'number', min: f === 'party' ? 0 : 1, max: 10 });
    }
    input.value = text(record[f]);
    input.setAttribute('aria-label', tab.labels[f]);
    input.addEventListener('input', () => input.classList.toggle('changed', input.value !== text(record[f])));
    inputs[f] = input;
    const cell = tr.insertCell();
    cell.dataset.label = tab.labels[f];
    cell.append(input);
    if (f === 'address1') cell.classList.add('street-cell');
  }

  const actions = tr.insertCell();
  actions.className = 'actions';
  const save = document.createElement('button');
  save.className = 'btn small';
  save.textContent = 'Save';
  save.addEventListener('click', async () => {
    const patch = {};
    for (const f of tab.fields) if (isNew || inputs[f].value.trim() !== text(record[f])) patch[f] = parse(f, inputs[f].value.trim());
    if (!Object.keys(patch).length) return say('No changes to save.');
    if (isNew && REQUIRED_ADDRESS.some(f => !patch[f])) return say('Name, street, city, state, ZIP and country are required.', true);
    save.disabled = true;
    // .select() makes a silently blocked write (0 rows) show up as an error.
    const { data: saved, error } = await (isNew
      ? db.from(tab.table).insert(patch).select()
      : db.from(tab.table).update(patch).eq('id', record.id).select(tab.select));
    save.disabled = false;
    if (error) return say(`Not saved: ${error.message}`, true);
    if (!saved.length) return say('Not saved: no permission, try signing in again.', true);
    if (isNew) {
      data.unshift(saved[0]);
      render();
      return say(`Added ${saved[0].name}.`);
    }
    Object.assign(record, saved[0]);
    for (const f of tab.fields) { inputs[f].value = text(record[f]); inputs[f].classList.remove('changed'); }
    if (tab === TABS.rsvps) render(); // the summary may change
    say(`Saved ${record.name}.`);
  });

  const del = document.createElement('button');
  del.className = 'btn danger small';
  del.textContent = isNew ? 'Cancel' : 'Delete';
  del.addEventListener('click', async () => {
    if (isNew) return render();
    if (!confirm(`Delete ${record.name}${record.address1 ? ` (${record.address1})` : ''}? This cannot be undone.`)) return;
    del.disabled = true;
    const { data: removed, error } = await db.from(tab.table).delete().eq('id', record.id).select();
    if (error || !removed.length) {
      del.disabled = false;
      if (error?.code === '23503') return say("Can't delete: this household has RSVPs. Delete those first.", true);
      return say(`Not deleted: ${error ? error.message : 'no permission, try signing in again.'}`, true);
    }
    data = data.filter(r => r.id !== record.id);
    render();
    say(`Deleted ${record.name}.`);
  });

  actions.append(save, del);
  return tr;
}

loginForm.addEventListener('submit', async e => {
  e.preventDefault();
  const button = loginForm.querySelector('button[type=submit]');
  button.disabled = true;
  $('login-msg').className = 'msg err';
  $('login-msg').textContent = '';
  const form = new FormData(loginForm);
  const { error } = await db.auth.signInWithPassword({ email: form.get('email'), password: form.get('password') });
  button.disabled = false;
  if (error) return ($('login-msg').textContent = 'Sign in failed. Check your email and password.');
  loginForm.reset();
});

$('forgot').addEventListener('click', async () => {
  const out = $('login-msg');
  const email = loginForm.elements.email.value.trim();
  out.className = 'msg err';
  if (!email) return (out.textContent = 'Enter your email above first.');
  const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/admin/` });
  if (error) return (out.textContent = `Could not send the email: ${error.message}`);
  out.className = 'msg';
  out.textContent = 'If that email has an admin account, a reset link is on its way.';
});

setpwForm.addEventListener('submit', async e => {
  e.preventDefault();
  const form = new FormData(setpwForm);
  const out = $('setpw-msg');
  out.className = 'msg err';
  if (form.get('password') !== form.get('confirm')) return (out.textContent = 'Passwords do not match.');
  const { error } = await db.auth.updateUser({ password: form.get('password') });
  if (error) return (out.textContent = error.message);
  setpwForm.reset();
  recovering = false;
  history.replaceState(null, '', location.pathname);
  show(true);
  load();
  say('Password updated.');
});

$('logout').addEventListener('click', () => db.auth.signOut());
$('refresh').addEventListener('click', load);
$('filter').addEventListener('input', render);
$('add').addEventListener('click', () => {
  if (!rows.querySelector('.new')) rows.prepend(Object.assign(rowFor({ invited: 2, country: 'United States' }, { isNew: true }), { className: 'new' }));
  rows.querySelector('.new input').focus();
});
window.addEventListener('hashchange', () => {
  if (location.hash.includes('type=recovery')) return;
  chooseTab();
  if (!app.hidden) load();
});
chooseTab();

db.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') recovering = true;
  // Token refreshes fire this too; only (re)load when moving from signed out to in.
  const justSignedIn = Boolean(session) && app.hidden && !recovering;
  show(Boolean(session));
  if (justSignedIn) load();
  else if (!session) { data = []; rows.replaceChildren(); }
});
db.auth.getSession().then(({ data: { session } }) => show(Boolean(session)));
