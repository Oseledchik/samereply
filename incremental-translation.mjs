import { randomBytes } from 'node:crypto';
import { messageLinks } from './public/links.js';
import { fail } from './store.mjs';

function withoutLinks(text, replacement) {
  let result = '', start = 0;
  for (const { value, index } of messageLinks(text)) {
    result += text.slice(start, index) + replacement(value);
    start = index + value.length;
  }
  return result + text.slice(start);
}

function splitSentences(text, language) {
  // Keep the source offsets, without splitting at punctuation inside a link.
  const masked = withoutLinks(text, value => 'a'.repeat(value.length));
  const split = new Intl.Segmenter(language, { granularity:'sentence' });
  return Array.from(split.segment(masked), ({ segment, index }) => {
    const raw = text.slice(index, index + segment.length);
    const source = raw.trim();
    return { source, before:source ? raw.match(/^\s*/)[0] : raw, after:source ? raw.match(/\s*$/)[0] : '' };
  });
}

export async function translateDraftParts(translate, text, from, to, previous) {
  const segments = splitSentences(text, from);
  const parts = segments.filter(part => part.source);
  const reuse = (i, j) => {
    parts[i].prior = j;
    parts[i].target = previous[j].target;
  };
  let left = 0, right = 0;
  while (left < Math.min(parts.length, previous.length) && parts[left].source === previous[left].source) {
    reuse(left, left);
    left++;
  }
  while (right < Math.min(parts.length, previous.length) - left &&
      parts.at(-1 - right).source === previous.at(-1 - right).source) {
    reuse(parts.length - 1 - right, previous.length - 1 - right);
    right++;
  }
  const unchanged = new Map();
  for (let j = left; j < previous.length - right; j++) {
    const { source } = previous[j];
    if (!unchanged.has(source)) unchanged.set(source, []);
    unchanged.get(source).push(j);
  }
  const changed = [];
  for (const [i, part] of parts.entries()) {
    if (part.target != null) continue;
    const prior = unchanged.get(part.source)?.shift();
    if (prior == null) changed.push(i);
    else reuse(i, prior);
  }

  // Appending or completing the last sentence doesn't invalidate earlier translations.
  const growingTail = left === previous.length ||
    (left === previous.length - 1 && parts[left]?.source.startsWith(previous[left].source));
  const refresh = new Set(changed);
  if (previous.length && !growingTail) {
    for (const i of changed) {
      if (i > 0) refresh.add(i - 1);
      if (i + 1 < parts.length) refresh.add(i + 1);
    }
    for (const [i, { prior }] of parts.entries()) {
      if (prior == null) continue;
      const before = parts[i - 1]?.prior;
      if (before != null && prior !== before + 1) {
        refresh.add(i - 1);
        refresh.add(i);
      }
      if ((i === 0 && prior !== 0) ||
          (i === parts.length - 1 && prior !== previous.length - 1)) refresh.add(i);
    }
  }
  const pending = [...refresh].sort((a, b) => a - b);

  if (pending.length) {
    const short = (value, first = false) => {
      if (!value) return;
      const masked = withoutLinks(value, () => '[link]');
      return first ? masked.slice(0, 500) : masked.slice(-500);
    };
    const neighbor = (part, first) => part ? { source:short(part.source, first), translation:short(part.target, first) } : null;
    const preceding = pending.map(i => neighbor(parts[i - 1], false));
    const following = pending.map(i => neighbor(parts[i + 1], true));
    const existing = pending.map(i => parts[i].target?.length <= 500 ? short(parts[i].target, true) : null);
    if (pending.length === 1) {
      parts[pending[0]].target = await translate(parts[pending[0]].source, from, to,
        preceding[0] || following[0] || existing[0] ? { preceding:preceding[0], following:following[0], existing:existing[0] } : undefined);
    } else {
      const prefix = '⟦PART_' + randomBytes(6).toString('hex') + '_';
      const markers = pending.map((_, i) => prefix + i + '⟧');
      const input = pending.map((i, j) => markers[j] + ' ' + parts[i].source).join('\n');
      const result = await translate(input, from, to, { markers, preceding, following, existing });
      const chunks = result.split(/(⟦PART_[^⟦⟧]+⟧)/g);
      if (chunks.length !== markers.length * 2 + 1 || chunks[0].trim() ||
          !markers.every((marker, i) => chunks[i * 2 + 1] === marker && chunks[i * 2 + 2].trim())) {
        throw fail(502, 'Перевод не удалось сопоставить с предложениями. Попробуй ещё раз.');
      }
      pending.forEach((index, i) => { parts[index].target = chunks[i * 2 + 2].trim(); });
    }
  }
  for (const { source, target } of parts) {
    const links = [...messageLinks(source)];
    const result = [...messageLinks(target)];
    if (links.length !== result.length || links.some(({ value }, i) => value !== result[i].value)) {
      throw fail(502, 'В переводе изменились ссылки. Исходный текст сохранён, попробуй ещё раз.');
    }
  }
  return { parts:parts.map(({ source, target }) => ({ source, target })),
    text:segments.map(({ before, target, after }) => before + (target ?? '') + after).join('') };
}
