'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const {
  createProject, createTestTemp, dragOver, press, skip, startElectron, track, typeKeys,
} = require('./harness');

let root;
let electron;
let page;
let projects;

const single = (settings = {}) => ([mediaAssetId]) => [{
  id: 'video', type: 'singleVideo', label: 'Video', mediaAssetId, segmentUnit: 'frames', ...settings,
}];

// Turns a project back into what the generator stored before it read frame rates.
async function forgetFrameTiming({ store, project }) {
  const file = path.join(store.projectDirectory(project.id), 'project.json');
  const stored = JSON.parse(await fs.readFile(file, 'utf8'));
  for (const asset of stored.media) {
    asset.metadata.fps = null;
    asset.metadata.frameTiming = 'unknown';
    delete asset.metadata.frameCount;
    delete asset.metadata.frameTimes;
  }
  await fs.writeFile(file, JSON.stringify(stored));
}

test.before(async () => {
  if (skip) return;
  root = await createTestTemp('browser-generator-');
  const old240 = await createProject(root, ['cfr-240.mp4'], single({ annotations: track([1, 2, 3, 10]), segment: { in: 0, out: 14 } }));
  await forgetFrameTiming(old240);
  projects = {
    slow: (await createProject(root, ['cfr-30.mp4'], single())).project.id,
    fast: (await createProject(root, ['cfr-240.mp4'], single())).project.id,
    compared: (await createProject(root, ['cfr-240.mp4', 'cfr-240.mp4'], ([left, right]) => [{
      id: 'video', type: 'comparisonVideo', label: 'Videos', left: { mediaAssetId: left, segmentUnit: 'frames' }, right: { mediaAssetId: right, segmentUnit: 'frames' },
    }])).project.id,
    looped: (await createProject(root, ['cfr-240.mp4', 'cfr-240.mp4'], ([left, right]) => [{
      id: 'video', type: 'comparisonVideo', label: 'Videos', loop: { enabled: true }, commonSegment: { in: 60, out: 120 }, left: { mediaAssetId: left, segmentUnit: 'frames' }, right: { mediaAssetId: right, segmentUnit: 'frames' },
    }])).project.id,
    unknown: (await createProject(root, ['unknown-timing.webm'], single())).project.id,
    old240: old240.project.id,
    many: (await createProject(root, ['cfr-240.mp4'], ([asset]) => Array.from({ length: 6 }, (_, i) => ({
      id: `video-${i}`, type: 'singleVideo', label: 'Video', mediaAssetId: asset, segmentUnit: 'frames', annotations: track([1, 2, 3]),
    })))).project.id,
  };
  electron = await startElectron(root, { PITCHING_PROJECT_ROOT: root });
  page = await electron.openGenerator();
  // The generator reopens the latest project by itself when it starts.
  await page.run(() => until(() => state.activeProject && document.querySelector('[data-frame-player]'), 'the generator to start'));
});
test.after(async () => {
  await electron?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10 });
});

// Installed in the generator page: opens a project and drives its first video.
async function openInGenerator(projectId) {
  await openProject(projectId);
  const card = document.querySelector('[data-frame-player]');
  const runtime = framePlayerRuntimeForCard(card);
  // Of a comparison, the controls of both sides together.
  const shared = (selector) => [...card.querySelectorAll(selector)].find((item) => !item.closest('[data-frame-side-controls]'));
  globalThis.generator = {
    card,
    shared,
    video: card.querySelector('[data-inline-video]'),
    settled: async () => {
      await until(() => ['ready', 'paused'].includes(runtime.lifecycle) && runtime.exactSeek === null
        && [...card.querySelectorAll('[data-inline-video]')].every((video) => !video.seeking), 'the generator player to settle');
      await sleep(70);
    },
    click: (action) => shared(`[data-frame-action="${action}"]`).click(),
    state: () => ({
      label: Number(shared('[data-frame-current], [data-frame-position]').textContent.match(/\d+/u)[0]) - 1,
      picture: pictureOf(generator.video),
    }),
  };
  await generator.settled();
  return { direct: generator.video.directVideo === true, total: framePlayerFrameCount(blockForEditorCard(card).block, runtime, card), status: card.textContent };
}

