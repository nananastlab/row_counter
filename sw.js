// ============================================================
// Row Counter – Service Worker
// Cache-first strategy + notification action handling
// IndexedDB shared with main thread for lock-screen counter
// ============================================================

const CACHE_NAME = 'row-counter-v1';
const OFFLINE_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './icons/icon-192.svg',
  './icons/icon-512.svg',
  './icons/icon-maskable.svg'
];

// ── IndexedDB helpers (accessible from SW context) ───────────

const IDB_NAME = 'rowcounter-db';
const IDB_VER  = 1;

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = self.indexedDB.open(IDB_NAME, IDB_VER);
    req.onupgradeneeded = (e) => {
      e.target.result.createObjectStore('projects', { keyPath: 'id' });
    };
    req.onsuccess  = () => resolve(req.result);
    req.onerror    = ()  => reject(req.error);
  });
}

async function idbGet(id) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const req = db.transaction('projects').objectStore('projects').get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

async function idbPut(project) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const req = db.transaction('projects', 'readwrite').objectStore('projects').put(project);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}

// ── Install ──────────────────────────────────────────────────

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(OFFLINE_ASSETS.map((url) => cache.add(url).catch(() => {})))
    ).then(() => self.skipWaiting())
  );
});

// ── Activate ─────────────────────────────────────────────────

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// ── Fetch ─────────────────────────────────────────────────────
// Supabase API calls: network-only (no caching)
// Everything else: cache-first, network fallback

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  if (event.request.url.includes('supabase.co') ||
      event.request.url.includes('fonts.googleapis.com') ||
      event.request.url.includes('fonts.gstatic.com') ||
      event.request.url.includes('jsdelivr.net')) {
    event.respondWith(
      fetch(event.request).catch(() =>
        caches.match(event.request).then((cached) => cached || new Response('', { status: 503 }))
      ).then((response) => {
        if (response && response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone)).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok) {
          caches.open(CACHE_NAME).then((c) => c.put(event.request, response.clone())).catch(() => {});
        }
        return response;
      });
    })
  );
});

// ── Notification click ────────────────────────────────────────

self.addEventListener('notificationclick', (event) => {
  const { action } = event;
  const data = event.notification.data || {};
  event.notification.close();

  if (action === 'add-maille' || action === 'add-rang') {
    // Handle counter increment — update IndexedDB, refresh notification
    event.waitUntil(
      (async () => {
        try {
          const project = await idbGet(data.projectId);
          if (!project) return;

          if (action === 'add-maille') project.mailles += 10;
          else                         project.rangs++;
          project.updated_at = new Date().toISOString();

          await idbPut(project);

          // Refresh the persistent notification with new values
          await self.registration.showNotification(`🧶 ${project.name}`, {
            body: `Mailles : ${project.mailles}   •   Rangs : ${project.rangs}`,
            icon: './icons/icon-192.svg',
            badge: './icons/icon-192.svg',
            tag: 'row-counter-persistent',
            renotify: false,
            requireInteraction: true,
            silent: true,
            actions: [
              { action: 'add-maille', title: '+Maille' },
              { action: 'add-rang',   title: '+Rang'   }
            ],
            data: { projectId: project.id }
          });

          // Notify open clients to update their UI
          const clients = await self.clients.matchAll({ type: 'window' });
          clients.forEach((client) =>
            client.postMessage({ type: 'counter-update', project })
          );
        } catch (err) {
          console.error('[SW] notificationclick error:', err);
        }
      })()
    );
  } else {
    // Tap on notification body → focus or open the app
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        .then((clients) => {
          const focused = clients.find((c) => c.focused);
          if (focused) return focused.focus();
          if (clients.length > 0) return clients[0].focus();
          return self.clients.openWindow('./');
        })
    );
  }
});

// ── Push (for future server-sent push support) ────────────────

self.addEventListener('push', (event) => {
  if (!event.data) return;
  try {
    const payload = event.data.json();
    event.waitUntil(
      self.registration.showNotification(payload.title || 'Row Counter', {
        body: payload.body || '',
        icon: './icons/icon-192.svg',
        tag: 'row-counter-push'
      })
    );
  } catch (_) {}
});
