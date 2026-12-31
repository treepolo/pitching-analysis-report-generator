'use strict';

/**
 * Tells a click on the timeline from a drag. After a click a video that was
 * playing goes on from there; after a drag it stays where it was let go.
 *
 * Like frame-clock.js, the generator loads this file directly and exported
 * reports embed the same factory source.
 */
(function exposeTimelinePress(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = Object.freeze({ ...api, factorySource: factory.toString() });
  } else root.pitchingTimelinePress = api;
}(typeof globalThis === 'undefined' ? this : globalThis, () => {
  // A hand is never quite still: how far, in pixels, a click may slip.
  const SLIP = { mouse: 3, touch: 8 };
  // The slider's own events for a click can come just after the pointer is let go.
  const LATE = 500;

  function createTimelinePress({ isPlaying, resume, update = () => {} }) {
    let press = null; // of a video that was playing
    let isResuming = false;
    let clickedAt = -Infinity;
    let latest = null;
    let waiting = 0;

    return {
      // To be called for every event of the timeline, before the video is stopped for it.
      track(event) {
        const { type } = event;
        if (type === 'pointerdown') {
          const wasPlaying = isPlaying() || isResuming;
          isResuming = false;
          clickedAt = -Infinity;
          latest = null;
          press = wasPlaying && !(event.button > 0) ? { x: event.clientX, y: event.clientY, slip: SLIP[event.pointerType] ?? SLIP.touch } : null;
        } else if (type === 'pointermove') {
          // Coming back to where it began does not make it a click again.
          if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > press.slip) press = null;
        } else if (!press && (type === 'input' || type === 'change')) {
          if (event.timeStamp - clickedAt < LATE) isResuming = true;
        } else if (type === 'pointerup') {
          isResuming = press !== null;
          if (isResuming) clickedAt = event.timeStamp;
          press = null;
        } else if (type === 'pointercancel') press = null;
      },
      // The way to the chosen frame, which ends in true when it is on screen.
      // Anything that interrupts it, such as another seek, ends it in false.
      // One click can ask for it more than once, and not in order: a slider that is
      // disabled reports its change in the middle of that.
      follow(positioned) {
        latest = positioned;
        if (!isResuming) return;
        waiting += 1;
        void Promise.resolve(positioned).then((ok) => {
          waiting -= 1;
          if (!isResuming || (ok === false && waiting > 0)) return;
          isResuming = false;
          if (ok !== false && !isPlaying()) resume();
          update();
        });
      },
      // For the pointer let go without a new position.
      followLatest() { this.follow(latest); },
      // Still playing to the viewer, although the video stands still for a moment.
      isHolding: () => press !== null || isResuming,
      // The viewer wants the pause after all.
      cancel() {
        const wasHolding = press !== null || isResuming;
        press = null;
        isResuming = false;
        clickedAt = -Infinity;
        return wasHolding;
      },
    };
  }

  return { createTimelinePress };
}));
