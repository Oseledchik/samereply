import express from 'express';
import { externalMethods } from './public/providers.js';
import { translationQueue } from './translation-queue.mjs';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import packageInfo from './package.json' with { type:'json' };
import { fail, isGroupJid, openStore, outgoingText } from './store.mjs';
import { createCodexTranslation } from './translate.mjs';
import { codexRuntime } from './codex-runtime.mjs';
import { createWhatsApp } from './whatsapp.mjs';
import { createEmail } from './email.mjs';
import { findMailConfig } from './email-discovery.mjs';
import { createOpenAITranslation } from './openai-translation.mjs';
import { createAntigravityTranslation } from './antigravity.mjs';
import { createClaudeTranslation } from './claude-translation.mjs';
import { createKeyTranslation } from './key-translation.mjs';
import { maxBatchBytes, maxBatchFiles, maxFileBytes, previewType } from './attachments.mjs';
import { createVoiceRecognition, voiceModels as legacyVoiceModels } from './voice.mjs';
import { cppVoice } from './voice-cpp.mjs';
import { voiceNote } from './voice-note.mjs';
import { createVoiceWavConverter } from './voice-wav.mjs';
import { createSendGate } from './send-delay.mjs';
import { installLocalVoice } from './voice-install.mjs';
import { chatHistory, translateWithLinks, withoutMailQuotes } from './protected-translation.mjs';
import { translateDraftParts } from './incremental-translation.mjs';
import { workspaceFile } from './workspace.mjs';
import { readVCards } from './vcard.mjs';
import { isInterfaceLanguage, translate as uiText } from './public/i18n.js';
import { matchRoute as matchPhoneRoute } from './remote/allowlist.mjs';
import { practiceChat, reviewChat } from './review-demo.mjs';
import { guideLessonIds, guideProgress } from './public/guide-content.js';

const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
const maxEncodedFile = Math.ceil(maxFileBytes / 3) * 4;

function draftAttachments(body) {
  const { file, attachment, attachments } = body;
  const entries = attachments ?? (file != null ? [{ id:file }] : attachment != null ? [attachment] : []);
  if (!Array.isArray(entries) || entries.length > maxBatchFiles ||
      (file != null && attachment != null) || (attachments != null && (file != null || attachment != null))) {
    throw fail(400, 'Можно прикрепить до 10 файлов к одному сообщению.');
  }
  return entries.map(entry => {
    const { id, name, mime, base64 } = entry ?? {};
    if (typeof id === 'string' && id && base64 == null) return { id };
    if (id != null || typeof base64 !== 'string' || !base64.length || base64.length > maxEncodedFile ||
        base64.length % 4 || !/^[a-z0-9+/]+={0,2}$/i.test(base64)) throw fail(400, 'Вложение не распознано или превышает 10 МБ.');
    return { name, mime:typeof mime === 'string' ? mime : undefined, content:Buffer.from(base64, 'base64') };
  });
}

