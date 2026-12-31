'use strict';

const { ExportValidationError, validateReferencedVideoAssetReferences } = require('./asset-paths');
const { toReportDocument } = require('../report-contract');
const { KIND_LABELS, isCounted } = require('../report-details');
const { annotationReaderScript, collectAnnotationPayload } = require('./annotation-report-runtime');
const { navigationScript } = require('./annotation-navigation-runtime');
const { renderDirectVideoScript } = require('./direct-video');
const { INLINE_VIDEO_SOURCE_ATTRIBUTE } = require('./single-html-packager');
const { renderNativeFramePlayerScript } = require('./native-frame-player');
const { escapeHtml, renderMedia } = require('./report-blocks');
const design = require('./report-design');
const { helpMarkup, helpScript } = require('./report-help-runtime');
const { headingLines, renderText } = require('./report-text');
const { LOCKED_VIEWPORT, rangeDragScript, mobileZoomLockScript } = require('./report-touch-runtime');

const CLOSING = '希望我的洞察，能在閣下追求卓越的路上幫上忙。';
const LINKS = [
  ['Instagram', 'https://www.instagram.com/treepolooo/'],
  ['方格子 vocus', 'https://vocus.cc/user/@treepolooo'],
  ['YouTube', 'https://www.youtube.com/@treepolo'],
];
const LONG_NAME = 8;
const MAX_STRIP_MARKS = 99;

// Wide characters count 1, letters and digits about 0.6.
const nameWidth = (name) => [...name].reduce((sum, character) => sum + (character.codePointAt(0) < 256 ? 0.6 : 1), 0);

function dateParts(report) {
  const [year, month, day] = (report.date ?? '').split('-').map(Number);
  const [periodYear, periodMonth] = (report.period ?? report.date ?? '').split('-').map(Number);
  const spaced = (...parts) => parts.join('\u00a0');
  return {
    full: day ? spaced(year, '年 ') + spaced(month, '月 ') + spaced(day, '日') : '',
    short: day ? spaced(month, '月 ') + spaced(day, '日') : '',
    period: periodMonth ? spaced(periodYear, '年 ') + spaced(periodMonth, '月') : '',
  };
}

function renderNavigation(sections) {
  if (sections.length === 0) return '';
  return `<nav class="list" id="chapters" aria-label="段落">${sections.map(({ id, title }) => `<a href="#${id}">${escapeHtml(title)}</a>`).join('')}</nav>`;
}

const renderNext = (target) => (target
  ? `<a class="next" href="#${target}">往下滑<svg viewBox="0 0 20 11" aria-hidden="true"><path d="M1 1l9 9 9-9"/></svg></a>` : '');

function renderFirstCover(report, next) {
  return '<div class="cover" id="cover"><div class="pic"></div><div class="shade"></div><div class="front">'
    + '<h1><span><b>投球分析</b></span><span><b>報告</b></span></h1>'
    + `<div class="who"><p class="name" style="--n:${Math.max(3, nameWidth(report.playerName)).toFixed(1)}">${escapeHtml(report.playerName)}</p><p class="when">${dateParts(report).full}</p><p class="by">by <b>小樹Polo</b></p></div>`
    + `</div>${next}</div>`;
}

// The digit 1 has wide sides: draw its neighbours in.
function onesClass(number) {
  const digits = String(number);
  const names = [digits.startsWith('1') && 'l1', digits.endsWith('1') && 'r1'].filter(Boolean).join(' ');
  return names && ` class="${names}"`;
}

