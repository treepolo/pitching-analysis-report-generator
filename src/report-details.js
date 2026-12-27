'use strict';

// What a report says about itself on its cover: which of the three kinds it is,
// whose it is, which report in that player's series, its month and its date.
(function exposeReportDetails(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.pitchingReportDetails = api;
}(typeof globalThis === 'undefined' ? this : globalThis, () => {
  const KIND_LABELS = Object.freeze({ first: '首次交付', mid: '中期檢查', monthly: '例行報告' });
  const MAX_PLAYER_NAME_LENGTH = 60;
  const MAX_NUMBER = 999;

  // The first delivery stands alone; the other two share one running count.
  const isCounted = (kind) => kind === 'mid' || kind === 'monthly';

  function normalizeDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(typeof value === 'string' ? value : '');
    if (!match) return null;
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : null;
  }

  const normalizePeriod = (value) => (normalizeDate(`${value}-01`) ? value : null);

  function normalizeReportDetails(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const number = Number(source.number);
    return {
      kind: Object.hasOwn(KIND_LABELS, source.kind) ? source.kind : 'first',
      playerName: typeof source.playerName === 'string'
        ? source.playerName.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, MAX_PLAYER_NAME_LENGTH)
        : '',
      number: Number.isInteger(number) && number >= 1 && number <= MAX_NUMBER ? number : 1,
      period: normalizePeriod(source.period),
      date: normalizeDate(source.date),
    };
  }

  const playerOf = (project) => (project?.report?.playerName || project?.displayName || '').trim();

  // One more than the highest count this player already has in other projects.
  function nextNumber(projects, project) {
    const player = playerOf(project);
    const used = projects
      .filter((other) => other.id !== project.id && isCounted(other.report?.kind) && playerOf(other) === player)
      .map((other) => other.report.number);
    return Math.min(MAX_NUMBER, Math.max(0, ...used) + 1);
  }

  // What a new document of each kind starts with.
  const STARTING_SECTIONS = Object.freeze({
    first: [['basic', '基本資料'], ['summary', '核心結論摘要'], ['priorities', '優先處理項目']],
    mid: [['last', '上次要改的'], ['now', '這次看到的'], ['next', '下次之前']],
    monthly: [['change', '這個月的變化'], ['summary', '核心結論摘要'], ['priorities', '優先處理項目']],
  });

  function startingSections(kind) {
    return STARTING_SECTIONS[kind].map(([id, title]) => ({
      id, title, blocks: [{ id: `${id}-text`, type: 'rich-text', content: '' }],
    }));
  }

  function localDate(now = new Date()) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  return Object.freeze({
    KIND_LABELS, MAX_NUMBER, MAX_PLAYER_NAME_LENGTH, isCounted, localDate, nextNumber, normalizeReportDetails, startingSections,
  });
}));