// Steps and drags show the numbered picture, with both ways of playing a file.
async function stepTwenty() {
  const states = [];
  for (let step = 0; step < 20; step += 1) {
    generator.click('next');
    await generator.settled();
    states.push(generator.state());
  }
  return states;
}
const twenty = Array.from({ length: 20 }, (_, index) => ({ label: index + 1, picture: index + 1 }));

for (const [name, count, rate] of [['slow', 75, '30 fps'], ['fast', 240, '240 fps']]) {
  test(`generator: every step shows the numbered picture (${rate})`, { skip }, async () => {
    const opened = await page.run(openInGenerator, projects[name]);
    assert.equal(opened.total, count);
    assert.equal(opened.direct, true);
    assert.ok(opened.status.includes(rate), 'the detected frame rate is shown');
    assert.ok(opened.status.includes('順暢拖曳'), 'the way of playing is shown');
    assert.deepEqual(await page.run(stepTwenty), twenty);
  });
}

test('generator: without a decoder, the browser plays the file and steps are as exact', { skip }, async () => {
  await page.run(() => { globalThis.keptDecoder = globalThis.VideoDecoder; delete globalThis.VideoDecoder; });
  try {
    const opened = await page.run(openInGenerator, projects.fast);
    assert.equal(opened.direct, false);
    assert.ok(opened.status.includes('一般播放（沒有解碼器）'), 'the way of playing is shown');
    assert.deepEqual(await page.run(stepTwenty), twenty);
  } finally {
    await page.run(() => { globalThis.VideoDecoder = keptDecoder; });
  }
});

for (const name of ['fast', 'compared']) {
  test(`generator: the picture follows the finger, ends under it and plays on (${name})`, { skip }, async () => {
    const opened = await page.run(openInGenerator, projects[name]);
    assert.equal(opened.direct, true);
    const result = await page.run(async () => {
      const { card } = generator;
      const videos = [...card.querySelectorAll('[data-inline-video]')];
      const timeline = generator.shared('[data-frame-timeline]');
      const shown = videos.map(() => new Set());
      const send = (type, frame) => {
        timeline.value = String(frame);
        timeline.dispatchEvent(type === 'change' || type === 'input' ? new Event(type, { bubbles: true })
          : new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true }));
      };
      send('pointerdown', 0);
      for (let step = 1; step <= 60; step += 1) {
        send('input', Math.round(190 * Math.sin(step / 60 * Math.PI * 0.75)));
        await new Promise(requestAnimationFrame);
        videos.forEach((video, side) => shown[side].add(pictureOf(video)));
      }
      const target = Number(timeline.value);
      send('pointerup', target);
      send('change', target);
      await generator.settled();
      const ended = { target, label: generator.state().label, pictures: videos.map(pictureOf) };
      generator.click('toggle');
      await until(() => generator.state().label > target + 5, 'playback to go on from there');
      generator.click('toggle');
      await generator.settled();
      return { ...ended, shown: shown.map((side) => side.size), paused: { label: generator.state().label, pictures: videos.map(pictureOf) } };
    });
    assert.ok(result.shown.every((count) => count >= 15), `${result.shown} pictures on the way`);
    assert.ok(result.target > 0);
    assert.ok(result.pictures.every((picture) => picture === result.target && picture === result.label), JSON.stringify(result));
    assert.ok(result.paused.pictures.every((picture) => picture === result.paused.label), JSON.stringify(result.paused));
  });
}

