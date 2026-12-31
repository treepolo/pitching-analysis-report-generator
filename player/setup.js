'use strict';

// Installs the player for the current Windows user, or renews it; with "remove"
// it takes everything away again. Started by install-player.bat.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EXE, NAME, NO_SANDBOX, registryFile, removalFile } = require('./windows');

const ROOT = path.join(__dirname, '..');

// Not fs.cpSync: some versions of Node.js fail in it when a folder's name is not
// in Latin letters, as this project's is.
function copy(from, to) {
  if (!fs.statSync(from).isDirectory()) { fs.copyFileSync(from, to); return; }
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) copy(path.join(from, name), path.join(to, name));
}

// A copy of Electron under the player's name, with all of the program in it.
function build(electron, folder) {
  const isSameElectron = (file) => fs.existsSync(path.join(folder, EXE))
    && fs.existsSync(path.join(folder, file)) && fs.readFileSync(path.join(folder, file), 'utf8') === fs.readFileSync(path.join(electron, file), 'utf8');
  fs.mkdirSync(folder, { recursive: true });
  if (!isSameElectron('version')) {
    // Its version goes last, so that an interrupted copy is not taken for a whole one.
    for (const name of fs.readdirSync(electron).filter((entry) => entry !== 'version')) {
      copy(path.join(electron, name), path.join(folder, name === 'electron.exe' ? EXE : name));
    }
    fs.rmSync(path.join(folder, 'resources', 'default_app.asar'), { force: true });
    fs.copyFileSync(path.join(electron, 'version'), path.join(folder, 'version'));
  }
  const app = path.join(folder, 'resources', 'app');
  fs.rmSync(app, { recursive: true, force: true });
  for (const part of ['player', 'src']) copy(path.join(ROOT, part), path.join(app, part));
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'treepolo-player', productName: NAME, version, main: 'player/main.js' }));
}

function importRegistry(text) {
  const file = path.join(os.tmpdir(), `treepolo-player-${process.pid}.reg`);
  fs.writeFileSync(file, `\ufeff${text}`, 'utf16le');
  const { status } = spawnSync('reg.exe', ['import', file], { stdio: 'ignore' });
  fs.rmSync(file, { force: true });
  if (status !== 0) throw new Error('無法登記到 Windows。');
}

function install(folder) {
  const electron = path.join(ROOT, 'node_modules', 'electron', 'dist');
  if (!fs.existsSync(path.join(electron, 'electron.exe'))) throw new Error('找不到 Electron，請先啟動過一次產生器。');
  console.log('正在安裝…');
  build(electron, folder);
  const exe = path.join(folder, EXE);
  const opens = (...options) => spawnSync(exe, ['--probe', ...options], { timeout: 30000, stdio: 'ignore' }).status === 0;
  // Some computers cannot start Chromium's sandbox; the generator runs without it, too.
  const noSandbox = !opens();
  if (noSandbox && !opens(NO_SANDBOX)) throw new Error('播放器在這台電腦上打不開。');
  importRegistry(registryFile(folder, { noSandbox }));
  spawnSync(exe, ['--shortcuts', ...(noSandbox ? [NO_SANDBOX] : [])], { timeout: 30000, stdio: 'ignore' });
  console.log(`安裝好了。桌面上有「${NAME}」。`);
  console.log('接下來會打開 Windows 設定：把 .mp4、.mov 等選成這個播放器，就是預設了。');
  spawnSync('cmd.exe', ['/c', 'start', '', `ms-settings:defaultapps?registeredAppUser=${encodeURIComponent(NAME)}`], { stdio: 'ignore' });
}

function remove(folder) {
  importRegistry(removalFile());
  const { shortcutFiles } = require('./windows');
  const desktop = spawnSync('powershell.exe', ['-NoProfile', '-Command', "[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Environment]::GetFolderPath('Desktop')"], { encoding: 'utf8' }).stdout.trim();
  for (const file of shortcutFiles(desktop, process.env.APPDATA)) fs.rmSync(file, { force: true });
  fs.rmSync(folder, { recursive: true, force: true });
  console.log('已移除。');
}

if (require.main === module) {
  try {
    if (process.platform !== 'win32') throw new Error('只能在 Windows 上安裝。');
    const folder = path.join(process.env.LOCALAPPDATA, 'Programs', NAME);
    if (process.argv[2] === 'remove') remove(folder);
    else install(folder);
  } catch (error) {
    const isOpen = ['EBUSY', 'EPERM', 'EACCES'].includes(error.code);
    console.error(isOpen ? '請先關掉播放器，再執行一次。' : `沒有完成：${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { build };
