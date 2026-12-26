'use strict';

const { DEFAULT_FPS, createDualFrameMap, createFrameClock } = require('./frame-clock');

/**
 * Projects saved before frame rates were read from the video numbered every
 * clip as if it ran at 30 fps. This converts those numbers to real frames.
 *
 * Points, sync frames and segment starts were chosen by looking at a picture,
 * so they move to the picture the old generator actually showed for that number.
 */
function pictureShownFor(oldFrame, clock) {
  const time = Math.trunc((oldFrame / DEFAULT_FPS) * 1e6);
  const micros = (index) => Math.round(clock.startTime(index) * 1e6);
  let frame = clock.indexAt(time / 1e6);
  while (frame > 0 && micros(frame) > time) frame -= 1;
  while (frame < clock.count - 1 && micros(frame + 1) <= time) frame += 1;
  // On an exact boundary Chromium kept the earlier frame when its rounded end
  // still reached past the requested time.
  const roundedLength = Math.round((clock.startTime(frame) - clock.startTime(frame - 1)) * 1e6);
  if (frame > 0 && micros(frame - 1) + roundedLength > time) frame -= 1;
  return frame;
}

function lastFrameBefore(time, clock) {
  return clock.indexAt(time - 0.1 / clock.fps);
}

function convertSegment(segment, clock) {
  if (!segment) return segment;
  const start = Number(segment.in) || 0;
  const end = Number(segment.out) || 0;
  const converted = { ...segment, in: start > 0 ? pictureShownFor(start, clock) : start };
  if (end > 0) converted.out = Math.max(converted.in, 1, lastFrameBefore((end + 1) / DEFAULT_FPS, clock));
  return converted;
}

function convertPoints(points, clock) {
  const converted = new Map();
  const targets = new Set(points.map((point) => pictureShownFor(point.frame, clock)));
  for (const point of points) {
    let frame = pictureShownFor(point.frame, clock);
    // Two old numbers could show the same picture. Keep the second point on the
    // next frame unless that frame already has its own point.
    if (converted.has(frame) && !targets.has(frame + 1) && frame + 1 < clock.count) frame += 1;
    converted.set(frame, { ...point, frame });
  }
  return [...converted.values()].sort((left, right) => left.frame - right.frame);
}

function convertAnnotations(annotations, clock) {
  if (!Array.isArray(annotations?.tracks)) return annotations;
  return {
    ...annotations,
    tracks: annotations.tracks.map((track) => ({
      ...track,
      startFrame: Number.isInteger(track.startFrame) ? pictureShownFor(track.startFrame, clock) : track.startFrame,
      endFrame: Number.isInteger(track.endFrame)
        ? lastFrameBefore((track.endFrame + 1) / DEFAULT_FPS, clock)
        : track.endFrame,
      points: Array.isArray(track.points) ? convertPoints(track.points, clock) : track.points,
    })),
  };
}

function convertSide(side, clock) {
  if (!side || !clock) return side;
  const converted = { ...side, segment: convertSegment(side.segment, clock) };
  if (side.annotations) converted.annotations = convertAnnotations(side.annotations, clock);
  return converted;
}

function convertCommonSegment(common, oldMap, newMap) {
  if (!common || !oldMap || !newMap) return common;
  const position = (oldIndex) => ((oldIndex - oldMap.backward) / oldMap.fps) * newMap.fps + newMap.backward;
  const start = Number(common.in) || 0;
  const end = Number(common.out) || 0;
  const converted = { ...common };
  if (start > 0) converted.in = Math.max(0, Math.round(position(start)));
  if (end > 0) converted.out = Math.max(converted.in || 0, 1, Math.round(position(end + 1)) - 1);
  return converted;
}

/**
 * timings: Map of asset id -> timing for assets whose frame rate was unknown
 * until now. Blocks that use other assets are returned unchanged.
 */
function upgradeFrameNumbers(sections, timings) {
  const clockFor = (assetId) => {
    const timing = timings.get(assetId);
    return timing ? createFrameClock({ ...timing, duration: timing.durationSeconds }) : null;
  };
  const oldClockFor = (assetId) => {
    const timing = timings.get(assetId);
    return timing ? createFrameClock({ fps: DEFAULT_FPS, duration: timing.durationSeconds }) : null;
  };
  return sections.map((section) => ({
    ...section,
    blocks: section.blocks.map((block) => {
      if (block.type === 'singleVideo') return convertSide(block, clockFor(block.mediaAssetId));
      if (block.type !== 'comparisonVideo') return block;
      const ids = [block.left?.mediaAssetId, block.right?.mediaAssetId];
      const clocks = ids.map(clockFor);
      if (clocks.every((clock) => !clock)) return block;
      const converted = { ...block };
      if (block.left) converted.left = convertSide(block.left, clocks[0]);
      if (block.right) converted.right = convertSide(block.right, clocks[1]);
      if (block.sync) {
        converted.sync = {
          leftFrame: clocks[0] ? pictureShownFor(block.sync.leftFrame, clocks[0]) : block.sync.leftFrame,
          rightFrame: clocks[1] ? pictureShownFor(block.sync.rightFrame, clocks[1]) : block.sync.rightFrame,
        };
      }
      if (clocks.every(Boolean)) {
        const map = (source, sourceClocks) => createDualFrameMap({
          clocks: sourceClocks,
          segments: [source.left?.segment, source.right?.segment],
          sync: source.sync,
        });
        converted.commonSegment = convertCommonSegment(
          block.commonSegment,
          map(block, ids.map(oldClockFor)),
          map(converted, clocks),
        );
      }
      return converted;
    }),
  }));
}

module.exports = { pictureShownFor, upgradeFrameNumbers };
