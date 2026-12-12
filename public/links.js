export function withoutLinks(text, replacement) {
  let result = '', start = 0;
  for (const { value, index } of messageLinks(text)) {
    result += text.slice(start, index) + replacement(value);
    start = index + value.length;
  }
  return result + text.slice(start);
}

export function* messageLinks(text) {
  for (const match of text.matchAll(/(?<![\p{L}\p{N}_@])(?:https?:\/\/|www\.)[^\s<>"`«»“”]+/giu)) {
    let value = match[0];
    for (;;) {
      const trimmed = value.replace(/[.,!?;:'’…]+$/u, '');
      const end = trimmed.at(-1), start = { ')':'(', ']':'[', '}':'{' }[end];
      if (start && trimmed.split(end).length > trimmed.split(start).length) {
        value = trimmed.slice(0, -1);
        continue;
      }
      value = trimmed;
      break;
    }
    const href = /^www\./i.test(value) ? 'https://' + value : value;
    if (URL.canParse(href) && /^https?:\/\/[^/]/i.test(href)) yield { value, href, index:match.index };
  }
}
