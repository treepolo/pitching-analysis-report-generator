'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const {
  createProject, createTestTemp, press, skip, startElectron, track, typeKeys,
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
    unknown: (await createProject(root, ['unknown-timing.webm'], single())).project.id,
    old240: old240.project.id,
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
  globalThis.generator = {
    card,
    video: card.querySelector('[data-inline-video]'),
    settled: async () => {
      await until(() => ['ready', 'paused'].includes(runtime.lifecycle) && runtime.exactSeek === null
        && !generator.video.seeking, 'the generator player to settle');
      await sleep(70);
    },
    click: (action) => card.querySelector(`[data-frame-action="${action}"]`).click(),
    state: () => ({
      label: Number(card.querySelector('[data-frame-current], [data-frame-position]').textContent.match(/\d+/u)[0]) - 1,
      picture: pictureOf(generator.video),
    }),
  };
  await generator.settled();
  return { total: framePlayerFrameCount(blockForEditorCard(card).block, runtime, card), status: card.textContent };
}

for (const [name, count, rate] of [['slow', 75, '30 fps'], ['fast', 240, '240 fps']]) {
  test(`generator: every step shows the numbered picture (${rate})`, { skip }, async () => {
    const opened = await page.run(openInGenerator, projects[name]);
    assert.equal(opened.total, count);
    assert.ok(opened.status.includes(rate), 'the detected frame rate is shown');
    const seen = await page.run(async () => {
      const states = [];
      for (let step = 0; step < 20; step += 1) {
        generator.click('next');
        await generator.settled();
        states.push(generator.state());
      }
      return states;
    });
    assert.deepEqual(seen, Array.from({ length: 20 }, (_, index) => ({ label: index + 1, picture: index + 1 })));
  });
}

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