test('generator: one side of fast clips stops on its last frame and stays usable', { skip }, async () => {
  await page.run(openInGenerator, projects.compared);
  const result = await page.run(async () => {
    const { card, video } = generator;
    const side = card.querySelector('[data-frame-side-controls]');
    const timeline = side.querySelector('[data-frame-timeline]');
    timeline.value = '225';
    timeline.dispatchEvent(new Event('change', { bubbles: true }));
    await generator.settled();
    side.querySelector('[data-frame-action="toggle"]').click();
    await until(() => !video.paused, 'the side to play');
    await until(() => video.paused, 'the side to stop');
    await generator.settled();
    const label = () => Number(side.querySelector('[data-frame-current]').textContent.match(/\d+/u)[0]) - 1;
    const stopped = [label(), pictureOf(video)];
    side.querySelector('[data-frame-action="previous"]').click();
    await generator.settled();
    return { stopped, stepped: [label(), pictureOf(video)] };
  });
  assert.deepEqual(result, { stopped: [239, 239], stepped: [238, 238] });
});

test('generator: compared videos in a short loop pause whenever asked, and together', { skip }, async () => {
  await page.run(openInGenerator, projects.looped);
  const rounds = await page.run(async () => {
    const { card, click, settled, state } = generator;
    const videos = [...card.querySelectorAll('[data-inline-video]')];
    const seen = [];
    for (let round = 0; round < 16; round += 1) {
      click('toggle');
      await sleep(230 + round * 9); // around the first return to the start
      click('toggle');
      await sleep(150);
      await settled();
      seen.push({ label: state().label, pictures: videos.map(pictureOf), playing: videos.some((video) => !video.paused) });
    }
    return seen;
  });
  for (const { label, pictures, playing } of rounds) {
    assert.equal(playing, false);
    assert.deepEqual(pictures, [label + 60, label + 60]);
  }
});

test('generator: videos of a closed project leave nothing behind', { skip }, async () => {
  await page.run(openInGenerator, projects.fast);
  const left = await page.run(async (other) => {
    const { video } = generator;
    await openProject(other);
    await until(() => !video.directVideo, 'the old player to be given up');
    return { canvas: video.parentElement?.querySelector('[data-direct-picture]') ?? null, active: video.directVideo };
  }, projects.slow);
  assert.deepEqual(left, { canvas: null, active: false });
});

test('generator: a finished export is shown in its folder, a cancelled one is not', { skip }, async () => {
  const outputDirectory = path.join(root, 'output');
  const exportAs = (outputKind, cancel = false) => page.run(async (request, stop) => {
    const { jobId } = await window.pitchingApp.startExport(request);
    if (stop) await window.pitchingApp.cancelExport(jobId);
    const { status, result } = await window.pitchingApp.waitForExport(jobId);
    await sleep(50);
    return { status, result };
  }, { projectId: projects.slow, outputDirectory, reportName: outputKind, outputKind }, cancel);

  const { result: file } = await exportAs('single-html');
  const expected = path.join(file.folderPath, file.reportFileName);
  assert.deepEqual(await electron.revealed(), [expected]);
  await fs.access(expected);
  const { result: folder } = await exportAs('folder');
  assert.deepEqual(await electron.revealed(), [folder.folderPath]);
  const { result: zip } = await exportAs('zip');
  assert.deepEqual(await electron.revealed(), [zip.zipPath]);
  assert.equal((await exportAs('single-html', true)).status, 'cancelled');
  assert.deepEqual(await electron.revealed(), []);
});

test('generator: a drag also works where a decoded picture cannot be copied', { skip }, async () => {
  await page.run(openInGenerator, projects.fast);
  const shown = await page.run(async () => {
    const { card } = generator;
    const timeline = card.querySelector('[data-frame-timeline]');
    const [video] = card.querySelectorAll('[data-inline-video]');
    const copy = window.createImageBitmap;
    window.createImageBitmap = async () => { throw new Error('not here'); };
    let pictures = 0;
    const count = () => { pictures += 1; video.requestVideoFrameCallback(count); };
    video.requestVideoFrameCallback(count);
    for (let i = 0; i < 150; i += 1) {
      if (i === 90) pictures = 0; // by now it has been over all of the video
      timeline.value = String(Math.round(120 + 100 * Math.sin(i / 8)));
      timeline.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(16);
    }
    window.createImageBitmap = copy;
    return pictures;
  });
  assert.ok(shown > 25, `${shown} pictures for 60 movements`);
});

