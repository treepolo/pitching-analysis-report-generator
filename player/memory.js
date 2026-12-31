'use strict';

/**
 * What is remembered about each video, or about two that are compared. Loaded by
 * the page. A record is some 300 bytes in the page's localStorage.
 */
(function exposeMemory(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.playerMemory = factory();
}(typeof globalThis === 'undefined' ? this : globalThis, () => {
  const PREFIX = 'video:';
  // Of the left video, when two are compared for the first time.
  const SHARED = ['tone', 'rate', 'loop', 'volume', 'muted', 'step'];

  function createMemory(storage, ids, now = Date.now) {
    const key = PREFIX + ids.join('+');
    const read = (name) => { try { return JSON.parse(storage.getItem(name)) ?? null; } catch { return null; } };
    let last = '';

    function load() {
      const own = read(key);
      if (own || ids.length < 2) return own ?? {};
      const left = read(PREFIX + ids[0]) ?? {};
      return Object.fromEntries(SHARED.filter((name) => name in left).map((name) => [name, left[name]]));
    }
    function forgetOldest() {
      const names = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((name) => name.startsWith(PREFIX) && name !== key);
      const oldest = names.map((name) => [read(name)?.at ?? 0, name]).sort(([a], [b]) => a - b).slice(0, Math.ceil(names.length / 10));
      for (const [, name] of oldest) storage.removeItem(name);
      return oldest.length > 0;
    }
    function save(record) {
      const text = JSON.stringify(record);
      if (text === last) return;
      last = text;
      for (;;) {
        try { storage.setItem(key, JSON.stringify({ ...record, at: now() })); return; } catch { if (!forgetOldest()) return; }
      }
    }
    return { load, save };
  }

  return { createMemory };
}));
