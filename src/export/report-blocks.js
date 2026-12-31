'use strict';

// Pictures and players of the report, and the lookup of the files they show.
const PLAYBACK_RATE_MIN = 1 / 64;
const PLAYBACK_RATE_MAX = 64;
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
function encodeAssetPath(relativePath) {
  return relativePath.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}
function referenceId(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.id === 'string') return value.id;
  return null;
}
const NESTED_REFERENCE_KEYS = [
  'assetId',
  'assetIds',
  'assetRef',
  'assetRefs',
  'mediaAssetId',
  'mediaAssetIds',
  'imageAssetId',
  'videoAssetId',
  'posterAssetId',
  'posterImageAssetId',
  'leftAssetId',
  'rightAssetId',
  'firstAssetId',
  'secondAssetId',
  'leftMediaAssetId',
  'rightMediaAssetId',
  'firstMediaAssetId',
  'secondMediaAssetId',
  'videoAssetIds',
];
function appendReferenceIds(value, ids) {
  if (Array.isArray(value)) {
    value.forEach((entry) => appendReferenceIds(entry, ids));
    return;
  }
  const id = referenceId(value);
  if (id) ids.push(id);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    NESTED_REFERENCE_KEYS.forEach((key) => appendReferenceIds(value[key], ids));
  }
}
function firstReferenceId(block, keys) {
  for (const key of keys) {
    const ids = [];
    appendReferenceIds(block[key], ids);
    if (ids.length > 0) return ids[0];
  }
  return null;
}
function blockReferenceIds(block) {
  const values = [
    block.leftMediaAssetId,
    block.rightMediaAssetId,
    block.firstMediaAssetId,
    block.secondMediaAssetId,
    block.leftAssetId,
    block.rightAssetId,
    block.firstAssetId,
    block.secondAssetId,
    block.videoAssetIds,
    block.assetIds,
    block.mediaAssetIds,
    block.assetRefs,
    block.assetRef,
    block.left,
    block.right,
    block.sides && block.sides.left,
    block.sides && block.sides.right,
  ];
  const ids = [];
  values.forEach((value) => appendReferenceIds(value, ids));
  return [...new Set(ids)];
}
function normalizeSegment(value) {
  const segment = value && typeof value === 'object' ? value : {};
  const startValue = Number(segment.in ?? segment.start ?? segment.startFrame);
  const endValue = Number(segment.out ?? segment.end ?? segment.endFrame);
  const start = Number.isFinite(startValue) ? Math.max(0, Math.round(startValue)) : 0;
  const end = Number.isFinite(endValue) && endValue > 0 ? Math.max(start, Math.round(endValue)) : 0;
  return { in: start, out: end };
}
function normalizeLoop(value, segment) {
  const loop = value && typeof value === 'object' ? value : null;
  if (!loop && value !== true) {
    return { enabled: true };
  }
  return {
    enabled: loop ? loop.enabled !== false : true,
  };
}
function playbackSettings(config) {
  const source = config && typeof config === 'object' ? config : {};
  const playback = source.playback && typeof source.playback === 'object' ? source.playback : {};
  const playbackOptions = source.playbackOptions && typeof source.playbackOptions === 'object'
    ? source.playbackOptions
    : {};
  const segment = normalizeSegment(source.segment);
  const loopSource = source.loop
    ?? playback.loop
    ?? playbackOptions.loop;
  return {
    segment,
    loop: normalizeLoop(loopSource, segment),
  };
}
function sideConfig(block, side) {
  if (side === 'single') return block;
  return block[side] || block.sides?.[side] || {};
}
function sideTitle(block, side, asset) {
  const config = sideConfig(block, side);
  const configuredLabel = side === 'single' ? config.sourceLabel : config.label;
  if (typeof configuredLabel === 'string' && configuredLabel.trim() !== '') return configuredLabel;
  const fileName = asset
    ? (asset.fileName || asset.originalFileName || asset.label || asset.relativePath?.split('/').pop() || '')
    : '';
  return fileName || (side === 'left' ? '左側影片' : side === 'right' ? '右側影片' : '影片來源');
}
function sideAssetId(block, side) {
  const config = sideConfig(block, side);
  const directId = firstReferenceId(config, ['mediaAssetId', 'videoAssetId', 'assetRef', 'assetId']);
  if (directId) return directId;
  const keys = side === 'left'
    ? ['leftMediaAssetId', 'leftAssetId', 'firstMediaAssetId', 'firstAssetId']
    : ['rightMediaAssetId', 'rightAssetId', 'secondMediaAssetId', 'secondAssetId'];
  return firstReferenceId(block, keys);
}
function sidePosterAssetId(block, side) {
  const config = sideConfig(block, side);
  const directId = firstReferenceId(config, ['posterAssetId', 'posterImageAssetId']);
  if (directId) return directId;
  return side === 'single' ? firstReferenceId(block, ['posterAssetId', 'posterImageAssetId']) : null;
}
function renderImage(asset, label) {
  return '<figure class="picture">'
    + `<h3>${escapeHtml(label)}</h3>`
    + `<img loading="lazy" src="${escapeHtml(encodeAssetPath(asset.relativePath))}" alt="${escapeHtml(label || asset.label || '圖片')}">`
    + '</figure>';
}
function frameMetadataAttributes(asset) {
  const metadata = asset && asset.metadata && typeof asset.metadata === 'object'
    ? asset.metadata
    : {};
  const fps = Number(metadata.fps);
  const frameCount = Number(metadata.frameCount);
  const frameTimes = Array.isArray(metadata.frameTimes)
    ? metadata.frameTimes.map((value) => (Number.isFinite(Number(value)) ? Number(value) : null))
    : [];
  return {
    fpsAttribute: ' data-frame-fps="' + escapeHtml(String(Number.isFinite(fps) && fps > 0 ? fps : 30)) + '"',
    frameCountAttribute: ' data-frame-count="' + escapeHtml(String(Number.isInteger(frameCount) && frameCount > 0 ? frameCount : 0)) + '"',
    frameTimesAttribute: frameTimes.length > 0
      ? ' data-frame-times="' + escapeHtml(JSON.stringify(frameTimes)) + '"'
      : '',
  };
}
function renderPlayerVideo(block, side, asset, posterAsset, comparison) {
  if (!asset) return '';
  const config = sideConfig(block, side);
  const settings = playbackSettings(config);
  const label = sideTitle(block, side, asset);
  const poster = posterAsset
    ? ' poster="' + escapeHtml(encodeAssetPath(posterAsset.relativePath)) + '"'
    : '';
  const segmentOut = settings.segment.out > 0 ? String(settings.segment.out) : '';
  const sideLabel = side === 'left' ? '左側' : side === 'right' ? '右側' : '影片';
  const sideHeading = comparison ? '<h3>' + escapeHtml(label) + '</h3>' : '';
  const metadata = frameMetadataAttributes(asset);
  return '<div data-native-frame-player data-player-side="' + escapeHtml(side) + '" tabindex="-1" aria-selected="false" data-frame-selected="false"'
    + ' data-segment-in="' + escapeHtml(String(settings.segment.in)) + '"'
    + ' data-segment-out="' + escapeHtml(segmentOut) + '"'
    + ' data-loop-enabled="' + (settings.loop.enabled ? 'true' : 'false') + '"'
    + metadata.fpsAttribute + metadata.frameCountAttribute + metadata.frameTimesAttribute + '>'
    + sideHeading
    + '<div data-frame-surface tabindex="-1" aria-label="' + escapeHtml(sideLabel + '影格畫面') + '">'
    + '<video playsinline muted preload="metadata" data-player-video src="' + escapeHtml(encodeAssetPath(asset.relativePath)) + '"' + poster + '>'
    + '此瀏覽器不支援內嵌影片。'
    + '</video>'
    + '<span data-frame-placeholder>正在載入第一幀…</span>'
    + '</div>'
    + (comparison ? '' : renderControls(sideLabel, settings.loop.enabled, 'data-frame-controls'))
    + '</div>';
}
const icon = (path) => `<svg viewBox="0 0 18 18" aria-hidden="true"><path d="${path}"/></svg>`;
function renderControls(label, loop, attributes) {
  const name = escapeHtml(label);
  return `<div class="ctl" ${attributes} role="group" aria-label="${name}影格播放器控制">`
    + '<button type="button" class="play" data-frame-action="toggle" disabled aria-pressed="false" aria-label="播放" title="播放">▶</button>'
    + `<button type="button" data-frame-action="previous" disabled aria-label="上一幀" title="上一幀">${icon('M12 2 4 9l8 7z')}</button>`
    + '<output data-frame-current>第 <b>--</b> 幀</output>'
    + `<input data-frame-timeline type="range" min="0" max="0" step="1" value="0" disabled aria-label="${name}影格時間軸">`
    + '<output data-frame-total>共 <b>--</b> 幀</output>'
    + `<button type="button" data-frame-action="next" disabled aria-label="下一幀" title="下一幀">${icon('m6 2 8 7-8 7z')}</button>`
    + '<div class="sub" data-frame-rate-row>'
    + `<input data-frame-rate-input type="number" min="${PLAYBACK_RATE_MIN}" max="${PLAYBACK_RATE_MAX}" step="any" inputmode="decimal" value="1" disabled aria-label="${name}播放速度數值">`
    + `<input data-frame-rate type="range" min="-6" max="6" step="any" value="0" disabled aria-label="${name}播放速度控制條">`
    + `<button type="button" data-frame-action="reset-rate" disabled aria-label="重置播放速度為 1 倍" title="重置為 1 倍">${icon('M9 3V0l5 4-5 4V5a5 5 0 1 0 5 5h2A7 7 0 1 1 9 3z')}</button>`
    + `<label><input data-frame-loop type="checkbox"${loop ? ' checked' : ''}>循環</label>`
    + '</div></div>';
}
function renderPlayer(block, byId, comparison) {
  const sides = comparison ? ['left', 'right'] : ['single'];
  const renderedSides = sides.map((side) => {
    const assetId = sideAssetId(block, side);
    const asset = assetId ? byId.get(assetId) : null;
    const posterId = sidePosterAssetId(block, side);
    const posterAsset = posterId ? byId.get(posterId) : null;
    return renderPlayerVideo(block, side, asset, posterAsset, comparison);
  }).join('');
  if (!renderedSides) return '';
  const layout = comparison ? (block.layout === 'stacked' ? 'stacked' : 'side-by-side') : 'stacked';
  const blockLabel = typeof block.label === 'string' ? block.label.trim() : '';
  const accessibleBlockLabel = blockLabel || (comparison ? '雙影片' : '單一影片');
  const kind = comparison ? ` two${layout === 'stacked' ? ' stacked' : ''}` : '';
  return `<figure class="report-video${kind}" data-view="read" data-native-frame-player-block data-frame-selected="false" aria-selected="false" tabindex="0" aria-label="${escapeHtml(accessibleBlockLabel)}播放器" data-player-layout="${layout}" data-sync-left-frame="${block.sync?.leftFrame ?? ''}" data-sync-right-frame="${block.sync?.rightFrame ?? ''}" data-common-segment-in="${block.commonSegment?.in ?? 0}" data-common-segment-out="${block.commonSegment?.out ?? 0}" data-common-loop-enabled="${block.loop?.enabled !== false ? 'true' : 'false'}">`
    + (blockLabel || !comparison ? `<h3>${escapeHtml(blockLabel)}</h3>` : '')
    + `<div><div class="vids">${renderedSides}</div>`
    + (comparison ? renderControls(accessibleBlockLabel, block.loop?.enabled !== false, 'data-frame-controls data-frame-shared-controls') : '')
    + '</div></figure>';
}
// Returns '' for blocks without a picture or player: those are text.
function renderMedia(block, byId) {
  if (block.type === 'image') {
    const image = byId.get(firstReferenceId(block, ['mediaAssetId', 'imageAssetId', 'assetRef', 'assetId']));
    return image ? renderImage(image, block.caption || '') : '';
  }
  if (block.type === 'singleVideo') return renderPlayer(block, byId, false);
  if (block.type === 'comparisonVideo') return renderPlayer(block, byId, true);
  return '';
}

module.exports = { escapeHtml, renderMedia };
