'use strict';

/**
 * Playback speeds: their range, how they are written, and how the slider and
 * the number field choose them.
 *
 * Like frame-clock.js, the generator loads this file directly and exported
 * reports embed the same factory source.
 */
(function exposePlaybackRate(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = Object.freeze({ ...api, factorySource: factory.toString() });
  } else root.pitchingPlaybackRate = api;
}(typeof globalThis === 'undefined' ? this : globalThis, () => {
  const RATE_MIN = 1 / 64;
  const RATE_MAX = 64;
  const RATE_DEFAULT = 1;
  // The slider holds the exponent: every doubling takes up the same distance.
  const SLIDER_MIN = -6;
  const SLIDER_MAX = 6;
  // How close, in pixels, the slider has to come to a round speed to take it.
  const PULL = 6;
  const ROUND_RATES = [1 / 64, 1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const WHOLE_FROM = 10;

  const clampRate = (value, fallback = RATE_DEFAULT) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.min(RATE_MAX, Math.max(RATE_MIN, parsed));
  };
  const formatRate = (value) => {
    const rate = clampRate(value);
    return String(Number(rate.toFixed(rate < 0.1 ? 4 : rate < 1 ? 3 : 2)));
  };
  const rateToSlider = (value) => Math.log2(clampRate(value));

  // Stepless, except that round speeds attract the slider. Where they lie close
  // together they never take more than 40 % of the way to the next one.
  function sliderToRate(value, width) {
    const position = Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, Number(value) || 0));
    const rate = 2 ** position;
    if (rate >= WHOLE_FROM) return Math.round(rate);
    const pull = width > 0 ? PULL * (SLIDER_MAX - SLIDER_MIN) / width : 0;
    const above = ROUND_RATES.findIndex((round) => round >= rate);
    const low = ROUND_RATES[Math.max(0, above - 1)];
    const high = ROUND_RATES[above];
    const reach = Math.min(pull, Math.log2(high / low) * 0.4);
    if (Math.log2(high) - position <= reach) return high;
    if (position - Math.log2(low) <= reach) return low;
    return Number(formatRate(rate));
  }

  // The player refreshes its controls all the time, during playback with every
  // picture. A field that is being typed in must be left alone until then.
  const typing = new WeakSet();
  function watchTyping(document) {
    const field = ({ target }) => (target.matches?.('[data-frame-rate-input]') ? target : null);
    document.addEventListener('input', (event) => { if (field(event)) typing.add(event.target); }, true);
    for (const done of ['change', 'focusout']) {
      document.addEventListener(done, (event) => { typing.delete(event.target); }, true);
    }
    // The first tap selects the number, so that typing replaces it.
    document.addEventListener('click', (event) => {
      if (field(event) && !typing.has(event.target)) event.target.select();
    });
  }
  function showRate({ input, slider, rate, disabled }) {
    for (const control of [input, slider]) {
      // Disabling a control takes the keyboard or the finger away from it.
      if (control) control.disabled = disabled && control !== control.ownerDocument.activeElement;
    }
    if (input && !typing.has(input)) input.value = formatRate(rate);
    if (slider) slider.value = String(rateToSlider(rate));
  }

  return {
    RATE_DEFAULT, RATE_MAX, RATE_MIN, SLIDER_MAX, SLIDER_MIN,
    clampRate, formatRate, rateToSlider, showRate, sliderToRate, watchTyping,
  };
}));
