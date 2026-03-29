// ============================================================
// Row Counter – Application Logic
// ============================================================
//
// SUPABASE SETUP – run this SQL once in your Supabase dashboard:
//
//   create table if not exists projects (
//     id          uuid primary key default gen_random_uuid(),
//     name        text not null,
//     mailles     integer not null default 0,
//     rangs       integer not null default 0,
//     created_at  timestamptz default now(),
//     updated_at  timestamptz default now()
//   );
//
//   alter table projects enable row level security;
//
//   -- Allow anonymous read/write (public counter app):
//   create policy "public_all" on projects
//     for all using (true) with check (true);
//
// ============================================================

const SUPABASE_URL = 'https://dkxcmiculogobzvsstak.supabase.co';
const SUPABASE_KEY = 'sb_publishable__P3uuFuyi0Gul7XmwMI2ng_yh0xOt3n';
const LS_KEY       = 'row_counter_v2';

// ── Supabase init ────────────────────────────────────────────
let db = null;
try {
  db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
} catch (e) {
  console.warn('[RC] Supabase unavailable – localStorage only', e);
}

// ── App state ────────────────────────────────────────────────
const state = {
  projects:        [],
  currentId:       null,
  notifEnabled:    false,
  saveTimer:       null,
};

// ── IndexedDB (shared with Service Worker) ───────────────────
const IDB_NAME  = 'rowcounter-db';
const IDB_VER   = 1;

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VER);
    req.onupgradeneeded = (e) =>
      e.target.result.createObjectStore('projects', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

async function idbPutProject(project) {
  try {
    const db2 = await idbOpen();
    await new Promise((res, rej) => {
      const req = db2.transaction('projects', 'readwrite')
                     .objectStore('projects').put(project);
      req.onsuccess = res; req.onerror = () => rej(req.error);
    });
  } catch (e) { /* SW will fall back gracefully */ }
}

async function idbGetAll() {
  try {
    const db2 = await idbOpen();
    return new Promise((res, rej) => {
      const req = db2.transaction('projects').objectStore('projects').getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror   = () => rej(req.error);
    });
  } catch (_) { return []; }
}

async function idbDeleteProject(id) {
  try {
    const db2 = await idbOpen();
    await new Promise((res, rej) => {
      const req = db2.transaction('projects', 'readwrite')
                     .objectStore('projects').delete(id);
      req.onsuccess = res; req.onerror = () => rej(req.error);
    });
  } catch (_) {}
}

// ── localStorage helpers ─────────────────────────────────────
function lsSave() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(state.projects)); } catch (_) {}
}

function lsLoad() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) { return []; }
}

// ── Supabase helpers ─────────────────────────────────────────
async function sbFetchAll() {
  if (!db) return null;
  try {
    const { data, error } = await db
      .from('projects').select('*').order('created_at', { ascending: true });
    if (error) throw error;
    return data;
  } catch (e) { console.warn('[RC] sbFetchAll:', e.message); return null; }
}

async function sbUpsert(project) {
  if (!db) return;
  try {
    const { error } = await db.from('projects').upsert({
      id:         project.id,
      name:       project.name,
      mailles:    project.mailles,
      rangs:      project.rangs,
      updated_at: new Date().toISOString()
    });
    if (error) throw error;
  } catch (e) { console.warn('[RC] sbUpsert:', e.message); }
}

async function sbDelete(id) {
  if (!db) return;
  try {
    const { error } = await db.from('projects').delete().eq('id', id);
    if (error) throw error;
  } catch (e) { console.warn('[RC] sbDelete:', e.message); }
}

// ── UUID ─────────────────────────────────────────────────────
function uuid() {
  return ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c =>
    (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
  );
}

// ── Escape HTML ──────────────────────────────────────────────
function esc(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

// ── Vibrate ──────────────────────────────────────────────────
function vibrate(ms = 10) {
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch (_) {}
}

// ── Sync status ──────────────────────────────────────────────
function setSyncStatus(msg, id = 'sync-bar-counter') {
  const el = document.getElementById(id);
  if (el) el.textContent = msg;
  const el2 = document.getElementById('sync-bar-projects');
  if (el2) el2.textContent = msg;
}

// ── Init ─────────────────────────────────────────────────────
async function init() {
  // 1. Load from localStorage (instant)
  state.projects = lsLoad();

  // 2. Try IndexedDB (may have fresher data from SW counter actions)
  const idbProjects = await idbGetAll();
  if (idbProjects.length > 0) {
    mergeProjects(idbProjects);
    lsSave();
  }

  renderProjectsScreen();

  // 3. Register service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js')
      .then(r => console.log('[RC] SW registered:', r.scope))
      .catch(e => console.warn('[RC] SW failed:', e));

    // Listen for messages from SW (counter updates from notification actions)
    navigator.serviceWorker.addEventListener('message', onSwMessage);
  }

  // 4. Sync with Supabase
  if (navigator.onLine) await syncFromSupabase();

  // 5. Network listeners
  window.addEventListener('online',  () => { syncFromSupabase(); });
  window.addEventListener('offline', () => setSyncStatus('Hors ligne'));

  // 6. Keyboard shortcut for project creation modal
  document.getElementById('input-project-name').addEventListener('keydown', e => {
    if (e.key === 'Enter') createProject();
  });

  document.getElementById('btn-add-project').addEventListener('click', showAddProjectModal);
}

