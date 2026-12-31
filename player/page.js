'use strict';

// The player's page: the very player of the reports (src/export), around it what
// a program for watching videos needs besides.
const fs = require('node:fs');
const path = require('node:path');
const { renderDirectVideoScript } = require('../src/export/direct-video');
const { renderNativeFramePlayerScript } = require('../src/export/native-frame-player');
const { escapeHtml, renderMedia } = require('../src/export/report-blocks');

const SOURCE = path.join(__dirname, '..', 'src');
const DESIGN = path.join(SOURCE, 'export', 'report-design');
const APP_NAME = 'TREEPOLO Player';

const POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; media-src 'self' blob:; connect-src 'self'";

const TONES = [
  ['brightness', '亮度', -100, 100, 1],
  ['exposure', '曝光度', -3, 3, 0.1],
  ['contrast', '對比度', -100, 100, 1],
  ['shadows', '陰影亮度', -100, 100, 1],
  ['highlights', '亮區亮度', -100, 100, 1],
];

const KEYS = [
  ['空白鍵、點畫面', '播放／暫停'],
  ['← →', '後退／前進 5 秒（照目前的播放速度算）'],
  [', .', '上一幀／下一幀（按住連續）'],
  ['A D', '往回／往前 N 幀'],
  ['[ ]', '設定重播區段的起點／終點'],
  ['↑ ↓', '音量'],
  ['M', '靜音'],
  ['F、點兩下畫面', '全螢幕（Esc 離開）'],
  ['Ctrl + O', '開啟影片'],
];

const panels = () => `
<aside id="tone" class="panel" hidden aria-label="畫面調整"><h2>畫面調整</h2>${TONES.map(([name, label, min, max, step]) => (
    `<label>${label}<output>0</output><input type="range" data-tone="${name}" min="${min}" max="${max}" step="${step}" value="0" title="連點兩下圓點還原"></label>`)).join('')}
<button type="button" data-do="reset-tone">全部還原</button></aside>
<aside id="keys" class="panel" hidden aria-label="快捷鍵"><h2>快捷鍵</h2><dl>${KEYS.map(([key, use]) => `<dt>${key}</dt><dd>${use}</dd>`).join('')}</dl></aside>
<svg width="0" height="0" aria-hidden="true"><filter id="tone-curve" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feComponentTransfer>${
  ['R', 'G', 'B'].map((channel) => `<feFunc${channel} type="table" tableValues="0 1"/>`).join('')}</feComponentTransfer></filter></svg>`;

function renderPlayer(videos) {
  const ids = videos.length > 1 ? ['left', 'right'] : ['single'];
  const assets = new Map(videos.map(({ url, name, timing }, i) => [ids[i], {
    id: ids[i], relativePath: url, fileName: name, metadata: timing ?? {},
  }]));
  const block = videos.length > 1
    ? { type: 'comparisonVideo', left: { mediaAssetId: 'left' }, right: { mediaAssetId: 'right' }, sync: { leftFrame: 0, rightFrame: 0 } }
    : { type: 'singleVideo', mediaAssetId: 'single' };
  // Opened by player-ui.js, which lets the device's own decoder try first.
  let side = 0;
  return renderMedia(block, assets).replace(/(<video [^>]*?) muted( [^>]*?) src="/gu, (_match, start, rest) => {
    side += 1;
    return `${start}${rest} data-size="${videos[side - 1].size}" data-source="`;
  // Here two clicks on the slider's handle do that.
  }).replace(/<button [^>]*data-frame-action="reset-rate".*?<\/button>/u, '').replace(' data-frame-rate ', '$&title="連點兩下圓點，恢復 1 倍" ');
}

function renderPage(videos) {
  const names = videos.map(({ name }) => name).join(' ↔ ');
  const body = videos.length > 0
    ? `${renderPlayer(videos)}${panels()}`
    : '<div id="empty"><p>把影片拖進來</p><button type="button" data-do="open">開啟影片</button></div>';
  return `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<title>${escapeHtml(names ? `${names} - ${APP_NAME}` : APP_NAME)}</title>
<link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/player.css"></head>
<body data-ids="${videos.map(({ id }) => id).join(' ')}">${body}<div id="note" role="status" hidden></div>
${videos.length > 0 ? '<script src="/core.js"></script><script src="/media-file.js"></script><script src="/slider-reset.js"></script><script src="/memory.js"></script><script src="/tone.js"></script>' : ''}<script src="/player-ui.js"></script></body></html>`;
}

const file = (type, ...parts) => ({ type, body: () => fs.readFileSync(path.join(...parts)) });
const SCRIPT = 'text/javascript; charset=utf-8';
const STYLE = 'text/css; charset=utf-8';
const PARTS = Object.freeze({
  '/core.js': { type: SCRIPT, body: () => `${renderDirectVideoScript('video[data-player-video]')}\n${renderNativeFramePlayerScript()}` },
  '/media-file.js': file(SCRIPT, SOURCE, 'media-file.js'),
  '/slider-reset.js': file(SCRIPT, SOURCE, 'slider-reset.js'),
  '/memory.js': file(SCRIPT, __dirname, 'memory.js'),
  '/tone.js': file(SCRIPT, __dirname, 'tone.js'),
  '/direct-video.js': file(SCRIPT, SOURCE, 'export', 'direct-video.js'),
  '/check.js': file(SCRIPT, __dirname, 'check.js'),
  '/player-ui.js': file(SCRIPT, __dirname, 'player-ui.js'),
  '/shared.css': file(STYLE, DESIGN, 'shared.css'),
  '/numerals.woff2': file('font/woff2', DESIGN, 'numerals.woff2'),
  '/player.css': file(STYLE, __dirname, 'player.css'),
});

module.exports = { APP_NAME, PARTS, renderPage };
