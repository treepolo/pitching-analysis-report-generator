'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const test = require('node:test');
const {
  IPAD, createProject, createTestTemp, dragOver, dragRight, exportProject, press, skip, startElectron, track, typeKeys,
} = require('./harness');

// Every promise of the report's player, kept both by direct decoding and by the
// browser's own player that stands in where there is no decoder.
module.exports = function testReportPlayer(decoding) {
// Source frame shown by the n-th frame of each fixture.
const pictureAt = {
  'cfr-30.mp4': (frame) => frame,
  'cfr-29.97.mp4': (frame) => frame,
  'cfr-240.mp4': (frame) => frame,
  'phone-29.97.mov': (frame) => frame,
  // Every tenth picture, starting with the eighth, was dropped while recording.
  'vfr-dropped.mp4': (frame) => frame + Math.floor((frame + 2) / 9),
};

let root;
let electron;

test.before(async () => {
  if (skip) return;
  root = await createTestTemp('browser-report-');
  electron = await startElectron(root);
});
test.after(async () => {
  await electron?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10 });
});

// Installed in the page: drives the report the way a reader does.
async function installReport() {
  // Without waiting for the opening; it has a test of its own.
  await sleep(200);
  document.documentElement.classList.remove('open', 'hold');
  const shell = document.querySelector('[data-native-frame-player-block]');
  shell.scrollIntoView({ block: 'center', behavior: 'instant' });
  const control = (selector) => shell.querySelector(selector);
  globalThis.report = {
    shell,
    videos: [...shell.querySelectorAll('[data-player-video]')],
    click: (action) => control(`[data-frame-action="${action}"]`).click(),
    jump: (direction) => control(`[data-annotation-jump="${direction}"]`).click(),
    timeline: control('[data-frame-timeline]'),
    label: () => Number(control('[data-frame-current]').textContent.match(/\d+/u)?.[0]) - 1,
    total: () => Number(control('[data-frame-total]').textContent.match(/\d+/u)?.[0]),
    points: () => shell.querySelectorAll('.report-annotation-point').length,
    playing: () => report.videos.some((video) => !video.paused),
    settled: async () => {
      await until(() => !control('[data-frame-action="toggle"]').disabled
        && report.videos.every((video) => !video.seeking && video.readyState >= 2), 'the player to settle');
      await sleep(70);
    },
    async goTo(frame) {
      report.timeline.value = String(frame);
      report.timeline.dispatchEvent(new Event('input', { bubbles: true }));
      report.timeline.dispatchEvent(new Event('change', { bubbles: true }));
      await report.settled();
    },
    state: () => ({
      label: report.label(),
      pictures: report.videos.map(pictureOf),
      points: report.points(),
      playing: report.playing(),
    }),
  };
  return report.settled();
}

// Imitates the slow seeks measured on a real iPad (about 210 ms).
function slowDownSeeks() {
  const position = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  const seeking = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'seeking');
  const waiting = new WeakMap();
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    configurable: true,
    get() { return waiting.has(this) ? waiting.get(this).time : position.get.call(this); },
    set(time) {
      if (waiting.has(this)) clearTimeout(waiting.get(this).timer);
      const timer = setTimeout(() => { waiting.delete(this); position.set.call(this, time); }, 210);
      waiting.set(this, { time, timer });
    },
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'seeking', {
    configurable: true,
    get() { return waiting.has(this) || seeking.get.call(this); },
  });
}

// WebKit announces the picture of a paused seek up to 0.2 s after showing it, and
// reports the sought position instead of that picture's own start time.
function reportFramesLikeWebKit() {
  const request = HTMLVideoElement.prototype.requestVideoFrameCallback;
  HTMLVideoElement.prototype.requestVideoFrameCallback = function requestLate(callback) {
    return request.call(this, (now, metadata) => {
      if (!this.paused) { callback(now, metadata); return; }
      const mediaTime = this.currentTime;
      setTimeout(() => callback(now, { ...metadata, mediaTime }), 200);
    });
  };
}

