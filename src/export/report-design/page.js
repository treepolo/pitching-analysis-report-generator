(() => {
  const root = document.documentElement;
  const all = (selector, parent = document) => [...parent.querySelectorAll(selector)];
  const openingTime = Number(root.dataset.opening);

  // Headings stay on one line, also when a phone enlarges the text.
  const widthOf = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().width;
  };
  function fit() {
    for (const heading of all('h1:not(.long),section h2:not(.long)')) {
      heading.style.setProperty('--fit', 1);
      const lines = all('span', heading);
      const widths = (lines.length ? lines : [heading]).map(widthOf);
      const oneRow = lines.length && heading.matches('h1') && innerWidth > 820;
      const width = oneRow ? widths.reduce((sum, value) => sum + value, 0) : Math.max(...widths);
      if (width > heading.clientWidth) heading.style.setProperty('--fit', heading.clientWidth / width * 0.99);
    }
  }
  addEventListener('resize', fit);
  document.fonts?.ready.then(fit);
  fit();

  // The opening is CSS only. A tap or key ends it, and that tap does nothing else.
  let timer = 0;
  let endedByTap = false;
  const opening = () => root.classList.contains('open');
  const stop = () => { clearTimeout(timer); root.classList.remove('open'); };
  const start = () => { root.classList.add('open'); timer = setTimeout(stop, openingTime); };
  addEventListener('pointerdown', () => { endedByTap = opening(); stop(); }, true);
  addEventListener('keydown', stop, true);
  addEventListener('click', (event) => {
    if (!endedByTap) return;
    endedByTap = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  if (opening()) timer = setTimeout(stop, openingTime);
  document.querySelector('#again').addEventListener('click', () => {
    stop();
    scrollTo({ top: 0, behavior: 'instant' });
    void root.offsetWidth;
    start();
  });

  const cover = document.querySelector('.cover');
  const here = document.querySelector('#here');
  const read = document.querySelector('#read');
  const sections = all('main section');
  function follow() {
    const length = root.scrollHeight - innerHeight;
    root.classList.toggle('top', scrollY < cover.offsetHeight - 80);
    read.style.transform = `scaleX(${length > 0 ? Math.min(1, Math.max(0, scrollY / length)) : 0})`;
    const current = sections.filter((section) => section.getBoundingClientRect().top < innerHeight * 0.4).pop();
    here.textContent = current?.querySelector('h2')?.textContent ?? '';
  }
  addEventListener('scroll', follow, { passive: true });
  follow();

  const marks = new IntersectionObserver((entries) => entries.forEach((entry) => {
    if (!entry.isIntersecting) return;
    entry.target.classList.add('in');
    marks.unobserve(entry.target);
  }), { rootMargin: '0px 0px -22% 0px' });
  all('.t p strong').forEach((strong) => marks.observe(strong));
})();
