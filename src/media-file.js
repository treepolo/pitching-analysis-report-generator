'use strict';

/**
 * A file on this computer as direct-video.js reads it: only the parts it asks
 * for. Loaded by the generator and by the player.
 */
(() => {
  // A drag goes over the same parts again and again, so the latest ones are kept.
  const MOST_KEPT_BYTES = 96e6;
  const keptParts = new Map();
  let forgettingParts = 0;

  function readMediaPart(url, from, end) {
    const key = `${from}-${end} ${url}`;
    const part = keptParts.get(key) ?? {
      size: end - from,
      bytes: fetch(url, { headers: { Range: `bytes=${from}-${end - 1}` } }).then((response) => response.arrayBuffer()).then((bytes) => {
        if (bytes.byteLength !== end - from) throw new Error('影片檔讀取不完整。');
        return bytes;
      }),
    };
    keptParts.delete(key);
    keptParts.set(key, part);
    part.bytes.catch(() => { if (keptParts.get(key) === part) keptParts.delete(key); });
    let total = 0;
    for (const { size } of keptParts.values()) total += size;
    for (const [oldest, { size }] of keptParts) {
      if (total <= MOST_KEPT_BYTES) break;
      keptParts.delete(oldest);
      total -= size;
    }
    clearTimeout(forgettingParts);
    forgettingParts = setTimeout(() => keptParts.clear(), 10_000);
    return part.bytes;
  }

  // In Electron, pictures from the graphics card's decoder may be shown but not
  // copied, and then a drag has nothing to show. Decoded in software they can.
  function localMediaFile(url, size) {
    return { url, size, hardwareAcceleration: 'prefer-software', slice: (from, to) => ({ arrayBuffer: () => readMediaPart(url, from, Math.min(to, size)) }) };
  }

  window.pitchingMediaFile = Object.freeze({ localMediaFile });
})();
