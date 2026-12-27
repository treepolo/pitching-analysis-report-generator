'use strict';

// Turns what the coach typed into paragraphs, lists and "label：value" rows.
// The editor stores line breaks, bold, italics and links; lists are typed as
// "1. " or "- " at the start of a line.
const { escapeRichTextPlain, sanitizeRichTextHtml } = require('../rich-text');

const INLINE_TAGS = new Set(['strong', 'em', 'a']);
const LEAD_LENGTH = 30;
const NUMBERED = /^((?:<[^>]+>)*)\s*(\d{1,2})(?:[.．、)）])\s*(?!\d)/u;
const BULLETED = /^((?:<[^>]+>)*)\s*(?:[•・‧●]\s*|[-*–]\s+)/u;
const LABELLED = /^([^：<]{1,8})：([^<]+)$/u;

const plain = (html) => html.replace(/<[^>]+>/gu, '').replace(/&nbsp;|\u00a0/gu, ' ').trim();
const tidy = (html) => html.replace(/<(strong|em)>(\s*)<\/\1>/gu, '$2').replace(/&nbsp;/gu, ' ').trim();

// Splits into lines and keeps every line's own inline tags balanced.
function toLines(html) {
  const lines = [];
  const open = [];
  let line = { html: '' };
  let list = [];
  const push = (force) => {
    const text = plain(line.html);
    if (text || force) lines.push({ ...line, html: text ? tidy(line.html + open.map((tag) => `</${tag.name}>`).reverse().join('')) : '' });
    line = { html: open.map((tag) => tag.html).join('') };
  };
  for (const token of html.split(/(<[^>]+>)/u)) {
    const tag = /^<(\/?)([a-z]+)/u.exec(token);
    if (!tag) {
      const parts = token.split('\n');
      if (token.trim() === '' && parts.length > 1) continue;
      parts.forEach((part, index) => {
        if (index > 0) push(true);
        line.html += part;
      });
    } else if (INLINE_TAGS.has(tag[2])) {
      line.html += token;
      if (tag[1]) open.pop();
      else open.push({ name: tag[2], html: token });
    } else if (tag[2] === 'br') {
      push(true);
    } else if (tag[2] !== 'span') {
      push(false);
      if (tag[2] === 'ol' || tag[2] === 'ul') {
        if (tag[1]) list.pop();
        else list.push({ type: tag[2], number: 0 });
        lines.push({ html: '' });
      } else if (tag[2] === 'p') {
        lines.push({ html: '' });
      } else if (tag[2] === 'li' && !tag[1] && list.length > 0) {
        const owner = list.at(-1);
        owner.number += 1;
        line.item = owner.type;
        line.number = owner.number;
      }
    }
  }
  push(false);
  return lines;
}

function markTypedItems(lines) {
  const marked = lines.map((line) => {
    if (line.item || !line.html) return line;
    const numbered = NUMBERED.exec(line.html);
    if (numbered) return { typed: 'ol', number: Number(numbered[2]), html: line.html, rest: numbered[1] + line.html.slice(numbered[0].length) };
    const bulleted = BULLETED.exec(line.html);
    if (bulleted) return { typed: 'ul', html: line.html, rest: bulleted[1] + line.html.slice(bulleted[0].length) };
    return line;
  });
  // Numbers only count as a list when they really run 1, 2, …
  let run = [];
  const settle = () => {
    if (run.length > 1) for (const line of run) line.keep = true;
    run = [];
  };
  for (const line of marked) {
    if (line.typed !== 'ol') continue;
    if (line.number !== run.length + 1) settle();
    if (line.number === run.length + 1) run.push(line);
  }
  settle();
  return marked.map((line) => {
    if (!line.typed || (line.typed === 'ol' && !line.keep) || !plain(line.rest)) return { html: line.html, item: line.item, number: line.number };
    return { html: line.rest, item: line.typed, number: line.number };
  });
}