async function openReport(files, blocksFor, { before, everything = false, opening = false, ...options } = {}) {
  const { project } = await createProject(root, files, blocksFor);
  const file = await exportProject(root, project);
  const setup = [before, decoding === 'browser' && (() => { delete globalThis.VideoDecoder; })].filter(Boolean);
  // Without an observer, all videos are unpacked right away instead of when they come near.
  if (everything) setup.push(() => { delete globalThis.IntersectionObserver; });
  const html = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, html.replace('<head>', () => `<head><script>${setup.map((run) => `(${run})();`).join('')}</script>`));
  const page = await electron.openReport(file, options);
  if (opening) return page;
  await page.run(installReport);
  const direct = await page.run(() => report.videos.every((video) => video.directVideo === true));
  assert.equal(direct, decoding === 'direct' && !files.includes('unknown-timing.webm'), 'the videos are shown the way this suite is about');
  return page;
}

const single = (settings = {}) => ([mediaAssetId]) => [{
  id: 'video', type: 'singleVideo', label: 'Video', mediaAssetId, segmentUnit: 'frames', ...settings,
}];
const comparison = (settings = {}) => ([left, right]) => [{
  id: 'video',
  type: 'comparisonVideo',
  label: 'Videos',
  ...settings,
  left: { mediaAssetId: left, segmentUnit: 'frames', ...settings.left },
  right: { mediaAssetId: right, segmentUnit: 'frames', ...settings.right },
}];
const range = (start, end) => Array.from({ length: end - start }, (_, index) => start + index);

for (const [file, count] of [
  ['cfr-30.mp4', 75], ['cfr-29.97.mp4', 60], ['cfr-240.mp4', 240], ['phone-29.97.mov', 60], ['vfr-dropped.mp4', 50],
]) {
  test(`report: every step shows the numbered picture and its annotation (${file})`, { skip }, async () => {
    const page = await openReport([file], single({ annotations: track(range(0, count)) }));
    const result = await page.run(async (steps) => {
      const seen = [report.state()];
      for (let step = 0; step < steps; step += 1) {
        report.click('next');
        await report.settled();
        seen.push(report.state());
      }
      report.click('previous');
      await report.settled();
      return { seen, back: report.state(), total: report.total() };
    }, 24);
    await page.close();
    assert.equal(result.total, count);
    const expected = (frame) => ({ label: frame, pictures: [pictureAt[file](frame)], points: frame + 1, playing: false });
    assert.deepEqual(result.seen, range(0, 25).map(expected));
    assert.deepEqual(result.back, expected(23));
  });
}

test('report: pausing names the picture on screen and the next step moves one frame', { skip }, async () => {
  for (const file of ['cfr-30.mp4', 'cfr-240.mp4']) {
    const page = await openReport([file], single());
    const rounds = await page.run(async () => {
      const seen = [];
      for (let round = 0; round < 6; round += 1) {
        report.click('toggle');
        await sleep(120 + round * 41);
        report.click('toggle');
        await sleep(100);
        await report.settled();
        const paused = report.state();
        report.click('next');
        await report.settled();
        seen.push({ paused, stepped: report.state() });
      }
      return seen;
    });
    await page.close();
    for (const { paused, stepped } of rounds) {
      assert.deepEqual(paused.pictures, [paused.label], `${file} paused`);
      assert.deepEqual([stepped.label, ...stepped.pictures], [paused.label + 1, paused.label + 1], `${file} stepped`);
    }
  }
});

test('report: annotation jumps land on every annotated frame with its point visible', { skip }, async () => {
  const frames = [2, 5, 11, 20, 23, 38];
  const page = await openReport(['cfr-30.mp4'], single({ annotations: track(frames) }));
  const seen = await page.run(async (count) => {
    const states = [];
    for (let index = 0; index < count; index += 1) {
      report.jump('next');
      await report.settled();
      states.push(report.state());
    }
    return states;
  }, frames.length);
  await page.close();
  assert.deepEqual(seen, frames.map((frame, index) => ({
    label: frame, pictures: [frame], points: index + 1, playing: false,
  })));
});

test('report: a jump on one side of a comparison moves both videos', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4', 'cfr-30.mp4'], comparison({
    sync: { leftFrame: 5, rightFrame: 8 },
    left: { annotations: track([10, 22, 40]) },
  }));
  const seen = await page.run(async () => {
    const states = [];
    for (let index = 0; index < 3; index += 1) {
      report.jump('next');
      await report.settled();
      states.push(report.state().pictures);
    }
    return states;
  });
  await page.close();
  assert.deepEqual(seen, [[10, 13], [22, 25], [40, 43]]);
});

