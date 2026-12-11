import { randomBytes } from 'node:crypto';
import { messageLinks } from './public/links.js';
import { fail } from './store.mjs';

export async function translateWithLinks(translate, text, from, to, context) {
  const links = [...messageLinks(text)];
  const prefix = '⟦LINK_' + randomBytes(6).toString('hex') + '_';
  const tokens = links.map((_, i) => prefix + i + '⟧');
  let input = '', cursor = 0;
  for (const [i, { value, index }] of links.entries()) {
    input += text.slice(cursor, index) + tokens[i];
    cursor = index + value.length;
  }
  input += text.slice(cursor);
  if (links.length && !tokens.reduce((rest, token) => rest.replace(token, ''), input).trim()) return text;
  const result = await translate(input, from, to, context);
  const markers = result.match(/⟦LINK_[^⟦⟧]*⟧/g) || [];
  const output = tokens.reduce((rest, token, i) => rest.replace(token, () => links[i].value), result);
  const restored = [...messageLinks(output)];
  if (markers.length !== tokens.length || markers.some((marker, i) => marker !== tokens[i]) ||
      restored.length !== links.length || restored.some(({ value }, i) => value !== links[i].value)) {
    throw fail(502, 'В переводе изменились ссылки. Исходный текст сохранён, попробуй перевести ещё раз.');
  }
  return output;
}
