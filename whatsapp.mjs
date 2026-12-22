import { createDecipheriv, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import makeWASocket, {
  Browsers, BufferJSON, DisconnectReason, S_WHATSAPP_NET, decodePatches, decodeSyncdSnapshot, fetchLatestWaWebVersion,
  generateMessageIDV2, getBinaryNodeChild, getBinaryNodeChildren, getMediaKeys, initAuthCreds, jidDecode,
  newLTHashState, normalizeMessageContent, proto, useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { fail, isGroupJid } from './store.mjs';
import { maxFileBytes } from './attachments.mjs';
import { readSecret, writeSecret } from './credentials.mjs';

const numberFor = jid => {
  const parsed = jidDecode(jid || '');
  return parsed?.server === 's.whatsapp.net' && /^[1-9]\d{7,14}$/.test(parsed.user) ? `+${parsed.user}` : '';
};

// Adapted from Outreach's inbound parser. Here a new direct sender creates a card.
export async function downloadAttachment(media, kind, request = fetch) {
  const url = URL.parse(media.url || 'https://mmg.whatsapp.net');
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
      !/^(?:[a-z0-9-]+\.)*whatsapp\.net$/i.test(url.hostname) ||
      (!media.directPath && !media.url) || (media.directPath && !/^\/(?![/\\])[^\\\r\n]+$/.test(media.directPath))) {
    throw new Error('Invalid WhatsApp media address');
  }
  const target = media.directPath ? new URL(media.directPath, url.origin) : url;
  if (target.origin !== url.origin || target.username || target.password) throw new Error('Invalid WhatsApp media address');
  // Baileys does not pass its download options for redirects or deadlines to fetch.
  const response = await request(target, {
    redirect:'error', signal:AbortSignal.timeout(15000), headers:{ Origin:'https://web.whatsapp.com' },
  });
  if (!response.ok || !response.body) throw new Error('Could not download WhatsApp attachment');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxFileBytes + 26) throw new Error('Media too large');
    chunks.push(chunk);
  }
  const packed = Buffer.concat(chunks);
  if (packed.length < 26 || (packed.length - 10) % 16) throw new Error('Invalid media length');
  const encrypted = packed.subarray(0, -10);
  const { cipherKey, iv, macKey } = await getMediaKeys(media.mediaKey, kind);
  const mac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10);
  if (!timingSafeEqual(mac, packed.subarray(-10))) throw new Error('Invalid media signature');
  const decipher = createDecipheriv('aes-256-cbc', cipherKey, iv);
  const content = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  if (content.length > maxFileBytes) throw new Error('Media too large');
  if (media.fileSha256?.length && !createHash('sha256').update(content).digest().equals(Buffer.from(media.fileSha256))) {
    throw new Error('Media checksum mismatch');
  }
  return content;
}

export async function incomingMessage({ key, message, messageTimestamp, pushName }, resolveLid, download = downloadAttachment, acceptOwn = false, groupEnabled) {
  if (!key?.id || (key.fromMe && !acceptOwn)) return;
  const timestamp = Number(messageTimestamp) * 1000;
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return;
  const group = isGroupJid(key.remoteJid) ? key.remoteJid : null;
  if (group ? !groupEnabled?.(group,timestamp) : !/@(?:s\.whatsapp\.net|lid)$/.test(key.remoteJid || '')) return;
  if (key.fromMe && message?.ephemeralMessage) return;
  const number = group ? '' : numberFor(key.remoteJidAlt) || numberFor(key.remoteJid) ||
    numberFor(await Promise.resolve().then(() => resolveLid(key.remoteJid)).catch(() => null));
  const content = normalizeMessageContent(message);
  const kind = ['document', 'image', 'video', 'audio'].find(type => content?.[type + 'Message']);
  const media = kind ? content[kind + 'Message'] : undefined;
  // Keep only ordinary attachments, not view-once or disappearing messages.
  const attachment = media && (content === message || content === message?.documentWithCaptionMessage?.message) && !media.viewOnce;
  const body = (content?.conversation || content?.extendedTextMessage?.text || (attachment && media.caption) || '').trim();
  if ((!group && !number) || (!body && !attachment)) return;
  const senderNumber = group && (numberFor(key.participantAlt) || numberFor(key.participant));
  const participant = /^[\d:]+@(?:s\.whatsapp\.net|lid)$/.test(key.participant || '') ? key.participant : undefined;
  const result = { ...(group ? { group,participant } : { number }), name:group ? pushName || senderNumber || undefined : pushName,
    body, providerId:key.id, timestamp };
  const reply = (media || content?.extendedTextMessage)?.contextInfo?.stanzaId;
  if (typeof reply === 'string' && reply) result.replyProviderId = reply;
  if (attachment) {
    if (kind === 'audio' && media.ptt) result.voice = true;
    try {
      if (Number(media.fileLength) > maxFileBytes) throw new Error('Media too large');
      const mime = media.mimetype?.split(';')[0];
      const fallback = { image:'Фото.jpg', video:'Видео.mp4', audio:'Аудио.ogg', document:'Вложение' };
      result.files = [{ name:media.fileName || fallback[kind], mime, content:await download(media, kind) }];
    } catch { result.missingFiles = 1; }
  }
  return result;
}

