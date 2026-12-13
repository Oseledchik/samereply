import { createHash, randomUUID } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import { emailAddress, fail, required } from './store.mjs';
import { readSecret, writeSecret } from './credentials.mjs';
import { readEmailPosition } from './email-position.mjs';

const limits = { connectionTimeout:10000, greetingTimeout:10000, socketTimeout:20000 };
const maxMailBytes = 42 * 1024 * 1024; // Allow MIME encoding overhead for a 30 MiB batch.
const summaryHeaders = ['from','subject','message-id','references','auto-submitted','list-id'];
const letterId = id => typeof id === 'string' && /^<[^\s<>]{1,240}>$/.test(id) ? id : null;
const subjectLine = value => typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, 180) : '';

export function mailboxConfig(input) {
  function host(value) {
    const text = required(value, 253, 'Сервер').toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(text)) throw fail(400, 'Укажи имя почтового сервера без https://.');
    return text;
  }
  function port(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw fail(400, 'Порт должен быть от 1 до 65535.');
    return n;
  }
  const address = emailAddress(input.address);
  const smtpPort = port(input.smtpPort || 587);
  return { address, user: input.user ? required(input.user,254,'Логин') : address, password: required(input.password,1024,'Пароль приложения'),
    imapHost:host(input.imapHost), imapPort:port(input.imapPort || 993), smtpHost:host(input.smtpHost), smtpPort,
    smtpSecure: input.smtpSecure === true || smtpPort === 465 };
}

// Same mailbox boundary as Base: read-only IMAP plus SMTP, with threading from the latest incoming email.
const newImap = c => new ImapFlow({ host:c.imapHost, port:c.imapPort, secure:true,
  auth:{ user:c.user, pass:c.password }, logger:false, disableAutoIdle:true, ...limits });
const newSmtp = c => nodemailer.createTransport({ host:c.smtpHost, port:c.smtpPort, secure:c.smtpSecure,
  requireTLS:!c.smtpSecure, auth:{ user:c.user, pass:c.password }, ...limits, disableFileAccess:true, disableUrlAccess:true });

export async function parseIncomingEmail(source, address, providerId, headersOnly = false) {
  const mail = await simpleParser(source, { skipTextToHtml:true, skipTextLinks:true, skipImageLinks:true });
  const from = mail.from?.value;
  if (!from || from.length !== 1 || typeof from[0]?.address !== 'string') return null;
  let email;
  try { email = emailAddress(from[0].address); } catch { return null; }
  const auto = mail.headers.get('auto-submitted');
  if (email === address || (auto && auto !== 'no') || mail.headers.has('list-id')) return null;
  const body = headersOnly ? '' : mail.text?.trim() || '';
  const files = (headersOnly ? [] : mail.attachments)
    .filter(file => file.contentDisposition !== 'inline' || !file.cid || file.contentType?.startsWith('image/'))
    .map(file => ({ name:file.filename, mime:file.contentType, content:file.content }));
  if (!body && !files.length && !headersOnly) return null;
  const mailId = letterId(mail.messageId);
  const parent = letterId(mail.inReplyTo) || [mail.references].flat().filter(letterId).at(-1);
  return { email, name:from[0].name, body, providerId:`email:${mailId || providerId}`,
    ...(parent ? { replyProviderId:'email:'+parent } : {}),
    subject:subjectLine(mail.subject), mailId, references:[mail.references].flat().filter(letterId).slice(-10).join(' '),
    ...(headersOnly ? { mailNotice:'oversized' } : {}), ...(files.length ? { files } : {}) };
}

export function replyOptions(config, to, text, thread, id, files = []) {
  const original = subjectLine(thread?.subject);
  const parent = letterId(thread?.mail_id);
  const refs = [...new Set([...(thread?.mail_refs || '').split(' '), parent].filter(letterId))].slice(-11);
  return { from:config.address, to, text, messageId:id,
    subject: original ? /^re:/i.test(original) ? original : `Re: ${original}` : 'Message',
    ...(files.length ? { attachments:files.map(file => ({ filename:file.name, contentType:file.mime, content:file.content })) } : {}),
    ...(parent ? { inReplyTo:parent, references:refs } : {}) };
}

