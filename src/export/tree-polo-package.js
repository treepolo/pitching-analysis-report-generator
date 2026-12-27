'use strict';

const { safeReportName } = require('./asset-paths');

const LEGACY_BRAND_SUFFIX = '投球分析報告by小樹Polo';
const BRAND_SUFFIX = '報告by小樹Polo';
const MAX_REPORT_NAME_LENGTH = 80;

// File name of a delivered report: "<name>報告by小樹Polo", without repeating the ending.
function canonicalReportName(value) {
  let base = typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  if (base.endsWith(LEGACY_BRAND_SUFFIX)) base = base.slice(0, -LEGACY_BRAND_SUFFIX.length).trim();
  const available = MAX_REPORT_NAME_LENGTH - LEGACY_BRAND_SUFFIX.length;
  const stem = safeReportName(base || '未命名').slice(0, available).replace(/[. ]+$/gu, '') || 'report';
  return `${stem}${BRAND_SUFFIX}`;
}

module.exports = { canonicalReportName };
