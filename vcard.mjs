import { emailAddress, fail, phone } from './store.mjs';

export function readVCards(text) {
  if (typeof text !== 'string') throw fail(400,'Выбери файл контактов .vcf.');
  const records = text.replace(/\r\n?/g,'\n').replace(/\n[ \t]/g,'').matchAll(/^BEGIN:VCARD[ \t]*\n([\s\S]*?)^END:VCARD[ \t]*$/gim);
  const contacts = [];
  let skipped = 0;
  for (const [,record] of records) {
    if (contacts.length + skipped >= 10000) throw fail(400,'В одном файле можно импортировать до 10 000 контактов.');
    const contact = { name:'', number:null, email:null };
    const priority = { number:101, email:101 };
    for (const line of record.split('\n')) {
      const item = /^(?:[\w-]+\.)?(FN|TEL|EMAIL)((?:;(?:[^:"]|"[^"]*")*)?):(.*)$/i.exec(line);
      if (!item) continue;
      const [,field,params,raw] = item;
      const value = raw.replace(/\\([nN,;\\])/g, (_,c) => /n/i.test(c) ? ' ' : c).trim();
      const prop = { FN:'name', TEL:'number', EMAIL:'email' }[field.toUpperCase()];
      if (prop === 'name') { contact.name ||= value.slice(0,100); continue; }
      const rank = Number(/(?:^|;)PREF=(\d+)/i.exec(params)?.[1] || (/[:=;,]PREF(?:$|[;,])/i.test(params) ? 1 : 100));
      if (rank >= priority[prop]) continue;
      try {
        contact[prop] = prop === 'email' ? emailAddress(value.replace(/^mailto:/i,'')) :
          phone(value.replace(/^tel:/i,'').replace(/\./g,''));
        priority[prop] = rank;
      } catch { /* Keep a later valid address; never guess an international number. */ }
    }
    if (contact.number || contact.email) contacts.push(contact);
    else skipped++;
  }
  if (!contacts.length && !skipped) throw fail(400,'Выбери файл контактов .vcf.');
  return { contacts, skipped };
}
