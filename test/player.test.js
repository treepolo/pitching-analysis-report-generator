'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { build } = require('../player/setup');
const { createMemory } = require('../player/memory');
const { toneCurve } = require('../player/tone');
const { EXTENSIONS, registryFile, removalFile } = require('../player/windows');

test('the picture settings leave the picture alone at zero and never turn it over', () => {
  toneCurve().forEach((tone, i) => assert.ok(Math.abs(tone - i / 255) < 1e-9));
  for (const name of ['brightness', 'exposure', 'contrast', 'shadows', 'highlights']) {
    for (const value of name === 'exposure' ? [-3, 3] : [-100, 100]) {
      const curve = toneCurve({ [name]: value });
      assert.ok(curve.every((tone, i) => tone >= 0 && tone <= 1 && (i === 0 || tone >= curve[i - 1] - 1e-9)), `${name} ${value}`);
      if (name !== 'contrast') assert.ok(value > 0 ? curve[128] > 0.502 : curve[128] < 0.502, `${name} ${value}`);
    }
  }
});

test('shadows and highlights act on their own end', () => {
  const change = (settings, at) => toneCurve(settings)[at] - at / 255;
  assert.ok(change({ shadows: 100 }, 50) > 4 * change({ shadows: 100 }, 200));
  assert.ok(change({ highlights: -100 }, 230) < 10 * change({ highlights: -100 }, 60));
});

test('Windows learns which program opens the videos, and can forget it again', () => {
  const text = registryFile('C:\\Users\\小樹\\Programs\\TREEPOLO Player', { noSandbox: true });
  assert.ok(text.startsWith('Windows Registry Editor Version 5.00\r\n\r\n['));
  assert.ok(text.includes('@="\\"C:\\\\Users\\\\小樹\\\\Programs\\\\TREEPOLO Player\\\\TreepoloPlayer.exe\\" --no-sandbox \\"%1\\""'));
  for (const type of EXTENSIONS) {
    assert.ok(text.includes(`\r\n".${type}"="TreepoloPlayer.Video"`));
    assert.ok(removalFile().includes(`\\.${type}\\OpenWithProgids]\r\n"TreepoloPlayer.Video"=-`));
  }
  // Never the whole key of a file type: other programs are registered there, too.
  assert.ok(!/\[-[^\]]*\\\.\w+/u.test(removalFile()));
});

test('the installed folder holds the program, and installing again renews it', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '播放器-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const electron = path.join(root, 'dist');
  fs.mkdirSync(path.join(electron, 'resources'), { recursive: true });
  for (const name of ['electron.exe', 'version', 'resources/default_app.asar']) fs.writeFileSync(path.join(electron, name), name);
  const folder = path.join(root, 'TREEPOLO Player');
  const app = path.join(folder, 'resources', 'app');
  build(electron, folder);
  fs.writeFileSync(path.join(app, 'player', 'old.js'), '');
  build(electron, folder);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['TreepoloPlayer.exe', 'resources', 'version']);
  assert.deepEqual(fs.readdirSync(path.join(folder, 'resources')), ['app']);
  assert.equal(fs.existsSync(path.join(app, 'player', 'old.js')), false);
  assert.ok(fs.existsSync(path.join(app, JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')).main)));
  assert.ok(fs.existsSync(path.join(app, 'src', 'export', 'direct-video.js')));
});

function fakeStorage(room = Infinity) {
  const items = new Map();
  return {
    items,
    get length() { return items.size; },
    key: (i) => [...items.keys()][i],
    getItem: (name) => items.get(name) ?? null,
    removeItem: (name) => items.delete(name),
    setItem(name, value) {
      if (!items.has(name) && items.size >= room) throw new Error('QuotaExceededError');
      items.set(name, value);
    },
  };
}

test('a first comparison takes over the picture and the sound of the left video, not its place', () => {
  const storage = fakeStorage();
  createMemory(storage, ['a']).save({ volume: 30, tone: { brightness: 5 }, frame: 90, part: { in: 3, out: 9 } });
  assert.deepEqual(createMemory(storage, ['a', 'b']).load(), { tone: { brightness: 5 }, volume: 30 });
  assert.deepEqual(createMemory(storage, ['b', 'a']).load(), {});
  createMemory(storage, ['a', 'b']).save({ volume: 60 });
  assert.equal(createMemory(storage, ['a', 'b']).load().volume, 60);
  assert.equal(createMemory(storage, ['a']).load().volume, 30);
});

test('when the storage is full the videos not seen for longest are forgotten, and broken records do no harm', () => {
  const storage = fakeStorage(20);
  for (let i = 0; i < 25; i += 1) createMemory(storage, [`v${i}`], () => i).save({ volume: i });
  assert.deepEqual(createMemory(storage, ['v24']).load(), { volume: 24, at: 24 });
  assert.deepEqual(createMemory(storage, ['v0']).load(), {});
  storage.items.set('video:x', '{');
  assert.deepEqual(createMemory(storage, ['x']).load(), {});
});