test('report: videos with different frame rates stay at the same moment', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4', 'cfr-240.mp4'], comparison());
  const result = await page.run(async () => {
    const pictures = [];
    for (const position of [0, 1, 7, 8, 9, 100]) {
      await report.goTo(position);
      pictures.push([position, ...report.state().pictures]);
    }
    await report.goTo(0);
    report.click('toggle');
    await sleep(500);
    const gap = Math.abs(report.videos[0].currentTime - report.videos[1].currentTime);
    return { pictures, gap, playing: report.playing() };
  });
  await page.close();
  assert.deepEqual(result.pictures, [[0, 0, 0], [1, 0, 1], [7, 0, 7], [8, 1, 8], [9, 1, 9], [100, 12, 100]]);
  assert.equal(result.playing, true);
  assert.ok(result.gap < 0.05, `left and right are ${result.gap}s apart`);
});

test('report on iPad: annotations match the picture although WebKit reports it late', { skip }, async () => {
  const options = { before: reportFramesLikeWebKit, userAgent: IPAD };
  const page = await openReport(['cfr-30.mp4', 'cfr-240.mp4'], comparison({ left: { annotations: track(range(0, 75)) } }), options);
  const seen = await page.run(async () => {
    const states = [];
    for (const position of [1, 7, 8, 20, 100, 101]) {
      await report.goTo(position);
      const early = report.points() - 1;
      await sleep(300);
      states.push([report.state().pictures[0], early, report.points() - 1]);
    }
    return states;
  });
  await page.close();
  assert.deepEqual(seen, [0, 0, 1, 2, 12, 12].map((picture) => [picture, picture, picture]));
});

test('report: a segment stops on its last frame, and looping stays inside it', { skip }, async () => {
  const segment = { in: 10, out: 25 };
  const stopping = await openReport(['cfr-30.mp4'], single({ segment, loop: { enabled: false } }));
  const stopped = await stopping.run(async () => {
    report.click('toggle');
    await sleep(100);
    await until(() => !report.playing(), 'the segment to end');
    await report.settled();
    const end = report.state();
    report.click('toggle');
    await sleep(250);
    return { end, replaying: report.playing() };
  });
  await stopping.close();
  assert.deepEqual(stopped.end, { label: 25, pictures: [25], points: 0, playing: false });
  assert.equal(stopped.replaying, true);

  for (const userAgent of [undefined, IPAD]) {
    const looping = await openReport(['cfr-30.mp4'], single({ segment, loop: { enabled: true } }), { userAgent });
    const seen = await looping.run(async () => {
      const pictures = [];
      report.click('toggle');
      const started = performance.now();
      while (performance.now() - started < 1800) {
        pictures.push(pictureOf(report.videos[0]));
        await new Promise(requestAnimationFrame);
      }
      return pictures;
    });
    await looping.close();
    const wraps = seen.filter((picture, index) => index > 0 && picture < seen[index - 1]).length;
    assert.ok(wraps >= 2, `looped ${wraps} times`);
    assert.ok(Math.min(...seen) >= 10 && Math.max(...seen) <= 26, `showed ${Math.min(...seen)}-${Math.max(...seen)}`);
  }
});

for (const [device, userAgent] of [['report', undefined], ['report on iPad', IPAD]]) {
  test(`${device}: the pause button works while the video returns to its start`, { skip }, async () => {
    const page = await openReport(['cfr-30.mp4'], single({ loop: { enabled: true } }), { userAgent });
    const result = await page.run(async () => {
      const toggle = report.shell.querySelector('[data-frame-action="toggle"]');
      await report.goTo(report.total() - 3);
      const ended = new Promise((resolve) => { report.videos[0].addEventListener('ended', resolve, { once: true }); });
      report.click('toggle');
      await ended;
      const pressed = toggle.getAttribute('aria-pressed');
      report.click('toggle');
      await sleep(300);
      await report.settled();
      const { label, pictures, playing } = report.state();
      report.click('toggle');
      await sleep(400);
      return { pressed, playing, label, pictures, again: report.playing() };
    });
    await page.close();
    assert.deepEqual([result.pressed, result.playing, result.again], ['true', false, true]);
    assert.deepEqual(result.pictures, [result.label]);
  });
}