function renderCycleCover(report, navigation, next) {
  const { playerName, number, kind } = report;
  const { period, short } = dateParts(report);
  const long = [...playerName].length > LONG_NAME;
  const strip = number > MAX_STRIP_MARKS ? '' : `<div class="strip" aria-hidden="true">${
    Array.from({ length: number }, (_, index) => `<i class="on" style="--i:${(index / number * 2.5).toFixed(2)}"></i>`).join('')
  }</div>`;
  return '<div class="cover" id="cover">'
    + (kind === 'monthly' ? '<div class="pic"></div><div class="shade"></div>' : '')
    + `<div class="who"><p class="kind">${KIND_LABELS[kind]}</p>`
    + `<h1${long ? ' class="long"' : ''} style="--n:${Math.max(3, nameWidth(playerName)).toFixed(1)}">${escapeHtml(playerName)}</h1>`
    + '<p class="by">投球分析報告 by <b>小樹Polo</b></p></div>'
    + `<div class="nth"><p class="count">第<b${onesClass(number)}>${number}</b>次</p><p class="when"><b>${period}</b><span>${short}</span></p>${strip}</div>`
    + `${navigation}${next}</div>`;
}

function renderPairs(heading, pairs, rest) {
  return pairs.map(({ figure, say }, index) => {
    const text = [...say, ...(index === pairs.length - 1 ? rest : [])].join('');
    return `<div class="pair wide${text ? '' : ' solo'}">${index === 0 ? heading : ''}${figure}${text ? `<div class="say">${text}</div>` : ''}</div>`;
  }).join('');
}

// Without a video: the title beside its text, and pictures over the whole width.
function renderRows(heading, parts) {
  const rows = [[]];
  for (const part of parts) {
    if (part.startsWith('<figure')) rows.push(part, []);
    else rows.at(-1).push(part);
  }
  return rows.map((row, index) => {
    if (typeof row === 'string') return row;
    const column = row.length > 0 ? `<div class="col">${row.join('')}</div>` : '';
    return (index === 0 && heading) || column ? `<div class="row">${index === 0 ? heading : ''}${column}</div>` : '';
  }).join('');
}

function renderSection({ id, title, blocks }, byId) {
  // The text before a video belongs to it; the last video also has the text after it.
  const pairs = [];
  let waiting = [];
  let started = false;
  let numbered = false;
  let media = false;
  for (const block of blocks) {
    const figure = renderMedia(block, byId);
    if (figure) {
      media = true;
      if (block.type === 'image') waiting.push(figure);
      else {
        pairs.push({ figure, say: waiting });
        waiting = [];
      }
      continue;
    }
    let text = '';
    const close = () => {
      if (text) waiting.push(`<div class="t${started ? '' : ' first'}">${text}</div>`);
      if (text) started = true;
      text = '';
    };
    for (const group of renderText(block)) {
      if (group.type === 'facts') {
        close();
        waiting.push(group.html);
        started = true;
      } else {
        if (group.type === 'ol') numbered = true;
        text += group.html;
      }
    }
    close();
  }
  if (!started && !media) return '';

  const lines = headingLines(title);
  const longest = Math.max(3.4, ...lines.map((line) => [...line].length));
  // A title too long for one line wraps at a readable size instead of shrinking.
  const long = longest > 10;
  const heading = title
    ? `<h2${long ? ' class="long"' : ''}>${lines.map((line) => `<span>${escapeHtml(line)}</span>`).join('')}</h2>`
    : '';
  const body = pairs.length > 0 ? renderPairs(heading, pairs, waiting) : renderRows(heading, waiting);
  // A numbered list is what the player has to do: it gets the coloured page.
  return `<section id="${id}"${numbered && !media ? ' class="go"' : ''}>${body}</section>`;
}

const LOADING = '<div class="load" aria-hidden="true">載入中<b>0</b><small>%</small></div>';

function renderBrand() {
  const logo = design.logo();
  return `<div class="brand"><div class="dim">${logo}</div><div class="lit">${logo}</div>${LOADING}</div>`;
}

function renderLid() {
  return '<div id="lid" aria-hidden="true"><div class="source"><div class="glow"></div></div><div class="slab"><div class="plate"><div class="graze"></div><div class="bloom"></div><div class="grain"></div></div>'
    + `${renderBrand()}</div></div>`;
}

