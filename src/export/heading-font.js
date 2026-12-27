'use strict';

// Cuts a heading font down to the characters one report uses, so the report shows
// the same headings on every device without carrying the whole 4-6 MB font.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const COMPOSITE = { WORDS: 0x1, SCALE: 0x8, MORE: 0x20, XY_SCALE: 0x40, TWO_BY_TWO: 0x80 };
const fonts = new Map();

function loadFont(name) {
  if (!fonts.has(name)) {
    const file = path.join(__dirname, 'report-design', `${name}.ttf.br`);
    const data = zlib.brotliDecompressSync(fs.readFileSync(file));
    const tables = new Map();
    for (let index = 0; index < data.readUInt16BE(4); index += 1) {
      const entry = 12 + index * 16;
      const start = data.readUInt32BE(entry + 8);
      tables.set(data.toString('latin1', entry, entry + 4), data.subarray(start, start + data.readUInt32BE(entry + 12)));
    }
    fonts.set(name, { tables, glyphOf: readCharacterMap(tables.get('cmap')) });
  }
  return fonts.get(name);
}

function readCharacterMap(cmap) {
  const glyphs = new Map();
  for (let index = 0; index < cmap.readUInt16BE(2); index += 1) {
    const table = cmap.subarray(cmap.readUInt32BE(4 + index * 8 + 4));
    const format = table.readUInt16BE(0);
    if (format === 12) {
      for (let group = 0; group < table.readUInt32BE(12); group += 1) {
        const [first, last, glyph] = [0, 4, 8].map((offset) => table.readUInt32BE(16 + group * 12 + offset));
        for (let code = first; code <= last; code += 1) glyphs.set(code, glyph + code - first);
      }
    } else if (format === 4) {
      const size = table.readUInt16BE(6);
      for (let segment = 0; segment < size; segment += 2) {
        const last = table.readUInt16BE(14 + segment);
        const first = table.readUInt16BE(16 + size + segment);
        const delta = table.readUInt16BE(16 + size * 2 + segment);
        const rangeAt = 16 + size * 3 + segment;
        const range = table.readUInt16BE(rangeAt);
        for (let code = first; code <= last && code < 0xffff; code += 1) {
          const glyph = range === 0 ? code : table.readUInt16BE(rangeAt + range + (code - first) * 2);
          if (glyph !== 0) glyphs.set(code, (glyph + delta) & 0xffff);
        }
      }
    }
  }
  return glyphs;
}

function componentsOf(glyph) {
  const found = [];
  if (glyph.length === 0 || glyph.readInt16BE(0) >= 0) return found;
  let at = 10;
  let flags;
  do {
    flags = glyph.readUInt16BE(at);
    found.push(glyph.readUInt16BE(at + 2));
    at += 4 + (flags & COMPOSITE.WORDS ? 4 : 2);
    if (flags & COMPOSITE.SCALE) at += 2;
    else if (flags & COMPOSITE.XY_SCALE) at += 4;
    else if (flags & COMPOSITE.TWO_BY_TWO) at += 8;
  } while (flags & COMPOSITE.MORE);
  return found;
}

function characterMapTable(pairs) {
  const basic = [...pairs.filter(([code]) => code < 0xffff), [0xffff, 0]];
  const count = basic.length;
  const format4 = Buffer.alloc(16 + count * 8);
  const power = Math.floor(Math.log2(count));
  [4, format4.length, 0, count * 2, 2 ** (power + 1), power, (count - 2 ** power) * 2]
    .forEach((value, index) => format4.writeUInt16BE(value, index * 2));
  basic.forEach(([code, glyph], index) => {
    format4.writeUInt16BE(code, 14 + index * 2);
    format4.writeUInt16BE(code, 16 + count * 2 + index * 2);
    format4.writeUInt16BE((glyph - code) & 0xffff, 16 + count * 4 + index * 2);
  });
  const format12 = Buffer.alloc(16 + pairs.length * 12);
  format12.writeUInt16BE(12, 0);
  format12.writeUInt32BE(format12.length, 4);
  format12.writeUInt32BE(pairs.length, 12);
  pairs.forEach(([code, glyph], index) => {
    [code, code, glyph].forEach((value, field) => format12.writeUInt32BE(value, 16 + index * 12 + field * 4));
  });
  const header = Buffer.alloc(20);
  [0, 2, 3, 1].forEach((value, index) => header.writeUInt16BE(value, index * 2));
  header.writeUInt32BE(20, 8);
  [3, 10].forEach((value, index) => header.writeUInt16BE(value, 12 + index * 2));
  header.writeUInt32BE(20 + format4.length, 16);
  return Buffer.concat([header, format4, format12]);
}