// The browser's player on Apple devices pauses for every loop; direct decoding does not.
if (decoding === 'browser') {
test('report on iPad: touching the timeline during a loop rewind keeps the video paused', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single({ segment: { in: 0, out: 20 }, loop: { enabled: true } }), { userAgent: IPAD });
  await page.run(slowDownSeeks);
  const result = await page.run(async () => {
    const { runtime } = report.shell.querySelector('[data-native-frame-player]').__nativeFramePlayerActions;
    report.click('toggle');
    await until(() => runtime.loopTransition, 'the loop rewind');
    const box = report.timeline.getBoundingClientRect();
    report.timeline.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, clientX: box.left + box.width * 0.2, clientY: box.top + 5,
    }));
    const held = Number(report.timeline.value);
    await sleep(800);
    return { held, label: report.label(), playing: report.playing() };
  });
  await page.close();
  assert.ok(result.held > 5, 'the timeline follows the finger');
  assert.equal(result.playing, false);
  assert.equal(result.label, result.held);
});

test('report on iPad: loops keep running and pause works with slow seeks', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single({ segment: { in: 0, out: 20 }, loop: { enabled: true } }), { userAgent: IPAD });
  await page.run(slowDownSeeks);
  const result = await page.run(async () => {
    const { runtime } = report.shell.querySelector('[data-native-frame-player]').__nativeFramePlayerActions;
    report.click('toggle');
    let pausedWhileRewinding = true;
    for (let loop = 0; loop < 2; loop += 1) {
      await until(() => runtime.loopTransition, 'a loop rewind');
      pausedWhileRewinding &&= !report.playing();
      await until(() => !runtime.loopTransition, 'the loop to resume');
    }
    const resumed = report.playing();
    await until(() => runtime.loopTransition, 'a loop rewind');
    report.click('toggle');
    await sleep(700);
    return { pausedWhileRewinding, resumed, playing: report.playing() };
  });
  await page.close();
  assert.deepEqual(result, { pausedWhileRewinding: true, resumed: true, playing: false });
});
}

test('report: annotations follow the picture while a segment loops', { skip }, async () => {
  for (const userAgent of [undefined, IPAD]) {
    const page = await openReport(['cfr-30.mp4'], single({
      annotations: track(range(0, 75)), segment: { in: 0, out: 20 }, loop: { enabled: true },
    }), { userAgent });
    const distances = await page.run(async () => {
      const seen = [];
      report.click('toggle');
      const started = performance.now();
      while (performance.now() - started < 2000) {
        await new Promise(requestAnimationFrame);
        const apart = Math.abs(report.points() - 1 - pictureOf(report.videos[0]));
        // From the last of the 21 looped frames to the first is one step, not 20.
        seen.push(Math.min(apart, 21 - apart));
      }
      return seen;
    });
    await page.close();
    // The overlay may be one screen refresh behind the video, never more.
    assert.ok(Math.max(...distances) <= 1, `annotation was ${Math.max(...distances)} frames off`);
  }
});

for (const [name, files, blocks, options] of [
  ['one video', ['cfr-30.mp4'], single({ loop: { enabled: true } }), {}],
  ['compared videos', ['cfr-30.mp4', 'cfr-30.mp4'], comparison(), {}],
  ['one video on iPad', ['cfr-30.mp4'], single({ loop: { enabled: true } }), { userAgent: IPAD }],
]) {
  test(`report: a speed can be typed and dragged to with a real mouse and keyboard (${name})`, { skip }, async () => {
    const page = await openReport(files, blocks, options);
    const at = await page.run(() => {
      const last = (selector) => [...report.shell.querySelectorAll(selector)].pop();
      const slider = last('[data-frame-rate]');
      globalThis.speed = { input: last('[data-frame-rate-input]'), slider, seen: [] };
      slider.addEventListener('input', () => speed.seen.push(Number(speed.input.value)));
      slider.scrollIntoView({ block: 'center', behavior: 'instant' });
      const point = (element, part) => {
        const box = element.getBoundingClientRect();
        return { x: box.left + box.width * part, y: box.top + box.height / 2 };
      };
      return { input: point(speed.input, 0.2), slider: point(slider, 0.5), toggle: point(last('[data-frame-action="toggle"]'), 0.5) };
    });
    const shown = () => page.run(async () => { await sleep(150); return [speed.input.value, Number(speed.slider.value).toFixed(2)]; });
    for (const playing of [false, true]) {
      if (playing) await page.input(press(at.toggle));
      for (const [typed, exponent] of [['0.5', '-1.00'], ['8', '3.00'], ['12', '3.58'], ['1', '0.00']]) {
        await page.input([...press(at.input), ...typeKeys(typed)]);
        assert.deepEqual(await shown(), [typed, exponent], 'while typing');
        await page.input(typeKeys('\n'));
        assert.deepEqual(await shown(), [typed, exponent], 'after Enter');
      }
    }
    await page.input(dragRight(at.slider, 150));
    const seen = await page.run(() => speed.seen);
    await page.close();
    assert.ok(seen.includes(2) && seen.includes(3), `dragged past whole speeds: ${seen}`);
    const between = new Set(seen.filter((rate) => rate > 1 && rate < 2));
    assert.ok(between.size >= 15, `only ${[...between]} between 1 and 2`);
  });
}

