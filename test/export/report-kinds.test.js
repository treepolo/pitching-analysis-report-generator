'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { validateNetworkIsolation } = require('../../src/export/layout-validator');
const { renderReportHtml } = require('../../src/export/report-renderer');

const text = (content) => ({ type: 'rich-text', content });
const render = (report, sections = [{ title: '核心結論', blocks: [text('內容')] }]) => (
  renderReportHtml({ title: '文件名稱', report, sections })
);
const body = (html) => html.slice(html.indexOf('<body>'));

test('first delivery: opens under the lid, names the player under the title and shows no count', () => {
  const html = body(render({ kind: 'first', playerName: '王小明', number: 9, date: '2026-12-27' }));
  assert.match(html, /<div id="lid"/u);
  assert.match(html, /<h1><span><b>投球分析<\/b><\/span><span><b>報告<\/b><\/span><\/h1>/u);
  assert.match(html, /<p class="name" style="--n:3\.0">王小明<\/p><p class="when">2026\u00a0年 12\u00a0月 27\u00a0日<\/p>/u);
  assert.doesNotMatch(html, /class="count"|class="strip"|id="ident"/u);
});

for (const [kind, label] of [['mid', '中期檢查'], ['monthly', '例行報告']]) {
  test(`${label}: shows the month, the count, the date and one mark per report so far`, () => {
    const page = render({ kind, playerName: '王小明', number: 5, period: '2026-12', date: '2027-01-02' });
    const html = body(page);
    assert.match(page, new RegExp(`<title>王小明 ${label} 第 5 次 by 小樹Polo</title>`, 'u'));
    assert.match(html, new RegExp(`<p class="kind">${label}</p>`, 'u'));
    assert.match(html, /第<b>5<\/b>次/u);
    assert.match(html, /<b>2026\u00a0年 12\u00a0月<\/b><span>1\u00a0月 2\u00a0日<\/span>/u);
    assert.equal(html.match(/<i class="on"/gu).length, 5);
    assert.doesNotMatch(html, /id="lid"/u);
    assert.equal(html.includes('class="list"'), kind === 'monthly');
  });
}

test('the month follows the date, and a missing name falls back to the document', () => {
  const html = body(render({ kind: 'mid', number: 1, date: '2026-12-18' }));
  assert.match(html, /<b>2026\u00a0年 12\u00a0月<\/b>/u);
  assert.match(html, /<h1 style="--n:4\.0">文件名稱<\/h1>/u);
});

test('every kind is self-contained: pictures and fonts are inside its one style', () => {
  for (const kind of ['first', 'mid', 'monthly']) {
    const html = render({ kind, playerName: '王小明', date: '2026-12-18' });
    assert.equal(html.match(/<style\b/gu).length, 1);
    assert.equal(validateNetworkIsolation(html).valid, true);
    assert.doesNotMatch(html, /url\((?!data:)/u);
    assert.match(html, /font-family:Head;[^}]*data:font\/woff;/u);
  }
});

test('sections without content are left out of the page and its list', () => {
  const html = body(render({ kind: 'monthly' }, [
    { title: '有內容', blocks: [text('內容')] },
    { title: '還沒寫', blocks: [text('')] },
    { title: '訓練安排', blocks: [text('1. 停兩秒\n2. 側身抵牆')] },
  ]));
  assert.doesNotMatch(html, /還沒寫/u);
  assert.match(html, /<a href="#section-1">有內容<\/a><a href="#section-3">訓練安排<\/a>/u);
  assert.match(html, /<section id="section-3" class="go">/u);
});

test('a report without video has no player tutorial', () => {
  const html = body(render({ kind: 'first' }));
  assert.doesNotMatch(html, /data-report-help-open|nativeFramePlayerKeyboardBound/u);
});

test('the cover says how to go on, and where that leads', () => {
  assert.match(body(render({ kind: 'first' })), /<a class="next" href="#chapters">往下滑/u);
  assert.match(body(render({ kind: 'monthly' })), /<a class="next" href="#section-1">往下滑/u);
  assert.doesNotMatch(body(render({ kind: 'monthly' }, [])), /class="next"/u);
});

test('every character on the cover that uses the heading font is in it', () => {
  const { headingCharacters } = require('../../src/export/report-renderer');
  const characters = headingCharacters('<p class="kind">例行</p><p class="name">施嘉韙</p><p class="count">第<b>5</b>次</p><p class="when">月</p>');
  for (const character of '例行施嘉韙第次月') assert.ok(characters.includes(character), character);
});
