'use strict';

const LOCKED_VIEWPORT = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no';

function mobileZoomLockScript() {
  return `<script data-report-mobile-zoom-lock>
(() => {
  const isPhoneLayout = () => window.matchMedia?.('(max-width: 700px)')?.matches === true;
  const blockGesture = (event) => {
    if (isPhoneLayout()) event.preventDefault();
  };
  const blockMultiTouch = (event) => {
    if (isPhoneLayout() && event.touches && event.touches.length > 1) event.preventDefault();
  };
  document.addEventListener('gesturestart', blockGesture, { passive: false });
  document.addEventListener('gesturechange', blockGesture, { passive: false });
  document.addEventListener('touchmove', blockMultiTouch, { passive: false });
})();
</script>`;
}

// The sliders follow the finger by themselves on an iPhone, and everywhere in a player that
// the page has turned by a quarter: the browser's own slider only follows it from side to side.
function rangeDragScript() {
  return `<script data-report-range-drag>
(() => {
  const isIOSWebKit = (() => {
    const userAgent = String(navigator.userAgent || '');
    const platform = String(navigator.platform || '');
    return /(?:iPad|iPhone|iPod)/iu.test(userAgent)
      || (platform === 'MacIntel' && Number(navigator.maxTouchPoints) > 1);
  })();
  if (isIOSWebKit) document.documentElement.classList.add('report-ios-webkit');

  const selector = 'input[type="range"][data-frame-timeline], input[type="range"][data-frame-rate]';
  const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));
  const sliderAt = (event) => {
    const input = event.target?.closest?.(selector);
    return input && (isIOSWebKit || (input.closest('.turn') && event.pointerType !== 'mouse')) ? input : null;
  };
  let active = null;

  const valueFromPointer = (input, { clientX, clientY }) => {
    const rect = input.getBoundingClientRect();
    const minimum = Number.isFinite(Number(input.min)) ? Number(input.min) : 0;
    const maximum = Number.isFinite(Number(input.max)) ? Number(input.max) : 100;
    const fallback = Number.isFinite(Number(input.value)) ? Number(input.value) : minimum;
    if (!(rect.width > 0) || !(maximum > minimum)) return fallback;

    const along = input.closest('.turn') ? (clientY - rect.top) / rect.height : (clientX - rect.left) / rect.width;
    const fraction = clamp(along, 0, 1);
    let value = minimum + fraction * (maximum - minimum);
    const step = Number(input.step);
    if (Number.isFinite(step) && step > 0) {
      value = minimum + Math.round((value - minimum) / step) * step;
    }
    return clamp(value, minimum, maximum);
  };

  const updateFromPointer = (input, event) => {
    const value = valueFromPointer(input, event);
    input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const ownsPointer = (event) => Boolean(
    active
    && active.input === event.target
    && active.pointerId === event.pointerId
  );

  // The browser's own slider would follow the same finger, by the edge of its
  // thumb and so to a slightly other place, and the two would take turns.
  document.addEventListener('touchstart', (event) => {
    if (sliderAt(event)) event.preventDefault();
  }, { capture: true, passive: false });

  document.addEventListener('pointerdown', (event) => {
    const input = sliderAt(event);
    if (!input || input.disabled || event.isPrimary === false) return;
    active = { input, pointerId: event.pointerId };
    event.preventDefault();
    try { input.focus({ preventScroll: true }); } catch { input.focus?.(); }
    try { input.setPointerCapture?.(event.pointerId); } catch {}
    updateFromPointer(input, event);
  }, { capture: true, passive: false });

  document.addEventListener('pointermove', (event) => {
    if (!ownsPointer(event)) return;
    event.preventDefault();
    updateFromPointer(active.input, event);
  }, { capture: true, passive: false });

  document.addEventListener('pointerup', (event) => {
    if (!ownsPointer(event)) return;
    const { input, pointerId } = active;
    event.preventDefault();
    updateFromPointer(input, event);
    try { input.releasePointerCapture?.(pointerId); } catch {}
    active = null;
  }, { capture: true, passive: false });

  document.addEventListener('pointercancel', (event) => {
    if (!ownsPointer(event)) return;
    const { input, pointerId } = active;
    try { input.releasePointerCapture?.(pointerId); } catch {}
    active = null;
  }, { capture: true, passive: false });
})();
</script>`;
}

module.exports = { LOCKED_VIEWPORT, rangeDragScript, mobileZoomLockScript };
