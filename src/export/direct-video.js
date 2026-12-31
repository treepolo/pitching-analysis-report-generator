'use strict';

/**
 * Plays videos with the device's own decoder (WebCodecs) instead of the
 * browser's player, so that the picture follows the finger and every playback
 * speed works the same way. Used by single-file reports, which carry a copy of
 * the function below, and by the generator, which loads this file.
 *
 * A <video> keeps its interface: this script takes over currentTime, play(),
 * playbackRate and the like on the element itself and draws on a canvas above
 * it. The controls and annotations therefore need not know. Without a
 * decoder, or if it fails, the element simply goes on as an ordinary <video>.
 *
 * The function below must not use anything outside it,
 * and must not contain a tag, which a parser could take for a real one.
 */
function directVideoFactory() {
  const EDGE_SECONDS = 0.0002;
  // Frames between the finger and the picture from which on it is not following.
  const FAR = 12;
  // A group that the finger leaves sooner, in milliseconds, is not worth beginning.
  const GLIMPSE = 50;
  const PLAYER = '[data-native-frame-player-block],[data-inline-video-block]'; // report, generator
  // iPhones and iPads end a page that takes too much memory, without a warning.
  // Elsewhere only Chromium tells how much there is.
  const IS_APPLE_MOBILE = /iPad|iPhone|iPod/u.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const IS_SMALL = IS_APPLE_MOBILE || navigator.deviceMemory <= 4;
  // For the previews of one player, or of both sides of a comparison together.
  const PREVIEW_BYTES = IS_SMALL ? 80e6 : 220e6;
  const MOST_PREVIEW_BYTES = 110e6; // of one side
  const COPIES_AT_ONCE = IS_SMALL ? 2 : 8;
  // On a slider: more pictures than that no finger can tell apart.
  const PLACES = IS_SMALL ? 450 : 1000;
  const BRIEF_STOP = 300;
  const SMALL_SIDE = 320; // of a picture that is off the screen
  const IDLE_AFTER = 10000;
  const LONGEST_SIDE = IS_SMALL ? 1920 : 2560;
  const SMALLEST_PREVIEW = IS_SMALL ? 100e3 : 150e3; // in pixels; anything less is too blurred
  const AWAKE_LIMIT = 2;
  // Pictures shown per second at most. Faster playback leaves out the rest evenly.
  const PICTURES_PER_SECOND = 60;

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
      const group = groups[groups.length - 1];
      group.push(sample);
      // Shown before the whole picture that begins its group: it may build on the
      // group before, and then it comes out only if that was decoded, too.
      sample.leads = groups.length > 1 && sample.ticks < group[0].ticks;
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
      // As shown: with the pixel shape, and turned upright.
      size: (b === 0 ? [76, 80] : [80, 76]).map((at) => Math.round(u32(
        trackHeader.start + at + (index.getUint8(trackHeader.start) === 1 ? 12 : 0),
      ) / 65536)),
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
  // The least that was too much for the decoder, in pixels per second.
  let tooMuch = Infinity;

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
      // The element has no source of its own, which would load the file again.
      property('readyState', () => 4);
      property('duration', () => this.table.end);
      property('videoWidth', () => this.table.size[0]);
      property('videoHeight', () => this.table.size[1]);
      method('play', () => this.play());
      method('pause', () => this.pause());
      // Only Safari has it, and the players use it for a drag where it exists.
      if (typeof video.fastSeek === 'function') method('fastSeek', (value) => this.seek(Number(value) || 0));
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

    // Called with the file before the element gets its source: a Blob, or
    // anything with its size and slice() and a url. It can name the kind of
    // decoder that is to be preferred.
    async attach(blob) {
      this.detach();
      const { attachment } = this;
      try {
        const table = await readFrameTable(blob);
        let { supported } = await VideoDecoder.isConfigSupported(table.config);
        if (blob.hardwareAcceleration) {
          const wished = { ...table.config, hardwareAcceleration: blob.hardwareAcceleration };
          if ((await VideoDecoder.isConfigSupported(wished)).supported) { supported = true; table.config = wished; }
        }
        if (this.attachment !== attachment) return;
        if (!supported) throw new Error(`no decoder for ${table.config.codec}`);
        if (!(table.size[0] > 0 && table.size[1] > 0)) throw new Error('no picture size');
        this.start(blob, table);
      } catch (error) {
        // The browser's own player shows this file, or reports what is wrong.
        if (this.attachment === attachment) this.video.directVideoProblem = error?.message || String(error);
      }
    }

    // Makes the element an ordinary one again.
    detach() {
      this.attachment = (this.attachment || 0) + 1;
      this.video.directVideoProblem = '';
      if (!this.active) return;
      this.settle?.reject(new DOMException('The video was replaced', 'AbortError'));
      this.leave();
      for (const id of this.callbacks.keys()) this.requestNative?.(id);
    }

    leave() {
      this.sleep();
      clearTimeout(this.resting);
      cancelAnimationFrame(this.ticking);
      this.active = false;
      this.video.directVideo = false;
      this.observer?.disconnect();
      this.canvas?.remove();
      this.canvas = null;
      this.settle = null;
      this.video.style.aspectRatio = '';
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
        near: true, // on or close to the screen
        movedAt: -Infinity,
        soughtAt: -Infinity,
        speed: 0, // of the finger, in frames per millisecond
        direction: 1,
        held: new Map(), // decoded frames waiting for their moment
        previews: new Map(), // small pictures around the finger
        filled: new Set(), // groups whose previews are complete
        glanced: new Set(), // groups whose first picture was asked for by itself
        strained: false, // the decoder cannot keep up with this speed
        steps: new Set(), // the moments of fast playback that have a preview
        asked: new Set(), // those on their way out of the decoder
        generation: 0, // of the previews; copies for an earlier one are dropped
        stoppedAt: -Infinity,
        copying: 0,
        filling: -1,
        failures: 0,
        misses: 0,
        reached: -1, // the last frame that came out since decoding (re)started
        next: null, // the next sample to decode; null: start at a whole picture
        begun: -1, // the whole picture where decoding began
        decoder: null,
        pumping: false,
      });
      const longest = Math.max(...table.groups.map((group) => group.length));
      const sides = this.video.closest(PLAYER)?.querySelectorAll('video').length || 1;
      this.sides = sides;
      this.budget = Math.min(MOST_PREVIEW_BYTES, PREVIEW_BYTES / sides);
      this.stride = Math.max(IS_SMALL && sides > 1 ? 2 : 1, Math.floor(table.frames.length / PLACES));
      this.dragPictures = Math.max(2.3 * Math.ceil(longest / this.stride), Math.min(60, table.groups.length));
      this.sizePreviews(this.dragPictures);
      for (const entry of this.callbacks.values()) this.cancelNative?.(entry);
      this.active = true;
      this.video.directVideo = true;
      this.video.style.aspectRatio = table.size.join('/');
      if (typeof IntersectionObserver === 'function') {
        this.observer = new IntersectionObserver((entries) => {
          this.near = entries[entries.length - 1].isIntersecting;
          if (this.near) this.run();
          else this.restLater();
        }, { rootMargin: '100% 0px' });
        // Both sides of a comparison belong together.
        this.observer.observe(this.video.closest(PLAYER) || this.video);
      }
      this.emit('loadedmetadata', 'loadeddata', 'canplay');
    }

    isIdle() { return this.active && this.paused && !this.pumping && this.job() === null; }

    // Gives the memory back once the reader has moved on or stopped for a while.
    restLater() {
      clearTimeout(this.resting);
      this.resting = setTimeout(() => {
        if (!this.isIdle()) return;
        this.sleep();
        const { canvas } = this;
        const shrink = canvas ? SMALL_SIDE / Math.max(canvas.width, canvas.height) : 1;
        if (this.near || shrink >= 1) return;
        const small = document.createElement('canvas');
        small.width = Math.round(canvas.width * shrink);
        small.height = Math.round(canvas.height * shrink);
        small.getContext('2d', { alpha: false }).drawImage(canvas, 0, 0, small.width, small.height);
        canvas.width = small.width;
        canvas.height = small.height;
        this.context.drawImage(small, 0, 0);
        this.sharp = false;
      }, this.near ? IDLE_AFTER : 500);
    }

    // As large as the memory allows for that many.
    sizePreviews(pictures) {
      const { codedWidth, codedHeight } = this.table.config;
      const shrink = Math.min(1, Math.sqrt(this.budget / 4 / pictures / (codedWidth * codedHeight)));
      this.previewSize = [codedWidth, codedHeight].map((side) => Math.max(2, Math.round(side * shrink)));
      this.previewLimit = Math.max(8, Math.floor(this.budget / 4 / (this.previewSize[0] * this.previewSize[1])));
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
        // A loop on its way back to the start is not a finger that drags.
        if (at - this.stoppedAt > BRIEF_STOP) this.relax();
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
      this.relax();
      this.prepare();
      this.emit('ratechange');
      this.run();
    }

    play() {
      if (!this.paused) return this.started;
      if (this.ended) this.seek(0);
      this.paused = false;
      this.ended = false;
      this.prepare();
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
      this.stoppedAt = now();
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
        video.after(this.canvas);
      }
      const { canvas, context } = this;
      const shrink = Math.min(1, LONGEST_SIDE / Math.max(...table.size));
      const [fullWidth, fullHeight] = table.size.map((side) => Math.round(side * shrink));
      if (canvas.width !== fullWidth || canvas.height !== fullHeight) {
        canvas.width = fullWidth;
        canvas.height = fullHeight;
      }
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

    // Fast playback passes several frames per picture; one of them is enough.
    stepAt(frame) {
      const perSecond = this.strained ? this.perSecond : PICTURES_PER_SECOND;
      return Math.floor(this.table.frames[frame].time * perSecond / this.rate + 0.001);
    }

    isBetweenSteps(frame) {
      const previous = Math.max(this.drawn, ...this.held.keys());
      return previous >= 0 && frame < this.table.frames.length - 1 && this.stepAt(frame) === this.stepAt(previous);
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
      let remembered = -1;
      if (this.strained) for (const frame of this.previews.keys()) if (frame <= due && frame > remembered) remembered = frame;
      if (Math.max(latest, remembered) > this.drawn) {
        if (latest >= remembered) this.draw(this.held.get(latest), latest, true);
        else this.draw(this.previews.get(remembered), remembered, false);
        this.release((frame) => frame <= this.drawn);
        this.run();
        this.video.dispatchEvent(new Event('timeupdate'));
      }
      if (this.active && this.clock && time >= this.table.end) this.finish();
    }

    // Ready when the current picture and its successor are there.
    isPrimed() {
      if (this.seeking) return false;
      const { target } = this;
      if (this.drawn !== target) return false;
      return target + 1 >= this.table.frames.length || this.held.has(target + 1) || this.remembersFrom(target);
    }

    remembersFrom(target) {
      return this.strained && [...this.previews.keys()]
        .some((frame) => frame > target && this.stepAt(frame) <= this.stepAt(target) + 2);
    }

    // Two compared videos start their clocks at the same instant.
    startTogether() {
      const block = this.video.closest(PLAYER);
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

    // Who may take a decoder from whom: only the video the reader is using now
    // from one left earlier. Equals wait for each other. If they did not, each
    // would undo the other's work and start over, without end.
    claim() { return !this.paused ? Infinity : this.dragging() ? this.movedAt : -Infinity; }

    // Decoders and previews need much memory, so only a few players have them.
    // Answers whether this one has its decoder; if not, its turn is still to come.
    open() {
      const others = awake.filter((player) => player !== this);
      const claim = this.claim();
      // The finger comes first: preparing the other videos can wait until it rests.
      const block = this.video.closest(PLAYER);
      if (claim === -Infinity && players.some((player) => player.dragging(300) && !block?.contains(player.video))) return false;
      while (others.length >= AWAKE_LIMIT) {
        const least = others.reduce((a, b) => (b.job() === null || (a.job() !== null && b.claim() < a.claim()) ? b : a));
        if (least.job() !== null && least.claim() >= claim) {
          if (this.paused) return false;
          break;
        }
        others.splice(others.indexOf(least), 1);
        least.sleep();
      }
      awake.push(this);
      const decoder = new VideoDecoder({
        output: (picture) => { if (this.decoder === decoder) this.receive(picture); else picture.close(); },
        error: (error) => { if (this.decoder === decoder) this.fail(error); },
      });
      // Without optimizeForLatency: it costs a quarter to half of the speed.
      decoder.configure(this.table.config);
      decoder.ondequeue = () => this.wake?.();
      this.decoder = decoder;
      this.expected = new Set();
      this.next = null;
      return true;
    }

    sleep() {
      const at = awake.indexOf(this);
      if (at >= 0) awake.splice(at, 1);
      const { decoder } = this;
      this.decoder = null;
      this.next = null;
      this.loaded = null;
      this.loadedGroup = -1;
      if (decoder && decoder.state !== 'closed') decoder.close();
      this.release();
      this.relax();
      this.forgetPreviews();
      this.wake?.();
    }

    // Browsers may take an idle decoder away, so try again before giving up.
    fail(error) {
      this.sleep();
      this.failures += 1;
      if (this.failures < 3) { this.run(); return; }
      const { blob, video, position, paused } = this;
      const time = this.clock ? this.time() : position;
      const { rate, settle } = this;
      this.leave();
      video.directVideoProblem = error?.message || String(error);
      video.addEventListener('loadedmetadata', () => {
        for (const id of this.callbacks.keys()) this.requestNative?.(id);
        video.playbackRate = Math.min(16, Math.max(0.0625, rate));
        video.currentTime = time;
        if (!paused) video.play().then(settle?.resolve, settle?.reject);
      }, { once: true });
      video.src = blob.url || URL.createObjectURL(blob);
    }

    receive(picture) {
      const sample = this.byTimestamp.get(picture.timestamp);
      const frame = sample ? sample.frame : -1;
      this.failures = 0;
      this.reached = Math.max(this.reached, frame);
      this.expected.delete(sample);
      this.wake?.();
      if (frame < 0) { picture.close(); return; }
      if (this.strained) this.remember(frame, picture);
      if (!this.paused) {
        if (this.seeking && frame === this.target) {
          this.draw(picture, frame, true);
          picture.close();
          this.showTarget();
        } else if (this.strained && this.clock) {
          const isSoon = this.table.frames[frame].time < this.clockTime() + 0.12 * this.rate;
          if (frame > this.drawn && isSoon) this.hold(frame, picture);
          else picture.close();
        } else if (this.clock ? frame > this.drawn && !this.isBetweenSteps(frame) : frame > this.target && frame <= this.target + 8) this.hold(frame, picture);
        else picture.close();
        return;
      }
      if (frame === this.target && !(this.drawn === frame && this.sharp)) {
        this.draw(picture, frame, true);
        this.showTarget();
        if (this.dragging() && !this.strained) void this.preview(frame, picture);
        else picture.close();
      } else if (this.dragging() && !this.strained) {
        if (this.isFirst(frame) && Math.abs(frame - this.target) < Math.abs(this.drawn - this.target)) this.draw(picture, frame, false);
        void this.preview(frame, picture);
      } else if (frame > this.target && frame <= this.target + 6) this.hold(frame, picture);
      else picture.close();
    }

    // ----- faster than the decoder ------------------------------------------

    // The decoder cannot do every frame in time. So it does each part of the
    // video once, in the order in which that helps most, and small pictures of
    // it are kept: one for each moment that fast playback shows.

    remember(frame, picture) {
      const step = this.stepAt(frame);
      this.asked.delete(step);
      if (this.steps.has(step)) return;
      this.steps.add(step);
      const { generation } = this;
      void this.copy(frame, picture.clone()).then((kept) => { if (!kept && this.generation === generation) this.steps.delete(step); });
    }

    demand() {
      const { config, frames, end } = this.table;
      return config.codedWidth * config.codedHeight * frames.length / end * this.rate * this.sides;
    }

    prepare() { if (this.demand() >= tooMuch) this.strain(); }

    strain() {
      if (this.strained || this.framesPerPicture() < 1.5) return;
      tooMuch = Math.min(tooMuch, this.demand());
      const pictures = this.table.end / this.rate * PICTURES_PER_SECOND * 1.05 + 2;
      const perSecond = PICTURES_PER_SECOND * Math.min(1, this.budget / 4 / SMALLEST_PREVIEW / pictures);
      if (perSecond < 8) return;
      this.strained = true;
      this.perSecond = perSecond;
      this.forgetPreviews();
      this.sizePreviews(pictures * perSecond / PICTURES_PER_SECOND);
    }

    isMissing(frame) {
      const step = this.stepAt(frame);
      return !this.steps.has(step) && !this.asked.has(step);
    }

    // What to decode next for that, or null when every moment has its picture.
    gap() {
      const { frames, groups, samples } = this.table;
      const lacks = (group, from = 0) => groups[group].some(
        ({ position, frame, leads }) => position >= from && frame >= 0 && !leads && this.isMissing(frame),
      );
      const time = this.clockTime();
      const here = frames[this.frameAt(time)].sample.group;
      if (!this.clock && lacks(here)) return { group: here };
      // From here on and round again, as playback does.
      const order = groups.map((_, i) => (here + i) % groups.length);
      // A picture of every part first, so that there is something to show up to the end.
      const bare = order.find((group) => groups[group][0].frame >= 0 && this.isMissing(groups[group][0].frame));
      if (bare !== undefined) return { frame: groups[bare][0].frame, alone: true };
      const current = this.next === null ? undefined : samples[this.next]?.group;
      if (current !== undefined && lacks(current, this.next)) return { group: current };
      const lacking = order.filter((group) => lacks(group));
      if (lacking.length === 0) return null;
      const soon = time + (this.clock ? 0.03 * this.rate : 0);
      return { group: lacking.find((group) => group >= here && frames[groups[group][0].frame]?.time >= soon) ?? lacking[0] };
    }

    relax() {
      if (!this.strained) return;
      this.strained = false;
      this.forgetPreviews();
      this.sizePreviews(this.dragPictures);
    }

    forgetPreviews() {
      this.previews.forEach((picture) => picture.close());
      this.previews.clear();
      this.filled.clear();
      this.glanced.clear();
      this.steps.clear();
      this.asked.clear();
      this.generation += 1;
    }

    hold(frame, picture) {
      this.held.get(frame)?.close();
      this.held.set(frame, picture);
    }

    isHurried() { return this.speed > 0.15 && now() - this.movedAt < 120; }

    isFirst(frame) { return this.table.groups[this.table.frames[frame].sample.group][0].frame === frame; }

    // A finger far from the picture on screen comes past whole groups. Decoding one
    // takes longer than that, but its first picture can be had by itself.
    glance(group) {
      const { groups } = this.table;
      const sample = groups[group]?.[0];
      if (!sample || sample.frame < 0 || this.filled.has(group) || this.previews.has(sample.frame)) return null;
      if (this.expected?.has(sample)) return { flush: true }; // it keeps pictures until told
      return this.glanced.has(group) ? null : { frame: sample.frame, alone: true, glance: group };
    }

    // Ahead of a fast finger, a few pictures on the way are enough.
    isWorthKeeping(frame) {
      if (this.previews.has(frame)) return false;
      if (this.isFirst(frame)) return true;
      if (frame % this.stride !== 0) return false;
      const distance = Math.abs(frame - this.target) / this.stride;
      const isBehind = this.direction > 0 && frame < this.target;
      if (distance <= 3 || !(isBehind || this.isHurried())) return true;
      return frame % ((distance > 12 ? 6 : 3) * this.stride) === 0;
    }

    async preview(frame, picture) {
      if (!this.isWorthKeeping(frame)) picture.close();
      else if (await this.copy(frame, picture) && this.paused && this.drawn !== this.target) this.showTarget();
    }

    async copy(frame, picture) {
      const { generation } = this;
      this.copying += 1;
      try {
        const [resizeWidth, resizeHeight] = this.previewSize;
        const copy = await createImageBitmap(picture, { resizeWidth, resizeHeight, resizeQuality: 'low' })
          .catch(() => this.drawnCopy(picture, resizeWidth, resizeHeight));
        if (this.generation !== generation) { copy.close(); return false; }
        this.previews.get(frame)?.close();
        this.previews.set(frame, copy);
        this.trimPreviews();
        return true;
      } catch {
        // One preview fewer; the picture itself is decoded again when needed.
        return false;
      } finally {
        picture.close();
        this.copying -= 1;
        this.wake?.();
      }
    }

    // Some graphics drivers show a decoded picture but refuse to copy it.
    drawnCopy(picture, width, height) {
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext('2d', { alpha: false, willReadFrequently: true }).drawImage(picture, 0, 0, width, height);
      return canvas.transferToImageBitmap();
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
        this.steps.delete(this.stepAt(farthest));
        this.filled.delete(this.table.frames[farthest].sample.group);
        if (this.isFirst(farthest)) this.glanced.delete(this.table.frames[farthest].sample.group);
      }
    }

    // What to decode next: { frame } to reach one, { group } to look around,
    // { wait } when there is enough for now, null when there is nothing to do.
    job() {
      const { frames, groups } = this.table;
      if (!this.paused) {
        if (this.seeking) return { frame: this.target };
        if (this.strained) return this.gap() || { wait: true };
        if (!this.clock) {
          // Start with an unbroken run of pictures.
          let missing = this.target + 1;
          while (this.held.has(missing)) missing += 1;
          return missing >= frames.length || missing > this.target + 3 ? { wait: true } : { frame: missing };
        }
        if (this.held.size >= 4) return { wait: true };
        const following = Math.max(this.drawn, this.reached, ...this.held.keys()) + 1;
        if (following >= frames.length) return { wait: true };
        return { frame: this.catchUp(following) };
      }
      // Off the screen, a picture need not be sharp.
      if (!this.near && !this.seeking) return null;
      const { group } = frames[this.target].sample;
      const arrived = this.drawn === this.target && this.sharp;
      // The time before playing is used to get ready for it.
      if (arrived && !this.dragging()) this.prepare();
      if (this.strained) {
        // A loop stops only for a moment: too short for a sharp picture.
        const isBrief = this.drawn === this.target && now() - this.stoppedAt < BRIEF_STOP;
        if (!arrived && !isBrief) return { frame: this.target };
        return this.gap() || (arrived ? null : { wait: true });
      }
      if (!this.dragging()) return arrived ? null : { frame: this.target };
      // The right picture in preview quality can wait a little for its full one.
      const resting = now() - this.movedAt > (this.drawn === this.target ? 350 : 120);
      if (resting && !arrived) return { frame: this.target };
      if (this.isHurried() && groups[group].length < this.speed * GLIMPSE) {
        return (Math.abs(this.drawn - this.target) > FAR && this.glance(group))
          || this.glance(group + this.direction) || this.glance(group + 2 * this.direction) || { wait: true };
      }
      for (const candidate of [group, group + this.direction]) {
        if (groups[candidate] && !this.filled.has(candidate)) return { group: candidate };
      }
      return { wait: true };
    }

    framesPerPicture() {
      return this.rate * this.table.frames.length / this.table.end / PICTURES_PER_SECOND;
    }

    // Too slow for this speed: leave out the rest of a group and be in time for
    // the next one, rather than fall further behind and then leap.
    catchUp(following) {
      const { frames, groups } = this.table;
      const time = this.clockTime();
      if (following >= this.frameAt(time) - this.framesPerPicture()) return following;
      const from = this.frameAt(time + 0.03 * this.rate);
      for (let g = frames[following].sample.group + 1; g < groups.length; g += 1) {
        const first = groups[g][0].frame;
        if (first >= from && frames[first].time > time + 0.16 * this.rate) return following;
        if (first >= from) { this.strain(); return first; }
      }
      return following;
    }

    // Fast playback needs many frames under way, or the decoder is never busy.
    queueLimit() {
      return this.clock ? Math.min(16, 4 + Math.floor(this.framesPerPicture()) * 2) : 4;
    }

    // Whether decoding on from here gets to that frame.
    isAhead(sample) {
      return this.expected.has(sample) || (this.next !== null && sample.position >= this.next
        && !(sample.leads && this.begun === this.table.groups[sample.group][0].position)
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
      this.asked.clear();
      if (this.misses >= 3) { this.failures = 3; throw new Error('pictures are missing'); }
    }

    run() {
      if (this.pumping || !this.active) { this.wake?.(); return; }
      this.pumping = true;
      void this.pump().catch((error) => { if (this.active) { this.failAfterPump = true; this.reason = error; } }).finally(() => {
        this.pumping = false;
        if (this.active) this.restLater();
        if (this.failAfterPump) { this.failAfterPump = false; this.fail(this.reason); }
        // Asked for after its last look at the work, while it still counted as busy.
        else if (this.active && this.job() !== null) this.run();
      });
    }

    async pump() {
      const { samples, groups } = this.table;
      for (;;) {
        const job = this.active ? this.job() : null;
        if (!job) return;
        if (!this.decoder && !this.open()) {
          await new Promise((resolve) => { this.wake = resolve; setTimeout(resolve, 30); });
          continue;
        }
        const { decoder } = this;
        if (job.flush || (job.wait && this.strained && this.asked.size > 0 && this.next !== null)) {
          await this.finishDecoding(); // it keeps the last pictures until told
          continue;
        }
        const busy = decoder.decodeQueueSize >= this.queueLimit() || this.copying > COPIES_AT_ONCE;
        if (job.wait || busy) {
          await new Promise((resolve) => { this.wake = resolve; setTimeout(resolve, 12); });
          continue;
        }
        try {
          const goal = job.frame === undefined ? null : this.table.frames[job.frame].sample;
          const group = goal ? goal.group - (goal.leads ? 1 : 0) : job.group;
          const isGoalAhead = () => (job.alone ? this.next === goal.position : this.isAhead(goal));
          const onTheWay = goal
            ? isGoalAhead()
            : this.next !== null && samples[this.next]?.group === group;
          if (!onTheWay) {
            // Running on into a later H.264 group needs no pause: it starts afresh.
            // So does any whole picture when nothing that builds on it is decoded.
            const startsAfresh = (job.alone && job.glance === undefined) || ((this.clock || this.strained || job.alone) && this.table.config.codec.startsWith('avc1'));
            const runsOn = this.next !== null && startsAfresh && groups[group][0].position > this.next;
            if (this.next !== null && !runsOn) await this.finishDecoding();
            if (this.decoder !== decoder) continue;
            if (!runsOn) this.release();
            this.next = groups[group][0].position;
            this.begun = this.next;
            this.reached = -1;
            continue; // the wish may have changed meanwhile
          }
          if (this.next >= samples.length) { await this.finishDecoding(); continue; }
          const sample = samples[this.next];
          if (sample.leads && this.begun === groups[sample.group][0].position) { this.next += 1; continue; }
          if (this.loadedGroup !== sample.group && !(job.glance !== undefined && this.loaded && this.loadedFrom === sample.at)) {
            const members = job.glance === undefined ? groups[sample.group] : [sample];
            const from = Math.min(...members.map(({ at }) => at));
            const bytes = await this.blob.slice(from, Math.max(...members.map(({ at, size }) => at + size))).arrayBuffer();
            if (this.decoder !== decoder) continue;
            Object.assign(this, { loadedGroup: job.glance === undefined ? sample.group : -1, loadedFrom: from, loaded: new Uint8Array(bytes) });
            continue;
          }
          const at = sample.at - this.loadedFrom;
          this.expected.add(sample);
          if (this.strained && sample.frame >= 0) this.asked.add(this.stepAt(sample.frame));
          decoder.decode(new EncodedVideoChunk({
            type: sample.key ? 'key' : 'delta',
            timestamp: sample.position * 1000,
            data: this.loaded.subarray(at, at + sample.size),
          }));
          this.next += 1;
          if (job.glance !== undefined) { this.glanced.add(job.glance); continue; }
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
    // The generator replaces its elements while it runs.
    for (let i = players.length - 1; i >= 0; i -= 1) {
      if (!players[i].video.isConnected) players.splice(i, 1)[0].detach();
    }
    videos.filter((video) => !video.attachDirectVideo).forEach((video) => {
      const player = new DirectVideo(video);
      players.push(player);
      video.attachDirectVideo = (blob) => player.attach(blob);
      video.detachDirectVideo = () => player.detach();
    });
  }
  return { readFrameTable, takeOver };
}

// Must run before the player script, which listens to the elements at once.
function renderDirectVideoScript(selector) {
  return `(${directVideoFactory})().takeOver([...document.querySelectorAll('${selector}')]);`;
}

if (typeof module === 'object') module.exports = Object.freeze({ directVideoFactory, renderDirectVideoScript });
else window.pitchingDirectVideo = directVideoFactory();