function mergeProjects(incoming) {
  const map = new Map(state.projects.map(p => [p.id, p]));
  for (const p of incoming) {
    const local = map.get(p.id);
    if (!local || new Date(p.updated_at) > new Date(local.updated_at || 0)) {
      map.set(p.id, p);
    }
  }
  state.projects = [...map.values()].sort((a,b) =>
    new Date(a.created_at) - new Date(b.created_at));
}

async function syncFromSupabase() {
  setSyncStatus('Synchronisation…');
  const remote = await sbFetchAll();
  if (remote === null) { setSyncStatus(navigator.onLine ? 'Erreur sync' : 'Hors ligne'); return; }

  // Push local-only projects to Supabase
  const remoteIds = new Set(remote.map(p => p.id));
  const localOnly = state.projects.filter(p => !remoteIds.has(p.id));
  for (const p of localOnly) await sbUpsert(p);

  mergeProjects(remote);
  lsSave();
  renderProjectsScreen();
  if (state.currentId) {
    const p = currentProject();
    if (p) updateDisplay(p);
  }
  setSyncStatus('Synchronisé ✓');
  setTimeout(() => setSyncStatus(''), 2500);
}

// Message from SW: counter updated from notification action
function onSwMessage(event) {
  const { type, project } = event.data || {};
  if (type !== 'counter-update' || !project) return;

  const idx = state.projects.findIndex(p => p.id === project.id);
  if (idx === -1) return;
  state.projects[idx] = project;
  lsSave();

  if (state.currentId === project.id) {
    updateDisplay(project);
    ['mailles','rangs'].forEach(t => bumpValue(t));
  }
  renderProjectsScreen();
  scheduleSave(project);
}

// ── Project helpers ──────────────────────────────────────────
function currentProject() {
  return state.projects.find(p => p.id === state.currentId) || null;
}

function openProject(id) {
  state.currentId = id;
  const p = currentProject();
  if (!p) return;
  document.getElementById('current-project-name').textContent = p.name;
  updateDisplay(p);
  document.getElementById('screen-projects').classList.remove('active');
  document.getElementById('screen-counter').classList.add('active');
}

function showProjectsScreen() {
  document.getElementById('screen-counter').classList.remove('active');
  document.getElementById('screen-projects').classList.add('active');
  state.currentId = null;
}

// ── Render project list ──────────────────────────────────────
function renderProjectsScreen() {
  const list      = document.getElementById('projects-list');
  const emptyEl   = document.getElementById('empty-state');

  if (state.projects.length === 0) {
    list.innerHTML = '';
    emptyEl.classList.add('visible');
    return;
  }
  emptyEl.classList.remove('visible');

  list.innerHTML = state.projects.map(p => `
    <div class="project-item" onclick="openProject('${p.id}')">
      <span class="project-emoji">🧶</span>
      <div class="project-info">
        <div class="project-name">${esc(p.name)}</div>
        <div class="project-stats">Mailles : ${p.mailles} &nbsp;•&nbsp; Rangs : ${p.rangs}</div>
      </div>
      <button class="project-delete"
              onclick="event.stopPropagation(); confirmDeleteProject('${p.id}', '${esc(p.name).replace(/'/g,"&#39;")}')"
              aria-label="Supprimer ${esc(p.name)}">🗑️</button>
    </div>
  `).join('');
}

