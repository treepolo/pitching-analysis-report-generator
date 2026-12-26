'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createDualFrameMap, createFrameClock } = require('../src/frame-clock');

const everyFrame = (count) => Array.from({ length: count }, (_, frame) => frame);

test('every frame survives the trip to a seek position and back', () => {
  for (const fps of [23.976, 24, 25, 30000 / 1001, 30, 50, 60, 119.88, 240, 1000]) {
    const clock = createFrameClock({ fps, frameCount: 5000 });
    for (const frame of everyFrame(5000)) {
      assert.equal(clock.indexAt(clock.seekTime(frame)), frame, `${fps} fps seek ${frame}`);
      const reported = Math.round((frame / fps) * 1e6) / 1e6;
      assert.equal(clock.indexStartingAt(reported), frame, `${fps} fps presented ${frame}`);
    }
  }
});

test('uneven frame times are used instead of the average rate', () => {
  const frameTimes = [0, 0.033, 0.067, 0.167, 0.2];
  const clock = createFrameClock({ fps: 20, frameTimes });
  assert.equal(clock.count, 5);
  assert.deepEqual(everyFrame(5).map((frame) => clock.indexAt(clock.seekTime(frame))), everyFrame(5));
  assert.equal(clock.indexAt(0.16), 2);
});

test('frame count falls back to the duration without inventing a frame', () => {
  assert.equal(createFrameClock({ fps: 30, duration: 3 }).count, 90);
  assert.equal(createFrameClock({ fps: 30, duration: 0.7 }).count, 21);
  assert.equal(createFrameClock({}).count, 0);
});

test('segment limits address its first and last frame', () => {
  const clock = createFrameClock({ fps: 30, frameCount: 90, duration: 3 });
  const bounds = clock.segmentBounds({ in: 10, out: 20 });
  assert.equal(clock.indexAt(bounds.startSeek), 10);
  assert.equal(clock.indexAt(bounds.endSeek), 20);
  assert.ok(Math.abs(bounds.end - 21 / 30) < 1e-9);
  assert.equal(clock.segmentBounds({ in: 0, out: 0 }).end, 3);
});

test('equal frame rates map one to one around the sync frames', () => {
  const clock = createFrameClock({ fps: 30000 / 1001, frameCount: 900 });
  const map = createDualFrameMap({ clocks: [clock, clock], sync: { leftFrame: 100, rightFrame: 160 } });
  assert.equal(map.count, 840);
  assert.equal(map.syncIndex, 100);
  for (const index of everyFrame(map.count)) {
    assert.deepEqual([map.sideFrame(0, index), map.sideFrame(1, index)], [index, index + 60]);
    assert.equal(map.indexForFrame(1, index + 60), index);
    assert.equal(map.positionAt(0, map.sideTime(0, index)), index);
  }
});

test('different frame rates advance both sides by the same time', () => {
  const slow = createFrameClock({ fps: 30, frameCount: 90 });
  const fast = createFrameClock({ fps: 240, frameCount: 480 });
  const map = createDualFrameMap({ clocks: [slow, fast], sync: { leftFrame: 3, rightFrame: 10 } });
  assert.equal(map.sideFrame(0, map.syncIndex), 3);
  assert.equal(map.sideFrame(1, map.syncIndex), 10);
  assert.equal(map.sideFrame(0, map.syncIndex + 8), 4);
  assert.equal(map.sideFrame(1, map.syncIndex + 8), 18);
  for (const index of everyFrame(map.count)) {
    assert.equal(map.sideFrame(1, map.indexForFrame(1, map.sideFrame(1, index))), map.sideFrame(1, index));
    assert.equal(map.positionAt(0, map.sideTime(0, index)), index);
  }
});

test('common limits narrow the shared range, and missing videos give no map', () => {
  const clock = createFrameClock({ fps: 30, frameCount: 90 });
  const map = createDualFrameMap({ clocks: [clock, clock], common: { in: 10, out: 30 } });
  assert.deepEqual([map.count, map.baseCount, map.starts, map.ends], [21, 90, [10, 10], [30, 30]]);
  assert.equal(createDualFrameMap({ clocks: [clock, null] }), null);
});
