'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { headingLines, renderText } = require('../../src/export/report-text');

const html = (content) => renderText({ content, contentFormat: 'html' }).map((group) => group.html).join('');

test('lines typed as 1. 2. 3. become a numbered list with a lead and its explanation', () => {
  assert.equal(
    html('1. <b>胸口朝三壘。</b>先改這個。<div>2. 踩穩才轉</div><div>現在邊踩邊轉。</div><div><br></div><div>3. 手套收</div><div><br></div><div>最後一段。</div>'),
    '<ol><li><strong>胸口朝三壘。</strong><span>先改這個。</span></li><li><strong>踩穩才轉</strong><span>現在邊踩邊轉。</span></li>'
      + '<li><strong>手套收</strong></li></ol><p>最後一段。</p>',
  );
});

test('ordinary numbers and dashes are not mistaken for lists', () => {
  assert.equal(html('2.5 公尺外投球<br>12. 不是清單<br>-3 度'), '<p>2.5 公尺外投球</p><p>12. 不是清單</p><p>-3 度</p>');
});

test('three or more label lines become a table of facts, with or without blank lines', () => {
  const facts = /^<dl class="t facts">(?:<div><dt>[^<]+<\/dt><dd>[^<]+<\/dd><\/div>){3}<\/dl>$/u;
  assert.match(html('姓名：王小明<br>慣用手：右投<br>年齡：17 歲'), facts);
  assert.match(html('<p>姓名：王小明</p><p>慣用手：右投</p><p>年齡：17 歲</p>'), facts);
  assert.equal(html('姓名：王小明<br>慣用手：右投'), '<p>姓名：王小明</p><p>慣用手：右投</p>');
});

test('bold text across a line break stays bold on both lines', () => {
  assert.equal(html('<b>粗<br>體</b>尾'), '<p><strong>粗</strong></p><p><strong>體</strong>尾</p>');
});

test('plain text is escaped and keeps its paragraphs', () => {
  const [first, second] = renderText({ content: '一 <b>\n二\n\n三' });
  assert.equal(first.html, '<p>一 &lt;b&gt;<br>二</p>');
  assert.equal(second.html, '<p>三</p>');
  assert.deepEqual(renderText({ content: '' }), []);
});

test('headings break between words, never inside one', () => {
  assert.deepEqual(headingLines('基本資料'), ['基本資料']);
  assert.equal(headingLines('核心結論摘要').join(''), '核心結論摘要');
  assert.equal(headingLines('核心結論摘要').length, 2);
  assert.deepEqual(headingLines('這是一個非常非常長的段落標題文字'), ['這是一個非常非常長的段落標題文字']);
});
