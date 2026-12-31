'use strict';

// The look of the three reports. Everything a report needs is embedded in it,
// so it opens the same way offline, from a folder, a ZIP or a single file.
const fs = require('node:fs');
const path = require('node:path');
const { subsetHeadingFont } = require('./heading-font');

const FOLDER = path.join(__dirname, 'report-design');
const MEDIA_TYPES = { '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2' };
const DESIGNS = Object.freeze({
  first: { styles: ['shared.css', 'first.css', 'videos.css'], font: 'heading-serif', loadingTime: 3000, openingTime: 3900 },
  mid: { styles: ['shared.css', 'cycle.css', 'videos.css'], font: 'heading-sans', loadingTime: 2000, openingTime: 2450 },
  monthly: { styles: ['shared.css', 'cycle.css', 'monthly.css', 'videos.css'], font: 'heading-sans', loadingTime: 2000, openingTime: 3000 },
});

const files = new Map();
function designFile(name, encoding = 'utf8') {
  if (!files.has(name)) files.set(name, fs.readFileSync(path.join(FOLDER, name), encoding));
  return files.get(name);
}

const embed = (name) => `url(data:${MEDIA_TYPES[path.extname(name)]};base64,${designFile(name, 'base64')})`;

function renderStyles(kind, headingText) {
  const { styles, font } = DESIGNS[kind];
  const heading = subsetHeadingFont(font, headingText).toString('base64');
  const css = styles.map((name) => designFile(name)).join('').replace(/url\(([\w-]+\.\w+)\)/gu, (_match, name) => embed(name));
  return `@font-face{font-family:Head;font-weight:900;src:url(data:font/woff;base64,${heading}) format("woff")}\n${css}`;
}

module.exports = {
  logo: () => designFile('logo.svg').trim(),
  loadingTime: (kind) => DESIGNS[kind].loadingTime,
  openingTime: (kind) => DESIGNS[kind].openingTime,
  pageScript: () => designFile('page.js'),
  videoSizeScript: () => designFile('video-size.js'),
  renderStyles,
};