export function createApp(options) {
  const { store, translation, direct, transport, emailTransport, discoverMail = findMailConfig, recognizeVoice:initialRecognizer,
    voiceWav, installVoice, voiceModels = legacyVoiceModels, sessionToken, proxySessionToken, demo, onInterfaceChange, storeKit, websiteLicense } = options;
  let recognizeVoice = initialRecognizer;
  const app = express();
  const listeners = new Set();
  const incoming = new Set();
  const sending = new Map();
  const apple = !!storeKit && !demo;
  const website = !storeKit && !demo && websiteLicense;
  const gate = apple || website ? createSendGate(store,storeKit || website) : null;
  let sendsPaused = false;
  const browserSignIns = new Set();
  const change = () => { for (const stream of listeners) stream.write('data: changed\n\n'); };
  let voiceInstallState = 'idle', voiceInstallJob, voiceInstallController, installingModel;
  const speechReview = () => store.getSetting('voice_review') === '1';
  const voiceContext = () => store.getSetting('voice_context') === '1';
  const activeModel = () => recognizeVoice && (recognizeVoice.modelId || 'base');
  const currentModel = entry => entry.id === activeModel() && (!recognizeVoice.revision || recognizeVoice.revision === entry.revision);
  const queue = translationQueue();
  const methods = externalMethods.filter(([,p]) => options[p.adapter]);
  const adapters = new Map(methods.map(([id,p]) => [id,options[p.adapter]]));
  const externalProvider = () => store.getSetting('external_translation') ?? store.getSetting('manual_translation') ??
    (options.antigravity?.status() ? 'antigravity' : '');
  const selectProvider = provider => {
    store.setSetting('external_translation',provider);
    queue.cancel(changedTranslator());
  };
  function requireSharing(body) {
    if (body.allowTextSharing !== true) throw fail(403,'Подтверди передачу текста переводчику.');
  }
  function activate(engine, provider, body) {
    requireSharing(body);
    engine.finish(body.token);
    selectProvider(provider);
  }
  const changedTranslator = () => fail(409,'Переводчик изменился. Нажми стрелку ещё раз.');
  // Adapters select the engine. Timing, drafts and delivery never depend on its login method.
  function translatorSelection() {
    const external = externalProvider();
    const engine = external ? adapters.get(external) : direct?.active() ? direct : translation;
    const selection = engine?.status?.();
    const provider = external || (engine === direct ? selection?.mode : '') || '';
    const ready = external ? !!selection?.model && (!engine.hasKey || engine.hasKey())
      : engine === direct && direct ? !!selection?.model && !!selection[provider]
      : !!translation?.configured();
    const fingerprint = JSON.stringify([provider,selection?.model || '',selection?.effort || '',ready,
      engine === translation ? translation?.authStatus?.().source : undefined]);
    return {engine,provider,external,ready,fingerprint};
  }
  function activeTranslator() {
    const current = translatorSelection();
    if (!current.engine) throw changedTranslator();
    return current;
  }
  // A provider may wait in a queue or refresh its credentials before sending text.
  const chatJobs = new Set();
  async function chatJob(contact, run) {
    const job = { contact, controller:new AbortController() };
    chatJobs.add(job);
    try { return await run(job.controller.signal); }
    finally { chatJobs.delete(job); }
  }
  function stopChatAI(id) {
    for (const job of chatJobs) if (job.contact === id) job.controller.abort();
  }
  function submit(current,args,signal,interactive,validate) {
    return queue.run(async activeSignal => {
      const check = () => {
        activeSignal.throwIfAborted();
        if (current.fingerprint !== translatorSelection().fingerprint) throw changedTranslator();
        validate?.();
      };
      check();
      const result = await current.engine.translate(...args,activeSignal);
      check();
      return result;
    },{signal,interactive,limit:current.engine.concurrency});
  }
  const useTranslator = (current,row,signal,history = chatHistory(store,row),interactive=false) => (text,from,to,context) =>
    translateWithLinks((...args) => submit(current,args,signal,interactive,() => {
      store.requireAI(row);
      if (context?.proofread && !speechReview()) throw fail(409,'Вычитка выключена.');
      if (interactive) store.draftAt(row.id,row.revision);
      if (isGroupJid(row.address) && !store.groupEnabled(row.address)) throw fail(409,'Группа отключена в SameReply.');
    }),text,from,to,history ? { ...context, ...history } : context);
  function practiceTranslator() {
    const error = () => fail(409,'Сначала подключи переводчик для демочата.');
    const selection = translatorSelection(), {fingerprint,ready} = selection;
    if (!ready) throw error();
    return { primary:store.languagePreferences().primary,
      translate(text,from,to,context,signal) {
        const current = translatorSelection();
        if (!current.ready || current.fingerprint !== fingerprint) throw error();
        return submit(selection,[text,from,to,context],signal,true);
      } };
  }
  const stopProvider = provider => {
    if (externalProvider() !== provider) return;
    selectProvider('');
    direct?.pause();
    if (!direct && translation?.configured()) translation.disconnect();
  };
  function trackIncoming(job) {
    incoming.add(job);
    void job.then(() => incoming.delete(job), () => {
      incoming.delete(job);
      console.error('Could not save incoming message processing.');
    });
  }
  function translateIncoming(row) {
    trackIncoming(chatJob(row.contact,async signal => {
      let text = '';
      try {
        if (!isGroupJid(row.address) || store.groupEnabled(row.address)) {
          const translate = useTranslator(activeTranslator(),row,signal);
          const source = row.channel === 'email' && store.hasPrivateMail(row.contact)
            ? withoutMailQuotes(row.right_text) : row.right_text;
          text = source ? await translate(source,row.right_lang,row.left_lang) : null;
        }
      }
      catch { /* Keep the original and let the operator retry. */ }
      store.finishIncomingTranslation(row.id, text);
      change();
    }));
  }
  function processVoice(row) {
    return chatJob(row.contact,signal => processVoiceJob(row,signal));
  }
  async function processVoiceJob(row, signal) {
    const review = speechReview() && !row.ai_locked && !store.aiLocked(row.contact) && translatorSelection().ready;
    if (row.voice_state === 'recognizing') {
      const allowTranslation = !store.aiLocked(row.contact);
      let result;
      const hint = isGroupJid(row.address) ? '' : row.direction === 'in' ? row.right_lang : row.external ? '' : row.left_lang;
      try { result = await recognizeVoice?.(store.voiceAudio(row), hint, voiceContext()); }
      catch { /* The original audio remains available. */ }
      row = store.finishVoiceRecognition(row.id, result, allowTranslation && !row.localOnly && !signal.aborted,
        review && !signal.aborted && speechReview());
      change();
    }
    if (row?.voice_state === 'translating' || row?.proofOnly) {
      const inbound = row.direction === 'in';
      let text = '', transcript;
      try {
        const [source,from,to] = inbound ? [row.right_text,row.right_lang,row.left_lang] : [row.left_text,row.left_lang,row.right_lang];
        const run = useTranslator(activeTranslator(),row,signal,row.proofOnly ? null : chatHistory(store,row));
        if (review && speechReview()) {
          ({translation:text,transcript} = await run(source,from,row.proofOnly ? from : to,{proofread:true}));
        } else if (!row.proofOnly) text = await run(source,from,to);
      }
      catch { /* The local transcript and audio remain available. */ }
      store.finishVoiceTranslation(row.id,text,transcript,row.proofOnly);
      change();
    }
  }
  function received(row) {
    if (!row) return;
    change();
    if (row.voice_state === 'recognizing') trackIncoming(processVoice(row));
    else if (row.state === 'translating') translateIncoming(row);
  }
  const onMessage = input => {
    const row = store.inbound(input);
    received(row);
    if (!row || demo || input.replayed) return;
    for (const stream of listeners) stream.write('event: incoming\ndata: new\n\n');
  };
  translation?.onChange?.(change);
  direct?.onChange?.(change);
  const wa = transport({
    bind: number => store.bind(number), change, onMessage, groupEnabled:store.groupEnabled,
    onExternalMessage(input) { received(store.externalWhatsApp(input)); },
    onReceipt(id, state) { if (store.receipt(id, state)) change(); },
  });
  const mail = emailTransport?.({ change, onMessage });

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!/^127\.0\.0\.1(?::\d{1,5})?$/.test(req.headers.host ?? '')) return res.sendStatus(403);
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" });
    if (sessionToken && !(req.method === 'GET' && req.path === '/auth/callback' && direct)) {
      const received = Buffer.from(req.get('X-Dialog-Session') || '');
      const matchesWindow = received.length === sessionToken.length && timingSafeEqual(received,sessionToken);
      const matchesProxy = !!proxySessionToken && received.length === proxySessionToken.length &&
        timingSafeEqual(received,proxySessionToken);
      if (!matchesWindow && !matchesProxy) {
        return res.status(403).json({ error:'Открой приложение SameReply.' });
      }
      if (matchesProxy && !matchesWindow) {
        req.isPhoneProxy = true;
        const allowed = matchPhoneRoute(req.method, req.originalUrl, req.headers);
        if (!allowed.ok) {
          return res.status(allowed.status).json({ error: allowed.error });
        }
      }
    }
    const upload = /^\/api\/(?:chats\/[^/]+\/(?:files|dictation)|voice\/test)$/.test(req.path) && req.is('application/octet-stream');
    if (req.method === 'POST' && (req.get('origin') !== `http://${req.headers.host}` || (!upload && !req.is('application/json')))) {
      return res.status(403).json({ error: 'Действие доступно только с открытой локальной доски.' });
    }
    const practiceLanguages = demo?.practice && req.path === `/api/contacts/${demo.id}`;
    if (demo && req.method !== 'GET' && !practiceLanguages && !/^\/api\/(?:chats\/[^/]+\/read|contacts\/[^/]+\/draft|drafts\/[^/]+\/(?:translate|edit-translation|send|delete))$/.test(req.path)) {
      return res.status(403).json({ error:'Действие недоступно в демочате.' });
    }
    next();
  });
  app.post('/api/contacts/:id/draft', express.json({ limit:Math.ceil(maxBatchBytes / 3) * 4 + 32 * 1024, inflate:false }));
  app.post('/api/address-book/preview-file', express.json({ limit:'10mb', inflate:false }));
  app.use(express.json({ limit: '96kb' }));
  const action = (path, handler) => app.post(`/api${path}`, async (req, res, next) => {
    try {
      if (!req.body || Array.isArray(req.body) || typeof req.body !== 'object') throw fail(400, 'Запрос не распознан.');
      const result = await handler(req.body, req.params, res, req);
      if (res.destroyed) return;
      // Local draft edits already update the only composer. They do not change the board.
      if (path !== '/contacts/:id/draft' && (!path.startsWith('/drafts/') || path.endsWith('/send'))) change();
      res.json(result ?? { ok: true });
    } catch (error) { if (!res.destroyed) next(error); }
  });

  const version = packageInfo.devBuild ? `${packageInfo.version} · ${packageInfo.devBuild} · ${packageInfo.sourceRevision.slice(0,7)}` : packageInfo.version;
  app.get('/api/status', (req, res) => {
    const { external, ready, fingerprint } = translatorSelection();
    if (req.isPhoneProxy) {
      const waStatus = wa.status();
      const mailStatus = mail?.status() ?? { state:'idle' };
      const directStatus = direct?.status();
      res.json({
        version, demo, storeAvailable:apple, websiteLicense:!!website,
        whatsapp:{ state:waStatus.state },
        email:{ state:mailStatus.state, ...(mailStatus.outgoingReady !== undefined ? { outgoingReady:mailStatus.outgoingReady } : {}) },
        voiceReady:!!recognizeVoice, voiceContext:voiceContext(), voiceReview:speechReview(),
        voiceModel:activeModel(),
        translationConfigured:!!translation?.configured(), translatorReady:ready,
        translatorFingerprint:fingerprint, externalProvider:external,
        ...(directStatus ? { openai:{
          mode:directStatus.mode, model:directStatus.model, effort:directStatus.effort,
          name:directStatus.name, chatgpt:directStatus.chatgpt, api:directStatus.api,
        } } : {}),
        ...Object.fromEntries(methods.map(([id,{adapter}]) => {
          const selection = adapters.get(id).status();
          return [adapter,{ selection:selection ? {
            mode:selection.mode, model:selection.model, name:selection.name, effort:selection.effort,
          } : undefined }];
        })),
      });
      return;
    }
    res.json({ version, demo, storeAvailable:apple, websiteLicense:!!website, whatsapp:wa.status(), email:mail?.status() ?? { state:'idle' },
    voiceReady:!!recognizeVoice, voiceContext:voiceContext(), voiceReview:speechReview(),
    voiceInstall:installVoice ? (recognizeVoice && voiceInstallState === 'idle' ? 'ready' : voiceInstallState) : undefined,
    voiceModel:activeModel(), installingModel,
    voiceModels:installVoice && voiceModels.map(entry => ({id:entry.id,name:entry.name,mb:entry.mb,current:currentModel(entry)})),
    translationConfigured:!!translation?.configured(), translatorReady:ready,
    codexLogin:translation?.authStatus?.(), openai:direct?.status(),
    translatorFingerprint:fingerprint, externalProvider:external,
    ...Object.fromEntries(methods.map(([id,{adapter}]) => {
      const engine = adapters.get(id);
      return [adapter,{ selection:engine.status(), ...(engine.hasKey && {key:engine.hasKey()}) }];
    })) });
  });
  action('/voice/preferences', b => {
    const option = Object.keys(b)[0];
    if (Object.keys(b).length !== 1 || !['context','review'].includes(option) || typeof b[option] !== 'boolean')
      throw fail(400,'Запрос не распознан.');
    store.setSetting('voice_'+option,b[option] ? '1' : '0');
  });
  if (installVoice) action('/voice/install', ({modelId = activeModel() || 'base'}) => {
    const entry = voiceModels.find(item => item.id === modelId);
    if (!entry) throw fail(400,'Запрос не распознан.');
    if (currentModel(entry) || voiceInstallJob) return;
    installingModel = entry.id;
    const controller = voiceInstallController = new AbortController();
    voiceInstallState = 'runtime';
    voiceInstallJob = Promise.resolve().then(() => installVoice({ signal:controller.signal, modelId, previous:recognizeVoice,
      onPhase(phase) { voiceInstallState = phase; change(); },
    })).then(recognizer => {
      if (!recognizer) throw new Error('Voice runtime unavailable.');
      recognizeVoice = recognizer;
      voiceInstallState = 'idle';
    }).catch(error => {
      if (!controller.signal.aborted) console.error('Voice installation failed:',voiceInstallState,error.code || error.name);
      voiceInstallState = 'error';
    }).finally(() => {
      voiceInstallJob = voiceInstallController = installingModel = undefined;
      change();
    });
  });
  app.get('/api/board', (req, res) => res.json(store.board(typeof req.query.q === 'string' ? req.query.q.slice(0, 150) : '',
    req.query.view, req.query.status)));
  app.get('/api/chats/:id', (req, res) => {
    const {before,after,from,tail,files} = req.query;
    if ([before,after,from].some(v=>v !== undefined && (typeof v !== 'string' || !v || v.length>128)))
      throw fail(400,'Запрос не распознан.');
    res.json(store.chat(req.params.id,{before,after,from,tail:tail==='1',files:files==='1'}));
  });
  app.get('/api/chats/:id/files/:file', async (req, res, next) => {
    try {
      const file = store.file(req.params.id, req.params.file);
      const type = previewType(file.content);
      const wantsWav = req.query.format === 'wav' && type === 'audio/ogg' && !!voiceWav;
      const payload = wantsWav ? await voiceWav(file.content) : file.content;
      const mime = wantsWav ? 'audio/wav' : type || 'application/octet-stream';
      res.attachment(wantsWav ? file.name.replace(/\.[^.]+$/, '') + '.wav' : file.name);
      res.set('Content-Type', mime);
      res.set('Cross-Origin-Resource-Policy', 'same-origin');
      if (type) res.set('Content-Disposition', res.get('Content-Disposition').replace(/^attachment/, 'inline'));
      if (type === 'audio/ogg' || wantsWav) {
        const size = payload.length;
        res.set('Accept-Ranges','bytes');
        const ranges = req.range(size,{ combine:true });
        if (ranges === -1) return res.status(416).set('Content-Range',`bytes */${size}`).end();
        if (ranges?.type === 'bytes' && ranges.length === 1) {
          const [{ start,end }] = ranges;
          return res.status(206).set('Content-Range',`bytes ${start}-${end}/${size}`).send(payload.subarray(start,end + 1));
        }
      }
      res.send(payload);
    } catch (error) { next(error); }
  });
  app.post('/api/chats/:id/files', express.raw({ type:'application/octet-stream', limit:maxFileBytes, inflate:false }), (req, res) => {
    let name;
    try { name = decodeURIComponent(req.get('x-file-name') || ''); }
    catch { throw fail(400, 'Имя файла не распознано.'); }
    const file = store.addFile(req.params.id, { name, content:req.body });
    change();
    res.json(file);
  });
  app.post(['/api/chats/:id/dictation','/api/voice/test'], express.raw({ type:'application/octet-stream', limit:maxFileBytes, inflate:false }), async (req, res, next) => {
    try {
      if (!recognizeVoice) throw fail(503, 'Локальное распознавание не установлено.');
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw fail(400, 'Запись пустая.');
      const language = req.params.id ? store.dictationLanguage(req.params.id) : store.languagePreferences().primary;
      const review = req.params.id && speechReview() && !store.aiLocked(req.params.id) && translatorSelection().ready;
      const result = await recognizeVoice(req.body, language, voiceContext());
      if (review && speechReview() && !store.aiLocked(req.params.id)) res.json({...result,proofread:true});
      else res.json(result);
    } catch (error) { next(error); }
  });
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.flushHeaders();
    res.write('data: connected\n\n');
    listeners.add(res);
    const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 25000);
    res.on('close', () => { listeners.delete(res); clearInterval(heartbeat); });
  });

  action('/lanes', b => ({ id: store.addLane(b.name,b.after) }));
  action('/lanes/:id/remove', (b, { id }) => store.removeLane(id,b.destination,b.total));
  action('/lanes/:id', (b, { id }) => store.renameLane(id, b.name));
  app.get('/api/languages', (_req, res) => res.json(store.languagePreferences()));
  action('/languages', b => store.setLanguagePreferences(b));
  app.get('/api/interface', (_req,res) => res.json({
    locale:store.getSetting('interface_locale') || 'ru',
    sound:{enabled:store.getSetting('incoming_sound') !== '0',volume:Number(store.getSetting('incoming_volume') ?? 50)}
  }));
  action('/sound', ({enabled,volume}) => {
    if (typeof enabled !== 'boolean' || !Number.isInteger(volume) || volume < 0 || volume > 100)
      throw fail(400,'Не удалось сохранить настройки звука.');
    store.setSetting('incoming_sound',enabled ? '1' : '0');
    store.setSetting('incoming_volume',String(volume));
  });
  action('/interface', b => {
    if (!isInterfaceLanguage(b.locale)) throw fail(400,'Не удалось сохранить язык интерфейса.');
    store.setSetting('interface_locale',b.locale);
    onInterfaceChange?.();
    return { locale:b.locale };
  });
  app.get('/api/guide', (_req,res) => res.json({ state:store.getSetting('guide_state') || 'hidden',
    progress:guideProgress(JSON.parse(store.getSetting('guide_progress') || '{}')), tour:store.getSetting('guide_tour') || 'translator' }));
  action('/guide', ({state}) => {
    if (state !== 'later' && state !== 'hidden') throw fail(400,'Не удалось сохранить настройки обучения.');
    store.setSetting('guide_state',state);
    return { state };
  });
  action('/guide/progress', b => {
    if (!guideLessonIds.has(b.lesson) || !Array.isArray(b.done) || b.done.length > guideLessonIds.size ||
        b.done.some(id => !guideLessonIds.has(id))) throw fail(400,'Не удалось сохранить настройки обучения.');
    const progress = guideProgress(b);
    store.setSetting('guide_progress',JSON.stringify(progress));
    return progress;
  });
  action('/guide/tour', ({step}) => {
    if (step !== 'done' && !guideLessonIds.has(step)) throw fail(400,'Не удалось сохранить настройки обучения.');
    store.setSetting('guide_tour',step);
  });
  app.get('/api/layout', (_req,res) => res.json({ layout:store.getSetting('board_layout') || '' }));
  action('/layout', b => {
    if (!['columns','list'].includes(b.layout)) throw fail(400,'Неизвестный вид переписок.');
    store.setSetting('board_layout',b.layout);
  });
  action('/contacts', b => store.createContact(b.number, b.name, b.email, b.right_lang));
  action('/contacts/:id', (b, { id }, _res, req) => {
    if (req.isPhoneProxy) {
      const keys = Object.keys(b);
      if (!keys.length || keys.some(k => k !== 'left_lang' && k !== 'right_lang')) {
        throw fail(403, 'Маршрут недоступен с телефона.');
      }
      return store.updateContact(id, {
        ...(b.left_lang !== undefined ? { left_lang: b.left_lang } : {}),
        ...(b.right_lang !== undefined ? { right_lang: b.right_lang } : {}),
      });
    }
    return store.updateContact(id, demo?.practice ? { left_lang: b.left_lang, right_lang: b.right_lang } : b);
  });
  action('/contacts/:id/ai-lock', ({ locked }, { id }) => {
    store.setAILocked(id,locked);
    if (locked) stopChatAI(id);
  });
  app.get('/api/contacts/:id/merge-candidates', (req, res) => res.json(store.mergeCandidates(req.params.id)));
  action('/contacts/:id/merge', (b, { id }) => {
    if (b.confirmed !== true) throw fail(400, 'Подтверди объединение карточек.');
    const merged = store.mergeContacts(id, b.other, b.nameFrom);
    if (store.aiLocked(merged.id)) {
      stopChatAI(merged.id);
      stopChatAI(merged.removed);
    }
    return merged;
  });
  action('/contacts/:id/exit', (b, { id }) => {
    if (b.outcome === 'delete' && b.confirmed !== true) throw fail(400, 'Подтверди удаление переписки.');
    const pending = store.exit(id, b.outcome, b.discard);
    if (pending) return pending;
    if (b.outcome === 'delete') stopChatAI(id);
  });
  action('/chats/:id/files/:file/remove', (_b, { id, file }) => store.removeFile(id, file));
  action('/chats/:id/read', (b, { id }) => store.markRead(id, b.message));
  action('/contacts/:id/draft', (b, { id }) => {
    if (b.previous != null && (typeof b.previous.id !== 'string' || !Number.isSafeInteger(b.previous.revision))) {
      throw fail(400, 'Не удалось обновить черновик.');
    }
    const attachments = draftAttachments(b);
    if (demo && !demo.files && attachments.length) throw fail(403,'Действие недоступно в демочате.');
    const voice = b.voice === true;
    if (voice && attachments.length === 1 && !attachments[0].id) {
      try { attachments[0] = voiceNote(attachments[0].content); }
      catch { throw fail(400,'Не удалось прочитать аудиозапись.'); }
    }
    return store.draft(id, b.text, attachments, b.previous, b.replyTo, voice);
  });
  action('/drafts/:id/edit', (b, { id }) => store.editDraft(id, b.revision, b.text));
  action('/drafts/:id/edit-translation', (b, { id }) => {
    if (sending.has(id)) throw fail(409,'Дождись окончания отправки.');
    return store.editTranslation(id, b.revision, b.text);
  });
  action('/drafts/:id/delete', (b, { id }) => store.deleteDraft(id, b.revision));
  action('/drafts/:id/translate', async (b, { id }) => {
    const row = store.draftAt(id, b.revision);
    store.requireAI(row);
    if (isGroupJid(row.address) && !store.groupEnabled(row.address)) throw fail(409,'Группа отключена в SameReply.');
    if (!row.left_text.trim()) throw fail(400, 'У файла нет подписи для перевода.');
    if (!row.right_lang) throw fail(400, 'Сначала выбери язык собеседника.');
    const proofread = b.dictatedFrom !== undefined && speechReview();
    if (row.left_lang === row.right_lang && !proofread) return row;
    const current = activeTranslator(), {provider,fingerprint} = current;
    if (b.provider !== undefined && b.provider !== provider) throw changedTranslator();
    if (b.fingerprint !== undefined && b.fingerprint !== fingerprint) throw changedTranslator();
    return chatJob(row.contact,async signal => {
      const history = row.left_lang === row.right_lang ? null : chatHistory(store,row);
      const run = useTranslator(current,row,signal,history,true);
      if (proofread) {
        const start = b.dictatedFrom;
        if (!Number.isInteger(start) || start < 0 || !row.left_text.slice(start).trim()) throw fail(400,'Запрос не распознан.');
        const typedPrefix = row.left_text.slice(0,start);
        const result = await run(row.left_text.slice(start),row.left_lang,row.right_lang,{proofread:true,typedPrefix});
        if (signal.aborted || !speechReview() || activeTranslator().fingerprint !== fingerprint) throw changedTranslator();
        return store.saveTranslation(id,row.revision,result.translation,null,null,typedPrefix+result.transcript);
      }
      // A new reply target or a new exchange may change even an unchanged sentence.
      const cacheKey = history ? fingerprint + ':' + createHash('sha256').update(JSON.stringify(history)).digest('hex') : fingerprint;
      try {
        const {text,parts} = await translateDraftParts(run, row.left_text, row.left_lang, row.right_lang,
          store.translationParts(row,cacheKey));
        if (signal.aborted || activeTranslator().fingerprint !== fingerprint) throw changedTranslator();
        return store.saveTranslation(id,row.revision,text,parts,cacheKey);
      } catch (error) {
        if (signal.aborted) throw fail(409,'В этой переписке ИИ выключен.');
        throw error;
      }
    });
  });
  if (gate) {
    action('/store/cancel', b => gate.cancel(b.ticket));
    if (apple) {
      action('/store/:operation', (b,{operation}) => gate.purchase(operation,b.ticket));
      action('/license/access', () => storeKit.request('access'));
      action('/license/feedback', b => storeKit.feedback(b));
    }
    if (website) {
      action('/license/status', () => website.request('product'));
      action('/license/access', () => website.request('entitlement'));
      action('/license/feedback', b => website.request('feedback',b));
      action('/license/buy', b => website.request('buy',b.dollars));
      action('/license/card', b => website.request('card',b.dollars));
      action('/license/card-check', () => website.request('card-check'));
      action('/license/key', () => website.request('key'));
      action('/license/manage', () => website.request('manage'));
      action('/license/delivery', () => website.request('delivery'));
      action('/license/store', () => website.request('store'));
      action('/license/activate', b => website.request('activate',b.key));
    }
  }
  action('/drafts/:id/send', async (b, { id }) => {
    if (sendsPaused || sending.has(id) || (gate && sending.size)) throw fail(409,'Дождись окончания отправки.');
    const row = store.draftAt(id, b.revision);
    const checkRoute = b.checkRoute === true;
    const { address, thread, files } = store.delivery(row, checkRoute || !!b.ticket);
    let destination = { address, thread, channel:row.channel };
    const text = outgoingText(row);
    if (!text && (row.left_text.trim() || !files.length)) throw fail(409, 'Сначала подготовь сообщение на языке собеседника.');
    const channel = row.channel === 'email' ? mail : wa;
    if (!channel) throw fail(409, 'Подключи почту в настройках.');
    const { promise, resolve } = Promise.withResolvers();
    sending.set(id,promise);
    let claimed = false;
    try {
      if (gate) {
        const result = await gate.check(row,b.ticket,destination);
        if (result?.ticket) return { delay:result };
        // A newer email from the same address must not replace the approved thread.
        if (result?.approved) destination = result.approved;
        if (sendsPaused) throw fail(409,'Отправка отменена. Черновик сохранён.');
      }
      try {
        await channel.send(destination.address, text, providerId => {
          store.claim(id, row.revision, providerId, checkRoute || !!b.ticket);
          claimed = true;
          change();
        }, destination.thread, files);
        store.sent(id);
      } catch (error) {
        if (!claimed) throw error;
        if (row.channel === 'email' && error.smtpRejected === true) {
          store.restoreRejectedEmailDraft(row);
          change();
          throw error;
        }
        store.uncertain(id);
      }
      return store.sentMessage(id);
    } finally {
      sending.delete(id);
      resolve();
    }
  });
  action('/messages/:id/retry-translation', (_b, { id }) => { void translateIncoming(store.startIncomingTranslation(id)); });
  action('/messages/:id/retry-voice', (_b, { id }) => {
    if (!recognizeVoice) throw fail(503, 'Локальное распознавание не установлено.');
    trackIncoming(processVoice(store.retryVoice(id)));
  });
  action('/whatsapp/connect', () => wa.connect());
  action('/whatsapp/groups/list', async () => {
    if (!wa.groups) throw fail(503,'Список групп WhatsApp недоступен.');
    return wa.groups();
  });
  action('/whatsapp/groups/enable', async ({jid,language}) => {
    if (!wa.groups || !isGroupJid(jid)) throw fail(400,'Выбери группу и язык ответа.');
    const group = (await wa.groups()).find(g => g.jid === jid);
    if (!group) throw fail(404,'Группа не найдена.');
    return store.enableGroup(group,language);
  });
  action('/whatsapp/groups/:id/disable', (_b,{id}) => store.disableGroup(id));
  let contactPreview;
  action('/whatsapp/disconnect', () => { if (contactPreview?.account) contactPreview = undefined; wa.disconnect(); });
  const addressQuery = req => typeof req.query.q === 'string' ? req.query.q.slice(0,254) : '';
  app.get('/api/address-book', (req,res) => res.json(store.addressBook(addressQuery(req))));
  action('/address-book/:id/open-chat', (_body,{ id }) => store.openAddressBookChat(id));
  function previewContacts(contacts, skipped, account) {
    const distinct = [...new Map(contacts.map(c => [`${c.number || ''}|${c.email || ''}`,c])).values()];
    const candidates = store.addressBookCandidates(distinct);
    const id = randomUUID();
    contactPreview = { id, account, expires:Date.now() + 10 * 60_000, candidates };
    return { id, candidates:candidates.map((c,key) => ({ ...c, key })), existing:distinct.length - candidates.length, skipped };
  }
  action('/whatsapp/contacts/preview', async () => {
    const account = wa.status().number;
    const { contacts, withoutNumber } = await wa.contacts();
    return previewContacts(contacts,withoutNumber,account);
  });
  action('/address-book/preview-file', ({ text }) => {
    const { contacts, skipped } = readVCards(text);
    return previewContacts(contacts,skipped);
  });
  action('/address-book/import', ({ id, keys, all }) => {
    if (!contactPreview || id !== contactPreview.id || (contactPreview.account && contactPreview.account !== wa.status().number) ||
        Date.now() > contactPreview.expires) throw fail(409, 'Список устарел. Открой импорт заново.');
    const candidates = contactPreview.candidates;
    if (all !== true && (!Array.isArray(keys) || !keys.length ||
        !keys.every(key => Number.isInteger(key) && key >= 0 && key < candidates.length))) {
      throw fail(400, 'Выбери контакты из списка.');
    }
    const selected = all === true ? candidates : [...new Set(keys)].map(key => candidates[key]);
    const saved = store.saveAddressBook(selected);
    contactPreview = undefined;
    return { saved };
  });
  app.post('/api/email/discover', async (req, res) => {
    const { domain, source } = req.body ?? {};
    res.json({ xml: await discoverMail(domain, source) });
  });
  action('/email/connect', b => {
    if (!mail) throw fail(503, 'Настройка почты недоступна.');
    return mail.connect(b);
  });
  action('/email/recover', b => {
    if (!mail?.recover) throw fail(503, 'Настройка почты недоступна.');
    return mail.recover(b);
  });
  if (translation) {
    const runtime = options.codex;
    const canInstall = !!(sessionToken && runtime?.install && !apple && !demo);
    app.get('/api/translation/codex', async (_req,res) => {
      const status = runtime ? await runtime.check() : { installed:true };
      res.json({ installed:!!status.installed, installable:canInstall,
        ...(status.installed || !status.reason ? {} : { reason:status.reason, ...(status.code ? { code:status.code } : {}) }) });
    });
    if (canInstall) action('/translation/codex/install', async () => {
      try { await runtime.install(); }
      catch { throw fail(503,'Не удалось установить Codex. Проверь подключение и попробуй ещё раз.'); }
    });
    action('/translation/connect', async b => {
      requireSharing(b);
      await translation.connect();
      direct?.deactivate();
      selectProvider('');
    });
    action('/translation/disconnect', () => {
      if (translatorSelection().engine === translation) queue.cancel(changedTranslator());
      translation.disconnect();
    });
    action('/translation/device/start', b => { requireSharing(b); translation.startDevice(); });
    action('/translation/device/cancel', () => translation.cancelDevice());
  }
  if (direct) {
    app.get('/auth/callback', async (req, res, next) => {
      try {
        const params = new URL(req.originalUrl, 'http://127.0.0.1').searchParams;
        if (!await direct.callback(params, 'http://' + req.get('host'))) return res.sendStatus(400);
        change();
        if (sessionToken) res.type('text').send(uiText(store.getSetting('interface_locale'), 'Можно закрыть эту вкладку и вернуться в SameReply.'));
        else res.redirect(303, '/?ai=1');
      } catch (error) { next(error); }
    });
    app.post('/api/translation/openai/sign-in', (req, res, next) => {
      try { res.json(direct.startSignIn(req.get('origin'))); } catch (error) { next(error); }
    });
    app.get('/api/translation/openai/models/:mode', async (req, res, next) => {
      try { res.json({ models:await direct.models(req.params.mode) }); } catch (error) { next(error); }
    });
    action('/translation/openai/key', b => direct.connectKey(b.key));
    action('/translation/openai/test', b => direct.check(b.mode,b.model,b.effort));
    action('/translation/openai/finish', b => activate(direct,'',b));
    action('/translation/openai/disconnect', b => {
      if (translatorSelection().provider === b.mode) queue.cancel(changedTranslator());
      return direct.disconnect(b.mode);
    });
    action('/translation/openai/off', () => {
      if (translatorSelection().engine === direct) queue.cancel(changedTranslator());
      direct.pause();
    });
  }
  for (const [provider,{kind}] of methods) {
    const engine = adapters.get(provider);
    const path = `/translation/${provider}`;
    if (kind === 'cli') {
      action(path+'/sign-in', async (_body,_params,res) => {
        const controller = new AbortController();
        const cancel = () => controller.abort();
        browserSignIns.add(controller);
        res.once('close',cancel);
        try { return {models:await engine.signIn(controller.signal)}; }
        finally { browserSignIns.delete(controller); res.off('close',cancel); }
      });
      action(path+'/efforts', async b => ({ efforts:await engine.efforts(b.model) }));
    } else {
      action(path+'/key', b => engine.connectKey(b.key));
      action(path+'/disconnect', () => { engine.disconnect(); stopProvider(provider); });
    }
    action(path+'/models', async () => ({ models:await engine.models() }));
    action(path+'/test', b => engine.check(b.model,b.effort));
    action(path+'/finish', b => activate(engine,provider,b));
    action(path+'/off', () => stopProvider(provider));
  }

  app.use(express.static(publicDir, { etag: false, lastModified: false, cacheControl: false }));
  app.use((error, _req, res, _next) => {
    if (error.status >= 400 && error.status <= 599) {
      const body = { error: error.type ? 'Запрос не распознан или слишком большой.' : error.message };
      if (error.status === 409 && error.mergePair) body.mergePair = error.mergePair;
      return res.status(error.status).json(body);
    }
    console.error('Local request failed.');
    res.status(500).json({ error: 'Не удалось выполнить действие. Проверь состояние проекта.' });
  });
  return { app, wa, mail, practiceTranslator, waitForIncoming: () => Promise.allSettled(incoming),
    cancelTranslations:() => queue.cancel(changedTranslator()),
    pauseSending() {
      sendsPaused = true;
      if (sending.size) return Promise.all(sending.values());
    },
    resumeSending() { sendsPaused = false; },
    markUnconfirmedSends() {
      for (const id of sending.keys()) store.uncertain(id);
      return sending.size > 0;
    },
    stopDeviceLogin() {
      for (const controller of browserSignIns) controller.abort();
      translation?.cancelDevice?.();
    },
    stopSubscriptionTranslation() {
      queue.cancel(changedTranslator(),true);
      for (const engine of adapters.values()) engine.stop?.();
    },
    stopVoiceInstall() { voiceInstallController?.abort(); return voiceInstallJob; },
    closeStreams: () => {
      for (const res of listeners) res.end();
      listeners.clear();
    } };
}