for (const [name, files, blocks, options] of [
  ['one video', ['cfr-240.mp4'], single({ loop: { enabled: true } }), {}],
  ['compared videos', ['cfr-240.mp4', 'cfr-240.mp4'], comparison(), {}],
  ['one video on iPad', ['cfr-240.mp4'], single({ loop: { enabled: true } }), { userAgent: IPAD }],
  ['compared videos on iPad', ['cfr-240.mp4', 'cfr-240.mp4'], comparison(), { userAgent: IPAD }],
]) {
  test(`report: a click on the timeline goes on playing, a drag stops (${name})`, { skip }, async () => {
    const page = await openReport(files, blocks, options);
    const { left, width, y } = await page.run(() => {
      const box = report.timeline.getBoundingClientRect();
      return { left: box.left, width: box.width, y: box.top + box.height / 2 };
    });
    const at = (part) => ({ x: left + width * part, y });
    const after = () => page.run(async () => {
      await report.settled();
      await sleep(250);
      const isPressed = () => report.shell.querySelector('[data-frame-action="toggle"]').getAttribute('aria-pressed') === 'true';
      // The browser's own player may take a second to go on from where it already is.
      await until(() => report.playing() === isPressed(), 'the video to do what the button says');
      return { label: report.label(), total: report.total(), playing: report.playing(), button: isPressed() };
    });
    const play = () => page.run(async () => { if (!report.playing()) report.click('toggle'); await until(report.playing, 'playback'); await sleep(100); });
    // Slow, so that the place it goes on from can still be told.
    await page.run(() => { const rate = report.shell.querySelector('[data-frame-rate-input]'); rate.value = '0.25'; for (const type of ['input', 'change']) rate.dispatchEvent(new Event(type, { bubbles: true })); });

    await page.input(press(at(0.5)));
    assert.equal((await after()).playing, false, 'a paused video stays paused');
    await play();
    for (const act of [
      () => page.input(press(at(0.3))),
      () => page.input(dragOver(at(0.3), [1, 2, 1])), // an unsteady hand
      () => page.touch([at(0.3)]),
    ]) {
      await act();
      const clicked = await after();
      assert.deepEqual([clicked.playing, clicked.button], [true, true], String(act));
      assert.ok(clicked.label >= clicked.total * 0.27 && clicked.label < clicked.total * 0.6, `${clicked.label} of ${clicked.total}`);
    }
    for (const act of [
      () => page.input(dragOver(at(0.3), [20, 40, 60])),
      () => page.input(dragOver(at(0.3), [20, 40, 20, 0])), // back to where it began
      () => page.touch([at(0.3), at(0.4), at(0.5)]),
    ]) {
      await play();
      await act();
      const dragged = await after();
      assert.deepEqual([dragged.playing, dragged.button], [false, false], String(act));
    }
    await page.close();
  });
}

test('report: extreme slow motion advances frame by frame with a matching number', { skip }, async () => {
  const page = await openReport(['cfr-240.mp4'], single());
  const seen = await page.run(async () => {
    const rate = report.shell.querySelector('[data-frame-rate-input]');
    rate.value = '0.03125';
    rate.dispatchEvent(new Event('change', { bubbles: true }));
    report.click('toggle');
    const states = [];
    const started = performance.now();
    while (performance.now() - started < 1500) {
      await sleep(20);
      if (!report.videos[0].seeking) states.push([report.label(), pictureOf(report.videos[0])]);
    }
    report.click('toggle');
    return states;
  });
  await page.close();
  const pictures = [...new Set(seen.map(([, picture]) => picture))];
  assert.ok(pictures.length >= 6, `only showed ${pictures}`);
  assert.deepEqual(pictures, range(pictures[0], pictures[0] + pictures.length));
  assert.ok(seen.every(([label, picture]) => Math.abs(label - picture) <= 1));
});

