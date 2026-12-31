'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { FIXTURES, createTestTemp, skip, startElectron } = require('./harness');

const roots = [];
const started = [];
test.after(async () => {
  await Promise.all(started.map((electron) => electron.stop()));
  await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true, maxRetries: 10 })));
});

async function openPlayer(files, root = null) {
  if (!root) roots.push(root = await createTestTemp('browser-player-'));
  const electron = await startElectron(root, { TEST_PLAYER: '1' }, files);
  started.push(electron);
  const page = await electron.openPlayer();
  const key = (keyCode, modifiers = []) => page.input(['keyDown', 'keyUp'].map((type) => ({ type, keyCode, modifiers })));
  await page.run(async () => {
    const block = document.querySelector('[data-native-frame-player-block]');
    if (!block) return;
    const toggle = document.querySelector('[data-frame-action=toggle]');
    globalThis.videos = [...block.querySelectorAll('video')];
    globalThis.playing = () => toggle.getAttribute('aria-pressed') === 'true';
    globalThis.settled = async () => {
      await until(() => !toggle.disabled && videos.every((video) => !video.seeking), 'the player to settle');
      await sleep(80);
    };
    globalThis.shown = () => ({
      label: Number(document.querySelector('[data-frame-current] b').textContent) - 1, pictures: videos.map(pictureOf), playing: playing(),
    });
    await until(playing, 'playback to start by itself');
  });
  return { ...page, key, root, quit: () => electron.closed(() => page.run(() => { void window.player.close(); })) };
}
const needsFfmpeg = skip || (spawnSync('ffmpeg', ['-version']).status !== 0 && 'ffmpeg is not installed: jumps and sound are NOT tested');
const fixture = (name) => path.join(FIXTURES, name);

test('player: a video starts by itself, and every key does its part', { skip }, async () => {
  const page = await openPlayer([fixture('cfr-30.mp4')]);
  assert.equal(await page.run(() => videos[0].directVideo), true);
  await page.key('Space');
  await page.run(async () => { await settled(); });
  const start = await page.run(shownNow);
  assert.equal(start.playing, false);
  assert.deepEqual(start.pictures, [start.label]);

  // Back to the first frame, then one at a time.
  await page.key('Left');
  assert.deepEqual(await page.run(settledNow), { label: 0, pictures: [0], playing: false });
  await page.key('.');
  await page.key('Right', ['shift']); // nothing
  await page.key('.');
  assert.deepEqual(await page.run(settledNow), { label: 2, pictures: [2], playing: false });
  await page.key(',');
  assert.deepEqual(await page.run(settledNow), { label: 1, pictures: [1], playing: false });
  await page.run(() => { const step = document.querySelector('#step'); step.value = '7'; step.dispatchEvent(new Event('change')); });
  await page.key('d');
  assert.deepEqual(await page.run(settledNow), { label: 8, pictures: [8], playing: false });
  await page.key('a');
  assert.deepEqual(await page.run(settledNow), { label: 1, pictures: [1], playing: false });

  const volume = await page.run(() => document.querySelector('#volume').value);
  await page.key('Up');
  await page.key('m');
  assert.deepEqual(await page.run(() => [document.querySelector('#volume').value, document.querySelector('[data-do=mute]').classList.contains('off')]), [String(Number(volume) + 5), true]);
  await page.key('f');
  await page.run(() => until(() => document.fullscreenElement, 'full screen'));
  await page.key('f');
  await page.run(() => until(() => !document.fullscreenElement, 'the window'));
});

function shownNow() { return shown(); }
async function settledNow() { await settled(); return shown(); }

test('player: five seconds on and back, playing or not', { skip: needsFfmpeg }, async () => {
  const page = await openPlayer([await longVideo()]);
  const at = () => page.run(() => videos[0].currentTime);
  const before = await at();
  await page.key('Right');
  await page.key('Right');
  const after = await at();
  assert.ok(after - before > 9.9 && after - before < 11.5, `${before} to ${after}`);
  assert.equal(await page.run(async () => { await sleep(400); return playing(); }), true);
  assert.ok(await at() > after);
  await page.key('Space');
  await page.run(settledNow);
  const paused = await at();
  await page.key('Left');
  const { playing } = await page.run(settledNow);
  assert.equal(playing, false);
  assert.ok(Math.abs(paused - await at() - 5) < 0.05);
  await page.key('Left');
  await page.key('Left');
  await page.key('Left');
  await page.run(settledNow);
  assert.ok(await at() < 0.05);
});