// ── Create / delete project ──────────────────────────────────
async function createProject() {
  const input = document.getElementById('input-project-name');
  const name  = input.value.trim();
  if (!name) { input.focus(); return; }

  const project = {
    id:         uuid(),
    name,
    mailles:    0,
    rangs:      0,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  state.projects.push(project);
  lsSave();
  await idbPutProject(project);
  hideAddProjectModal();
  renderProjectsScreen();
  sbUpsert(project);
  showToast(`"${name}" créé !`);
  openProject(project.id);
}

let _pendingDeleteId = null;

function confirmDeleteProject(id, name) {
  _pendingDeleteId = id;
  document.getElementById('confirm-text').textContent = `Supprimer "${name}" ?`;
  document.getElementById('btn-confirm-ok').onclick = () => { hideConfirmModal(); deleteProject(id); };
  document.getElementById('modal-confirm').classList.add('open');
}

function hideConfirmModal() {
  document.getElementById('modal-confirm').classList.remove('open');
}

async function deleteProject(id) {
  state.projects = state.projects.filter(p => p.id !== id);
  lsSave();
  await idbDeleteProject(id);
  renderProjectsScreen();
  sbDelete(id);
  showToast('Projet supprimé');
}

// ── Counter actions ──────────────────────────────────────────
const STEP = { mailles: 10, rangs: 1 };

function increment(type) {
  const p = currentProject();
  if (!p) return;
  p[type] += STEP[type] ?? 1;
  p.updated_at = new Date().toISOString();
  lsSave();
  idbPutProject(p);
  updateDisplay(p);
  bumpValue(type);
  vibrate(12);
  renderProjectsScreen();
  scheduleSave(p);
  refreshNotif(p);
}

function decrement(type) {
  const p = currentProject();
  if (!p) return;
  if (p[type] <= 0) { vibrate([8, 8]); return; }
  p[type] = Math.max(0, p[type] - (STEP[type] ?? 1));
  p.updated_at = new Date().toISOString();
  lsSave();
  idbPutProject(p);
  updateDisplay(p);
  vibrate(8);
  renderProjectsScreen();
  scheduleSave(p);
  refreshNotif(p);
}

function resetCounter(type) {
  const p = currentProject();
  if (!p || p[type] === 0) return;
  const label = type === 'mailles' ? 'mailles' : 'rangs';

  _pendingDeleteId = null;
  document.getElementById('confirm-text').textContent = `Remettre les ${label} à zéro ?`;
  document.getElementById('btn-confirm-ok').onclick = () => {
    hideConfirmModal();
    p[type] = 0;
    p.updated_at = new Date().toISOString();
    lsSave();
    idbPutProject(p);
    updateDisplay(p);
    vibrate([15, 10, 15]);
    renderProjectsScreen();
    scheduleSave(p);
    refreshNotif(p);
  };
  document.getElementById('modal-confirm').classList.add('open');
}

function scheduleSave(project) {
  if (state.saveTimer) clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => sbUpsert(project), 1800);
}

// ── Display ──────────────────────────────────────────────────
function updateDisplay(p) {
  document.getElementById('val-mailles').textContent = p.mailles;
  document.getElementById('val-rangs').textContent   = p.rangs;
}

function bumpValue(type) {
  const el = document.getElementById(`val-${type}`);
  el.classList.remove('bump');
  void el.offsetWidth;   // reflow
  el.classList.add('bump');
  setTimeout(() => el.classList.remove('bump'), 220);
}

// ── Modal: add project ───────────────────────────────────────
function showAddProjectModal() {
  document.getElementById('modal-project').classList.add('open');
  setTimeout(() => document.getElementById('input-project-name').focus(), 80);
}

function hideAddProjectModal() {
  document.getElementById('modal-project').classList.remove('open');
  document.getElementById('input-project-name').value = '';
}

// ── Toast ────────────────────────────────────────────────────
let _toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  if (_toastTimer) clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

// ── Notifications ────────────────────────────────────────────
async function toggleNotifications() {
  if (!('Notification' in window)) {
    showToast('Notifications non supportées ici');
    return;
  }

  if (state.notifEnabled) {
    state.notifEnabled = false;
    document.getElementById('btn-notif').classList.remove('active');
    // Close persistent notification
    try {
      const reg = await navigator.serviceWorker.ready;
      const notifs = await reg.getNotifications({ tag: 'row-counter-persistent' });
      notifs.forEach(n => n.close());
    } catch (_) {}
    showToast('Notifications désactivées');
    return;
  }

  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    showToast('Permission refusée – vérifiez les réglages');
    return;
  }

  state.notifEnabled = true;
  document.getElementById('btn-notif').classList.add('active');
  showToast('Notifications activées !');

  const p = currentProject();
  if (p) await showPersistentNotif(p);
}

async function showPersistentNotif(project) {
  if (!state.notifEnabled || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(`🧶 ${project.name}`, {
      body:             `Mailles : ${project.mailles}   •   Rangs : ${project.rangs}`,
      icon:             './icons/icon-192.svg',
      badge:            './icons/icon-192.svg',
      tag:              'row-counter-persistent',
      renotify:         false,
      requireInteraction: true,
      silent:           true,
      // Action buttons – supported on Android Chrome; ignored on iOS
      actions: [
        { action: 'add-maille', title: '＋ Maille' },
        { action: 'add-rang',   title: '＋ Rang'   }
      ],
      data: { projectId: project.id }
    });
  } catch (e) {
    // Fallback: basic Notification API
    try {
      new Notification(`🧶 ${project.name}`, {
        body: `Mailles : ${project.mailles}   •   Rangs : ${project.rangs}`,
        icon: './icons/icon-192.svg',
        tag:  'row-counter-persistent',
        requireInteraction: true
      });
    } catch (_) {}
  }
}

function refreshNotif(project) {
  if (state.notifEnabled) showPersistentNotif(project);
}

// ── Screen Wake Lock ─────────────────────────────────────────
let _wakeLock = null;

async function requestWakeLock() {
  try {
    _wakeLock = await navigator.wakeLock.request('screen');
  } catch (_) { /* non supporté ou refusé – silencieux */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') requestWakeLock();
});

// ── Bootstrap ────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  init();
  requestWakeLock();
});
