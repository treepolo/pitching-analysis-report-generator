'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createTimelinePress } = require('../src/timeline-press');

const target = { value: '50', min: '0', max: '100', clientWidth: 200 };
const mouse = (type, clientX, timeStamp = 0) => ({ type, clientX, clientY: 0, timeStamp, target, button: 0, pointerType: 'mouse' });
const settle = () => new Promise((resolve) => setImmediate(resolve));

function player(isPlaying = true) {
  const seen = { playing: isPlaying, resumed: 0 };
  const press = createTimelinePress({ isPlaying: () => seen.playing, resume: () => { seen.playing = true; seen.resumed += 1; } });
  const click = () => { press.track(mouse('pointerdown', 10)); seen.playing = false; press.track(mouse('pointerup', 10)); };
  return { seen, press, click };
}

test('it goes on from the seek that succeeds, whichever is reported first', async () => {
  for (const results of [[true, false], [false, true]]) {
    const { seen, press, click } = player();
    click();
    for (const ok of results) press.follow(Promise.resolve(ok));
    await settle();
    assert.equal(seen.resumed, 1);
  }
});

test('an interrupted seek, a pause on the way and a paused video do not start playing', async () => {
  const interrupted = player();
  interrupted.click();
  interrupted.press.follow(Promise.resolve(false));
  await settle();
  assert.deepEqual([interrupted.seen.resumed, interrupted.press.isHolding()], [0, false]);

  const paused = player();
  paused.click();
  paused.press.follow(Promise.resolve(true));
  assert.equal(paused.press.cancel(), true);
  await settle();
  assert.equal(paused.seen.resumed, 0);

  const resting = player(false);
  resting.click();
  resting.press.follow(Promise.resolve(true));
  await settle();
  assert.equal(resting.seen.resumed, 0);
});

test('a second click while the first is still on its way goes on playing, too', async () => {
  const { seen, press, click } = player();
  click();
  press.follow(new Promise((resolve) => { setImmediate(() => resolve(false)); }));
  click();
  press.follow(Promise.resolve(true));
  await settle();
  await settle();
  assert.equal(seen.resumed, 1);
});

test('a change that the slider reports late is still part of the click, one of the keyboard is not', async () => {
  const { seen, press, click } = player();
  click();
  press.follow(Promise.resolve(true));
  await settle();
  for (const [when, resumed] of [[20, 2], [5000, 2]]) {
    press.track({ type: 'change', target, timeStamp: when });
    seen.playing = false;
    press.follow(Promise.resolve(true));
    await settle();
    assert.equal(seen.resumed, resumed);
  }
});

test('a drag in any direction is no click: a player turned by a quarter has its timeline upright', async () => {
  const { seen, press } = player();
  press.track({ ...mouse('pointerdown', 10), clientY: 10 });
  seen.playing = false;
  press.track({ ...mouse('pointermove', 10), clientY: 60 });
  press.track({ ...mouse('pointerup', 10), clientY: 60 });
  press.follow(Promise.resolve(true));
  await settle();
  assert.equal(seen.resumed, 0);
});