function checksum(table) {
  const padded = Buffer.concat([table, Buffer.alloc((4 - table.length % 4) % 4)]);
  let sum = 0;
  for (let at = 0; at < padded.length; at += 4) sum = (sum + padded.readUInt32BE(at)) >>> 0;
  return sum;
}

function packWoff(tables) {
  const entries = [...tables].sort(([left], [right]) => (left < right ? -1 : 1));
  const directory = Buffer.alloc(44 + entries.length * 20);
  const bodies = [];
  let offset = directory.length;
  let fullSize = 12 + entries.length * 16;
  entries.forEach(([tag, table], index) => {
    const packed = zlib.deflateSync(table, { level: 9 });
    const body = packed.length < table.length ? packed : table;
    const at = 44 + index * 20;
    directory.write(tag, at, 'latin1');
    [offset, body.length, table.length, checksum(table)].forEach((value, field) => directory.writeUInt32BE(value, at + 4 + field * 4));
    const padding = Buffer.alloc((4 - body.length % 4) % 4);
    bodies.push(body, padding);
    offset += body.length + padding.length;
    fullSize += Math.ceil(table.length / 4) * 4;
  });
  directory.write('wOFF', 0, 'latin1');
  directory.writeUInt32BE(0x00010000, 4);
  directory.writeUInt32BE(offset, 8);
  directory.writeUInt16BE(entries.length, 12);
  directory.writeUInt32BE(fullSize, 16);
  directory.writeUInt16BE(1, 20);
  return Buffer.concat([directory, ...bodies]);
}

// Characters the font lacks are left out; the page then uses the device's own font for them.
function subsetHeadingFont(name, text) {
  const { tables, glyphOf } = loadFont(name);
  const pairs = [...new Set(text)].map((character) => character.codePointAt(0))
    .filter((code) => glyphOf.has(code))
    .sort((left, right) => left - right)
    .map((code) => [code, glyphOf.get(code)]);

  const head = Buffer.from(tables.get('head'));
  const longOffsets = head.readInt16BE(50) === 1;
  const loca = tables.get('loca');
  const glyf = tables.get('glyf');
  const glyphCount = tables.get('maxp').readUInt16BE(4);
  const offsetOf = (glyph) => (longOffsets ? loca.readUInt32BE(glyph * 4) : loca.readUInt16BE(glyph * 2) * 2);
  const outlineOf = (glyph) => glyf.subarray(offsetOf(glyph), offsetOf(glyph + 1));

  const kept = new Set([0]);
  const queue = pairs.map(([, glyph]) => glyph);
  while (queue.length > 0) {
    const glyph = queue.pop();
    if (kept.has(glyph)) continue;
    kept.add(glyph);
    queue.push(...componentsOf(outlineOf(glyph)));
  }

  // Glyph numbers stay as they were; the dropped ones only become empty.
  const offsets = Buffer.alloc((glyphCount + 1) * 4);
  const outlines = [];
  let size = 0;
  for (let glyph = 0; glyph < glyphCount; glyph += 1) {
    offsets.writeUInt32BE(size, glyph * 4);
    if (!kept.has(glyph)) continue;
    const outline = outlineOf(glyph);
    const padding = Buffer.alloc((4 - outline.length % 4) % 4);
    outlines.push(outline, padding);
    size += outline.length + padding.length;
  }
  offsets.writeUInt32BE(size, glyphCount * 4);
  head.writeInt16BE(1, 50);
  head.writeUInt32BE(0, 8);

  return packWoff(new Map([
    ...tables,
    ['head', head],
    ['loca', offsets],
    ['glyf', Buffer.concat(outlines)],
    ['cmap', characterMapTable(pairs)],
  ]));
}

module.exports = { subsetHeadingFont };
