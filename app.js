/* ExamForge v2.3 - personal MCQ question bank and examination system. No AI: every answer is confirmed by you. */
'use strict';

const VERSION = '2.3';
const KEY = 'examforge.db.v1';
const L = 'ABCDEFGH';
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const qLabel = (n) => n + (n === 1 ? ' question' : ' questions');
const modeLabel = (m) => (m === 'exam' ? 'Examination Mode' : 'Practice Mode');
const pct = (a) => (a.total ? Math.round((a.score / a.total) * 100) : 0) + '%';

function fmt(sec) {
  const s = Math.max(0, sec | 0);
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return p(Math.floor(s / 3600)) + ':' + p(Math.floor((s % 3600) / 60)) + ':' + p(s % 60);
}

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/* ------------------------------------------------------------------ data */
let db = null;
const store = { mode: 'local', rev: 0, queue: Promise.resolve(), ok: true, urls: [], info: null, locked: false, loginError: '' };

function normalize(d) {
  d = d && typeof d === 'object' ? d : {};
  return {
    v: 1,
    banks: Array.isArray(d.banks) ? d.banks : [],
    questions: Array.isArray(d.questions) ? d.questions : [],
    attempts: Array.isArray(d.attempts) ? d.attempts : [],
    imports: Array.isArray(d.imports) ? d.imports : [],
    deleted: d.deleted && typeof d.deleted === 'object' && !Array.isArray(d.deleted) ? d.deleted : {}
  };
}

/* Merge two copies of the bank record by record. The newer edit of a record wins,
   a deletion wins over an older edit, and the result has one fixed order so that
   two devices that hold the same records produce exactly the same text. */
function mergeDb(x, y) {
  const a = normalize(x); const b = normalize(y);
  const del = {};
  [a.deleted, b.deleted].forEach((d) => Object.keys(d).forEach((k) => { if (!(del[k] >= d[k])) del[k] = d[k]; }));
  const out = { v: 1 };
  ['banks', 'questions', 'attempts', 'imports'].forEach((k) => {
    const map = new Map();
    a[k].concat(b[k]).forEach((r) => {
      if (!r || !r.id) return;
      const cur = map.get(r.id);
      if (!cur || (r.updated || 0) > (cur.updated || 0)) map.set(r.id, r);
    });
    out[k] = Array.from(map.values()).filter((r) => !(del[r.id] >= (r.updated || 0)));
  });
  const bankIds = {};
  out.banks.forEach((r) => { bankIds[r.id] = true; });
  out.questions = out.questions.filter((q) => bankIds[q.bankId]);
  const byId = (p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0);
  const asc = (p, q) => (p.created || 0) - (q.created || 0) || byId(p, q);
  out.banks.sort(asc); out.questions.sort(asc); out.imports.sort(asc);
  out.attempts.sort((p, q) => (q.at || 0) - (p.at || 0) || byId(q, p));
  out.deleted = {};
  Object.keys(del).sort().forEach((k) => { out.deleted[k] = del[k]; });
  return out;
}

async function fetchInfo() {
  try {
    const r = await fetch('api/info', { cache: 'no-store' });
    if (r.ok) { store.info = await r.json(); store.urls = store.info.urls || []; }
  } catch (e) { /* optional */ }
}

async function serverLogin(code) {
  try {
    const r = await fetch('api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code }) });
    return r.status;
  } catch (e) { return 0; }
}

async function loadDb() {
  if (location.protocol.indexOf('http') === 0) {
    try {
      let r = await fetch('api/db', { cache: 'no-store' });
      if (r.headers.get('X-ExamForge')) {
        const m = location.hash.match(/code=([A-Za-z0-9]+)/);
        if (r.status === 401 && m) { await serverLogin(m[1]); r = await fetch('api/db', { cache: 'no-store' }); }
        if (m) history.replaceState(null, '', location.pathname);
        if (r.status === 401) { store.mode = 'server'; store.locked = true; return normalize(null); }
        if (r.ok) {
          const j = await r.json();
          store.mode = 'server'; store.rev = j.rev || 0;
          await fetchInfo();
          return normalize(j.data);
        }
      }
    } catch (e) { /* not our server: fall back to browser storage */ }
  }
  try { return normalize(JSON.parse(localStorage.getItem(KEY))); } catch (e) { return normalize(null); }
}

function persist(fromSync) {
  if (!fromSync) cloudDirty();
  if (store.mode === 'server') {
    store.queue = store.queue.then(async () => {
      try {
        const r = await fetch('api/db', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rev: store.rev, data: db }) });
        if (r.status === 401) { store.locked = true; render(); return; }
        const j = await r.json();
        if (r.status === 409) {
          db = normalize(j.data); store.rev = j.rev;
          ui.toast = 'The question bank was changed on another device. The latest version is now loaded; please repeat your last change.';
          ui.toastErr = true;
          render();
        } else if (r.ok) { store.rev = j.rev; setSync(true); } else { setSync(false); }
      } catch (e) { setSync(false); }
    });
  } else {
    try { localStorage.setItem(KEY, JSON.stringify(db)); setSync(true); } catch (e) { setSync(false); }
  }
}

function setSync(ok) {
  if (typeof ok === 'boolean') store.ok = ok;
  const el = $('#sync');
  if (!el) return;
  let t;
  if (!store.ok) t = 'Not saved. Check that ExamForge is still running, then export a backup.';
  else t = store.mode === 'server' ? 'Saved in the ExamForge folder on your PC.' : 'Saved on this device.';
  el.textContent = t + ' ' + cloudLine();
  const el2 = $('#cloudline');
  if (el2) el2.textContent = cloudLine();
}

/* ------------------------------------------------------------ app updates */
/* The newest app files live on the GitHub Pages site. A phone or installed web app reads
   them from its own address. The PC copy asks its local server to download and verify them
   into the app folder. Either way the page then reloads on the new version. */
const upd = { latest: '', notes: [], error: '', checked: 0, ready: false, busy: false };

function cmpVer(a, b) {
  const pa = String(a || '0').split('.'); const pb = String(b || '0').split('.');
  for (let i = 0; i < 3; i++) { const d = (parseInt(pa[i], 10) || 0) - (parseInt(pb[i], 10) || 0); if (d) return d; }
  return 0;
}

const isLocalPc = () => store.mode === 'server' && store.info && store.info.local;

async function refreshStoredFiles(manifest) {
  if (typeof caches === 'undefined') return;
  const cache = await caches.open('examforge');
  const names = Object.keys(manifest.files || {});
  for (let i = 0; i < names.length; i++) {
    const res = await fetch(names[i], { cache: 'reload' });
    if (!res.ok) throw new Error('download failed');
    if (names[i] === 'index.html') await cache.put('./', res.clone());
    await cache.put(names[i], res);
  }
}

/* When the PC program cannot reach the update address itself (an office proxy, for example),
   the browser downloads the changed files and hands them to it. The program still checks
   every file against its checksum before installing. */
