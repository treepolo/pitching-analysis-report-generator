'use strict';

// What the program adds around the reports' player: opening files, sound, jumps,
// a part to repeat, the picture settings, full screen and the keys for them.
(() => {
  const { player, playerTone, pitchingMediaFile } = window;
  const $ = (selector, within = document) => within.querySelector(selector);
  const JUMP = 5; // seconds as they are watched, so more of the video when it runs faster
  const HIDE_AFTER = 2500;
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  // ----- opening files ------------------------------------------------------

  document.addEventListener('dragover', (event) => event.preventDefault());
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    void player.drop(event.dataTransfer.files);
  });
  const isTyping = (target) => Boolean(target?.matches?.('input:not([type=range]):not([type=checkbox])'));
  const block = $('[data-native-frame-player-block]');
  if (!block) {
    document.addEventListener('click', ({ target }) => { if (target.closest('[data-do=open]')) void player.choose(); });
    document.addEventListener('keydown', (event) => { if (event.ctrlKey && event.code === 'KeyO') void player.choose(); });
    return;
  }

  const sides = [...block.querySelectorAll('[data-native-frame-player]')];
  const videos = sides.map((side) => $('video', side));
  const [video] = videos; // the one that is heard, and whose time is shown
  const isComparison = sides.length > 1;
  const controls = $('.ctl', block);
  const toggle = $('[data-frame-action=toggle]', controls);
  const timeline = $('[data-frame-timeline]', controls);
  const actions = () => block.__nativeFramePlayerActions;
  const isPlaying = () => toggle.getAttribute('aria-pressed') === 'true';
  const clockOf = (i) => sides[i].__nativeFramePlayerActions.clock();
  // A moment is told by the video with more pictures: one of the other's lasts longer.
  const lead = () => (isComparison && clockOf(1).fps > clockOf(0).fps ? 1 : 0);
  const seekLead = (frame) => (isComparison ? actions().seekSideFrame(lead(), frame) : sides[0].__nativeFramePlayerActions.seek(frame));
  const leadFrame = () => (isComparison ? sides[lead()].__nativeFramePlayerActions.visibleFrame() : sides[0].__nativeFramePlayerActions.currentFrame());
  block.dataset.frameSelected = 'true'; // for the player's own keys
  const memory = window.playerMemory.createMemory(localStorage, document.body.dataset.ids.split(' '));
  const known = memory.load();

  // ----- more controls ------------------------------------------------------

  const icon = (path) => `<svg viewBox="0 0 18 18" aria-hidden="true"><path d="${path}"/></svg>`;
  const button = (name, title, content) => `<button type="button" data-do="${name}" title="${title}" aria-label="${title}">${content}</button>`;
  const total = $('[data-frame-total]', controls);
  total.insertAdjacentHTML('beforebegin', '<output id="time"></output>');
  $('.sub', controls).insertAdjacentHTML('beforeend', `
    <span class="set">${button('from', '從目前畫面開始重播（[）', '起點')}${button('to', '重播到目前畫面（]）', '終點')}${button('whole', '取消區段，重播整支', '整支')}</span>
    <span class="set">${button('back', '往回 N 幀（A）', '−')}<input id="step" type="number" min="1" max="10000" step="1" aria-label="一次走幾幀">幀${button('ahead', '往前 N 幀（D）', '＋')}</span>
    <span class="set last">${button('mute', '靜音（M）', icon('M2 6h3l5-4v14l-5-4H2zM12.5 5.5a5 5 0 0 1 0 7'))}<input id="volume" type="range" min="0" max="100" step="1" aria-label="音量"></span>
    <span class="set">${button('tone', '畫面調整', '畫面調整')}${isComparison ? button('alone', '只看左邊這支', '結束比較') : button('beside', '和另一支影片一起看', '比較')}${button('open', '開啟影片（Ctrl+O）', '開啟')}${button('keys', '快捷鍵', '？')}${button('full', '全螢幕（F）', icon('M2 7V2h5v2H4v3zM11 2h5v5h-2V4h-3zM16 11v5h-5v-2h3v-3zM7 16H2v-5h2v3h3z'))}</span>`);

  let noteTimer = 0;
  function note(text, lasting = false) {
    const box = $('#note');
    clearTimeout(noteTimer);
    box.textContent = text;
    box.hidden = false;
    if (!lasting) noteTimer = setTimeout(() => { box.hidden = true; }, 900);
  }

  // ----- moving -------------------------------------------------------------

  // The reports' player stops for every move. Here it plays on after a jump.
  let resuming = false;
  const settled = () => new Promise((resolve) => {
    const look = () => {
      if (toggle.disabled || videos.some((each) => each.seeking)) requestAnimationFrame(look);
      else resolve();
    };
    requestAnimationFrame(look);
  });
  async function resume() {
    if (resuming) return;
    resuming = true;
    await settled();
    resuming = false;
    if (!isPlaying()) actions().toggle();
  }

  const rateInput = $('[data-frame-rate-input]', controls);
  function jump(watched) {
    if (toggle.disabled && !video.seeking) return;
    note(watched > 0 ? `前進 ${watched} 秒` : `後退 ${-watched} 秒`);
    const seconds = watched * (Number(rateInput.value) || 1);
    const wasPlaying = isPlaying() || resuming;
    if (wasPlaying) placeSound(video.currentTime + seconds);
    if (isComparison) {
      const frames = Math.round(Math.abs(seconds) * Math.max(clockOf(0).fps, clockOf(1).fps));
      actions().step(Math.sign(seconds) * Math.max(1, frames));
      if (wasPlaying) void resume();
      return;
    }
    const side = sides[0].__nativeFramePlayerActions;
    const { startSeek, endSeek } = clockOf(0).segmentBounds(side.segment);
    const time = clamp(video.currentTime + seconds, startSeek, endSeek);
    if (wasPlaying && !side.runtime.manual) video.currentTime = time;
    else {
      void side.seek(clockOf(0).indexAt(time));
      if (wasPlaying) void resume();
    }
  }

  const step = $('#step');
  step.value = String(known.step ?? 1);
  step.addEventListener('change', () => {
    step.value = String(clamp(Math.round(Number(step.value)) || 1, 1, 10000));
  });
  const walk = (direction) => actions().step(direction * (Math.round(Number(step.value)) || 1));

  // ----- repeating a part ---------------------------------------------------

  // For one video in its own frames, for two in the steps they share.
  const part = { in: 0, out: 0, ...known.part };
  function showPart() {
    const mark = (name, isSet, title) => { $(`[data-do=${name}]`).classList.toggle('on', isSet); $(`[data-do=${name}]`).title = title; };
    mark('from', part.in > 0, part.in > 0 ? `從第 ${part.in + 1} 幀開始重播` : '從目前畫面開始重播（[）');
    mark('to', part.out > 0, part.out > 0 ? `重播到第 ${part.out + 1} 幀` : '重播到目前畫面（]）');
    $('[data-do=whole]').disabled = part.in === 0 && part.out === 0;
  }
  function applyPart() {
    if (isComparison) {
      block.dataset.commonSegmentIn = String(part.in);
      block.dataset.commonSegmentOut = String(part.out);
    } else Object.assign(sides[0].__nativeFramePlayerActions.segment, part);
  }
  function setPart(edge) {
    if (toggle.disabled) return;
    const side = sides[0].__nativeFramePlayerActions;
    const here = isComparison ? part.in + Number(timeline.value) : side.currentFrame();
    if (edge === 'from') { part.in = here; if (part.out > 0 && part.out <= here) part.out = 0; }
    else if (edge === 'to' && here > part.in) part.out = here;
    else if (edge === 'to') { note('終點要在起點後面'); return; }
    else { part.in = 0; part.out = 0; }
    if (isComparison) {
      const wasPlaying = isPlaying();
      const frame = leadFrame();
      applyPart();
      void seekLead(frame);
      if (wasPlaying) void resume();
    } else applyPart();
    if (edge !== 'whole' && !$('[data-frame-loop]', controls).checked) $('[data-frame-loop]', controls).click();
    note(edge === 'from' ? '設為起點' : edge === 'to' ? '設為終點' : '重播整支');
    showPart();
  }
  applyPart();
  showPart();

  const loop = $('[data-frame-loop]', controls);
  if (known.loop === false) {
    loop.checked = false; // a click does nothing while the video is loading
    loop.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // ----- two videos ---------------------------------------------------------

  if (isComparison) {
    if (known.sync) [block.dataset.syncLeftFrame, block.dataset.syncRightFrame] = known.sync.map(String);
    sides.forEach((side, i) => {
      const name = $('h3', side);
      name.insertAdjacentHTML('beforeend', `<span class="shift">對齊 ${button('earlier', '這支退一幀（按住 Shift 退 10 幀）', '◀')}${button('later', '這支進一幀（按住 Shift 進 10 幀）', '▶')}</span>`);
      name.addEventListener('click', async (event) => {
        const move = event.target.closest('[data-do]')?.dataset.do;
        if (!move || toggle.disabled) return;
        const frames = sides.map((each) => each.__nativeFramePlayerActions.visibleFrame());
        frames[i] = clamp(frames[i] + (move === 'later' ? 1 : -1) * (event.shiftKey ? 10 : 1), 0, clockOf(i).count - 1);
        // The part was counted from the old alignment.
        if (part.in > 0 || part.out > 0) setPart('whole');
        actions().stop();
        [block.dataset.syncLeftFrame, block.dataset.syncRightFrame] = frames.map(String);
        await seekLead(frames[lead()]);
      });
    });
  }

  // ----- sound --------------------------------------------------------------

  // The device's decoder gives pictures only, so the sound comes from an element
  // of its own that follows the video's clock.
  let sound = null;
  const volume = $('#volume');
  let isMuted = known.muted === true;
  volume.value = String(known.volume ?? 80);
  function showVolume() {
    const level = isMuted ? 0 : (Number(volume.value) / 100) ** 2; // as the ear hears it
    videos.forEach((each, i) => { each.volume = i === 0 && !sound ? level : 0; });
    if (sound) sound.volume = level;
    volume.style.setProperty('--p', `${isMuted ? 0 : volume.value}%`);
    $('[data-do=mute]').classList.toggle('off', isMuted || volume.value === '0');
  }
  const setVolume = (value) => { volume.value = String(clamp(value, 0, 100)); isMuted = false; showVolume(); note(`音量 ${volume.value}`); };
  const mute = () => { isMuted = !isMuted; showVolume(); note(isMuted ? '靜音' : `音量 ${volume.value}`); };
  volume.addEventListener('input', () => { isMuted = false; showVolume(); });

  // Ready where the picture will go on, so that it starts with it.
  function placeSound(time) {
    if (sound && !sound.seeking && Math.abs(time - sound.currentTime) > 0.02) sound.currentTime = clamp(time, 0, sound.duration || 0);
  }
  function follow() {
    if (!sound) return;
    const { currentTime, playbackRate: rate } = video;
    // Beyond these speeds there is nothing to hear.
    if (video.paused || video.seeking || rate < 0.25 || rate > 4 || currentTime >= sound.duration) {
      if (!sound.paused) sound.pause();
      return;
    }
    const behind = currentTime - sound.currentTime;
    if (sound.paused || Math.abs(behind) > 0.5 * Math.max(1, rate)) placeSound(currentTime);
    if (sound.paused) void sound.play().catch(() => {});
    // The rest is caught up by a slightly different speed; the pitch stays.
    const wanted = rate * (Math.abs(behind) > 0.02 ? 1 + clamp(behind * 2, -0.25, 0.25) : 1);
    if (Math.abs(sound.playbackRate - wanted) > 0.001) sound.playbackRate = wanted;
  }
  function startSound() {
    if (!video.directVideo) return;
    sound = new Audio(video.dataset.source);
    sound.addEventListener('error', () => { sound = null; }); // no sound in this file
    document.body.append(sound);
    for (const name of ['playing', 'pause', 'seeking', 'ratechange']) video.addEventListener(name, follow);
    setInterval(() => {
      if (video.paused && !video.seeking) placeSound(video.currentTime);
      follow();
    }, 100);
  }

  // ----- picture settings ---------------------------------------------------

  const tones = [...document.querySelectorAll('[data-tone]')];
  const neutral = () => tones.every((input) => Number(input.value) === 0);
  const toneValues = () => Object.fromEntries(tones.map((input) => [input.dataset.tone, Number(input.value)]));
  function showTone() {
    const table = playerTone.toneCurve(toneValues()).map((value) => value.toFixed(4)).join(' ');
    document.querySelectorAll('#tone-curve feComponentTransfer > *').forEach((channel) => channel.setAttribute('tableValues', table));
    document.body.classList.toggle('toned', !neutral());
    $('[data-do=tone]').classList.toggle('on', !neutral());
    for (const input of tones) {
      input.previousElementSibling.textContent = `${input.value > 0 ? '+' : ''}${input.value}`;
      input.style.setProperty('--p', `${(input.value - input.min) / (input.max - input.min) * 100}%`);
    }
  }
  for (const input of tones) {
    input.value = String(known.tone?.[input.dataset.tone] ?? 0);
    input.addEventListener('input', showTone);
  }
  showTone();

  // ----- full screen --------------------------------------------------------

  const full = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  let hiding = 0;
  function wake() {
    document.body.classList.remove('idle');
    clearTimeout(hiding);
    hiding = setTimeout(() => {
      const isBusy = !isPlaying() || document.querySelector('.ctl:hover, #window:hover, .panel:not([hidden])') || isTyping(document.activeElement);
      if (document.fullscreenElement && !isBusy) document.body.classList.add('idle');
    }, HIDE_AFTER);
  }
  for (const name of ['pointermove', 'pointerdown', 'keydown', 'fullscreenchange']) document.addEventListener(name, wake);
  controls.addEventListener('pointerleave', wake);
  // Windows' own buttons are not there in full screen.
  document.body.insertAdjacentHTML('beforeend', `<div id="window">${button('minimize', '最小化', icon('M3 9h12v1.2H3z'))}${button('windowed', '回到視窗（Esc）', icon('M3 6h9v9H3zM4.2 7.2v6.6h6.6V7.2zM6 3h9v9h-2v-1.2h.8V4.2H7.2V5H6z'))}${button('close', '關閉', icon('M4 3.2 9 8.2l5-5 .8.8-5 5 5 5-.8.8-5-5-5 5-.8-.8 5-5-5-5z'))}</div>`);
  toggle.addEventListener('click', wake);

  // ----- buttons and keys ---------------------------------------------------

  const flip = (id) => document.querySelectorAll('.panel').forEach((panel) => { panel.hidden = panel.id !== id || !panel.hidden; });
  const deeds = {
    from: () => setPart('from'),
    to: () => setPart('to'),
    whole: () => setPart('whole'),
    back: () => walk(-1),
    ahead: () => walk(1),
    mute,
    tone: () => flip('tone'),
    keys: () => flip('keys'),
    'reset-tone': () => { tones.forEach((input) => { input.value = '0'; }); showTone(); },
    open: () => player.choose(),
    beside: () => player.choose(true),
    alone: () => player.alone(),
    full,
    windowed: full,
    minimize: () => player.minimize(),
    close: () => player.close(),
  };
  document.addEventListener('click', (event) => {
    deeds[event.target.closest('[data-do]')?.dataset.do]?.();
    // Otherwise the space bar would press the last button again.
    if (event.target.closest('button, input[type=checkbox]')) document.activeElement?.blur();
    if (event.target.closest('[data-frame-surface]')) {
      if (document.querySelector('.panel:not([hidden])')) flip('');
      else actions().toggle();
    }
  });
  window.pitchingSliderReset.watchSliderReset(document, '[data-tone], [data-frame-rate]');
  document.addEventListener('dblclick', (event) => { if (event.target.closest('[data-frame-surface]')) void full(); });

  // Finds out why a drag does not follow on this computer, see check.js.
  let isChecking = false;
  async function check() {
    if (isChecking) return;
    isChecking = true;
    note('檢查中，約 20 秒，請先不要動…', true);
    for (const name of ['direct-video', 'check']) {
      await new Promise((resolve, reject) => {
        const script = Object.assign(document.createElement('script'), { src: `/${name}.js`, onload: resolve, onerror: reject });
        document.head.append(script);
      });
    }
    try {
      await player.copy(await window.playerCheck.check(video, timeline, toggle));
      note('檢查完成，結果已經複製，直接貼上就可以。', true);
    } catch (error) {
      note(`檢查沒有完成：${error?.message ?? error}`, true);
    }
    isChecking = false;
  }

  const keys = {
    ArrowLeft: () => jump(-JUMP),
    ArrowRight: () => jump(JUMP),
    ArrowUp: () => setVolume(Number(volume.value) + 5),
    ArrowDown: () => setVolume(Number(volume.value) - 5),
    Comma: () => actions().step(-1),
    Period: () => actions().step(1),
    KeyA: () => walk(-1),
    KeyD: () => walk(1),
    BracketLeft: () => setPart('from'),
    BracketRight: () => setPart('to'),
    KeyM: mute,
    KeyF: full,
    F8: check,
  };
  // Before the player's own keys, of which only the space bar is left: its arrows
  // go by one frame, here that is for the comma and the full stop.
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { flip(''); document.activeElement?.blur(); return; }
    if (event.key === 'Enter' && isTyping(event.target)) { event.target.blur(); return; }
    if (event.ctrlKey && event.code === 'KeyO') { void player.choose(); return; }
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    if (!keys[event.code]) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.shiftKey) return;
    if (event.repeat && ['KeyM', 'KeyF'].includes(event.code)) return;
    keys[event.code]();
  }, true);

  // ----- time ---------------------------------------------------------------

  const written = (seconds) => {
    const whole = Math.floor(Math.max(0, seconds) || 0);
    const [h, m, s] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60].map((n) => String(n).padStart(2, '0'));
    return h === '00' ? `${m}:${s}` : `${h}:${m}:${s}`;
  };
  const time = $('#time');
  (function showTime() {
    const text = `${written(video.currentTime)} / ${written(video.duration)}`;
    if (time.textContent !== text) time.textContent = text;
    requestAnimationFrame(showTime);
  })();

  // ----- start --------------------------------------------------------------

  videos.forEach((each) => each.addEventListener('error', () => {
    if (!each.getAttribute('src')) return;
    $('[data-frame-placeholder]', each.parentElement).hidden = true;
    note('這支影片的格式播不了，請改用其他播放器開啟。', true);
  }));
  void Promise.all(videos.map(async (each) => {
    await each.attachDirectVideo?.(pitchingMediaFile.localMediaFile(each.dataset.source, Number(each.dataset.size)));
    if (!each.directVideo) each.src = each.dataset.source;
  })).then(() => {
    startSound();
    showVolume();
    return settled();
  }).then(async () => {
    if (known.rate) {
      rateInput.value = String(known.rate);
      for (const type of ['input', 'change']) rateInput.dispatchEvent(new Event(type, { bubbles: true }));
    }
    // One that was watched to its end begins again.
    if (known.frame > 0 && known.frame < clockOf(lead()).count - 1) await seekLead(known.frame);
    void resume();
    const remember = () => memory.save({
      tone: toneValues(),
      rate: Number(rateInput.value) || 1,
      loop: loop.checked,
      volume: Number(volume.value),
      muted: isMuted,
      step: Number(step.value) || 1,
      part,
      frame: leadFrame(),
      ...(isComparison ? { sync: [Number(block.dataset.syncLeftFrame), Number(block.dataset.syncRightFrame)] } : {}),
    });
    setInterval(remember, 1000);
    window.addEventListener('pagehide', remember);
  });
})();
