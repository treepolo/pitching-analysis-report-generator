'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const {
  iosRangeDragScript,
  mobileZoomLockScript,
} = require('../../src/export/report-touch-runtime');

test('iOS report ranges derive drag values only from pointer X without changing hit geometry', () => {
  const script = iosRangeDragScript();
  assert.match(script, /iPad\|iPhone\|iPod/u);
  assert.match(script, /navigator\.maxTouchPoints/u);
  const gateIndex = script.indexOf('if (!isIOSWebKit) return;');
  const classIndex = script.indexOf("document.documentElement.classList.add('report-ios-webkit');");
  const listenerIndex = script.indexOf("document.addEventListener('pointerdown'");
  assert.ok(gateIndex >= 0 && classIndex > gateIndex && listenerIndex > classIndex);
  assert.match(script, /data-frame-timeline/u);
  assert.match(script, /data-frame-rate/u);
  assert.match(script, /valueFromClientX/u);
  assert.match(script, /event\.clientX/u);
  assert.doesNotMatch(script, /clientY/u);
  assert.match(script, /setPointerCapture/u);
  assert.match(script, /releasePointerCapture/u);
  assert.match(script, /event\.preventDefault\(\)/u);
  assert.match(script, /dispatchEvent\(new Event\('input', \{ bubbles: true \}\)\)/u);
  assert.doesNotMatch(script, /style\.(?:width|height|padding)|getBoundingClientRect\(\)[\s\S]*?\+\s*\d+/u);
  const body = script.replace(/^<script[^>]*>/u, '').replace(/<\/script>$/u, '');
  assert.doesNotThrow(() => new vm.Script(body));
});

test('mobile zoom lock blocks pinch-style gestures only in phone layout', () => {
  const script = mobileZoomLockScript();
  assert.match(script, /matchMedia\?\.\('\(max-width: 700px\)'\)/u);
  assert.match(script, /gesturestart/u);
  assert.match(script, /gesturechange/u);
  assert.match(script, /event\.touches\.length > 1/u);
  assert.match(script, /passive: false/u);
  const body = script.replace(/^<script[^>]*>/u, '').replace(/<\/script>$/u, '');
  assert.doesNotThrow(() => new vm.Script(body));
});
