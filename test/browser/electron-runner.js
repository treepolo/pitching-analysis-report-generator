'use strict';

// Runs inside Electron. Opens pages for the browser tests and evaluates code in
// them. Started by harness.js, which talks to it over the process channel.
// "node --test" also loads every file in this folder; there is nothing to run then.
if (!process.versions.electron) return;

const path = require('node:path');
const { app, BrowserWindow, shell } = require('electron');

app.on('window-all-closed', () => {});
process.on('disconnect', () => app.exit(0));

const windows = new Map();
const revealed = [];
let nextWindowId = 1;

function track(window) {
  const id = nextWindowId;
  nextWindowId += 1;
  windows.set(id, window);
  window.webContents.setBackgroundThrottling(false);
  return id;
}

const commands = {
  async openReport({ url, userAgent, width = 1100, height = 900 }) {
    const window = new BrowserWindow({
      show: false,
      width,
      height,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true },
    });
    if (userAgent) window.webContents.setUserAgent(userAgent);
    await window.loadURL(url);
    return track(window);
  },
  revealed: () => revealed.splice(0),
  async openGenerator() {
    // Notes what would be shown in the file manager.
    shell.showItemInFolder = (file) => { revealed.push(file); };
    // The real application: PITCHING_PROJECT_ROOT selects the test project.
    const applicationRoot = path.join(__dirname, '..', '..');
    app.setAppPath(applicationRoot);
    require(path.join(applicationRoot, 'src', 'main.js'));
    for (;;) {
      const window = BrowserWindow.getAllWindows()[0];
      if (window && !window.webContents.isLoading() && window.webContents.getURL()) return track(window);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  },
  // The player opens its window by itself (see below).
  async openPlayer() {
    for (;;) {
      const window = BrowserWindow.getAllWindows()[0];
      if (window && !window.webContents.isLoading() && window.webContents.getURL()) return track(window);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  },
  evaluate: ({ id, code }) => windows.get(id).webContents.executeJavaScript(code, true),
  // Real mouse and keyboard input, unlike events dispatched in the page.
  async input({ id, events }) {
    const { webContents } = windows.get(id);
    webContents.focus();
    for (const event of events) {
      webContents.sendInputEvent(event);
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  },
  // A real finger that touches the first point, moves over the others and lets go.
  async touch({ id, points }) {
    const { debugger: device } = windows.get(id).webContents;
    device.attach('1.3');
    await device.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const send = async (type, touchPoints) => {
      await device.sendCommand('Input.dispatchTouchEvent', { type, touchPoints });
      await new Promise((resolve) => setTimeout(resolve, 16));
    };
    for (const [i, point] of points.entries()) await send(i === 0 ? 'touchStart' : 'touchMove', [point]);
    await send('touchEnd', []);
    device.detach();
  },
  close({ id }) {
    windows.get(id).destroy();
    windows.delete(id);
  },
};

// The player has to be there before Electron is ready.
if (process.env.TEST_PLAYER) require('../../player/main');

app.whenReady().then(() => {
  process.on('message', async ({ requestId, command, payload }) => {
    try {
      process.send({ requestId, value: await commands[command](payload) });
    } catch (error) {
      process.send({ requestId, error: String(error?.stack || error) });
    }
  });
  process.send({ ready: true });
});
