'use strict';

const { factorySource: frameClockSource } = require('../frame-clock');
const { factorySource: playbackRateSource } = require('../playback-rate');
const { factorySource: timelinePressSource } = require('../timeline-press');

/**
 * Standalone native-video frame-player runtime.
 *
 * The editor and the portable report intentionally use the same browser
 * primitives: a real HTMLMediaElement, currentTime-based frame addressing,
 * seeked/requestVideoFrameCallback confirmation, and a requestAnimationFrame
 * clock only when Chromium rejects the requested playbackRate.  The portable
 * report supplies relative video URLs; it does not need Electron or IPC.
 * In a single-file report, direct-video.js stands in for the media element.
 */
function renderNativeFramePlayerScript() {
  return `
  (() => {
    const { createDualFrameMap, createFrameClock, trackPresentedFrame } = (${frameClockSource})();
    const {
      RATE_DEFAULT, clampRate, showRate, sliderToRate, watchTyping,
    } = (${playbackRateSource})();
    const { createTimelinePress } = (${timelinePressSource})();
    watchTyping(document);
    const numberValue = (value, fallback = null) => {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));
    const clockNow = () => (typeof performance !== 'undefined' && Number.isFinite(performance.now())
      ? performance.now()
      : Date.now());
    const isIOSWebKit = (() => {
      if (typeof navigator === 'undefined') return false;
      const userAgent = String(navigator.userAgent || '');
      const platform = String(navigator.platform || '');
      return /(?:iPad|iPhone|iPod)/iu.test(userAgent)
        || (platform === 'MacIntel' && Number(navigator.maxTouchPoints) > 1);
    })();
    const waitForMediaEvent = (media, eventName, timeout = 300) => new Promise((resolve) => {
      if (!media?.addEventListener) { resolve(); return; }
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        media.removeEventListener(eventName, finish);
        resolve();
      };
      const timer = setTimeout(finish, timeout);
      media.addEventListener(eventName, finish, { once: true });
    });
    const pauseMediaForRateChange = async (media) => {
      if (!media || media.paused) return;
      const paused = waitForMediaEvent(media, 'pause', 250);
      media.pause();
      await paused;
    };
    const frameTimesFor = (side) => {
      try {
        const parsed = JSON.parse(side.dataset.frameTimes || '[]');
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };

    const nativePlayerBlockFor = (item) => item?.matches?.('[data-native-frame-player-block]')
      ? item
      : item?.closest?.('[data-native-frame-player-block]');
    const stopOtherNativeFramePlayers = (activeBlock) => {
      if (!activeBlock) return;
      document.querySelectorAll('[data-native-frame-player-block]').forEach((block) => {
        if (block === activeBlock) return;
        const actions = block.__nativeFramePlayerActions;
        if (typeof actions?.stop === 'function') actions.stop();
      });
    };
    const selectNativeFramePlayer = (item) => {
      const selectedBlock = nativePlayerBlockFor(item);
      document.querySelectorAll('[data-native-frame-player-block]').forEach((block) => {
        const selected = block === selectedBlock;
        block.dataset.frameSelected = selected ? 'true' : 'false';
        block.setAttribute('aria-selected', selected ? 'true' : 'false');
      });
      document.querySelectorAll('[data-native-frame-player]').forEach((side) => {
        side.dataset.frameSelected = 'false';
        side.setAttribute('aria-selected', 'false');
      });
    };
    const selectedNativeFramePlayer = () => document.querySelector('[data-native-frame-player-block][data-frame-selected="true"]');
    const nativeKeyboardTargetIsEditable = (target) => Boolean(
      target?.matches?.('input:not([type="range"]), textarea, select, [contenteditable="true"]')
      || target?.isContentEditable
    );
    const updateToggleControl = (toggle, disabled, playing) => {
      if (!toggle) return;
      const icon = playing ? '⏸' : '▶';
      const pressed = playing ? 'true' : 'false';
      const label = playing ? '暫停' : '播放';
      if (toggle.disabled !== disabled) toggle.disabled = disabled;
      if (toggle.textContent !== icon) toggle.textContent = icon;
      if (toggle.getAttribute('aria-pressed') !== pressed) toggle.setAttribute('aria-pressed', pressed);
      if (toggle.getAttribute('aria-label') !== label) toggle.setAttribute('aria-label', label);
      if (toggle.title !== label) toggle.title = label;
    };

    // Only the number changes; the words around it belong to the report's markup.
    const showNumber = (output, value) => {
      const number = output?.querySelector('b');
      if (number) number.textContent = String(value);
    };
    const paintSlider = (slider) => {
      const range = Number(slider.max) - Number(slider.min);
      slider.style.setProperty('--p', (range > 0 ? (Number(slider.value) - Number(slider.min)) / range * 100 : 0) + '%');
    };
    document.querySelectorAll('[data-native-frame-player]').forEach((side) => {
      const video = side.querySelector('[data-player-video]');
      if (!video) return;
      const timeline = side.querySelector('[data-frame-timeline]');
      const currentPosition = side.querySelector('[data-frame-current], [data-frame-position]');
      const totalPosition = side.querySelector('[data-frame-total]');
      const previous = side.querySelector('[data-frame-action="previous"]');
      const next = side.querySelector('[data-frame-action="next"]');
      const toggle = side.querySelector('[data-frame-action="toggle"]');
      const rateInput = side.querySelector('[data-frame-rate-input]');
      const rateSlider = side.querySelector('[data-frame-rate]');
      const resetRate = side.querySelector('[data-frame-action="reset-rate"]');
      const loopInput = side.querySelector('[data-frame-loop]');
      const status = side.querySelector('[data-frame-player-status]');
      const sideStatus = side.querySelector('[data-frame-side-status]');
      const placeholder = side.querySelector('[data-frame-placeholder]');
      const sharedBlockForSide = side.closest('[data-native-frame-player-block]');
      // WebKit's own player needs detours that direct decoding does not.
      const needsAppleCare = () => isIOSWebKit && !video.directVideo;
      const isSharedSide = () => Boolean(sharedBlockForSide?.querySelector('[data-frame-shared-controls]'));
      const frameTimes = frameTimesFor(side);
      const segment = { in: numberValue(side.dataset.segmentIn, 0), out: numberValue(side.dataset.segmentOut, 0) };
      const createClock = () => createFrameClock({
        fps: side.dataset.frameFps,
        frameCount: side.dataset.frameCount,
        frameTimes,
        duration: video.duration,
      });
      let clock = createClock();
      const runtime = {
        count: clock.count,
        index: 0,
        rate: RATE_DEFAULT,
        ratePreview: null,
        rateCommitSerial: 0,
        rateGestureActive: false,
        rateGestureResume: false,
        rateGestureSettled: null,
        playing: false,
        playOperation: null,
        manual: false,
        manualTime: null,
        manualTimestamp: null,
        manualFrame: null,
        seekSerial: 0,
        operationSerial: 0,
        rateSerial: 0,
        exactSeek: null,
        pendingSeek: null,
        dragActive: false,
        dragTarget: null,
        dragFrame: null,
        rateTransition: false,
        loopTransition: false,
        settling: false,
        loaded: false,
        metadataInitialized: false,
        firstFrameReady: false,
        lifecycle: 'idle',
      };

      const setStatus = (message, stateName = '') => {
        if (!status) return;
        status.textContent = message;
        status.dataset.state = stateName;
      };
      const setSideStatus = (message, stateName = '') => {
        if (!sideStatus) return;
        sideStatus.textContent = message;
        sideStatus.dataset.state = stateName;
      };
      const frameCount = () => clock.count;
      const segmentBounds = () => clock.segmentBounds(segment);
      const segmentStartIndex = () => segmentBounds().startFrame;
      const nativeRate = (rate) => {
        try {
          video.playbackRate = rate;
          const actual = Number(video.playbackRate);
          return Number.isFinite(actual) && Math.abs(actual - rate) < 0.001;
        } catch {
          return false;
        }
      };
      const holdNativeRate = () => {
        try { video.playbackRate = RATE_DEFAULT; } catch {}
      };
      const updateRateControls = (disabled = Boolean(rateInput?.disabled)) => {
        const displayedRate = runtime.ratePreview === null ? runtime.rate : runtime.ratePreview;
        showRate({ input: rateInput, slider: rateSlider, rate: displayedRate, disabled });
        if (rateSlider) paintSlider(rateSlider);
      };
      const press = createTimelinePress({
        isPlaying: () => runtime.playing || runtime.playOperation !== null || runtime.loopTransition,
        // Without a loop, the end is where it would have stopped by itself.
        resume: () => { if (loopInput?.checked || runtime.index < segmentBounds().endFrame) void play(); },
        update: () => updateControls(),
      });
      const updateControls = () => {
        const count = frameCount();
        const maximum = Math.max(0, count - 1);
        const unavailable = !runtime.loaded
          || runtime.lifecycle === 'idle'
          || runtime.lifecycle === 'loading'
          || runtime.lifecycle === 'error'
          || !runtime.firstFrameReady
          || runtime.exactSeek !== null;
        const pending = unavailable || runtime.playOperation !== null;
        const togglePending = unavailable || runtime.rateTransition || runtime.rateGestureActive;
        const playbackIntentActive = runtime.playing || runtime.playOperation !== null;
        runtime.index = clamp(runtime.index, 0, maximum);
        if (timeline) {
          timeline.max = String(maximum);
          timeline.value = String(runtime.index);
          paintSlider(timeline);
          timeline.disabled = count <= 0 || pending;
        }
        showNumber(currentPosition, count > 0 ? runtime.index + 1 : '--');
        showNumber(totalPosition, count > 0 ? count : '--');
        if (previous) previous.disabled = count <= 0 || pending || runtime.index <= 0;
        if (next) next.disabled = count <= 0 || pending || runtime.index >= maximum;
        const holding = press.isHolding();
        updateToggleControl(toggle, count <= 0 || (togglePending && !holding), playbackIntentActive || holding);
        if (resetRate) resetRate.disabled = count <= 0 || pending;
        if (loopInput) loopInput.disabled = count <= 0 || pending;
        updateRateControls(count <= 0 || pending);
      };
      const syncProgress = (time = video.currentTime) => {
        if (!runtime.manual && (runtime.dragActive && video.paused)) return;
        const sourceTime = runtime.manual && Number.isFinite(runtime.manualTime)
          ? runtime.manualTime
          : numberValue(time, 0);
        runtime.index = clock.indexAt(sourceTime);
        updateControls();
      };
      const hidePlaceholder = () => {
        if (placeholder && runtime.firstFrameReady && (video.readyState >= 2 || !video.paused)) placeholder.hidden = true;
      };
      const cancelManual = () => {
        if (runtime.manualFrame !== null) {
          if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(runtime.manualFrame);
          else clearTimeout(runtime.manualFrame);
        }
        runtime.manualFrame = null;
        runtime.manualTimestamp = null;
        runtime.manualTime = null;
        runtime.manual = false;
      };
      const scheduleManual = (callback) => {
        if (typeof window.requestAnimationFrame === 'function') {
          runtime.manualFrame = window.requestAnimationFrame(callback);
        } else {
          runtime.manualFrame = setTimeout(() => callback(clockNow()), 16);
        }
      };
      const cancelPendingSeek = () => {
        if (runtime.pendingSeek?.cancel) runtime.pendingSeek.cancel();
        runtime.pendingSeek = null;
      };
      const waitPresentedFrame = (targetTime, tolerance, timeout = 500) => {
        if (typeof video.requestVideoFrameCallback !== 'function') return Promise.resolve(true);
        return new Promise((resolve) => {
          let finished = false;
          let callbackId = null;
          const finish = (value) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (!value && callbackId !== null && typeof video.cancelVideoFrameCallback === 'function') {
              video.cancelVideoFrameCallback(callbackId);
            }
            resolve(value);
          };
          const timer = setTimeout(() => finish(false), timeout);
          const onFrame = (_now, metadata) => {
            if (finished) return;
            const mediaTime = Number(metadata?.mediaTime);
            const currentTime = Number(video.currentTime);
            if ((Number.isFinite(mediaTime) && Math.abs(mediaTime - targetTime) <= tolerance)
              || (!video.seeking && Number.isFinite(currentTime) && Math.abs(currentTime - targetTime) <= tolerance)) {
              finish(true);
              return;
            }
            callbackId = video.requestVideoFrameCallback(onFrame);
          };
          callbackId = video.requestVideoFrameCallback(onFrame);
        });
      };
      const seekVideoExact = (targetTime, serial, tolerance) => {
        cancelPendingSeek();
        return new Promise((resolve) => {
          let finished = false;
          let frameWait = null;
          let waitingForFrame = false;
          const operation = { cancel: () => finish(false) };
          const readyAtTarget = () => !video.seeking
            && video.readyState >= 1
            && Math.abs((Number(video.currentTime) || 0) - targetTime) <= tolerance;
          const settledAtTarget = () => video.readyState >= 2
            && Number.isFinite(Number(video.currentTime))
            && Math.abs((Number(video.currentTime) || 0) - targetTime) <= Math.max(tolerance * 4, 0.25);
          const finish = async (success) => {
            if (finished) return;
            finished = true;
            video.removeEventListener('seeked', onSeeked);
            clearTimeout(timer);
            if (runtime.pendingSeek === operation) runtime.pendingSeek = null;
            if (frameWait) await frameWait;
            resolve(Boolean(success) && serial === runtime.seekSerial);
          };
          const waitForFrame = () => {
            if (serial !== runtime.seekSerial) {
              void finish(false);
              return;
            }
            if (readyAtTarget() || settledAtTarget()) {
              void finish(true);
              return;
            }
            if (typeof video.requestVideoFrameCallback !== 'function') {
              void finish(readyAtTarget() || settledAtTarget());
              return;
            }
            if (waitingForFrame) return;
            waitingForFrame = true;
            frameWait = waitPresentedFrame(targetTime, tolerance, 1000);
            void frameWait.then((presented) => finish(presented || readyAtTarget() || settledAtTarget()));
          };
          const onSeeked = () => {
            if (serial !== runtime.seekSerial) {
              void finish(false);
              return;
            }
            if (readyAtTarget() || settledAtTarget()) {
              waitForFrame();
              return;
            }
            try { video.currentTime = targetTime; } catch { void finish(false); }
          };
          const timer = setTimeout(() => finish(readyAtTarget() || settledAtTarget()), 2500);
          runtime.pendingSeek = operation;
          video.addEventListener('seeked', onSeeked);
          if (Math.abs((Number(video.currentTime) || 0) - targetTime) < 0.0001 && video.readyState >= 1) {
            waitForFrame();
            return;
          }
          try { video.currentTime = targetTime; } catch { void finish(false); }
        });
      };
      const seekExact = async (targetIndex, announce = true, time = null) => {
        if (runtime.manualFrame !== null) {
          if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(runtime.manualFrame);
          else clearTimeout(runtime.manualFrame);
          runtime.manualFrame = null;
        }
        runtime.dragTarget = null;
        if (frameCount() <= 0) return false;
        const bounds = segmentBounds();
        const target = clamp(Math.round(targetIndex), bounds.startFrame, bounds.endFrame);
        const previousIndex = runtime.index;
        runtime.settling = false;
        const serial = ++runtime.seekSerial;
        const operation = ++runtime.operationSerial;
        runtime.playOperation = null;
        runtime.index = target;
        runtime.playing = false;
        runtime.exactSeek = serial;
        runtime.rateTransition = false;
        cancelManual();
        video.pause();
        updateControls();
        if (announce) setStatus('正在定位第 ' + (target + 1) + ' 幀…', 'pending');
        const targetTime = time ?? clock.seekTime(target);
        const tolerance = Math.max(0.02, (0.5 / clock.fps) + 0.01);
        const result = await seekVideoExact(targetTime, serial, tolerance);
        if (runtime.exactSeek === serial) runtime.exactSeek = null;
        if (operation !== runtime.operationSerial || serial !== runtime.seekSerial || !side.isConnected) return false;
        if (result) {
          runtime.index = target;
          hidePlaceholder();
          updateControls();
          if (announce) setStatus('已顯示第 ' + (target + 1) + ' 幀。', 'loaded');
          return true;
        }
        runtime.index = previousIndex;
        updateControls();
        if (announce) setStatus('影片定位未完成，請重試。', 'error');
        return false;
      };
      const seekApproximate = (targetIndex) => {
        if (frameCount() <= 0) return;
        const bounds = segmentBounds();
        const target = clamp(Math.round(targetIndex), bounds.startFrame, bounds.endFrame);
        runtime.settling = false;
        // The user now owns the position: nothing pending may resume playback.
        runtime.operationSerial += 1;
        runtime.playOperation = null;
        runtime.index = target;
        runtime.playing = false;
        cancelManual();
        video.pause();
        const targetTime = clock.seekTime(target);
        try {
          if (video.seeking || typeof video.fastSeek !== 'function') video.currentTime = targetTime;
          else video.fastSeek(targetTime);
        } catch { video.currentTime = targetTime; }
        updateControls();
      };
      const requestApproximate = (targetIndex) => {
        runtime.dragTarget = targetIndex;
        if (runtime.dragFrame !== null) return;
        const callback = () => {
          runtime.dragFrame = null;
          const latest = runtime.dragTarget;
          runtime.dragTarget = null;
          if (latest !== null && side.isConnected) seekApproximate(latest);
        };
        runtime.dragFrame = typeof window.requestAnimationFrame === 'function'
          ? window.requestAnimationFrame(callback)
          : setTimeout(callback, 0);
      };
      // The last picture can reach the screen just after playback was paused,
      // so the label keeps following it until the next seek or play.
      const showPresentedFrame = () => {
        if (!runtime.loaded || isSharedSide()) return;
        runtime.settling = true;
        runtime.index = presented.settledFrame(clock);
      };
      const stop = (message = null) => {
        const wasMoving = !video.paused && runtime.exactSeek === null;
        runtime.operationSerial += 1;
        runtime.playOperation = null;
        runtime.playing = false;
        runtime.rateTransition = false;
        runtime.ratePreview = null;
        runtime.rateCommitSerial += 1;
        runtime.rateGestureActive = false;
        runtime.rateGestureResume = false;
        runtime.rateGestureSettled = null;
        cancelManual();
        ++runtime.seekSerial;
        runtime.exactSeek = null;
        runtime.dragActive = false;
        runtime.dragTarget = null;
        cancelPendingSeek();
        video.pause();
        if (wasMoving) showPresentedFrame();
        updateControls();
        if (message) setStatus(message, 'loaded');
        // After a loop restart or on a busy computer, Chromium can show one more picture
        // without reporting it. Going to the numbered frame makes the two agree.
        if (wasMoving && !video.directVideo && !needsAppleCare() && !isSharedSide()) void seekExact(runtime.index, false);
      };
      const startManual = () => {
        cancelManual();
        ++runtime.seekSerial;
        runtime.exactSeek = null;
        runtime.manual = true;
        runtime.playing = true;
        runtime.lifecycle = 'playing';
        const bounds = segmentBounds();
        const indexedTime = clock.seekTime(runtime.index);
        const displayedTime = Number(video.currentTime);
        runtime.manualTime = Number.isFinite(displayedTime) && !video.seeking
          && Math.abs(displayedTime - indexedTime) <= 0.25
          ? Math.max(bounds.start, displayedTime)
          : Math.max(bounds.start, indexedTime);
        runtime.manualTimestamp = null;
        video.pause();
        holdNativeRate();
        const serial = runtime.seekSerial;
        const tick = (timestamp) => {
          if (serial !== runtime.seekSerial || !runtime.manual || !runtime.playing || !side.isConnected) {
            cancelManual();
            return;
          }
          const now = Number(timestamp);
          const currentTimestamp = Number.isFinite(now) ? now : clockNow();
          const previousTimestamp = runtime.manualTimestamp;
          runtime.manualTimestamp = currentTimestamp;
          const elapsed = Number.isFinite(previousTimestamp)
            ? Math.min(0.1, Math.max(0, (currentTimestamp - previousTimestamp) / 1000))
            : 0;
          const currentBounds = segmentBounds();
          let nextTime = (Number.isFinite(runtime.manualTime) ? runtime.manualTime : currentBounds.start)
            + elapsed * clampRate(runtime.rate);
          const displayed = Number(video.currentTime);
          if (!video.seeking && Number.isFinite(displayed)) nextTime = Math.max(nextTime, displayed);
          if (currentBounds.end !== null && currentBounds.end > currentBounds.start && nextTime >= currentBounds.end) {
            if (loopInput?.checked) {
              const span = currentBounds.end - currentBounds.start;
              nextTime = currentBounds.start + ((nextTime - currentBounds.start) % span);
            } else {
              runtime.manual = false;
              runtime.playing = false;
              runtime.lifecycle = 'paused';
              video.currentTime = currentBounds.endSeek;
              video.pause();
              updateControls();
              setStatus('已到達區段終點。', 'loaded');
              return;
            }
          }
          runtime.manualTime = nextTime;
          const targetFrame = clock.indexAt(nextTime);
          const displayedFrame = clock.indexAt(displayed);
          if (!video.seeking && displayedFrame !== targetFrame) {
            try { video.currentTime = clock.seekTime(targetFrame); } catch {
              runtime.manual = false;
              runtime.playing = false;
              runtime.lifecycle = 'error';
              setStatus('影片定位未完成，請重試。', 'error');
              updateControls();
              return;
            }
          }
          syncProgress(nextTime);
          scheduleManual(tick);
        };
        setStatus('播放中（使用擴充速度時鐘）。', 'loaded');
        updateControls();
        scheduleManual(tick);
        return true;
      };
      const play = async ({ fromRateTransition = false } = {}) => {
        const count = frameCount();
        if (count <= 0 || !runtime.loaded || !runtime.firstFrameReady
          || runtime.lifecycle === 'idle' || runtime.lifecycle === 'loading' || runtime.lifecycle === 'error'
          || (!fromRateTransition && runtime.lifecycle === 'loading') || runtime.exactSeek !== null
          || runtime.playOperation !== null
          || (runtime.rateTransition && !fromRateTransition)) { setStatus('影片正在準備，請稍候。', 'pending'); return; }
        const { startFrame, endFrame } = segmentBounds();
        if (runtime.index >= endFrame) { const ready = await seekExact(startFrame, false); if (!ready || startFrame >= endFrame) return; }
        const operation = runtime.operationSerial;
        stopOtherNativeFramePlayers(sharedBlockForSide);
        const rate = clampRate(runtime.rate);
        runtime.settling = false;
        runtime.playOperation = operation;
        updateControls();
        if (!nativeRate(rate)) { if (runtime.playOperation === operation) runtime.playOperation = null; if (operation === runtime.operationSerial) startManual(); return; }
        cancelManual();
        try {
          await video.play();
          if (operation !== runtime.operationSerial || !side.isConnected) return;
          runtime.playing = true;
          runtime.lifecycle = 'playing';
          setStatus('播放中。', 'loaded');
          updateControls();
        } catch (error) {
          if (operation !== runtime.operationSerial || !side.isConnected) return;
          const message = String(error?.message || error || '').toLowerCase();
          if (message.includes('playbackrate') || message.includes('playback rate') || message.includes('supported playback range')) { startManual(); return; }
          runtime.playing = false;
          runtime.lifecycle = 'error';
          setStatus('播放失敗：' + (error?.message || '請重試。'), 'error');
          updateControls();
        } finally {
          if (runtime.playOperation === operation) {
            runtime.playOperation = null;
            updateControls();
          }
        }
      };
      const togglePlayback = () => {
        if (press.cancel()) { updateControls(); setStatus('已暫停。', 'loaded'); return; }
        if (runtime.playOperation !== null) { stop('已暫停。'); return; }
        if (runtime.playing) stop('已暫停。');
        else void play();
      };
      const applyRate = (requested, { resume = true } = {}) => {
        const rate = clampRate(requested, runtime.rate);
        const wasPlaying = runtime.playing || (!video.paused && runtime.lifecycle === 'playing');
        const wasManual = runtime.manual;
        runtime.rate = rate;
        const rateSerial = ++runtime.rateSerial;
        const supported = nativeRate(rate);
        if (!supported) holdNativeRate();

        if (!resume || !wasPlaying) {
          if (wasManual && supported) cancelManual();
          runtime.rateTransition = false;
          updateControls();
          return;
        }

        if (!supported) {
          runtime.rateTransition = false;
          if (!wasManual) startManual();
          else {
            runtime.playing = true;
            runtime.lifecycle = 'playing';
            setStatus('播放中（使用擴充速度時鐘）。', 'loaded');
            updateControls();
          }
          return;
        }

        if (!wasManual) {
          runtime.rateTransition = false;
          runtime.playing = true;
          runtime.lifecycle = 'playing';
          setStatus('播放中。', 'loaded');
          updateControls();
          return;
        }

        cancelManual();
        runtime.rateTransition = true;
        runtime.playing = true;
        setStatus('正在切換播放速度…', 'pending');
        updateControls();
        void video.play().then(() => {
          if (rateSerial !== runtime.rateSerial || !side.isConnected) return;
          runtime.playing = true;
          runtime.lifecycle = 'playing';
          setStatus('播放中。', 'loaded');
        }).catch((error) => {
          if (rateSerial !== runtime.rateSerial || !side.isConnected) return;
          runtime.playing = false;
          runtime.lifecycle = 'error';
          setStatus('播放失敗：' + (error?.message || '請重試。'), 'error');
        }).finally(() => {
          if (rateSerial !== runtime.rateSerial) return;
          runtime.rateTransition = false;
          updateControls();
        });
      };
      const previewRate = (requested) => {
        runtime.ratePreview = clampRate(requested, runtime.rate);
        updateRateControls();
      };
      const commitRate = async (requested) => {
        const rate = clampRate(requested, runtime.rate);
        runtime.ratePreview = null;
        if (Math.abs(rate - runtime.rate) < 0.000001) {
          updateRateControls();
          return;
        }
        const shouldProtectTransition = needsAppleCare()
          && !runtime.manual
          && (runtime.playing || (!video.paused && runtime.lifecycle === 'playing'));
        if (!shouldProtectTransition) {
          applyRate(rate);
          return;
        }
        const serial = ++runtime.rateCommitSerial;
        const operation = runtime.operationSerial;
        runtime.rateTransition = true;
        setStatus('正在切換播放速度…', 'pending');
        updateControls();
        await pauseMediaForRateChange(video);
        if (serial !== runtime.rateCommitSerial || operation !== runtime.operationSerial || !side.isConnected) return;
        const rateSettled = waitForMediaEvent(video, 'ratechange', 300);
        applyRate(rate, { resume: false });
        runtime.rateTransition = true;
        updateControls();
        await rateSettled;
        if (serial !== runtime.rateCommitSerial || operation !== runtime.operationSerial || !side.isConnected) return;
        runtime.rateTransition = false;
        updateControls();
        await play({ fromRateTransition: true });
      };
      const beginRateGesture = () => {
        if (!needsAppleCare() || runtime.manual || runtime.rateGestureActive) return;
        runtime.rateCommitSerial += 1;
        runtime.ratePreview = null;
        runtime.rateGestureActive = true;
        runtime.rateGestureResume = runtime.playing || (!video.paused && runtime.lifecycle === 'playing');
        runtime.rateGestureSettled = null;
        if (runtime.rateGestureResume) video.pause();
        updateControls();
      };
      const applyRateGesture = (requested) => {
        if (!needsAppleCare() || runtime.manual) {
          applyRate(requested);
          return;
        }
        if (!runtime.rateGestureActive) beginRateGesture();
        const rate = clampRate(requested, runtime.rate);
        runtime.ratePreview = null;
        runtime.rateGestureSettled = waitForMediaEvent(video, 'ratechange', 300);
        applyRate(rate, { resume: false });
        runtime.rateGestureActive = true;
        updateControls();
      };
      const endRateGesture = async () => {
        if (!needsAppleCare() || !runtime.rateGestureActive) return;
        const shouldResume = runtime.rateGestureResume;
        const settled = runtime.rateGestureSettled;
        const serial = ++runtime.rateCommitSerial;
        const operation = runtime.operationSerial;
        runtime.rateGestureActive = false;
        runtime.rateGestureResume = false;
        runtime.rateGestureSettled = null;
        if (settled) await settled;
        if (serial !== runtime.rateCommitSerial || operation !== runtime.operationSerial || !side.isConnected) return;
        updateControls();
        if (shouldResume) await play({ fromRateTransition: true });
      };
      const rewindIOSLoop = async (bounds) => {
        if (runtime.loopTransition) return;
        const operation = runtime.operationSerial;
        const shouldResume = runtime.playing || (!video.paused && runtime.lifecycle === 'playing');
        runtime.loopTransition = true;
        try {
          video.pause();
          video.currentTime = bounds.startSeek;
          if (video.seeking) {
            await new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }));
          }
          if (operation !== runtime.operationSerial || !side.isConnected) return;
          syncProgress(bounds.startSeek);
          if (shouldResume) {
            await video.play();
            if (operation !== runtime.operationSerial || !side.isConnected) return;
            runtime.playing = true;
            runtime.lifecycle = 'playing';
          }
        } catch (error) {
          if (operation !== runtime.operationSerial || !side.isConnected) return;
          runtime.playing = false;
          runtime.lifecycle = 'error';
          setStatus('影片循環定位失敗：' + (error?.message || '請重試。'), 'error');
        } finally {
          runtime.loopTransition = false;
          updateControls();
        }
      };
      const step = (direction) => {
        if (!runtime.loaded || !runtime.firstFrameReady
          || runtime.lifecycle === 'idle' || runtime.lifecycle === 'loading' || runtime.lifecycle === 'error') {
          setStatus('影片正在準備，請稍候。', 'pending');
          updateControls();
          return;
        }
        stop();
        void seekExact(runtime.index + direction);
      };
      const onTimeline = (event) => {
        const target = Number(event.target.value);
        press.track(event);
        if (event.type === 'pointerdown') {
          runtime.dragActive = true;
          try { event.target.setPointerCapture?.(event.pointerId); } catch {}
          requestApproximate(target);
        } else if (event.type === 'pointermove') {
          if (runtime.dragActive) requestApproximate(target);
        } else if (event.type === 'input') {
          if (runtime.exactSeek === null) requestApproximate(target);
        } else if (event.type === 'change' && runtime.exactSeek !== null && target === runtime.index) {
          // Already on its way there: disabling the slider for that reports its change.
        } else if (event.type === 'pointerup' || event.type === 'change') {
          runtime.dragActive = false;
          try { event.target.releasePointerCapture?.(event.pointerId); } catch {}
          press.follow(seekExact(target));
        } else if (event.type === 'pointercancel') {
          runtime.dragActive = false;
          runtime.dragTarget = null;
          if (runtime.dragFrame !== null) {
            if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(runtime.dragFrame);
            else clearTimeout(runtime.dragFrame);
            runtime.dragFrame = null;
          }
          try { event.target.releasePointerCapture?.(event.pointerId); } catch {}
          updateControls();
        }
      };

      previous?.addEventListener('click', () => { if (!previous.disabled) step(-1); });
      next?.addEventListener('click', () => { if (!next.disabled) step(1); });
      toggle?.addEventListener('click', () => { if (!toggle.disabled) togglePlayback(); });
      resetRate?.addEventListener('click', () => {
        if (resetRate.disabled) return;
        if (needsAppleCare()) void commitRate(RATE_DEFAULT);
        else applyRate(RATE_DEFAULT);
        setStatus('播放速度已重置為 1.00 倍。', 'loaded');
      });
      timeline?.addEventListener('pointerdown', onTimeline);
      timeline?.addEventListener('pointermove', onTimeline);
      timeline?.addEventListener('pointerup', onTimeline);
      timeline?.addEventListener('pointercancel', onTimeline);
      timeline?.addEventListener('input', onTimeline);
      timeline?.addEventListener('change', onTimeline);
      rateSlider?.addEventListener('pointerdown', () => { if (needsAppleCare()) beginRateGesture(); });
      rateSlider?.addEventListener('pointerup', () => { if (needsAppleCare()) void endRateGesture(); });
      rateSlider?.addEventListener('pointercancel', () => { if (needsAppleCare()) void endRateGesture(); });
      rateSlider?.addEventListener('input', (event) => {
        const rate = sliderToRate(event.target.value, event.target.clientWidth);
        if (needsAppleCare()) applyRateGesture(rate);
        else applyRate(rate);
      });
      rateSlider?.addEventListener('change', () => { if (needsAppleCare()) void endRateGesture(); });
      rateInput?.addEventListener('input', (event) => {
        if (event.target.value.trim() === '') return;
        if (needsAppleCare()) previewRate(event.target.value);
        else applyRate(event.target.value);
      });
      rateInput?.addEventListener('change', (event) => {
        if (needsAppleCare()) void commitRate(event.target.value);
        else applyRate(event.target.value);
      });
      const initializeVideo = () => {
        if (runtime.metadataInitialized || video.readyState < 1) return;
        runtime.metadataInitialized = true;
        clock = createClock();
        runtime.count = clock.count;
        runtime.loaded = true;
        runtime.lifecycle = 'loading';
        updateControls();
        if (isSharedSide()) {
          setSideStatus('影片已載入，正在定位第一幀…', 'pending');
          updateControls();
          return;
        }
        void seekExact(segmentStartIndex(), false).then((ready) => {
          runtime.lifecycle = ready ? 'ready' : 'error';
          runtime.firstFrameReady = ready;
          if (ready) hidePlaceholder();
          setSideStatus(ready ? '影片已就緒 · ' + frameCount() + ' 幀。' : '影片載入失敗。', ready ? 'loaded' : 'error');
          setStatus(ready ? '已顯示第 ' + (runtime.index + 1) + ' 幀。' : '第一幀尚未呈現，請重試。', ready ? 'loaded' : 'error');
          updateControls();
        });
      };
      video.addEventListener('loadedmetadata', initializeVideo);
      video.addEventListener('loadeddata', () => { initializeVideo(); hidePlaceholder(); });
      video.addEventListener('canplay', () => { initializeVideo(); hidePlaceholder(); });
      video.addEventListener('playing', () => {
        hidePlaceholder();
        if (!runtime.manual && !isSharedSide()) {
          runtime.playing = true;
          runtime.lifecycle = 'playing';
          updateControls();
        }
      });
      const enforceSegment = (reachedEnd = false) => {
        const bounds = segmentBounds();
        if (Number.isFinite(video.currentTime) && video.currentTime < bounds.start - 0.01) {
          video.currentTime = bounds.startSeek;
        } else if (reachedEnd || (bounds.end !== null && video.currentTime >= bounds.end - 0.005)) {
          if (loopInput?.checked) {
            if (needsAppleCare() && !runtime.manual) void rewindIOSLoop(bounds);
            else {
              video.currentTime = bounds.startSeek;
              if (!video.paused && !runtime.manual) void video.play().catch(() => {});
            }
          } else if (!runtime.manual) {
            video.currentTime = bounds.endSeek;
            video.pause();
            runtime.playing = false;
            runtime.lifecycle = 'paused';
            setStatus('已到達區段終點。', 'loaded');
          }
        }
      };
      const presented = trackPresentedFrame(video, () => {
        if (!runtime.loaded || runtime.manual || runtime.exactSeek !== null || runtime.dragActive || video.seeking) return;
        if (isSharedSide()) { side.__nativeFramePlayerActions?.onPresentedFrame?.(); return; }
        // timeupdate is too coarse to stop on the last frame of a segment.
        if (!video.paused) {
          if (segment.out > 0 && presented.presentedFrame(clock) >= segmentBounds().endFrame) enforceSegment(true);
          return;
        }
        if (runtime.settling) { showPresentedFrame(); updateControls(); }
      });
      video.addEventListener('timeupdate', () => {
        hidePlaceholder();
        if (isSharedSide()) return;
        enforceSegment();
        if (!video.paused || runtime.manual) syncProgress();
      });
      video.addEventListener('seeked', () => { if (isSharedSide()) return; hidePlaceholder(); syncProgress(); });
      video.addEventListener('pause', () => {
        if (isSharedSide()) return;
        if (!runtime.loopTransition && !runtime.rateGestureActive && !runtime.manual && runtime.exactSeek === null && runtime.lifecycle !== 'ended') {
          runtime.playing = false;
          if (runtime.lifecycle === 'playing') runtime.lifecycle = 'paused';
          if (!video.seeking) showPresentedFrame();
          updateControls();
        }
      });
      video.addEventListener('ended', () => {
        if (isSharedSide()) return;
        const bounds = segmentBounds();
        if (loopInput?.checked) {
          if (needsAppleCare() && !runtime.manual) void rewindIOSLoop(bounds);
          else {
            // On its way back to the start it is still playing to the reader: the button pauses.
            runtime.playing = true;
            runtime.lifecycle = 'playing';
            video.currentTime = bounds.startSeek;
            void video.play().catch(() => {
              if (video.paused) runtime.playing = false;
              updateControls();
            });
            updateControls();
          }
          return;
        }
        runtime.playing = false;
        runtime.lifecycle = 'ended';
        runtime.index = Math.max(0, frameCount() - 1);
        setStatus('已到達最後一幀。', 'loaded');
        updateControls();
      });
      video.addEventListener('error', () => {
        runtime.playing = false;
        runtime.lifecycle = 'error';
        setSideStatus('影片載入失敗。', 'error');
        setStatus('影片載入失敗；請確認輸出資料夾內的影片檔案。', 'error');
        updateControls();
      });
      side.__nativeFramePlayerActions = {
        step: (direction) => step(direction),
        toggle: () => togglePlayback(),
        seek: (index, time = null) => seekExact(index, false, time),
        play: () => play(),
        stop: (message) => stop(message),
        // The frame the controls refer to: the seek target while positioning,
        // otherwise the picture on screen.
        currentFrame: () => (video.paused || runtime.exactSeek !== null
          ? runtime.index
          : presented.presentedFrame(clock)),
        visibleFrame: () => presented.visibleFrame(clock),
        allowedRange: () => clock.frameRange(segment),
        clock: () => clock,
        segment,
        applyRate: (value, options) => applyRate(value, options),
        supportsNativeRate: (value) => nativeRate(value),
        setSharedManual: (enabled) => { runtime.manual = Boolean(enabled); },
        setFrame: (index, time = null) => {
          const bounded = clamp(Math.round(index), 0, Math.max(0, frameCount() - 1));
          runtime.index = bounded;
          try { video.currentTime = time ?? clock.seekTime(bounded); } catch {}
          updateControls();
        },
        markReady: (ready = true) => {
          runtime.firstFrameReady = Boolean(ready);
          if (ready && runtime.lifecycle === 'loading') runtime.lifecycle = 'ready';
          if (!ready) runtime.lifecycle = 'error';
          if (ready) hidePlaceholder();
          updateControls();
        },
        runtime,
      };
      side.addEventListener('pointerdown', () => selectNativeFramePlayer(side));
      updateRateControls();
      updateControls();
      setStatus('正在載入影片…', 'pending');
      initializeVideo();
    });
    document.querySelectorAll('[data-native-frame-player-block]').forEach((block) => {
      const sides = ['left', 'right'].map((name) => block.querySelector('[data-native-frame-player][data-player-side="' + name + '"]')).filter(Boolean);
      if (sides.length !== 2 || !sides.every((side) => side.__nativeFramePlayerActions)) {
        const single = sides[0] || block.querySelector('[data-native-frame-player]');
        if (single?.__nativeFramePlayerActions) block.__nativeFramePlayerActions = single.__nativeFramePlayerActions;
        block.addEventListener('pointerdown', () => selectNativeFramePlayer(block));
        return;
      }
      const actions = sides.map((side) => side.__nativeFramePlayerActions);
      const videos = sides.map((side) => side.querySelector('[data-player-video]'));
      const controls = block.querySelector('[data-frame-shared-controls]') || block.querySelector('[data-frame-controls]');
      const timeline = controls?.querySelector('[data-frame-timeline]');
      const position = controls?.querySelector('[data-frame-current], [data-frame-position]');
      const total = controls?.querySelector('[data-frame-total]');
      const previous = controls?.querySelector('[data-frame-action="previous"]');
      const next = controls?.querySelector('[data-frame-action="next"]');
      const toggle = controls?.querySelector('[data-frame-action="toggle"]');
      const rateInput = controls?.querySelector('[data-frame-rate-input]');
      const rateSlider = controls?.querySelector('[data-frame-rate]');
      const resetRate = controls?.querySelector('[data-frame-action="reset-rate"]');
      const loopInput = controls?.querySelector('[data-frame-loop], [data-frame-common-loop]');
      const status = controls?.querySelector('[data-frame-player-status]');
      const state = { index: 0, count: 0, playing: false, rate: RATE_DEFAULT, ratePreview: null, rateCommitSerial: 0, rateGestureActive: false, rateGestureResume: false, rateGestureSettled: null, sync: null, initialized: false, initializing: false, loopTransition: false, rateTransition: false, settling: false, manual: false, manualTime: null, manualTimestamp: null, manualCancel: null, manualSerial: 0, operationSerial: 0, rateSerial: 0 };
      const sideStatuses = sides.map((side) => side.querySelector('[data-frame-side-status]'));
      const needsAppleCare = () => isIOSWebKit && !videos.every((video) => video?.directVideo);
      const setStatus = (message, stateName = '') => { if (status) { status.textContent = message; status.dataset.state = stateName; } };
      const loopEnabled = () => block.dataset.commonLoopEnabled !== 'false' && (!loopInput || loopInput.checked !== false);
      const mapping = () => createDualFrameMap({
        clocks: actions.map((action) => action.clock()),
        segments: actions.map((action) => action.segment),
        sync: {
          leftFrame: numberValue(block.dataset.syncLeftFrame, 0),
          rightFrame: numberValue(block.dataset.syncRightFrame, 0),
        },
        common: {
          in: numberValue(block.dataset.commonSegmentIn, 0),
          out: numberValue(block.dataset.commonSegmentOut, 0),
        },
      });
      const press = createTimelinePress({
        isPlaying: () => state.playing || state.loopTransition,
        // Without a loop, the end is where it would have stopped by itself.
        resume: () => { if (loopEnabled() || state.index < state.count - 1) void togglePlayback(); },
        update: () => update(),
      });
      const update = () => {
        const map = mapping();
        state.count = map?.count ?? 0; state.sync = map?.sync ?? null; state.index = clamp(state.index, 0, Math.max(0, state.count - 1));
        const sideReady = actions.every((action) => action.runtime.loaded
          && action.runtime.firstFrameReady
          && ['ready', 'playing', 'paused', 'ended'].includes(action.runtime.lifecycle));
        const ready = state.initialized && state.count > 0 && sideReady;
        const pending = state.initializing || !ready;
        const displayedRate = state.ratePreview === null ? state.rate : state.ratePreview;
        if (timeline) { timeline.min = '0'; timeline.max = String(Math.max(0, state.count - 1)); timeline.value = String(state.index); paintSlider(timeline); timeline.disabled = pending; }
        showNumber(position, state.count > 0 ? state.index + 1 : '--');
        showNumber(total, state.count > 0 ? state.count : '--');
        if (previous) previous.disabled = pending || state.index <= 0;
        if (next) next.disabled = pending || state.index >= state.count - 1;
        updateToggleControl(toggle, pending || state.rateTransition || state.rateGestureActive, state.playing || press.isHolding());
        showRate({ input: rateInput, slider: rateSlider, rate: displayedRate, disabled: pending });
        if (rateSlider) paintSlider(rateSlider);
        if (resetRate) resetRate.disabled = pending;
        if (loopInput) { loopInput.checked = loopEnabled(); loopInput.disabled = pending; }
      };
      const cancelSharedManual = () => {
        state.manualSerial += 1; state.manualCancel?.(); state.manualCancel = null; state.manual = false; state.manualTime = null; state.manualTimestamp = null;
        actions.forEach((action) => action.setSharedManual?.(false));
      };
      const scheduleSharedManual = (callback) => {
        if (typeof window.requestAnimationFrame === 'function') { const frame = window.requestAnimationFrame(callback); state.manualCancel = () => window.cancelAnimationFrame?.(frame); }
        else { const timer = setTimeout(() => callback(clockNow()), 16); state.manualCancel = () => clearTimeout(timer); }
      };
      const startSharedManual = () => {
        const map = mapping(); if (!map) return false;
        cancelSharedManual(); state.manual = true; state.playing = true; state.manualTime = state.index; state.manualTimestamp = null;
        actions.forEach((action, i) => { action.stop(); action.setSharedManual?.(true); action.setFrame?.(map.sideFrame(i, state.index), map.sideTime(i, state.index)); });
        const serial = ++state.manualSerial;
        const tick = (timestamp) => {
          if (serial !== state.manualSerial || !state.manual || !state.playing) { cancelSharedManual(); return; }
          const now = Number(timestamp); const current = Number.isFinite(now) ? now : clockNow(); const previousTimestamp = state.manualTimestamp;
          state.manualTimestamp = current;
          const elapsed = Number.isFinite(previousTimestamp) ? Math.min(0.1, Math.max(0, (current - previousTimestamp) / 1000)) : 0;
          let nextFrame = (Number.isFinite(state.manualTime) ? state.manualTime : state.index) + elapsed * clampRate(state.rate) * map.fps;
          if (nextFrame >= map.count) {
            if (loopEnabled() && map.count > 0) nextFrame %= map.count;
            else { state.index = Math.max(0, map.count - 1); actions.forEach((action, i) => action.setFrame?.(map.ends[i], map.sideTime(i, state.index))); cancelSharedManual(); state.playing = false; actions.forEach((action) => action.stop()); setStatus('已到達最後一幀。', 'loaded'); update(); return; }
          }
          state.manualTime = nextFrame;
          const nextIndex = clamp(Math.floor(nextFrame), 0, map.count - 1);
          const readyToPresent = videos.every((video) => !video?.seeking);
          if (nextIndex !== state.index && readyToPresent) {
            state.index = nextIndex;
            actions.forEach((action, i) => action.setFrame?.(map.sideFrame(i, state.index), map.sideTime(i, state.index)));
          }
          update();
          scheduleSharedManual(tick);
        };
        setStatus('播放中（使用擴充速度時鐘）。', 'loaded'); update(); scheduleSharedManual(tick); return true;
      };
      // After playback the label follows the faster side's visible picture.
      const showPresentedFrame = () => {
        const map = mapping();
        if (map) state.index = map.indexForFrame(map.leadSide, actions[map.leadSide].visibleFrame());
      };
      const stop = (message = null) => {
        const wasMoving = state.playing && !state.manual && !state.loopTransition;
        state.operationSerial += 1;
        state.rateCommitSerial += 1;
        state.ratePreview = null;
        state.rateGestureActive = false;
        state.rateGestureResume = false;
        state.rateGestureSettled = null;
        cancelSharedManual();
        state.playing = false;
        state.rateTransition = false;
        actions.forEach((action) => action.stop());
        state.settling = wasMoving;
        if (wasMoving) showPresentedFrame();
        if (message) setStatus(message, 'loaded');
        update();
        // On a busy computer the two videos can stop apart: bring both to the numbered moment.
        if (wasMoving && !needsAppleCare()) void seekControl(state.index, false);
      };
      const seekControl = async (target, announce = true, { bootstrap = false } = {}) => {
        if (!state.initialized && !bootstrap) {
          setStatus('影片正在準備，請稍候。', 'pending');
          update();
          return false;
        }
        const map = mapping(); if (!map) return false;
        const bounded = clamp(Math.round(target), 0, map.count - 1); const operation = ++state.operationSerial;
        state.settling = false;
        state.index = bounded; state.playing = false; state.rateTransition = false; cancelSharedManual(); actions.forEach((action) => action.stop()); update();
        if (announce) setStatus('正在定位第 ' + (bounded + 1) + ' 幀…', 'pending');
        const results = await Promise.all(actions.map((action, i) => action.seek(map.sideFrame(i, bounded), map.sideTime(i, bounded))));
        if (operation !== state.operationSerial) return false;
        const ok = results.every(Boolean); update(); setStatus(ok ? ('已顯示第 ' + (bounded + 1) + ' 幀。') : '影片定位未完成，請重試。', ok ? 'loaded' : 'error'); return ok;
      };
      const setRate = (value) => {
        const nextRate = clampRate(value, state.rate);
        const wasPlaying = state.playing;
        const wasManual = state.manual;
        const rateSerial = ++state.rateSerial;
        state.rate = nextRate;
        const nativeSupported = actions.every((action) => action.supportsNativeRate?.(nextRate) !== false);
        actions.forEach((action) => action.applyRate(nextRate, { resume: false }));

        if (!wasPlaying) {
          state.rateTransition = false;
          update();
          return;
        }

        if (!nativeSupported) {
          state.rateTransition = false;
          if (!wasManual) startSharedManual();
          else {
            state.playing = true;
            setStatus('播放中（使用擴充速度時鐘）。', 'loaded');
            update();
          }
          return;
        }

        if (!wasManual) {
          state.rateTransition = false;
          state.playing = true;
          setStatus('播放中。', 'loaded');
          update();
          return;
        }

        cancelSharedManual();
        state.rateTransition = true;
        state.playing = true;
        setStatus('正在切換播放速度…', 'pending');
        update();
        void Promise.all(actions.map((action) => action.play())).then(() => {
          if (rateSerial !== state.rateSerial) return;
          state.rateTransition = false;
          state.playing = true;
          setStatus('播放中。', 'loaded');
          update();
        }).catch((error) => {
          if (rateSerial !== state.rateSerial) return;
          state.rateTransition = false;
          state.playing = false;
          setStatus('播放失敗：' + (error?.message || '請重試。'), 'error');
          actions.forEach((action) => action.stop());
          update();
        });
      };
      const previewSharedRate = (requested) => {
        state.ratePreview = clampRate(requested, state.rate);
        update();
      };
      const commitSharedRate = async (requested) => {
        const nextRate = clampRate(requested, state.rate);
        state.ratePreview = null;
        if (Math.abs(nextRate - state.rate) < 0.000001) {
          update();
          return;
        }
        const shouldProtectTransition = needsAppleCare() && !state.manual && state.playing;
        if (!shouldProtectTransition) {
          setRate(nextRate);
          return;
        }
        const serial = ++state.rateCommitSerial;
        const operation = state.operationSerial;
        state.rateTransition = true;
        setStatus('正在切換播放速度…', 'pending');
        update();
        await Promise.all(videos.map((video) => pauseMediaForRateChange(video)));
        if (serial !== state.rateCommitSerial || operation !== state.operationSerial || !block.isConnected) return;
        const rateSettled = videos.map((video) => waitForMediaEvent(video, 'ratechange', 300));
        state.playing = false;
        state.rate = nextRate;
        actions.forEach((action) => action.applyRate(nextRate, { resume: false }));
        state.rateTransition = true;
        update();
        await Promise.all(rateSettled);
        if (serial !== state.rateCommitSerial || operation !== state.operationSerial || !block.isConnected) return;
        state.rateTransition = false;
        const nativeSupported = videos.every((video) => {
          const actual = Number(video?.playbackRate);
          return Number.isFinite(actual) && Math.abs(actual - nextRate) < 0.001;
        });
        if (!nativeSupported) {
          startSharedManual();
          return;
        }
        state.playing = true;
        setStatus('播放中。', 'loaded');
        update();
        await Promise.all(actions.map((action) => action.play()));
        if (serial !== state.rateCommitSerial || operation !== state.operationSerial || !block.isConnected) return;
        if (!actions.every((action) => action.runtime.playing || action.runtime.manual)) {
          state.playing = false;
          update();
        }
      };
      const beginSharedRateGesture = () => {
        if (!needsAppleCare() || state.manual || state.rateGestureActive) return;
        state.rateCommitSerial += 1;
        state.ratePreview = null;
        state.rateGestureActive = true;
        state.rateGestureResume = state.playing;
        state.rateGestureSettled = null;
        if (state.rateGestureResume) {
          state.rateTransition = true;
          videos.forEach((video) => video?.pause());
        }
        update();
      };
      const applySharedRateGesture = (requested) => {
        if (!needsAppleCare() || state.manual) {
          setRate(requested);
          return;
        }
        if (!state.rateGestureActive) beginSharedRateGesture();
        const nextRate = clampRate(requested, state.rate);
        state.ratePreview = null;
        state.rate = nextRate;
        state.rateSerial += 1;
        state.rateGestureSettled = videos.map((video) => waitForMediaEvent(video, 'ratechange', 300));
        actions.forEach((action) => action.applyRate(nextRate, { resume: false }));
        if (state.rateGestureResume) state.rateTransition = true;
        state.rateGestureActive = true;
        update();
      };
      const endSharedRateGesture = async () => {
        if (!needsAppleCare() || !state.rateGestureActive) return;
        const shouldResume = state.rateGestureResume;
        const settled = state.rateGestureSettled;
        const serial = ++state.rateCommitSerial;
        const operation = state.operationSerial;
        state.rateGestureActive = false;
        state.rateGestureResume = false;
        state.rateGestureSettled = null;
        if (settled) await Promise.all(settled);
        if (serial !== state.rateCommitSerial || operation !== state.operationSerial || !block.isConnected) return;
        state.rateTransition = false;
        if (!shouldResume) {
          update();
          return;
        }
        const nativeSupported = videos.every((video) => {
          const actual = Number(video?.playbackRate);
          return Number.isFinite(actual) && Math.abs(actual - state.rate) < 0.001;
        });
        if (!nativeSupported) {
          startSharedManual();
          return;
        }
        state.playing = true;
        setStatus('播放中。', 'loaded');
        update();
        await Promise.all(actions.map((action) => action.play()));
        if (serial !== state.rateCommitSerial || operation !== state.operationSerial || !block.isConnected) return;
        if (!actions.every((action) => action.runtime.playing || action.runtime.manual)) {
          state.playing = false;
          update();
        }
      };
      const togglePlayback = async () => {
        if (state.rateTransition || state.rateGestureActive) return;
        if (!state.initialized || state.initializing) {
          setStatus('影片正在準備，請稍候。', 'pending');
          update();
          return;
        }
        if (state.playing) { stop('已暫停。'); return; }
        const map = mapping(); if (!map) return;
        if (state.index >= map.count - 1) { const ready = await seekControl(0, false); if (!ready && map.count > 1) return; }
        stopOtherNativeFramePlayers(block);
        if (actions.some((action) => action.supportsNativeRate?.(state.rate) === false)) { startSharedManual(); return; }
        state.settling = false;
        const operation = state.operationSerial; state.playing = true; update(); setStatus('播放中。', 'loaded');
        await Promise.all(actions.map((action) => action.play()));
        if (operation !== state.operationSerial) return;
        if (!actions.every((action) => action.runtime.playing || action.runtime.manual)) { state.playing = false; update(); }
      };
      // On its way back to the start of a loop it is still playing to the reader.
      const pressToggle = () => {
        if (press.cancel()) { update(); setStatus('已暫停。', 'loaded'); } else if (state.loopTransition) stop('已暫停。');
        else void togglePlayback();
      };
      const syncProgress = () => {
        // While paused the control position is the truth; each side only shows it.
        const map = mapping(); if (!map || !state.playing || state.manual) { update(); return; }
        const positions = videos.map((video, i) => map.positionAt(i, video?.currentTime));
        if (positions.some((position) => position < -1 || position >= map.count)) {
          if (loopEnabled() && !state.loopTransition) { state.loopTransition = true; void seekControl(0, false).then((ok) => ok ? togglePlayback() : null).finally(() => { state.loopTransition = false; }); }
          else if (!loopEnabled()) stop('雙側影片已離開允許播放區間。');
          return;
        }
        state.index = Math.max(0, Math.min(...positions)); update();
      };
      const endsBeforeMedia = () => numberValue(block.dataset.commonSegmentOut, 0) > 0
        || actions.some((action) => action.segment.out > 0);
      actions.forEach((action, i) => {
        action.onPresentedFrame = () => {
          if (state.settling) { showPresentedFrame(); update(); return; }
          if (!state.playing || state.manual || state.loopTransition || !endsBeforeMedia()) return;
          const map = mapping();
          if (map && map.positionAt(i, videos[i].currentTime) >= map.count) syncProgress();
        };
      });
      previous?.addEventListener('click', () => { if (!previous.disabled) void seekControl(state.index - 1); });
      next?.addEventListener('click', () => { if (!next.disabled) void seekControl(state.index + 1); });
      toggle?.addEventListener('click', () => { if (!toggle.disabled) pressToggle(); });
      resetRate?.addEventListener('click', () => {
        if (resetRate.disabled) return;
        if (needsAppleCare()) void commitSharedRate(RATE_DEFAULT);
        else setRate(RATE_DEFAULT);
      });
      // Before the document's own handling of sliders on Apple devices, which already seeks.
      window.addEventListener('pointerdown', (event) => { if (timeline && event.target === timeline) press.track(event); }, true);
      for (const type of ['pointermove', 'pointercancel']) {
        timeline?.addEventListener(type, (event) => { press.track(event); if (type === 'pointercancel') update(); });
      }
      timeline?.addEventListener('input', (event) => {
        press.track(event);
        press.follow(seekControl(numberValue(event.target.value, 0)));
      });
      timeline?.addEventListener('pointerup', (event) => {
        press.track(event);
        press.followLatest();
      });
      rateSlider?.addEventListener('pointerdown', () => { if (needsAppleCare()) beginSharedRateGesture(); });
      rateSlider?.addEventListener('pointerup', () => { if (needsAppleCare()) void endSharedRateGesture(); });
      rateSlider?.addEventListener('pointercancel', () => { if (needsAppleCare()) void endSharedRateGesture(); });
      rateSlider?.addEventListener('input', (event) => {
        const rate = sliderToRate(event.target.value, event.target.clientWidth);
        if (needsAppleCare()) applySharedRateGesture(rate);
        else setRate(rate);
      });
      rateSlider?.addEventListener('change', () => { if (needsAppleCare()) void endSharedRateGesture(); });
      rateInput?.addEventListener('input', (event) => {
        if (event.target.value.trim() === '') return;
        if (needsAppleCare()) previewSharedRate(event.target.value);
        else setRate(event.target.value);
      });
      rateInput?.addEventListener('change', (event) => {
        if (needsAppleCare()) void commitSharedRate(event.target.value);
        else setRate(event.target.value);
      });
      loopInput?.addEventListener('change', (event) => { block.dataset.commonLoopEnabled = event.target.checked ? 'true' : 'false'; update(); });
      videos.forEach((video) => {
        video?.addEventListener('timeupdate', syncProgress);
        video?.addEventListener('playing', () => { if (!state.rateTransition && !state.rateGestureActive) { state.playing = true; update(); } });
        // Its own pauses, for a seek, are reported late: only a pause from outside stops the other video.
        video?.addEventListener('pause', () => { if (state.playing && video.paused && !video.ended && !state.loopTransition && !state.rateTransition && !state.rateGestureActive && !actions.some((action) => action.runtime.manual)) { state.playing = false; actions.forEach((action) => action.stop()); update(); } });
        video?.addEventListener('loadedmetadata', () => {
          update();
          const sideMetadataReady = actions.every((action) => action.runtime.loaded && action.runtime.metadataInitialized);
          if (!state.initialized && !state.initializing && actions.length === 2 && sideMetadataReady) {
            state.initializing = true;
            update();
            void seekControl(0, false, { bootstrap: true }).then((ok) => {
              state.initializing = false;
              actions.forEach((action, index) => {
                action.markReady?.(ok);
                const sideStatus = sideStatuses[index];
                if (sideStatus) {
                  sideStatus.textContent = ok
                    ? '影片已就緒 · ' + action.runtime.count + ' 幀。'
                    : '影片載入失敗。';
                  sideStatus.dataset.state = ok ? 'loaded' : 'error';
                }
              });
              state.initialized = ok;
              if (!ok) setStatus('雙側影片第一幀定位失敗，請確認輸出資料夾內的影片檔案。', 'error');
              update();
            });
          }
        });
        video?.addEventListener('ended', () => {
          if (state.loopTransition) return;
          if (loopEnabled() && state.count > 0) { state.loopTransition = true; void seekControl(0, false).then((ok) => ok ? togglePlayback() : null).finally(() => { state.loopTransition = false; }); }
          else { state.index = Math.max(0, state.count - 1); state.playing = false; actions.forEach((action) => action.stop()); setStatus('已到達最後一幀。', 'loaded'); update(); }
        });
      });
      block.__nativeFramePlayerActions = {
        step: (direction) => { void seekControl(state.index + direction); },
        toggle: pressToggle,
        stop: (message) => stop(message),
        // Frames of one side that the shared controls can reach.
        sideFrameRange: (i) => { const map = mapping(); return map ? { start: map.starts[i], end: map.ends[i] } : null; },
        seekSideFrame: (i, frame) => { const map = mapping(); return map ? seekControl(map.indexForFrame(i, frame)) : Promise.resolve(false); },
      };
      block.addEventListener('pointerdown', () => selectNativeFramePlayer(block));
      update();
    });

    if (!document.__nativeFramePlayerKeyboardBound) {
      document.__nativeFramePlayerKeyboardBound = true;
      document.addEventListener('keydown', (event) => {
        const isArrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
        const isSpace = event.key === ' ' || event.key === 'Spacebar';
        if ((!isArrow && !isSpace) || (event.repeat && isSpace)
          || nativeKeyboardTargetIsEditable(event.target)) return;
        const selected = selectedNativeFramePlayer();
        const actions = selected?.__nativeFramePlayerActions;
        if (!actions) return;
        event.preventDefault();
        if (isSpace) actions.toggle();
        else actions.step(event.key === 'ArrowRight' ? 1 : -1);
      });
    }
  })();`;
}

module.exports = Object.freeze({ renderNativeFramePlayerScript });
