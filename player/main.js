'use strict';

const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, shell } = require('electron');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readVideoTiming } = require('../src/media/video-timing');
const { APP_NAME, PARTS, renderPage } = require('./page');
const { APP_ID, EXTENSIONS, shortcuts } = require('./windows');

const ORIGIN = 'treepolo://player';
const CHUNK = 1 << 20;
const TYPES = { '.webm': 'video/webm', '.mkv': 'video/x-matroska' };

protocol.registerSchemesAsPrivileged([{
  scheme: 'treepolo', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);
app.setName(APP_NAME);
app.setAppUserModelId(APP_ID);

let window = null;
let videos = []; // { file, name, url, size, id, timing }
let opened = 0;

const filesIn = (args, folder) => args.filter((arg) => !arg.startsWith('-'))
  .map((arg) => path.resolve(folder, arg))
  .filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());

// Known by what is in it, so that it may be renamed and moved.
const SAMPLE = 1 << 16;
async function identify(file) {
  const handle = await fs.promises.open(file);
  try {
    const { size } = await handle.stat();
    const hash = createHash('sha256').update(String(size));
    for (const at of [0, Math.floor(size / 2), Math.max(0, size - SAMPLE)]) {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(SAMPLE), 0, SAMPLE, at);
      hash.update(buffer.subarray(0, bytesRead));
    }
    return { size, id: hash.digest('base64url').slice(0, 22) };
  } finally {
    await handle.close();
  }
}

async function show(files) {
  opened += 1;
  const turn = opened;
  const next = await Promise.all(files.slice(0, 2).map(async (file, i) => ({
    file,
    name: path.basename(file),
    url: `media/${turn}/${i}`,
    ...await identify(file),
    timing: await readVideoTiming(file).catch(() => null),
  })));
  if (turn !== opened || !window) return; // another one was opened meanwhile
  videos = next;
  await window.loadURL(`${ORIGIN}/?${turn}`).catch(() => {}); // replaced by a later one
}

// The parts of a video that the page asks for.
async function serveVideo(file, range) {
  const { size } = await fs.promises.stat(file);
  const [, from, to] = /^bytes=(\d+)-(\d*)$/u.exec(range ?? '') ?? [];
  const start = Number(from ?? 0);
  const end = Math.min(size, to ? Number(to) + 1 : size);
  if (start >= end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  const handle = await fs.promises.open(file);
  let at = start;
  const body = new ReadableStream({
    async pull(controller) {
      const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(Math.min(CHUNK, end - at)), 0, undefined, at);
      at += bytesRead;
      if (bytesRead > 0) controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
      if (bytesRead > 0 && at < end) return;
      controller.close();
      await handle.close();
    },
    cancel: () => handle.close(),
  });
  return new Response(body, {
    status: from === undefined ? 200 : 206,
    headers: {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'video/mp4',
      'Content-Length': String(end - start),
      'Accept-Ranges': 'bytes',
      ...(from === undefined ? {} : { 'Content-Range': `bytes ${start}-${end - 1}/${size}` }),
    },
  });
}

async function serve(request) {
  const { pathname } = new URL(request.url);
  if (pathname === '/') return new Response(renderPage(videos), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  if (PARTS[pathname]) return new Response(PARTS[pathname].body(), { headers: { 'Content-Type': PARTS[pathname].type } });
  const video = videos.find(({ url }) => `/${url}` === pathname);
  if (!video) return new Response(null, { status: 404 });
  return serveVideo(video.file, request.headers.get('range')).catch(() => new Response(null, { status: 404 }));
}

function createWindow() {
  window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 560,
    minHeight: 400,
    backgroundColor: '#0a0b0a',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  // What is remembered about the videos reaches the disk also if Windows ends abruptly.
  const keeping = setInterval(() => window.webContents.session.flushStorageData(), 5000);
  window.on('closed', () => clearInterval(keeping));
  window.on('closed', () => { window = null; });
}

function handle(channel, run) {
  ipcMain.handle(channel, (event, value) => {
    if (event.sender !== window?.webContents || !event.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error('Unknown sender');
    return run(value);
  });
}

function listen() {
  handle('choose', async (beside) => {
    const { filePaths } = await dialog.showOpenDialog(window, {
      properties: beside ? ['openFile'] : ['openFile', 'multiSelections'],
      filters: [{ name: '影片', extensions: EXTENSIONS }, { name: '所有檔案', extensions: ['*'] }],
    });
    if (filePaths.length > 0) void show(beside && videos.length > 0 ? [videos[0].file, filePaths[0]] : filePaths);
  });
  handle('drop', (paths) => {
    const files = filesIn(Array.isArray(paths) ? paths.map(String) : [], '/');
    if (files.length > 0) void show(files);
  });
  handle('copy', (text) => clipboard.writeText(text));
  handle('minimize', () => window.minimize());
  handle('close', () => window.close());
  handle('alone', () => { if (videos.length > 1) void show([videos[0].file]); });
}

const given = filesIn(process.argv.slice(process.defaultApp ? 2 : 1), process.cwd());

// Used by setup.js: does a window open on this computer, and make the shortcuts.
async function setUp() {
  const isProbe = process.argv.includes('--probe');
  if (!isProbe) {
    for (const { file, options } of shortcuts(process.argv.includes('--no-sandbox'), process.execPath, app.getPath('desktop'), app.getPath('appData'))) {
      shell.writeShortcutLink(file, 'create', options);
    }
    app.exit(0);
    return;
  }
  const probe = new BrowserWindow({ show: false });
  probe.webContents.on('render-process-gone', () => app.exit(3));
  await probe.loadURL(`${ORIGIN}/`).then(() => app.exit(0), () => app.exit(3));
}

const isSetup = process.argv.includes('--probe') || process.argv.includes('--shortcuts');
if (!isSetup && !app.requestSingleInstanceLock({ given })) app.quit();
else {
  app.on('second-instance', (_event, _args, _folder, { given: files }) => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
    if (files.length > 0) void show(files);
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    protocol.handle('treepolo', serve);
    if (isSetup) return setUp();
    Menu.setApplicationMenu(null);
    listen();
    createWindow();
    return show(given);
  });
}