export async function startDialog({ profile, voiceData, legacyVoiceData, voiceKit, allowVoiceInstall = false, allowSystemFfmpeg = false, codec, sessionToken, proxySessionToken, port = 4318, resume = true, prepare, demoLocale, practice, initialLocale, initialPrimaryLanguage, onInterfaceChange, storeKit, websiteLicense }) {
  let service;
  const server = createServer((req, res) => service ? service.app(req, res) : res.writeHead(503).end());
  await new Promise((ok,reject) => {
    server.once('error',reject);
    server.listen(port,'127.0.0.1',ok);
  });
  let store, codex;
  try {
    if (demoLocale) {
      store = openStore(':memory:');
      service = createApp({ store, sessionToken, proxySessionToken, ...(practice ? practiceChat(store,demoLocale,practice) : reviewChat(store,demoLocale,false)) });
    } else {
      await prepare?.();
      store = openStore(workspaceFile(profile),initialPrimaryLanguage);
      if (initialLocale && !store.getSetting('interface_locale')) store.setSetting('interface_locale',initialLocale);
      const secrets = join(profile,'Connections');
      const agentWork = join(profile,'agent-run');
      codex = codexRuntime(join(profile,'Tools'),{allowInstall:!!sessionToken && !storeKit});
      mkdirSync(agentWork, { recursive: true, mode: 0o700 });
      const direct = createOpenAITranslation({ file:join(secrets,'openai-translation.json'), codec, getSetting:store.getSetting, setSetting:store.setSetting });
      const antigravity = createAntigravityTranslation({ getSetting:store.getSetting, setSetting:store.setSetting });
      const claude = createClaudeTranslation({ getSetting:store.getSetting, setSetting:store.setSetting });
      const keyEngine = provider => createKeyTranslation({provider,file:join(secrets,`${provider}.json`),codec,
        getSetting:store.getSetting,setSetting:store.setSetting});
      const claudeApi = keyEngine('claude-api'), geminiApi = keyEngine('gemini-api');
      const managedVoice = voiceData && join(voiceData,'managed-v1');
      const nativeVoice = voiceData && voiceKit && cppVoice(join(voiceData,'whisper-cpp-v1'),voiceKit);
      const recognizeVoice = nativeVoice ? nativeVoice.current() :
        (managedVoice && createVoiceRecognition(managedVoice)) || createVoiceRecognition(voiceData) ||
        (legacyVoiceData && createVoiceRecognition(legacyVoiceData));
      const voiceWav = createVoiceWavConverter({ voiceKit, voiceData, legacyVoiceData, allowSystemFfmpeg });
      service = createApp({ store, direct, antigravity, claude, claudeApi, geminiApi, sessionToken, proxySessionToken, onInterfaceChange, recognizeVoice, voiceWav, storeKit, websiteLicense,
        voiceModels:nativeVoice?.models,
        installVoice:allowVoiceInstall && managedVoice && sessionToken ?
          nativeVoice?.install ?? (options => installLocalVoice(managedVoice,options)) : undefined,
        translation: createCodexTranslation({ cwd: agentWork, deviceHome:join(secrets,'codex-device'),
        binary:codex.binary,
        configured:store.codexConfigured, authSource:store.authSource,
        setConfigured(enabled,source) {
          store.setCodexConfigured(enabled,source);
          if (enabled) { direct.deactivate(); store.setSetting('external_translation',''); service.cancelTranslations(); }
        },
      }),
        codex,
        transport: hooks => createWhatsApp({ ...hooks, directory:join(secrets,'whatsapp'), codec }),
        emailTransport: hooks => createEmail({ ...hooks, file:join(secrets,'email.json'), codec,
          getSetting:store.getSetting, setSetting:store.setSetting }),
      });
    }
  } catch (error) { server.close(); store?.close(); throw error; }
  if (resume && !demoLocale) { service.wa.resume(); void service.mail.resume(); }
  let stopping;
  return {
    origin:`http://127.0.0.1:${server.address().port}`,
    locale:() => store.getSetting('interface_locale') || 'ru',
    practiceTranslator:service.practiceTranslator,
    pauseSending:service.pauseSending, resumeSending:service.resumeSending, markUnconfirmedSends:service.markUnconfirmedSends,
    stop() {
      return stopping ??= (async () => {
        service.closeStreams();
        service.stopDeviceLogin();
        service.stopSubscriptionTranslation();
        await Promise.all([service.wa.stop(),service.mail?.stop(),service.stopVoiceInstall(),codex?.stop(),new Promise(done => server.close(done))]);
        await service.waitForIncoming();
        store.close();
      })();
    },
  };
}