function headingCharacters(body) {
  const parts = [...body.matchAll(/<(h1|h2|h3|strong|dd|nav|p class="(?:kind|name|count|when)")(?=[\s>])[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|strong|dd|nav|p)>/gu)];
  const text = parts.map((match) => match[2].replace(/<[^>]+>/gu, '')).join('');
  return `${text.replace(/&(amp|lt|gt|quot|#39);/gu, '')}&<>"'0123456789${CLOSING}`;
}

function renderReportHtml(reportDocument, { assetManifest = [], opening = true } = {}) {
  if (reportDocument === null || typeof reportDocument !== 'object' || Array.isArray(reportDocument)) {
    throw new ExportValidationError('Report document is required');
  }
  if (!Array.isArray(reportDocument.sections)) {
    throw new ExportValidationError('Report document sections must be an array');
  }
  const { schemaVersion, sections, report } = toReportDocument(reportDocument);
  const { manifest } = validateReferencedVideoAssetReferences({ sections }, assetManifest);
  const byId = new Map(manifest.map((asset) => [asset.id, asset]));

  const rendered = sections
    .map((section, index) => ({ ...section, id: `section-${index + 1}` }))
    .map((section) => ({ ...section, html: renderSection(section, byId) }))
    .filter((section) => section.html);
  const navigation = renderNavigation(rendered.filter((section) => section.title));
  const counted = isCounted(report.kind);
  const next = renderNext(!counted && navigation ? 'chapters' : rendered[0]?.id);
  const annotations = collectAnnotationPayload({ sections });
  const logo = design.logo();
  const hasPlayer = rendered.some((section) => section.html.includes('data-native-frame-player-block'));

  const body = `${counted ? '' : renderLid()}<header class="bar"><a class="logo" href="#cover">${logo}</a><span id="here"></span>${hasPlayer ? '<button type="button" data-report-help-open aria-haspopup="dialog">使用教學</button>' : ''}<div id="read"></div></header>
${counted ? renderCycleCover(report, report.kind === 'monthly' ? navigation : '', next) : `${renderFirstCover(report, next)}\n${navigation}`}
<main>${rendered.map((section) => section.html).join('\n')}</main>
<footer><p>${CLOSING}</p><nav>${LINKS.map(([name, url]) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${name}</a>`).join('')}</nav><div class="end"><span class="logo">${logo}</span></div></footer>
${counted ? `<div id="ident" aria-hidden="true">${renderBrand()}</div>` : ''}${hasPlayer ? helpMarkup() : ''}`;
  const scripts = [
    `<script>\n${design.pageScript()}</script>`,
    // Before the player, so an open tutorial gets the keys first.
    ...(hasPlayer ? [helpScript(), `<script>\n${design.videoSizeScript()}</script>`, `<script>\n${renderDirectVideoScript(`video[${INLINE_VIDEO_SOURCE_ATTRIBUTE}]`)}\n</script>`, `<script>\n${renderNativeFramePlayerScript()}\n</script>`] : []),
    ...(annotations.length > 0 ? [annotationReaderScript(annotations), navigationScript(annotations)] : []),
    ...(hasPlayer ? [rangeDragScript()] : []),
    mobileZoomLockScript(),
  ].join('\n');
  const title = `${report.playerName} ${counted ? `${KIND_LABELS[report.kind]} 第 ${report.number} 次` : '投球分析報告'} by 小樹Polo`;

  return `<!doctype html>
<html lang="zh-Hant" class="top ${report.kind}" data-loading="${design.loadingTime(report.kind)}" data-opening="${design.openingTime(report.kind)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="${LOCKED_VIEWPORT}">
<meta name="report-schema-version" content="${escapeHtml(schemaVersion)}">
<title>${escapeHtml(title)}</title>
<style>
${design.renderStyles(report.kind, headingCharacters(body))}</style>
${opening ? "<script>if(!matchMedia('(prefers-reduced-motion:reduce)').matches)document.documentElement.classList.add('open','hold')</script>\n" : ''}</head>
<body>
${body}
${scripts}
</body>
</html>
`;
}

module.exports = { headingCharacters, renderReportHtml, toPortableReportDocument: toReportDocument };
