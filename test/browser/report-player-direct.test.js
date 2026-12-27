'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { directVideoFactory } = require('../../src/export/direct-video');
const { readVideoTiming } = require('../../src/media/video-timing');
const { FIXTURES, IPAD, skip } = require('./harness');
const { openReport, single, comparison } = require('./report-player-suite')('direct');

for (const file of ['cfr-30.mp4', 'cfr-29.97.mp4', 'cfr-240.mp4', 'phone-29.97.mov', 'vfr-dropped.mp4']) {
  test(`direct: the report and the generator agree on every frame's time (${file})`, async () => {
    const source = path.join(FIXTURES, file);
    const table = await directVideoFactory().readFrameTable(new Blob([fs.readFileSync(source)]));
    const timing = await readVideoTiming(source);
    assert.equal(table.frames.length, timing.frameCount);
    table.frames.forEach(({ time }, frame) => {
      const expected = timing.frameTimes ? timing.frameTimes[frame] : frame / timing.fps;
      assert.ok(Math.abs(time - expected) < 0.05 / timing.fps, `frame ${frame}: ${time} instead of ${expected}`);
    });
    assert.ok(Math.abs(table.end - timing.durationSeconds) < 0.001);
  });
}

// Drags like a finger and notes each picture that appears on the way.
async function drag() {
  const shown = new Set();
  const { timeline } = report;
  const last = report.total() - 1;
  const pointer = (type, frame) => {
    timeline.value = String(frame);
    timeline.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true }));
    timeline.dispatchEvent(new Event(type === 'pointerup' ? 'change' : 'input', { bubbles: true }));
  };
  pointer('pointerdown', 0);
  for (let step = 1; step <= 60; step += 1) {
    pointer('pointermove', Math.round(last * 0.8 * Math.sin(step / 60 * Math.PI * 0.75)));
    await new Promise(requestAnimationFrame);
    report.videos.forEach((video, side) => shown.add(`${side}:${pictureOf(video)}`));
  }
  pointer('pointerup', Number(timeline.value));
  await report.settled();
  const ended = { shown: shown.size, target: Number(timeline.value), ...report.state() };
  report.click('toggle');
  await until(() => report.label() > ended.target + 5, 'playback to go on from there');
  return ended;
}

for (const [name, files, blocks] of [
  ['one video', ['cfr-240.mp4'], single()],
  ['compared videos', ['cfr-240.mp4', 'cfr-240.mp4'], comparison()],
]) {
  test(`direct: the picture follows the finger and ends exactly under it (${name})`, { skip }, async () => {
    const page = await openReport(files, blocks);
    const result = await page.run(drag);
    await page.close();
    assert.ok(result.shown >= 15 * files.length, `${result.shown} pictures on the way`);
    assert.equal(result.label, result.target);
    assert.deepEqual(result.pictures, files.map(() => result.target));
  });
}

for (const userAgent of [undefined, IPAD]) {
  test(`direct: every speed keeps its pace, its number and both sides together${userAgent ? ' on iPad' : ''}`, { skip }, async () => {
    const page = await openReport(['cfr-240.mp4', 'cfr-240.mp4'], comparison(), { userAgent });
    const speeds = await page.run(async () => {
      const input = report.shell.querySelector('[data-frame-shared-controls] [data-frame-rate-input]');
      const results = [];
      for (const rate of [1 / 64, 0.1, 0.5, 1]) {
        await report.goTo(20);
        input.value = String(rate);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await until(() => !input.disabled, 'the speed to be taken');
        report.click('toggle');
        await until(() => report.videos.every((video) => video.currentTime > 21 / 240), 'playback to move');
        const from = report.videos[0].currentTime;
        const started = performance.now();
        await sleep(500);
        const pace = (report.videos[0].currentTime - from) / ((performance.now() - started) / 1000);
        const apart = Math.abs(report.videos[0].currentTime - report.videos[1].currentTime) * 240;
        report.click('toggle');
        await report.settled();
        results.push({ rate, pace, apart, ...report.state() });
      }
      return results;
    });
    await page.close();
    for (const { rate, pace, apart, label, pictures } of speeds) {
      assert.ok(Math.abs(pace - rate) <= Math.max(0.2 * rate, 0.012), `speed ${rate} ran at ${pace}`);
      assert.ok(apart <= 6, `${apart} frames apart at speed ${rate}`);
      assert.deepEqual(pictures, [label, label]);
    }
  });
}

