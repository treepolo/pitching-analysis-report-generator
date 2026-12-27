'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { localDate, nextNumber, normalizeReportDetails } = require('../src/report-details');

test('documents made before report kinds existed become a first delivery', () => {
  assert.deepEqual(normalizeReportDetails(undefined), {
    kind: 'first', playerName: '', number: 1, period: null, date: null,
  });
});

test('keeps valid cover fields and drops impossible ones', () => {
  const kept = { kind: 'mid', playerName: '王小明', number: 5, period: '2026-12', date: '2026-12-18' };
  assert.deepEqual(normalizeReportDetails(kept), kept);
  assert.deepEqual(normalizeReportDetails({ kind: 'weekly', playerName: ' 王\n小明 ', number: '0', period: '2026-13', date: '2026-02-30' }), {
    kind: 'first', playerName: '王小明', number: 1, period: null, date: null,
  });
});

test('the next count ignores first deliveries, other players and the document itself', () => {
  const made = (id, displayName, kind, number, playerName = '') => ({ id, displayName, report: { kind, number, playerName } });
  const projects = [
    made('a', '小明', 'mid', 3), made('b', '別的檔名', 'monthly', 4, '小明'), made('c', '小華', 'mid', 9),
    made('d', '小明', 'first', 20), made('e', '小明', 'mid', 30),
  ];
  assert.equal(nextNumber(projects, projects[4]), 5);
  assert.equal(nextNumber([], projects[4]), 1);
});

test('dates use the coach\'s own calendar day', () => {
  assert.equal(localDate(new Date(2026, 0, 5, 0, 30)), '2026-01-05');
});
