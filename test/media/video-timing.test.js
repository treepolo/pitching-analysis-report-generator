'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { createTestTemp } = require('../project-temp');
const { readVideoTiming } = require('../../src/media/video-timing');

const fixture = (name) => path.join(__dirname, '..', 'fixtures', 'video', name);

test('constant frame rates are read from the file index', async () => {
  for (const [name, fps, count] of [['cfr-30.mp4', 30, 75], ['cfr-29.97.mp4', 30000 / 1001, 60], ['cfr-240.mp4', 240, 240]]) {
    const timing = await readVideoTiming(fixture(name));
    assert.ok(Math.abs(timing.fps - fps) < 1e-6, name);
    assert.deepEqual([timing.frameCount, timing.frameTiming, timing.frameTimes], [count, 'cfr', null], name);
  }
});

test('uneven recordings keep the time of every frame', async () => {
  const phone = await readVideoTiming(fixture('phone-29.97.mov'));
  assert.equal(phone.frameTiming, 'vfr');
  assert.equal(phone.frameTimes.length, 60);
  const dropped = await readVideoTiming(fixture('vfr-dropped.mp4'));
  assert.deepEqual(dropped.frameTimes.slice(5, 9), [0.166667, 0.2, 0.266667, 0.3]);
});

test('unsupported or damaged files report unknown timing', async () => {
  assert.equal(await readVideoTiming(fixture('unknown-timing.webm')), null);
  const root = await createTestTemp('video-timing-');
  try {
    const intact = await fs.readFile(fixture('cfr-30.mp4'));
    const index = intact.indexOf('stts');
    const damaged = Buffer.from(intact);
    damaged.writeUInt32BE(0xffffffff, index + 8);
    for (const [name, content] of [['empty.mp4', Buffer.alloc(0)], ['short.mp4', intact.subarray(0, 600)], ['damaged.mp4', damaged]]) {
      const file = path.join(root, name);
      await fs.writeFile(file, content);
      assert.equal(await readVideoTiming(file), null, name);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