test('player: the sound goes with the picture, also after a jump and at another speed', { skip: needsFfmpeg }, async () => {
  const page = await openPlayer([await longVideo()]);
  const gap = async (wait) => page.run(async (milliseconds) => {
    await sleep(milliseconds);
    const sound = document.querySelector('audio');
    return { gap: Math.abs(sound.currentTime - videos[0].currentTime), playing: !sound.paused, rate: sound.playbackRate };
  }, wait);
  const first = await gap(1500);
  assert.equal(first.playing, true);
  assert.ok(first.gap < 0.08, `${first.gap}s apart`);
  await page.key('Right');
  const jumped = await gap(1500);
  assert.ok(jumped.playing && jumped.gap < 0.08, `${jumped.gap}s apart after a jump`);
  await page.run(() => { const rate = document.querySelector('[data-frame-rate-input]'); rate.value = '0.5'; rate.dispatchEvent(new Event('input', { bubbles: true })); });
  const slow = await gap(1500);
  assert.ok(slow.playing && slow.gap < 0.08 && Math.abs(slow.rate - 0.5) < 0.05, JSON.stringify(slow));
  await page.key('Space');
  assert.equal((await gap(300)).playing, false);
});

test('player: a part repeats, and the picture settings change the picture', { skip }, async () => {
  const page = await openPlayer([fixture('cfr-30.mp4')]);
  await page.key('Space');
  await page.key('Left');
  await page.run(async () => { await settled(); document.querySelector('#step').value = '10'; });
  await page.key('d');
  await page.run(settledNow);
  await page.key('[');
  await page.key('d');
  await page.run(settledNow);
  await page.key(']');
  await page.key('Space');
  const seen = await page.run(async () => {
    const pictures = [];
    const begun = performance.now();
    while (performance.now() - begun < 1800) { pictures.push(pictureOf(videos[0])); await new Promise(requestAnimationFrame); }
    return pictures.slice(5);
  });
  assert.ok(Math.min(...seen) >= 10 && Math.max(...seen) <= 21, `${Math.min(...seen)}-${Math.max(...seen)}`);
  assert.ok(seen.filter((frame, i) => frame < seen[i - 1]).length >= 2);

  const filter = () => getComputedStyle(document.querySelector('[data-direct-picture]')).filter;
  assert.equal(await page.run(filter), 'none');
  await page.run(() => { const shadows = document.querySelector('[data-tone=shadows]'); shadows.value = '60'; shadows.dispatchEvent(new Event('input')); });
  assert.match(await page.run(filter), /tone-curve/u);
  await page.run(() => document.querySelector('[data-do=reset-tone]').click());
  assert.equal(await page.run(filter), 'none');
});

test('player: two videos run together and can be lined up', { skip }, async () => {
  const page = await openPlayer([fixture('cfr-30.mp4'), fixture('cfr-30.mp4')]);
  await page.key('Space');
  await page.key('Left');
  assert.deepEqual(await page.run(settledNow), { label: 0, pictures: [0, 0], playing: false });
  await page.run(async () => {
    for (let i = 0; i < 3; i += 1) { document.querySelectorAll('[data-do=later]')[1].click(); await sleep(50); await settled(); }
  });
  assert.deepEqual((await page.run(settledNow)).pictures, [0, 3]);
  await page.key('.');
  assert.deepEqual((await page.run(settledNow)).pictures, [1, 4]);
  await page.key('Space');
  await page.run(async () => { await until(playing, 'both to play'); await sleep(300); });
  await page.key('Space');
  const { pictures } = await page.run(settledNow);
  assert.equal(pictures[1] - pictures[0], 3);
});