async function pcUpdateViaBrowser() {
  const src = store.info && store.info.updateSource;
  if (!src) return null;
  const toB64 = (buf) => { const bytes = new Uint8Array(buf); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(bin); };
  try {
    const t = '?t=' + Date.now();
    const rawRes = await fetch(src + 'version.json' + t, { cache: 'no-store' });
    if (!rawRes.ok) return null;
    const raw = await rawRes.arrayBuffer();
    const remote = JSON.parse(new TextDecoder().decode(raw));
    if (cmpVer(remote.version, VERSION) <= 0) return { latest: remote.version, error: '' };
    let have = {};
    try { have = (await (await fetch('version.json' + t, { cache: 'no-store' })).json()).files || {}; } catch (e) { have = {}; }
    const files = {};
    const names = Object.keys(remote.files || {});
    for (let i = 0; i < names.length; i++) {
      if (have[names[i]] === remote.files[names[i]]) continue;
      const res = await fetch(src + names[i] + t, { cache: 'no-store' });
      if (!res.ok) return null;
      files[names[i]] = toB64(await res.arrayBuffer());
    }
    const r = await fetch('api/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manifest: toB64(raw), files: files }) });
    return await r.json();
  } catch (e) { return null; }
}

async function checkUpdate(manual) {
  if (upd.busy || store.locked) return;
  if (location.protocol === 'file:') { if (manual) render(); return; }
  if (navigator.onLine === false && !isLocalPc()) { if (manual) { upd.error = 'This device is offline.'; render(); } return; }
  upd.busy = true; upd.error = '';
  if (manual) render();
  try {
    if (isLocalPc()) {
      const r = await fetch('api/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: !!manual }) });
      let j = await r.json();
      if (j.error && !/needs a new download/.test(j.error)) { const viaBrowser = await pcUpdateViaBrowser(); if (viaBrowser) j = viaBrowser; }
      if (j.error) upd.error = j.error;
      if (j.latest) upd.latest = j.latest;
    }
    const m = await (await fetch('version.json?t=' + Date.now(), { cache: 'no-store' })).json();
    if (cmpVer(m.version, upd.latest) > 0) upd.latest = m.version;
    upd.notes = m.notes || [];
    if (cmpVer(m.version, VERSION) > 0) {
      if (store.mode !== 'server') await refreshStoredFiles(m);
      upd.ready = true;
    }
    upd.checked = Date.now();
  } catch (e) {
    if (!upd.error) upd.error = 'The update address could not be reached.';
  }
  upd.busy = false;
  if (upd.ready) {
    let tried = '';
    try { tried = sessionStorage.getItem('examforge.updTried') || ''; } catch (e) { /* no session storage */ }
    if (quietScreen() && tried !== upd.latest) {
      try { sessionStorage.setItem('examforge.updTried', upd.latest); } catch (e) { /* ignore */ }
      location.reload();
      return;
    }
    render();
  } else if (manual || ui.screen === 'dash') render();
}

function updateBanner() {
  if (!upd.ready) return '';
  return '<div class="note row between" role="status"><span>ExamForge v' + esc(upd.latest) + ' is ready to install.</span><button class="btn" data-act="updNow">Update now</button></div>';
}

function updateHtml() {
  let status;
  if (location.protocol === 'file:') status = 'This copy was opened directly as a file, so it cannot update itself. Start it with “Start ExamForge.bat” on a PC that has Python, or use the web address.';
  else if (upd.busy) status = 'Checking…';
  else if (upd.ready) status = 'Version ' + upd.latest + ' is ready to install.';
  else if (upd.error) status = 'Could not check for updates: ' + upd.error;
  else if (upd.checked) status = 'Up to date. Checked ' + new Date(upd.checked).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + '.';
  else status = 'Not checked yet.';
  return '<h3>App updates</h3><p>This device runs ExamForge v' + VERSION + '. ' + esc(status) + '</p><p class="muted small">Updates install by themselves when the device is online. Your question bank is not touched by an update.</p>' +
    (location.protocol === 'file:' ? '' : '<div><button class="btn" data-act="' + (upd.ready ? 'updNow' : 'updCheck') + '">' + (upd.ready ? 'Update now' : 'Check for updates') + '</button></div>');
}

/* ------------------------------------------------------- cloud sync (GitHub) */
const SYNC_KEY = 'examforge.sync.v1';
const DATA_FILE = 'examforge-bank.json';
const cloud = { cfg: null, state: 'off', last: 0, msg: '', busy: false, dirty: false, timer: null, showQr: false, form: { owner: '', repo: 'examforge-data', token: '', app: '', code: '' }, formError: '' };

function loadCloudCfg() {
  try { cloud.cfg = JSON.parse(localStorage.getItem(SYNC_KEY)); } catch (e) { cloud.cfg = null; }
  if (cloud.cfg && !(cloud.cfg.owner && cloud.cfg.repo && cloud.cfg.token)) cloud.cfg = null;
  if (cloud.cfg) { cloud.last = cloud.cfg.last || 0; cloud.state = 'idle'; }
}

function saveCloudCfg() {
  try {
    if (cloud.cfg) localStorage.setItem(SYNC_KEY, JSON.stringify(Object.assign({}, cloud.cfg, { last: cloud.last })));
    else localStorage.removeItem(SYNC_KEY);
  } catch (e) { /* storage blocked */ }
}

function cloudLine() {
  if (!cloud.cfg) return 'Cloud sync is not set up.';
  if (cloud.state === 'busy') return 'Syncing…';
  if (cloud.state === 'error') return 'Sync problem: ' + cloud.msg;
  const when = cloud.last ? 'Last synced ' + new Date(cloud.last).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '.' : 'Not synced yet.';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'Offline. Changes are kept on this device and sync when you are back online. ' + when;
  return (cloud.dirty ? 'Changes waiting to sync. ' : '') + when;
}

const ghBase = () => (cloud.cfg.api || 'https://api.github.com') + '/repos/' + encodeURIComponent(cloud.cfg.owner) + '/' + encodeURIComponent(cloud.cfg.repo);
const ghHeaders = (raw) => ({ Authorization: 'Bearer ' + cloud.cfg.token, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });

function b64enc(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function b64dec(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function ghError(status) {
  const e = new Error(status === 401 ? 'GitHub did not accept the access token. It may have expired; create a new one and connect again.'
    : status === 403 ? 'GitHub refused the request. Check that the token has “Contents: Read and write” for the data repository.'
    : status === 404 ? 'The data repository was not found, or the token cannot see it.'
    : 'GitHub answered with error ' + status + '.');
  e.status = status;
  return e;
}

async function ghCheckRepo() {
  const r = await fetch(ghBase(), { headers: ghHeaders(false), cache: 'no-store' });
  if (!r.ok) throw ghError(r.status);
  const j = await r.json();
  if (j.permissions && j.permissions.push === false) throw ghError(403);
  return j;
}

async function ghRead() {
  const url = ghBase() + '/contents/' + DATA_FILE;
  const r = await fetch(url, { headers: ghHeaders(false), cache: 'no-store' });
  if (r.status === 404) return { sha: null, data: null };
  if (!r.ok) throw ghError(r.status);
  const j = await r.json();
  let text;
  if (j.content) text = b64dec(j.content);
  else {
    const r2 = await fetch(url, { headers: ghHeaders(true), cache: 'no-store' });
    if (!r2.ok) throw ghError(r2.status);
    text = await r2.text();
  }
  let data = null;
  try { const parsed = JSON.parse(text); data = parsed && parsed.data ? parsed.data : parsed; } catch (e) { data = null; }
  return { sha: j.sha, data: data };
}

async function ghWrite(data, sha) {
  const body = { message: 'ExamForge sync ' + new Date().toISOString(), content: b64enc(JSON.stringify({ app: 'ExamForge', saved: new Date().toISOString(), data: data })) };
  if (sha) body.sha = sha;
  const r = await fetch(ghBase() + '/contents/' + DATA_FILE, { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders(false)), body: JSON.stringify(body) });
  if (r.status === 409 || r.status === 422) return false; /* another device saved first: read again */
  if (!r.ok) throw ghError(r.status);
  return true;
}

function cloudDirty() {
  if (!cloud.cfg) return;
  cloud.dirty = true;
  clearTimeout(cloud.timer);
  cloud.timer = setTimeout(() => cloudSync(false), 5000);
}

const quietScreen = () => !(ui.exam.stage === 'run' || ui.screen === 'add' || (ui.screen === 'import' && ui.imp.stage === 'review'));

async function cloudSync(manual) {
  if (!cloud.cfg || cloud.busy || !db) return;
  if (!manual && ui.exam.stage === 'run') { cloudDirty(); return; }
  if (navigator.onLine === false) { cloud.state = 'idle'; setSync(); if (manual && ui.screen === 'dash') render(); return; }
  cloud.busy = true; cloud.state = 'busy'; setSync();
  try {
    let done = false;
    for (let i = 0; i < 4 && !done; i++) {
      const remote = await ghRead();
      const merged = mergeDb(db, remote.data);
      const text = JSON.stringify(merged);
      if (!remote.data || text !== JSON.stringify(mergeDb(remote.data, null))) {
        if (!(await ghWrite(merged, remote.sha))) continue;
      }
      const before = JSON.stringify(mergeDb(db, null));
      const fin = mergeDb(db, merged); /* keeps anything typed while the request was running */
      const finText = JSON.stringify(fin);
      cloud.dirty = finText !== text;
      db = fin;
      if (finText !== before) { persist(true); fixBankIds(); if (quietScreen()) render(); }
      done = true;
    }
    if (!done) throw new Error('Another device kept saving at the same time. Try again in a moment.');
    cloud.state = 'idle'; cloud.msg = ''; cloud.last = Date.now(); saveCloudCfg();
    if (cloud.dirty) cloudDirty();
  } catch (e) {
    if (e && e.status) { cloud.state = 'error'; cloud.msg = e.message; }
    else if (e && /Another device/.test(e.message)) { cloud.state = 'error'; cloud.msg = e.message; }
    else { cloud.state = 'idle'; cloud.dirty = true; } /* network problem: treated as offline, retried later */
  }
  cloud.busy = false;
  setSync();
  if (manual && ui.screen === 'dash') render();
}

function b64url(str) { return b64enc(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function b64urlDec(str) { return b64dec(str.replace(/-/g, '+').replace(/_/g, '/')); }

/* A phone set up by QR code arrives with #sync=... in the address. */
function takeSyncFromHash() {
  const m = location.hash.match(/sync=([A-Za-z0-9_-]+)/);
  if (!m) return false;
  try {
    const j = JSON.parse(b64urlDec(m[1]));
    if (j.o && j.r && j.t) { cloud.cfg = { owner: j.o, repo: j.r, token: j.t }; if (j.a) cloud.cfg.api = j.a; cloud.state = 'idle'; cloud.last = 0; saveCloudCfg(); }
  } catch (e) { /* ignore a damaged link */ }
  history.replaceState(null, '', location.pathname);
  return !!cloud.cfg;
}

function cloudHtml() {
  if (!cloud.cfg) {
    const f = cloud.form;
    return '<h3>Cloud sync between PC and phone</h3><p>Each device keeps its own copy and works with no internet. When a device is online it syncs through a private GitHub repository that only you can open. Follow <b>PHONE-AND-SYNC-SETUP.txt</b> in the ExamForge folder once, then fill this in.</p>' +
      '<div class="grid"><div class="field"><label for="ghowner">GitHub user name</label><input id="ghowner" type="text" data-in="ghOwner" autocomplete="off" autocapitalize="none" value="' + esc(f.owner) + '"></div>' +
      '<div class="field"><label for="ghrepo">Data repository (private)</label><input id="ghrepo" type="text" data-in="ghRepo" autocomplete="off" autocapitalize="none" value="' + esc(f.repo) + '"></div></div>' +
      '<div class="field"><label for="ghtoken">Access token (starts with github_pat_)</label><input id="ghtoken" type="text" data-in="ghToken" data-enter="cloudConnect" autocomplete="off" autocapitalize="none" spellcheck="false" value="' + esc(f.token) + '"></div>' +
      '<div class="field"><label for="ghcode">Or paste a setup code copied from a device that is already connected</label><input id="ghcode" type="text" data-in="ghCode" data-enter="cloudConnect" autocomplete="off" autocapitalize="none" spellcheck="false" value="' + esc(f.code) + '"></div>' +
      (cloud.formError ? '<div class="note err" role="alert">' + esc(cloud.formError) + '</div>' : '') +
      '<div><button class="btn primary" data-act="cloudConnect">' + (cloud.busy ? 'Connecting…' : 'Connect and sync') + '</button></div>';
  }
  const c = cloud.cfg;
  const appUrl = cloud.form.app || (/\.github\.io$/.test(location.hostname) ? location.origin + location.pathname : (store.info && store.info.updateSource) || 'https://' + c.owner + '.github.io/examforge/');
  let h = '<h3>Cloud sync between PC and phone</h3><p>Connected to <code>' + esc(c.owner + '/' + c.repo) + '</code>. <span id="cloudline">' + esc(cloudLine()) + '</span></p>' +
    '<div class="row"><button class="btn primary" data-act="cloudNow">Sync now</button><button class="btn" data-act="cloudQr">' + (cloud.showQr ? 'Hide phone setup code' : 'Set up a phone') + '</button><button class="btn danger" data-act="cloudOff">Disconnect</button></div>';
  if (cloud.showQr) {
    const payload = b64url(JSON.stringify(c.api ? { o: c.owner, r: c.repo, t: c.token, a: c.api } : { o: c.owner, r: c.repo, t: c.token }));
    h += '<div class="field"><label for="ghapp">Address of your phone app (GitHub Pages)</label><input id="ghapp" type="text" data-in="ghApp" data-enter="cloudQrRefresh" autocapitalize="none" value="' + esc(appUrl) + '"></div>' +
      '<div class="row" style="align-items:flex-start;gap:16px"><div class="qr"><div class="qrbox big" data-qr="' + esc(appUrl.replace(/#.*$/, '') + '#sync=' + payload) + '" data-qr-level="L" role="img" aria-label="QR code that opens ExamForge on the phone and connects it to your cloud sync"></div></div>' +
      '<div class="stack xs grow small"><p>1. Scan this code with the phone camera. ExamForge opens and connects itself.</p><p>2. In the phone browser menu choose <b>Add to Home Screen</b>. From then on it opens like an app and works with no internet.</p><p>3. Keep this code private. It contains your access token, which lets a device read and change your question bank.</p><p>iPhone: the Home Screen app starts separately from Safari. After adding it, open it, go to Dashboard and paste the setup code there.</p><div><button class="btn" data-act="cloudCopy" data-id="' + esc('sync=' + payload) + '">Copy setup code</button></div></div></div>';
  }
  return h;
}

async function refreshFromServer() {
  if (store.mode !== 'server') return;
  if (ui.exam.stage === 'run' || ui.screen === 'add' || (ui.screen === 'import' && ui.imp.stage === 'review')) return;
  try {
    const r = await fetch('api/db', { cache: 'no-store' });
    if (r.status === 401) { store.locked = true; render(); return; }
    if (!r.ok) return;
    const j = await r.json();
    if ((j.rev || 0) !== store.rev) { db = normalize(j.data); store.rev = j.rev || 0; render(); }
  } catch (e) { /* offline */ }
}

const tomb = (id) => { db.deleted[id] = Date.now(); };
const countIn = (id) => db.questions.filter((q) => q.bankId === id).length;
const bankName = (id) => { const b = db.banks.find((x) => x.id === id); return b ? b.name : 'No bank selected'; };

/* -------------------------------------------------------------- ui state */
const blankDraft = (bankId) => ({ editingId: null, bankId: bankId, text: '', options: [0, 1, 2, 3].map(() => ({ id: uid(), text: '' })), correctIds: [], multi: false, explanation: '', topic: '', difficulty: 'Medium', reference: '', source: 'manual' });
const blankImport = (bankId, tab) => ({ stage: 'upload', tab: tab || 'upload', bankId: bankId, paste: '', fileName: '', items: [], idx: 0, error: '', busy: '', unit: '', kind: '' });
const blankExam = (cfg) => Object.assign({ stage: 'setup', bankId: null, count: 10, mode: 'practice', shuffleQ: true, shuffleA: true, minutes: 10, items: [], idx: 0, answers: {}, flags: {}, revealed: {}, elapsed: 0, limit: 0 }, cfg || {});

const ui = { screen: 'dash', bankId: null, search: '', newBank: '', draft: blankDraft(null), draftError: '', toast: '', toastErr: false, imp: blankImport(null), exam: blankExam(), viewAttempt: null, wrongOnly: false };
const lastOrder = {};

const NAV = [
  { id: 'dash', label: 'Dashboard', short: 'Home', sub: 'Overview and recent activity', icon: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z' },
  { id: 'banks', label: 'Question Banks', short: 'Banks', sub: 'Create and manage MCQs', icon: 'M5 4v16M9 4v16M13 4v16M16.5 5.5l3.5 14' },
  { id: 'import', label: 'Import Questions', short: 'Import', sub: 'PDF, Word, PowerPoint, Excel, CSV or Text', icon: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 17v-6M9.5 13.5L12 11l2.5 2.5' },
  { id: 'exam', label: 'Take Examination', short: 'Exam', sub: 'Practice or timed exams', icon: 'M9 4h6v3H9zM7 5.5H6a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6.5a1 1 0 0 0-1-1h-1M9 12h6M9 16h6' },
  { id: 'results', label: 'Results & History', short: 'Results', sub: 'Scores, incorrect answers and progress', icon: 'M5 20V11M12 20V4M19 20v-6' }
];
const icon = (d, size) => '<svg aria-hidden="true" width="' + (size || 20) + '" height="' + (size || 20) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + d + '"/></svg>';
const CHECK = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const CROSS = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

/* ------------------------------------------------------------ PDF import */
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src));
    document.head.appendChild(s);
  });
}

async function ensurePdf() {
  if (window.pdfjsLib) return;
  await loadScript('lib/pdf.worker.min.js'); /* loaded on the page itself so it also works when opened as a file */
  await loadScript('lib/pdf.min.js');
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
}

/* Rebuild text lines from positioned PDF text items. */
function itemsToLines(items, page) {
  const rows = [];
  items.forEach((it) => {
    if (!it.str || !it.str.trim()) return;
    const x = it.transform[4], y = it.transform[5];
    const tol = Math.max(2, (it.height || 10) * 0.4);
    let row = rows.find((r) => Math.abs(r.y - y) <= tol);
    if (!row) { row = { y: y, parts: [] }; rows.push(row); }
    row.parts.push({ x: x, str: it.str, w: it.width || 0 });
  });
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    r.parts.sort((a, b) => a.x - b.x);
    let s = ''; let endX = null;
    r.parts.forEach((p) => {
      if (endX !== null && p.x - endX > 1 && !/\s$/.test(s) && !/^\s/.test(p.str)) s += ' ';
      s += p.str; endX = p.x + p.w;
    });
    return { text: s.replace(/\s+/g, ' ').trim(), page: page };
  }).filter((l) => l.text);
}

async function pdfToLines(file) {
  await ensurePdf();
  const buf = await file.arrayBuffer();
  const doc = await window.pdfjsLib.getDocument({ data: buf }).promise;
  let lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    lines = lines.concat(itemsToLines(tc.items, p));
  }
  return { lines: lines, pages: doc.numPages };
}

/* Split numbered questions and lettered choices. Never marks an answer by itself:
   a stated answer ("Correct Answer: B") is kept as a hint for you or Auto-Confirm All. */
function letterList(value) {
  const m = String(value || '').match(/^\(?([A-Ha-h])\)?(?![A-Za-z])((?:\s*(?:,|and|&)\s*\(?[A-Ha-h]\)?(?![A-Za-z]))*)/i);
  if (!m) return [];
  if (m[1] !== m[1].toUpperCase() && !/^\(?[a-h]\)/.test(m[0]) && !/^[a-h]\./.test(String(value))) return [];
  const letters = [m[1]].concat((m[2] || '').replace(/and|&|,/gi, ' ').match(/[A-Ha-h]/g) || []).map((x) => x.toUpperCase());
  return letters.filter((x, i) => letters.indexOf(x) === i);
}

function parseLines(lines) {
  const expanded = [];
  lines.forEach((ln) => {
    String(ln.text || '').split(/\n/).forEach((piece) => {
      const t = piece.replace(/\s+/g, ' ').trim();
      if (!t) return;
      let parts = [t];
      if (/^\(?[Aa][.)]\s+/.test(t) && /\s\(?[Bb][.)]\s+/.test(t)) parts = t.split(/\s+(?=\(?[B-Hb-h][.)]\s)/);
      parts.forEach((p) => (/^(?:topic|chapter|difficulty|reference)\s*:/i.test(p) ? p.split(/\s+(?=(?:topic|chapter|difficulty|reference)\s*:)/i) : [p]).forEach((q) => expanded.push({ text: q.trim(), page: ln.page })));
    });
  });
  const items = [];
  let cur = null; let last = null;
  expanded.forEach((ln) => {
    const line = ln.text;
    const am = line.match(/^(?:correct\s+answers?|answers?|ans|key)(?:\s+(?:is|are))?\s*[:.\-–—]?\s*(.+)$/i);
    if (am && cur) {
      const letters = letterList(am[1]);
      if (letters.length) { cur.hint = letters.join(', '); last = null; return; }
    }
    const xm = line.match(/^(?:explanation|rationale|reason)\s*[:.\-]\s*(.*)$/i);
    if (xm && cur) { cur.explanation = xm[1]; last = { obj: cur, key: 'explanation' }; return; }
    const mm = line.match(/^(topic(?:\s*\/\s*chapter)?|chapter|difficulty|reference)\s*:\s*(.*)$/i);
    if (mm && cur) {
      const k = mm[1].toLowerCase();
      if (k.indexOf('diff') === 0) cur.difficulty = normDifficulty(mm[2]);
      else if (k.indexOf('ref') === 0) cur.reference = mm[2].trim();
      else cur.topic = mm[2].trim();
      last = null; return;
    }
    const om = line.match(/^\(?([A-Ha-h])[.)]\s+(.+)$/);
    const qm = line.match(/^(?:Q(?:uestion)?\.?\s*)?(\d{1,4})\s*[.):]\s+(\S.*)$/i);
    if (om && cur && L.indexOf(om[1].toUpperCase()) === cur.options.length) {
      const o = { id: uid(), text: om[2] };
      cur.options.push(o); last = { obj: o, key: 'text' };
    } else if (qm) {
      cur = { key: uid(), num: qm[1], text: qm[2], options: [], correctIds: [], explanation: '', hint: '', topic: '', difficulty: '', reference: '', page: ln.page || 0, status: 'pending', savedId: null };
      items.push(cur); last = { obj: cur, key: 'text' };
    } else if (last) {
      last.obj[last.key] = (last.obj[last.key] + ' ' + line).trim();
    }
  });
  return items.filter((it) => it.options.length >= 2);
}

