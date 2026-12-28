'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { ExportValidationError } = require('./asset-paths');

const MIME_BY_EXTENSION = Object.freeze({
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
});

const INLINE_VIDEO_SOURCE_ATTRIBUTE = 'data-tree-polo-inline-video-src';
const INLINE_VIDEO_PAYLOAD_ATTRIBUTE = 'data-tree-polo-inline-video-payload';
const INLINE_VIDEO_MEDIA_TYPE_ATTRIBUTE = 'data-tree-polo-inline-video-media-type';

// Characters of base64 per comment, a multiple of four. The browser keeps a
// second copy of a long text while and after reading it, but not of short ones.
// Comments, because Windows Defender examines the content of every script
// before it lets the browser read the file: 10 seconds for 265 MB, not 1.
const PAYLOAD_PIECE = 64 * 1024;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function encodeAssetPath(relativePath) {
  return String(relativePath)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function assetMimeType(asset) {
  const declared = typeof asset?.mediaType === 'string' ? asset.mediaType.trim().toLowerCase() : '';
  if (/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/iu.test(declared)) return declared;
  const extension = path.posix.extname(String(asset?.relativePath || '')).toLowerCase();
  if (MIME_BY_EXTENSION[extension]) return MIME_BY_EXTENSION[extension];
  if (asset?.kind === 'video') return 'video/mp4';
  if (asset?.kind === 'image') return 'application/octet-stream';
  return 'application/octet-stream';
}

function validatePackagerInput(html, stagedAssets, rootPath) {
  if (typeof html !== 'string') throw new ExportValidationError('Single HTML source must be text');
  if (!Array.isArray(stagedAssets)) throw new ExportValidationError('Single HTML staged assets must be an array');
  if (typeof rootPath !== 'string' || rootPath.length === 0) {
    throw new ExportValidationError('Single HTML staging root is required');
  }
}

function injectBeforeBodyEnd(html, addition) {
  const closingBodyIndex = html.lastIndexOf('</body>');
  if (closingBodyIndex === -1) return `${html}${addition}`;
  return `${html.slice(0, closingBodyIndex)}${addition}${html.slice(closingBodyIndex)}`;
}

function renderInlineVideoRuntime() {
  return `<script data-tree-polo-inline-video-runtime>
(() => {
  const sourceAttribute = '${INLINE_VIDEO_SOURCE_ATTRIBUTE}';
  const payloadAttribute = '${INLINE_VIDEO_PAYLOAD_ATTRIBUTE}';
  const mediaTypeAttribute = '${INLINE_VIDEO_MEDIA_TYPE_ATTRIBUTE}';
  const payloads = new Map();
  const materialized = new Map();
  const objectUrls = [];
  const pending = new WeakSet();
  const margin = 400;
  let decodeQueue = Promise.resolve();

  document.querySelectorAll('[' + payloadAttribute + ']').forEach((node) => {
    payloads.set(node.getAttribute(payloadAttribute), node);
  });

  const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));
  const decodeBase64 = (base64) => {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(base64);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  };

  // Each piece of text goes as soon as its bytes are in the browser's file
  // store, so that a video is never in memory twice.
  const materialize = async (key) => {
    if (materialized.has(key)) return materialized.get(key);
    const payload = payloads.get(key);
    if (!payload) throw new Error('Embedded video payload is missing');
    const type = payload.getAttribute(mediaTypeAttribute) || 'video/mp4';
    const stored = [];
    while (payload.firstChild) {
      const pieces = [];
      for (let node = payload.firstChild; node && pieces.length < 32; node = node.nextSibling) pieces.push(node);
      stored.push(new Blob(pieces.map((node) => decodeBase64(node.data))));
      pieces.forEach((node) => node.remove());
      await yieldToBrowser();
    }
    payload.remove();
    const blob = new Blob(stored, { type });
    materialized.set(key, blob);
    payloads.delete(key);
    return blob;
  };

  // The videos not looked at yet follow while nothing else is waiting.
  const materializeRest = () => {
    decodeQueue = decodeQueue
      .then(() => { const [key] = payloads.keys(); return key && materialize(key); })
      .catch(() => {})
      .then(() => { if (payloads.size > 0) setTimeout(materializeRest, 50); });
  };

  const failVideo = (video) => {
    pending.delete(video);
    try { video.dispatchEvent(new Event('error')); } catch {}
  };

  // Scrolled past before its turn came: the videos the reader stopped at go first.
  const isNear = (video) => {
    const { top, bottom } = video.getBoundingClientRect();
    return bottom > -margin && top < window.innerHeight + margin;
  };

  const activate = (video) => {
    if (!video || pending.has(video) || video.dataset.treePoloInlineVideoReady === 'true') return;
    const key = video.getAttribute(sourceAttribute);
    if (!key) return;
    pending.add(video);
    decodeQueue = decodeQueue
      .then(async () => {
        if (observer && !isNear(video)) {
          pending.delete(video);
          observer.observe(video);
          return;
        }
        const blob = await materialize(key);
        await video.attachDirectVideo?.(blob);
        if (!video.isConnected) return;
        // Decoded directly, a video needs no source; the browser would load it once more.
        if (!video.directVideo) {
          const objectUrl = URL.createObjectURL(blob);
          objectUrls.push(objectUrl);
          video.src = objectUrl;
        }
        video.dataset.treePoloInlineVideoReady = 'true';
        video.removeAttribute(sourceAttribute);
        pending.delete(video);
        if (!video.directVideo) video.load();
      })
      .catch(() => failVideo(video));
  };

  const videos = [...document.querySelectorAll('video[' + sourceAttribute + ']')];
  const observer = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        observer.unobserve(entry.target);
        activate(entry.target);
      });
    }, { rootMargin: margin + 'px 0px' })
    : null;

  videos.forEach((video) => {
    const side = video.closest('[data-native-frame-player]') || video;
    side.addEventListener('pointerdown', () => activate(video), { passive: true });
    side.addEventListener('focusin', () => activate(video));
  });
  // Unpacking a video is heavy work: leave the opening alone until it is over.
  const watch = () => {
    videos.forEach((video) => (observer ? observer.observe(video) : activate(video)));
    setTimeout(materializeRest, 1000);
  };
  const page = document.documentElement;
  const opening = () => page.classList.contains('open');
  if (!opening()) watch();
  else {
    const ended = new MutationObserver(() => {
      if (opening()) return;
      ended.disconnect();
      watch();
    });
    ended.observe(page, { attributes: true, attributeFilter: ['class'] });
  }

  window.addEventListener('pagehide', () => {
    objectUrls.forEach((objectUrl) => URL.revokeObjectURL(objectUrl));
  }, { once: true });
})();
</script>`;
}

function replaceVideoSources(html, videoLookup) {
  const variants = [...videoLookup.keys()].sort((left, right) => right.length - left.length);
  if (variants.length === 0) return html;
  const matcher = new RegExp(`\\bsrc\\s*=\\s*(["'])(${variants.map(escapeRegex).join('|')})\\1`, 'gu');
  return html.replace(matcher, (_full, _quote, matched) => {
    const record = videoLookup.get(matched);
    record.replacements += 1;
    return `${INLINE_VIDEO_SOURCE_ATTRIBUTE}="${record.inlineKey}"`;
  });
}

function replaceDirectAssets(html, directLookup) {
  const variants = [...directLookup.keys()].sort((left, right) => right.length - left.length);
  if (variants.length === 0) return html;
  const matcher = new RegExp(variants.map(escapeRegex).join('|'), 'gu');
  return html.replace(matcher, (matched) => {
    const record = directLookup.get(matched);
    record.replacements += 1;
    return record.dataUrl;
  });
}

function appendInlineVideoPayloads(html, records) {
  const usedVideos = records.filter((record) => record.kind === 'video' && record.replacements > 0);
  if (usedVideos.length === 0) return html;
  const payloads = usedVideos.map((record) => {
    const pieces = [];
    for (let at = 0; at < record.base64.length || at === 0; at += PAYLOAD_PIECE) {
      pieces.push(`<!--${record.base64.slice(at, at + PAYLOAD_PIECE)}-->`);
    }
    return `<div hidden ${INLINE_VIDEO_PAYLOAD_ATTRIBUTE}="${record.inlineKey}" ${INLINE_VIDEO_MEDIA_TYPE_ATTRIBUTE}="${record.mediaType}">${pieces.join('')}</div>`;
  }).join('');
  return injectBeforeBodyEnd(html, `${payloads}${renderInlineVideoRuntime()}`);
}

async function inlineReportAssets({ html, stagedAssets, rootPath, signal } = {}) {
  validatePackagerInput(html, stagedAssets, rootPath);
  const source = String(html);
  const records = [];
  const directLookup = new Map();
  const videoLookup = new Map();
  const variantOwners = new Map();
  let videoIndex = 0;

  for (const asset of stagedAssets) {
    if (signal?.aborted) {
      const error = new ExportValidationError('Export cancelled');
      error.code = 'EXPORT_CANCELLED';
      throw error;
    }
    if (!asset || typeof asset !== 'object' || typeof asset.relativePath !== 'string') {
      throw new ExportValidationError('Single HTML asset descriptor is invalid');
    }
    const filePath = path.join(rootPath, ...asset.relativePath.split('/'));
    const data = await fs.readFile(filePath, signal ? { signal } : undefined);
    const mediaType = assetMimeType(asset);
    const kind = asset.kind === 'video' ? 'video' : asset.kind;
    const record = {
      id: asset.id,
      kind,
      relativePath: asset.relativePath,
      mediaType,
      byteLength: data.length,
      replacements: 0,
      ...(kind === 'video'
        ? { inlineKey: `video-${videoIndex += 1}`, base64: data.toString('base64') }
        : { dataUrl: `data:${mediaType};base64,${data.toString('base64')}` }),
    };
    records.push(record);

    for (const variant of new Set([asset.relativePath, encodeAssetPath(asset.relativePath)])) {
      if (variantOwners.has(variant)) {
        throw new ExportValidationError(`Single HTML asset URL collision: ${variant}`);
      }
      variantOwners.set(variant, record);
      if (kind === 'video') videoLookup.set(variant, record);
      else directLookup.set(variant, record);
    }
  }

  let output = replaceVideoSources(source, videoLookup);
  output = replaceDirectAssets(output, directLookup);
  output = appendInlineVideoPayloads(output, records);

  const stripPayload = (record) => {
    const { dataUrl: _dataUrl, base64: _base64, inlineKey: _inlineKey, ...safeRecord } = record;
    return safeRecord;
  };
  const inlinedAssets = records
    .filter((record) => record.replacements > 0)
    .map(stripPayload);
  const unusedAssets = records
    .filter((record) => record.replacements === 0)
    .map(stripPayload);

  return {
    html: output,
    byteLength: Buffer.byteLength(output),
    inlinedAssetCount: inlinedAssets.length,
    inlinedAssets,
    unusedAssets,
  };
}

module.exports = {
  INLINE_VIDEO_SOURCE_ATTRIBUTE,
  assetMimeType,
  encodeAssetPath,
  inlineReportAssets,
};
