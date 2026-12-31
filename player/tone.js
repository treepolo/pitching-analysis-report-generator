'use strict';

/**
 * Turns the picture settings into one curve: which brightness each brightness
 * becomes, both 0..1. Also loaded by the page.
 */
(function exposeTone(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.playerTone = factory();
}(typeof globalThis === 'undefined' ? this : globalThis, () => {
  const STEPS = 256;
  const GAMMA = 2.2;
  const clamp = (value) => Math.min(1, Math.max(0, value));

  function toneCurve({ brightness = 0, exposure = 0, contrast = 0, shadows = 0, highlights = 0 } = {}) {
    return Array.from({ length: STEPS }, (_, i) => {
      let tone = i / (STEPS - 1);
      // In stops, on the light itself, as a camera would.
      tone = clamp((tone ** GAMMA * 2 ** exposure) ** (1 / GAMMA));
      // Each acts on its own end and fades towards the other. Black stays black.
      const dark = tone * (1 - tone) ** 3;
      const light = tone ** 3;
      tone = clamp(tone + shadows / 100 * (shadows > 0 ? 1.9 : 0.95) * dark + highlights / 100 * 0.32 * light);
      tone = clamp(0.5 + (tone - 0.5) * 2 ** (contrast / 100 * 1.3));
      return clamp(tone + brightness / 100 * 0.5);
    });
  }

  return { toneCurve };
}));