test('generator: beside a dragged video, the others neither decode nor redraw', { skip }, async () => {
  await page.run(async (id) => {
    await openProject(id);
    await until(() => document.querySelectorAll('[data-direct-picture]').length === 6, 'all videos to be shown');
    await sleep(300);
  }, projects.many);
  const seen = await page.run(async () => {
    let redrawn = 0;
    const observer = new MutationObserver((records) => { redrawn += records.length; });
    document.querySelectorAll('[data-annotation-overlay]').forEach((overlay) => observer.observe(overlay, { childList: true, attributes: true }));
    await sleep(300);
    const idle = redrawn;
    const Decoder = VideoDecoder;
    let opened = 0;
    let marks = 0;
    globalThis.VideoDecoder = class extends Decoder { constructor(init) { super(init); opened += 1; } };
    const cards = [...document.querySelectorAll('[data-frame-player]')];
    cards[0].scrollIntoView({ block: 'center', behavior: 'instant' });
    const timeline = cards[0].querySelector('[data-frame-timeline]');
    for (let i = 0; i < 40; i += 1) {
      timeline.value = String(i * 5);
      timeline.dispatchEvent(new Event('input', { bubbles: true }));
      if (i === 5) opened = 0; // from here on it is a drag
      if (i === 10) marks = cards[0].querySelectorAll('[data-annotation-overlay] circle').length;
      if (i === 10) cards.at(-1).scrollIntoView({ behavior: 'instant' });
      await sleep(16);
    }
    globalThis.VideoDecoder = Decoder;
    observer.disconnect();
    return { marks, idle, opened };
  });
  assert.equal(seen.marks, 3);
  assert.equal(seen.idle, 0);
  assert.equal(seen.opened, 0);
});

test('generator: a speed can be typed, also while playing', { skip }, async () => {
  await page.run(openInGenerator, projects.slow);
  const field = await page.run(async () => {
    const input = generator.card.querySelector('[data-frame-rate-input]');
    input.scrollIntoView({ block: 'center', behavior: 'instant' });
    generator.click('toggle');
    await sleep(100);
    const box = input.getBoundingClientRect();
    return { x: box.left + 15, y: box.top + box.height / 2 };
  });
  for (const speed of ['0.5', '2']) {
    await page.input([...press(field), ...typeKeys(`${speed}\n`)]);
    const taken = await page.run(() => ({
      shown: generator.card.querySelector('[data-frame-rate-input]').value,
      rate: framePlayerRuntimeForCard(generator.card).playbackRate,
    }));
    assert.deepEqual(taken, { shown: speed, rate: Number(speed) });
  }
});

test('generator: a point clicked after pausing is stored on the picture it was clicked on', { skip }, async () => {
  await page.run(openInGenerator, projects.fast);
  const rounds = await page.run(async () => {
    const { card, video } = generator;
    const surface = card.querySelector('[data-frame-surface]');
    card.querySelector('[data-annotation-action="toggle-edit"]').click();
    const results = [];
    for (let round = 0; round < 4; round += 1) {
      generator.click('toggle');
      await sleep(90 + round * 37);
      generator.click('toggle');
      await sleep(120);
      const picture = pictureOf(video);
      const box = video.getBoundingClientRect();
      const pointer = { bubbles: true, button: 0, pointerId: 1, isPrimary: true, clientX: box.left + box.width / 2, clientY: box.top + box.height * 0.8 };
      const known = new Set((blockForEditorCard(card).block.annotations?.tracks[0]?.points || []).map((point) => point.frame));
      for (const type of ['pointermove', 'pointerdown', 'pointerup']) surface.dispatchEvent(new PointerEvent(type, pointer));
      surface.dispatchEvent(new MouseEvent('click', pointer));
      await sleep(60);
      await generator.settled();
      const added = blockForEditorCard(card).block.annotations.tracks[0].points.map((point) => point.frame).filter((frame) => !known.has(frame));
      results.push({ picture, added, next: generator.state() });
    }
    return results;
  });
  for (const { picture, added, next } of rounds) {
    assert.deepEqual(added, [picture]);
    assert.deepEqual(next, { label: picture + 1, picture: picture + 1 });
  }
});

