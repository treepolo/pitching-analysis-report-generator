'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const zlib = require('node:zlib');
const { subsetHeadingFont } = require('../../src/export/heading-font');

function tablesOf(woff) {
  assert.equal(woff.toString('latin1', 0, 4), 'wOFF');
  assert.equal(woff.readUInt32BE(8), woff.length);
  return new Map(Array.from({ length: woff.readUInt16BE(12) }, (_, index) => {
    const at = 44 + index * 20;
    const [offset, packed, size] = [4, 8, 12].map((field) => woff.readUInt32BE(at + field));
    const body = woff.subarray(offset, offset + packed);
    const table = packed < size ? zlib.inflateSync(body) : body;
    assert.equal(table.length, size);
    return [woff.toString('latin1', at, at + 4), table];
  }));
}

for (const name of ['heading-sans', 'heading-serif']) {
  test(`${name}: keeps exactly the characters asked for, with their outlines`, () => {
    const tables = tablesOf(subsetHeadingFont(name, '王小明堃喆，王\u{1F600}'));
    const cmap = tables.get('cmap').subarray(tables.get('cmap').readUInt32BE(16));
    const loca = tables.get('loca');
    const characters = Array.from({ length: cmap.readUInt32BE(12) }, (_, index) => {
      const glyph = cmap.readUInt32BE(16 + index * 12 + 8);
      assert.ok(loca.readUInt32BE(glyph * 4 + 4) > loca.readUInt32BE(glyph * 4), 'the glyph has an outline');
      return String.fromCodePoint(cmap.readUInt32BE(16 + index * 12));
    });
    // The font has no emoji: the page shows it with the device's own font.
    assert.deepEqual(new Set(characters), new Set('王小明堃喆，'));
    assert.equal(loca.readUInt32BE(loca.length - 4), tables.get('glyf').length);
  });
}

test('a whole report\'s headings stay small', () => {
  const text = Array.from({ length: 200 }, (_, index) => String.fromCodePoint(0x4e00 + index * 20)).join('');
  assert.ok(subsetHeadingFont('heading-serif', text).length < 120_000);
});
