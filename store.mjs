import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileName, maxBatchBytes, maxBatchFiles, maxFileBytes, previewType } from './attachments.mjs';
import { defaultLanguagePreferences, languages } from './public/languages.js';
import { maxIncomingTranslationChars } from './public/message-limits.js';
import { detectLanguage } from './detect-language.mjs';

export { languages };
const validLanguage = value => typeof value === 'string' && Object.hasOwn(languages, value);
export const outgoingText = row => row.ai_locked || row.left_lang === row.right_lang ? row.left_text : row.right_text;
export const fail = (status, message) => Object.assign(new Error(message), { status });
export const isGroupJid = value => typeof value === 'string' && /^\d+(?:-\d+)?@g\.us$/.test(value);
export function required(value, limit, label) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > limit) throw fail(400, `${label}: от 1 до ${limit} символов.`);
  return text;
}
export function phone(value) {
  const number = typeof value === 'string' ? value.trim().replace(/[\s()\-]/g, '') : '';
  if (!/^\+[1-9]\d{7,14}$/.test(number)) throw fail(400, 'Введи номер с кодом страны, начиная с +.');
  return number;
}

export function emailAddress(value) {
  const address = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (address.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(address)) {
    throw fail(400, 'Введи правильный адрес почты.');
  }
  return address;
}

const contactSchema = `(
  id TEXT PRIMARY KEY, number TEXT, email TEXT, name TEXT NOT NULL,
  lane TEXT NOT NULL REFERENCES lanes(id), left_lang TEXT NOT NULL DEFAULT 'ru',
  right_lang TEXT NOT NULL DEFAULT 'es', created INTEGER NOT NULL,
  closed TEXT CHECK(closed IN ('completed','cancelled')), closed_at INTEGER,
  channel_pin TEXT CHECK(channel_pin IN ('whatsapp','email')),
  read_through INTEGER NOT NULL DEFAULT 0, left_lang_manual INTEGER NOT NULL DEFAULT 0,
  group_jid TEXT UNIQUE, group_since INTEGER, ai_locked INTEGER NOT NULL DEFAULT 0,
  CHECK((group_jid IS NULL AND (number IS NOT NULL OR email IS NOT NULL)) OR
        (group_jid IS NOT NULL AND number IS NULL AND email IS NULL AND closed IS NULL))
)`;

// The shared inbox and the unfiltered count used for column deletion must agree.
const activeChats = 'c.closed IS NULL AND (c.group_jid IS NULL OR c.group_since IS NOT NULL)';

