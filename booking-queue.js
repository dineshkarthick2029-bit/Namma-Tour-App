// Namma Tour — booking-queue.js
// Offline queue for booking REQUESTS (no payment data is stored or sent).
// Flow: save to IndexedDB as "pending" -> when online, write to Firestore
// collection `bookingRequests` using the request id as the document id,
// so a retry can never create a duplicate. Loads AFTER app.js.

const BQ_DB = 'namma-booking-queue';
const BQ_STORE = 'requests';
let bqSyncing = false;

function bqOpen() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(BQ_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(BQ_STORE, { keyPath: 'requestId' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function bqPut(item) {
  const db = await bqOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BQ_STORE, 'readwrite');
    tx.objectStore(BQ_STORE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function bqDelete(id) {
  const db = await bqOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BQ_STORE, 'readwrite');
    tx.objectStore(BQ_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function bqAll() {
  const db = await bqOpen();
  return new Promise((resolve, reject) => {
    const r = db.transaction(BQ_STORE).objectStore(BQ_STORE).getAll();
    r.onsuccess = () => resolve((r.result || []).sort((a, b) => b.createdAt - a.createdAt));
    r.onerror = () => reject(r.error);
  });
}

function bqId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'bk-' + Date.now() + '-' + Math.random().toString(16).slice(2);
}

// ---------- Save a request (always queued first, then synced if online) ----------
async function saveBookingRequest() {
  const ta = getLang() === 'ta';
  const place = document.getElementById('bkPlace').value.trim();
  const vendor = document.getElementById('bkVendor').value.trim();
  const date = document.getElementById('bkDate').value;
  const guests = Math.max(1, Math.min(50, Number(document.getElementById('bkGuests').value) || 1));
  const notes = document.getElementById('bkNotes').value.trim();

  if (!place || !date) {
    toast(ta ? 'இடம் மற்றும் தேதியை உள்ளிடவும்' : 'Enter a place and a date', 'warn');
    return;
  }

  const item = {
    requestId: bqId(),
    place: place.slice(0, 150),
    vendor: vendor.slice(0, 100),
    date,
    guests,
    notes: notes.slice(0, 500),
    deviceId: typeof getDeviceId === 'function' ? getDeviceId() : '',
    createdAt: Date.now(),
    status: 'pending'
  };

  try {
    await bqPut(item);
  } catch (e) {
    toast(ta ? 'சேமிக்க முடியவில்லை' : 'Could not save on this device', 'error');
    return;
  }

  ['bkPlace', 'bkVendor', 'bkNotes'].forEach(id => { document.getElementById(id).value = ''; });
  toast(navigator.onLine
    ? (ta ? 'கோரிக்கை சேமிக்கப்பட்டது' : 'Request saved')
    : (ta ? 'ஆஃப்லைனில் சேமிக்கப்பட்டது — இணையம் வந்ததும் அனுப்பப்படும்' : 'Saved offline — will send when you are online'),
    'success');
  await renderBookingList();
  syncBookingQueue();
}

// ---------- Sync pending requests to Firestore ----------
async function syncBookingQueue() {
  if (bqSyncing || !navigator.onLine) return;
  if (typeof cloudConfigured !== 'function' || !cloudConfigured()) return;
  bqSyncing = true;
  try {
    const items = (await bqAll()).filter(i => i.status === 'pending');
    for (const item of items) {
      try {
        const payload = {
          requestId: item.requestId, place: item.place, vendor: item.vendor,
          date: item.date, guests: item.guests, notes: item.notes,
          deviceId: item.deviceId, createdAt: item.createdAt
        };
        // Same id every retry -> never a duplicate document.
        await firebaseDb.collection('bookingRequests').doc(item.requestId).set(payload);
        item.status = 'sent';
        item.sentAt = Date.now();
        await bqPut(item);
      } catch (e) {
        console.warn('Booking sync failed, will retry:', item.requestId, e);
      }
    }
  } finally {
    bqSyncing = false;
    renderBookingList();
  }
}

// ---------- UI ----------
async function renderBookingList() {
  const box = document.getElementById('bkList');
  if (!box) return;
  const ta = getLang() === 'ta';
  let items = [];
  try { items = await bqAll(); } catch (e) { /* storage blocked */ }

  if (!items.length) {
    box.innerHTML = '<p class="tinyNote">' + (ta ? 'கோரிக்கைகள் இல்லை' : 'No booking requests yet.') + '</p>';
    return;
  }
  box.innerHTML = items.slice(0, 30).map(i => {
    const pending = i.status === 'pending';
    const badge = pending
      ? '⏳ ' + (ta ? 'நிலுவையில்' : 'Pending')
      : '✅ ' + (ta ? 'அனுப்பப்பட்டது' : 'Sent');
    return '<div class="card">' +
      '<b>' + escapeHtml(i.place) + '</b> — ' + escapeHtml(i.date) +
      '<div class="tinyNote">' + (i.vendor ? escapeHtml(i.vendor) + ' · ' : '') +
      i.guests + ' ' + (ta ? 'பேர்' : 'guest(s)') + ' · ' + badge + '</div>' +
      (i.notes ? '<div class="tinyNote">' + escapeHtml(i.notes) + '</div>' : '') +
      (pending ? '<button class="bkCancel" data-id="' + escapeHtml(i.requestId) + '">' +
        (ta ? 'நீக்கு' : 'Cancel') + '</button>' : '') +
      '</div>';
  }).join('');
  box.querySelectorAll('.bkCancel').forEach(b => b.addEventListener('click', async () => {
    await bqDelete(b.dataset.id);
    renderBookingList();
  }));
}

document.getElementById('bkSaveBtn')?.addEventListener('click', saveBookingRequest);
document.getElementById('bkRetryBtn')?.addEventListener('click', () => {
  if (!navigator.onLine) { toast(getLang() === 'ta' ? 'இணையம் இல்லை' : 'You are offline', 'warn'); return; }
  syncBookingQueue();
});
document.querySelector('.segBtn[data-tab="book"]')?.addEventListener('click', renderBookingList);
window.addEventListener('online', syncBookingQueue);
window.addEventListener('load', () => { renderBookingList(); syncBookingQueue(); });
