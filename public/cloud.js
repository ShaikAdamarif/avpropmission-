// Self-hosted sync shim — talks to the bundled Node + SQLite server.
// All keys starting with "av_" are shared across every device in real time,
// EXCEPT av_session which is per-device (so each browser keeps its own login).
const SHARED_PREFIX = 'av_';
const LOCAL_ONLY = new Set(['av_session']);
const isShared = (k) => typeof k === 'string' && k.startsWith(SHARED_PREFIX) && !LOCAL_ONLY.has(k);

// Patch storage FIRST so app.js sees the patched versions, but use `suppress`
// to keep hydrate() and SSE updates from echoing back to the server.
const origSet = Storage.prototype.setItem;
const origDel = Storage.prototype.removeItem;
let suppress = false;

Storage.prototype.setItem = function (key, value) {
  origSet.call(this, key, value);
  if (this === localStorage && !suppress && isShared(key)) {
    let parsed; try { parsed = JSON.parse(value); } catch { parsed = value; }
    fetch('/api/kv/' + encodeURIComponent(key), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: parsed })
    }).catch(e => console.error('[sync] push', key, e));
  }
};

Storage.prototype.removeItem = function (key) {
  origDel.call(this, key);
  if (this === localStorage && !suppress && isShared(key)) {
    fetch('/api/kv/' + encodeURIComponent(key), { method: 'DELETE' })
      .catch(e => console.error('[sync] del', key, e));
  }
};

async function hydrate() {
  try {
    const r = await fetch('/api/kv');
    const data = await r.json();
    suppress = true;
    try {
      for (const [key, value] of Object.entries(data || {})) {
        if (!isShared(key)) continue;
        try { origSet.call(localStorage, key, JSON.stringify(value)); } catch {}
      }
    } finally { suppress = false; }
  } catch (e) { console.error('[sync] hydrate', e); }
}

function subscribe() {
  try {
    const es = new EventSource('/api/stream');
    es.onmessage = (m) => {
      let evt; try { evt = JSON.parse(m.data); } catch { return; }
      if (!evt || !isShared(evt.key)) return;
      suppress = true;
      try {
        if (evt.type === 'del') origDel.call(localStorage, evt.key);
        else origSet.call(localStorage, evt.key, JSON.stringify(evt.value));
      } finally { suppress = false; }
      window.dispatchEvent(new StorageEvent('storage', { key: evt.key }));
      if (typeof window.renderAll === 'function') { try { window.renderAll(); } catch {} }
    };
    es.onerror = () => { /* EventSource auto-reconnects */ };
  } catch (e) { console.error('[sync] subscribe', e); }
}

window.__cloudReady = (async () => { await hydrate(); subscribe(); })();
