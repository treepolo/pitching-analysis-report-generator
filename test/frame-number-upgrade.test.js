'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { createFrameClock } = require('../src/frame-clock');
const { pictureShownFor, upgradeFrameNumbers } = require('../src/frame-number-upgrade');
const { createProjectStore } = require('../src/storage');
const { createTestTemp } = require('./project-temp');

const fixture = (name) => path.join(__dirname, 'fixtures', 'video', name);
const points = (frames) => frames.map((frame) => ({ frame, x: 0.1, y: 0.2 }));
const timing = (fps, frameCount) => ({ fps, frameCount, frameTimes: null, durationSeconds: frameCount / fps });

// Recorded by running the previous generator in Electron 37: entry n is the
// picture it showed while its label said frame n.
const RECORDED = [
  [30, [0, 1, 1, 3, 4, 4, 6, 7, 7, 9, 10, 10, 12, 13, 13, 15, 16, 16, 18, 19, 19, 21, 22, 22]],
  [30000 / 1001, [0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]],
  [60, [0, 1, 3, 6, 7, 9, 12, 13, 15, 18, 19, 21, 24, 25, 27, 30, 31, 33, 36, 37, 39, 42, 43, 45]],
  [240, [0, 7, 15, 24, 31, 39, 48, 55, 63, 72, 79, 87, 96, 103, 111, 120, 127, 135, 144, 151, 159, 168, 175, 183]],
];

test('old numbers map to the picture the previous generator really showed', () => {
  for (const [fps, pictures] of RECORDED) {
    const clock = createFrameClock({ fps, frameCount: 600 });
    assert.deepEqual(pictures.map((_, frame) => pictureShownFor(frame, clock)), pictures, `${fps} fps`);
  }
});

test('single-video points, limits and segments are converted together', () => {
  const [section] = upgradeFrameNumbers([{
    id: 's',
    blocks: [{
      id: 'b',
      type: 'singleVideo',
      mediaAssetId: 'fast',
      segment: { in: 3, out: 14 },
      annotations: { view: { showPoints: true }, tracks: [{ id: 't', startFrame: 3, endFrame: 9, points: points([3, 9]) }] },
    }, { id: 'text', type: 'text', content: 'unchanged' }],
  }], new Map([['fast', timing(240, 480)]]));
  const [video, text] = section.blocks;
  assert.deepEqual(video.segment, { in: 24, out: 119 });
  assert.deepEqual(video.annotations.tracks[0].points, points([24, 72]));
  assert.deepEqual([video.annotations.tracks[0].startFrame, video.annotations.tracks[0].endFrame], [24, 79]);
  assert.equal(text.content, 'unchanged');
});

test('neighbouring points are kept even when they were placed on the same picture', () => {
  const [section] = upgradeFrameNumbers([{
    blocks: [{ type: 'singleVideo', mediaAssetId: 'a', annotations: { tracks: [{ points: points([0, 1, 2, 3, 4, 5, 6]) }] } }],
  }], new Map([['a', timing(30, 90)]]));
  assert.equal(section.blocks[0].annotations.tracks[0].points.length, 7);
});

test('a comparison keeps its sync pictures and its common section in time', () => {
  const [section] = upgradeFrameNumbers([{
    blocks: [{
      type: 'comparisonVideo',
      left: { mediaAssetId: 'slow', segment: { in: 0, out: 0 } },
      right: { mediaAssetId: 'fast', segment: { in: 0, out: 0 } },
      sync: { leftFrame: 0, rightFrame: 15 },
      commonSegment: { in: 10, out: 29 },
    }],
  }], new Map([['slow', timing(30, 90)], ['fast', timing(240, 720)]]));
  const [block] = section.blocks;
  assert.deepEqual(block.sync, { leftFrame: 0, rightFrame: 120 });
  assert.deepEqual(block.commonSegment, { in: 80, out: 239 });
});

test('opening an old project backs up the original once and converts it once', async () => {
  const root = await createTestTemp('frame-upgrade-');
  try {
    const store = createProjectStore(root);
    const created = await store.createProject('Old project');
    const { media: [asset] } = await store.registerMediaFiles(created.id, [fixture('cfr-240.mp4')]);
    assert.deepEqual([asset.metadata.fps, asset.metadata.frameCount, asset.metadata.frameTiming], [240, 240, 'cfr']);
    await store.saveProject({
      id: created.id,
      sections: [{ id: 's', title: 'S', blocks: [{
        id: 'b', type: 'singleVideo', label: 'V', mediaAssetId: asset.id, segmentUnit: 'frames', segment: { in: 0, out: 14 },
      }] }],
    });
    const file = path.join(store.projectDirectory(created.id), 'project.json');
    const old = JSON.parse(await fs.readFile(file, 'utf8'));
    Object.assign(old.media[0].metadata, { fps: null, frameTiming: 'unknown' });
    delete old.media[0].metadata.frameCount;
    const original = JSON.stringify(old);
    await fs.writeFile(file, original);

    const opened = await store.openProject(created.id);
    assert.deepEqual(opened.sections[0].blocks[0].segment, { in: 0, out: 119 });
    assert.equal(opened.media[0].metadata.fps, 240);
    const folder = path.dirname(file);
    assert.equal(await fs.readFile(path.join(folder, opened.frameUpgradeBackup), 'utf8'), original);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).frameUpgradeBackup, undefined);

    const again = await store.openProject(created.id);
    assert.equal(again.frameUpgradeBackup, undefined);
    assert.deepEqual(again.sections, opened.sections);
    assert.equal((await fs.readdir(folder)).filter((name) => name.startsWith('project-before-frame-upgrade-')).length, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('an old project stays untouched when its frame rate cannot be read', async () => {
  const root = await createTestTemp('frame-upgrade-unreadable-');
  try {
    const store = createProjectStore(root);
    const created = await store.createProject('Old project');
    const { media: [asset] } = await store.registerMediaFiles(created.id, [fixture('unknown-timing.webm')]);
    await store.saveProject({
      id: created.id,
      sections: [{ id: 's', title: 'S', blocks: [{
        id: 'b', type: 'singleVideo', label: 'V', mediaAssetId: asset.id, segmentUnit: 'frames', segment: { in: 2, out: 14 },
      }] }],
    });
    const opened = await store.openProject(created.id);
    assert.equal(opened.frameUpgradeBackup, undefined);
    assert.deepEqual(opened.sections[0].blocks[0].segment, { in: 2, out: 14 });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