function normDifficulty(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s.indexOf('eas') === 0) return 'Easy';
  if (s.indexOf('har') === 0 || s.indexOf('diff') === 0) return 'Hard';
  if (s.indexOf('med') === 0) return 'Medium';
  return '';
}

/* ---------------------------------------------- reading Office and other files */
/* Office files (.docx .pptx .xlsx .odt .odp) are zip archives of XML files.
   They are opened here, on this device; nothing is uploaded. */
async function unzip(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) { if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) throw new Error('not a valid Office file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = {};
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true); const xlen = dv.getUint16(p + 30, true); const clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    entries[name] = { method: method, csize: csize, off: off };
    p += 46 + nlen + xlen + clen;
  }
  async function read(name) {
    const e = entries[name];
    if (!e) return null;
    const ln = dv.getUint16(e.off + 26, true); const lx = dv.getUint16(e.off + 28, true);
    const data = u8.subarray(e.off + 30 + ln + lx, e.off + 30 + ln + lx + e.csize);
    if (e.method === 0) return data;
    if (e.method !== 8) throw new Error('unsupported compression');
    if (typeof DecompressionStream === 'undefined') throw new Error('this browser is too old to open Office files; update it, or save the file as PDF');
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function text(name) { const b = await read(name); return b ? new TextDecoder().decode(b) : null; }
  return { names: Object.keys(entries), read: read, text: text };
}

const xmlDoc = (s) => new DOMParser().parseFromString(s, 'application/xml');
const byLocal = (root, name) => Array.prototype.filter.call(root.getElementsByTagName('*'), (el) => el.localName === name);
const relTarget = (base, target) => {
  if (target.charAt(0) === '/') return target.slice(1);
  const parts = base.split('/'); parts.pop();
  target.split('/').forEach((seg) => { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); });
  return parts.join('/');
};
async function relsMap(z, partPath) {
  const dir = partPath.split('/'); const file = dir.pop();
  const xml = await z.text((dir.length ? dir.join('/') + '/' : '') + '_rels/' + file + '.rels');
  const map = {};
  if (xml) byLocal(xmlDoc(xml), 'Relationship').forEach((r) => { map[r.getAttribute('Id')] = relTarget(partPath, r.getAttribute('Target')); });
  return map;
}

/* Text of one paragraph: <t> runs joined, tabs as spaces, line breaks kept. */
function runText(p, tabName, brNames) {
  let s = '';
  Array.prototype.forEach.call(p.getElementsByTagName('*'), (el) => {
    const n = el.localName;
    if (n === 't') s += el.textContent;
    else if (n === tabName) s += ' ';
    else if (brNames.indexOf(n) >= 0) s += '\n';
  });
  return s;
}

async function docxLines(z) {
  const xml = await z.text('word/document.xml');
  if (!xml) throw new Error('this Word file has no document text');
  const doc = xmlDoc(xml);
  const lines = []; let numbered = 0;
  byLocal(doc, 'p').forEach((p) => {
    if (p.namespaceURI !== 'http://schemas.openxmlformats.org/wordprocessingml/2006/main') return;
    if (byLocal(p, 'numPr').length) numbered++;
    lines.push({ text: runText(p, 'tab', ['br', 'cr']), page: 0 });
  });
  return { lines: lines, unit: '', autoNumbered: numbered };
}