test('report: on a phone the video gets larger and fills the screen, turned, where its timeline follows the finger downwards', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single(), {
    width: 390, height: 700, before: () => { Element.prototype.requestFullscreen = undefined; },
  });
  const seen = await page.run(async () => {
    const figure = document.querySelector('.pair .report-video');
    const press = (name) => figure.querySelector(name).click();
    const picture = () => { const { width, height } = figure.querySelector('[data-frame-surface]').getBoundingClientRect(); return Math.max(width, height); };
    const whole = () => { const { left, top, width, height } = figure.getBoundingClientRect(); return [left, top, width - innerWidth, height - innerHeight].map(Math.round); };
    scrollTo({ top: 100, behavior: 'instant' });
    const sizes = [picture()];
    press('.larger');
    sizes.push(picture());
    press('.fill');
    sizes.push(picture());
    const full = { whole: whole(), turned: figure.classList.contains('turn') };
    const timeline = figure.querySelector('[data-frame-timeline]');
    const { left, top, height } = timeline.getBoundingClientRect();
    const touch = (type, part) => timeline.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, isPrimary: true, pointerId: 7, pointerType: 'touch', clientX: left + 5, clientY: top + height * part,
    }));
    touch('pointerdown', 0.1);
    touch('pointermove', 0.5);
    touch('pointerup', 0.5);
    await report.settled();
    const frame = Number(timeline.value);
    dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    return { sizes, full, frame, last: Number(timeline.max), view: figure.dataset.view, locked: document.documentElement.classList.contains('filled') };
  });
  await page.close();
  assert.ok(seen.sizes[0] < seen.sizes[1] && seen.sizes[1] < seen.sizes[2], JSON.stringify(seen));
  assert.deepEqual(seen.full, { whole: [0, 0, 0, 0], turned: true });
  assert.ok(Math.abs(seen.frame - seen.last / 2) <= 1, JSON.stringify(seen));
  assert.deepEqual([seen.view, seen.locked], ['read', false]);
});

test('report: on a computer two wide videos fill the screen one above the other', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4', 'cfr-30.mp4'], comparison(), { before: () => { Element.prototype.requestFullscreen = undefined; } });
  const seen = await page.run(() => {
    document.querySelector('.fill').click();
    return [...document.querySelectorAll('[data-frame-surface]')].map((surface) => { const { left, top, bottom } = surface.getBoundingClientRect(); return { left, top, bottom }; });
  });
  await page.close();
  assert.ok(seen[0].left === seen[1].left && seen[1].top >= seen[0].bottom && seen[1].bottom < 900, JSON.stringify(seen));
});

test('report: the list of chapters works without the browser following links', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single());
  const seen = await page.run(async () => {
    document.documentElement.style.scrollBehavior = 'auto';
    const link = document.querySelector('.list a');
    const goal = document.querySelector(link.getAttribute('href'));
    scrollTo({ top: 0, behavior: 'instant' });
    await sleep(100);
    const before = goal.getBoundingClientRect().top;
    // As in the closed frame of report-opener, where Safari ignores them.
    let isLeft = null;
    addEventListener('click', (event) => { isLeft = event.defaultPrevented; event.preventDefault(); }, { once: true });
    link.click();
    await sleep(100);
    return { before, isLeft, top: goal.getBoundingClientRect().top, lowest: scrollY >= document.documentElement.scrollHeight - innerHeight - 1 };
  });
  await page.close();
  assert.equal(seen.isLeft, true);
  assert.ok(seen.top < seen.before && (seen.lowest || Math.abs(seen.top) < 80), JSON.stringify(seen));
});

test('report: playing again from the last frame starts over', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single({ loop: { enabled: false } }));
  const result = await page.run(async () => {
    await report.goTo(74);
    const end = report.state();
    report.click('toggle');
    await until(() => report.playing(), 'playback to restart');
    await sleep(200);
    return { end, picture: pictureOf(report.videos[0]) };
  });
  await page.close();
  assert.deepEqual([result.end.label, ...result.end.pictures], [74, 74]);
  assert.ok(result.picture > 0 && result.picture < 20);
});

