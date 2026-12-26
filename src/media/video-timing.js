'use strict';

const fs = require('node:fs/promises');

/**
 * Reads real frame timing from an MP4/MOV index (the moov box) without any
 * external tool. Returns null when the file has no usable index, for example
 * other containers or fragmented recordings; callers must then say that the
 * frame rate is unknown instead of pretending it is exact.
 */
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const MAX_FRAMES = 1_000_000;
// Up to this deviation (in frames) one constant rate describes every frame.
const CONSTANT_RATE_TOLERANCE = 0.02;

function childBoxes(buffer, start = 0, end = buffer.length) {
  const boxes = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = buffer.readUInt32BE(offset);
    let header = 8;
    if (size === 1 && offset + 16 <= end) {
      size = Number(buffer.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) size = end - offset;
    if (size < header || offset + size > end) break;
    boxes.push({ type: buffer.toString('latin1', offset + 4, offset + 8), start: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

function findBox(buffer, parent, ...types) {
  let current = parent;
  for (const type of types) {
    current = childBoxes(buffer, current.start, current.end).find((box) => box.type === type);
    if (!current) return null;
  }
  return current;
}

async function readIndex(handle, fileSize) {
  const header = Buffer.alloc(16);
  let offset = 0;
  while (offset + 8 <= fileSize) {
    const { bytesRead } = await handle.read(header, 0, 16, offset);
    if (bytesRead < 8) return null;
    let size = header.readUInt32BE(0);
    let headerSize = 8;
    if (size === 1 && bytesRead === 16) {
      size = Number(header.readBigUInt64BE(8));
      headerSize = 16;
    } else if (size === 0) size = fileSize - offset;
    if (size < headerSize || offset + size > fileSize) return null;
    if (header.toString('latin1', 4, 8) === 'moov') {
      if (size > MAX_INDEX_BYTES) return null;
      const index = Buffer.alloc(size - headerSize);
      await handle.read(index, 0, index.length, offset + headerSize);
      return index;
    }
    offset += size;
  }
  return null;
}

function timescaleOf(buffer, box) {
  return buffer.readUInt32BE(box.start + (buffer[box.start] === 1 ? 20 : 12));
}

// Decode order timestamps plus composition offsets, in track ticks.
function presentationTicks(buffer, sampleTable) {
  const durations = findBox(buffer, sampleTable, 'stts');
  if (!durations) return null;
  const ticks = [];
  let decodeTime = 0;
  const entryCount = buffer.readUInt32BE(durations.start + 4);
  for (let entry = 0; entry < entryCount; entry += 1) {
    const samples = buffer.readUInt32BE(durations.start + 8 + entry * 8);
    const delta = buffer.readUInt32BE(durations.start + 12 + entry * 8);
    if (ticks.length + samples > MAX_FRAMES) return null;
    for (let sample = 0; sample < samples; sample += 1) {
      ticks.push(decodeTime);
      decodeTime += delta;
    }
  }
  const lastDuration = entryCount > 0 ? buffer.readUInt32BE(durations.start + 12 + (entryCount - 1) * 8) : 0;
  const offsets = findBox(buffer, sampleTable, 'ctts');
  if (offsets) {
    let sample = 0;
    const offsetCount = buffer.readUInt32BE(offsets.start + 4);
    for (let entry = 0; entry < offsetCount; entry += 1) {
      const samples = buffer.readUInt32BE(offsets.start + 8 + entry * 8);
      const shift = buffer.readInt32BE(offsets.start + 12 + entry * 8);
      for (let index = 0; index < samples && sample < ticks.length; index += 1) ticks[sample++] += shift;
    }
  }
  return { ticks: ticks.sort((left, right) => left - right), lastDuration };
}

// Edit lists trim a clip without re-encoding it (phones do this).
function editWindow(buffer, track, movieTimescale) {
  const list = findBox(buffer, track, 'edts', 'elst');
  const window = { delay: 0, mediaStart: 0, length: Number.POSITIVE_INFINITY };
  if (!list) return window;
  const wide = buffer[list.start] === 1;
  const entryCount = buffer.readUInt32BE(list.start + 4);
  let used = false;
  for (let entry = 0; entry < entryCount; entry += 1) {
    const offset = list.start + 8 + entry * (wide ? 20 : 12);
    const length = wide ? Number(buffer.readBigUInt64BE(offset)) : buffer.readUInt32BE(offset);
    const mediaStart = wide ? Number(buffer.readBigInt64BE(offset + 8)) : buffer.readInt32BE(offset + 4);
    if (mediaStart < 0) {
      if (used) return null;
      window.delay += length / movieTimescale;
    } else {
      if (used) return null;
      used = true;
      window.mediaStart = mediaStart;
      if (length > 0) window.length = length / movieTimescale;
    }
  }
  return window;
}

function describeTiming(times, lastDuration) {
  const count = times.length;
  const span = times[count - 1] - times[0];
  const fps = count > 1 ? (count - 1) / span : 1 / lastDuration;
  if (!Number.isFinite(fps) || fps <= 0) return null;
  const constant = times.every((time, index) => Math.abs(time * fps - index) <= CONSTANT_RATE_TOLERANCE);
  return {
    fps,
    frameCount: count,
    frameTiming: constant ? 'cfr' : 'vfr',
    frameTimes: constant ? null : times.map((time) => Math.round(time * 1e6) / 1e6),
    durationSeconds: times[count - 1] + lastDuration,
  };
}

function parseVideoTiming(index) {
  const movie = { start: 0, end: index.length };
  const movieHeader = findBox(index, movie, 'mvhd');
  if (!movieHeader) return null;
  for (const track of childBoxes(index).filter((box) => box.type === 'trak')) {
    const handler = findBox(index, track, 'mdia', 'hdlr');
    if (!handler || index.toString('latin1', handler.start + 8, handler.start + 12) !== 'vide') continue;
    const mediaHeader = findBox(index, track, 'mdia', 'mdhd');
    const sampleTable = findBox(index, track, 'mdia', 'minf', 'stbl');
    const samples = mediaHeader && sampleTable ? presentationTicks(index, sampleTable) : null;
    const window = editWindow(index, track, timescaleOf(index, movieHeader));
    if (!samples || samples.ticks.length === 0 || !window) return null;
    const timescale = timescaleOf(index, mediaHeader);
    const edge = 0.5 / timescale;
    const times = samples.ticks
      .map((tick) => (tick - window.mediaStart) / timescale)
      .filter((time) => time >= -edge && time < window.length - edge)
      .map((time) => Math.max(0, time) + window.delay);
    return times.length > 0 ? describeTiming(times, samples.lastDuration / timescale) : null;
  }
  return null;
}

async function readVideoTiming(filePath) {
  const handle = await fs.open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const index = await readIndex(handle, size);
    return index ? parseVideoTiming(index) : null;
  } catch (error) {
    // A damaged index means "timing unknown"; real I/O failures still surface.
    if (error instanceof RangeError) return null;
    throw error;
  } finally {
    await handle.close();
  }
}

module.exports = { readVideoTiming };