function rejectedEmail() {
  return Object.assign(fail(502,'Почтовый сервер не принял письмо. Черновик сохранён.'), { smtpRejected:true });
}

export function createEmail({ file, codec, getSetting, setSetting, onMessage, change, imap = newImap, smtp = newSmtp }) {
  let config, timer, working, checking, stopped = false, state = { state:'idle' };
  function publish(value, extra = {}) { state = { state:value, ...(config ? { address:config.address, outgoingReady:true } : {}), ...extra }; change(); }
  async function withInbox(c, callback) {
    const client = imap(c);
    client.on('error', () => {});
    try {
      await client.connect();
      const inbox = await client.mailboxOpen('INBOX', { readOnly:true });
      return await callback(client, inbox);
    } finally {
      try { await client.logout(); } catch { client.close(); }
    }
  }
  const mailbox = c => createHash('sha256').update(JSON.stringify([c.address,c.user,c.imapHost,c.imapPort])).digest('hex');
  const position = (c,inbox) => ({ uidValidity:String(inbox.uidValidity), next:inbox.uidNext, mailbox:mailbox(c) });
  const checkpoint = () => readEmailPosition(getSetting('email_cursor'));
  const hasGap = () => !!getSetting('email_cursor_gap');
  const savePosition = value => setSetting('email_cursor',JSON.stringify(value));
  function needsRecovery() {
    if (!hasGap()) setSetting('email_cursor_gap','1');
    if (state.state !== 'gap') publish('gap');
  }
  async function poll() {
    if (!config || stopped || working || checking) return;
    if (hasGap()) return needsRecovery();
    const c = config;
    working = withInbox(c, async (client, inbox) => {
      if (stopped || config !== c) return;
      const current = position(c,inbox);
      const cursor = checkpoint();
      if (!cursor || cursor.uidValidity !== current.uidValidity || cursor.next > current.next ||
          (cursor.mailbox && cursor.mailbox !== current.mailbox)) return needsRecovery();
      if (!cursor.mailbox) savePosition({ ...cursor, mailbox:current.mailbox });
      if (cursor.next >= current.next) return;
      const end = Math.min(current.next - 1, cursor.next + 24);
      const advance = next => savePosition({...current,next,...(next < cursor.replayUntil && {replayUntil:cursor.replayUntil})});
      const rows = await client.fetchAll(`${cursor.next}:${end}`, { uid:true, size:true }, { uid:true });
      for (const row of rows.sort((a,b) => a.uid-b.uid)) {
        if (stopped || config !== c) return;
        const headersOnly = row.size > maxMailBytes;
        const letter = await client.fetchOne(String(row.uid), {
          headers:summaryHeaders, ...(!headersOnly && { source:true }),
        }, { uid:true });
        if (stopped || config !== c) return;
        if (letter === undefined) throw new Error('IMAP fetch unavailable');
        if (letter) {
          const read = (bytes, onlyHeaders) => bytes?.length
            ? parseIncomingEmail(bytes,c.address,`${current.uidValidity}:${row.uid}`,onlyHeaders).catch(() => undefined)
            : undefined;
          let input = await read(headersOnly ? letter.headers : letter.source,headersOnly);
          if (input === undefined) {
            const summary = !headersOnly ? await read(letter.headers,true) : undefined;
            if (summary) input = { ...summary, mailNotice:'unreadable' };
            else if (summary === undefined) console.warn('Could not read an email; the original remains in the mailbox.');
          }
          if (input && !stopped && config === c) {
            // Replay repopulates history locally. Only genuinely new mail goes to the translator.
            if (row.uid < cursor.replayUntil) input.replayed = true;
            onMessage(input);
          }
        }
        if (stopped || config !== c) return;
        advance(row.uid+1);
      }
      if (!stopped && config === c) advance(end+1);
    }).then(() => { if (!stopped && config === c && !hasGap() && state.state !== 'connected') publish('connected'); })
      .catch(() => { if (!stopped && config === c && state.state !== 'error') publish('error'); })
      .finally(() => { working = undefined; });
    await working;
  }
  function start() { clearInterval(timer); timer = setInterval(() => void poll(), 15000); timer.unref(); }
  return {
    status: () => state,
    async resume() {
      try { config = mailboxConfig(JSON.parse(readSecret(file, codec))); }
      catch (error) { if (error.code !== 'ENOENT') publish('error'); return; }
      start(); return poll();
    },
    async connect(input) {
      const candidate = mailboxConfig(input);
      if (checking) throw fail(409, 'Проверка почты уже выполняется.');
      if (config && mailbox(config) !== mailbox(candidate)) {
        throw fail(409, 'SameReply уже привязан к другому почтовому ящику.');
      }
      checking = true;
      await working;
      try {
        const initial = await withInbox(candidate, (_client, inbox) => position(candidate,inbox));
        await smtp(candidate).verify();
        writeSecret(file, JSON.stringify(candidate), codec);
        const prior = checkpoint();
        const first = !config && !getSetting('email_cursor') && !hasGap();
        config = candidate;
        if (first) savePosition(initial);
        if (!first && (!prior || prior.uidValidity !== initial.uidValidity || prior.next > initial.next ||
          (prior.mailbox && prior.mailbox !== initial.mailbox) || hasGap())) needsRecovery();
        else publish('connected');
        start();
      } catch { throw fail(502, 'Почта не подключилась. Проверь адреса IMAP/SMTP и пароль приложения. Письмо не отправлялось.'); }
      finally { checking = false; }
    },
    async recover({ since, newOnly }) {
      if (!config || stopped || !hasGap() || checking) throw fail(409,'Почта не ожидает восстановления приёма.');
      if (newOnly !== true && (typeof since !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(since) ||
          !Number.isFinite(Date.parse(since)) || new Date(since).toISOString().slice(0,10) !== since)) {
        throw fail(400,'Укажи дату начала чтения почты.');
      }
      const c = config;
      checking = true;
      try {
        await working;
        const next = await withInbox(c, async (client,inbox) => {
          const current = position(c,inbox);
          if (newOnly === true) return current;
          const ids = await client.search({ since },{ uid:true });
          if (!Array.isArray(ids)) throw new Error('IMAP search unavailable');
          current.replayUntil = current.next;
          current.next = ids.reduce((first,uid) => Math.min(first,uid),current.next);
          return current;
        });
        if (stopped || config !== c) throw new Error('Mailbox changed');
        savePosition(next);
        setSetting('email_cursor_gap','');
      } catch { throw fail(502,'Не удалось возобновить приём писем. Проверь подключение к почте.'); }
      finally { checking = false; }
      await poll();
    },
    async stop() { stopped = true; clearInterval(timer); await working; },
    async send(address, text, claim, thread, files) {
      const c = config;
      if (!c || stopped) throw fail(409, 'Сначала подключи почту в настройках.');
      if (address === c.address) throw fail(400, 'Нужен адрес собеседника, не подключённый ящик.');
      const id = `<${randomUUID()}@${c.address.split('@')[1]}>`;
      claim(`email:${id}`);
      let result;
      try { result = await smtp(c).sendMail(replyOptions(c, address, text, thread, id, files)); }
      catch (error) {
        // AUTH and envelope failures happen before delivery; DATA needs an explicit negative reply.
        if (['EAUTH','ENOAUTH','EOAUTH2','EENVELOPE'].includes(error?.code) ||
            (error?.code === 'EMESSAGE' && error.responseCode >= 400 && error.responseCode < 600)) throw rejectedEmail();
        throw error;
      }
      if (result.accepted?.some(value => value.toLowerCase() === address)) return;
      if (result.rejected?.some(value => value.toLowerCase() === address)) throw rejectedEmail();
      throw new Error('SMTP acceptance unknown');
    },
  };
}
