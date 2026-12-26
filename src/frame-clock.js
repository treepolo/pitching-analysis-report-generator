'use strict';

/**
 * The one place that converts between frame numbers and video time.
 *
 * The generator loads this file directly. Exported reports embed the same
 * factory source, so both sides always agree on which picture a number means.
 */
(function exposeFrameClock(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = Object.freeze({ ...api, factorySource: factory.toString() });
  } else root.pitchingFrameClock = api;
}(typeof globalThis === 'undefined' ? this : globalThis, () => {
  const DEFAULT_FPS = 30;
  // Browsers report frame times rounded to microseconds. These allowances only
  // absorb that rounding; they are far smaller than half a frame.
  const EDGE_FRAMES = 0.04;
  const EDGE_SECONDS = 0.0002;
  // Seek to the middle of a frame. Exactly on its boundary, rounding decides
  // whether the browser shows this frame or the previous one.
  const SEEK_POINT = 0.5;
  const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

  function createFrameClock({ fps, frameTimes, frameCount, duration } = {}) {
    const rate = Number(fps) > 0 ? Number(fps) : DEFAULT_FPS;
    const mediaDuration = Number(duration) > 0 ? Number(duration) : 0;
    const times = Array.isArray(frameTimes) && frameTimes.length > 0
      && frameTimes.every((time) => typeof time === 'number' && Number.isFinite(time))
      ? frameTimes
      : null;
    const declared = Math.floor(Number(frameCount)) || 0;
    const count = times
      ? times.length
      : (declared > 0 ? declared : (mediaDuration > 0 ? Math.max(1, Math.ceil(mediaDuration * rate - EDGE_FRAMES)) : 0));

    const boundIndex = (index) => clamp(Math.round(Number(index) || 0), 0, Math.max(0, count - 1));
    // startTime(count) is the end of the last frame.
    const startTime = (index) => {
      const position = Math.max(0, Math.round(Number(index) || 0));
      if (!times) return position / rate;
      return position < times.length ? times[position] : times[times.length - 1] + (position - times.length + 1) / rate;
    };
    const indexAt = (time) => {
      const seconds = Math.max(0, Number(time) || 0);
      if (!times) return clamp(Math.floor(seconds * rate + EDGE_FRAMES), 0, Math.max(0, count - 1));
      let low = 0;
      let high = times.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (times[middle] <= seconds + EDGE_SECONDS) low = middle;
        else high = middle - 1;
      }
      return low;
    };
    // For the start time a browser reports with a presented frame. Browsers place
    // trimmed clips a few milliseconds apart, so take the nearest frame start.
    const indexStartingAt = (time) => {
      const index = indexAt(time);
      const isNextCloser = index + 1 < count && startTime(index + 1) - time < time - startTime(index);
      return isNextCloser ? index + 1 : index;
    };
    // Where a frame can safely be sought. Chromium skips a frame once the target
    // is an average frame length past its start, even if it lasts longer.
    const safeEnd = (index) => Math.min(startTime(index + 1), startTime(index) + 1 / rate);
    const seekTime = (index) => {
      const position = boundIndex(index);
      const start = startTime(position);
      const time = start + (safeEnd(position) - start) * SEEK_POINT;
      return mediaDuration > 0 ? clamp(time, 0, Math.max(0, mediaDuration - 0.0001)) : time;
    };
    const frameRange = (segment) => {
      const last = Math.max(0, count - 1);
      const start = clamp(Math.round(Number(segment?.in) || 0), 0, last);
      const out = Math.round(Number(segment?.out) || 0);
      return { start, end: out > 0 ? clamp(out, start, last) : last };
    };
    // start/end are the first and last instant of the segment; startSeek and
    // endSeek are safe positions that show its first and last frame.
    const segmentBounds = (segment) => {
      const range = frameRange(segment);
      const segmentEnd = range.end >= count - 1 && mediaDuration > 0 ? mediaDuration : startTime(range.end + 1);
      return {
        start: startTime(range.start),
        end: count > 0 ? (mediaDuration > 0 ? Math.min(segmentEnd, mediaDuration) : segmentEnd) : null,
        startSeek: seekTime(range.start),
        endSeek: seekTime(range.end),
        startFrame: range.start,
        endFrame: range.end,
      };
    };
    return Object.freeze({ fps: rate, count, startTime, safeEnd, indexAt, indexStartingAt, seekTime, frameRange, segmentBounds });
  }

  /**
   * Shared control for two videos. Position 0..count-1 advances in equal time
   * steps of the faster video, so clips with different frame rates stay aligned.
   * With equal rates this is exactly one frame per side per step.
   */
  function createDualFrameMap({ clocks, segments, sync, common } = {}) {
    if (!Array.isArray(clocks) || clocks.length !== 2 || clocks.some((clock) => !clock || clock.count <= 0)) return null;
    const ranges = clocks.map((clock, side) => clock.frameRange(segments?.[side]));
    const fps = Math.max(clocks[0].fps, clocks[1].fps);
    const syncFrames = [sync?.leftFrame, sync?.rightFrame];
    const synced = syncFrames.every((frame, side) => Number.isInteger(frame)
      && frame >= ranges[side].start && frame <= ranges[side].end);
    const anchors = synced ? syncFrames : ranges.map((range) => range.start);
    const origins = clocks.map((clock, side) => clock.startTime(anchors[side]));
    const backward = Math.min(...clocks.map((clock, side) => (
      Math.max(0, Math.round((origins[side] - clock.startTime(ranges[side].start)) * fps))
    )));
    const forward = Math.min(...clocks.map((clock, side) => (
      Math.max(0, Math.round((clock.startTime(ranges[side].end + 1) - origins[side]) * fps) - 1)
    )));
    const baseCount = backward + forward + 1;
    const commonIn = Math.round(Number(common?.in) || 0);
    const commonOut = Math.round(Number(common?.out) || 0);
    const commonStart = commonIn > 0 ? Math.min(baseCount - 1, commonIn) : 0;
    const commonEnd = Math.max(commonStart, commonOut > 0 ? Math.min(baseCount - 1, commonOut) : baseCount - 1);
    const count = commonEnd - commonStart + 1;
    const offset = commonStart - backward;
    const instantAt = (side, index) => (
      origins[side] + (clamp(Math.round(Number(index) || 0), 0, count - 1) + offset + SEEK_POINT) / fps
    );
    const sideFrame = (side, index) => (
      clamp(clocks[side].indexAt(instantAt(side, index)), ranges[side].start, ranges[side].end)
    );
    // Both sides are positioned at the same instant, kept clear of frame edges.
    const sideTime = (side, index) => {
      const frame = sideFrame(side, index);
      const margin = 0.25 / fps;
      return clamp(
        instantAt(side, index),
        clocks[side].startTime(frame) + margin,
        clocks[side].safeEnd(frame) - margin,
      );
    };
    // Unclamped, so callers can tell when a side has left the shared range.
    const positionAt = (side, time) => Math.floor((Number(time) - origins[side]) * fps + EDGE_FRAMES) - offset;
    const indexForFrame = (side, frame) => {
      const middle = (clocks[side].startTime(frame) + clocks[side].startTime(frame + 1)) / 2;
      return clamp(positionAt(side, middle), 0, count - 1);
    };
    return Object.freeze({
      fps,
      leadSide: clocks[0].fps >= clocks[1].fps ? 0 : 1,
      ranges,
      synced,
      sync: synced ? { leftFrame: syncFrames[0], rightFrame: syncFrames[1] } : null,
      backward,
      baseCount,
      count,
      syncIndex: clamp(-offset, 0, count - 1),
      starts: [sideFrame(0, 0), sideFrame(1, 0)],
      ends: [sideFrame(0, count - 1), sideFrame(1, count - 1)],
      sideFrame,
      sideTime,
      positionAt,
      indexForFrame,
    });
  }

  /**
   * Follows the picture that is really on screen. After a pause, currentTime can
   * be several frames ahead of it; the presented frame's own time never is.
   */
  function trackPresentedFrame(video, onPresented = null) {
    let presented = null;
    let seekTarget = null;
    let moved = false;
    video.addEventListener('emptied', () => { presented = null; });
    video.addEventListener('seeking', () => { moved = true; seekTarget = video.currentTime; });
    if (typeof video.requestVideoFrameCallback === 'function') {
      const onFrame = (_now, metadata) => {
        video.requestVideoFrameCallback(onFrame);
        const mediaTime = Number(metadata?.mediaTime);
        if (!Number.isFinite(mediaTime)) return;
        presented = Math.max(0, mediaTime);
        if (!video.seeking) moved = false;
        onPresented?.();
      };
      video.requestVideoFrameCallback(onFrame);
    }
    const presentedFrame = (clock) => {
      if (presented === null) return clock.indexAt(video.currentTime);
      // WebKit reports the sought position instead of that picture's start time.
      return seekTarget !== null && Math.abs(presented - seekTarget) < 0.0005
        ? clock.indexAt(presented)
        : clock.indexStartingAt(presented);
    };
    // Answers with the seek target until its picture is reported.
    const settledFrame = (clock) => (moved ? clock.indexAt(video.currentTime) : presentedFrame(clock));
    return Object.freeze({
      presentedFrame,
      settledFrame,
      // For drawing over the video: the old picture stays until a seek is done.
      // WebKit can report the new one 0.2 s after it is already visible.
      visibleFrame: (clock) => (video.seeking ? presentedFrame(clock) : settledFrame(clock)),
    });
  }

  return { DEFAULT_FPS, createDualFrameMap, createFrameClock, trackPresentedFrame };
}));
