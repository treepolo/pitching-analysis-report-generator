// The three sizes of a video: beside its text (read), larger on a phone (large), and
// the whole screen (full). See videos.css for how each of them looks.
(() => {
  const root = document.documentElement;
  const isPhone = matchMedia('(max-width:820px)');
  const ICONS = {
    larger: 'M8 1h5v5M6 13H1V8M13 1 8.5 5.5M1 13l4.5-4.5',
    full: 'M1 5V1h4M9 1h4v4M13 9v4H9M5 13H1V9',
    less: 'M5 1v4H1M13 5H9V1M9 13V9h4M1 9h4v4',
  };
  const setButton = (button, icon, name, explained = name) => {
    button.innerHTML = `<svg viewBox="0 0 14 14" aria-hidden="true"><path d="${ICONS[icon]}"/></svg><span>${name}</span>`;
    button.setAttribute('aria-label', explained);
  };
  const addButton = (parent, name) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = name;
    parent.append(button);
    return button;
  };
  let leaveFull = null; // of the video on the whole screen

  document.querySelectorAll('.pair>.report-video').forEach((figure) => {
    const pair = figure.parentElement;
    const video = figure.querySelector('video');
    const isTwo = figure.classList.contains('two');
    const controls = [...figure.querySelectorAll('.ctl')].pop();
    let ratio = 16 / 9;

    const measure = () => {
      const [width, height] = video.style.aspectRatio.split('/').map(Number);
      const measured = width && height ? width / height : video.videoWidth / video.videoHeight;
      if (!(measured > 0)) return;
      ratio = measured;
      const wide = isTwo && !figure.classList.contains('stacked') ? ratio * 2 : ratio;
      pair.style.setProperty('--ar', ratio);
      pair.style.setProperty('--all', wide);
      pair.classList.toggle('wide', wide >= 1);
      figure.classList.toggle('upright', ratio < 1);
    };
    for (const type of ['loadedmetadata', 'loadeddata', 'canplay']) video.addEventListener(type, measure);
    measure();

    // WebKit can lose sight of a picture that changes its size, until it is drawn on again.
    const redraw = () => figure.querySelectorAll('[data-direct-picture]').forEach((canvas) => {
      const context = canvas.getContext('2d');
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.drawImage(canvas, 0, 0);
      context.restore();
    });
    new ResizeObserver(() => {
      requestAnimationFrame(redraw);
      setTimeout(redraw, 120);
    }).observe(video.parentElement);

    const sizes = document.createElement('div');
    sizes.className = 'size';
    const larger = addButton(sizes, 'larger');
    const full = addButton(sizes, 'fill');
    controls.append(sizes);
    const show = (view) => {
      figure.dataset.view = view;
      setButton(larger, view === 'large' ? 'less' : 'larger', view === 'large' ? '縮小' : '放大');
      setButton(full, ...(view === 'full' ? ['less', '離開', '離開全螢幕'] : ['full', '全螢幕']));
      // The marks of an open tutorial follow this.
      dispatchEvent(new Event('resize'));
    };
    larger.addEventListener('click', () => {
      show(figure.dataset.view === 'large' ? 'read' : 'large');
      // Right below the bar, where all of it is on the screen.
      scrollBy({ top: figure.getBoundingClientRect().top - document.querySelector('.bar').offsetHeight, behavior: 'instant' });
    });

    // The small player of a phone has no room for the speed, until it is asked for.
    const speed = addButton(figure, 'speed');
    const rate = controls.querySelector('[data-frame-rate-input]');
    const showSpeed = () => { speed.textContent = `速度 ${Number(Number(rate.value).toFixed(2))}×`; };
    for (const type of ['input', 'change', 'click']) figure.addEventListener(type, () => setTimeout(showSpeed));
    speed.addEventListener('click', () => figure.classList.toggle('speeding'));
    showSpeed();

    // Two pictures lie side by side or one above the other, and on a phone held upright
    // everything can be turned by a quarter: whichever shows the pictures largest.
    const widthOf = (width, height, stack) => {
      const columns = isTwo && !stack ? 2 : 1;
      const rows = stack ? 2 : 1;
      return Math.min(width / columns, height / rows * ratio);
    };
    const bestIn = (width, height, preferStack = 1) => {
      const [beside, stacked] = [widthOf(width, height, false), isTwo ? widthOf(width, height, true) * preferStack : 0];
      return { stack: stacked > beside, width: Math.max(beside, stacked) };
    };
    const arrangement = () => {
      const [short, long] = [Math.min(innerWidth, innerHeight), Math.max(innerWidth, innerHeight)];
      if (!isPhone.matches) {
        // On a computer two wide pictures are easier to compare one above the other, even if a little smaller.
        return { turn: false, ...bestIn(innerWidth, innerHeight - 60, ratio >= 1 && innerHeight > 480 ? 1.25 : 1) };
      }
      const [upright, turned] = [bestIn(short, long - 140), bestIn(long, short - 52)];
      // Turned if that is about as large: it is how one holds a phone for a video.
      return turned.width * 1.1 > upright.width ? { turn: true, ...turned } : { turn: false, ...upright };
    };
    const arrange = () => {
      if (figure.dataset.view !== 'full') return;
      const isTall = innerHeight > innerWidth;
      const { turn, stack } = arrangement();
      figure.classList.toggle('tall', isTall && !turn);
      figure.classList.toggle('turn', isTall && turn);
      figure.classList.toggle('stack', stack);
    };

    let place = 0;
    const leave = () => {
      leaveFull = null;
      figure.classList.remove('tall', 'turn', 'stack');
      root.classList.remove('filled');
      show('read');
      screen.orientation?.unlock?.();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      scrollTo({ top: place, behavior: 'instant' });
    };
    full.addEventListener('click', async () => {
      if (leaveFull) {
        leaveFull();
        return;
      }
      if (figure.dataset.view === 'large') larger.click();
      place = scrollY;
      leaveFull = leave;
      root.classList.add('filled');
      const { turn } = arrangement();
      show('full');
      arrange();
      figure.focus({ preventScroll: true });
      // An iPhone gives the whole screen to nothing but its own player: there the page itself has to do.
      if (!root.requestFullscreen || /iPhone/u.test(navigator.userAgent)) return;
      try {
        await root.requestFullscreen({ navigationUI: 'hide' });
        if (turn) await screen.orientation.lock('landscape');
      } catch { /* turned by the page, then */ }
      arrange();
    });
    addEventListener('resize', arrange);
    show('read');
  });

  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) leaveFull?.(); });
  addEventListener('keydown', (event) => { if (event.key === 'Escape') leaveFull?.(); });
})();