function protectedAuthState(directory, codec) {
  const path = name => join(directory, name.replace(/[/\\]/g, '__').replace(/:/g, '-'));
  const read = name => {
    try { return JSON.parse(readSecret(path(name), codec), BufferJSON.reviver); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
  };
  const creds = read('creds.json') || initAuthCreds();
  return { creds, keys:{
    async get(type, ids) {
      return Object.fromEntries(ids.map(id => {
        const value = read(`${type}-${id}.json`);
        return [id, type === 'app-state-sync-key' && value ? proto.Message.AppStateSyncKeyData.fromObject(value) : value];
      }));
    },
    async set(values) {
      for (const [type, keys] of Object.entries(values)) {
        for (const [id, value] of Object.entries(keys)) {
          const file = path(`${type}-${id}.json`);
          if (value) writeSecret(file, JSON.stringify(value, BufferJSON.replacer), codec);
          else rmSync(file, { force:true });
        }
      }
    },
  } };
}

async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })]);
  } finally { clearTimeout(timer); }
}

export async function readWhatsAppContacts(socket, download = downloadAttachment) {
  const name = 'critical_unblock_low';
  const getKey = async id => (await socket.authState.keys.get('app-state-sync-key', [id]))[id];
  const readBlob = bytes => download(proto.ExternalBlobReference.decode(bytes), 'md-app-state');
  const mutations = Object.create(null);
  const verifier = { warn() { throw new Error('Incomplete WhatsApp contact data'); } };
  let state = newLTHashState();
  for (let page = 0; page < 10; page++) {
    // Read a fresh copy without resetting the socket's sync cursor or requesting message history.
    const result = await socket.query({ tag:'iq', attrs:{ to:S_WHATSAPP_NET, xmlns:'w:sync:app:state', type:'set' },
      content:[{ tag:'sync', attrs:{}, content:[{ tag:'collection',
        attrs:{ name, version:String(state.version), return_snapshot:String(!state.version) } }] }] }, 8000);
    const collection = getBinaryNodeChildren(getBinaryNodeChild(result,'sync'),'collection').find(node => node.attrs.name === name);
    if (!collection || collection.attrs.type === 'error') throw new Error('WhatsApp contact data is unavailable');
    const snapshot = getBinaryNodeChild(collection,'snapshot');
    if (snapshot?.content) {
      const decoded = await decodeSyncdSnapshot(name, proto.SyncdSnapshot.decode(await readBlob(snapshot.content)),
        getKey, undefined, true, verifier);
      state = decoded.state;
      Object.assign(mutations, decoded.mutationMap);
    }
    const patches = [];
    for (const node of getBinaryNodeChildren(getBinaryNodeChild(collection,'patches') || collection,'patch')) {
      const patch = proto.SyncdPatch.decode(node.content);
      patch.version ??= { version:Number(collection.attrs.version) + 1 };
      if (patch.externalMutations) {
        patch.mutations.push(...proto.SyncdMutations.decode(await readBlob(patch.externalMutations)).mutations);
        patch.externalMutations = null;
      }
      patches.push(patch);
    }
    if (patches.length) {
      const decoded = await decodePatches(name, patches, state, getKey, undefined, undefined, verifier);
      state = decoded.state;
      Object.assign(mutations, decoded.mutationMap);
    }
    if (collection.attrs.has_more_patches !== 'true') {
      return addressBookEntries(Object.values(mutations), socket.user, socket.signalRepository.lidMapping);
    }
  }
  throw new Error('Incomplete WhatsApp contact data');
}