async function pptxLines(z) {
  const pres = await z.text('ppt/presentation.xml');
  if (!pres) throw new Error('this PowerPoint file has no slides');
  const rels = await relsMap(z, 'ppt/presentation.xml');
  const order = byLocal(xmlDoc(pres), 'sldId').map((s) => rels[s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')]).filter(Boolean);
  const lines = []; const raw = {}; let numbered = 0;
  for (let i = 0; i < order.length; i++) {
    const xml = await z.text(order[i]);
    if (!xml) continue;
    byLocal(xmlDoc(xml), 'p').forEach((p) => {
      if (p.namespaceURI !== 'http://schemas.openxmlformats.org/drawingml/2006/main') return;
      if (byLocal(p, 'buAutoNum').length) numbered++;
      const t = runText(p, 'tab', ['br']);
      lines.push({ text: t, page: i + 1 });
      if (t.trim()) raw[i + 1] = (raw[i + 1] || '') + t + '\n';
    });
  }
  return { lines: lines, unit: 'Slide', raw: raw, autoNumbered: numbered };
}

async function odfLines(z, slides) {
  const xml = await z.text('content.xml');
  if (!xml) throw new Error('this file has no content');
  const doc = xmlDoc(xml);
  const T = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  const lines = []; const raw = {};
  const numbered = byLocal(doc, 'list').length;
  const textOf = (node) => {
    let s = '';
    node.childNodes.forEach((c) => {
      if (c.nodeType === 3) s += c.nodeValue;
      else if (c.nodeType === 1) {
        if (c.localName === 's') s += ' '.repeat(parseInt(c.getAttribute('text:c') || '1', 10) || 1);
        else if (c.localName === 'tab') s += ' ';
        else if (c.localName === 'line-break') s += '\n';
        else if (c.localName !== 'note' && c.localName !== 'annotation') s += textOf(c);
      }
    });
    return s;
  };
  const pages = slides ? byLocal(doc, 'page') : [doc.documentElement];
  pages.forEach((pg, i) => {
    byLocal(pg, 'p').concat([]).forEach((p) => {
      if (p.namespaceURI !== T) return;
      for (let a = p.parentNode; a; a = a.parentNode) if (a.localName === 'notes') return;
      const t = textOf(p);
      lines.push({ text: t, page: slides ? i + 1 : 0 });
      if (slides && t.trim()) raw[i + 1] = (raw[i + 1] || '') + t + '\n';
    });
  });
  return { lines: lines, unit: slides ? 'Slide' : '', raw: slides ? raw : null, autoNumbered: numbered };
}

const colIndex = (ref) => { let n = 0; const m = String(ref).match(/^[A-Z]+/i); if (!m) return -1; for (const ch of m[0].toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

async function xlsxRows(z) {
  const wb = await z.text('xl/workbook.xml');
  if (!wb) throw new Error('this Excel file has no sheets');
  const rels = await relsMap(z, 'xl/workbook.xml');
  const sheets = byLocal(xmlDoc(wb), 'sheet').map((s) => ({ name: s.getAttribute('name') || '', path: rels[s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')] })).filter((s) => s.path);
  const ssXml = await z.text('xl/sharedStrings.xml');
  const shared = ssXml ? byLocal(xmlDoc(ssXml), 'si').map((si) => byLocal(si, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join('')) : [];
  const readSheet = async (path) => {
    const xml = await z.text(path);
    if (!xml) return [];
    const rows = [];
    byLocal(xmlDoc(xml), 'row').forEach((r) => {
      const ri = (parseInt(r.getAttribute('r'), 10) || rows.length + 1) - 1;
      const row = [];
      byLocal(r, 'c').forEach((c, k) => {
        const ci = c.getAttribute('r') ? colIndex(c.getAttribute('r')) : k;
        const t = c.getAttribute('t');
        const v = byLocal(c, 'v')[0];
        let val = '';
        if (t === 's') val = shared[parseInt(v ? v.textContent : '-1', 10)] || '';
        else if (t === 'inlineStr') val = byLocal(c, 't').map((x) => x.textContent).join('');
        else if (v) val = v.textContent;
        row[ci] = val;
      });
      rows[ri] = row;
    });
    return rows.map((r) => (r || []).map((x) => (x == null ? '' : String(x))));
  };
  const ordered = sheets.slice().sort((a, b) => (/question/i.test(b.name) ? 1 : 0) - (/question/i.test(a.name) ? 1 : 0));
  for (let i = 0; i < ordered.length; i++) {
    const rows = await readSheet(ordered[i].path);
    if (headerRow(rows) >= 0) return rows;
  }
  return ordered.length ? readSheet(ordered[0].path) : [];
}

function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/)[0] || '';
  const count = (ch) => firstLine.split(ch).length - 1;
  const delim = count('\t') > count(',') && count('\t') > count(';') ? '\t' : count(';') > count(',') ? ';' : ',';
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const headKey = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function headerRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 15); i++) if ((rows[i] || []).some((c) => headKey(c) === 'question' || headKey(c) === 'questions')) return i;
  return -1;
}

/* Spreadsheet rows (Excel or CSV template) to review items. */
function rowsToItems(rows) {
  const h = headerRow(rows);
  if (h < 0) return { items: [], skipped: [], noHeader: true };
  const cols = {};
  (rows[h] || []).forEach((c, i) => {
    const k = headKey(c);
    let m;
    if (k === 'question' || k === 'questions') cols.q = i;
    else if ((m = k.match(/^(?:choice|option|answer)?([a-h])$/))) cols[m[1].toUpperCase()] = i;
    else if (['correctanswer', 'correctanswers', 'correct', 'answer', 'answerkey', 'key'].indexOf(k) >= 0) cols.ans = i;
    else if (k === 'explanation' || k === 'rationale') cols.exp = i;
    else if (k === 'topicchapter' || k === 'topic' || k === 'chapter') cols.topic = i;
    else if (k === 'difficulty') cols.diff = i;
    else if (k === 'reference' || k === 'source' || k === 'ref') cols.ref = i;
  });
  const items = []; const skipped = [];
  for (let r = h + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const get = (i) => (i == null ? '' : String(row[i] == null ? '' : row[i]).trim());
    if (!row.some((c) => String(c || '').trim())) continue;
    const text = get(cols.q);
    const options = []; const map = {};
    L.slice(0, 6).split('').forEach((letter) => {
      const v = get(cols[letter]);
      if (v) { map[letter] = L[options.length]; options.push({ id: uid(), text: v }); }
    });
    if (!text || options.length < 2) { skipped.push(r + 1); continue; }
    const letters = letterList(get(cols.ans)).map((x) => map[x]).filter(Boolean);
    items.push({ key: uid(), num: String(items.length + 1), text: text, options: options, correctIds: [], explanation: get(cols.exp), hint: letters.join(', '), topic: get(cols.topic), difficulty: normDifficulty(get(cols.diff)), reference: get(cols.ref), page: r + 1, status: 'pending', savedId: null });
  }
  return { items: items, skipped: skipped };
}

function decodeText(buf) {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(u8.subarray(2));
  if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8.subarray(2));
  return new TextDecoder('utf-8').decode(u8).replace(/^﻿/, '');
}

function htmlLines(src) {
  const marked = src.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/\s+/g, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote|dd|dt)>/gi, '\n').replace(/<\/t[dh]>/gi, ' ');
  const doc = new DOMParser().parseFromString(marked, 'text/html');
  doc.querySelectorAll('script,style,noscript').forEach((n) => n.remove());
  const text = (doc.body ? doc.body.textContent : '') || '';
  return { lines: text.split(/\r?\n/).map((t) => ({ text: t, page: 0 })), unit: '', autoNumbered: (src.match(/<ol[\s>]/gi) || []).length };
}

const ACCEPT = '.pdf,.docx,.pptx,.xlsx,.csv,.txt,.md,.odt,.odp,.html,.htm';
const KIND_NAME = { pdf: 'PDF', docx: 'Word file', pptx: 'PowerPoint file', xlsx: 'Excel file', csv: 'CSV file', txt: 'text file', md: 'text file', odt: 'document', odp: 'presentation', html: 'web page', htm: 'web page' };

async function readQuestionFile(file) {
  const ext = (file.name.match(/\.([a-z0-9]+)$/i) || ['', ''])[1].toLowerCase();
  if (['doc', 'ppt', 'xls', 'pps', 'rtf', 'pages', 'key', 'numbers'].indexOf(ext) >= 0) {
    const to = { doc: 'Word (.docx)', ppt: 'PowerPoint (.pptx)', pps: 'PowerPoint (.pptx)', xls: 'Excel (.xlsx)', rtf: 'Word (.docx)', pages: 'Word (.docx) or PDF', key: 'PowerPoint (.pptx) or PDF', numbers: 'Excel (.xlsx) or CSV' }[ext];
    throw Object.assign(new Error(''), { user: 'This is an older or unsupported file type (.' + ext + '). Open it and use “Save As” ' + to + ', then import that file.' });
  }
  if (!KIND_NAME[ext]) throw Object.assign(new Error(''), { user: 'ExamForge cannot read .' + (ext || '?') + ' files. Use PDF, Word, PowerPoint, Excel, CSV or Text; the templates below show the layout.' });
  if (ext === 'pdf') { const r = await pdfToLines(file); return { kind: ext, lines: r.lines, unit: 'Page', pages: r.pages }; }
  const buf = await file.arrayBuffer();
  if (ext === 'csv') { const r = rowsToItems(parseCsv(decodeText(buf))); return Object.assign({ kind: ext, unit: 'Row' }, r); }
  if (ext === 'txt' || ext === 'md') {
    let t = decodeText(buf);
    if (ext === 'md') t = t.replace(/\*\*|__|`/g, '').replace(/^\s{0,3}(?:#{1,6}|>)\s*/gm, '');
    return { kind: ext, lines: t.split(/\r?\n/).map((x) => ({ text: x, page: 0 })), unit: '' };
  }
  if (ext === 'html' || ext === 'htm') return Object.assign({ kind: ext }, htmlLines(decodeText(buf)));
  const z = await unzip(buf);
  if (ext === 'docx') return Object.assign({ kind: ext }, await docxLines(z));
  if (ext === 'pptx') return Object.assign({ kind: ext }, await pptxLines(z));
  if (ext === 'odt') return Object.assign({ kind: ext }, await odfLines(z, false));
  if (ext === 'odp') return Object.assign({ kind: ext }, await odfLines(z, true));
  if (ext === 'xlsx') { const r = rowsToItems(await xlsxRows(z)); return Object.assign({ kind: ext, unit: 'Row' }, r); }
  throw new Error('unknown file type');
}

async function importFile(file) {
  if (!file) return;
  const im = ui.imp;
  if (!im.bankId) { im.error = 'Create a question bank first, then import into it.'; render(); return; }
  im.error = ''; im.busy = 'Reading ' + file.name + '…'; render();
  try {
    const res = await readQuestionFile(file);
    im.busy = '';
    const name = KIND_NAME[res.kind];
    let items = res.items;
    let notice = '';
    if (!items) {
      items = parseLines(res.lines);
      if (!res.lines.some((l) => String(l.text || '').trim())) {
        im.error = res.kind === 'pdf' ? 'This PDF has no selectable text (it is probably a scan). OCR is not part of this version, so type these questions in the “Type or paste” tab.' : 'No text was found in this ' + name + '.';
        render(); return;
      }
      if (!items.length) {
        im.error = 'Text was found, but no numbered questions with lettered choices (1. … A. … B. …).' + (res.autoNumbered ? ' This ' + name + ' uses automatic list numbering, which is not part of the text: type the numbers and letters yourself, as in the templates.' : ' Compare it with the templates below. The text has been put in the “Type or paste” tab so you can tidy it there.');
        im.paste = res.lines.map((l) => l.text).join('\n'); updatePreviewSoon();
        render(); return;
      }
    } else if (res.noHeader) {
      im.error = 'No “Question” column was found in this ' + name + '. Keep the header row from the template: No., Question, A, B, C, D, E, F, Correct Answer, Explanation, Topic / Chapter, Difficulty, Reference.';
      render(); return;
    } else if (!items.length) {
      im.error = 'The header row was found, but no row has a question and at least two choices.';
      render(); return;
    }
    if (res.skipped && res.skipped.length) notice = (res.skipped.length === 1 ? 'Row ' : 'Rows ') + res.skipped.slice(0, 12).join(', ') + (res.skipped.length > 12 ? ' and ' + (res.skipped.length - 12) + ' more' : '') + ' left out: each question needs its text and at least two choices.';
    Object.assign(im, { stage: 'review', items: items, idx: 0, fileName: file.name, unit: res.unit || '', kind: res.kind, raw: res.raw || null, error: '', autoNote: notice });
  } catch (e) {
    im.busy = '';
    im.error = e && e.user ? e.user : 'The file could not be read (' + (e && e.message ? e.message : 'unknown error') + '). If it is password-protected, remove the password first.';
  }
  render();
}

/* ---------------------------------------------------------------- views */
function toastHtml() {
  if (!ui.toast) return '';
  return '<div class="note row between' + (ui.toastErr ? ' err' : '') + '" role="status"><span>' + esc(ui.toast) + '</span><button class="btn" data-act="toastOff">Dismiss</button></div>';
}

function attRow(a) {
  return '<button class="listbtn" data-act="openAttempt" data-id="' + a.id + '"><b>' + esc(a.bankName) + '</b><span class="muted">' + modeLabel(a.mode) + ' · ' + esc(a.date) + '</span><b>' + a.score + ' / ' + a.total + ' · ' + pct(a) + '</b></button>';
}

function bankChips(act, selected, withCount) {
  if (!db.banks.length) return '<p class="muted">No question banks yet. Create one under Question Banks.</p>';
  return '<div class="row">' + db.banks.map((b) => '<button class="chip' + (b.id === selected ? ' on' : '') + '" aria-pressed="' + (b.id === selected) + '" data-act="' + act + '" data-id="' + b.id + '">' + esc(b.name) + (withCount ? '<small>' + qLabel(countIn(b.id)) + '</small>' : '') + '</button>').join('') + '</div>';
}

const sw = (act, on, label, desc) => '<button class="switch" role="switch" aria-checked="' + !!on + '" data-act="' + act + '"><span>' + label + (desc ? '<small>' + desc + '</small>' : '') + '</span><span class="track"><i></i></span></button>';

const views = {};

views.dash = () => {
  const last = db.attempts[0];
  const stats = [['Question banks', db.banks.length], ['Questions saved', db.questions.length], ['Examinations taken', db.attempts.length], ['Last score', last ? pct(last) : '–']];
  let devices;
  if (store.mode === 'server') {
    devices = devicesHtml();
  } else {
    devices = '<p>Your question bank is stored on this device, in this browser. It works with no internet. Export a backup now and then.</p>';
  }
  return '<div class="stack">' +
    '<div class="stack xs"><h1>Dashboard</h1><p class="muted">Prepare the question bank once, then use it for self-paced or timed examinations.</p></div>' +
    '<div class="grid" style="--min:150px">' + stats.map((s) => '<div class="stat"><span class="label">' + s[0] + '</span><b>' + s[1] + '</b></div>').join('') + '</div>' +
    (db.banks.length ? '' : '<div class="card"><span class="pill green" style="align-self:flex-start">Start here</span><h2>Create your first question bank</h2>' + newBankForm() + '</div>') +
    '<div class="grid" style="--min:260px">' + NAV.slice(1).map((n) => '<button class="menu" data-act="go" data-id="' + n.id + '">' + icon(n.icon, 22) + '<b>' + esc(n.label) + '</b><span class="muted small">' + n.sub + '</span></button>').join('') + '</div>' +
    '<div class="card"><h2>Recent activity</h2>' + (db.attempts.length ? db.attempts.slice(0, 3).map(attRow).join('') : '<p class="muted">No examinations taken yet. Your scores will appear here.</p>') + '</div>' +
    '<div class="card"><h2>Backup and devices</h2>' + devices + cloudHtml() + '<h3>Backup file</h3>' +
    '<div class="row"><button class="btn" data-act="exportDb">Export backup</button><label class="btn filebtn">Import backup<input type="file" accept="application/json,.json" data-file="backup"></label></div>' +
    '<p class="muted small">Import adds banks, questions and results that are not already here. Nothing is overwritten.</p>' + updateHtml() + '</div>' +
    '</div>';
};

function devicesHtml() {
  const info = store.info || { local: true, urls: [], tunnel: {} };
  if (!info.local) return '<p>This device is connected to ExamForge on your PC and uses the same question bank. Keep the “ExamForge server” window open on the PC.</p>';
  const t = info.tunnel || {};
  const entries = [];
  if (t.url) entries.push({ u: t.url, label: 'Internet address', note: 'Works from any network, also through a company firewall' });
  (info.urls || []).forEach((u) => entries.push({ u: u, label: 'Same Wi-Fi address', note: t.url ? 'Only if the PC firewall allows it' : 'Phone and PC on the same Wi-Fi' }));
  let h = '<p>Your question bank is stored in the <b>data</b> folder inside the ExamForge folder on your PC.</p><details' + (t.enabled ? ' open' : '') + '><summary>Other way: connect a phone directly to this PC (needs the PC switched on)</summary><div class="stack tight" style="padding-top:8px">';
  if (t.enabled && !t.url && !t.error) h += '<div class="note plain" role="status">Opening the internet address for your phone… this takes a few seconds.</div>';
  if (t.error) h += '<div class="note err" role="alert">' + esc(t.error) + '</div>';
  if (entries.length) {
    h += '<p>Scan a code with the phone camera. The code signs the phone in. If you type the address instead, the phone asks for the access code: <code>' + esc(info.code) + '</code></p>' +
      '<div class="row" style="align-items:flex-start;gap:16px">' + entries.map((e) => '<div class="qr"><b class="small">' + e.label + '</b><div class="qrbox" data-qr="' + esc(e.u + '/#code=' + info.code) + '" role="img" aria-label="QR code for ' + esc(e.u) + '"></div><code>' + esc(e.u) + '</code><span class="muted small" style="max-width:200px;text-align:center">' + e.note + '</span></div>').join('') + '</div>';
  }
  if (t.url) h += '<p class="muted small">The internet address is public and temporary: it changes every time and stops when the server window is closed. Only someone with the access code can open your bank. Do not share the QR code.</p>';
  else if (!t.enabled) h += '<details><summary>The phone says the site cannot be reached</summary><div class="stack xs small" style="padding-top:6px">' +
    '<p>The Wi-Fi address only works when Windows Firewall on this PC allows incoming connections. On a company PC it is usually blocked by policy and cannot be changed.</p>' +
    '<p>In that case close ExamForge and start it with <b>Start ExamForge (phone via internet).bat</b>. It gives the phone an internet address that does not need the firewall to be opened.</p>' +
    '<p><b>Phone access check.bat</b> creates a report showing what is blocked.</p></div></details>';
  return h + '</div></details>';
}

function loginHtml() {
  return '<div class="card" style="max-width:420px"><h1>Enter access code</h1><p class="muted">This is the 8-character code shown on the ExamForge Dashboard on your PC, under “Backup and devices”. Scanning the QR code there enters it for you.</p>' +
    '<div class="field"><label for="code">Access code</label><input id="code" type="text" data-in="code" data-enter="unlock" autocomplete="off" autocapitalize="characters" style="font-size:20px;letter-spacing:0.15em;text-transform:uppercase"></div>' +
    (store.loginError ? '<div class="note err" role="alert">' + esc(store.loginError) + '</div>' : '') +
    '<button class="btn primary big" data-act="unlock">Open ExamForge</button></div>';
}

function newBankForm() {
  return '<div class="row end"><div class="field grow"><label for="newbank">New question bank</label><input id="newbank" type="text" data-in="newBank" data-enter="addBank" value="' + esc(ui.newBank) + '" placeholder="Subject or category name"></div><button class="btn" data-act="addBank">Create bank</button></div>';
}

function rowsHtml() {
  const inBank = db.questions.filter((q) => q.bankId === ui.bankId);
  const term = ui.search.trim().toLowerCase();
  const rows = inBank.filter((q) => !term || q.text.toLowerCase().indexOf(term) >= 0 || (q.topic || '').toLowerCase().indexOf(term) >= 0);
  if (!rows.length) return '<p class="muted">' + (inBank.length ? 'No questions match your search.' : 'This bank is empty. Add a question or import a PDF.') + '</p>';
  return rows.map((q) => {
    const ans = q.options.map((o, i) => (q.correctIds.indexOf(o.id) >= 0 ? L[i] : '')).filter(Boolean).join(', ');
    const meta = [q.topic, q.difficulty, q.source && q.source !== 'manual' ? (q.source === 'pdf' ? 'PDF import' : 'Imported from ' + (KIND_NAME[q.source] || 'file')) : 'Manual entry', q.reference].filter(Boolean).join(' · ');
    return '<div class="qrow"><div class="qtext stack xs"><b>' + (inBank.indexOf(q) + 1) + '. ' + esc(q.text) + '</b><span class="muted small">' + esc(meta) + '</span></div><span class="pill green">Correct: ' + ans + '</span><div class="row"><button class="btn" data-act="editQ" data-id="' + q.id + '">Edit</button><button class="btn danger" data-act="delQ" data-id="' + q.id + '">Delete</button></div></div>';
  }).join('');
}

views.banks = () => {
  const has = db.banks.some((b) => b.id === ui.bankId);
  return '<div class="stack">' +
    '<div class="stack xs"><h1>Question Banks</h1><p class="muted">Your permanent master database. Examinations never change it.</p></div>' +
    '<div class="card">' + (db.banks.length ? '<div class="row">' + db.banks.map((b) => '<button class="chip' + (b.id === ui.bankId ? ' on' : '') + '" aria-pressed="' + (b.id === ui.bankId) + '" data-act="openBank" data-id="' + b.id + '">' + esc(b.name) + '<small>' + qLabel(countIn(b.id)) + '</small></button>').join('') + '</div>' : '') + newBankForm() + '</div>' +
    (has ? '<div class="card"><div class="row between"><h2>' + esc(bankName(ui.bankId)) + ' · ' + qLabel(countIn(ui.bankId)) + '</h2><div class="row"><button class="btn" data-act="renameBank">Rename</button><button class="btn danger" data-act="delBank">Delete bank</button><button class="btn" data-act="goImportBank">Import PDF</button><button class="btn primary" data-act="newQ">Add question</button></div></div>' +
      '<div class="field"><label for="search">Search this bank</label><input id="search" type="search" data-in="search" value="' + esc(ui.search) + '" placeholder="Question text or topic"></div>' +
      '<div class="stack tight" id="rows">' + rowsHtml() + '</div></div>' : '') +
    '</div>';
};

function choiceRows(options, correctIds, prefix, removable) {
  return options.map((o, i) => {
    const on = correctIds.indexOf(o.id) >= 0;
    return '<div class="choice' + (on ? ' on' : '') + '"><span class="letter">' + L[i] + '</span><input type="text" data-in="' + prefix + 'Opt" data-id="' + o.id + '" value="' + esc(o.text) + '" aria-label="Choice ' + L[i] + '" placeholder="Answer choice">' +
      (removable ? '<button class="iconbtn" data-act="' + prefix + 'Remove" data-id="' + o.id + '" aria-label="Remove choice ' + L[i] + '">' + CROSS + '</button>' : '') +
      '<button class="iconbtn' + (on ? ' on' : '') + '" data-act="' + prefix + 'Mark" data-id="' + o.id + '" aria-pressed="' + on + '" aria-label="Mark ' + L[i] + ' as the correct answer"><span class="markdot">' + (on ? CHECK : '') + '</span></button></div>';
  }).join('');
}

views.add = () => {
  const d = ui.draft;
  const letters = d.options.map((o, i) => (d.correctIds.indexOf(o.id) >= 0 ? L[i] : '')).filter(Boolean).join(', ');
  return '<div class="card">' +
    '<div class="row between"><h1>' + (d.editingId ? 'Edit Question' : 'Add New Question') + '</h1><span class="pill">Manual Entry</span></div>' +
    '<div class="field"><span class="label">Question Bank</span>' + bankChips('dBank', d.bankId) + '</div>' +
    '<div class="field"><label for="dtext">Question</label><textarea id="dtext" rows="3" data-in="dText" placeholder="Type the question">' + esc(d.text) + '</textarea></div>' +
    '<div class="stack tight"><div class="row between"><div><h2>Answer Choices</h2><span class="muted small">Select the mark beside ' + (d.multi ? 'every correct answer.' : 'the correct answer.') + '</span></div>' + sw('dMulti', d.multi, 'More than one correct answer') + '</div>' +
    choiceRows(d.options, d.correctIds, 'd', d.options.length > 2) +
    (d.options.length < 8 ? '<div><button class="btn dashed" data-act="dAddOpt">Add another choice</button></div>' : '') + '</div>' +
    '<div class="field"><label for="dexpl">Explanation</label><textarea id="dexpl" rows="3" data-in="dExpl" placeholder="Explain why the answer is correct">' + esc(d.explanation) + '</textarea></div>' +
    '<div class="grid"><div class="field"><label for="dtopic">Topic / Chapter (optional)</label><input id="dtopic" type="text" data-in="dTopic" value="' + esc(d.topic) + '"></div>' +
    '<div class="field"><label for="dref">Reference (optional)</label><input id="dref" type="text" data-in="dRef" value="' + esc(d.reference) + '" placeholder="Source or page number"></div>' +
    '<div class="field"><span class="label">Difficulty</span><div class="row">' + ['Easy', 'Medium', 'Hard'].map((x) => '<button class="chip' + (d.difficulty === x ? ' on' : '') + '" style="flex:1 1 0;align-items:center" aria-pressed="' + (d.difficulty === x) + '" data-act="dDiff" data-id="' + x + '">' + x + '</button>').join('') + '</div></div></div>' +
    '<div class="row between"><span class="muted small">Question status: ' + (d.editingId ? 'Saved, editing' : 'Draft') + '</span><span class="pill' + (letters ? ' green' : '') + '">Correct answer: ' + (letters || 'not marked') + '</span></div>' +
    (ui.draftError ? '<div class="note err" role="alert">' + esc(ui.draftError) + '</div>' : '') +
    '<div class="grid" style="--min:180px"><button class="btn" data-act="dCancel">Cancel</button><button class="btn outline" data-act="dSaveNext">Save &amp; Add Next</button><button class="btn primary" data-act="dSave">Save Question</button></div>' +
    '</div>';
};

/* ---------------------------------------------- Import page: upload, paste, guide */
const TEMPLATES = [
  { ext: 'xlsx', name: 'Excel', color: '#1D6F42', desc: 'Columns for question, choices and answer. Best for many questions.', rec: true },
  { ext: 'docx', name: 'Word', color: '#2B579A', desc: 'Numbered question blocks, as in a document.' },
  { ext: 'pptx', name: 'PowerPoint', color: '#C43E1C', desc: 'One question per slide.' },
  { ext: 'csv', name: 'CSV', color: '#4A5A52', desc: 'Same columns as the Excel template.' },
  { ext: 'txt', name: 'Text', color: '#4A5A52', desc: 'Numbered blocks, in any text editor or on a phone.' }
];
const FORMAT_CHIPS = [['PDF', '.pdf', '#B3261E'], ['Word', '.docx', '#2B579A'], ['PowerPoint', '.pptx', '#C43E1C'], ['Excel', '.xlsx', '#1D6F42'], ['CSV', '.csv', '#4A5A52'], ['Text', '.txt', '#4A5A52']];
const EXAMPLE_TEXT = ['1. What is the primary purpose of a Quality Management System?', 'A. To ensure that all activities are completed faster', 'B. To establish processes that consistently meet quality requirements', 'C. To eliminate the need for inspections', 'D. To reduce the number of project personnel', 'Correct Answer: B', 'Explanation: A QMS sets out policies, processes and procedures so that work consistently meets the specified quality requirements.', 'Topic: Quality Management', 'Difficulty: Easy', '', '2. A Hold Point in an ITP means:', 'A. Work may continue while the inspection is scheduled', 'B. Work must not continue until the designated party has inspected and released it', 'C. The activity is exempt from inspection', 'Correct Answer: B'].join('\n');
const fileBadge = (ext, color) => '<span class="fbadge" style="background:' + color + '" aria-hidden="true">' + ext.toUpperCase() + '</span>';

function templatesHtml() {
  return '<div class="card"><div class="row between" style="align-items:baseline"><h2>Start from a template</h2><span class="muted small">Each template has six worked examples. Replace them with your own questions.</span></div>' +
    '<div class="tgrid">' + TEMPLATES.map((t) => '<div class="tcard' + (t.rec ? ' rec' : '') + '"><div class="row" style="flex-wrap:nowrap;gap:10px">' + fileBadge(t.ext, t.color) + '<div class="stack" style="gap:0"><b>' + t.name + '</b><span class="muted small">.' + t.ext + '</span></div></div>' +
      '<span class="small" style="color:var(--ink2)">' + t.desc + '</span>' + (t.rec ? '<span class="pill solid">Recommended</span>' : '') +
      '<a class="tdl" href="templates/ExamForge-Question-Template.' + t.ext + '" download="ExamForge-Question-Template.' + t.ext + '">' + icon('M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14', 16) + 'Download template</a></div>').join('') + '</div></div>';
}

function guideRowsHtml() {
  const rows = [['1.', 'What is the primary purpose of …?', 'Question: its number and a full stop'], ['A.', 'To ensure that …', 'One choice per line, A to F'], ['B.', 'To establish processes …', ''], ['Correct Answer:', 'B', 'The letter, or A, C for more than one'], ['Explanation:', 'A QMS sets out …', 'Optional'], ['Topic: · Difficulty: · Reference:', '…', 'Optional']];
  return rows.map((r) => '<div class="grow-row"><code class="gk">' + esc(r[0]) + '</code><span class="gv">' + esc(r[1]) + '</span><span class="muted small">' + r[2] + '</span></div>').join('');
}

function previewHtml(text) {
  const items = parseLines(String(text || '').split(/\r?\n/).map((t) => ({ text: t, page: 0 })));
  if (!String(text || '').trim()) return { html: '<p class="muted">Type or paste questions on the left. Each one appears here as ExamForge will read it.</p>', n: 0, count: '' };
  if (!items.length) return { html: '<div class="note err">No questions recognised yet. Start each question with its number and a full stop (1.), and each choice on its own line with its letter (A.).</div>', n: 0, count: 'No questions found yet' };
  let withAns = 0;
  const cards = items.slice(0, 40).map((it) => {
    const letters = statedAnswer(it);
    const valid = letters.length && letters.every((l) => L.indexOf(l) < it.options.length);
    if (valid) withAns++;
    return '<div class="pcard"><div class="row between" style="flex-wrap:nowrap;align-items:flex-start"><b class="small" style="font-size:13px">' + esc(it.num) + '. ' + esc(it.text) + '</b>' +
      (valid ? '<span class="pill green">' + CHECK.replace('width="14" height="14"', 'width="12" height="12"') + ' Answer ' + letters.join(', ') + '</span>' : '<span class="pill rust">No answer</span>') + '</div>' +
      it.options.map((o, i) => '<div class="popt' + (valid && letters.indexOf(L[i]) >= 0 ? ' ok' : '') + '"><b>' + L[i] + '</b><span>' + esc(o.text) + '</span>' + (valid && letters.indexOf(L[i]) >= 0 ? '<b class="pc">Correct</b>' : '') + '</div>').join('') +
      (valid ? (it.explanation ? '<span class="muted small">Explanation found' + (it.topic ? ' · Topic: ' + esc(it.topic) : '') + (it.difficulty ? ' · ' + it.difficulty : '') + '</span>' : '<span class="muted small">No explanation (optional)</span>')
        : '<span class="small" style="color:var(--rust-ink)">' + (letters.length ? 'The answer “' + letters.join(', ') + '” has no matching choice.' : 'Add “Correct Answer: B” below the choices, or mark it during review.') + '</span>') + '</div>';
  }).join('') + (items.length > 40 ? '<p class="muted small">… and ' + (items.length - 40) + ' more.</p>' : '');
  for (let i = 40; i < items.length; i++) { const l = statedAnswer(items[i]); if (l.length && l.every((x) => L.indexOf(x) < items[i].options.length)) withAns++; }
  const toCheck = items.length - withAns;
  return { html: cards, n: items.length, count: '<b>' + qLabel(items.length) + ' found</b> · ' + withAns + ' with a correct answer' + (toCheck ? ' · ' + toCheck + ' to check' : '') };
}

let previewTimer = null;
function updatePreviewSoon() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const box = $('#livepreview'); if (!box) return;
    const p = previewHtml(ui.imp.paste);
    box.innerHTML = p.html;
    const c = $('#livecount'); if (c) c.innerHTML = p.count;
    const go = $('#livego'); if (go) { go.disabled = !p.n; go.textContent = p.n ? 'Continue to review (' + p.n + ')' : 'Continue to review'; }
  }, 200);
}

function uploadStageHtml() {
  const im = ui.imp;
  const tab = im.tab || 'upload';
  const tabs = [['upload', 'Upload a file'], ['paste', 'Type or paste'], ['guide', 'Format guide']];
  let body;
  if (tab === 'upload') {
    body = '<div class="drop" id="drop">' + icon('M12 15V4M7.5 8.5L12 4l4.5 4.5M5 19h14', 32) + '<h2>Upload a question file</h2><p class="muted small">Drop a file here, or choose one from your device</p>' +
      (im.busy ? '<p role="status"><b>' + esc(im.busy) + '</b></p>' : '<label class="btn primary filebtn">Choose file<input type="file" accept="' + ACCEPT + '" data-file="q"></label>') +
      '<div class="row" style="justify-content:center;gap:6px">' + FORMAT_CHIPS.map((f) => '<span class="pill fchip"><i style="background:' + f[2] + '"></i>' + f[0] + ' <span class="muted" style="font-weight:400">' + f[1] + '</span></span>').join('') + '</div>' +
      '<p class="muted small">The file is read on this device. Nothing is uploaded to the internet.</p></div>' +
      (im.error ? '<div class="note err" role="alert">' + esc(im.error) + '</div>' : '') +
      '<p class="muted small">Best results come from a filled-in template (below). Any PDF question paper with selectable text also works; LibreOffice files (.odt, .odp) and saved web pages (.html) are read too.</p>';
  } else if (tab === 'paste') {
    const p = previewHtml(im.paste);
    body = '<div class="split"><div class="stack tight" style="min-width:0"><div class="row between"><label for="paste" style="margin:0">Your questions</label><button class="btn small-btn" data-act="iExample">' + (im.paste.trim() ? 'Replace with example' : 'Insert example') + '</button></div>' +
      '<textarea id="paste" class="mono" rows="18" data-in="iPaste" spellcheck="false" placeholder="1. Question text&#10;A. First choice&#10;B. Second choice&#10;Correct Answer: B&#10;Explanation: Why B is correct">' + esc(im.paste) + '</textarea>' +
      '<span class="muted small">Same layout as the Text template. Leave an empty line between questions.</span></div>' +
      '<div class="stack tight" style="min-width:0"><div class="row between"><span class="label">Live preview: how ExamForge reads it</span><span class="muted small">Updates as you type</span></div><div class="stack tight" id="livepreview">' + p.html + '</div></div></div>' +
      (im.error ? '<div class="note err" role="alert">' + esc(im.error) + '</div>' : '') +
      '<div class="row between" style="padding-top:12px;border-top:1px solid var(--line)"><span class="small" id="livecount">' + p.count + '</span><button class="btn primary" id="livego" data-act="iParse"' + (p.n ? '' : ' disabled') + '>' + (p.n ? 'Continue to review (' + p.n + ')' : 'Continue to review') + '</button></div>';
  } else {
    body = '<div class="split"><div class="stack tight" style="min-width:0"><h3>Word, PowerPoint, Text and pasted questions</h3><div class="guide">' + guideRowsHtml() + '</div>' +
      '<p class="muted small">Leave an empty line between questions. In PowerPoint, put one question on each slide.</p></div>' +
      '<div class="stack tight" style="min-width:0"><h3>Excel and CSV</h3><p class="small">One row per question, with this header row:</p><div class="row" style="gap:6px">' +
      ['No.', 'Question', 'A', 'B', 'C', 'D', 'E', 'F', 'Correct Answer', 'Explanation', 'Topic / Chapter', 'Difficulty', 'Reference'].map((c) => '<span class="pill' + (['Question', 'A', 'B', 'Correct Answer'].indexOf(c) >= 0 ? ' solid' : '') + '">' + c + '</span>').join('') + '</div>' +
      '<p class="muted small">Dark columns are required. Correct Answer is the letter (B), or letters for more than one (A, C).</p></div></div>' +
      '<div class="note plain"><b>Good to know.</b> Type question numbers and choice letters yourself: Word and PowerPoint automatic numbering is not part of the text. Older files (.doc, .ppt, .xls) need “Save As” the newer format first. Every question opens in review, where Auto-Confirm All can save them in one go.</div>';
  }
  return '<div class="stack"><div class="stack xs"><h1>Import Questions</h1><p class="muted">Upload a file, or type questions and see how ExamForge reads them. You confirm every question before it is saved.</p></div>' +
    '<div class="row" style="gap:10px"><span class="label">Save into</span>' + bankChips('iBank', im.bankId) + '</div>' +
    '<div class="card tabcard"><div class="tabbar" role="tablist">' + tabs.map((t) => '<button role="tab" class="tab' + (t[0] === tab ? ' on' : '') + '" aria-selected="' + (t[0] === tab) + '" data-act="iTab" data-id="' + t[0] + '">' + t[1] + '</button>').join('') + '</div>' +
    '<div class="stack" style="padding:20px">' + body + '</div></div>' +
    templatesHtml() + '</div>';
}

views.import = () => {
  const im = ui.imp;
  const head = '<div class="stack xs"><h1>Import Questions</h1><p class="muted">You confirm every question and its answer before it is saved.</p></div>';
  if (im.stage === 'upload') return uploadStageHtml();
  if (im.stage === 'done') {
    const nC = im.items.filter((x) => x.status === 'confirmed').length;
    const nS = im.items.length - nC;
    const nA = im.items.filter((x) => x.status === 'confirmed' && x.auto).length;
    return '<div class="stack">' + head + '<div class="card"><h2>Import complete</h2><p>' + qLabel(nC) + ' saved to ' + esc(bankName(im.bankId)) + (nS ? ' · ' + nS + ' not saved' : '') + '.</p>' + (nA ? '<p class="muted small">' + nA + ' of them were auto-confirmed from the “Correct Answer:” line. Spot-check a few in the question bank.</p>' : '') + '<div class="row"><button class="btn primary" data-act="iViewBank">View question bank</button><button class="btn" data-act="iReset">Import another PDF</button></div></div></div>';
  }
  const cur = im.items[im.idx];
  const n = im.items.length;
  const nC = im.items.filter((x) => x.status === 'confirmed').length;
  const nP = im.items.filter((x) => x.status === 'pending').length;
  const status = cur.status === 'confirmed' ? '<span class="pill green">' + (cur.auto ? 'Auto-confirmed and saved' : 'Confirmed and saved') + '</span>' : cur.status === 'skipped' ? '<span class="pill">Skipped</span>' : '<span class="pill green">Question ' + esc(cur.num || im.idx + 1) + ' extracted</span>';
  const unitWord = (im.unit || 'Page').toLowerCase();
  const raw = im.raw && im.raw[cur.page] ? '<details><summary>Show the text read from ' + unitWord + ' ' + cur.page + '</summary><pre class="raw">' + esc(im.raw[cur.page]) + '</pre></details>' : '';
  return '<div class="stack">' + head + '<div class="card">' +
    '<div class="row between"><h2>Extracted Question Preview</h2><span class="muted small">' + esc(im.fileName) + ' → ' + esc(bankName(im.bankId)) + '</span></div>' +
    '<div class="bar"><i style="width:' + Math.round(((im.idx + 1) / n) * 100) + '%"></i></div>' +
    '<div class="row">' + status + (cur.hint && cur.status !== 'confirmed' ? '<span class="pill orange">The file gives “' + esc(cur.hint) + '” as the answer. Not marked yet: mark it, or use Auto-Confirm All.</span>' : '') + '</div>' +
    '<div class="field"><label for="itext">Question (correct the extracted text if needed)</label><textarea id="itext" rows="2" data-in="iText" style="font-weight:600;font-size:15px">' + esc(cur.text) + '</textarea></div>' +
    '<div class="stack tight"><h3>Mark the correct answer</h3>' + choiceRows(cur.options, cur.correctIds, 'i', cur.options.length > 2) + '</div>' +
    '<div class="field"><label for="iexpl">Explanation</label><textarea id="iexpl" rows="2" data-in="iExpl" placeholder="Enter your explanation here">' + esc(cur.explanation) + '</textarea></div>' +
    raw +
    '<div class="row between muted small"><span>Question ' + (im.idx + 1) + ' of ' + n + ' · ' + nC + ' confirmed</span><span>' + (cur.page && im.unit ? im.unit + ' ' + cur.page + (im.kind === 'pdf' ? ' of PDF' : '') : im.fileName === 'Pasted text' ? 'From pasted text' : esc(im.fileName)) + '</span></div>' +
    (im.autoNote ? '<div class="note plain" role="status">' + esc(im.autoNote) + '</div>' : '') +
    (im.error ? '<div class="note err" role="alert">' + esc(im.error) + '</div>' : '') +
    '<div class="grid" style="--min:150px"><button class="btn" data-act="iPrev">Previous</button><button class="btn" data-act="iSkip">Skip</button><button class="btn primary" data-act="iConfirm">' + (nP <= (cur.status === 'pending' ? 1 : 0) ? 'Confirm &amp; Finish' : 'Confirm &amp; Next') + '</button>' +
    '<button class="btn outline stackbtn" data-act="iAuto"' + (nP ? '' : ' disabled') + '><span>Auto-Confirm All</span><small>Marks answers from “Correct Answer:” lines</small></button></div>' +
    '<div><button class="btn" data-act="iFinish">Finish import now</button></div>' +
    '</div></div>';
};

views.exam = () => {
  const e = ui.exam;
  if (e.stage === 'setup') {
    const poolN = countIn(e.bankId);
    const eff = Math.max(poolN ? 1 : 0, Math.min(e.count, poolN));
    const isP = e.mode !== 'exam';
    const stepper = (label, name, value, suffix, down, up) => '<div class="field"><span class="label">' + label + '</span><div class="row"><button class="btn sq" data-act="' + down + '" aria-label="Decrease ' + label + '">−</button>' +
      '<input class="num" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" data-in="' + name + '" data-change="eNumDone" data-enter="eNumDone" data-select="1" aria-label="' + label + '" value="' + value + '"><b class="numsfx">' + suffix + '</b>' +
      '<button class="btn sq" data-act="' + up + '" aria-label="Increase ' + label + '">+</button></div></div>';
    return '<div class="stack"><div class="stack xs"><h1>Take Examination</h1><p class="muted">Each attempt is saved separately. Your question bank is never modified.</p></div><div class="card">' +
      '<div class="field"><span class="label">Question Bank</span>' + bankChips('eBank', e.bankId, true) + '</div>' +
      '<div class="field"><span class="label">Examination mode</span><div class="grid" style="--min:240px">' +
      '<button class="chip' + (isP ? ' on' : '') + '" aria-pressed="' + isP + '" data-act="eMode" data-id="practice">Practice Mode<small>Check each answer and read its explanation as you go. Timer counts up.</small></button>' +
      '<button class="chip' + (!isP ? ' on' : '') + '" aria-pressed="' + !isP + '" data-act="eMode" data-id="exam">Examination Mode<small>Answers and explanations stay hidden until you submit. Timed.</small></button></div></div>' +
      '<div class="grid">' + stepper('Number of questions', 'eCount', eff, 'of ' + poolN, 'eCountDown', 'eCountUp') + (isP ? '' : stepper('Time limit', 'eMin', e.minutes, 'min', 'eMinDown', 'eMinUp')) + '</div>' +
      '<div class="stack xs">' + sw('eShufQ', e.shuffleQ, 'Shuffle questions', 'A new question order on every attempt.') + sw('eShufA', e.shuffleA, 'Shuffle answer choices', 'Correct answers follow the choice, not its letter.') + '</div>' +
      (poolN ? '<button class="btn primary big" data-act="eStart">Start examination</button>' : '<div class="note err" role="alert">This bank has no questions yet. Add or import questions first.</div>') +
      '</div></div>';
  }
  const it = e.items[e.idx];
  const q = it.q;
  const sel = e.answers[q.id] || [];
  const revealed = !!e.revealed[q.id];
  const isP = e.mode !== 'exam';
  const right = isRight(q, sel);
  const flagged = !!e.flags[q.id];
  const isLast = e.idx === e.items.length - 1;
  const answeredN = e.items.filter((x) => (e.answers[x.q.id] || []).length > 0).length;
  const opts = it.order.map((id, i) => {
    const o = q.options.find((x) => x.id === id) || { text: '' };
    const chosen = sel.indexOf(id) >= 0;
    const correct = q.correctIds.indexOf(id) >= 0;
    let cls = chosen ? ' sel' : ''; let tag = '';
    if (revealed) {
      if (correct) { cls = ' ok'; tag = chosen ? 'Your answer · correct' : 'Correct answer'; }
      else if (chosen) { cls = ' bad'; tag = 'Your answer · incorrect'; }
      else cls = '';
      cls += ' locked';
    }
    return '<button class="opt' + cls + '" data-act="ePick" data-id="' + id + '" aria-pressed="' + chosen + '"><span class="dot">' + L[i] + '</span><span class="t">' + esc(o.text) + '</span><span class="tag">' + tag + '</span></button>';
  }).join('');
  return '<div class="card">' +
    '<div class="row between"><h1 style="font-size:20px">' + esc(bankName(e.bankId)) + '</h1><span class="pill' + (isP ? ' orange' : '') + '">' + modeLabel(e.mode) + '</span></div>' +
    '<div class="row between"><span class="muted small">Question ' + (e.idx + 1) + ' of ' + e.items.length + '</span><span class="timer" id="timer" aria-label="' + (e.limit ? 'Time remaining' : 'Time elapsed') + '">' + fmt(e.limit ? e.limit - e.elapsed : e.elapsed) + '</span></div>' +
    '<div class="bar"><i style="width:' + Math.round(((e.idx + 1) / e.items.length) * 100) + '%"></i></div>' +
    '<div class="stack xs"><div style="font-size:17px;font-weight:600">' + esc(q.text) + '</div>' + (q.correctIds.length > 1 ? '<span class="muted small">Select all that apply.</span>' : '') + '</div>' +
    '<div class="stack tight">' + opts + '</div>' +
    (isP && sel.length && !revealed ? '<div><button class="btn outline" data-act="eReveal">Check answer</button></div>' : '') +
    (revealed ? '<div class="note' + (right ? '' : ' err') + '"><div>' + (right ? 'Correct' : 'Incorrect') + '</div><div style="font-weight:400;color:var(--ink)">' + esc(q.explanation || 'No explanation was entered for this question.') + '</div></div>' : '') +
    '<div class="row between" style="padding-top:12px;border-top:1px solid var(--line)"><button class="btn" data-act="ePrev">Previous</button><button class="btn' + (flagged ? ' danger' : '') + '" aria-pressed="' + flagged + '" data-act="eFlag">' + (flagged ? 'Flagged ⚑' : 'Flag for Review') + '</button><button class="btn primary" data-act="eNext">' + (isLast ? 'Submit' : 'Next') + '</button></div>' +
    '<div class="stack xs"><span class="label">Question navigator: ' + answeredN + ' of ' + e.items.length + ' answered</span><div class="row">' +
    e.items.map((x, i) => { const a = (e.answers[x.q.id] || []).length > 0; const f = !!e.flags[x.q.id]; return '<button class="pal' + (a ? ' ans' : '') + (f ? ' flag' : '') + (i === e.idx ? ' cur' : '') + '" data-act="eJump" data-id="' + i + '" aria-label="Question ' + (i + 1) + (a ? ', answered' : ', not answered') + (f ? ', flagged' : '') + '">' + (i + 1) + (f ? ' ⚑' : '') + '</button>'; }).join('') +
    '</div><span class="muted small">Filled = answered · ⚑ = flagged for review</span></div>' +
    '<div class="row between"><button class="btn danger" data-act="eQuit">Quit without saving</button><button class="btn" data-act="eSubmit">Submit examination now</button></div>' +
    '</div>';
};

views.results = () => {
  const att = db.attempts.find((a) => a.id === ui.viewAttempt);
  if (!att) {
    return '<div class="stack"><div class="row between"><h1>Results &amp; History</h1>' + (db.attempts.length ? '<button class="btn danger" data-act="rReset">Reset history</button>' : '') + '</div><div class="card">' + (db.attempts.length ? '<span class="muted small">' + db.attempts.length + (db.attempts.length === 1 ? ' attempt' : ' attempts') + '</span>' + db.attempts.map(attRow).join('') : '<p class="muted">No attempts yet. Take an examination to see your scores, incorrect answers and explanations here.</p><div><button class="btn primary" data-act="go" data-id="exam">Take examination</button></div>') + '</div></div>';
  }
  const list = att.detail.map((d, i) => Object.assign({ n: i + 1 }, d)).filter((d) => !ui.wrongOnly || !d.right);
  return '<div class="stack"><h1>Results &amp; History</h1>' +
    '<div class="card"><div class="row between"><div class="stack xs"><span class="label">' + esc(att.bankName) + ' · ' + modeLabel(att.mode) + ' · ' + esc(att.date) + '</span><div class="score">' + pct(att) + '</div><span>' + att.score + ' of ' + att.total + ' correct · time ' + fmt(att.seconds) + '</span></div>' +
    '<div class="row"><button class="btn" data-act="rBack">All attempts</button><button class="btn danger" data-act="rDelete">Delete attempt</button><button class="btn primary" data-act="rRetake">Retake with new shuffle</button></div></div></div>' +
    sw('rWrong', ui.wrongOnly, 'Show incorrect answers only') +
    (list.length ? list.map((d) => '<div class="card"><div class="row between" style="align-items:flex-start"><b class="grow">' + d.n + '. ' + esc(d.text) + '</b><span class="pill ' + (d.right ? 'green' : 'rust') + '">' + (d.right ? 'Correct' : d.answered ? 'Incorrect' : 'Not answered') + '</span></div><div class="stack xs">' +
      d.options.map((o) => '<div class="opt' + (o.correct ? ' ok' : o.chosen ? ' bad' : '') + '"><b class="small">' + o.letter + '</b><span class="t">' + esc(o.text) + '</span><span class="tag">' + (o.correct ? (o.chosen ? 'Your answer · correct' : 'Correct answer') : o.chosen ? 'Your answer · incorrect' : '') + '</span></div>').join('') +
      '</div>' + (d.explanation ? '<p class="small"><b>Explanation:</b> ' + esc(d.explanation) + '</p>' : '') + '</div>').join('') : '<p class="muted">Nothing to show. Every answer in this attempt was correct.</p>') +
    '</div>';
};

function render() {
  if (store.locked) { $('#nav').innerHTML = ''; $('#tabs').innerHTML = ''; $('#view').innerHTML = loginHtml(); return; }
  const navScreen = ui.screen === 'add' ? 'banks' : ui.screen;
  $('#nav').innerHTML = NAV.map((n) => '<button class="navbtn' + (n.id === navScreen ? ' on' : '') + '"' + (n.id === navScreen ? ' aria-current="page"' : '') + ' data-act="go" data-id="' + n.id + '">' + icon(n.icon) + '<span>' + esc(n.label) + '</span></button>').join('');
  $('#tabs').innerHTML = NAV.map((n) => '<button class="tabbtn' + (n.id === navScreen ? ' on' : '') + '"' + (n.id === navScreen ? ' aria-current="page"' : '') + ' data-act="go" data-id="' + n.id + '">' + icon(n.icon, 22) + '<span>' + n.short + '</span></button>').join('');
  $('#view').innerHTML = '<div class="stack">' + updateBanner() + toastHtml() + views[ui.screen]() + '</div>';
  drawQrs();
}

async function drawQrs() {
  const boxes = document.querySelectorAll('[data-qr]');
  if (!boxes.length) return;
  try {
    if (!window.qrcode) await loadScript('lib/qrcode.js');
    boxes.forEach((el) => {
      const qr = window.qrcode(0, el.dataset.qrLevel || 'M');
      qr.addData(el.dataset.qr);
      qr.make();
      el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
    });
  } catch (e) { /* the typed address still works */ }
}

/* -------------------------------------------------------------- actions */
function isRight(q, sel) {
  return (sel || []).slice().sort().join('|') === q.correctIds.slice().sort().join('|');
}

function fixBankIds() {
  const ok = (id) => db.banks.some((b) => b.id === id);
  const first = db.banks[0] ? db.banks[0].id : null;
  if (!ok(ui.bankId)) ui.bankId = first;
  if (!ok(ui.draft.bankId)) ui.draft.bankId = ui.bankId;
  if (!ok(ui.imp.bankId)) ui.imp.bankId = ui.bankId;
  if (ui.exam.stage === 'setup' && !ok(ui.exam.bankId)) ui.exam.bankId = ui.bankId;
}

function saveDraft(next) {
  const d = ui.draft;
  const text = d.text.trim();
  const opts = d.options.filter((o) => o.text.trim()).map((o) => ({ id: o.id, text: o.text.trim() }));
  const correct = d.correctIds.filter((id) => opts.some((o) => o.id === id));
  let err = '';
  if (!d.bankId) err = 'Create a question bank first.';
  else if (!text) err = 'Enter the question text.';
  else if (opts.length < 2) err = 'Enter at least two answer choices.';
  else if (!correct.length) err = 'Mark the correct answer.';
  if (err) { ui.draftError = err; render(); return; }
  const q = { id: d.editingId || uid(), bankId: d.bankId, text: text, options: opts, correctIds: correct, explanation: d.explanation.trim(), topic: d.topic.trim(), difficulty: d.difficulty, reference: d.reference.trim(), source: d.source || 'manual' };
  const prev = db.questions.find((x) => x.id === q.id);
  q.updated = Date.now(); q.created = prev && prev.created ? prev.created : q.updated;
  if (d.editingId) db.questions = db.questions.map((x) => (x.id === q.id ? q : x)); else db.questions.push(q);
  persist();
  ui.draftError = ''; ui.toastErr = false;
  if (next) {
    ui.draft = blankDraft(q.bankId); ui.draft.topic = q.topic; ui.draft.difficulty = q.difficulty;
    ui.toast = 'Saved to ' + bankName(q.bankId) + '. Ready for the next question.';
    render();
    const el = $('#dtext'); if (el) el.focus();
  } else {
    ui.draft = blankDraft(q.bankId); ui.screen = 'banks'; ui.bankId = q.bankId; ui.search = '';
    ui.toast = 'Question saved to ' + bankName(q.bankId) + '.';
    render();
  }
}

/* Goes to the next question that still needs you; finishes when there is none. */
function impAdvance() {
  const im = ui.imp;
  im.error = ''; im.autoNote = '';
  let next = -1;
  for (let i = im.idx + 1; i < im.items.length && next < 0; i++) if (im.items[i].status === 'pending') next = i;
  for (let i = 0; i < im.idx && next < 0; i++) if (im.items[i].status === 'pending') next = i;
  if (next < 0) impFinish(); else { im.idx = next; render(); window.scrollTo(0, 0); }
}

function impFinish() {
  const im = ui.imp;
  const nC = im.items.filter((x) => x.status === 'confirmed').length;
  if (nC) { db.imports.push({ id: uid(), fileName: im.fileName, date: new Date().toISOString(), bankId: im.bankId, saved: nC, extracted: im.items.length, created: Date.now(), updated: Date.now() }); persist(); }
  im.stage = 'done'; im.error = '';
  render();
}

/* Saves one reviewed item into the bank. Returns '' or the reason it cannot be saved. */
function saveImportItem(it, auto) {
  const im = ui.imp;
  const opts = it.options.filter((o) => o.text.trim()).map((o) => ({ id: o.id, text: o.text.trim() }));
  const correct = it.correctIds.filter((id) => opts.some((o) => o.id === id));
  if (!it.text.trim() || opts.length < 2) return 'The question needs its text and at least two choices.';
  if (!correct.length) return 'Mark the correct answer before confirming. Extracted answers are never assumed.';
  const id = it.savedId || uid();
  const q = { id: id, bankId: im.bankId, text: it.text.trim(), options: opts, correctIds: correct, explanation: (it.explanation || '').trim(), topic: it.topic || '', difficulty: it.difficulty || 'Medium', reference: it.reference || (im.fileName + (it.page && im.unit ? ', ' + (im.unit || 'page').toLowerCase() + ' ' + it.page : '')), source: im.kind === 'paste' ? 'manual' : (im.kind || 'file') };
  const prev = db.questions.find((x) => x.id === id);
  q.updated = Date.now(); q.created = prev && prev.created ? prev.created : q.updated;
  if (it.savedId) db.questions = db.questions.map((x) => (x.id === id ? q : x)); else db.questions.push(q);
  it.status = 'confirmed'; it.savedId = id; it.auto = !!auto;
  return '';
}

function impConfirm() {
  const im = ui.imp;
  const err = saveImportItem(im.items[im.idx], false);
  if (err) { im.error = err; render(); return; }
  persist();
  impAdvance();
}

/* Reads "Correct Answer: B" (also "Correct answer is B", "Correct Answers: B, D",
   "Correct Answer: (B)") from the explanation, or the PDF's own "Answer: B" line.
   Returns the letters, or [] when no answer is stated. */
function statedAnswer(it) {
  if (it.hint) return String(it.hint).split(/[^A-H]+/).filter(Boolean);
  const text = String(it.explanation || '');
  const m = text.match(/correct\s*answers?(?:\s*is|\s*are)?\s*[:.\-\u2013\u2014]?\s*(?:option\s*)?\(?([A-Ha-h])\)?(?![A-Za-z])((?:\s*(?:,|and|&)\s*\(?[A-Ha-h]\)?(?![A-Za-z]))*)/i);
  if (m) {
    const first = m[1];
    const core = m[0].slice(0, m[0].length - (m[2] || '').length);
    if (first === first.toUpperCase() || /\)\s*$/.test(core) || text.charAt(m.index + core.length) === '.') {
      const letters = [first].concat((m[2] || '').replace(/and|&|,/gi, ' ').match(/[A-Ha-h]/g) || []).map((x) => x.toUpperCase());
      return letters.filter((x, i) => letters.indexOf(x) === i);
    }
  }
  return [];
}

function impAutoConfirm() {
  const im = ui.imp;
  const todo = im.items.filter((x) => x.status === 'pending');
  if (!todo.length) { im.error = 'Every question has already been confirmed or skipped.'; render(); return; }
  const found = todo.filter((x) => statedAnswer(x).length).length;
  if (!found) { im.error = 'No stated answer (a “Correct Answer: X” line or column) was found in the remaining questions. Mark these by hand.'; render(); return; }
  if (!confirm('Auto-confirm the ' + todo.length + ' remaining ' + (todo.length === 1 ? 'question' : 'questions') + '?\n\n' + found + (found === 1 ? ' has' : ' have') + ' a stated answer (a “Correct Answer:” line or column) and will be marked and saved. The rest stay for you to mark by hand.\n\nSkipped questions are left as they are. Check a few afterwards in the question bank.')) return;
  let done = 0; const review = [];
  todo.forEach((it) => {
    const letters = statedAnswer(it);
    const ids = letters.map((l) => it.options[L.indexOf(l)]).filter(Boolean).map((o) => o.id);
    if (!letters.length || ids.length !== letters.length) { review.push(it); return; }
    it.correctIds = ids;
    if (saveImportItem(it, true)) { it.correctIds = []; review.push(it); return; }
    done++;
  });
  persist();
  im.autoDone = (im.autoDone || 0) + done;
  if (review.length) {
    im.idx = im.items.indexOf(review[0]);
    im.error = '';
    im.autoNote = qLabel(done) + ' auto-confirmed and saved. ' + qLabel(review.length) + ' still ' + (review.length === 1 ? 'needs' : 'need') + ' you: no usable “Correct Answer:” line was found. This is the first of them.';
    render();
  } else {
    im.autoNote = '';
    impFinish();
  }
}

function startExam() {
  const e = ui.exam;
  const pool = db.questions.filter((q) => q.bankId === e.bankId);
  if (!pool.length) return;
  let order = pool.slice();
  if (e.shuffleQ && pool.length > 1) {
    for (let n = 0; n < 6; n++) {
      order = shuffle(pool);
      if (order.map((q) => q.id).join('|') !== lastOrder[e.bankId]) break;
    }
  }
  lastOrder[e.bankId] = order.map((q) => q.id).join('|');
  const count = Math.max(1, Math.min(e.count, pool.length));
  e.items = order.slice(0, count).map((q) => {
    const ids = q.options.map((o) => o.id);
    return { q: JSON.parse(JSON.stringify(q)), order: e.shuffleA ? shuffle(ids) : ids };
  });
  Object.assign(e, { stage: 'run', idx: 0, answers: {}, flags: {}, revealed: {}, elapsed: 0, limit: e.mode === 'exam' ? e.minutes * 60 : 0 });
  render();
  window.scrollTo(0, 0);
}

function submitExam(timeUp) {
  const e = ui.exam;
  if (e.stage !== 'run') return;
  if (!timeUp) {
    const open = e.items.filter((x) => !(e.answers[x.q.id] || []).length).length;
    if (open && !confirm(open + (open === 1 ? ' question is' : ' questions are') + ' not answered. Submit anyway?')) return;
  }
  let score = 0;
  const detail = e.items.map((it) => {
    const sel = e.answers[it.q.id] || [];
    const right = isRight(it.q, sel);
    if (right) score++;
    return {
      text: it.q.text, right: right, answered: sel.length > 0, flagged: !!e.flags[it.q.id], explanation: it.q.explanation || '',
      options: it.order.map((id, i) => {
        const o = it.q.options.find((x) => x.id === id);
        return { letter: L[i], text: o ? o.text : '', correct: it.q.correctIds.indexOf(id) >= 0, chosen: sel.indexOf(id) >= 0 };
      })
    };
  });
  const now = new Date();
  const att = {
    id: uid(), at: now.getTime(), updated: now.getTime(), bankName: bankName(e.bankId), mode: e.mode,
    date: now.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
    score: score, total: e.items.length, seconds: timeUp ? e.limit : e.elapsed, detail: detail,
    config: { bankId: e.bankId, count: e.count, mode: e.mode, shuffleQ: e.shuffleQ, shuffleA: e.shuffleA, minutes: e.minutes }
  };
  db.attempts.unshift(att);
  persist();
  ui.exam = blankExam(att.config);
  ui.screen = 'results'; ui.viewAttempt = att.id; ui.wrongOnly = false;
  ui.toast = timeUp ? 'Time is up. Your examination was submitted automatically.' : ''; ui.toastErr = false;
  render();
  window.scrollTo(0, 0);
}

function exportDb() {
  const blob = new Blob([JSON.stringify({ app: 'ExamForge', exported: new Date().toISOString(), data: db }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'ExamForge-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function importBackup(file) {
  if (!file) return;
  try {
    const j = JSON.parse(await file.text());
    const src = normalize(j && j.data ? j.data : j);
    const beforeN = db.questions.length;
    db = mergeDb(db, src);
    const added = db.questions.length - beforeN;
    persist(); fixBankIds();
    ui.toast = 'Backup imported: ' + qLabel(Math.max(0, added)) + ' added.'; ui.toastErr = false;
  } catch (e) {
    ui.toast = 'That file is not an ExamForge backup.'; ui.toastErr = true;
  }
  render();
}

const curItem = () => ui.imp.items[ui.imp.idx];

let codeInput = '';
const actions = {
  cloudConnect: async () => {
    const f = cloud.form;
    const cm = f.code.trim().match(/(?:sync=)?([A-Za-z0-9_-]{20,})$/);
    if (cm) {
      try { const j = JSON.parse(b64urlDec(cm[1])); f.owner = j.o || ''; f.repo = j.r || ''; f.token = j.t || ''; f.api = j.a || ''; }
      catch (e) { cloud.formError = 'That setup code is not complete. Copy it again and paste the whole code.'; render(); return; }
    }
    const owner = f.owner.trim().replace(/^@/, ''); const repo = f.repo.trim(); const token = f.token.trim();
    if (!owner || !repo || !token) { cloud.formError = 'Fill in the user name, the data repository and the access token.'; render(); return; }
    cloud.cfg = { owner: owner, repo: repo, token: token }; if (f.api) cloud.cfg.api = f.api;
    cloud.busy = true; cloud.formError = ''; render();
    try {
      const info = await ghCheckRepo();
      if (info.private === false && !confirm('The repository “' + repo + '” is PUBLIC, so anyone could read your question bank. Use it anyway?')) throw new Error('Choose a private repository for your data.');
      cloud.busy = false; cloud.state = 'idle'; cloud.last = 0; saveCloudCfg();
      f.token = ''; f.code = '';
      await cloudSync(true);
    } catch (e) {
      cloud.busy = false; cloud.cfg = null;
      cloud.formError = e && e.status ? e.message : (e && /Choose a private/.test(e.message) ? e.message : 'GitHub could not be reached. Check the internet connection and try again.');
    }
    render();
  },
  updCheck: () => checkUpdate(true),
  updNow: () => {
    if (ui.exam.stage === 'run' && !confirm('An examination is in progress and will be lost. Update now?')) return;
    ui.exam.stage = 'setup';
    location.reload();
  },
  cloudNow: () => cloudSync(true),
  cloudCopy: async (d) => {
    try { await navigator.clipboard.writeText(d.id); ui.toast = 'Setup code copied. Keep it private.'; ui.toastErr = false; render(); }
    catch (e) { prompt('Copy this setup code and keep it private:', d.id); }
  },
  cloudQr: () => { cloud.showQr = !cloud.showQr; render(); },
  cloudQrRefresh: () => render(),
  cloudOff: () => {
    if (!confirm('Disconnect cloud sync on this device? Your questions stay on this device and in the cloud.')) return;
    cloud.cfg = null; cloud.state = 'off'; cloud.showQr = false; saveCloudCfg(); render(); setSync();
  },
  unlock: async () => {
    const st = await serverLogin(codeInput);
    if (st === 200) { location.reload(); return; }
    store.loginError = st === 429 ? 'Too many wrong codes. Wait 10 minutes, then try again.' : st === 403 ? 'That code is not correct.' : 'ExamForge on the PC could not be reached.';
    render();
  },
  go: (d) => { ui.screen = d.id; ui.toast = ''; ui.viewAttempt = null; fixBankIds(); render(); window.scrollTo(0, 0); },
  toastOff: () => { ui.toast = ''; render(); },
  exportDb: exportDb,
  openAttempt: (d) => { ui.screen = 'results'; ui.viewAttempt = d.id; ui.wrongOnly = false; ui.toast = ''; render(); window.scrollTo(0, 0); },

  addBank: () => {
    const name = ui.newBank.trim();
    if (!name) return;
    const now = Date.now();
    const b = { id: uid(), name: name, created: now, updated: now };
    db.banks.push(b); persist();
    ui.bankId = b.id; ui.newBank = ''; ui.search = ''; ui.screen = 'banks'; ui.toast = 'Question bank “' + name + '” created.'; ui.toastErr = false;
    fixBankIds(); render();
  },
  openBank: (d) => { ui.bankId = d.id; ui.search = ''; ui.toast = ''; render(); },
  renameBank: () => {
    const b = db.banks.find((x) => x.id === ui.bankId);
    const name = b && prompt('Rename question bank', b.name);
    if (name && name.trim()) { b.name = name.trim(); b.updated = Date.now(); persist(); render(); }
  },
  delBank: () => {
    const n = countIn(ui.bankId);
    if (!confirm('Delete “' + bankName(ui.bankId) + '”' + (n ? ' and its ' + qLabel(n) : '') + '? Past results are kept. This cannot be undone.')) return;
    db.questions.filter((q) => q.bankId === ui.bankId).forEach((q) => tomb(q.id));
    tomb(ui.bankId);
    db.questions = db.questions.filter((q) => q.bankId !== ui.bankId);
    db.banks = db.banks.filter((b) => b.id !== ui.bankId);
    persist(); fixBankIds(); ui.toast = 'Question bank deleted.'; ui.toastErr = false; render();
  },
  newQ: () => { ui.draft = blankDraft(ui.bankId); ui.draftError = ''; ui.toast = ''; ui.screen = 'add'; render(); window.scrollTo(0, 0); },
  goImportBank: () => { ui.imp = blankImport(ui.bankId); ui.toast = ''; ui.screen = 'import'; render(); },
  editQ: (d) => {
    const q = db.questions.find((x) => x.id === d.id);
    if (!q) return;
    ui.draft = { editingId: q.id, bankId: q.bankId, text: q.text, options: q.options.map((o) => ({ id: o.id, text: o.text })), correctIds: q.correctIds.slice(), multi: q.correctIds.length > 1, explanation: q.explanation || '', topic: q.topic || '', difficulty: q.difficulty || 'Medium', reference: q.reference || '', source: q.source || 'manual' };
    ui.draftError = ''; ui.toast = ''; ui.screen = 'add'; render(); window.scrollTo(0, 0);
  },
  delQ: (d) => {
    if (!confirm('Delete this question? This cannot be undone.')) return;
    tomb(d.id);
    db.questions = db.questions.filter((x) => x.id !== d.id); persist();
    ui.toast = 'Question deleted.'; ui.toastErr = false; render();
  },

  dBank: (d) => { ui.draft.bankId = d.id; render(); },
  dMark: (d) => {
    const dr = ui.draft;
    if (dr.multi) dr.correctIds = dr.correctIds.indexOf(d.id) >= 0 ? dr.correctIds.filter((x) => x !== d.id) : dr.correctIds.concat([d.id]);
    else dr.correctIds = [d.id];
    ui.draftError = ''; render();
  },
  dRemove: (d) => { ui.draft.options = ui.draft.options.filter((o) => o.id !== d.id); ui.draft.correctIds = ui.draft.correctIds.filter((x) => x !== d.id); render(); },
  dAddOpt: () => { ui.draft.options.push({ id: uid(), text: '' }); render(); const all = document.querySelectorAll('[data-in=dOpt]'); if (all.length) all[all.length - 1].focus(); },
  dMulti: () => { const dr = ui.draft; dr.multi = !dr.multi; if (!dr.multi) dr.correctIds = dr.correctIds.slice(0, 1); render(); },
  dDiff: (d) => { ui.draft.difficulty = d.id; render(); },
  dCancel: () => { ui.screen = 'banks'; ui.draftError = ''; ui.toast = ''; render(); },
  dSave: () => saveDraft(false),
  dSaveNext: () => saveDraft(true),

  iBank: (d) => { ui.imp.bankId = d.id; render(); },
  iTab: (d) => { ui.imp.tab = d.id; ui.imp.error = ''; render(); },
  iExample: () => { if (ui.imp.paste.trim() && !confirm('Replace your text with the example?')) return; ui.imp.paste = EXAMPLE_TEXT; render(); },
  iParse: () => {
    const im = ui.imp;
    if (!im.bankId) { im.error = 'Create a question bank first, then import into it.'; render(); return; }
    const items = parseLines(im.paste.split(/\r?\n/).map((t) => ({ text: t, page: 0 })));
    if (!items.length) { im.error = 'No numbered questions found. Expected lines such as “1. Question” followed by “A. Choice”.'; render(); return; }
    Object.assign(im, { stage: 'review', items: items, idx: 0, fileName: 'Pasted text', unit: '', kind: 'paste', error: '', raw: null, autoNote: '' });
    window.scrollTo(0, 0);
    render();
  },
  iMark: (d) => { const it = curItem(); it.correctIds = it.correctIds.indexOf(d.id) >= 0 ? it.correctIds.filter((x) => x !== d.id) : it.correctIds.concat([d.id]); ui.imp.error = ''; render(); },
  iRemove: (d) => { const it = curItem(); it.options = it.options.filter((o) => o.id !== d.id); it.correctIds = it.correctIds.filter((x) => x !== d.id); render(); },
  iPrev: () => { ui.imp.idx = Math.max(0, ui.imp.idx - 1); ui.imp.error = ''; ui.imp.autoNote = ''; render(); },
  iAuto: impAutoConfirm,
  iSkip: () => { const it = curItem(); if (it.status !== 'confirmed') it.status = 'skipped'; impAdvance(); },
  iConfirm: impConfirm,
  iFinish: impFinish,
  iViewBank: () => { ui.bankId = ui.imp.bankId; ui.search = ''; ui.imp = blankImport(ui.bankId); ui.screen = 'banks'; render(); },
  iReset: () => { ui.imp = blankImport(ui.imp.bankId); render(); },

  eBank: (d) => { ui.exam.bankId = d.id; render(); },
  eMode: (d) => { ui.exam.mode = d.id; render(); },
  eCountDown: () => { const n = countIn(ui.exam.bankId); ui.exam.count = Math.max(1, Math.min(ui.exam.count, n) - 1); render(); },
  eCountUp: () => { const n = countIn(ui.exam.bankId); ui.exam.count = Math.min(Math.max(n, 1), Math.min(ui.exam.count, n) + 1); render(); },
  eMinDown: () => { const m = ui.exam.minutes; ui.exam.minutes = Math.max(1, m - (m > 10 ? 5 : 1)); render(); },
  eMinUp: () => { const m = ui.exam.minutes; ui.exam.minutes = Math.min(300, m + (m >= 10 ? 5 : 1)); render(); },
  eNumDone: (d, el) => {
    /* typed value: tidy it in place without redrawing, so a tap on Start is not lost */
    const e = ui.exam;
    if (d.in === 'eCount') { const n = countIn(e.bankId); e.count = Math.max(1, Math.min(e.count || 1, Math.max(n, 1))); if (el) el.value = n ? e.count : 0; }
    else { e.minutes = Math.max(1, Math.min(e.minutes || 1, 300)); if (el) el.value = e.minutes; }
    if (el && d.viaEnter) el.blur();
  },
  eShufQ: () => { ui.exam.shuffleQ = !ui.exam.shuffleQ; render(); },
  eShufA: () => { ui.exam.shuffleA = !ui.exam.shuffleA; render(); },
  eStart: startExam,
  ePick: (d) => {
    const e = ui.exam; const q = e.items[e.idx].q;
    if (e.revealed[q.id]) return;
    const cur = e.answers[q.id] || [];
    e.answers[q.id] = q.correctIds.length > 1 ? (cur.indexOf(d.id) >= 0 ? cur.filter((x) => x !== d.id) : cur.concat([d.id])) : [d.id];
    render();
  },
  eReveal: () => { const e = ui.exam; e.revealed[e.items[e.idx].q.id] = true; render(); },
  ePrev: () => { ui.exam.idx = Math.max(0, ui.exam.idx - 1); render(); },
  eNext: () => { const e = ui.exam; if (e.idx === e.items.length - 1) submitExam(false); else { e.idx++; render(); } },
  eJump: (d) => { ui.exam.idx = +d.id; render(); },
  eFlag: () => { const e = ui.exam; const id = e.items[e.idx].q.id; e.flags[id] = !e.flags[id]; render(); },
  eSubmit: () => submitExam(false),
  eQuit: () => { if (confirm('Quit this examination? It will not be saved.')) { ui.exam = blankExam({ bankId: ui.exam.bankId, count: ui.exam.count, mode: ui.exam.mode, shuffleQ: ui.exam.shuffleQ, shuffleA: ui.exam.shuffleA, minutes: ui.exam.minutes }); render(); } },

  rBack: () => { ui.viewAttempt = null; render(); },
  rReset: () => {
    const n = db.attempts.length;
    if (!n || !confirm('Delete all ' + n + (n === 1 ? ' attempt' : ' attempts') + ' from Results & History on every synced device? Your question banks are not affected. This cannot be undone.')) return;
    db.attempts.forEach((a) => tomb(a.id));
    db.attempts = [];
    persist();
    ui.viewAttempt = null; ui.toast = 'Results and history have been reset.'; ui.toastErr = false;
    render();
  },
  rWrong: () => { ui.wrongOnly = !ui.wrongOnly; render(); },
  rDelete: () => { if (!confirm('Delete this attempt from your history?')) return; tomb(ui.viewAttempt); db.attempts = db.attempts.filter((a) => a.id !== ui.viewAttempt); persist(); ui.viewAttempt = null; render(); },
  rRetake: () => { const att = db.attempts.find((a) => a.id === ui.viewAttempt); if (!att) return; ui.exam = blankExam(att.config); ui.viewAttempt = null; ui.screen = 'exam'; fixBankIds(); render(); }
};

const inputs = {
  eCount: (v) => { const n = parseInt(String(v).replace(/\D/g, ''), 10); if (n > 0) ui.exam.count = n; },
  eMin: (v) => { const n = parseInt(String(v).replace(/\D/g, ''), 10); if (n > 0) ui.exam.minutes = n; },
  code: (v) => { codeInput = v; },
  ghOwner: (v) => { cloud.form.owner = v; },
  ghRepo: (v) => { cloud.form.repo = v; },
  ghToken: (v) => { cloud.form.token = v; },
  ghApp: (v) => { cloud.form.app = v; },
  ghCode: (v) => { cloud.form.code = v; },
  newBank: (v) => { ui.newBank = v; },
  search: (v) => { ui.search = v; const el = $('#rows'); if (el) el.innerHTML = rowsHtml(); },
  dText: (v) => { ui.draft.text = v; },
  dExpl: (v) => { ui.draft.explanation = v; },
  dTopic: (v) => { ui.draft.topic = v; },
  dRef: (v) => { ui.draft.reference = v; },
  dOpt: (v, d) => { const o = ui.draft.options.find((x) => x.id === d.id); if (o) o.text = v; },
  iPaste: (v) => { ui.imp.paste = v; updatePreviewSoon(); },
  iText: (v) => { curItem().text = v; },
  iExpl: (v) => { curItem().explanation = v; },
  iOpt: (v, d) => { const o = curItem().options.find((x) => x.id === d.id); if (o) o.text = v; }
};

function wire() {
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (el && actions[el.dataset.act]) actions[el.dataset.act](el.dataset, el);
  });
  document.addEventListener('input', (ev) => {
    const el = ev.target;
    if (el.dataset && el.dataset.in && inputs[el.dataset.in]) inputs[el.dataset.in](el.value, el.dataset);
  });
  document.addEventListener('keydown', (ev) => {
    const el = ev.target;
    if (ev.key === 'Enter' && el.dataset && el.dataset.enter && actions[el.dataset.enter]) { ev.preventDefault(); actions[el.dataset.enter](Object.assign({ viaEnter: '1' }, el.dataset), el); }
  });
  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.dataset && el.dataset.change && actions[el.dataset.change]) { actions[el.dataset.change](el.dataset, el); return; }
    if (!el.dataset || !el.dataset.file) return;
    const f = el.files && el.files[0];
    if (el.dataset.file === 'q') importFile(f); else importBackup(f);
    el.value = '';
  });
  /* Tapping a number field selects the whole number, so the next key replaces it. */
  const selectAll = (el) => { try { el.select(); } catch (e) { /* not selectable */ } };
  document.addEventListener('focusin', (ev) => { const el = ev.target; if (el.dataset && el.dataset.select && el.select) { el.dataset.armed = '1'; selectAll(el); } });
  document.addEventListener('click', (ev) => { const el = ev.target; if (el.dataset && el.dataset.armed) { delete el.dataset.armed; selectAll(el); } });
  document.addEventListener('dragover', (ev) => { const z = ev.target.closest && ev.target.closest('#drop'); if (z) { ev.preventDefault(); z.classList.add('over'); } });
  document.addEventListener('dragleave', (ev) => { const z = ev.target.closest && ev.target.closest('#drop'); if (z) z.classList.remove('over'); });
  document.addEventListener('drop', (ev) => {
    const z = ev.target.closest && ev.target.closest('#drop');
    if (!z) return;
    ev.preventDefault();
    const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (f) importFile(f);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshFromServer(); });
  window.addEventListener('beforeunload', (ev) => { if (ui.exam.stage === 'run') { ev.preventDefault(); ev.returnValue = ''; } });
  setInterval(async () => {
    const info = store.info;
    if (store.mode !== 'server' || store.locked || !info || !info.local || !info.tunnel || !info.tunnel.enabled || ui.screen !== 'dash') return;
    const before = JSON.stringify(info.tunnel);
    await fetchInfo();
    if (ui.screen === 'dash' && JSON.stringify(store.info.tunnel) !== before) render();
  }, 4000);
  setInterval(() => {
    const e = ui.exam;
    if (e.stage !== 'run') return;
    e.elapsed++;
    if (e.limit && e.elapsed >= e.limit) { submitExam(true); return; }
    const el = $('#timer');
    if (el) { el.textContent = fmt(e.limit ? e.limit - e.elapsed : e.elapsed); el.classList.toggle('low', !!e.limit && e.limit - e.elapsed <= 60); }
  }, 1000);
}

if (typeof document !== 'undefined') {
  loadCloudCfg();
  const fromQr = takeSyncFromHash();
  loadDb().then((d) => {
    db = d; fixBankIds(); wire(); render(); setSync(true);
    if (fromQr) { ui.toast = 'This phone is now connected to your cloud sync.'; ui.toastErr = false; render(); }
    if (cloud.cfg && !store.locked) cloudSync(false);
    try {
      const seen = localStorage.getItem('examforge.version');
      if (seen && seen !== VERSION && cmpVer(VERSION, seen) > 0) { ui.toast = 'ExamForge was updated to v' + VERSION + '.'; ui.toastErr = false; render(); }
      localStorage.setItem('examforge.version', VERSION);
    } catch (e) { /* storage blocked */ }
    setTimeout(() => checkUpdate(false), 3000);
    setInterval(() => checkUpdate(false), 30 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - upd.checked > 10 * 60 * 1000) checkUpdate(false); });
    window.addEventListener('online', () => { setSync(); cloudSync(false); });
    window.addEventListener('offline', () => setSync());
    document.addEventListener('visibilitychange', () => { if (!document.hidden && cloud.cfg && Date.now() - cloud.last > 60000) cloudSync(false); });
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
if (typeof module !== 'undefined') module.exports = { letterList: letterList, parseCsv: parseCsv, rowsToItems: rowsToItems, statedAnswer: statedAnswer, parseLines: parseLines, itemsToLines: itemsToLines, mergeDb: mergeDb, cmpVer: cmpVer };