test('report: paused annotations are not redrawn, and toggles still apply', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single({ annotations: track(range(0, 60)) }));
  const result = await page.run(async () => {
    await report.goTo(40);
    let redraws = 0;
    new MutationObserver(() => { redraws += 1; })
      .observe(report.shell.querySelector('.report-annotation-overlay'), { childList: true });
    await sleep(300);
    const idle = redraws;
    report.shell.querySelector('.report-annotation-controls input[type="checkbox"]').click();
    await sleep(100);
    return { idle, pointsAfterHiding: report.points() };
  });
  await page.close();
  assert.deepEqual(result, { idle: 0, pointsAfterHiding: 0 });
});

test('report: a clip without readable timing still plays', { skip }, async () => {
  const page = await openReport(['unknown-timing.webm'], single());
  const result = await page.run(async () => {
    report.click('next');
    await report.settled();
    return report.state();
  });
  await page.close();
  assert.deepEqual([result.label, ...result.pictures], [1, 1]);
});

test('report: keys never reach the player while the tutorial is open', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single());
  const result = await page.run(async () => {
    await report.goTo(10);
    report.shell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    const press = async (key) => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
      await report.settled();
    };
    document.querySelector('[data-report-help-open]').click();
    await press('ArrowRight');
    const whileOpen = report.label();
    await press('Escape');
    await press('ArrowRight');
    return { whileOpen, afterClosing: report.label() };
  });
  await page.close();
  assert.deepEqual(result, { whileOpen: 10, afterClosing: 11 });
});

test('report: the opening plays from its first picture to its end, whatever the reader does', { skip }, async () => {
  const page = await openReport(['cfr-30.mp4'], single(), { opening: true });
  const result = await page.run(async () => {
    const root = document.documentElement;
    const opening = () => root.classList.contains('open');
    const link = document.querySelector('.list a');
    let followed = 0;
    link.addEventListener('click', (event) => { event.preventDefault(); followed += 1; });
    const { currentTime } = document.querySelector('.slab').getAnimations()[0];
    const progress = [];
    const loadingFrom = performance.now();
    await until(() => {
      progress.push(Number(document.querySelector('.load b').textContent));
      return !root.classList.contains('hold');
    }, 'the opening to start');
    const loading = performance.now() - loadingFrom;
    const started = performance.now();
    await sleep(500);
    link.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    link.click();
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const wheel = new WheelEvent('wheel', { deltaY: 300, bubbles: true, cancelable: true });
    link.dispatchEvent(wheel);
    const during = [opening(), followed, wheel.defaultPrevented];
    await until(() => !opening(), 'the opening to end');
    const lasted = performance.now() - started;
    link.click();
    return { currentTime, progress, loading, during, lasted, after: followed, buttons: document.querySelector('#again') };
  });
  await page.close();
  assert.equal(result.currentTime, 0);
  assert.deepEqual(result.during, [true, 0, true]);
  assert.ok(result.loading > 2000, `the logo took its time to fill: ${result.loading}`);
  assert.deepEqual(result.progress, result.progress.toSorted((left, right) => left - right));
  assert.equal(result.progress.at(-1), 100);
  assert.ok(result.lasted > 3800, `played in full: ${result.lasted}`);
  assert.equal(result.after, 1);
  assert.equal(result.buttons, null);
});

test('report: pausing right after a loop restart keeps number and picture together', { skip }, async () => {
  const page = await openReport(['cfr-240.mp4'], single());
  const rounds = await page.run(async () => {
    const seen = [];
    for (let round = 0; round < 5; round += 1) {
      await report.goTo(222);
      report.click('toggle');
      await sleep(170 + round * 25);
      report.click('toggle');
      await report.settled();
      seen.push(report.state());
    }
    return seen;
  });
  await page.close();
  for (const { label, pictures } of rounds) assert.deepEqual(pictures, [label]);
});

test('report: compared videos that drifted apart while playing stop at the same moment', { skip }, async () => {
  const page = await openReport(['cfr-240.mp4', 'cfr-240.mp4'], comparison());
  const state = await page.run(async () => {
    report.click('toggle');
    await until(() => report.playing(), 'playback to start');
    await sleep(100);
    report.videos[1].currentTime += 0.15;
    await sleep(80);
    report.click('toggle');
    await report.settled();
    return report.state();
  });
  await page.close();
  assert.deepEqual(state.pictures, [state.label, state.label]);
});
return { openReport, single, comparison };
};