async function addressBookEntries(mutations, user, lidMapping) {
  const own = numberFor(user?.id);
  const knownNumbers = new Map();
  const entries = [];
  for (const { index:[, id], syncAction:{ value } } of mutations) {
    const action = value?.contactAction || value?.lidContactAction;
    if (!action || !Object.keys(action).length || typeof id !== 'string') continue;
    const account = jidDecode(id);
    if (!['s.whatsapp.net','lid'].includes(account?.server)) continue;
    const lid = action.lidJid || (account.server === 'lid' ? id : '');
    const number = numberFor(action.pnJid) || numberFor(id);
    if (lid && number) knownNumbers.set(lid, number);
    entries.push({ id, lid, number, name:(action.fullName || action.firstName || action.username || '').trim().slice(0,100) });
  }
  const contacts = new Map(), withoutNumber = new Set();
  for (const entry of entries) {
    if (entry.lid && entry.lid === user?.lid) continue;
    const number = entry.number || (entry.lid && (knownNumbers.get(entry.lid) ||
      numberFor(await lidMapping.getPNForLID(entry.lid))));
    if (!number) withoutNumber.add(entry.lid || entry.id);
    else if (number !== own && (!contacts.has(number) || (!contacts.get(number).name && entry.name))) {
      contacts.set(number, { number, name:entry.name });
    }
  }
  return { contacts:[...contacts.values()], withoutNumber:withoutNumber.size };
}

export async function sendWhatsAppMessage(current, jid, body, files, claim, onReceipt, reply) {
  const payloads = files.length ? files.map((file, i) => file.voice ? {
    audio:file.content, ptt:true, mimetype:'audio/ogg; codecs=opus',
  } : ({
    document:file.content, mimetype:file.mime, fileName:file.name, ...(!i && body ? { caption:body } : {}),
  })) : [{ text:body, linkPreview:null }];
  const receipts = payloads.map(() => generateMessageIDV2(current.user.id));
  claim(receipts.length === 1 ? receipts[0] : receipts);
  for (const [i, payload] of payloads.entries()) {
    const id = receipts[i];
    const quoted = i === 0 && reply ? {
      key:{ id:reply.id, remoteJid:jid, fromMe:false, ...(reply.participant ? { participant:reply.participant } : {}) },
      message:{ conversation:reply.text || 'Вложение' },
    } : undefined;
    await within(current.sendMessage(jid, payload, { messageId:id, ...(quoted ? { quoted } : {}) }), 15000);
    if (receipts.length > 1) onReceipt(id, 'sent');
  }
}

export function applyWhatsAppReceipts(updates, onReceipt) {
  const { ERROR, SERVER_ACK, DELIVERY_ACK, READ, PLAYED } = proto.WebMessageInfo.Status;
  for (const { key, update } of updates) {
    if (!key?.fromMe || !key.id) continue;
    const status = update.status;
    const state = status === READ || status === PLAYED ? 'read' : status === DELIVERY_ACK ? 'delivered' :
      status === SERVER_ACK ? 'sent' : status === ERROR ? 'failed' : null;
    if (state) onReceipt(key.id, state);
  }
}

