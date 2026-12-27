'use strict';

/**
 * Plays the videos of a single-file report with the device's own decoder
 * (WebCodecs) instead of the browser's player, so that the picture follows the
 * finger and every playback speed works the same way.
 *
 * A <video> keeps its interface: this script takes over currentTime, play(),
 * playbackRate and the like on the element itself and draws on a canvas above
 * it. The report's controls and annotations therefore need not know. Without a
 * decoder, or if it fails, the element simply goes on as an ordinary <video>.
 *
 * The function below runs in the report. It must not use anything outside it,
 * and must not contain a tag, which a parser could take for a real one.
 */
function directVideoFactory() {
  const EDGE_SECONDS = 0.0002;
  const PREVIEW_BYTES = 110e6;
  const LONGEST_SIDE = 2560;
  const AWAKE_LIMIT = 2;

  // Where every picture of an MP4/MOV is and when it is shown. Same times as
  // media/video-timing.js. Throws for anything that is better left to the browser.
  async function readFrameTable(blob) {
    const view = async (from, to) => new DataView(await blob.slice(from, to).arrayBuffer());
    const typeAt = (data, at) => String.fromCharCode(...[0, 1, 2, 3].map((i) => data.getUint8(at + i)));
    let index = null;
    for (let at = 0; at + 8 <= blob.size && !index;) {
      const header = await view(at, at + 16);
      let size = header.getUint32(0);
      if (size === 1) size = Number(header.getBigUint64(8));
      else if (size === 0) size = blob.size - at;
      if (size < 8) break;
      if (typeAt(header, 4) === 'moov') index = await view(at, at + size);
      at += size;
    }
    if (!index) throw new Error('no index');
    const u32 = (at) => index.getUint32(at);
    const children = (start, end) => {
      const boxes = [];
      for (let at = start; at + 8 <= end;) {
        const size = u32(at);
        if (size < 8) break;
        boxes.push({ type: typeAt(index, at + 4), start: at + 8, end: Math.min(end, at + size) });
        at += size;
      }
      return boxes;
    };
    const find = (box, ...types) => types.reduce(
      (parent, type) => parent && children(parent.start, parent.end).find((child) => child.type === type), box,
    );
    const movie = { start: 8, end: index.byteLength };
    const timescale = (box) => u32(box.start + (index.getUint8(box.start) === 1 ? 20 : 12));
    const track = children(movie.start, movie.end).filter((box) => box.type === 'trak')
      .find((box) => typeAt(index, find(box, 'mdia', 'hdlr').start + 8) === 'vide');
    if (!track) throw new Error('no video track');

    const trackHeader = find(track, 'tkhd');
    const matrix = trackHeader.start + (index.getUint8(trackHeader.start) === 1 ? 52 : 40);
    const [a, b, , c, d] = [0, 4, 8, 12, 16].map((at) => Math.round(index.getInt32(matrix + at) / 65536));
    if (a !== d || b !== -c || Math.abs(a) + Math.abs(b) !== 1) throw new Error('unusual orientation');

    const table = find(track, 'mdia', 'minf', 'stbl');
    const description = find(table, 'stsd');
    if (u32(description.start + 4) !== 1) throw new Error('several formats');
    const entry = description.start + 8;
    const setup = children(entry + 86, entry + u32(entry)).find((box) => box.type === 'avcC' || box.type === 'hvcC');
    if (!setup) throw new Error('unknown format');
    const setupBytes = new Uint8Array(index.buffer.slice(setup.start, setup.end));
    const hex = (value) => value.toString(16).padStart(2, '0');
    let codec = `avc1.${hex(setupBytes[1])}${hex(setupBytes[2])}${hex(setupBytes[3])}`;
    if (setup.type === 'hvcC') {
      const flags = u32(setup.start + 2);
      let reversed = 0;
      for (let bit = 0; bit < 32; bit += 1) if ((flags >>> bit) & 1) reversed |= 1 << (31 - bit);
      const constraints = [...setupBytes.slice(6, 12)];
      while (constraints.length > 0 && constraints[constraints.length - 1] === 0) constraints.pop();
      codec = ['hvc1', `${['', 'A', 'B', 'C'][setupBytes[1] >> 6]}${setupBytes[1] & 31}`, (reversed >>> 0).toString(16),
        `${setupBytes[1] & 32 ? 'H' : 'L'}${setupBytes[12]}`, ...constraints.map((value) => value.toString(16))].join('.');
    }

    const sizes = find(table, 'stsz');
    const samples = Array.from({ length: u32(sizes.start + 8) }, (_, i) => ({
      size: u32(sizes.start + 4) || u32(sizes.start + 12 + i * 4), ticks: 0, at: 0, key: false, frame: -1,
    }));
    if (samples.length === 0) throw new Error('no frames in the index');
    const eachRun = (box, apply) => {
      let sample = 0;
      for (let run = 0; run < u32(box.start + 4); run += 1) {
        for (let left = u32(box.start + 8 + run * 8); left > 0 && sample < samples.length; left -= 1) {
          apply(samples[sample], box.start + 12 + run * 8);
          sample += 1;
        }
      }
    };
    let ticks = 0;
    eachRun(find(table, 'stts'), (sample, at) => { sample.ticks = ticks; ticks += u32(at); });
    const lastTicks = ticks - samples[samples.length - 1].ticks;
    const shifts = find(table, 'ctts');
    if (shifts) eachRun(shifts, (sample, at) => { sample.ticks += index.getInt32(at); });
    const keys = find(table, 'stss');
    if (keys) for (let i = 0; i < u32(keys.start + 4); i += 1) samples[u32(keys.start + 8 + i * 4) - 1].key = true;
    else samples.forEach((sample) => { sample.key = true; });
    const narrow = find(table, 'stco');
    const chunks = narrow || find(table, 'co64');
    const layout = find(table, 'stsc');
    for (let chunk = 0, row = 0, sample = 0; chunk < u32(chunks.start + 4); chunk += 1) {
      while (row + 1 < u32(layout.start + 4) && u32(layout.start + 8 + (row + 1) * 12) <= chunk + 1) row += 1;
      let at = narrow ? u32(chunks.start + 8 + chunk * 4) : Number(index.getBigUint64(chunks.start + 8 + chunk * 8));
      for (let left = u32(layout.start + 12 + row * 12); left > 0 && sample < samples.length; left -= 1) {
        samples[sample].at = at;
        at += samples[sample].size;
        sample += 1;
      }
    }

    // Edit lists trim a clip without re-encoding it (phones do this).
    const scale = timescale(find(track, 'mdia', 'mdhd'));
    const edits = find(track, 'edts', 'elst');
    let delay = 0;
    let mediaStart = null;
    let length = Infinity;
    if (edits) {
      const wide = index.getUint8(edits.start) === 1;
      const movieScale = timescale(find(movie, 'mvhd'));
      for (let i = 0; i < u32(edits.start + 4); i += 1) {
        const at = edits.start + 8 + i * (wide ? 20 : 12);
        const lasts = (wide ? Number(index.getBigUint64(at)) : u32(at)) / movieScale;
        const from = wide ? Number(index.getBigInt64(at + 8)) : index.getInt32(at + 4);
        if (mediaStart !== null) throw new Error('several cuts');
        if (from < 0) delay += lasts;
        else { mediaStart = from; if (lasts > 0) length = lasts; }
      }
    }
    const edge = 0.5 / scale;
    const frames = samples
      .map((sample) => ({ sample, time: (sample.ticks - (mediaStart || 0)) / scale }))
      .filter(({ time }) => time >= -edge && time < length - edge)
      .sort((left, right) => left.time - right.time)
      .map(({ sample, time }, n) => {
        sample.frame = n;
        return { time: Math.max(0, time) + delay, sample };
      });
    if (frames.length === 0) throw new Error('nothing to show');

    const groups = [];
    samples.forEach((sample, position) => {
      if (sample.key || groups.length === 0) groups.push([]);
      sample.position = position;
      sample.group = groups.length - 1;
      groups[groups.length - 1].push(sample);
    });
    if (!samples[0].key) throw new Error('does not start with a whole picture');
    return {
      config: {
        codec,
        description: setupBytes,
        codedWidth: index.getUint16(entry + 32),
        codedHeight: index.getUint16(entry + 34),
      },
      turns: a === 1 ? 0 : b === 1 ? 1 : a === -1 ? 2 : 3,
      samples,
      groups,
      frames,
      end: frames[frames.length - 1].time + lastTicks / scale,
    };
  }

  const nativeProperty = (name) => {
    for (let owner = HTMLVideoElement.prototype; owner; owner = Object.getPrototypeOf(owner)) {
      const property = Object.getOwnPropertyDescriptor(owner, name);
      if (property) return property;
    }
    return {};
  };
  const now = () => performance.now();
  const awake = [];

  class DirectVideo {
    constructor(video) {
      this.video = video;
      this.active = false;
      this.callbacks = new Map();
      this.nextCallback = 1;
      this.takeOver();
    }

    // ----- the interface of a video element ------------------------------------------

    takeOver() {
      const { video } = this;
      const property = (name, get, set) => {
        const own = nativeProperty(name);
        Object.defineProperty(video, name, {
          configurable: true,
          get: () => (this.active ? get() : own.get.call(video)),
          set: (value) => { if (!this.active) own.set?.call(video, value); else set?.(value); },
        });
      };
      const method = (name, run) => {
        const own = nativeProperty(name).value;
        Object.defineProperty(video, name, {
          configurable: true, value: (...args) => (this.active ? run(...args) : own.apply(video, args)),
        });
      };
      property('currentTime', () => this.time(), (value) => this.seek(Number(value) || 0));
      property('paused', () => this.paused);
      property('ended', () => this.ended);
      property('seeking', () => this.seeking);
      property('playbackRate', () => this.rate, (value) => this.setRate(Number(value)));
      // The element itself only has to know its size; the pictures come from here.
      const nativeState = nativeProperty('readyState');
      property('readyState', () => (nativeState.get.call(video) >= 1 ? 4 : 0));
      method('play', () => this.play());
      method('pause', () => this.pause());
      if (typeof video.requestVideoFrameCallback !== 'function') return;
      const request = nativeProperty('requestVideoFrameCallback').value;
      const cancel = nativeProperty('cancelVideoFrameCallback').value;
      this.requestNative = (id) => {
        const entry = this.callbacks.get(id);
        entry.native = request.call(video, (...args) => {
          this.callbacks.delete(id);
          entry.callback(...args);
        });
      };
      this.cancelNative = (entry) => { if (entry.native) cancel.call(video, entry.native); };
      video.requestVideoFrameCallback = (callback) => {
        const id = this.nextCallback;
        this.nextCallback += 1;
        this.callbacks.set(id, { callback });
        if (!this.active) this.requestNative(id);
        return id;
      };
      video.cancelVideoFrameCallback = (id) => {
        const entry = this.callbacks.get(id);
        if (entry) this.cancelNative(entry);
        this.callbacks.delete(id);
      };
    }

    // Called with the unpacked file before the element gets its source.
    async attach(blob) {
      try {
        const table = await readFrameTable(blob);
        const { supported } = await VideoDecoder.isConfigSupported(table.config);
        if (!supported) return;
        this.start(blob, table);
      } catch {
        // The browser's own player shows this file, or reports what is wrong.
      }
    }

    start(blob, table) {
      Object.assign(this, {
        blob,
        table,
        byTimestamp: new Map(table.samples.map((sample) => [sample.position * 1000, sample])),
        paused: true,
        ended: false,
        seeking: false,
        rate: 1,
        position: 0, // seconds, while the clock is not running
        clock: null, // { at, from } while playing
        target: 0, // the frame to show while paused
        drawn: -1,
        sharp: false,
        movedAt: -Infinity,
        soughtAt: -Infinity,
        speed: 0, // of the finger, in frames per millisecond
        direction: 1,
        held: new Map(), // decoded frames waiting for their moment
        previews: new Map(), // small pictures around the finger
        filled: new Set(), // groups whose previews are complete
        copying: 0,
        filling: -1,
        failures: 0,
        misses: 0,
        next: null, // the next sample to decode; null: start at a whole picture
        decoder: null,
        pumping: false,
      });
      const longest = Math.max(...table.groups.map((group) => group.length));
      this.stride = Math.max(1, Math.floor(table.frames.length / 450));
      const { codedWidth, codedHeight } = table.config;
      const room = PREVIEW_BYTES / 4 / (2.3 * Math.ceil(longest / this.stride));
      const shrink = Math.min(1, Math.sqrt(room / (codedWidth * codedHeight)));
      this.previewSize = [codedWidth, codedHeight].map((side) => Math.max(2, Math.round(side * shrink)));
      this.previewLimit = Math.max(8, Math.floor(PREVIEW_BYTES / 4 / (this.previewSize[0] * this.previewSize[1])));
      for (const entry of this.callbacks.values()) this.cancelNative?.(entry);
      this.active = true;
      this.video.directVideo = true;
    }

    emit(...names) {
      queueMicrotask(() => {
        if (this.active) names.forEach((name) => this.video.dispatchEvent(new Event(name)));
      });
    }

    frameAt(time) {
      const { frames } = this.table;
      let low = 0;
      let high = frames.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (frames[middle].time <= time + EDGE_SECONDS) low = middle;
        else high = middle - 1;
      }
      return low;
    }

    endOf(frame) { return this.table.frames[frame + 1]?.time ?? this.table.end; }

    clockTime() { return this.clock ? this.clock.from + (now() - this.clock.at) / 1000 * this.rate : this.position; }

    // While playing, never ahead of or behind the picture that is on screen.
    time() {
      if (!this.clock || this.drawn < 0 || this.seeking) return this.position;
      const { time } = this.table.frames[this.drawn];
      return Math.max(time, Math.min(this.clockTime(), this.endOf(this.drawn) - 0.0005));
    }

    seek(time) {
      const at = now();
      this.position = Math.max(0, Math.min(time, this.table.end));
      this.ended = false;
      this.seeking = true;
      this.clock = null;
      const target = this.frameAt(this.position);
      if (this.paused && at - this.soughtAt < 250 && target !== this.target) {
        this.movedAt = at;
        this.speed = (this.speed + Math.abs(target - this.target) / Math.max(4, at - this.soughtAt)) / 2;
      }
      this.soughtAt = at;
      if (target !== this.target) this.direction = target > this.target ? 1 : -1;
      this.target = target;
      this.release((frame) => frame < target || frame > target + 6);
      this.video.dispatchEvent(new Event('seeking'));
      this.showTarget();
      // Pictures skipped while the finger was fast are wanted once it is slow.
      if (this.drawn !== target && !this.isHurried()) this.filled.delete(this.table.frames[target].sample.group);
      this.run();
    }

    setRate(rate) {
      if (!(rate > 0) || rate === this.rate) return;
      if (this.clock) this.clock = { from: this.clockTime(), at: now() };
      this.rate = rate;
      this.emit('ratechange');
    }

    play() {
      if (!this.paused) return this.started;
      if (this.ended) this.seek(0);
      this.paused = false;
      this.ended = false;
      this.started = new Promise((resolve, reject) => { this.settle = { resolve, reject }; });
      this.started.catch(() => {});
      this.emit('play');
      this.run();
      this.tick();
      return this.started;
    }

    pause() {
      if (this.paused) return;
      this.position = this.time();
      this.stopClock();
      this.target = this.seeking ? this.target : Math.max(0, this.drawn);
      this.emit('timeupdate', 'pause');
      this.run();
    }

    stopClock() {
      this.paused = true;
      this.clock = null;
      cancelAnimationFrame(this.ticking);
      this.settle?.reject(new DOMException('The play() request was interrupted', 'AbortError'));
      this.settle = null;
    }

    // ----- showing pictures -------------------------------------------------

    draw(picture, frame, sharp) {
      const { video, table } = this;
      if (!this.canvas) {
        this.canvas = document.createElement('canvas');
        this.canvas.setAttribute('data-direct-picture', '');
        this.canvas.setAttribute('aria-hidden', 'true');
        this.context = this.canvas.getContext('2d', { alpha: false });
        const shrink = Math.min(1, LONGEST_SIDE / Math.max(video.videoWidth, video.videoHeight));
        this.canvas.width = Math.round(video.videoWidth * shrink);
        this.canvas.height = Math.round(video.videoHeight * shrink);
        video.after(this.canvas);
      }
      const { canvas, context } = this;
      const [width, height] = table.turns % 2 ? [canvas.height, canvas.width] : [canvas.width, canvas.height];
      context.setTransform(1, 0, 0, 1, canvas.width / 2, canvas.height / 2);
      context.rotate(table.turns * Math.PI / 2);
      context.drawImage(picture, -width / 2, -height / 2, width, height);
      const same = this.drawn === frame;
      this.drawn = frame;
      this.sharp = sharp;
      if (!same) this.announce();
    }

    announce() {
      const { callbacks, video } = this;
      this.callbacks = new Map();
      const metadata = {
        mediaTime: this.table.frames[this.drawn].time, width: video.videoWidth, height: video.videoHeight,
      };
      for (const { callback } of callbacks.values()) callback(now(), metadata);
    }

    // The best picture for a paused position that is already at hand.
    showTarget() {
      const { target } = this;
      const ready = this.held.get(target);
      if (ready) {
        this.held.delete(target);
        this.draw(ready, target, true);
        ready.close();
      } else if (this.drawn !== target) {
        let best = this.drawn < 0 ? Infinity : Math.abs(this.drawn - target);
        let nearest = -1;
        for (const frame of this.previews.keys()) {
          if (Math.abs(frame - target) < best) { best = Math.abs(frame - target); nearest = frame; }
        }
        if (nearest >= 0) this.draw(this.previews.get(nearest), nearest, false);
      }
      if (this.drawn === target && this.seeking && !this.arriving) {
        this.arriving = true;
        queueMicrotask(() => {
          this.arriving = false;
          if (!this.active || !this.seeking || this.drawn !== this.target) return;
          this.seeking = false;
          this.announce();
          this.video.dispatchEvent(new Event('seeked'));
          this.video.dispatchEvent(new Event('timeupdate'));
        });
      }
    }

    // Playing: once per screen refresh, show the frame whose moment has come.
    tick() {
      cancelAnimationFrame(this.ticking);
      if (!this.active || this.paused) return;
      this.ticking = requestAnimationFrame(() => this.tick());
      if (!this.clock) { this.startTogether(); return; }
      const time = this.clockTime();
      const due = this.frameAt(time);
      let latest = -1;
      for (const frame of this.held.keys()) if (frame <= due && frame > latest) latest = frame;
      if (latest > this.drawn) {
        this.draw(this.held.get(latest), latest, true);
        this.release((frame) => frame <= latest);
        this.run();
        this.video.dispatchEvent(new Event('timeupdate'));
      }
      if (this.active && this.clock && time >= this.table.end) this.finish();
    }

    // Ready when the current picture and its successor are there.
    isPrimed() {
      if (this.seeking) return false;
      const { target } = this;
      return this.drawn === target && (target + 1 >= this.table.frames.length || this.held.has(target + 1));
    }

    // Two compared videos start their clocks at the same instant.
    startTogether() {
      const block = this.video.closest('[data-native-frame-player-block]');
      const waiting = players.filter((player) => player.active && !player.paused && !player.clock
        && (player === this || (block && block.contains(player.video))));
      if (!waiting.every((player) => player.isPrimed())) { this.run(); return; }
      const at = now();
      waiting.forEach((player) => {
        player.clock = { at, from: player.position };
        player.settle?.resolve();
        player.settle = null;
        player.emit('playing');
      });
    }

    finish() {
      this.stopClock();
      this.position = this.table.end;
      this.target = this.table.frames.length - 1;
      this.ended = true;
      this.showTarget();
      this.run();
      this.emit('timeupdate', 'pause', 'ended');
    }

    // ----- decoding ---------------------------------------------------------

    release(condition = () => true) {
      for (const [frame, picture] of this.held) {
        if (condition(frame)) { picture.close(); this.held.delete(frame); }
      }
    }

    dragging(within = 1500) { return this.paused && now() - this.movedAt < within; }

    open() {
      const at = awake.indexOf(this);
      if (at >= 0) awake.splice(at, 1);
      awake.unshift(this);
      // Decoders and previews are scarce on phones: older players give theirs up.
      awake.filter((player, i) => i >= AWAKE_LIMIT && player.paused).forEach((player) => player.sleep());
      if (this.decoder) return;
      const decoder = new VideoDecoder({
        output: (picture) => { if (this.decoder === decoder) this.receive(picture); else picture.close(); },
        error: () => { if (this.decoder === decoder) this.fail(); },
      });
      decoder.configure({ ...this.table.config, optimizeForLatency: true });
      decoder.ondequeue = () => this.wake?.();
      this.decoder = decoder;
      this.expected = new Set();
      this.next = null;
    }

    sleep() {
      const at = awake.indexOf(this);
      if (at >= 0) awake.splice(at, 1);
      const { decoder } = this;
      this.decoder = null;
      this.next = null;
      if (decoder && decoder.state !== 'closed') decoder.close();
      this.release();
      this.previews.forEach((picture) => picture.close());
      this.previews.clear();
      this.filled.clear();
      this.wake?.();
    }

    // Browsers may take an idle decoder away, so try again before giving up.
    fail() {
      this.sleep();
      this.failures += 1;
      if (this.failures < 3) { this.run(); return; }
      const { video, position, paused } = this;
      const time = this.clock ? this.time() : position;
      const { rate, settle } = this;
      cancelAnimationFrame(this.ticking);
      this.active = false;
      video.directVideo = false;
      this.canvas?.remove();
      for (const id of this.callbacks.keys()) this.requestNative?.(id);
      video.playbackRate = Math.min(16, Math.max(0.0625, rate));
      video.currentTime = time;
      if (!paused) video.play().then(settle?.resolve, settle?.reject);
    }

    receive(picture) {
      const sample = this.byTimestamp.get(picture.timestamp);
      const frame = sample ? sample.frame : -1;
      this.failures = 0;
      this.expected.delete(sample);
      this.wake?.();
      if (frame < 0) { picture.close(); return; }
      if (!this.paused) {
        if (this.seeking && frame === this.target) {
          this.draw(picture, frame, true);
          picture.close();
          this.showTarget();
        } else if (this.clock ? frame > this.drawn : frame > this.target && frame <= this.target + 8) this.hold(frame, picture);
        else picture.close();
        return;
      }
      if (frame === this.target && !(this.drawn === frame && this.sharp)) {
        this.draw(picture, frame, true);
        this.showTarget();
        if (this.dragging()) void this.preview(frame, picture);
        else picture.close();
      } else if (this.dragging()) void this.preview(frame, picture);
      else if (frame > this.target && frame <= this.target + 6) this.hold(frame, picture);
      else picture.close();
    }

    hold(frame, picture) {
      this.held.get(frame)?.close();
      this.held.set(frame, picture);
    }

    isHurried() { return this.speed > 0.15 && now() - this.movedAt < 120; }

    // Ahead of a fast finger, a few pictures on the way are enough.
    isWorthKeeping(frame) {
      if (frame % this.stride !== 0 || this.previews.has(frame)) return false;
      const distance = Math.abs(frame - this.target) / this.stride;
      const isBehind = this.direction > 0 && frame < this.target;
      if (distance <= 3 || !(isBehind || this.isHurried())) return true;
      return frame % ((distance > 12 ? 6 : 3) * this.stride) === 0;
    }

    async preview(frame, picture) {
      if (!this.isWorthKeeping(frame)) { picture.close(); return; }
      const { decoder } = this;
      this.copying += 1;
      try {
        const [resizeWidth, resizeHeight] = this.previewSize;
        const copy = await createImageBitmap(picture, { resizeWidth, resizeHeight, resizeQuality: 'low' });
        if (this.decoder !== decoder) copy.close();
        else {
          this.previews.get(frame)?.close();
          this.previews.set(frame, copy);
          this.trimPreviews();
          if (this.paused && this.drawn !== this.target) this.showTarget();
        }
      } catch {
        // One preview fewer; the picture itself is decoded again when needed.
      } finally {
        picture.close();
        this.copying -= 1;
        this.wake?.();
      }
    }

    trimPreviews() {
      while (this.previews.size > this.previewLimit) {
        let farthest = -1;
        let distance = -1;
        for (const frame of this.previews.keys()) {
          const ahead = (frame - this.target) * this.direction >= 0;
          const away = Math.abs(frame - this.target) * (ahead ? 1 : 1.5);
          if (away > distance) { distance = away; farthest = frame; }
        }
        this.previews.get(farthest).close();
        this.previews.delete(farthest);
        this.filled.delete(this.table.frames[farthest].sample.group);
      }
    }

    // What to decode next: { frame } to reach one, { group } to look around,
    // { wait } when there is enough for now, null when there is nothing to do.
    job() {
      const { frames, groups } = this.table;
      if (!this.paused) {
        if (this.seeking) return { frame: this.target };
        if (!this.clock) {
          // Start with an unbroken run of pictures.
          let missing = this.target + 1;
          while (this.held.has(missing)) missing += 1;
          return missing >= frames.length || missing > this.target + 3 ? { wait: true } : { frame: missing };
        }
        if (this.held.size >= 4) return { wait: true };
        const start = this.frameAt(this.clockTime());
        // After falling behind by a whole group, go on where the clock is.
        const last = Math.max(this.drawn, ...this.held.keys());
        const following = Math.min(frames.length - 1, last + 1);
        if (last >= frames.length - 1) return { wait: true };
        return { frame: frames[start].sample.group > frames[following].sample.group ? start : following };
      }
      const { group } = frames[this.target].sample;
      const arrived = this.drawn === this.target && this.sharp;
      if (!this.dragging()) return arrived ? null : { frame: this.target };
      // The right picture in preview quality can wait a little for its full one.
      const resting = now() - this.movedAt > (this.drawn === this.target ? 350 : 120);
      if (resting && !arrived) return { frame: this.target };
      for (const candidate of [group, group + this.direction]) {
        if (groups[candidate] && !this.filled.has(candidate)) return { group: candidate };
      }
      return { wait: true };
    }

    // Whether decoding on from here gets to that frame.
    isAhead(sample) {
      return this.expected.has(sample) || (this.next !== null && sample.position >= this.next
        && sample.group <= (this.table.samples[this.next]?.group ?? 0) + 1);
    }

    async finishDecoding() {
      const { decoder } = this;
      this.next = null;
      await decoder.flush();
      if (this.decoder !== decoder) return;
      // Files whose pictures do not all come out are left to the browser.
      if ([...this.expected].some((sample) => sample.frame >= 0)) this.misses += 1;
      this.expected.clear();
      if (this.misses >= 3) { this.failures = 3; throw new Error('pictures are missing'); }
    }

    run() {
      if (this.pumping || !this.active) { this.wake?.(); return; }
      this.pumping = true;
      void this.pump().catch(() => { if (this.active) this.failAfterPump = true; }).finally(() => {
        this.pumping = false;
        if (this.failAfterPump) { this.failAfterPump = false; this.fail(); }
      });
    }

    async pump() {
      const { samples, groups } = this.table;
      for (;;) {
        const job = this.active ? this.job() : null;
        if (!job) return;
        if (!this.decoder) this.open();
        const { decoder } = this;
        const busy = decoder.decodeQueueSize >= 4 || this.copying > 8;
        if (job.wait || busy) {
          await new Promise((resolve) => { this.wake = resolve; setTimeout(resolve, 12); });
          continue;
        }
        try {
          const goal = job.frame === undefined ? null : this.table.frames[job.frame].sample;
          const group = goal ? goal.group : job.group;
          const onTheWay = goal
            ? this.isAhead(goal)
            : this.next !== null && samples[this.next]?.group === group;
          if (!onTheWay) {
            if (this.next !== null) await this.finishDecoding();
            if (this.decoder !== decoder) continue;
            if (!goal || !this.held.has(goal.frame)) this.release();
            this.next = groups[group][0].position;
            continue; // the wish may have changed meanwhile
          }
          if (this.next >= samples.length) { await this.finishDecoding(); continue; }
          const sample = samples[this.next];
          if (this.loadedGroup !== sample.group) {
            const members = groups[sample.group];
            const from = Math.min(...members.map(({ at }) => at));
            const bytes = await this.blob.slice(from, Math.max(...members.map(({ at, size }) => at + size))).arrayBuffer();
            Object.assign(this, { loadedGroup: sample.group, loadedFrom: from, loaded: new Uint8Array(bytes) });
            continue;
          }
          const at = sample.at - this.loadedFrom;
          this.expected.add(sample);
          decoder.decode(new EncodedVideoChunk({
            type: sample.key ? 'key' : 'delta',
            timestamp: sample.position * 1000,
            data: this.loaded.subarray(at, at + sample.size),
          }));
          this.next += 1;
          if (sample === groups[sample.group][0]) this.filling = this.dragging() ? sample.group : -1;
          if (this.filling === sample.group && samples[this.next]?.group !== sample.group) this.filled.add(sample.group);
        } catch (error) {
          if (this.decoder === decoder) throw error;
        }
      }
    }
  }

  const players = [];
  function takeOver(videos) {
    if (typeof VideoDecoder !== 'function') return;
    videos.forEach((video) => {
      const player = new DirectVideo(video);
      players.push(player);
      video.attachDirectVideo = (blob) => player.attach(blob);
    });
  }
  return { readFrameTable, takeOver };
}

// Must run before the player script, which listens to the elements at once.
function renderDirectVideoScript(selector) {
  return `(${directVideoFactory})().takeOver([...document.querySelectorAll('${selector}')]);`;
}

module.exports = Object.freeze({ directVideoFactory, renderDirectVideoScript });
