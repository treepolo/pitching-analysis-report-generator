'use strict';

// How the installed player is made known to Windows, for the current user only.
const path = require('node:path');

const NAME = 'TREEPOLO Player';
const APP_ID = 'Treepolo.Player';
const EXE = 'TreepoloPlayer.exe';
const PROG_ID = 'TreepoloPlayer.Video';
// What the player's Chromium can open.
const EXTENSIONS = Object.freeze(['mp4', 'mov', 'm4v', 'webm', 'mkv']);
const NO_SANDBOX = '--no-sandbox';

const CLASSES = 'HKEY_CURRENT_USER\\Software\\Classes';
const OWN = 'HKEY_CURRENT_USER\\Software\\TreepoloPlayer';
const quoted = (text) => `"${text.replace(/[\\"]/gu, '\\$&')}"`;

// A file for "reg import".
function registryFile(folder, { noSandbox = false } = {}) {
  const command = `"${path.win32.join(folder, EXE)}"${noSandbox ? ` ${NO_SANDBOX}` : ''} "%1"`;
  const icon = path.win32.join(folder, 'resources', 'app', 'player', 'icon.ico');
  const application = `${CLASSES}\\Applications\\${EXE}`;
  const keys = [
    [`${CLASSES}\\${PROG_ID}`, { '@': '影片', FriendlyTypeName: '影片' }],
    [`${CLASSES}\\${PROG_ID}\\DefaultIcon`, { '@': icon }],
    [`${CLASSES}\\${PROG_ID}\\shell\\open\\command`, { '@': command }],
    [application, { FriendlyAppName: NAME }],
    [`${application}\\DefaultIcon`, { '@': icon }],
    [`${application}\\shell\\open\\command`, { '@': command }],
    [`${application}\\SupportedTypes`, Object.fromEntries(EXTENSIONS.map((type) => [`.${type}`, '']))],
    ...EXTENSIONS.map((type) => [`${CLASSES}\\.${type}\\OpenWithProgids`, { [PROG_ID]: '' }]),
    [`${OWN}\\Capabilities`, { ApplicationName: NAME, ApplicationDescription: '逐幀看影片的播放器', ApplicationIcon: icon }],
    [`${OWN}\\Capabilities\\FileAssociations`, Object.fromEntries(EXTENSIONS.map((type) => [`.${type}`, PROG_ID]))],
    ['HKEY_CURRENT_USER\\Software\\RegisteredApplications', { [NAME]: 'Software\\TreepoloPlayer\\Capabilities' }],
  ];
  return write(keys.map(([key, values]) => [`[${key}]`, ...Object.entries(values).map(([name, value]) => (
    `${name === '@' ? '@' : quoted(name)}=${quoted(value)}`))]));
}

const removalFile = () => write([
  [`[-${CLASSES}\\${PROG_ID}]`],
  [`[-${CLASSES}\\Applications\\${EXE}]`],
  ...EXTENSIONS.map((type) => [`[${CLASSES}\\.${type}\\OpenWithProgids]`, `${quoted(PROG_ID)}=-`]),
  [`[-${OWN}]`],
  ['[HKEY_CURRENT_USER\\Software\\RegisteredApplications]', `${quoted(NAME)}=-`],
]);

const write = (blocks) => `Windows Registry Editor Version 5.00\r\n\r\n${blocks.map((lines) => lines.join('\r\n')).join('\r\n\r\n')}\r\n`;

const shortcutFiles = (desktop, appData) => [
  path.join(desktop, `${NAME}.lnk`),
  path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${NAME}.lnk`),
];
const shortcuts = (noSandbox, exe, desktop, appData) => shortcutFiles(desktop, appData).map((file) => ({
  file,
  options: {
    target: exe,
    args: noSandbox ? NO_SANDBOX : '',
    cwd: path.dirname(exe),
    icon: path.join(__dirname, 'icon.ico'),
    iconIndex: 0,
    appUserModelId: APP_ID,
    description: NAME,
  },
}));

module.exports = { APP_ID, EXE, EXTENSIONS, NAME, NO_SANDBOX, registryFile, removalFile, shortcutFiles, shortcuts };