test('generator: opening an old project keeps each point on the picture it was clicked on', { skip }, async () => {
  await page.run(openInGenerator, projects.old240);
  const block = await page.run(() => JSON.parse(JSON.stringify(state.activeProject.sections[0].blocks[0])));
  // Pictures the previous generator really showed for numbers 1, 2, 3 and 10.
  assert.deepEqual(block.annotations.tracks[0].points.map((point) => point.frame), [7, 15, 24, 79]);
  assert.deepEqual(block.segment, { in: 0, out: 119 });
});

test('generator: an unreadable frame rate is reported instead of assumed silently', { skip }, async () => {
  const opened = await page.run(openInGenerator, projects.unknown);
  assert.match(opened.status, /讀不到影格率，以 30 fps 估算/u);
});

test('generator: the cover fields are saved, and a counted kind continues the player\'s count', { skip }, async () => {
  const result = await page.run(async (first, second) => {
    const field = (name) => document.querySelector(`[data-report-field="${name}"]`);
    const type = (name, value) => {
      field(name).value = value;
      field(name).dispatchEvent(new Event('change', { bubbles: true }));
    };
    const saved = () => until(() => !state.dirty && !state.saveInFlight, 'the document to be saved');
    await openProject(first);
    const lockedForFirstDelivery = field('number').disabled;
    type('kind', 'mid');
    type('playerName', '王小明');
    type('number', '4');
    type('date', '2026-12-18');
    await saved();
    const period = field('period').value;
    await openProject(second);
    type('playerName', '王小明');
    type('kind', 'monthly');
    await saved();
    const suggested = field('number').value;
    await openProject(first);
    return { lockedForFirstDelivery, period, suggested, stored: state.activeProject.report, shown: field('number').value };
  }, projects.slow, projects.fast);
  assert.deepEqual(result, {
    lockedForFirstDelivery: true,
    period: '2026-12',
    suggested: '5',
    stored: { kind: 'mid', playerName: '王小明', number: 4, period: null, date: '2026-12-18' },
    shown: '4',
  });
});

test('generator: the cover preview is drawn, and follows the kind chosen in the toolbar', { skip }, async () => {
  const corners = await page.run(async (project) => {
    const picture = document.querySelector('#cover-preview');
    // The lower left corner: dark photo on a first delivery, light paper on a mid-cycle check.
    const corner = async () => {
      await picture.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d');
      context.drawImage(picture, 4, picture.naturalHeight - 8, 4, 4, 0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[0];
    };
    // How much of the title's area is as bright as its letters.
    const titleInk = async () => {
      await picture.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 40;
      const context = canvas.getContext('2d');
      const { naturalWidth: width, naturalHeight: height } = picture;
      context.drawImage(picture, width * 0.05, height * 0.64, width * 0.9, height * 0.2, 0, 0, 200, 40);
      const { data } = context.getImageData(0, 0, 200, 40);
      return data.filter((value, index) => index % 4 === 0 && value > 200).length / 8000;
    };
    await openProject(project);
    await until(() => !picture.hidden, 'the first preview');
    const before = picture.src;
    const first = await corner();
    const title = await titleInk();
    const kind = document.querySelector('.export-command-group [data-report-field="kind"]');
    kind.value = 'mid';
    kind.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => picture.src !== before, 'the new preview');
    return { first, title, mid: await corner() };
  }, projects.unknown);
  assert.ok(corners.first < 40, `first delivery is dark: ${corners.first}`);
  assert.ok(corners.title > 0.15, `the title is drawn: ${corners.title}`);
  assert.ok(corners.mid > 200, `mid-cycle check is light: ${corners.mid}`);
});