test('player: what the decoder does not know is left to the browser', { skip }, async () => {
  const page = await openPlayer([fixture('unknown-timing.webm')]);
  assert.equal(await page.run(() => Boolean(videos[0].directVideo)), false);
  assert.ok(await page.run(async () => { const from = videos[0].currentTime; await sleep(400); return videos[0].currentTime !== from; }));
});

test('player: without a video it asks for one', { skip }, async () => {
  const page = await openPlayer([]);
  assert.match(await page.run(() => document.body.textContent), /把影片拖進來/u);
});

test('player: five seconds are counted at the speed that is set', { skip: needsFfmpeg }, async () => {
  const page = await openPlayer([await longVideo()]);
  await page.key('Space');
  await page.run(settledNow);
  for (const [rate, seconds] of [['4', 20], ['0.25', 1.25]]) {
    await page.run((value) => {
      const input = document.querySelector('[data-frame-rate-input]');
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, rate);
    await page.run(settledNow);
    const before = await page.run(() => videos[0].currentTime);
    await page.key('Right');
    await page.run(settledNow);
    const moved = await page.run(() => videos[0].currentTime) - before;
    assert.ok(Math.abs(moved - seconds) < 0.05, `${moved}s at ${rate}`);
    await page.key('Left');
    await page.run(settledNow);
    assert.ok(Math.abs(await page.run(() => videos[0].currentTime) - before) < 0.05);
  }
});

test('player: a double click on a picture setting resets it, full screen has the window buttons', { skip }, async () => {
  const page = await openPlayer([fixture('cfr-30.mp4')]);
  const at = (selector) => page.run((name) => {
    const box = document.querySelector(name).getBoundingClientRect();
    return { x: Math.round(box.x + box.width * 0.75), y: Math.round(box.y + box.height / 2), width: box.width };
  }, selector);
  const click = ({ x, y }, clickCount) => page.input(['mouseDown', 'mouseUp'].map((type) => ({ type, x, y, button: 'left', clickCount })));
  await page.run(() => document.querySelector('[data-do=tone]').click());
  // The speed's slider does the same, so there is no button for it.
  assert.equal(await page.run(() => document.querySelector('[data-frame-action="reset-rate"]')), null);
  for (const name of ['[data-tone=brightness]', '[data-frame-rate]']) {
    const value = () => page.run(async (selector) => { await sleep(60); return Number(document.querySelector(selector).value); }, name);
    const far = await at(name);
    const middle = { ...far, x: Math.round(far.x - far.width * 0.25) };
    const event = (type, { x, y }, clickCount, modifiers = []) => ({ type, x, y, button: 'left', clickCount, modifiers });

    // Beside the handle a click brings it there, however fast the next one comes.
    await click(far, 1);
    const there = await value();
    assert.ok(there > 0);
    await click(far, 2);
    assert.equal(await value(), there, `${name}: two clicks beside the handle`);

    // On the handle two clicks reset, already when the second one goes down, and a third does no harm.
    await click(far, 1);
    await page.input([event('mouseDown', far, 2)]);
    assert.equal(await value(), 0, `${name}: two clicks on the handle`);
    await page.input([event('mouseUp', far, 2)]);
    await click(far, 3);
    assert.equal(await value(), 0, `${name}: a third click`);

    // Letting go and taking hold again at once is a drag, not a reset.
    await page.input([event('mouseDown', middle, 1), event('mouseMove', { ...middle, x: middle.x + 20 }, 0, ['leftButtonDown']), event('mouseMove', { ...middle, x: middle.x + 2 }, 0, ['leftButtonDown']), event('mouseMove', { ...middle, x: middle.x + 12 }, 0, ['leftButtonDown']), event('mouseUp', { ...middle, x: middle.x + 12 }, 1)]);
    const dragged = await value();
    assert.ok(dragged > 0);
    await page.input([event('mouseDown', { ...middle, x: middle.x + 12 }, 2), event('mouseMove', { ...middle, x: middle.x + 40 }, 0, ['leftButtonDown']), event('mouseUp', { ...middle, x: middle.x + 40 }, 2)]);
    assert.ok(await value() > dragged, `${name}: taken hold of again`);
  }

  assert.equal((await at('#window')).width, 0);
  await page.key('f');
  await page.run(() => until(() => document.fullscreenElement, 'full screen'));
  assert.ok((await at('#window')).width > 100);
  await click(await at('[data-do=windowed]'), 1);
  await page.run(() => until(() => !document.fullscreenElement, 'the window'));
});

test('player: each video keeps its own settings, also renamed and after a restart', { skip }, async () => {
  const root = await createTestTemp('browser-player-');
  roots.push(root);
  const [one, renamed] = ['one.mp4', 'renamed.mp4'].map((name) => path.join(root, name));
  await fs.copyFile(fixture('cfr-30.mp4'), one);
  const settings = () => {
    const value = (selector) => document.querySelector(selector).value;
    return {
      brightness: value('[data-tone=brightness]'), rate: value('[data-frame-rate-input]'), loop: document.querySelector('[data-frame-loop]').checked,
      volume: value('#volume'), muted: document.querySelector('[data-do=mute]').classList.contains('off'), step: value('#step'),
      part: [...document.querySelectorAll('[data-do=from], [data-do=to]')].map((button) => button.classList.contains('on')),
    };
  };
  const first = await openPlayer([one], root);
  const untouched = await first.run(settings);
  await first.key('Space');
  await first.key('Left');
  await first.run(settledNow);
  await first.run(() => {
    for (const [selector, value] of [['[data-tone=brightness]', '40'], ['[data-frame-rate-input]', '0.0156'], ['#volume', '35'], ['#step', '6']]) {
      const input = document.querySelector(selector);
      input.value = value;
      for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
    }
  });
  await first.key('d');
  await first.run(settledNow);
  await first.key('[');
  await first.key('d');
  await first.key('m');
  await first.run(settledNow);
  await first.run(async () => { document.querySelector('[data-frame-loop]').click(); });
  const changed = await first.run(settings);
  assert.deepEqual(changed, { brightness: '40', rate: '0.0156', loop: false, volume: '35', muted: true, step: '6', part: [true, false] });
  await first.quit();

  await fs.rename(one, renamed);
  const second = await openPlayer([renamed], root);
  assert.deepEqual(await second.run(settings), changed);
  const { label } = await second.run(shownNow);
  assert.ok(label >= 12 && label <= 14, `goes on at ${label}`);
  await second.quit();

  const other = await openPlayer([fixture('cfr-240.mp4')], root);
  assert.deepEqual(await other.run(settings), untouched);
});

test('player: two compared videos keep how they are lined up', { skip }, async () => {
  const files = [fixture('cfr-30.mp4'), fixture('cfr-240.mp4')];
  const first = await openPlayer(files);
  await first.key('Space');
  await first.key('Left');
  await first.run(settledNow);
  await first.run(async () => {
    for (let i = 0; i < 3; i += 1) { document.querySelectorAll('[data-do=later]')[1].click(); await sleep(50); await settled(); }
  });
  const { pictures } = await first.run(shownNow);
  assert.equal(pictures[1], 3);
  await first.quit();
  const second = await openPlayer(files, first.root);
  await second.key('Space');
  await second.key('Left');
  assert.deepEqual((await second.run(settledNow)).pictures, pictures);
});

test('player: in a long video a fast drag shows a picture of every part it passes, not the parts themselves', { skip: needsFfmpeg }, async () => {
  const part = await longVideo();
  const file = path.join(path.dirname(part), 'long.mp4');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-stream_loop', '9', '-i', part, '-c', 'copy', file]).status, 0);
  const page = await openPlayer([file]);
  await page.key('Space');
  const seen = await page.run(async () => {
    await settled();
    await sleep(300);
    const [video] = videos;
    const timeline = document.querySelector('[data-frame-timeline]');
    let decoded = 0;
    const { decode } = VideoDecoder.prototype;
    VideoDecoder.prototype.decode = function count(chunk) { decoded += 1; return decode.call(this, chunk); };
    const pictures = new Set();
    const note = (_now, { mediaTime }) => { pictures.add(mediaTime); video.requestVideoFrameCallback(note); };
    video.requestVideoFrameCallback(note);
    const last = Number(timeline.max);
    timeline.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
    for (let i = 1; i <= 90; i += 1) {
      timeline.value = String(Math.round(last * 0.9 * i / 90));
      timeline.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(requestAnimationFrame);
    }
    const passed = { pictures: pictures.size, decoded };
    timeline.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
    await settled();
    VideoDecoder.prototype.decode = decode;
    return { ...passed, target: Number(timeline.value), label: shown().label, time: video.currentTime };
  });
  assert.ok(seen.pictures >= 15, `${seen.pictures} pictures`);
  assert.ok(seen.decoded < seen.pictures * 4, `${seen.decoded} decoded for ${seen.pictures} pictures`);
  assert.equal(seen.label, seen.target);
  assert.equal(Math.floor(seen.time * 30), seen.target);
});

test('player: F8 measures the open video and copies the result', { skip: needsFfmpeg }, async () => {
  const page = await openPlayer([await longVideo()]);
  await page.run(() => { document.querySelector('#note').textContent = ''; });
  await page.key('F8');
  const { text, done } = await page.run(async () => {
    await sleep(200);
    for (let i = 0; i < 400 && !/複製|沒有完成/u.test(document.querySelector('#note').textContent); i += 1) await sleep(50);
    return { done: document.querySelector('#note').textContent, text: await window.playerCheck.check(videos[0], document.querySelector('[data-frame-timeline]'), document.querySelector('[data-frame-action=toggle]')) };
  });
  assert.match(done, /已經複製/u);
  const result = JSON.parse(text);
  assert.deepEqual([result.direct, result.frames, result.table], [true, 900, undefined]);
  assert.ok(result['prefer-software'].perSecond > 0, text);
  assert.ok(result.drags.across.picturesPerSecond > 0);
  assert.doesNotMatch(text, /mp4|有聲音/u);
});

// The slow motion of an iPhone: HEVC in which the first pictures shown of a part
// build on the part before. Only graphics cards decode that here, so this stands
// in for one, with the rules of HEVC for where decoding may begin.
function hevcDecoder(frameOf) {
  const canvas = new OffscreenCanvas(160, 120);
  canvas.getContext('2d').fillRect(0, 0, 160, 120);
  globalThis.VideoDecoder = class {
    static isConfigSupported(config) { return Promise.resolve({ supported: config.hardwareAcceleration !== 'prefer-software' }); }

    constructor({ output, error }) { Object.assign(this, { output, error, state: 'unconfigured', work: Promise.resolve(), decodeQueueSize: 0, held: [], last: null, began: null }); }

    configure() { this.state = 'configured'; }

    close() { this.state = 'closed'; }

    decode(chunk) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      let at = 0;
      const typeAt = () => (data[at + 4] >> 1) & 63;
      while (typeAt() >= 32) at += 4 + new DataView(data.buffer).getUint32(at);
      this.decodeQueueSize += 1;
      this.work = this.work.then(() => new Promise((resolve) => { setTimeout(resolve); })).then(() => {
        this.decodeQueueSize -= 1;
        this.ondequeue?.();
        if (this.state !== 'closed') this.take(chunk.timestamp / 1000, chunk.type === 'key', [8, 9].includes(typeAt()));
      });
    }

    take(position, isKey, leads) {
      const { last } = this;
      this.last = position;
      if (isKey) { this.key = position; this.began ??= position; } else if (leads && this.began === this.key) return; // what it builds on was not decoded: left out
      else if (last !== position - 1 && !(last === this.key && !leads && position === last + 4)) { this.state = 'closed'; this.error(new Error('builds on a picture that is not there')); return; }
      this.held.push(position);
      if (this.held.length > 5) this.show();
    }

    show() {
      const next = this.held.sort((a, b) => frameOf[a] - frameOf[b]).shift();
      this.output(new VideoFrame(canvas, { timestamp: next * 1000 }));
    }

    flush() {
      this.work = this.work.then(() => {
        while (this.state !== 'closed' && this.held.length > 0) this.show();
        this.began = null;
      });
      return this.work;
    }
  };
}

