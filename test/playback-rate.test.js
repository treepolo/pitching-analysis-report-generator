'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { clampRate, formatRate, rateToSlider, sliderToRate } = require('../src/playback-rate');

test('speeds are written without needless digits', () => {
  assert.deepEqual([1, 8, 0.5, 1 / 8, 1 / 64, 2.5, 29.97].map(formatRate), ['1', '8', '0.5', '0.125', '0.0156', '2.5', '29.97']);
});

test('speeds outside the range are limited, and nonsense keeps the current one', () => {
  assert.equal(clampRate('100'), 64);
  assert.equal(clampRate('0.001'), 1 / 64);
  for (const value of ['', '0', '-2', 'x']) assert.equal(clampRate(value, 4), 4);
});

for (const width of [140, 240, 800]) {
  test(`a ${width} pixel slider reaches every round speed, and speeds in between`, () => {
    const reached = new Set();
    for (let pixel = 0; pixel <= width; pixel += 1) reached.add(sliderToRate(-6 + 12 * pixel / width, width));
    for (const rate of [1 / 64, 1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16, 32, 64]) {
      assert.equal(sliderToRate(rateToSlider(rate), width), rate);
      if (rate <= 4 || width >= 240 && rate <= 8) assert.ok(reached.has(rate), `${rate} is not on any pixel`);
    }
    const between = [...reached].filter((rate) => rate > 1 && rate < 2);
    assert.ok(between.length >= (width >= 800 ? 40 : 1), `only ${between} between 1 and 2`);
  });
}

test('the slider never goes backwards', () => {
  let previous = 0;
  for (let position = -6; position <= 6; position += 0.001) {
    const rate = sliderToRate(position, 300);
    assert.ok(rate >= previous, `${rate} after ${previous}`);
    previous = rate;
  }
});