function renderItem(type, [first, ...details]) {
  const bold = /^(<strong>[\s\S]*?<\/strong>)([\s\S]*)$/u.exec(first);
  let lead = '';
  let rest = details;
  if (bold) {
    lead = bold[1];
    if (plain(bold[2])) rest = [bold[2].trim(), ...details];
  } else if (details.length > 0 || (type === 'ol' && [...plain(first)].length <= LEAD_LENGTH)) {
    lead = `<strong>${first.replace(/<\/?strong>/gu, '')}</strong>`;
  } else {
    rest = [first];
  }
  return `<li>${lead}${rest.length > 0 ? `<span${lead ? '' : ' class="only"'}>${rest.join('<br>')}</span>` : ''}</li>`;
}

function toGroups(lines) {
  const groups = [];
  let list = null;
  let gap = true;
  lines.forEach((line, index) => {
    if (!line.html) { gap = true; return; }
    if (line.item) {
      const continues = list?.type === line.item && (line.item === 'ul' || line.number === list.items.length + 1);
      if (!continues) {
        list = { type: line.item, items: [] };
        groups.push(list);
      }
      list.items.push([line.html]);
    } else if (list && (!gap || (list.type === 'ol'
      && lines.slice(index + 1).find((next) => next.item)?.number === list.items.length + 1))) {
      list.items.at(-1).push(line.html);
    } else {
      list = null;
      if (gap || groups.at(-1)?.type !== 'p') groups.push({ type: 'p', lines: [] });
      groups.at(-1).lines.push(line.html);
    }
    gap = false;
  });
  return groups;
}

// Three or more "label：value" lines in a row become a table of facts, whether
// or not the coach left blank lines between them.
function joinFacts(groups) {
  const joined = [];
  for (const group of groups) {
    const rows = group.type === 'p' ? group.lines.map((line) => LABELLED.exec(line)) : [];
    if (rows.length > 0 && rows.every(Boolean)) {
      if (joined.at(-1)?.type !== 'facts') joined.push({ type: 'facts', rows: [], source: [] });
      joined.at(-1).rows.push(...rows);
      joined.at(-1).source.push(group);
    } else {
      joined.push(group);
    }
  }
  return joined.flatMap((group) => (group.type === 'facts' && group.rows.length < 3 ? group.source : [group]));
}

function renderText(block) {
  const content = typeof block?.content === 'string' ? block.content : '';
  const html = block?.contentFormat === 'html' ? sanitizeRichTextHtml(content) : escapeRichTextPlain(content);
  const lines = markTypedItems(toLines(html));
  const groups = joinFacts(toGroups(lines));
  // Without any blank line, every line the coach typed is its own paragraph.
  const paragraphs = groups.filter((group) => group.type === 'p').length > 1;
  return groups.map((group) => {
    if (group.type === 'ol' || group.type === 'ul') {
      return { type: group.type, html: `<${group.type}>${group.items.map((item) => renderItem(group.type, item)).join('')}</${group.type}>` };
    }
    if (group.type === 'facts') {
      return {
        type: 'facts',
        html: `<dl class="t facts">${group.rows.map(([, label, value]) => `<div${[...value].length > 14 ? ' class="wide"' : ''}><dt>${label}</dt><dd>${value.trim()}</dd></div>`).join('')}</dl>`,
      };
    }
    return { type: 'p', html: paragraphs ? `<p>${group.lines.join('<br>')}</p>` : group.lines.map((line) => `<p>${line}</p>`).join('') };
  });
}

// Breaks a heading between words, as close to its middle as possible.
function headingLines(text) {
  const characters = [...text];
  if (characters.length <= 5 || characters.length > 12) return [text];
  const cuts = [];
  let at = 0;
  for (const word of new Intl.Segmenter('zh-Hant', { granularity: 'word' }).segment(text)) {
    at += word.segment.length;
    if (at < text.length) cuts.push(at);
  }
  if (cuts.length === 0) return [text];
  const middle = text.length / 2 + 0.2;
  const cut = cuts.reduce((best, candidate) => (Math.abs(candidate - middle) < Math.abs(best - middle) ? candidate : best));
  return [text.slice(0, cut), text.slice(cut)];
}

module.exports = { headingLines, renderText };