export function openStore(file, initialPrimaryLanguage) {
  const db = new DatabaseSync(file);
  db.function('fold', { deterministic: true }, s => s?.normalize('NFKC').toLowerCase() ?? '');
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS lanes (id TEXT PRIMARY KEY, name TEXT NOT NULL, pos INTEGER NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS contacts ${contactSchema};
    CREATE TABLE IF NOT EXISTS address_book (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, number TEXT UNIQUE, email TEXT UNIQUE,
      CHECK(number IS NOT NULL OR email IS NOT NULL)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, contact TEXT NOT NULL REFERENCES contacts(id),
      direction TEXT NOT NULL, left_text TEXT NOT NULL, right_text TEXT NOT NULL,
      left_lang TEXT NOT NULL, right_lang TEXT NOT NULL, state TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, provider_id TEXT, created INTEGER NOT NULL,
      UNIQUE(contact, provider_id)
    );
    CREATE INDEX IF NOT EXISTS messages_by_contact ON messages(contact, created);
    CREATE TABLE IF NOT EXISTS draft_translations (
      draft TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      left_lang TEXT NOT NULL, right_lang TEXT NOT NULL, parts TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS binding (slot INTEGER PRIMARY KEY CHECK(slot = 1), account TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO lanes SELECT * FROM (VALUES ('new', 'Новые', 0), ('active', 'В работе', 1), ('done', 'На проверке', 2))
      WHERE NOT EXISTS (SELECT 1 FROM lanes);
    UPDATE messages SET state = 'uncertain' WHERE state = 'sending';
    UPDATE messages SET state = 'translate_error' WHERE state = 'translating';
  `);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  if (!all('PRAGMA table_info(contacts)').some(column => column.name === 'email')) {
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE contacts_new ${contactSchema};
        INSERT INTO contacts_new(id,number,name,lane,left_lang,right_lang,created)
        SELECT id,number,name,lane,left_lang,right_lang,created FROM contacts;
        DROP TABLE contacts;
        ALTER TABLE contacts_new RENAME TO contacts;
        UPDATE contacts SET read_through=coalesce((SELECT max(created) FROM messages WHERE contact=contacts.id AND direction='in'),0);
        UPDATE lanes SET name='На проверке' WHERE id='done' AND name='Завершено';`);
      if (one('PRAGMA foreign_key_check')) throw new Error('Contact migration failed');
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
  if (!all('PRAGMA table_info(contacts)').some(column => column.name === 'read_through')) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE contacts ADD COLUMN read_through INTEGER NOT NULL DEFAULT 0;
      UPDATE contacts SET read_through=coalesce((
        SELECT max(created) FROM messages WHERE contact=contacts.id AND direction='in'
      ), 0);
      COMMIT;`);
  }
  if (!all('PRAGMA table_info(contacts)').some(column => column.name === 'left_lang_manual')) {
    db.exec('ALTER TABLE contacts ADD COLUMN left_lang_manual INTEGER NOT NULL DEFAULT 0');
  }
  if (!all('PRAGMA table_info(contacts)').some(column => column.name === 'group_jid')) {
    const fields = 'id,number,email,name,lane,left_lang,right_lang,created,closed,closed_at,channel_pin,read_through,left_lang_manual';
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE contacts_new ${contactSchema};
        INSERT INTO contacts_new(${fields}) SELECT ${fields} FROM contacts;
        DROP TABLE contacts;
        ALTER TABLE contacts_new RENAME TO contacts;`);
      if (one('PRAGMA foreign_key_check')) throw new Error('Group migration failed');
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
  if (!all('PRAGMA table_info(contacts)').some(column => column.name === 'ai_locked')) {
    db.exec('ALTER TABLE contacts ADD COLUMN ai_locked INTEGER NOT NULL DEFAULT 0');
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS active_phone ON contacts(number) WHERE closed IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS active_email ON contacts(email) WHERE closed IS NULL;`);
  const messageColumns = new Set(all('PRAGMA table_info(messages)').map(column => column.name));
  for (const [column, type] of Object.entries({ channel:"TEXT NOT NULL DEFAULT 'whatsapp'", address:'TEXT', subject:'TEXT', mail_id:'TEXT',
    mail_refs:'TEXT', missing_files:'INTEGER NOT NULL DEFAULT 0', external:'INTEGER NOT NULL DEFAULT 0', reply_to:'TEXT',
    voice_state:'TEXT', mail_notice:'TEXT', group_sender:'TEXT', group_participant:'TEXT', ai_locked:'INTEGER NOT NULL DEFAULT 0' })) {
    if (!messageColumns.has(column)) db.exec(`ALTER TABLE messages ADD COLUMN ${column} ${type}`);
  }
  if (!messageColumns.has('seen')) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE messages ADD COLUMN seen INTEGER NOT NULL DEFAULT 0;
      UPDATE messages SET seen=1 WHERE direction='in' AND created <= (
        SELECT read_through FROM contacts WHERE contacts.id=messages.contact
      );
      COMMIT;`);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS message_receipt ON messages(channel, provider_id) WHERE provider_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, contact TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL,
      listed INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS files_by_contact ON files(contact, listed);
    CREATE TABLE IF NOT EXISTS message_files (
      message TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      file TEXT NOT NULL REFERENCES files(id), PRIMARY KEY(message, file)
    );
    CREATE INDEX IF NOT EXISTS file_usage ON message_files(file);
  `);
  const fileColumns = new Set(all('PRAGMA table_info(message_files)').map(column => column.name));
  for (const column of ['wa_id', 'wa_state']) {
    if (!fileColumns.has(column)) db.exec(`ALTER TABLE message_files ADD COLUMN ${column} TEXT`);
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS wa_file_receipt ON message_files(wa_id) WHERE wa_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS drafts_by_contact ON messages(contact) WHERE state='draft';
    CREATE INDEX IF NOT EXISTS unread_by_contact ON messages(contact,created) WHERE direction='in' AND seen=0;
    UPDATE message_files SET wa_state='uncertain' WHERE wa_state='sending';
    UPDATE messages SET voice_state='recognize_error' WHERE voice_state='recognizing';
    UPDATE messages SET voice_state='translate_error' WHERE voice_state='translating';`);
  // WhatsApp timestamps have seconds precision; order live messages when the local app records them.
  const recordTime = id => one('SELECT max(?, coalesce(max(created), 0) + 1) AS stamp FROM messages WHERE contact=?', Date.now(), id).stamp;
  const contact = id => one('SELECT * FROM contacts WHERE id=?', id) ?? (() => { throw fail(404, 'Контакт не найден.'); })();
  const message = id => one('SELECT * FROM messages WHERE id=?', id) ?? (() => { throw fail(404, 'Сообщение не найдено.'); })();
  const lane = id => {
    const row = one('SELECT id,pos FROM lanes WHERE id=?', id);
    if (!row) throw fail(404, 'Колонка не найдена.');
    return row;
  };
  const routeFor = c => c.group_jid ? 'whatsapp' : c.channel_pin || one("SELECT channel FROM messages WHERE contact=? AND direction='in' ORDER BY created DESC LIMIT 1", c.id)?.channel || (c.number ? 'whatsapp' : 'email');
  const addressFor = (c, channel) => channel === 'email' ? c.email : c.group_jid || c.number;
  const assertOpen = c => { if (c.closed) throw fail(409, 'Переписка закрыта и доступна только в архиве.'); };
  const mergeCards = `SELECT id,name,number,email,lane,left_lang,right_lang
    FROM contacts WHERE closed IS NULL AND group_jid IS NULL`;
  const aiLocked = id => !!contact(id).ai_locked;
  function requireAI(row) {
    if (row.ai_locked || aiLocked(row.contact)) throw fail(409,'В этой переписке ИИ выключен.');
  }
  function setAILocked(id, locked) {
    run('UPDATE contacts SET ai_locked=? WHERE id=?', Number(locked), id);
    if (!locked) return;
    // Keep originals, but ignore replies from translation requests already in flight.
    run("UPDATE messages SET state='received' WHERE contact=? AND state='translating'",id);
    run("UPDATE messages SET voice_state='ready' WHERE contact=? AND voice_state='translating'",id);
  }
  const groupContact = (jid, timestamp = Number.MAX_SAFE_INTEGER) => one('SELECT * FROM contacts WHERE group_jid=? AND group_since<=?',jid,timestamp);
  const languageDefaults = validLanguage(initialPrimaryLanguage) ? { ...defaultLanguagePreferences,primary:initialPrimaryLanguage } : defaultLanguagePreferences;
  const languagePreferences = () => JSON.parse(one("SELECT value FROM settings WHERE name='language_preferences'")?.value ?? 'null') ||
    languageDefaults;
  const readingLanguage = (c,source,preferred) =>
    c.group_jid && languagePreferences().fluent.includes(source) ? source : preferred;
  function setDetectedLanguage(c, detected) {
    if (c.right_lang || !validLanguage(detected)) return;
    const { primary, fluent } = languagePreferences();
    c.left_lang = c.left_lang_manual ? c.left_lang : fluent.includes(detected) ? detected : primary;
    c.right_lang = detected;
    run('UPDATE contacts SET left_lang=?,right_lang=? WHERE id=?', c.left_lang, c.right_lang, c.id);
  }
  const bookMatches = (number, email) => all('SELECT * FROM address_book WHERE number=? OR email=?', number ?? null, email ?? null);
  function bookAddition({ number, email }) {
    const matches = bookMatches(number, email);
    if (!matches.length) return {};
    const [entry] = matches;
    if (matches.length !== 1 || (number && entry.number && number !== entry.number) ||
        (email && entry.email && email !== entry.email)) return;
    if ((number && !entry.number) || (email && !entry.email)) return { entry };
  }
  // A backup may predate the entire contact. Keep only its lock until that address reappears.
  function applyRestoredLock(id) {
    const c = contact(id);
    const keys = [c.number,c.email,c.group_jid].map(address=>address ? 'restore_lock:'+address : null);
    if (!one('SELECT 1 FROM settings WHERE name IN (?,?,?)',...keys)) return c;
    setAILocked(id,true);
    run('DELETE FROM settings WHERE name IN (?,?,?)',...keys);
    return contact(id);
  }
  function ensureContact(number, email, name, otherLanguage = '', preferName = false) {
    const existing = all('SELECT * FROM contacts WHERE closed IS NULL AND (number=? OR email=?)', number, email);
    if (existing.length > 1) throw fail(409, 'Номер и почта уже принадлежат разным активным карточкам.');
    if (existing.length) {
      const found = existing[0];
      if ((number && found.number && number !== found.number) || (email && found.email && email !== found.email)) {
        throw fail(409, 'У этой карточки уже сохранён другой адрес или номер.');
      }
      if ((number && !found.number) || (email && !found.email) || (preferName && name && !found.name)) {
        run('UPDATE contacts SET number=coalesce(number,?), email=coalesce(email,?), name=? WHERE id=?',
          number, email, found.name || (preferName ? name : ''), found.id);
        return applyRestoredLock(found.id);
      }
      return found;
    }
    const id = randomUUID();
    const previous = one(`SELECT * FROM contacts WHERE closed IS NOT NULL AND (number=? OR email=?) ORDER BY closed_at DESC LIMIT 1`, number, email);
    if (previous) {
      if (!email && previous.email && !one('SELECT id FROM contacts WHERE closed IS NULL AND email=?', previous.email)) email = previous.email;
      if (!number && previous.number && !one('SELECT id FROM contacts WHERE closed IS NULL AND number=?', previous.number)) number = previous.number;
    }
    const { primary, fluent } = languagePreferences();
    run('INSERT INTO contacts(id,number,email,name,lane,created,left_lang,right_lang,left_lang_manual,ai_locked) VALUES (?,?,?,?,?,?,?,?,?,?)', id,
      number, email, (preferName && name) || previous?.name || name, one('SELECT id FROM lanes ORDER BY pos LIMIT 1').id, Date.now(),
      previous?.right_lang || previous?.left_lang_manual ? previous.left_lang : fluent.includes(otherLanguage) ? otherLanguage : primary,
      previous?.right_lang || otherLanguage, previous?.left_lang_manual || 0, previous?.ai_locked || 0);
    return applyRestoredLock(id);
  }
  function draftAt(id, revision) {
    const row = message(id);
    if (row.direction !== 'out' || row.state !== 'draft' || row.revision !== revision) {
      throw fail(409, 'Черновик уже изменился или отправлен.');
    }
    assertOpen(contact(row.contact));
    return row;
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function voiceState(voice, files, left, right) {
    if (!voice) return null;
    if (!files.length) return 'unavailable';
    return right && left === right ? 'audio' : 'recognizing';
  }
  function receivedText(body, hasOtherContent) {
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text && !hasOtherContent) throw fail(400, 'Сообщение пустое.');
    return text;
  }
  function draftText(body, hasFile) {
    if (body == null && hasFile) return '';
    if (typeof body !== 'string' || body.length > 4000 || (!hasFile && !body.trim())) throw fail(400, 'Введи сообщение до 4000 символов или прикрепи файл.');
    return body;
  }
  function replyTarget(c, id) {
    if (id == null) return null;
    const row = typeof id === 'string' && one("SELECT * FROM messages WHERE id=? AND contact=? AND direction='in'", id, c.id);
    if (!row) throw fail(409, 'Сообщение для ответа не найдено в этой переписке.');
    const address = addressFor(c, row.channel);
    if (!address || (row.address && row.address !== address)) throw fail(409, 'Адрес сообщения отличается от адреса карточки.');
    if (row.channel === 'whatsapp' && !row.provider_id) throw fail(409, 'Не найден оригинал сообщения в WhatsApp.');
    return row;
  }
  // Match a remote reply only to a local message. Never trust a quoted body from the wire.
  function localReplyId(c, channel, address, providerId) {
    if (typeof providerId !== 'string' || !providerId) return null;
    return one('SELECT id FROM messages WHERE contact=? AND channel=? AND address=? AND provider_id=?',
      c.id,channel,address,providerId)?.id ?? null;
  }
  function translationHistory(row) {
    requireAI(row);
    // A draft can predate the latest incoming message. A retry of a received message
    // must not look ahead to messages that came after it.
    const before = row.state === 'draft' ? Number.MAX_SAFE_INTEGER : row.created;
    const scope = [row.contact,row.channel,row.address,before];
    const eligible = `SELECT id,direction,group_participant,group_sender,
      CASE WHEN direction='in' THEN right_text
           WHEN external=1 OR left_lang=right_lang THEN left_text ELSE right_text END AS body
      FROM messages WHERE contact=? AND channel=? AND address IS ? AND created<? AND ai_locked=0
      AND (direction='in' OR (direction='out' AND state IN ('sent','delivered','read')))
      AND body<>''`;
    const recent = all(eligible+' ORDER BY created DESC,rowid DESC LIMIT 3', ...scope).reverse();
    if (row.reply_to && !recent.some(item => item.id === row.reply_to)) {
      const target = one(eligible+' AND id=?', ...scope,row.reply_to);
      if (target) recent.unshift(target);
    }
    return recent;
  }
  function assertDraftRoute(row, current, localEdit = false) {
    // A local edit can finish saving after a lock change; never send across that change.
    if (!localEdit && row.ai_locked !== current.ai_locked) throw fail(409,'Черновик уже изменился или отправлен.');
    const channel = replyTarget(current, row.reply_to)?.channel ?? routeFor(current);
    if (row.channel !== channel || row.left_lang !== current.left_lang || row.right_lang !== current.right_lang ||
        row.address !== addressFor(current, row.channel)) throw fail(409, 'Канал или язык изменился. Сначала обнови предпросмотр.');
  }
  const validFile = file => Buffer.isBuffer(file?.content) && file.content.length > 0 && file.content.length <= maxFileBytes;
  function saveFile(contactId, input, listed = 1) {
    if (!validFile(input)) throw fail(400, 'Вложение должно быть непустым и не больше 10 МБ.');
    const { content } = input;
    const mime = previewType(content) || (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(input.mime || '') ? input.mime : 'application/octet-stream');
    const file = { id:randomUUID(), name:fileName(input.name), size:content.length };
    run('INSERT INTO files(id,contact,name,mime,size,content,listed) VALUES (?,?,?,?,?,?,?)',
      file.id, contactId, file.name, mime, file.size, content, listed);
    return file;
  }
  function storedFile(contactId, id) {
    const row = one('SELECT id,name,mime,content FROM files WHERE contact=? AND id=?', contactId, id);
    if (!row) throw fail(404, 'Файл не найден в этой карточке.');
    return { ...row, content:Buffer.from(row.content) };
  }
  const draftFiles = id => all('SELECT file FROM message_files WHERE message=? ORDER BY rowid', id).map(row => row.file);
  const attachmentInfo = id => all('SELECT f.id,f.name,f.size FROM message_files mf JOIN files f ON f.id=mf.file WHERE mf.message=? ORDER BY mf.rowid', id);
  const pruneUnlinked = files => {
    for (const file of files) run('DELETE FROM files WHERE id=? AND listed=0 AND NOT EXISTS (SELECT 1 FROM message_files WHERE file=?)', file, file);
  };
  function withFiles(rows) {
    const byId = new Map(rows.map(row => [row.id,row]));
    for (const {message:id,wa_state,...file} of all(`SELECT mf.message,mf.wa_state,f.id,f.name,f.size
        FROM message_files mf JOIN files f ON f.id=mf.file
        WHERE mf.message IN (SELECT value FROM json_each(?)) ORDER BY mf.rowid`,JSON.stringify([...byId.keys()]))) {
      (byId.get(id).files ??= []).push(wa_state ? {...file,state:wa_state} : file);
    }
    return rows;
  }
  function chatPage(id,{before,after,from,tail}) {
    // Use the same tie-breaker as the timeline, including merged conversations.
    const scope = "FROM messages WHERE contact=? AND state!='draft'";
    const cursor = before || after || from;
    let anchor = cursor && one('SELECT created,rowid FROM messages WHERE contact=? AND id=?',id,cursor);
    if (cursor && !anchor) throw fail(404,'Сообщение не найдено.');
    let rows, older, newer;
    if (!anchor && !tail) {
      const unread = one("SELECT created,rowid FROM messages WHERE contact=? AND direction='in' AND seen=0 ORDER BY created,rowid LIMIT 1",id);
      if (unread && one(`SELECT 1 ${scope} AND (created,rowid)>(?,?) LIMIT 1 OFFSET 99`,id,unread.created,unread.rowid)) anchor = unread;
    }
    if (anchor && !before) {
      rows = all(`SELECT * ${scope} AND (created,rowid)${after ? '>' : '>='}(?,?) ORDER BY created,rowid LIMIT 101`,id,anchor.created,anchor.rowid);
      newer = rows.length > 100;
      if (newer) rows.pop();
      older = !!after || !!one(`SELECT 1 ${scope} AND (created,rowid)<(?,?) LIMIT 1`,id,anchor.created,anchor.rowid);
    } else {
      rows = anchor ? all(`SELECT * ${scope} AND (created,rowid)<(?,?) ORDER BY created DESC,rowid DESC LIMIT 101`,id,anchor.created,anchor.rowid)
        : all(`SELECT * ${scope} ORDER BY created DESC,rowid DESC LIMIT 101`,id);
      older = rows.length > 100;
      if (older) rows.pop();
      rows.reverse();
      newer = !!anchor;
    }
    const drafts = all("SELECT * FROM messages WHERE contact=? AND state='draft' ORDER BY created,rowid",id);
    const visible = new Set(rows.map(r=>r.id));
    const quoted = [...new Set([...rows,...drafts].map(r=>r.reply_to).filter(key=>key && !visible.has(key)))];
    const replies = quoted.length ? all(`SELECT id,contact,direction,channel,external,subject,voice_state,
      substr(left_text,1,180) AS left_text,substr(right_text,1,180) AS right_text FROM messages
      WHERE contact=? AND id IN (SELECT value FROM json_each(?))`,id,JSON.stringify(quoted)) : [];
    withFiles([...rows,...drafts,...replies]);
    return {messages:[...rows,...drafts].sort((a,b)=>a.created-b.created),older,newer,replies};
  }
  function syncWhatsAppBatch(id) {
    const parts = all('SELECT wa_state FROM message_files WHERE message=? AND wa_id IS NOT NULL', id).map(row => row.wa_state);
    if (!parts.length) return false;
    const state = parts.every(part => part === 'read') ? 'read' :
      parts.every(part => ['delivered','read'].includes(part)) ? 'delivered' :
      parts.every(part => ['sent','delivered','read'].includes(part)) ? 'sent' :
      parts.includes('sending') ? 'sending' : parts.every(part => part === 'failed') ? 'failed' : 'uncertain';
    run('UPDATE messages SET state=? WHERE id=?', state, id);
    return true;
  }
  return {
    close: () => db.close(),
    aiLocked, requireAI, translationHistory,
    hasPrivateMail: id => !!one("SELECT 1 FROM messages WHERE contact=? AND channel='email' AND ai_locked=1 LIMIT 1",id),
    setAILocked(id, locked) {
      assertOpen(contact(id));
      if (typeof locked !== 'boolean') throw fail(400,'Запрос не распознан.');
      transaction(() => setAILocked(id,locked));
    },
    trackDailySends(now = () => new Date()) {
      db.function('send_day', () => {
        const date = now();
        return [date.getFullYear(),date.getMonth()+1,date.getDate()].join('-');
      });
      // Only the store build installs this connection-local trigger. One logical
      // message can have several files and multiple (sometimes late) receipts.
      db.exec(`
        CREATE TABLE IF NOT EXISTS daily_sends (id TEXT PRIMARY KEY, day TEXT NOT NULL);
        CREATE TEMP TRIGGER count_send AFTER UPDATE OF state ON messages
        WHEN NEW.direction='out' AND NEW.external=0 AND NEW.state IN ('sent','delivered','read')
          AND OLD.state IN ('sending','uncertain')
        BEGIN
          DELETE FROM daily_sends WHERE day<>send_day();
          INSERT OR IGNORE INTO daily_sends VALUES (NEW.id,send_day());
        END;
        CREATE TEMP TRIGGER failed_send AFTER UPDATE OF state ON messages
        WHEN NEW.state='failed' BEGIN
          DELETE FROM daily_sends WHERE id=NEW.id;
        END;
      `);
      return () => one('SELECT count(*) AS n FROM daily_sends WHERE day=send_day()').n;
    },
    codexConfigured: () => ['codex','device'].includes(one("SELECT value FROM settings WHERE name='translator'")?.value),
    authSource: () => one("SELECT value FROM settings WHERE name='translator'")?.value === 'device' ? 'device' : 'local',
    setCodexConfigured(enabled, source = 'local') { run("INSERT OR REPLACE INTO settings VALUES ('translator', ?)", enabled ? source === 'device' ? 'device' : 'codex' : 'off'); },
    getSetting: name => one('SELECT value FROM settings WHERE name=?', name)?.value,
    setSetting: (name, value) => run('INSERT OR REPLACE INTO settings VALUES (?,?)', name, value),
    languagePreferences,
    setLanguagePreferences({ primary, fluent }) {
      if (!validLanguage(primary) || !Array.isArray(fluent) || fluent.length > Object.keys(languages).length ||
          !fluent.every(validLanguage)) throw fail(400, 'Выбери языки из списка.');
      const prefs = { primary, fluent:[...new Set(fluent)].filter(lang => lang !== primary) };
      run("INSERT OR REPLACE INTO settings VALUES ('language_preferences',?)", JSON.stringify(prefs));
      return prefs;
    },
    account: () => one('SELECT account FROM binding WHERE slot=1')?.account,
    bind(number) {
      run('INSERT OR IGNORE INTO binding VALUES (1, ?)', number);
      return one('SELECT account FROM binding WHERE slot=1').account === number;
    },
    board(query = '', view = 'pipeline', status = 'all') {
      const q = query.trim().normalize('NFKC').toLowerCase();
      const digits = q.replace(/[\s()\-]/g, '');
      const archiveFilters = { all:'c.group_since IS NULL', active:'c.closed IS NULL AND c.group_jid IS NULL', closed:'c.closed IS NOT NULL',
        disconnected:'c.group_jid IS NOT NULL AND c.group_since IS NULL',
        completed:"c.closed='completed'", cancelled:"c.closed='cancelled'" };
      const filter = view === 'archive' ? (Object.hasOwn(archiveFilters,status) ? archiveFilters[status] : archiveFilters.all)
        : view === 'groups' ? 'c.group_jid IS NOT NULL' : activeChats;
      return {
        lanes: all(`SELECT l.*, coalesce(c.total,0) AS total FROM lanes l LEFT JOIN (
          SELECT lane,count(*) AS total FROM contacts c WHERE ${activeChats} GROUP BY lane
        ) c ON c.lane=l.id ORDER BY l.pos`),
        contacts: all(`SELECT c.id,c.number,c.email,c.name,c.lane,c.closed,c.closed_at,c.created,c.group_jid,c.group_since,
          m.channel,m.direction,substr(m.left_text,1,240) AS left_text,substr(m.right_text,1,240) AS right_text,
          m.voice_state,m.mail_notice,m.group_sender,m.created AS last_at,
          (SELECT count(*) FROM messages u WHERE u.contact=c.id AND u.direction='in' AND u.seen=0) AS unread
          FROM contacts c LEFT JOIN messages m ON m.id=(SELECT id FROM messages
            WHERE contact=c.id AND (direction='in' OR state IN ('sent','delivered','read'))
            ORDER BY created DESC,rowid DESC LIMIT 1)
          WHERE (${filter})
          AND (?='' OR instr(fold(c.name),?) OR (?<>'' AND instr(c.number,?)) OR instr(c.email,?) OR EXISTS (
            SELECT 1 FROM messages s WHERE s.contact=c.id AND
            (s.direction='in' OR s.state IN ('sent','delivered','read')) AND
            (instr(fold(s.left_text),?) OR instr(fold(s.right_text),?) OR instr(fold(s.subject),?))))
          ORDER BY coalesce(c.closed_at,m.created,c.created) DESC,m.rowid DESC,c.rowid DESC`, q, q, digits, digits, q, q, q, q),
      };
    },
    groupEnabled(jid,timestamp) { return !!groupContact(jid,timestamp); },
    enableGroup({ jid,name }, right) {
      if (!isGroupJid(jid) || !validLanguage(right)) throw fail(400,'Выбери группу и язык ответа.');
      const current = one('SELECT * FROM contacts WHERE group_jid=?',jid);
      if (current?.group_since != null) return current;
      const since = Date.now();
      const title = String(name || jid).slice(0,100);
      if (current) {
        run('UPDATE contacts SET name=?,right_lang=?,group_since=? WHERE id=?',title,right,since,current.id);
        return contact(current.id);
      }
      const id = randomUUID();
      run(`INSERT INTO contacts(id,name,lane,created,left_lang,right_lang,group_jid,group_since)
        VALUES (?,?,(SELECT id FROM lanes ORDER BY pos LIMIT 1),?,?,?,?,?)`,id,title,since,languagePreferences().primary,right,jid,since);
      return applyRestoredLock(id);
    },
    disableGroup(id) {
      if (!contact(id).group_jid) throw fail(404,'Группа не найдена.');
      if (one("SELECT id FROM messages WHERE contact=? AND state='sending'",id)) throw fail(409,'Дождись окончания отправки.');
      run('UPDATE contacts SET group_since=NULL WHERE id=?',id);
    },
    addLane(name, after) {
      const title = required(name, 48, 'Название');
      return transaction(() => {
        const pos = after === undefined ? one('SELECT max(pos)+1 AS pos FROM lanes').pos : lane(after).pos+1;
        // Move from the right edge so the unique position is always vacant.
        for (const row of all('SELECT id FROM lanes WHERE pos>=? ORDER BY pos DESC',pos)) {
          run('UPDATE lanes SET pos=pos+1 WHERE id=?',row.id);
        }
        const id = randomUUID();
        run('INSERT INTO lanes VALUES (?,?,?)',id,title,pos);
        return id;
      });
    },
    removeLane(id, destination, expected) {
      return transaction(() => {
        lane(id);
        const first = one('SELECT id FROM lanes WHERE id<>? ORDER BY pos LIMIT 1',id);
        if (!first) throw fail(409,'Последнюю колонку удалить нельзя.');
        const {total} = one(`SELECT count(*) AS total FROM contacts c WHERE lane=? AND ${activeChats}`,id);
        if (total !== expected) throw fail(409,'Количество карточек изменилось. Открой удаление заново.');
        if (total && (!destination || destination === id)) throw fail(400,'Выбери другую колонку.');
        const target = total ? lane(destination).id : first.id;
        // Archived chats and groups also reference a lane; leave their status and history intact.
        run('UPDATE contacts SET lane=? WHERE lane=?',target,id);
        run('DELETE FROM lanes WHERE id=?',id);
      });
    },
    renameLane(id, name) {
      lane(id);
      run('UPDATE lanes SET name=? WHERE id=?', required(name, 48, 'Название'), id);
    },
    createContact(number, name, email, otherLanguage = '') {
      if (!number?.trim?.() && !email?.trim?.()) throw fail(400, 'Укажи номер WhatsApp или адрес почты.');
      if (otherLanguage !== '' && !validLanguage(otherLanguage)) throw fail(400, 'Выбери язык из списка.');
      return ensureContact(number?.trim?.() ? phone(number) : null, email?.trim?.() ? emailAddress(email) : null,
        typeof name === 'string' ? name.trim().slice(0, 100) : '', otherLanguage);
    },
    addressBook(query = '') {
      const q = query.trim().normalize('NFKC').toLowerCase(), digits = q.replace(/[\s().-]/g,'');
      return all(`SELECT a.*,
        (SELECT id FROM contacts c WHERE c.closed IS NULL AND (c.number=a.number OR c.email=a.email)
          ORDER BY c.created,c.rowid LIMIT 1) AS chat_id
        FROM address_book a
        WHERE (?='' OR instr(fold(a.name),?) OR instr(a.email,?) OR (?<>'' AND instr(a.number,?)))
        ORDER BY fold(coalesce(nullif(a.name,''),a.email,a.number)),a.id`, q,q,q,digits,digits);
    },
    addressBookCandidates(contacts) { return contacts.filter(bookAddition); },
    saveAddressBook(contacts) {
      return transaction(() => {
        let saved = 0;
        for (const candidate of contacts) {
          const { name = '', number = null, email = null } = candidate;
          const change = bookAddition(candidate);
          if (!change) continue;
          if (change.entry) run('UPDATE address_book SET number=coalesce(number,?), email=coalesce(email,?) WHERE id=?',
            number,email,change.entry.id);
          else run('INSERT INTO address_book VALUES (?,?,?,?)',randomUUID(),name,number,email);
          saved++;
        }
        return saved;
      });
    },
    openAddressBookChat(id) {
      const entry = one('SELECT * FROM address_book WHERE id=?',id);
      if (!entry) throw fail(404,'Контакт не найден.');
      const { number,email,name } = entry;
      const active = one('SELECT * FROM contacts WHERE closed IS NULL AND (number=? OR email=?) ORDER BY created,rowid LIMIT 1',
        number,email);
      return active || ensureContact(number,email,name,'',true);
    },
    updateContact(id, changes) {
      const current = contact(id);
      assertOpen(current);
      const { name = current.name, lane: target = current.lane,
        left_lang: left = current.left_lang, right_lang: right = current.right_lang, channel_pin: pin = current.channel_pin } = changes;
      if (current.group_jid && (changes.number || changes.email || pin || !validLanguage(right))) {
        throw fail(400,'К группе нельзя добавить другой канал.');
      }
      const number = current.number || (changes.number ? phone(changes.number) : null);
      const email = current.email || (changes.email ? emailAddress(changes.email) : null);
      if (pin !== null && !((pin === 'whatsapp' && number) || (pin === 'email' && email))) throw fail(400, 'Сначала добавь адрес этого канала.');
      const duplicate = one('SELECT id FROM contacts WHERE closed IS NULL AND id<>? AND (number=? OR email=?)', id, number, email);
      if (duplicate) {
        const error = fail(409, 'Этот адрес уже используется другой карточкой.');
        error.mergePair = all(mergeCards + ' AND id IN (?,?) ORDER BY created,rowid', id, duplicate.id);
        throw error;
      }
      if (typeof name !== 'string' || name.length > 100) throw fail(400, 'Имя: до 100 символов.');
      if (!validLanguage(left) || (right !== '' && !validLanguage(right))) throw fail(400, 'Выбери язык из списка.');
      lane(target);
      run('UPDATE contacts SET name=?, lane=?, left_lang=?, right_lang=?, number=?, email=?, channel_pin=?, left_lang_manual=? WHERE id=?',
        name.trim(), target, left, right, number, email, pin, changes.left_lang !== undefined ? 1 : current.left_lang_manual, id);
      if (number !== current.number || email !== current.email) applyRestoredLock(id);
    },
    mergeCandidates(id) {
      const current = contact(id);
      assertOpen(current);
      if (current.group_jid) return [];
      return all(mergeCards + ' ORDER BY created,rowid');
    },
    mergeContacts(id, otherId, nameFrom) {
      if (typeof otherId !== 'string' || !otherId || id === otherId) throw fail(400, 'Выбери вторую карточку.');
      return transaction(() => {
        const current = contact(id), other = contact(otherId);
        if (current.group_jid || other.group_jid) throw fail(400,'Группу нельзя объединить с другой перепиской.');
        assertOpen(current);
        assertOpen(other);
        if ((current.number && other.number && current.number !== other.number) ||
            (current.email && other.email && current.email !== other.email)) {
          throw fail(409, 'В карточках разные номера WhatsApp или разные адреса почты. Чтобы не потерять адрес, объединение отменено.');
        }
        if (one("SELECT 1 FROM messages WHERE contact IN (?,?) AND state IN ('draft','sending')", id, otherId)) {
          throw fail(409, 'Сначала отправь или убери черновики и дождись окончания отправки в обеих карточках.');
        }
        if (one(`SELECT 1 FROM messages a JOIN messages b ON a.provider_id=b.provider_id
          WHERE a.contact=? AND b.contact=? LIMIT 1`, id, otherId)) {
          throw fail(409, 'В карточках есть сообщения с одинаковым идентификатором. Ничего не объединено.');
        }
        const winnerId = one('SELECT id FROM contacts WHERE id IN (?,?) ORDER BY created,rowid LIMIT 1', id, otherId).id;
        const [winner, otherCard] = winnerId === id ? [current, other] : [other, current];
        const namesDiffer = current.name && other.name && current.name !== other.name;
        if (namesDiffer && nameFrom !== id && nameFrom !== otherId) throw fail(400, 'Выбери, какое имя оставить.');
        const name = namesDiffer ? (nameFrom === id ? current.name : other.name) : winner.name || otherCard.name;
        run('UPDATE messages SET contact=? WHERE contact=?', winner.id, otherCard.id);
        run('UPDATE files SET contact=? WHERE contact=?', winner.id, otherCard.id);
        run('DELETE FROM contacts WHERE id=?', otherCard.id);
        run('UPDATE contacts SET name=?, number=?, email=? WHERE id=?',
          name, winner.number || otherCard.number, winner.email || otherCard.email, winner.id);
        if (winner.ai_locked || otherCard.ai_locked) setAILocked(winner.id,true);
        return { id:winner.id, removed:otherCard.id };
      });
    },
    exit(id, outcome, discard) {
      const c = contact(id);
      if (c.group_jid) throw fail(400,'Группу можно отключить в её чате.');
      if (one("SELECT id FROM messages WHERE contact=? AND state='sending'", id)) throw fail(409, 'Дождись окончания отправки.');
      if (outcome === 'delete') {
        transaction(() => { run('DELETE FROM messages WHERE contact=?', id); run('DELETE FROM contacts WHERE id=?', id); });
        return;
      }
      assertOpen(c);
      if (!['completed','cancelled'].includes(outcome)) throw fail(400, 'Неизвестное действие.');
      const drafts = all("SELECT id,revision FROM messages WHERE contact=? AND state='draft' ORDER BY id",id);
      if (drafts.length && discard === undefined) return {pendingDrafts:drafts};
      if (discard !== undefined && (!Array.isArray(discard) || discard.length !== drafts.length ||
          drafts.some((d,i) => d.id !== discard[i]?.id || d.revision !== discard[i]?.revision)))
        throw fail(409,'Черновик уже изменился или отправлен.');
      transaction(() => {
        for (const draft of drafts) {
          const files = draftFiles(draft.id);
          run('DELETE FROM messages WHERE id=?',draft.id);
          pruneUnlinked(files);
        }
        run('UPDATE contacts SET closed=?, closed_at=? WHERE id=?', outcome, Date.now(), id);
      });
    },
    sentMessage(id) { return withFiles([message(id)])[0]; },
    chat(id, page) {
      const c = contact(id);
      const history = page ? chatPage(id,page)
        : {messages:withFiles(all('SELECT * FROM messages WHERE contact=? ORDER BY created,rowid',id))};
      const fileCount = one('SELECT count(*) AS n FROM files WHERE contact=? AND listed=1',id).n;
      const files = page && !page.files && fileCount > 100 ? undefined :
        all('SELECT id,name,size FROM files WHERE contact=? AND listed=1 ORDER BY rowid DESC',id);
      return {contact:{...c,channel:routeFor(c)}, ...history, files, fileCount};
    },
    markRead(id, messageId) {
      const c = contact(id);
      const upto = typeof messageId === 'string' && one(
        "SELECT created FROM messages WHERE id=? AND contact=? AND direction='in'", messageId, id);
      if (!upto) throw fail(404, 'Входящее сообщение не найдено в этой переписке.');
      const through = Math.max(c.read_through, upto.created);
      transaction(() => {
        run("UPDATE messages SET seen=1 WHERE contact=? AND direction='in' AND seen=0 AND created<=?", id, upto.created);
        if (through > c.read_through) run('UPDATE contacts SET read_through=? WHERE id=?', through, id);
      });
      return { read_through:through };
    },
    addFile(id, input) { assertOpen(contact(id)); return saveFile(id, input); },
    file: storedFile,
    removeFile(id, file) {
      assertOpen(contact(id));
      if (one('SELECT 1 FROM message_files WHERE file=?', file)) run('UPDATE files SET listed=0 WHERE contact=? AND id=?', id, file);
      else run('DELETE FROM files WHERE contact=? AND id=?', id, file);
    },
    draft(contactId, body, attachments = [], previous, replyTo = null, voice = false) {
      const c = contact(contactId);
      assertOpen(c);
      const channel = replyTarget(c, replyTo)?.channel ?? routeFor(c);
      const existing = previous ? draftAt(previous.id, previous.revision) : null;
      if (existing && existing.contact !== c.id) throw fail(404, 'Черновик не найден в этой карточке.');
      const id = existing?.id || randomUUID();
      const keptFromGroup = existing ? draftFiles(id) : [];
      if (voice && (channel !== 'whatsapp' || body || attachments.length !== 1 ||
          (attachments[0].id && (existing?.voice_state !== 'audio' || !keptFromGroup.includes(attachments[0].id))))) {
        throw fail(400, 'Голосовое можно отправить только отдельно в WhatsApp.');
      }
      if (attachments.length > maxBatchFiles) throw fail(400, 'Можно прикрепить до 10 файлов к одному сообщению.');
      let total = 0;
      const saved = new Set();
      for (const file of attachments) {
        if (file.id) {
          if (saved.has(file.id)) throw fail(400, 'Один и тот же файл уже прикреплён.');
          const metadata = one('SELECT size FROM files WHERE contact=? AND id=? AND (listed=1 OR ?=1)', c.id, file.id, keptFromGroup.includes(file.id) ? 1 : 0);
          if (!metadata) throw fail(404, 'Файл не найден в списке этой карточки.');
          saved.add(file.id);
          total += metadata.size;
        } else {
          if (!validFile(file)) throw fail(400, 'Вложение должно быть непустым и не больше 10 МБ.');
          total += file.content.length;
        }
      }
      if (total > maxBatchBytes) throw fail(400, 'Все вложения вместе должны быть не больше 30 МБ.');
      const text = draftText(body, !!attachments.length);
      transaction(() => {
        if (existing) {
        const keep = previous.rightText !== undefined && existing.right_text && existing.left_text === text &&
          existing.left_lang === c.left_lang && existing.right_lang === c.right_lang &&
          !existing.ai_locked && !c.ai_locked && existing.reply_to === replyTo;
        if (keep && (typeof previous.rightText !== 'string' || !previous.rightText.trim() || previous.rightText.length > 16000))
          throw fail(400, 'Перевод: от 1 до 16000 символов.');
        run(`UPDATE messages SET left_text=?,right_text=?,left_lang=?,right_lang=?,ai_locked=?,channel=?,address=?,reply_to=?,revision=revision+1 WHERE id=?`,
          text, keep ? previous.rightText : '', c.left_lang, c.right_lang, c.ai_locked, channel, addressFor(c, channel), replyTo, id);
          run('DELETE FROM message_files WHERE message=?', id);
        } else {
          run(`INSERT INTO messages(id,contact,direction,left_text,right_text,left_lang,right_lang,ai_locked,state,created,channel,address,reply_to)
            VALUES (?,?,'out',?,'',?,?,?,'draft',?,?,?,?)`, id, c.id, text,
            c.left_lang, c.right_lang, c.ai_locked, recordTime(c.id), channel, addressFor(c, channel), replyTo);
        }
        for (const file of attachments) {
          run('INSERT INTO message_files(message,file) VALUES (?,?)', id, file.id || saveFile(c.id, file, 0).id);
        }
        if (voice || existing?.voice_state) run('UPDATE messages SET voice_state=? WHERE id=?',voice ? 'audio' : null,id);
        pruneUnlinked(keptFromGroup);
      });
      return { ...message(id), files:attachmentInfo(id) };
    },
    editDraft(id, revision, body) {
      if (draftAt(id, revision).voice_state) throw fail(400, 'Голосовое можно отправить только отдельно в WhatsApp.');
      run("UPDATE messages SET left_text=?, right_text='', revision=revision+1 WHERE id=?", draftText(body, !!draftFiles(id).length), id);
      return message(id);
    },
    deleteDraft(id, revision) {
      draftAt(id, revision);
      const files = draftFiles(id);
      transaction(() => {
        run('DELETE FROM messages WHERE id=?', id);
        pruneUnlinked(files);
      });
    },
    draftAt,
    delivery(row, checkRoute = false) {
      const c = contact(row.contact);
      if (c.group_jid && !c.group_since) throw fail(409,'Группа отключена в SameReply.');
      if (checkRoute || row.reply_to || row.ai_locked !== c.ai_locked) assertDraftRoute(row, c);
      const target = replyTarget(c, row.reply_to);
      const address = row.address || addressFor(c, row.channel);
      if (!address || address !== addressFor(c, row.channel)) throw fail(409, 'Адрес изменился. Создай новый черновик.');
      const thread = row.channel === 'email' ? (target
        ? { subject:target.subject, mail_id:target.mail_id, mail_refs:target.mail_refs }
        : one(`SELECT subject,mail_id,mail_refs FROM messages WHERE contact=? AND channel='email' AND direction='in'
          ORDER BY created DESC,rowid DESC LIMIT 1`, c.id))
        : target ? { id:target.provider_id, text:target.voice_state ? 'Голосовое сообщение' : target.right_text.slice(0,4000),
          ...(target.group_participant ? { participant:target.group_participant } : {}) } : undefined;
      const files = draftFiles(row.id).map(file => storedFile(c.id, file));
      if (row.voice_state === 'audio') files[0].voice = true;
      return { address, thread, files };
    },
    translationParts(row, fingerprint) {
      const saved = one('SELECT parts FROM draft_translations WHERE draft=? AND left_lang=? AND right_lang=?',
        row.id, row.left_lang, row.right_lang);
      const value = saved && JSON.parse(saved.parts);
      return value?.fingerprint === fingerprint && Array.isArray(value?.parts) ? value.parts : [];
    },
    saveTranslation(id, revision, translation, parts, fingerprint, corrected) {
      const row = draftAt(id, revision);
      requireAI(row);
      transaction(() => {
        const left = corrected === undefined ? row.left_text : draftText(corrected,false);
        const right = row.left_lang === row.right_lang ? '' : required(translation,16000,'Перевод');
        run('UPDATE messages SET left_text=?,right_text=?,revision=revision+1 WHERE id=?',left,right,id);
        if (parts) run('INSERT OR REPLACE INTO draft_translations VALUES (?, ?, ?, ?)', id, row.left_lang, row.right_lang, JSON.stringify({fingerprint,parts}));
        else run('DELETE FROM draft_translations WHERE draft=?', id);
      });
      return message(id);
    },
    editTranslation(id, revision, text) {
      const row = draftAt(id, revision);
      assertDraftRoute(row, contact(row.contact), true);
      if (!row.right_text || row.left_lang === row.right_lang) throw fail(409, 'Сначала подготовь сообщение на языке собеседника.');
      if (typeof text !== 'string' || !text.trim() || text.length > 16000) throw fail(400, 'Перевод: от 1 до 16000 символов.');
      run('UPDATE messages SET right_text=?, revision=revision+1 WHERE id=?', text, id);
      return message(id);
    },
    claim(id, revision, providerId, checkRoute = false) {
      const row = draftAt(id, revision);
      const c = contact(row.contact);
      if (checkRoute || row.reply_to || row.ai_locked !== c.ai_locked) assertDraftRoute(row, c);
      const files = draftFiles(id);
      if (!outgoingText(row) && (row.left_text.trim() || !files.length)) throw fail(409, 'Сначала подготовь сообщение на языке собеседника.');
      transaction(() => {
        if (Array.isArray(providerId)) {
          if (row.channel !== 'whatsapp' || providerId.length < 2 || providerId.length !== files.length) throw new Error('Invalid WhatsApp receipt list');
          files.forEach((file, i) => run("UPDATE message_files SET wa_id=?, wa_state='sending' WHERE message=? AND file=?", providerId[i], id, file));
        }
        run("UPDATE messages SET state='sending',provider_id=?,created=? WHERE id=?",
          Array.isArray(providerId) ? providerId[0] : providerId, recordTime(row.contact), id);
        run('DELETE FROM draft_translations WHERE draft=?', id);
      });
      return { ...row, number: contact(row.contact).number };
    },
    sent(id) {
      transaction(() => {
        run(`UPDATE files SET listed=1 WHERE id IN (SELECT file FROM message_files WHERE message=? AND wa_state='sending')`, id);
        run("UPDATE message_files SET wa_state='sent' WHERE message=? AND wa_state='sending'", id);
        if (syncWhatsAppBatch(id)) return;
        if (run("UPDATE messages SET state='sent' WHERE id=? AND state='sending'", id).changes) {
          run('UPDATE files SET listed=1 WHERE id IN (SELECT file FROM message_files WHERE message=?)', id);
        }
      });
    },
    restoreRejectedEmailDraft(row) {
      run("UPDATE messages SET state='draft',provider_id=NULL,created=? WHERE id=? AND channel='email' AND state='sending'", row.created, row.id);
    },
    uncertain(id) {
      transaction(() => {
        run("UPDATE message_files SET wa_state='uncertain' WHERE message=? AND wa_state='sending'", id);
        if (!syncWhatsAppBatch(id)) run("UPDATE messages SET state='uncertain' WHERE id=? AND state='sending'", id);
      });
    },
    receipt(providerId, state) {
      if (!['sent','delivered','read','failed'].includes(state)) return;
      return transaction(() => {
        const part = one('SELECT message,file,wa_state FROM message_files WHERE wa_id=?', providerId);
        if (part) {
          const changes = run(`UPDATE message_files SET wa_state=? WHERE wa_id=?
            AND (wa_state IN ('sending','uncertain','sent') OR (?='read' AND wa_state='delivered')) AND wa_state<>?`,
            state, providerId, state, state).changes;
          if (changes) {
            if (state !== 'failed' && ['sending','uncertain'].includes(part.wa_state)) run('UPDATE files SET listed=1 WHERE id=?', part.file);
            syncWhatsAppBatch(part.message);
          }
          return changes;
        }
        if (state !== 'failed') run(`UPDATE files SET listed=1 WHERE id IN (
          SELECT mf.file FROM message_files mf JOIN messages m ON m.id=mf.message
          WHERE m.direction='out' AND m.channel='whatsapp' AND m.provider_id=? AND m.state IN ('sending','uncertain'))`, providerId);
        const changes = run(`UPDATE messages SET state=? WHERE direction='out' AND channel='whatsapp' AND provider_id=?
          AND (state IN ('sending','uncertain','sent') OR (?='read' AND state='delivered')) AND state<>?`,
          state, providerId, state, state).changes;
        return changes;
      });
    },
    inbound({ number, email, group, participant, timestamp, name, body, providerId, replyProviderId, subject = null, mailId = null, references = null, files = [], missingFiles = 0, voice, mailNotice, replayed }) {
      const selectedGroup = group && Number.isSafeInteger(timestamp) && groupContact(group,timestamp);
      if (group && !selectedGroup) return null;
      const channel = email ? 'email' : 'whatsapp';
      const address = selectedGroup ? group : email ? emailAddress(email) : phone(number);
      if (one(`SELECT m.id FROM messages m JOIN contacts c ON c.id=m.contact WHERE m.provider_id=? AND m.channel=?
        AND m.direction='in' AND coalesce(m.address,c.number,c.email)=?`, providerId, channel, address)) return null;
      const accepted = files.filter(validFile);
      const missing = missingFiles + files.length - accepted.length;
      const text = receivedText(body, accepted.length > 0 || missing > 0 || !!mailNotice);
      const tel = email ? null : address, mail = email ? address : null;
      const sender = typeof name === 'string' ? name.trim().slice(0,100) : '';
      const savedName = !selectedGroup && bookMatches(tel,mail)[0]?.name;
      const c = selectedGroup || ensureContact(tel,mail,savedName || sender,'',!!savedName);
      const id = randomUUID();
      return transaction(() => {
        if (!c.right_lang && text) setDetectedLanguage(c, detectLanguage(text.slice(0,4000)));
        const right = selectedGroup && text ? detectLanguage(text.slice(0,4000)) || c.right_lang : c.right_lang;
        const left = readingLanguage(c,right,c.left_lang);
        const locked = c.ai_locked || (email && replayed ? 1 : 0);
        const translate = !locked && !voice && text && text.length <= maxIncomingTranslationChars && right && right !== left;
        const changed = run(`INSERT INTO messages(id,contact,direction,left_text,right_text,left_lang,right_lang,state,provider_id,created,
          channel,address,subject,mail_id,mail_refs,missing_files,voice_state,mail_notice,group_sender,group_participant,ai_locked,reply_to)
          VALUES (?,?,'in','',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(contact,provider_id) DO NOTHING`,
        id, c.id, text, left, right, translate ? 'translating' : 'received', providerId, recordTime(c.id),
          channel, address, subject, mailId, references, missing, voiceState(voice,accepted,left,right),
        mailNotice || null, selectedGroup ? sender : null, selectedGroup ? participant || null : null,locked,
        localReplyId(c,channel,address,replyProviderId)).changes;
        if (!changed) return null;
        for (const file of accepted) run('INSERT INTO message_files(message,file) VALUES (?,?)', id, saveFile(c.id, file).id);
        return message(id);
      });
    },
    externalWhatsApp({ number, group, timestamp, body, providerId, replyProviderId, files = [], missingFiles = 0, voice }) {
      if (!providerId || one("SELECT id FROM messages WHERE channel='whatsapp' AND direction='out' AND provider_id=?", providerId) ||
          one('SELECT 1 FROM message_files WHERE wa_id=?', providerId)) return null;
      const c = group ? Number.isSafeInteger(timestamp) && groupContact(group,timestamp)
        : one('SELECT * FROM contacts WHERE number=? AND closed IS NULL',phone(number));
      if (!c) return null;
      const accepted = files.filter(validFile);
      const missing = missingFiles + files.length - accepted.length;
      const text = receivedText(body, accepted.length > 0 || missing > 0);
      return transaction(() => {
        const id = randomUUID();
        const address = addressFor(c,'whatsapp');
        run(`INSERT INTO messages(id,contact,direction,left_text,right_text,left_lang,right_lang,state,provider_id,created,channel,address,external,missing_files,voice_state,ai_locked,reply_to)
          VALUES (?,?,'out',?,'',?,?,'sent',?,?,'whatsapp',?,1,?,?,?,?)`,
        id, c.id, text, voice ? c.left_lang : detectLanguage(text.slice(0,4000)), voice ? c.right_lang : '',
        providerId, recordTime(c.id), address, missing, voiceState(voice,accepted,c.left_lang,c.right_lang),c.ai_locked,
        localReplyId(c,'whatsapp',address,replyProviderId));
        for (const file of accepted) run('INSERT INTO message_files(message,file) VALUES (?,?)', id, saveFile(c.id, file).id);
        return message(id);
      });
    },
    startIncomingTranslation(id) {
      const row = message(id);
      requireAI(row);
      if (row.direction !== 'in' || row.state !== 'translate_error') throw fail(409, 'Повторный перевод сейчас недоступен.');
      run("UPDATE messages SET state='translating' WHERE id=?", id);
      return row;
    },
    finishIncomingTranslation(id, text) {
      // null means only quoted mail remained, not a failed translation.
      const state = text || text === null ? 'received' : 'translate_error';
      run("UPDATE messages SET left_text=?, state=? WHERE id=? AND state='translating'", text || '', state, id);
    },
    dictationLanguage(id) {
      const c = contact(id);
      assertOpen(c);
      return c.left_lang;
    },
    voiceAudio(row) {
      const file = one('SELECT f.content FROM message_files mf JOIN files f ON f.id=mf.file WHERE mf.message=?', row.id);
      if (!file) throw fail(404, 'Аудиозапись не найдена.');
      return Buffer.from(file.content);
    },
    finishVoiceRecognition(id, result, allowTranslation = true, proofread = false) {
      return transaction(() => {
        const row = one("SELECT * FROM messages WHERE id=? AND voice_state='recognizing'", id);
        if (!row) return;
        if (!result) {
          run("UPDATE messages SET voice_state='recognize_error' WHERE id=?", id);
          return;
        }
        const { text, language } = result;
        const source = validLanguage(language) ? language : '';
        const inbound = row.direction === 'in';
        const c = contact(row.contact);
        if (inbound && !row.right_lang) setDetectedLanguage(c, source);
        const target = inbound ? readingLanguage(c,source,!row.right_lang ? c.left_lang : row.left_lang) :
          source === row.left_lang ? row.right_lang : row.left_lang;
        const translate = allowTranslation && text.length <= maxIncomingTranslationChars &&
          !row.ai_locked && !c.ai_locked && !!(source && target && source !== target);
        run('UPDATE messages SET left_text=?, right_text=?, left_lang=?, right_lang=?, voice_state=? WHERE id=?',
          inbound ? '' : text, inbound ? text : '', inbound ? target : source, inbound ? source : target,
          translate ? 'translating' : 'ready', id);
        if (translate) return message(id);
        if (proofread && source && !row.ai_locked && !c.ai_locked && text.length <= maxIncomingTranslationChars)
          return {...message(id),proofOnly:true};
      });
    },
    finishVoiceTranslation(id, text, transcript, proofOnly = false) {
      if (proofOnly && !transcript) return;
      run(`UPDATE messages SET left_text=CASE WHEN direction='in' THEN ? ELSE COALESCE(?,left_text) END,
        right_text=CASE WHEN direction='out' THEN ? ELSE COALESCE(?,right_text) END, voice_state=?
        WHERE id=? AND voice_state=? AND ai_locked=0`,
        text, transcript ?? null, text, transcript ?? null, text || proofOnly ? 'ready' : 'translate_error',
        id, proofOnly ? 'ready' : 'translating');
    },
    retryVoice(id) {
      const row = message(id);
      assertOpen(contact(row.contact));
      if (row.voice_state === 'translate_error') requireAI(row);
      const localOnly = row.voice_state === 'audio' || row.left_lang === row.right_lang || (row.direction === 'out' && !row.external);
      const next = (row.direction === 'in' || ['sent','delivered','read'].includes(row.state)) &&
        { audio:'recognizing', recognize_error:'recognizing', translate_error:'translating' }[row.voice_state];
      if (!next) throw fail(409, 'Повторная обработка голосового сейчас недоступна.');
      run('UPDATE messages SET voice_state=? WHERE id=?', next, id);
      return { ...row, voice_state:next, localOnly };
    },
  };
}
