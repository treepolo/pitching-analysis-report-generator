'use strict';

/**
 * Two quick clicks on the handle of a slider bring it back to 0. Loaded by the
 * generator and by the player.
 *
 * Not the browser's "dblclick": that also comes for two clicks beside the
 * handle, and for a drag right after another, where the slider itself moves.
 */
(() => {
  const REACH = 12; // pixels around the middle of the narrow handle
  const STILL = 3;

  function watchSliderReset(document, selector) {
    let first = null; // the click before, if it was on a handle
    let wasReset = false;

    const isOnHandle = (slider, x) => {
      const { left, width } = slider.getBoundingClientRect();
      const part = (Number(slider.value) - Number(slider.min)) / (Number(slider.max) - Number(slider.min));
      return Math.abs(x - left - width * part) <= REACH;
    };
    // Before the slider itself, which would take hold of the handle.
    document.addEventListener('mousedown', (event) => {
      const slider = event.target.closest?.(selector);
      if (!slider || slider.disabled || event.button !== 0) { first = null; return; }
      if (event.detail > 1 && wasReset) { event.preventDefault(); return; }
      wasReset = event.detail === 2 && first?.slider === slider && Math.abs(event.clientX - first.x) <= STILL;
      if (!wasReset) {
        first = isOnHandle(slider, event.clientX) ? { slider, x: event.clientX } : null;
        return;
      }
      event.preventDefault();
      first = null;
      slider.value = '0';
      for (const type of ['input', 'change']) slider.dispatchEvent(new Event(type, { bubbles: true }));
    }, true);
    document.addEventListener('mousemove', (event) => {
      if (first && event.buttons === 1 && Math.abs(event.clientX - first.x) > STILL) first = null;
    }, true);
  }

  window.pitchingSliderReset = Object.freeze({ watchSliderReset });
})();
