'use strict';

// F8: measures how this computer gets on with the video that is open, for finding
// out why a drag does not follow. Loaded only then. Names no file and no person.
(() => {
  const RATE_LIMIT = 4000; // milliseconds for one measurement
  const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
  const round = (value) => Math.round(value * 10) / 10;

  // What may be left out: HEVC tells the layer of each picture, H.264 whether others need it.
  async function layers(file, table) {
    const isHevc = !table.config.codec.startsWith('avc1');
    const lengthBytes = (table.config.description[isHevc ? 21 : 4] & 3) + 1;
    const found = {};
    for (const sample of table.groups[Math.min(1, table.groups.length - 1)]) {
      const data = new Uint8Array(await file.slice(sample.at, sample.at + sample.size).arrayBuffer());
      for (let at = 0; at + lengthBytes + 2 <= data.length;) {
        const size = data.subarray(at, at + lengthBytes).reduce((sum, byte) => sum * 256 + byte, 0);
        const [first, second] = data.subarray(at + lengthBytes);
        const type = isHevc ? (first >> 1) & 63 : first & 31;
        if (isHevc ? type < 32 : type >= 1 && type <= 5) {
          const name = isHevc ? `type${type}/layer${(second & 7) - 1}` : `type${type}/ref${(first >> 5) & 3}`;
          found[name] = (found[name] ?? 0) + 1;
          break;
        }
        at += lengthBytes + size;
      }
    }
    return found;
  }

  async function decoding(file, table, hardwareAcceleration) {
    const config = { ...table.config, hardwareAcceleration };
    if (!(await VideoDecoder.isConfigSupported(config).catch(() => ({}))).supported) return 'not supported';
    const result = { pictures: 0 };
    let begun = 0;
    let copying = null;
    const decoder = new VideoDecoder({
      output: (picture) => {
        result.pictures += 1;
        result.firstMs ??= round(performance.now() - begun);
        result.format ??= String(picture.format);
        if (copying) picture.close();
        else copying = copies(picture);
      },
      error: (error) => { result.error = String(error?.message ?? error); },
    });
    async function copies(picture) {
      const size = { resizeWidth: 480, resizeHeight: Math.round(480 * picture.codedHeight / picture.codedWidth), resizeQuality: 'low' };
      let at = performance.now();
      result.copyMs = await createImageBitmap(picture, size).then((copy) => { copy.close(); return round(performance.now() - at); }, (error) => `failed: ${error?.message}`);
      at = performance.now();
      const context = new OffscreenCanvas(size.resizeWidth, size.resizeHeight).getContext('2d', { willReadFrequently: true });
      context.drawImage(picture, 0, 0, size.resizeWidth, size.resizeHeight);
      context.getImageData(0, 0, 1, 1);
      result.drawMs = round(performance.now() - at);
      picture.close();
    }
    try {
      decoder.configure(config);
      const group = table.groups[Math.min(1, table.groups.length - 1)].slice(0, 240);
      const data = await Promise.all(group.map(({ at, size }) => file.slice(at, at + size).arrayBuffer()));
      begun = performance.now();
      const feed = (from, to) => { for (let i = from; i < to; i += 1) decoder.decode(new EncodedVideoChunk({ type: i === 0 ? 'key' : 'delta', timestamp: group[i].position * 1000, data: data[i] })); };
      feed(0, 1);
      await Promise.race([decoder.flush(), wait(RATE_LIMIT)]);
      result.keyMs = round(performance.now() - begun);
      await copying;
      begun = performance.now();
      const before = result.pictures;
      feed(0, group.length);
      await Promise.race([decoder.flush(), wait(RATE_LIMIT)]);
      result.perSecond = Math.round((result.pictures - before) / (performance.now() - begun) * 1000);
    } catch (error) {
      result.error = String(error?.message ?? error);
    }
    if (decoder.state !== 'closed') decoder.close();
    return result;
  }

  // The same movements of the hand every time.
  async function dragging(video, timeline, { from, to, milliseconds }) {
    let shown = -1;
    let pictures = 0;
    let isOver = false;
    const note = (_now, { mediaTime }) => {
      if (mediaTime !== shown) pictures += 1;
      shown = mediaTime;
      if (!isOver) video.requestVideoFrameCallback(note);
    };
    video.requestVideoFrameCallback(note);
    const { left, width } = timeline.getBoundingClientRect();
    const fire = (type, part) => timeline.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', clientX: left + width * part }));
    const begun = performance.now();
    let away = 0;
    let refreshes = 0;
    fire('pointerdown', from);
    for (let part = 0; part < 1;) {
      part = Math.min(1, (performance.now() - begun) / milliseconds);
      const place = from + (to - from) * part;
      timeline.value = String(Math.round(place * Number(timeline.max)));
      fire('pointermove', place);
      timeline.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(requestAnimationFrame);
      away += Math.abs(shown - place * video.duration);
      refreshes += 1;
    }
    isOver = true;
    fire('pointerup', to);
    return { picturesPerSecond: Math.round(pictures / milliseconds * 1000), refreshesPerSecond: Math.round(refreshes / milliseconds * 1000), secondsBehind: round(away / refreshes * 10) / 10 };
  }

  async function check(video, timeline, toggle) {
    const file = window.pitchingMediaFile.localMediaFile(video.dataset.source, Number(video.dataset.size));
    const result = { version: 1, direct: Boolean(video.directVideo), problem: video.directVideoProblem || '', browser: navigator.userAgent.match(/Chrome\/[\d.]+/u)?.[0], cores: navigator.hardwareConcurrency };
    const gl = document.createElement('canvas').getContext('webgl');
    result.graphics = gl?.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) ?? 'none';
    if (toggle.getAttribute('aria-pressed') === 'true') toggle.click();
    await wait(500);
    result.drags = {};
    const drags = { across: { from: 0.1, to: 0.9, milliseconds: 2500 }, slowly: { from: 0.4, to: 0.5, milliseconds: 2500 }, back: { from: 0.5, to: 0.3, milliseconds: 2000 } };
    for (const [name, movement] of Object.entries(drags)) { result.drags[name] = await dragging(video, timeline, movement); await wait(700); }
    try {
      const table = await window.pitchingDirectVideo.readFrameTable(file);
      const lengths = table.groups.map((group) => group.length);
      Object.assign(result, {
        codec: table.config.codec, size: table.size, turns: table.turns, frames: table.frames.length, seconds: round(table.end), megabytes: Math.round(file.size / 1e6),
        groups: [lengths.length, Math.min(...lengths), median(lengths), Math.max(...lengths)],
        reordered: table.samples.some(({ frame }, i) => i > 0 && frame >= 0 && frame < table.samples[i - 1].frame),
      });
      result.layers = await layers(file, table);
      for (const kind of ['prefer-software', 'prefer-hardware', 'no-preference']) result[kind] = await decoding(file, table, kind);
    } catch (error) {
      result.table = String(error?.message ?? error);
    }
    return JSON.stringify(result);
  }

  window.playerCheck = Object.freeze({ check });
})();
