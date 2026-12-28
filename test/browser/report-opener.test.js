'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { createTestTemp } = require('../project-temp');
const { skip, startElectron } = require('./harness');

const OPENER = path.join(__dirname, '..', '..', 'report-opener', 'index.html');
let electron;

test.before(async () => { if (!skip) electron = await startElectron(await createTestTemp('browser-opener-')); });
test.after(() => electron?.stop());

async function openOpener() {
  const page = await electron.openReport(OPENER);
  await page.run(() => {
    const input = document.getElementById('report-file');
    input.click = () => {}; // no dialog of the system
    window.messages = 0;
    window.addEventListener('message', () => { window.messages += 1; });
    window.opener_ = {
      press: () => document.getElementById('choose-report').click(),
      // What the browser does for a choice, and what Safari repeats on its own.
      choose(name = 'report.html') {
        const files = new DataTransfer();
        files.items.add(new File(['<!doctype html><script>parent.postMessage("up", "*")</script>'], name, { type: /html$/.test(name) ? 'text/html' : 'image/png' }));
        input.files = files.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
      state: () => ({
        choosing: !document.getElementById('launcher').hidden && document.getElementById('viewer').hidden,
        frames: document.querySelectorAll('iframe').length,
        reports: window.messages,
        status: document.getElementById('status').textContent,
      }),
    };
  });
  return page;
}

test('opener: a chosen report opens and runs', { skip }, async () => {
  const page = await openOpener();
  const state = await page.run(async () => {
    opener_.press();
    opener_.choose();
    await until(() => window.messages === 1 && document.getElementById('loading').hidden, 'the report');
    return opener_.state();
  });
  await page.close();
  assert.deepEqual({ ...state, status: '' }, { choosing: false, frames: 1, reports: 1, status: '' });
});

test('opener: a file that only the browser puts back does not open', { skip }, async () => {
  const page = await openOpener();
  const state = await page.run(async () => {
    opener_.choose();
    await sleep(300);
    return opener_.state();
  });
  await page.close();
  assert.deepEqual(state, { choosing: true, frames: 0, reports: 0, status: '' });
});

test('opener: a file that is gone or no report is explained, and another can be chosen', { skip }, async () => {
  const page = await openOpener();
  const [gone, picture, next] = await page.run(async () => {
    const { slice } = Blob.prototype;
    Blob.prototype.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotFoundError')) });
    const states = [];
    for (const name of ['report.html', 'picture.png']) {
      opener_.press();
      opener_.choose(name);
      await sleep(100);
      states.push(opener_.state());
    }
    Blob.prototype.slice = slice;
    opener_.press();
    opener_.choose();
    await until(() => window.messages === 1, 'the report');
    return [...states, opener_.state()];
  });
  await page.close();
  assert.match(gone.status, /找不到這份報告/u);
  assert.match(picture.status, /\.html/u);
  for (const { choosing, frames } of [gone, picture]) assert.deepEqual({ choosing, frames }, { choosing: true, frames: 0 });
  assert.equal(next.choosing, false);
});

test('opener: after an interruption it waits and says so once; leaving is no interruption', { skip }, async () => {
  let page = await openOpener();
  await page.run(() => sessionStorage.clear());
  const left = await page.run(async () => {
    opener_.press();
    opener_.choose();
    await until(() => window.messages === 1, 'the report');
    const open = sessionStorage.length;
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    return [open, sessionStorage.length];
  });
  await page.close();
  assert.deepEqual(left, [1, 0]);

  page = await openOpener();
  const again = await page.run(() => {
    const [script] = document.scripts;
    sessionStorage.setItem('report-open', '1');
    // The page's own script once more, as on the start after a crash.
    const start = () => { (0, eval)(script.textContent); return opener_.state(); };
    return [start(), (() => { document.getElementById('status').textContent = ''; return start(); })()];
  });
  await page.close();
  assert.match(again[0].status, /意外中斷/u);
  assert.equal(again[0].choosing && again[0].frames === 0, true);
  assert.equal(again[1].status, '');
});
