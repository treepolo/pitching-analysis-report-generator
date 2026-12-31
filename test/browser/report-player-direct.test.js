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
    const { left, width } = timeline.getBoundingClientRect();
    const clientX = left + width * frame / last; // touch devices go by this
    timeline.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, clientX }));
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

test('direct: one video follows the finger in Safari, which has a seek of its own for drags', { skip }, async () => {
  const page = await openReport(['cfr-240.mp4'], single(), {
    userAgent: IPAD,
    before: () => { HTMLMediaElement.prototype.fastSeek = function fastSeek() { this.nativeSeeks = (this.nativeSeeks || 0) + 1; }; },
  });
  const seen = await page.run(async () => {
    const [video] = report.videos;
    const shown = new Set();
    for (let i = 0; i < 60; i += 1) {
      report.timeline.value = String(i * 3);
      report.timeline.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(16);
      shown.add(pictureOf(video));
    }
    return { pictures: shown.size, native: video.nativeSeeks || 0 };
  });
  await page.close();
  assert.equal(seen.native, 0);
  assert.ok(seen.pictures > 8, `${seen.pictures} pictures while dragging`);
});

for (const [name, files, blocks] of [['one video', ['cfr-240.mp4'], single], ['compared videos', ['cfr-240.mp4', 'cfr-240.mp4'], comparison]]) {
  test(`direct: a slow finger on an iPad moves only forward, and ends where it lets go (${name})`, { skip }, async () => {
    const page = await openReport(files, blocks(), { userAgent: IPAD });
    const { x, y, width } = await page.run(async () => {
      const { timeline } = report;
      timeline.scrollIntoView({ block: 'center', behavior: 'instant' });
      await report.goTo(Math.round(report.total() * 0.15));
      globalThis.positions = [];
      timeline.addEventListener('input', () => positions.push(Number(timeline.value)));
      const box = timeline.getBoundingClientRect();
      return { x: box.x, y: box.y + box.height / 2, width: box.width };
    });
    // From the thumb, where the browser would take part.
    const points = Array.from({ length: 80 }, (_, i) => ({ x: Math.round(x + 10 + (width - 20) * 0.15 + i / 2), y: Math.round(y) }));
    await page.touch(points);
    const { positions, total, label } = await page.run(async () => {
      await report.settled();
      return { positions, total: report.total(), label: report.label() };
    });
    await page.close();
    assert.ok(new Set(positions).size > 5);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
    assert.equal(label, Math.round((points.at(-1).x - x) / width * (total - 1)));
  });
}

test('direct: dragging compared videos on an iPad stays within its small memory', { skip }, async () => {
  const page = await openReport(['cfr-240.mp4', 'cfr-240.mp4'], comparison(), { userAgent: IPAD });
  const { peak, ...ended } = await page.run(`async () => {
    let bytes = 0;
    let peak = 0;
    const make = window.createImageBitmap;
    window.createImageBitmap = async (...values) => {
      const bitmap = await make(...values);
      const size = bitmap.width * bitmap.height * 4;
      const close = bitmap.close.bind(bitmap);
      bytes += size;
      peak = Math.max(peak, bytes);
      bitmap.close = () => { bytes -= size; close(); };
      return bitmap;
    };
    const ended = await (${drag})();
    return { peak, ...ended };
  }`);
  await page.close();
  assert.ok(peak > 0 && peak <= 85e6, `${Math.round(peak / 1e6)} MB of previews`);
  assert.deepEqual(ended.pictures, [ended.target, ended.target]);
});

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

test('direct: racing past many videos starts few decoders, and every video still works', { skip }, async () => {
  // Decoders that take their time to start, as those of graphics cards do.
  const slowStart = () => {
    globalThis.decoders = { made: 0, open: 0, most: 0 };
    const { VideoDecoder: Original } = globalThis;
    globalThis.VideoDecoder = class extends Original {
      constructor({ output, error }) {
        const ready = performance.now() + 400;
        super({ error, output: (picture) => setTimeout(() => output(picture), Math.max(0, ready - performance.now())) });
        this.ready = ready;
        decoders.made += 1;
        decoders.open += 1;
        decoders.most = Math.max(decoders.most, decoders.open);
      }

      async flush() {
        await super.flush();
        await new Promise((resolve) => { setTimeout(resolve, Math.max(0, this.ready - performance.now()) + 5); });
      }

      close() { decoders.open -= 1; super.close(); }
    };
  };
  const files = Array(12).fill('cfr-30.mp4');
  const blocks = (ids) => ids.map((mediaAssetId, index) => ({
    id: `video-${index}`, type: 'singleVideo', label: `Video ${index}`, mediaAssetId, segmentUnit: 'frames',
  }));
  // Everything on the page is wanted at once, the worst case for the decoders.
  const page = await openReport(files, blocks, { before: slowStart, everything: true });
  const result = await page.run(async () => {
    const shells = [...document.querySelectorAll('[data-native-frame-player-block]')];
    const ready = (shell) => !shell.querySelector('[data-frame-action="toggle"]').disabled;
    await until(() => shells.every(ready), 'every video to show its first picture', 20000);
    await sleep(300);
    const shown = shells.map((shell) => pictureOf(shell.querySelector('[data-player-video]')));
    return { shown, ...decoders };
  });
  await page.close();
  assert.deepEqual(result.shown, files.map(() => 0));
  assert.ok(result.most <= 2, `${result.most} decoders at once`);
  assert.ok(result.made <= 2 * files.length, `${result.made} decoders for ${files.length} videos`);
});