// Watches playback four times as fast, which passes 16 frames per screen refresh.
async function watchFast(slowDecoder) {
  if (slowDecoder) {
    // About 250 frames a second where 960 are wanted.
    const { decode, flush } = VideoDecoder.prototype;
    const queued = Object.getOwnPropertyDescriptor(VideoDecoder.prototype, 'decodeQueueSize').get;
    const waiting = new WeakMap();
    const lineOf = (decoder) => waiting.get(decoder) || { length: 0, last: Promise.resolve() };
    VideoDecoder.prototype.decode = function decodeSlowly(chunk) {
      const line = lineOf(this);
      waiting.set(this, line);
      line.length += 1;
      line.last = line.last.then(() => sleep(4)).then(() => {
        line.length -= 1;
        if (this.state === 'configured') decode.call(this, chunk);
      });
    };
    VideoDecoder.prototype.flush = function flushSlowly() { return lineOf(this).last.then(() => flush.call(this)); };
    Object.defineProperty(VideoDecoder.prototype, 'decodeQueueSize', {
      configurable: true, get() { return lineOf(this).length + queued.call(this); },
    });
  }
  const input = report.shell.querySelector('[data-frame-rate-input]');
  input.value = '4';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const [video] = report.videos;
  let shown = [];
  const note = (now, { mediaTime }) => { shown.push({ now, frame: Math.round(mediaTime * 240) }); video.requestVideoFrameCallback(note); };
  video.requestVideoFrameCallback(note);
  report.click('toggle');
  if (slowDecoder) { await sleep(2500); shown = []; }
  await sleep(1500);
  report.click('toggle');
  await report.settled();
  const steps = shown.slice(1).map(({ frame }, i) => frame - shown[i].frame).filter((step) => step > 0);
  return { steps, ...report.state() };
}

for (const slowDecoder of [false, true]) {
  test(`direct: fast playback leaves out frames evenly instead of leaping${slowDecoder ? ', once a slow decoder has seen it all' : ''}`, { skip }, async () => {
    const page = await openReport(['cfr-240.mp4'], single({ loop: { enabled: true } }));
    const { steps, label, pictures } = await page.run(watchFast, slowDecoder);
    await page.close();
    const sorted = [...steps].sort((left, right) => left - right);
    // 240 frames a second, four times as fast, on 60 pictures: 16 frames each.
    assert.ok(steps.length >= 30, `${steps.length} pictures in 1.5 seconds`);
    assert.ok(Math.abs(sorted[sorted.length >> 1] - 16) <= 2, `usually ${sorted[sorted.length >> 1]} frames apart`);
    assert.ok(sorted[Math.floor(sorted.length * 0.95)] <= 50, `leaps of ${sorted[Math.floor(sorted.length * 0.95)]} frames`);
    assert.deepEqual(pictures, [label]);
  });
}

test('direct: the highest speed still loops, and pausing it names the picture', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single({ loop: { enabled: true } }));
  const result = await page.run(async () => {
    const input = report.shell.querySelector('[data-frame-rate-input]');
    input.value = '64';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    report.click('toggle');
    await sleep(700);
    const playing = report.playing();
    report.click('toggle');
    await report.settled();
    return { before: playing, ...report.state() };
  });
  await page.close();
  assert.equal(result.before, true);
  assert.deepEqual([result.playing, ...result.pictures], [false, result.label]);
});

test('direct: when the decoder fails for good, the browser goes on from the same picture', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single());
  const result = await page.run(async () => {
    await report.goTo(12);
    VideoDecoder.prototype.decode = () => { throw new Error('broken'); };
    const direct = () => report.videos[0].directVideo;
    report.click('next');
    await report.settled();
    await report.goTo(30);
    await report.goTo(3);
    await until(() => !direct(), 'the browser to take over');
    await report.settled();
    report.click('next');
    await report.settled();
    return report.state();
  });
  await page.close();
  assert.deepEqual([result.label, ...result.pictures], [4, 4]);
});
