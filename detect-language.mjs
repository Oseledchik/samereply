import { detectAll } from 'tinyld';
import { messageLinks } from './public/links.js';
import { languages } from './public/languages.js';

export function detectLanguage(text) {
  for (const { index, value } of [...messageLinks(text)].reverse()) {
    text = text.slice(0, index) + ' ' + text.slice(index + value.length);
  }
  const letters = text.match(/\p{L}+/gu) || [];
  if (letters.length < 3 || letters.join('').length < 12) return '';
  const [best, next] = detectAll(text);
  return best && Object.hasOwn(languages, best.lang) && best.accuracy >= 0.35 &&
    best.accuracy - (next?.accuracy ?? 0) >= 0.12 ? best.lang : '';
}
