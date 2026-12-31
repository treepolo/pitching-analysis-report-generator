'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { exportReport } = require('../../src/export/exporter');
const { createProjectStore } = require('../../src/storage');
const { createTestTemp } = require('../project-temp');

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'video');
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';

function electronPath() {
  try {
    const binary = require('electron');
    return typeof binary === 'string' && fs.existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
}

// Reason to skip, or false. A skipped browser test proves nothing about players.
const skip = !electronPath()
  ? 'Electron is not installed: run npm install, otherwise the players are NOT tested'
  : (process.platform === 'linux' && !process.env.DISPLAY
    ? 'no display: run through xvfb-run, otherwise the players are NOT tested'
    : false);

// Installed in every page. Each fixture picture carries its own source frame
// number as 12 black/white cells, so tests read what is really on screen.
function installProbe() {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 20;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  globalThis.pictureOf = (video) => {
    const direct = video.parentElement.querySelector('[data-direct-picture]');
    context.drawImage(direct || video, 0, 50, 480, 20, 0, 0, 480, 20);
    const { data } = context.getImageData(0, 10, 480, 1);
    let frame = 0;
    for (let bit = 0; bit < 12; bit += 1) if (data[(bit * 40 + 20) * 4] > 128) frame |= 1 << bit;
    return frame;
  };
  globalThis.sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  globalThis.until = async (condition, what, timeout = 8000) => {
    const started = performance.now();
    while (!condition()) {
      if (performance.now() - started > timeout) throw new Error(`timed out waiting for ${what}`);
      await sleep(10);
    }
  };
}

async function startElectron(root, environment = {}, files = []) {
  const child = spawn(electronPath(), [
    path.join(__dirname, 'electron-runner.js'),
    `--user-data-dir=${path.join(root, 'electron')}`,
    '--no-sandbox',
    ...files,
  ], { env: { ...process.env, ...environment }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const pending = new Map();
  let errors = '';
  let nextRequestId = 1;
  child.stderr.on('data', (chunk) => { errors += chunk; });
  await new Promise((resolve, reject) => {
    child.on('message', (message) => {
      if (message.ready) { resolve(); return; }
      const request = pending.get(message.requestId);
      pending.delete(message.requestId);
      if (message.error) request.reject(new Error(message.error));
      else request.resolve(message.value);
    });
    child.on('exit', (code) => {
      const error = new Error(`Electron stopped (${code}): ${errors.slice(-2000)}`);
      reject(error);
      for (const request of pending.values()) request.reject(error);
    });
  });
  const call = (command, payload = {}) => new Promise((resolve, reject) => {
    const requestId = nextRequestId;
    nextRequestId += 1;
    pending.set(requestId, { resolve, reject });
    child.send({ requestId, command, payload });
  });
  const pageFor = async (id) => {
    const run = (fn, ...args) => call('evaluate', { id, code: `(${fn})(...${JSON.stringify(args)})` });
    await run(installProbe);
    return { run, input: (events) => call('input', { id, events }), touch: (points) => call('touch', { id, points }), close: () => call('close', { id }) };
  };
  return {
    openReport: async (file, options = {}) => pageFor(await call('openReport', { url: pathToFileURL(file).href, ...options })),
    openPlayer: async () => pageFor(await call('openPlayer')),
    openGenerator: async () => pageFor(await call('openGenerator')),
    revealed: () => call('revealed'),
    // Resolves when the program has ended by itself.
    closed: (close) => new Promise((resolve) => {
      child.removeAllListeners('exit');
      child.on('exit', resolve);
      close().catch(() => {});
    }),
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) { resolve(); return; }
      child.removeAllListeners('exit');
      child.on('exit', resolve);
      child.kill();
    }),
  };
}

// Real input for page.input: a press at a point, a drag to the right, and typing.
const mouse = (type, x, y) => ({
  type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [],
});
const press = ({ x, y }) => [mouse('mouseDown', x, y), mouse('mouseUp', x, y)];
const dragRight = ({ x, y }, distance) => [
  mouse('mouseDown', x, y),
  ...Array.from({ length: distance }, (_, step) => mouse('mouseMove', x + step + 1, y)),
  mouse('mouseUp', x + distance, y),
];
// Presses, moves away over the given distances, and lets go.
const dragOver = ({ x, y }, distances) => [
  mouse('mouseDown', x, y),
  ...distances.map((distance) => mouse('mouseMove', x + distance, y)),
  mouse('mouseUp', x + distances.at(-1), y),
];
const typeKeys = (text) => [...text].flatMap((key) => {
  const keyCode = key === '\n' ? 'Return' : key;
  return ['keyDown', 'char', 'keyUp'].map((type) => ({ type, keyCode }));
});

// Imports fixtures exactly as the generator does and returns their asset ids.
async function createProject(root, files, blocksFor) {
  const store = createProjectStore(root);
  const project = await store.createProject('Browser test');
  const { media } = await store.registerMediaFiles(project.id, files.map((file) => path.join(FIXTURES, file)));
  const saved = await store.saveProject({
    id: project.id,
    sections: [{ id: 'media', title: 'Media', blocks: blocksFor(media.map((asset) => asset.id)) }],
  });
  return { store, project: saved };
}

async function exportProject(root, project) {
  const result = await exportReport({
    reportDocument: { schemaVersion: 1, title: 'Browser test', sections: project.sections },
    assets: project.media,
    projectRoot: root,
    outputDirectory: path.join(root, 'output'),
    reportName: project.id,
    outputKind: 'single-html',
  });
  return path.join(result.folderPath, result.reportFileName);
}

const track = (frames) => ({
  view: { showPoints: true, showLines: true },
  tracks: [{
    id: 'ball',
    name: 'Ball',
    color: '#ff0000',
    visible: true,
    startFrame: null,
    endFrame: null,
    points: frames.map((frame) => ({ frame, x: 0.5, y: 0.7 })),
  }],
});

module.exports = { FIXTURES, IPAD, createProject, createTestTemp, dragOver, dragRight, exportProject, skip, press, startElectron, track, typeKeys };