export function createWhatsApp({ directory, codec, bind, onMessage, onExternalMessage, onReceipt, change, groupEnabled,
  openSocket = makeWASocket, latestVersion = fetchLatestWaWebVersion, download = downloadAttachment }) {
  const firstRetryDelay = 2000;
  let socket, restarting, starting, retryDelay = firstRetryDelay, reset = false, generation = 0, sending = false;
  let binding = 0, incoming = Promise.resolve(), stopping = false;
  let awaitingReconnect;
  let snapshot = { state: 'idle' };
  let readingContacts;
  const active = () => snapshot.state === 'connected' && socket;
  function publish(state, detail = {}) { snapshot = { state, ...detail }; change(); }
  const logger = pino({ level: 'silent' });

  function connect() {
    if (starting || socket || restarting || stopping) return starting;
    publish('connecting');
    const epoch = generation;
    starting = (async () => {
      if (reset) { rmSync(directory, { recursive: true, force: true }); reset = false; }
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const state = codec ? protectedAuthState(directory, codec) : (await useMultiFileAuthState(directory)).state;
      const version = await latestVersion({ signal: AbortSignal.timeout(8000) }).then(r => r.version).catch(() => undefined);
      if (epoch !== generation) return;
      const current = socket = openSocket({
        ...(version ? { version } : {}), auth: state, logger,
        // WhatsApp lists the linked device as "Google Chrome (SameReply)"; the name applies when pairing.
        browser: ['SameReply', 'Chrome', (process.platform === 'win32' ? Browsers.windows('Chrome') : Browsers.macOS('Chrome'))[2]],
        markOnlineOnConnect: false, syncFullHistory: false, shouldSyncHistoryMessage: () => false,
        getMessage: async () => ({ conversation: '' }),
      });
      let qrRevision = 0;
      const beforeOpen = [];
      function stopWith(message, discard = false) {
        if (socket !== current) return;
        socket = undefined;
        awaitingReconnect = undefined;
        reset = discard;
        current.end(undefined);
        publish('error', { message });
      }
      function persist() {
        try { writeSecret(join(directory, 'creds.json'), JSON.stringify(state.creds, BufferJSON.replacer), codec); return true; }
        catch { stopWith('Не удалось сохранить привязку WhatsApp.'); return false; }
      }
      function accept(messages) {
        const acceptedBinding = binding;
        for (const message of messages) {
          // The binding, not the socket, owns events already accepted into the queue.
          incoming = incoming.then(async () => {
            if (acceptedBinding !== binding) return;
            const own = message.key?.fromMe;
            const row = await incomingMessage(message, jid => {
              const mapping = (active() || current).signalRepository.lidMapping;
              return within(mapping.getPNForLID(jid),8000);
            }, (media,kind) => {
              if (stopping) throw new Error('Closing before download');
              return download(media,kind);
            }, own, groupEnabled);
            if (row && acceptedBinding === binding) (own ? onExternalMessage : onMessage)(row);
          }).catch(() => console.error('WhatsApp inbound processing failed.'));
        }
      }
      current.ev.on('creds.update', () => { if (socket === current) persist(); });
      current.ev.on('connection.update', ({ connection, qr, lastDisconnect }) => {
        if (socket !== current) return;
        if (qr && !state.creds.me?.id) {
          const revision = ++qrRevision;
          const awaitingQR = () => socket === current && revision === qrRevision && !state.creds.me?.id && !active();
          void QRCode.toDataURL(qr, { margin: 2, width: 270 }).then(image => {
            if (awaitingQR()) publish('qr', { image });
          }).catch(() => { if (awaitingQR()) stopWith('Не удалось показать QR-код.'); });
        }
        if (connection === 'open') {
          const number = numberFor(current.user?.id);
          if (!number || !bind(number)) {
            binding++;
            stopWith('Этот проект привязан к другому номеру. Подключи прежний номер.', true);
            return;
          }
          if (!persist()) return;
          const backlog = awaitingReconnect;
          awaitingReconnect = undefined;
          if (backlog?.number === number) accept(backlog.messages);
          accept(beforeOpen.splice(0));
          retryDelay = firstRetryDelay;
          publish('connected', { number });
        }
        if (connection === 'close') {
          socket = undefined;
          const reason = lastDisconnect?.error?.output?.statusCode;
          if (reason === DisconnectReason.loggedOut) {
            binding++;
            reset = true;
            awaitingReconnect = undefined;
            publish('error', { message: 'Привязка снята в WhatsApp. Подключись заново.' });
          } else if (reason === DisconnectReason.connectionReplaced) {
            awaitingReconnect = undefined;
            publish('error', { message: 'WhatsApp заменил эту сессию другим подключением. Нажми «Подключить» ещё раз.' });
          } else if ([DisconnectReason.forbidden, DisconnectReason.multideviceMismatch].includes(reason)) {
            awaitingReconnect = undefined;
            publish('error', { message: 'WhatsApp отклонил подключение. Нажми «Подключить» ещё раз.' });
          } else {
            const number = numberFor(current.user?.id);
            if (number && beforeOpen.length) {
              if (awaitingReconnect?.number !== number) awaitingReconnect = { number, messages:[] };
              for (const message of beforeOpen) awaitingReconnect.messages.push(message);
            }
            const delay = retryDelay === firstRetryDelay && reason === DisconnectReason.restartRequired ? 500 : retryDelay;
            retryDelay = Math.min(120000,retryDelay * 2);
            restarting = setTimeout(() => { restarting = undefined; void connect(); }, delay);
            publish('connecting', { retryAt:Date.now() + delay });
          }
        }
      });
      current.ev.on('messages.upsert', ({ messages, type }) => {
        // Offline catch-up uses append; history arrives separately via messaging-history.set.
        if (socket !== current || (type !== 'notify' && type !== 'append')) return;
        if (active() === current) accept(messages);
        else for (const message of messages) beforeOpen.push(message);
      });
      current.ev.on('messages.update', updates => {
        if (socket === current) applyWhatsAppReceipts(updates, onReceipt);
      });
    })().catch(() => { if (epoch === generation) publish('error', { message: 'Не удалось запустить подключение WhatsApp.' }); })
      .finally(() => { starting = undefined; });
    return starting;
  }

  function closeSocket() {
    generation++;
    clearTimeout(restarting);
    restarting = undefined;
    awaitingReconnect = undefined;
    const previous = socket;
    socket = undefined;
    previous?.end(undefined);
    publish('idle');
  }
  return {
    status: () => snapshot,
    resume: () => { if (existsSync(join(directory, 'creds.json'))) void connect(); },
    connect: () => { if (!socket && !starting && !restarting) { retryDelay = firstRetryDelay; void connect(); } },
    disconnect() {
      binding++;
      closeSocket();
    },
    async stop() {
      stopping = true;
      closeSocket();
      await incoming;
    },
    async contacts() {
      const current = active();
      if (!current) throw fail(409, 'Сначала подключи WhatsApp в настройках.');
      if (readingContacts) throw fail(409, 'Список контактов уже загружается.');
      const request = readingContacts = readWhatsAppContacts(current);
      void request.finally(() => { readingContacts = undefined; }).catch(() => {});
      try {
        const result = await within(request, 20000);
        if (active() !== current) throw new Error('WhatsApp reconnected');
        return result;
      } catch { throw fail(502, 'Не удалось получить контакты из WhatsApp. Попробуй ещё раз.'); }
    },
    async groups() {
      const current = active();
      if (!current) throw fail(409,'Сначала подключи WhatsApp в настройках.');
      try {
        const groups = await within(current.groupFetchAllParticipating(),15000);
        if (active() !== current) throw new Error('WhatsApp reconnected');
        return Object.values(groups).filter(g => isGroupJid(g.id) && !g.isCommunity)
          .map(g => ({ jid:g.id,name:g.subject || g.id })).sort((a,b) => a.name.localeCompare(b.name));
      } catch { throw fail(502,'Не удалось получить группы WhatsApp. Попробуй ещё раз.'); }
    },
    async send(number, body, claim, thread, files = []) {
      if (files.length && body.length > 1024) throw fail(400, 'Подпись к файлу в WhatsApp: не больше 1024 символов. Сократи её или отправь текст отдельно.');
      const current = active();
      if (!current) throw fail(409, 'Сначала подключи WhatsApp в настройках.');
      if (number === snapshot.number) throw fail(400, 'Нужен номер собеседника, не подключённого аккаунта.');
      if (sending) throw fail(409, 'Дождись отправки предыдущего сообщения.');
      sending = true;
      try {
        if (isGroupJid(number)) {
          if (!groupEnabled?.(number)) throw fail(409,'Группа отключена в SameReply.');
          if (thread && !thread.participant) throw fail(409,'Не удалось определить автора сообщения. Отправь ответ без цитаты.');
          await sendWhatsAppMessage(current,number,body,files,claim,onReceipt,thread);
          return;
        }
        const results = await within(current.onWhatsApp(number), 8000).catch(() => null);
        const recipient = results?.find(item => item.exists && numberFor(item.jid) === number);
        if (!recipient || active() !== current) throw fail(409, 'WhatsApp не подтвердил этот номер. Черновик сохранён.');
        await sendWhatsAppMessage(current, recipient.jid, body, files, claim, onReceipt, thread);
      } finally { sending = false; }
    },
  };
}