test('direct: videos scrolled past are left alone until the reader comes back', { skip }, async () => {
  const blocks = (ids) => ids.map((mediaAssetId, index) => ({
    id: `video-${index}`, type: 'singleVideo', label: `Video ${index}`, mediaAssetId, segmentUnit: 'frames',
  }));
  const page = await openReport(Array(10).fill('cfr-30.mp4'), blocks);
  const result = await page.run(async () => {
    const videos = [...document.querySelectorAll('[data-player-video]')];
    const unpacked = (video) => video.directVideo === true;
    // Too quick for anything between to have its turn.
    videos.at(5).scrollIntoView({ block: 'center', behavior: 'instant' });
    await new Promise(requestAnimationFrame);
    videos.at(-1).scrollIntoView({ block: 'center', behavior: 'instant' });
    await until(() => unpacked(videos.at(-1)), 'the last video');
    await sleep(300);
    const passed = unpacked(videos.at(3));
    videos.at(3).scrollIntoView({ block: 'center', behavior: 'instant' });
    await until(() => unpacked(videos.at(3)), 'the video to load on return');
    return passed;
  });
  await page.close();
  assert.equal(result, false);
});

test('direct: a video off the screen keeps only a small picture, and is sharp again on return', { skip }, async () => {
  const blocks = (ids) => ids.map((mediaAssetId, index) => ({
    id: `video-${index}`, type: 'singleVideo', label: `Video ${index}`, mediaAssetId, segmentUnit: 'frames',
  }));
  const page = await openReport(Array(8).fill('cfr-30.mp4'), blocks);
  const result = await page.run(async () => {
    await report.goTo(21);
    const [video] = report.videos;
    const canvas = () => video.parentElement.querySelector('[data-direct-picture]');
    const box = () => { const { width, height } = video.getBoundingClientRect(); return [width, height]; };
    const before = { size: canvas().width, box: box(), source: video.currentSrc };
    scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
    await until(() => canvas().width < before.size, 'the picture to shrink');
    const away = { box: box(), label: report.label() };
    await until(() => document.querySelectorAll('[data-tree-polo-inline-video-payload]').length === 0, 'every video to be unpacked');
    report.shell.scrollIntoView({ block: 'center', behavior: 'instant' });
    await until(() => canvas().width === before.size, 'the sharp picture');
    await report.settled();
    const back = report.state();
    report.click('next');
    await report.settled();
    return { before, away, back, stepped: report.state() };
  });
  await page.close();
  assert.equal(result.before.source, '', 'the browser must not load the file a second time');
  assert.deepEqual(result.away, { box: result.before.box, label: 21 });
  assert.deepEqual([result.back.label, ...result.back.pictures], [21, 21]);
  assert.deepEqual([result.stepped.label, ...result.stepped.pictures], [22, 22]);
});

test('direct: a slow decoder shows compared videos up to their end, in every loop', { skip }, async () => {
  const page = await openReport(['cfr-240.mp4', 'cfr-240.mp4'], comparison({ loop: { enabled: true } }));
  const sides = await page.run(`async () => {
    const seen = report.videos.map(() => []);
    report.videos.forEach((video, side) => {
      const note = (now, { mediaTime }) => { seen[side].push(Math.round(mediaTime * 240)); video.requestVideoFrameCallback(note); };
      video.requestVideoFrameCallback(note);
    });
    await (${watchFast})(true);
    return seen;
  }`);
  await page.close();
  for (const pictures of sides) {
    const ends = pictures.filter((frame, i) => pictures[i + 1] < frame - 60).slice(1, -1);
    assert.ok(ends.length >= 5, `${ends.length} loops`);
    assert.ok(ends.every((frame) => frame >= 180), `loops ended at ${ends}`);
  }
});

test('direct: compared videos in a short loop go on, and pause whenever asked', { skip }, async () => {
  const page = await openReport(['cfr-240.mp4', 'cfr-240.mp4'], comparison({ loop: { enabled: true }, commonSegment: { in: 60, out: 120 } }));
  const { looping, rounds } = await page.run(async () => {
    report.click('toggle');
    await sleep(1200);
    const looping = report.playing();
    report.click('toggle');
    await report.settled();
    const rounds = [];
    for (let round = 0; round < 16; round += 1) {
      report.click('toggle');
      await sleep(230 + round * 9); // around the first return to the start
      report.click('toggle');
      await sleep(150);
      await report.settled();
      rounds.push(report.state());
    }
    return { looping, rounds };
  });
  await page.close();
  assert.equal(looping, true);
  for (const { label, pictures, playing } of rounds) {
    assert.equal(playing, false);
    assert.deepEqual(pictures, [label + 60, label + 60]);
  }
});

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

test('direct: a seek right after a change of speed is not lost', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single());
  const arrived = await page.run(async () => {
    const [video] = report.videos;
    await sleep(300); // at rest
    const seeked = new Promise((resolve) => { video.addEventListener('seeked', () => resolve(true), { once: true }); });
    video.playbackRate = 0.25;
    video.currentTime = 1;
    return Promise.race([seeked, sleep(1500)]);
  });
  await page.close();
  assert.equal(arrived, true);
});