test('player: slow motion whose parts begin with pictures of the part before is dragged and played directly', { skip }, async () => {
  const page = await openPlayer([fixture('cfr-30.mp4')]);
  await page.key('Space');
  const data = (await fs.readFile(fixture('open-groups-240.mp4'))).toString('base64');
  const order = await page.run(async (bytes) => {
    globalThis.file = new Blob([Uint8Array.from(atob(bytes), (letter) => letter.charCodeAt(0))]);
    await new Promise((resolve) => { document.head.append(Object.assign(document.createElement('script'), { src: '/direct-video.js', onload: resolve })); });
    globalThis.table = await pitchingDirectVideo.readFrameTable(file);
    return table.samples.map(({ frame }) => frame);
  }, data);
  await page.run(hevcDecoder, order);
  const seen = await page.run(async () => {
    // By itself: the page keeps its own video within that one's length.
    const video = document.createElement('video');
    document.body.prepend(video);
    pitchingDirectVideo.takeOver([video]);
    const { frames, groups } = table;
    await video.attachDirectVideo(file);
    let shown = -1;
    let pictures = 0;
    const note = (_now, { mediaTime }) => { shown = Math.round(mediaTime * 240); pictures += 1; video.requestVideoFrameCallback(note); };
    video.requestVideoFrameCallback(note);
    const arrive = async (frame) => {
      for (let i = 0; i < 150 && !(shown === frame && !video.seeking); i += 1) await sleep(20);
      return shown;
    };
    // To the beginning of each part, and to the pictures just before it.
    const wrong = [];
    for (const [key] of groups.slice(1)) {
      for (const frame of [key.frame, key.frame - 1, key.frame - 3, key.frame - 4, key.frame + 9]) {
        video.currentTime = frames[frame].time + 0.0005;
        const got = await arrive(frame);
        if (got !== frame) wrong.push([frame, got]);
      }
    }
    pictures = 0;
    for (let i = 0; i <= 120; i += 1) {
      const place = 0.5 - 0.45 * Math.cos(i / 120 * 4 * Math.PI);
      video.currentTime = frames[Math.round(place * (frames.length - 1))].time + 0.0005;
      await new Promise(requestAnimationFrame);
    }
    const dragged = pictures;
    const rest = await arrive(Math.round(0.05 * (frames.length - 1)));
    video.currentTime = frames[groups[2][0].frame - 40].time + 0.0005;
    await arrive(groups[2][0].frame - 40);
    const run = [];
    const follow = (_now, { mediaTime }) => { run.push(Math.round(mediaTime * 240)); video.requestVideoFrameCallback(follow); };
    video.requestVideoFrameCallback(follow);
    video.playbackRate = 0.25;
    await video.play();
    await sleep(1200);
    video.pause();
    const leaps = run.slice(1).map((frame, i) => frame - run[i]);
    return { direct: video.directVideo, problem: video.directVideoProblem, leads: groups[2].filter(({ frame }) => frame < groups[2][0].frame).length, wrong, dragged, rest, played: [run[0], run.at(-1)], key: groups[2][0].frame, most: Math.max(...leaps) };
  });
  assert.equal(seen.leads, 3);
  assert.deepEqual([seen.direct, seen.problem, seen.wrong], [true, '', []], JSON.stringify(seen));
  assert.ok(seen.dragged >= 25, `${seen.dragged} pictures`);
  assert.equal(seen.rest, 72);
  assert.ok(seen.played[1] > seen.key + 5 && seen.most <= 6, JSON.stringify(seen));
});

let longFile = null;
function longVideo() {
  longFile ??= (async () => {
    const root = await createTestTemp('browser-player-video-');
    roots.push(root);
    const file = path.join(root, '有聲音 #1 100%.mp4');
    const { status, stderr } = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=30', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '60', '-c:a', 'aac', '-shortest', file]);
    assert.equal(status, 0, String(stderr));
    return file;
  })();
  return longFile;
}
