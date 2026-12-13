import { randomBytes } from 'node:crypto';
import { messageLinks, withoutLinks } from './public/links.js';
import { fail, isGroupJid } from './store.mjs';

// Mail clients may embed an entire earlier thread in a new, unlocked message.
// Only strip quotations from the text shared with the translator.
export function withoutMailQuotes(text) {
  const separator = /^[ \t]*(?:-{2,}[ \t]*(?:Original Message|Forwarded message|Исходное сообщение|Mensaje original|Mensagem original|Message d'origine)|On .+ wrote:|_{8,}\r?\n(?:From|От|De):)/im;
  return text.split(separator,1)[0].replace(/^[ \t]*>.*$/gm,'').trim();
}

export function chatHistory(store, row) {
  const participants = new Map();
  function speaker(item) {
    if (item.direction === 'out') return 'me';
    if (!isGroupJid(row.address)) return 'contact';
    const participant = item.group_participant || item.group_sender || item.id;
    if (!participants.has(participant)) participants.set(participant, participants.size + 1);
    return 'participant ' + participants.get(participant);
  }
  const history = [];
  for (const item of store.translationHistory(row)) {
    let text = item.body.slice(0,1600);
    if (row.channel === 'email') text = withoutMailQuotes(text);
    text = withoutLinks(text, () => '[link]').trim();
    if (!text) continue;
    history.push({ speaker:speaker(item), text, ...(item.id === row.reply_to && { replyTo:true }) });
  }
  // Share the text budget without letting a long message crowd out the reply target.
  let remaining = 1500;
  const shortestFirst = [...history].sort((a,b) => a.text.length - b.text.length);
  for (const [i,item] of shortestFirst.entries()) {
    const limit = Math.floor(remaining / (history.length - i));
    item.text = item.text.slice(0,limit).replace(/[\uD800-\uDBFF]$/,'');
    remaining -= item.text.length;
  }
  return history.length ? { speaker:speaker(row),history } : null;
}

function shield(text) {
  const links = [...messageLinks(text)];
  const prefix = '⟦LINK_' + randomBytes(6).toString('hex') + '_';
  const tokens = links.map((_, i) => prefix + i + '⟧');
  let input = '', cursor = 0;
  for (const [i, { value, index }] of links.entries()) {
    input += text.slice(cursor, index) + tokens[i];
    cursor = index + value.length;
  }
  input += text.slice(cursor);
  return { input,tokens,links };
}

function restore(result,{tokens,links}) {
  const markers = result.match(/⟦LINK_[^⟦⟧]*⟧/g) || [];
  const output = tokens.reduce((rest, token, i) => rest.replace(token, () => links[i].value), result);
  const restored = [...messageLinks(output)];
  if (markers.length !== tokens.length || markers.some((marker, i) => marker !== tokens[i]) ||
      restored.length !== links.length || restored.some(({ value }, i) => value !== links[i].value)) {
    throw fail(502, 'В переводе изменились ссылки. Исходный текст сохранён, попробуй перевести ещё раз.');
  }
  return output;
}

export async function translateWithLinks(translate, text, from, to, context) {
  const message = shield(text);
  const { tokens,input } = message;
  if (!context?.proofread) {
    if (tokens.length && !tokens.reduce((rest, token) => rest.replace(token, ''), input).trim()) return text;
    return restore(await translate(input,from,to,context),message);
  }
  // Typed text participates in translation only. It is never rewritten or sent for monolingual review.
  const prefix = shield(from === to ? '' : context.typedPrefix || '');
  const result = await translate(input,from,to,{ ...context,typedPrefix:prefix.input || undefined });
  return {
    transcript:restore(result.transcript,message),
    translation:from === to ? '' : restore(result.translation,{
      tokens:[...prefix.tokens,...tokens],links:[...prefix.links,...message.links],
    }),
  };
}
