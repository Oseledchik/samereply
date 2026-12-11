import { uiMessages } from './ui-messages.js';
import { diagnosticMessages } from './diagnostic-messages.js';

export const interfaceLanguages = Object.freeze({ ru:'Русский', en:'English', es:'Español', pt:'Português', fr:'Français' });
const localeMap = { ru:'ru', en:'en', es:'es-AR', pt:'pt-BR', fr:'fr' };
const columns = Object.keys(interfaceLanguages);
const phrases = new Map([...uiMessages,...diagnosticMessages].map(row => [row[0],row]));
let locale = 'ru';
export const isInterfaceLanguage = value => typeof value === 'string' && Object.hasOwn(interfaceLanguages,value);
export const getLanguage = () => locale;
export const getLocale = () => localeMap[locale];
export const setLanguage = value => { locale = isInterfaceLanguage(value) ? value : 'ru'; };

export function translate(language, key, ...args) {
  if (typeof key !== 'string') return key;
  const pattern = phrases.get(key)?.[columns.indexOf(language)] ?? key;
  return args.length ? pattern.replace(/\{(\d+)\}/g, (_, i) => String(args[i] ?? '')) : pattern;
}
export const t = (key,...args) => translate(locale,key,...args);

const formatErrors = [...phrases.keys()].filter(key => /\{\d+\}/.test(key))
  .map(key => [key, new RegExp('^'+key.split(/\{\d+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('(.+?)')+'$')]);
export function localizedError(value) {
  const text = (value || '').replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
  if (phrases.has(text)) return t(text);
  for (const [key, regex] of formatErrors) {
    const parts = regex.exec(text);
    if (parts) return t(key,...parts.slice(1).map(part => phrases.has(part) ? t(part) : part));
  }
  return text;
}

export function bindStaticText(root) {
  const bindings = [];
  const walker = root.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const original = node.nodeValue;
    const source = node.nodeValue.trim();
    if (phrases.has(source) && !node.parentElement?.matches('script,style')) {
      bindings.push(() => { node.nodeValue = original.replace(source,() => t(source)); });
    }
  }
  const attrs = ['title','aria-label','placeholder','alt'];
  for (const node of root.querySelectorAll(attrs.map(a => `[${a}]`).join(','))) {
    for (const attr of attrs) {
      const source = node.getAttribute(attr);
      if (phrases.has(source)) bindings.push(() => node.setAttribute(attr,t(source)));
    }
  }
  return () => {
    root.documentElement.lang = getLocale();
    for (const update of bindings) update();
  };
}