test('generator: the result of an export is visible without scrolling back', { skip }, async () => {
  const seen = await page.run(async (project) => {
    await openProject(project);
    scrollTo(0, document.documentElement.scrollHeight);
    document.querySelector('#export-report').click();
    const status = document.querySelector('#export-status');
    await until(() => status.dataset.state === 'completed', 'the export to finish');
    const box = status.getBoundingClientRect();
    return { text: status.textContent, height: box.height, inView: box.top >= 0 && box.bottom <= innerHeight };
  }, projects.slow);
  assert.match(seen.text, /輸出就緒/u);
  assert.ok(seen.height > 0);
  assert.equal(seen.inView, true);
});

for (const project of ['fast', 'compared']) {
  test(`generator: a click on the timeline goes on playing, a drag stops, a double click resets the speed (${project})`, { skip }, async () => {
    await page.run(openInGenerator, projects[project]);
    // The controls of one side of a comparison are tried, too.
    for (const which of project === 'compared' ? ['shared', 'side'] : ['shared']) {
      const box = await page.run(async (name) => {
        await generator.settled();
        const { card } = generator;
        const find = (selector) => (name === 'side' ? card.querySelector(`[data-frame-side-controls] ${selector}`) : generator.shared(selector));
        const timeline = find('[data-frame-timeline]');
        const toggle = find('[data-frame-action="toggle"]');
        const slider = generator.shared('[data-frame-rate]');
        globalThis.clicking = { timeline, toggle, slider, videos: [...card.querySelectorAll('[data-inline-video]')].slice(0, name === 'side' ? 1 : 2) };
        timeline.scrollIntoView({ block: 'center', behavior: 'instant' });
        await sleep(100);
        const { left, width, top, height } = timeline.getBoundingClientRect();
        return { left, width, y: top + height / 2 };
      }, which);
      const at = (part) => ({ x: box.left + box.width * part, y: box.y });
      const play = () => page.run(async () => {
        await until(() => !clicking.toggle.disabled, 'the button');
        if (clicking.videos.some((video) => video.paused)) clicking.toggle.click();
        await until(() => clicking.videos.every((video) => !video.paused), 'playback');
        await sleep(50);
      });
      const after = () => page.run(async () => {
        await sleep(100);
        await until(() => !clicking.toggle.disabled && clicking.videos.every((video) => !video.seeking), 'the end of the seek');
        await sleep(60);
        return { playing: clicking.videos.every((video) => !video.paused), button: clicking.toggle.getAttribute('aria-pressed') === 'true', frame: Number(clicking.timeline.value) / Number(clicking.timeline.max) };
      });
      await page.input(press(at(0.6)));
      assert.equal((await after()).playing, false, `${which}: a paused video stays paused`);
      for (const act of [press(at(0.2)), dragOver(at(0.2), [1, 2, 1])]) {
        await play();
        await page.input(act);
        const clicked = await after();
        assert.deepEqual([clicked.playing, clicked.button], [true, true], which);
        assert.ok(clicked.frame > 0.15 && clicked.frame < 0.85, `${which}: ${clicked.frame}`);
      }
      for (const distances of [[20, 40, 60], [20, 40, 20, 0]]) {
        await play();
        await page.input(dragOver(at(0.2), distances));
        const dragged = await after();
        assert.deepEqual([dragged.playing, dragged.button], [false, false], `${which} ${distances}`);
      }
    }
    const point = await page.run(async () => {
      clicking.slider.scrollIntoView({ block: 'center', behavior: 'instant' });
      await sleep(100);
      const { left, width, top, height } = clicking.slider.getBoundingClientRect();
      return { x: left + width * 0.7, y: top + height / 2 };
    });
    const rate = () => page.run(async () => { await sleep(80); return framePlayerRuntimeForCard(generator.card).playbackRate; });
    await page.input(press(point));
    assert.ok(await rate() > 2);
    await page.input(press(point));
    await page.input(press(point).map((event) => ({ ...event, clickCount: 2 })));
    assert.equal(await rate(), 1);
  });
}
