import { messageLinks } from './links.js';
import { microphonePicker, recordInput, transcribe } from './microphone.js';
import { providers, externalMethods } from './providers.js';
import { maxBatchBytes, maxBatchFiles, maxFileBytes } from './attachment-limits.js';
import { dayTitle, exactMessageTime, localDay, messageAge, messageClock } from './chat-time.js';
import { parseMailConfig } from './mail-discovery.js';
import { defaultLanguagePreferences, languages as langs } from './languages.js';
import { maxIncomingTranslationChars } from './message-limits.js';
import { createHelpGuide } from './help-guide.js';
import { createSendDialog } from './send-delay.js';
import { websiteTools } from './website-tools.js';
import { createPlusStatus } from './plus-status.js';
import { activeModal, createCoach, findCue } from './coach.js';
import { tourSteps, tips } from './tour-content.js';
import { bindStaticText, getLanguage, getLocale, isInterfaceLanguage, localizedError, setLanguage, t } from './i18n.js';

const $ = id => document.getElementById(id);
const channels = { whatsapp:'WhatsApp', get email() { return t('Почта'); } };
const outcomes = { get completed() { return t('Завершено'); }, get cancelled() { return t('Отменено'); } };
const defaultLaneLabels = { new:'Новые', active:'В работе', done:'На проверке' };
const laneLabel = lane => lane && (defaultLaneLabels[lane.id] === lane.name ? t(lane.name) : lane.name);
const updateStaticText = bindStaticText(document);
const remoteMobile = document.documentElement.hasAttribute('data-remote-mobile');
try { setLanguage(localStorage.getItem('dialog.interface-language')); } catch { /* The stored profile takes priority. */ }
updateStaticText();
const board = $('board'), chat = $('chat'), messages = $('messages'), textBox = $('compose-text');
const translationBox = $('compose-translation');
let mobileSide = 0;
const mobileHintKey = 'samereply.mobile-swipe-hint';
const mobileLangCodes = {
  ru:'RUS', es:'ESP', en:'ENG', pt:'POR', fr:'FRA', de:'DEU', it:'ITA', nl:'NLD', ca:'CAT', eu:'EUS', gl:'GLG',
  sv:'SWE', no:'NOR', da:'DAN', fi:'FIN', is:'ISL', el:'ELL', pl:'POL', cs:'CES', sk:'SLK', sl:'SLV', hr:'HRV',
  sr:'SRP', bs:'BOS', ro:'RON', hu:'HUN', bg:'BUL', uk:'UKR', be:'BEL', lt:'LIT', lv:'LAV', et:'EST', tr:'TUR',
  ar:'ARA', he:'HEB', fa:'FAS', ur:'URD', hi:'HIN', bn:'BEN', pa:'PAN', gu:'GUJ', ta:'TAM', te:'TEL', kn:'KAN',
  ml:'MAL', mr:'MAR', ne:'NEP', si:'SIN', th:'THA', vi:'VIE', id:'IND', ms:'MSA', tl:'TGL', zh:'ZHO', ja:'JPN',
  ko:'KOR', sw:'SWA', af:'AFR', am:'AMH', ka:'KAT', hy:'HYE',
};
const mobileLangCode = code => mobileLangCodes[code] || (code ? code.slice(0,3).toUpperCase() : 'AUTO');
function updateMobileLangBadges() {
  if (!remoteMobile) return;
  for (const id of ['left-lang','right-lang']) {
    const badge = $(id + '-code');
    if (badge) badge.textContent = mobileLangCode($(id).value);
  }
}
function readMobileHintCount() {
  try { return Number(localStorage.getItem(mobileHintKey) || 0); } catch { return 2; }
}
function saveMobileHintCount(value) {
  try { localStorage.setItem(mobileHintKey, String(value)); } catch { /* Optional hint state. */ }
}
function updateMobileSideToggle() {
  if (!remoteMobile) return;
  const btn = $('mobile-side-toggle');
  if (!btn || !activeContact) { if (btn) btn.hidden = true; return; }
  const targetCode = mobileSide === 0 ? activeContact.right_lang : activeContact.left_lang;
  const targetName = targetCode ? languageName(targetCode) : t('Язык собеседника');
  $('mobile-side-label').textContent = targetName;
  btn.querySelector('.mobile-side-arrow').textContent = mobileSide === 0 ? '→' : '←';
  btn.dataset.side = String(mobileSide);
  const aria = t(mobileSide === 0 ? 'Показать переписку на языке: {0}' : 'Вернуться к переписке на языке: {0}', targetName);
  btn.setAttribute('aria-label', aria);
  btn.title = aria;
  btn.hidden = false;
}
if (remoteMobile) {
  document.addEventListener('gesturestart', event => event.preventDefault(), { passive: false });
  document.addEventListener('gesturechange', event => event.preventDefault(), { passive: false });
  document.addEventListener('touchmove', event => {
    if (event.touches.length > 1) event.preventDefault();
  }, { passive: false });
  const composeEl = $('composer').closest('.compose');
  const toolbarEl = $('composer').querySelector('.compose-toolbar');
  const mobileLangRow = el('div', null, 'mobile-lang-row');
  const langArrow = el('span', '→', 'mobile-lang-arrow');
  langArrow.setAttribute('aria-hidden', 'true');
  const mineLangLabel = $('left-lang').closest('.chat-language');
  const theirsLangLabel = $('right-lang').closest('.chat-language');
  for (const [label, id] of [[mineLangLabel,'left-lang'],[theirsLangLabel,'right-lang']]) {
    const chip = el('span', null, 'mobile-lang-chip');
    const badge = el('span', mobileLangCode($(id).value), 'mobile-lang-code');
    badge.id = id + '-code';
    badge.setAttribute('aria-hidden', 'true');
    const caret = el('span', '▾', 'mobile-lang-caret');
    caret.setAttribute('aria-hidden', 'true');
    chip.append(badge, caret);
    label.append(chip);
  }
  const hint = $('reply-language-hint');
  composeEl.append(hint);
  mobileLangRow.append(mineLangLabel, langArrow, theirsLangLabel);
  toolbarEl.insertBefore(mobileLangRow, toolbarEl.querySelector('.compose-actions'));
  const sideBtn = $('mobile-side-toggle');
  sideBtn.onclick = () => {
    delete sideBtn.dataset.hint;
    saveMobileHintCount(2);
    const width = messages.clientWidth;
    if (width > 0) messages.scrollTo({ left: mobileSide === 0 ? width : 0, behavior: 'smooth' });
  };
  messages.addEventListener('scroll', () => {
    const width = messages.clientWidth;
    if (!width) return;
    const next = messages.scrollLeft > width * 0.45 ? 1 : 0;
    if (next === mobileSide) return;
    mobileSide = next;
    if (next === 1) {
      delete sideBtn.dataset.hint;
      saveMobileHintCount(2);
    }
    updateMobileSideToggle();
  }, { passive: true });
}
let lastComposeBox = textBox;
for (const field of [textBox,translationBox]) field.onfocus = () => { lastComposeBox = field; };
const chatFiles = $('chat-files');
chatFiles.addEventListener('toggle', () => { if (chatFiles.open && reading?.lazyFiles) void refreshChat(); });
const emojiPicker = $('emoji-picker'), emojiToggle = $('compose-emoji');
const mic = $('compose-mic'), dictationStatus = $('dictation-status');
const canRecord = !!(navigator.mediaDevices?.getUserMedia && (window.MediaRecorder || window.AudioContext));
const canPlayOggOpus = !!document.createElement('audio').canPlayType('audio/ogg; codecs=opus');
const playableAudioUrl = url => (canPlayOggOpus ? url : `${url}?format=wav`);
let dictation, voiceReady = false;
let playingVoice;
const chatDock = $('chat-dock'), chatHome = chat.parentElement;
const compositions = new Map();
const previewIntervalMs = 2500;
const draftSaveDelay = 300;
const staleAfter = 2 * 24 * 60 * 60 * 1000;
let previewTimer, composingText = false, composingTranslation = false;
let lanes = [], active, dragged, boardVersion = 0, chatVersion = 0, searchTimer, noticeTimer;
let view = 'pipeline', activeContact, deleteTarget, addressKind;
let tourActive = false, tourStep = 'translator', translatorReady = false;
const layoutKey = 'dialog.pipeline-layout';
let pipelineLayout = 'list';
let layoutChanged = false;
try {
  const savedLayout = localStorage.getItem(layoutKey);
  if (savedLayout === 'columns' || savedLayout === 'list') pipelineLayout = savedLayout;
} catch { /* Use the default if storage is unavailable. */ }
let reading, readFrame;

function composition(id = active) {
  if (!id) return;
  if (!compositions.has(id)) compositions.set(id, { text:'', files:[], version:0, savedVersion:0, hydrated:false });
  return compositions.get(id);
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function channelIcon(channel) {
  const icon = el('img', null, 'channel-icon');
  icon.src = channel === 'email' ? '/icons/email.svg' : '/icons/whatsapp.svg';
  icon.alt = icon.title = channels[channel];
  return icon;
}
function contactEndpoints(contact) {
  if (contact.group_jid) {
    const endpoint = el('span', null, 'contact-endpoint');
    endpoint.append(channelIcon('whatsapp'),el('span',contact.group_since ? t('Группа WhatsApp') : t('Группа отключена')));
    return [endpoint];
  }
  return [['whatsapp',contact.number],['email',contact.email]].filter(([,value]) => value).map(([kind,value]) => {
    const endpoint = el('span', null, 'contact-endpoint');
    endpoint.dataset.channel = kind;
    endpoint.append(channelIcon(kind), el('span', value));
    return endpoint;
  });
}
function button(text, action, className = 'button') {
  const node = el('button', text, className);
  node.type = 'button';
  node.onclick = action;
  return node;
}
function timeTag(timestamp, label, className) {
  const time = el('time', label, className);
  time.dateTime = new Date(timestamp).toISOString();
  time.title = exactMessageTime(timestamp);
  return time;
}
function unreadBadge(count) {
  const badge = el('span', count, 'unread-count');
  badge.title = t("Непрочитанные: {0}", count);
  return badge;
}
function updateVisibleTimes() {
  if (document.hidden) return;
  const now = Date.now();
  for (const time of document.querySelectorAll('time[data-age], time[data-day]')) {
    const label = time.dataset.age
      ? messageAge(Number(time.dataset.age), now)
      : dayTitle(Number(time.dataset.day), now);
    if (time.textContent !== label) time.textContent = label;
  }
  for (const row of $('chat-list').querySelectorAll('[data-activity]')) updateChatListTone(row, now);
}
let workspaceRestoring = false;
async function api(path, body, signal, keepalive = false) {
  if (workspaceRestoring && body !== undefined) throw new DOMException('Workspace restore in progress','AbortError');
  const res = await fetch(`/api${path}`, body === undefined ? {signal} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),signal,keepalive,
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || t('Доска недоступна.')), { status:res.status, mergePair:data.mergePair });
  return data;
}
function showError(error, target = chat.open ? $('chat-error') : $('notice')) {
  clearTimeout(noticeTimer);
  target.textContent = localizedError(error.message);
  target.hidden = false;
  if (target.id === 'notice') noticeTimer = setTimeout(() => { target.hidden = true; }, 7000);
}
function formError(form) {
  const target = form.querySelector('.form-error');
  target.hidden = true;
  return target;
}
async function execute(control, action, errorTarget) {
  control.disabled = true;
  if (chat.open) $('chat-error').hidden = true;
  try { return await action(); }
  catch (error) { showError(error, errorTarget); }
  finally { control.disabled = false; }
}
function dialogButton(id, dialog, prepare = () => {}) {
  $(id).onclick = () => { prepare(); $(dialog).showModal(); };
}
for (const node of document.querySelectorAll('[data-close]')) node.onclick = () => node.closest('dialog').close();
// A click outside a window closes it exactly like Escape.
for (const dialog of document.querySelectorAll('dialog')) dialog.closedBy = 'any';
dialogButton('about-open','about-dialog');
dialogButton('privacy-open','privacy-dialog');
for (const button of document.querySelectorAll('[data-translation-terms]')) button.onclick = () => $('privacy-dialog').showModal();
const sharingLabel = recipient => t('Принимаю условия перевода и политику конфиденциальности. Разрешаю передавать текст сервису {0}.',recipient);
const codexShare = $('codex-share');
function updateConsent() {
  const lang = getLanguage();
  for (const link of document.querySelectorAll('[data-policy]'))
    link.href = 'https://samereply.com/' + (lang === 'en' ? '' : lang+'/') + 'privacy';
  $('about-site').href = 'https://samereply.com/' + (lang === 'en' ? '' : lang);
  $('codex-share-text').textContent = sharingLabel('OpenAI');
}
function setCodexButtons() {
  $('translation-connect').disabled = $('translation-device').disabled = !codexShare.checked;
}
codexShare.onchange = setCodexButtons;
function resetCodexConsent() {
  codexShare.checked = false;
  setCodexButtons();
}
updateConsent();
resetCodexConsent();

const exits = $('exits');
// Keep the pressed card in the DOM until dragstart takes over or the click ends.
let holdingCard = false, refreshOnRelease = false;
board.addEventListener('pointerdown', event => {
  if (event.button === 0 && event.target.closest('.contact-card')) holdingCard = true;
});
function releaseCard() {
  holdingCard = false;
  if (refreshOnRelease && !dragged) void refreshBoard();
  refreshOnRelease = false;
}
document.addEventListener('pointerup',releaseCard);
document.addEventListener('pointercancel',releaseCard);
window.addEventListener('blur',releaseCard);
function endDrag() {
  const card = dragged;
  dragged = undefined;
  exits.hidden = true;
  for (const node of document.querySelectorAll('[data-over]')) delete node.dataset.over;
  return card;
}
function preview(c) {
  if (c.mail_notice === 'oversized') return t('Письмо слишком большое');
  if (c.mail_notice === 'unreadable') return t('Письмо не удалось прочитать');
  const body = (c.direction === 'in' ? c.left_text || c.right_text : c.left_text)
    || (!c.direction ? '' : c.voice_state ? t('Голосовое сообщение') : t('Вложение'));
  return c.group_jid && c.direction === 'in' ? (c.group_sender || t('Участник группы')) + ': ' + body : body;
}
function emptyBoardText() {
  return $('search').value.trim() ? t('Нет совпадений') : t('Переписок пока нет');
}
function openDelete(card) {
  deleteTarget = card;
  $('delete-description').textContent = t("«{0}» и её сообщения исчезнут из SameReply. Сообщения в WhatsApp или на почте останутся.", card.name || card.number || card.email);
  formError($('delete-form'));
  $('delete-dialog').showModal();
}
async function moveOut(card, outcome, confirmed = false) {
  const state = compositions.get(card.id);
  const path = `/contacts/${card.id}/exit`;
  if (state?.closing || state?.pending === 'send') throw new Error(t('Дождись окончания отправки.'));
  if (state) state.closing = true;
  if (active === card.id) chat.inert = true;
  try {
    if (state && outcome !== 'delete') {
      await autosaveDraft(state,card.id);
      if (state.saveFailed || state.savedVersion !== state.version || needsTranslationSave(state))
        throw new Error(t('Черновик не сохранён. Попробуй ещё раз.'));
    }
    const {pendingDrafts} = await api(path,{outcome,confirmed});
    if (pendingDrafts) {
      const dialog = $('discard-dialog');
      $('discard-action').textContent = outcome === 'completed' ? t('Удалить черновик и завершить') : t('Удалить черновик и отметить отменённой');
      dialog.returnValue = '';
      dialog.showModal();
      await new Promise(resolve => dialog.addEventListener('close',resolve,{once:true}));
      if (dialog.returnValue !== 'discard') return;
      await api(path,{outcome,discard:pendingDrafts});
    }
    clearTimeout(state?.saveTimer);
    compositions.delete(card.id);
    if (active === card.id) chat.close();
  } finally {
    if (state) state.closing = false;
    if (active === card.id) { chat.inert = false; schedulePreview(); }
  }
  await refreshBoard();
}
$('delete-form').onsubmit = e => {
  e.preventDefault();
  void execute(e.submitter, async () => {
    await moveOut(deleteTarget, 'delete', true);
    $('delete-dialog').close();
  }, formError(e.currentTarget));
};
for (const zone of exits.children) {
  zone.ondragover = e => { if (dragged) { e.preventDefault(); zone.dataset.over = ''; } };
  zone.ondragleave = () => { delete zone.dataset.over; };
  zone.ondrop = e => {
    e.preventDefault();
    const card = endDrag();
    if (!card) return;
    if (zone.dataset.exit === 'delete') openDelete(card);
    else void moveOut(card, zone.dataset.exit).catch(showError);
  };
}

function renderBoard(contacts) {
  const content = document.createDocumentFragment();
  for (const lane of lanes) {
    const column = el('section', null, 'lane');
    const holder = el('div', null, 'lane-body');
    const heading = el('div', null, 'lane-header');
    const list = contacts.filter(c => c.lane === lane.id);
    column.dataset.lane = lane.id;
    const tools = el('div', null, 'lane-tools');
    const remove = button('−', () => removeLane(lane), 'button icon quiet lane-remove');
    const rename = button('✎', () => openLane(lane), 'button icon quiet');
    const add = button('+', () => openLane(null,lane.id), 'button icon quiet lane-add');
    remove.disabled = lanes.length === 1;
    remove.title = remove.disabled ? t('Последнюю колонку удалить нельзя.') : t('Удалить колонку');
    rename.title = t("Переименовать колонку «{0}»", laneLabel(lane));
    add.title = t('Добавить колонку справа');
    for (const control of [remove,rename,add]) control.setAttribute('aria-label',control.title);
    tools.append(remove,rename,add);
    heading.append(el('h2', laneLabel(lane)), el('span', list.length, 'count'), tools);
    column.append(heading, holder);
    column.ondragover = event => {
      if (!dragged) return;
      event.preventDefault(); column.dataset.over = '';
    };
    column.ondragleave = event => { if (!column.contains(event.relatedTarget)) delete column.dataset.over; };
    column.ondrop = event => {
      event.preventDefault();
      const selected = endDrag();
      if (selected && selected.lane !== lane.id) void api(`/contacts/${selected.id}`, { lane: lane.id }).then(refreshBoard).catch(showError);
      else void refreshBoard();
    };
    for (const c of list) {
      const card = button(null, () => void openChat(c.id).catch(showError), 'contact-card');
      card.toggleAttribute('data-group',!!c.group_jid);
      card.dataset.tone = c.direction || '';
      card.draggable = true;
      card.ondragstart = e => { dragged = c; exits.hidden = !!c.group_jid; e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'move'; };
      card.ondragend = () => { endDrag(); void refreshBoard(); };
      const title = el('span', null, 'card-title');
      const channel = c.channel || (c.number || c.group_jid ? 'whatsapp' : 'email');
      title.append(channelIcon(channel), el('b', c.name || t('Без имени')));
      if (c.last_at) {
        const time = timeTag(c.last_at, messageAge(c.last_at), 'card-time');
        time.dataset.age = c.last_at;
        title.append(time);
      }
      if (c.unread) title.append(unreadBadge(c.unread));
      card.append(title, el('small', c.group_jid ? t('Группа WhatsApp') : channel === 'email' ? c.email : c.number));
      const snippet = preview(c);
      if (snippet) card.append(el('span', snippet));
      card.title = c.direction === 'in' ? t('Требуется ответ') : c.direction === 'out' ? t('Ответ отправлен') : c.group_jid ? t('Группа WhatsApp') : t('Новый контакт');
      holder.append(card);
    }
    if (!list.length) holder.append(el('p', emptyBoardText(), 'lane-empty'));
    content.append(column);
  }
  const scroll = board.scrollLeft;
  board.replaceChildren(content);
  board.scrollLeft = scroll;
}
function updateChatListTone(row, now) {
  const last = Number(row.dataset.activity);
  row.toggleAttribute('data-stale', last > 0 && now - last >= staleAfter);
}
const inactiveGroup = c => !!c?.group_jid && !c.group_since;
const usesChatDock = () => !reviewDemo && view === 'pipeline' && pipelineLayout === 'list';
function listRow(id) {
  return id ? $('chat-list').querySelector(`[data-contact="${CSS.escape(id)}"] .chat-list-row`) : null;
}
function updateChatDock() {
  const shown = chat.open && chat.parentElement === chatDock;
  $('list-view').toggleAttribute('data-chat-open', shown);
  $('chat-placeholder').hidden = shown;
  $('chat-list').querySelector('[aria-current]')?.removeAttribute('aria-current');
  if (shown) listRow(active)?.setAttribute('aria-current','true');
}
function renderChatList(contacts) {
  const list = $('chat-list');
  const ordered = [...contacts.filter(c => c.last_at), ...contacts.filter(c => !c.last_at)];
  const stages = new Map(lanes.map(lane => [lane.id, laneLabel(lane)]));
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const remaining = new Map([...list.children].map(item => [item.dataset.contact, item]));
  const now = Date.now();
  let cursor = list.firstElementChild;
  for (const c of ordered) {
    const item = remaining.get(c.id) || el('li');
    remaining.delete(c.id);
    item.dataset.contact = c.id;
    const row = item.firstElementChild || item.appendChild(button(null, () => void openChat(c.id).catch(showError), 'chat-list-row'));
    row.dataset.activity = c.last_at || c.created;
    updateChatListTone(row, now);
    const channel = c.channel || (c.number || c.group_jid ? 'whatsapp' : 'email');
    const name = c.name || c.number || c.email || t('Без имени');
    const stage = stages.get(c.lane);
    const snippet = preview(c);
    const text = snippet && ((c.direction === 'out' ? t('Вы: ') : '') + snippet);
    const signature = JSON.stringify([getLanguage(), name, c.number, c.email, c.group_jid, c.group_since, channel, stage, text, c.direction, c.last_at, c.unread]);
    if (item.signature !== signature) {
      item.signature = signature;
      row.toggleAttribute('data-group',!!c.group_jid);
      row.dataset.tone = c.direction || '';
      row.toggleAttribute('data-unread', c.unread > 0);
      const initials = c.name?.trim().split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toUpperCase();
      const avatar = el('span', initials || (channel === 'email' ? '@' : 'WA'), 'chat-list-avatar');
      avatar.setAttribute('aria-hidden','true');
      const main = el('span', null, 'chat-list-main');
      const meta = el('small', null, 'chat-list-meta');
      const status = el('span');
      status.append(el('span', stage), el('span', t(' · Без движения'), 'chat-list-idle'));
      meta.append(...contactEndpoints(c));
      if (stage) meta.append(status);
      main.append(el('b', name));
      if (text) main.append(el('span', text, 'chat-list-preview'));
      main.append(meta);
      const detail = el('span', null, 'chat-list-detail');
      if (c.last_at) {
        const time = timeTag(c.last_at, messageAge(c.last_at), 'card-time');
        time.dataset.age = c.last_at;
        detail.append(time);
      }
      if (c.unread) {
        const badge = unreadBadge(c.unread);
        badge.setAttribute('aria-hidden','true');
        detail.append(badge, el('span', t("Непрочитанные: {0}", c.unread), 'sr-only'));
      }
      row.replaceChildren(avatar, main, detail);
    }
    if (item !== cursor) {
      if (item.parentNode === list && list.moveBefore) list.moveBefore(item, cursor);
      else list.insertBefore(item, cursor);
    }
    cursor = item.nextElementSibling;
  }
  for (const item of remaining.values()) item.remove();
  updateChatDock();
  if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll:true });
  const empty = $('chat-list-empty');
  empty.textContent = emptyBoardText();
  empty.hidden = !!ordered.length;
}
function renderArchive(contacts) {
  const rows = contacts.map(c => {
    const tr = el('tr');
    const name = el('td');
    name.append(button(c.name || c.number || c.email || t('Без имени'), () => void openChat(c.id).catch(showError), 'archive-link'));
    if (c.unread) name.append(unreadBadge(c.unread));
    const status = el('td', inactiveGroup(c) ? t('Группа отключена') : outcomes[c.closed] || laneLabel(lanes.find(l => l.id === c.lane)) || t('В работе'));
    status.dataset.state = inactiveGroup(c) ? 'disconnected' : c.closed || 'active';
    tr.append(name, status, el('td', c.group_jid ? t('Группа WhatsApp') : channels[c.channel || (c.number ? 'whatsapp' : 'email')]), el('td', preview(c)),
      el('td', exactMessageTime(c.closed_at || c.last_at || c.created)));
    return tr;
  });
  $('archive-rows').replaceChildren(...rows);
  $('archive-empty').hidden = !!rows.length;
}
function renderAddressBook(entries) {
  const rows = $('book-rows');
  const signature = JSON.stringify([getLanguage(),entries]);
  if (rows.dataset.signature !== signature) {
    rows.dataset.signature = signature;
    rows.replaceChildren(...entries.map(entry => {
      const { id, name, number, email, chat_id } = entry;
      const tr = el('tr');
      const cell = el('td');
      const open = button(chat_id ? t('Открыть чат') : t('В воронку'), () => void execute(open, async () => {
        const chat = await api(`/address-book/${id}/open-chat`,{});
        $('search').value = '';
        showView('pipeline');
        await openChat(chat.id);
      }));
      cell.append(open);
      tr.append(...[name || number || email,number,email].map(value => {
        const td = el('td');
        td.append(el('bdi',value || '—'));
        if (value) td.title = value;
        return td;
      }),cell);
      return tr;
    }));
  }
  $('book-scroll').hidden = !entries.length;
  const empty = $('book-empty');
  empty.hidden = !!entries.length;
  empty.textContent = $('search').value.trim() ? t('По этому запросу ничего не найдено.') : t('Записная книжка пока пуста.');
}
async function refreshBoard() {
  const version = ++boardVersion;
  try {
    const query = new URLSearchParams({ q:$('search').value, view, status:$('archive-status').value });
    const data = await api(`/${view === 'contacts' ? 'address-book' : 'board'}?${query}`);
    if (version !== boardVersion || dragged) return;
    if (holdingCard && !board.hidden) { refreshOnRelease = true; return; }
    if (view === 'contacts') { renderAddressBook(data); return; }
    lanes = data.lanes;
    if (view === 'archive') renderArchive(data.contacts);
    else if (usesChatDock()) renderChatList(data.contacts);
    else renderBoard(data.contacts);
    if (chat.open && activeContact) updateLanes(activeContact.lane);
  } catch (error) { showError(error); }
}
$('search').oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshBoard, 130);
};
function updateView() {
  const archived = view === 'archive';
  const contacts = view === 'contacts';
  const pipeline = view === 'pipeline';
  const list = pipelineLayout === 'list';
  $('pipeline-open').setAttribute('aria-pressed', pipeline);
  $('archive-open').setAttribute('aria-pressed', archived);
  $('address-book-open').setAttribute('aria-pressed', contacts);
  $('layout-columns').setAttribute('aria-pressed', !list);
  $('layout-list').setAttribute('aria-pressed', list);
  $('pipeline-actions').hidden = !pipeline;
  $('section-bar').hidden = pipeline;
  board.hidden = !pipeline || list;
  $('list-view').hidden = !pipeline || !list;
  $('archive').hidden = !archived;
  $('address-book').hidden = !contacts;
  const newChat = $('contact-open');
  const search = $('search');
  const listTools = $('list-tools');
  if (pipeline && list) {
    if (!listTools.contains(search)) listTools.append(search.parentElement,newChat);
  } else if (listTools.contains(search)) {
    $('pipeline-actions').before(search.parentElement);
    $('pipeline-actions').parentElement.append(newChat);
  }
  newChat.hidden = contacts;
  const searchLabel = contacts ? t('Поиск по имени, номеру или почте') : t('Найти контакт или сообщение');
  search.placeholder = pipeline ? t('Поиск') : searchLabel;
  search.setAttribute('aria-label',searchLabel);
  search.title = searchLabel;
  $('view-heading').textContent = contacts ? t('Контакты') : archived ? t('Архив') : '';
}
function showView(selected) {
  view = selected;
  if (!usesChatDock() && chat.parentElement === chatDock && chat.open) chat.close();
  updateView();
  void refreshBoard();
}
for (const layout of ['columns','list']) {
  $(`layout-${layout}`).onclick = () => {
    if (pipelineLayout === layout) return;
    if (dragged) endDrag();
    pipelineLayout = layout;
    layoutChanged = true;
    try { localStorage.setItem(layoutKey, layout); } catch { /* The current tab can still switch views. */ }
    if (window.dialogDesktop) void api('/layout',{ layout }).catch(showError);
    showView('pipeline');
  };
}
updateView();
if (window.dialogDesktop) void api('/layout').then(({ layout }) => {
  if (layoutChanged || !['columns','list'].includes(layout)) return;
  pipelineLayout = layout;
  showView(view);
}).catch(showError);
$('pipeline-open').onclick = () => showView('pipeline');
$('archive-open').onclick = () => showView('archive');
$('address-book-open').onclick = () => showView('contacts');
$('archive-status').onchange = refreshBoard;
function openLane(lane,after) {
  const form = $('lane-form');
  $('lane-title').textContent = lane ? t('Переименовать колонку') : t('Новая колонка');
  form.elements.name.value = lane?.name ?? '';
  formError(form);
  form.onsubmit = e => {
    e.preventDefault();
    void execute(e.submitter, async () => {
      const result = await api(lane ? `/lanes/${lane.id}` : '/lanes', { name:form.elements.name.value, after });
      $('lane-dialog').close();
      if (!lane) {
        await refreshBoard();
        board.querySelector(`[data-lane="${CSS.escape(result.id)}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});
      }
    }, formError(form));
  };
  $('lane-dialog').showModal();
}
function removeLane(lane) {
  const form = $('lane-remove-form');
  const select = form.elements.destination;
  $('lane-remove-title').textContent = t('Удалить колонку «{0}»?',laneLabel(lane));
  $('lane-remove-note').textContent = lane.total
    ? t('Карточек для переноса: {0}, включая скрытые поиском. Переписки сохранятся.',lane.total)
    : t('Переписки и архив сохранятся.');
  select.disabled = select.parentElement.hidden = !lane.total;
  select.replaceChildren(new Option(t('Выбери колонку'),''),...lanes.filter(l => l.id !== lane.id).map(l => new Option(laneLabel(l),l.id)));
  formError(form);
  form.onsubmit = e => {
    e.preventDefault();
    void execute(e.submitter, async () => {
      await api(`/lanes/${lane.id}/remove`,{total:lane.total,destination:select.value});
      $('lane-remove-dialog').close();
      await refreshBoard();
    }, formError(form));
  };
  $('lane-remove-dialog').showModal();
}
const groupForm = $('group-form');
function chooseChatKind(group) {
  $('contact-form').hidden = group;
  groupForm.hidden = !group;
  $('contact-add').setAttribute('aria-pressed',!group);
  $('group-add').setAttribute('aria-pressed',group);
}
dialogButton('contact-open', 'contact-dialog', () => {
  chooseChatKind(false);
  $('contact-form').reset();
  formError($('contact-form'));
});
$('contact-add').onclick = () => chooseChatKind(false);
async function showNewChat(id) {
  $('contact-dialog').close();
  $('search').value = '';
  view = 'pipeline';
  updateView();
  await refreshBoard();
  await openChat(id);
}
$('contact-form').onsubmit = e => {
  e.preventDefault();
  const form = e.currentTarget;
  void execute(form.querySelector('button:not([type])'), async () => {
    const c = await api('/contacts', Object.fromEntries(new FormData(form)));
    await showNewChat(c.id);
  }, formError(form));
};

$('group-add').onclick = e => {
  if (!groupForm.hidden && !$('group-choice').disabled) return;
  chooseChatKind(true);
  const choice = $('group-choice');
  choice.disabled = true;
  choice.replaceChildren(new Option(t('Выбери группу WhatsApp'),''));
  $('group-connect').disabled = true;
  $('group-language').value = 'es';
  const error = formError(groupForm);
  void execute(e.currentTarget,async () => {
    const groups = await api('/whatsapp/groups/list',{});
    const enabled = new Set((await api('/board?view=groups')).contacts.filter(g => g.group_since).map(g => g.group_jid));
    const available = groups.filter(g => !enabled.has(g.jid));
    if (!available.length) { error.textContent = t('Нет других групп для подключения.'); error.hidden = false; return; }
    choice.append(...available.map(g => new Option(g.name,g.jid)));
    choice.disabled = $('group-connect').disabled = false;
  },error);
};
groupForm.onsubmit = e => {
  e.preventDefault();
  void execute(e.submitter,async () => {
    const group = await api('/whatsapp/groups/enable',Object.fromEntries(new FormData(groupForm)));
    await showNewChat(group.id);
  },formError(groupForm));
};
$('group-off').onclick = e => {
  if (!activeContact?.group_jid) return;
  const id = activeContact.id;
  void execute(e.currentTarget,async () => {
    await api(`/whatsapp/groups/${id}/disable`,{});
    if (active === id) chat.close();
    await refreshBoard();
  },$('chat-error'));
};

const settings = $('settings');
const languageDialog = $('language-dialog');
const languageForm = $('language-form');
const displayNames = new Map();
function languageName(code) {
  if (!langs[code] || isInterfaceLanguage(code)) return langs[code];
  const locale = getLocale();
  if (!displayNames.has(locale)) displayNames.set(locale,new Intl.DisplayNames(locale,{ type:'language' }));
  return displayNames.get(locale).of(code);
}
function updateLanguageOptions() {
  const entries = Object.keys(langs).map(code => [code,languageName(code)]);
  for (const [id, placeholder] of [['left-lang'], ['primary-language'], ['right-lang','Определить автоматически'],
    ['contact-language','По первому сообщению'], ['group-language']]) {
    const select = $(id), previous = select.value;
    select.replaceChildren(...(placeholder ? [new Option(t(placeholder),'')] : []),
      ...entries.map(([code,label]) => new Option(label,code)));
    if (Object.hasOwn(langs,previous) || placeholder && !previous) select.value = previous;
  }
  for (const [code,label] of entries) {
    const text = $('fluent-'+code)?.parentNode.lastChild;
    if (text) text.nodeValue = label;
  }
}
for (const code of Object.keys(langs)) {
  const input = el('input'), label = el('label', languageName(code));
  Object.assign(input, { type:'checkbox', name:'fluent', value:code, id:'fluent-' + code });
  label.htmlFor = input.id;
  label.prepend(input);
  $('fluent-languages').append(label);
}
updateLanguageOptions();
let savedLanguagePreferences = defaultLanguagePreferences;
const primaryLanguage = $('primary-language');
const fluentInputs = languageForm.querySelectorAll('[name=fluent]');
function filterFluentLanguages() {
  for (const input of fluentInputs) input.parentElement.hidden = input.disabled = input.value === primaryLanguage.value;
}
primaryLanguage.onchange = filterFluentLanguages;
function setLanguageForm(prefs) {
  savedLanguagePreferences = prefs;
  primaryLanguage.value = prefs.primary;
  for (const input of fluentInputs) input.checked = prefs.fluent.includes(input.value);
  filterFluentLanguages();
  $('language-summary').textContent = t("Основной: {0}", languageName(prefs.primary)) +
    (prefs.fluent.length ? t(" · Без перевода: {0}", prefs.fluent.map(languageName).join(', ')) : '');
}
setLanguageForm(defaultLanguagePreferences);
$('language-open').onclick = e => void execute(e.currentTarget, async () => {
  const prefs = await api('/languages');
  if (!settings.open) return;
  setLanguageForm(prefs);
  formError(languageForm);
  languageDialog.showModal();
}, formError(settings));
async function saveLanguages() {
  if (languageForm.inert) return false;
  const data = new FormData(languageForm);
  const error = formError(languageForm);
  languageForm.inert = true;
  try {
    setLanguageForm(await api('/languages', { primary:data.get('primary'), fluent:data.getAll('fluent') }));
    if (!languageDialog.open) return false;
    languageDialog.close();
    return true;
  } catch (failure) {
    showError(failure,error);
    error.scrollIntoView({block:'nearest'});
    return false;
  } finally {
    languageForm.inert = false;
  }
}
languageForm.onsubmit = async e => {
  e.preventDefault();
  if (await saveLanguages() && tourActive && tourStep === 'languages') navigateTour(2);
};
dialogButton('settings-open', 'settings', () => {
  const error = formError(settings);
  void refreshStatus();
  void refreshPhonePairing();
  void refreshLoginItem();
  void api('/languages').then(prefs => {
    if (settings.open && !languageDialog.open) setLanguageForm(prefs);
  }).catch(failure => showError(failure, error));
});
const aiDialog = $('openai-dialog'), modelForm = $('openai-model-form'), keyForm = $('openai-key-form');
const aiPages = ['openai-method','openai-connection','openai-model-step','openai-result'];
const modelSelect = $('openai-model'), effortSelect = $('openai-effort');
const effortLabels = { '':'По умолчанию', none:'Без размышления', minimal:'Минимальный (Minimal)', low:'Низкий (Low)', medium:'Средний (Medium)',
  high:'Высокий (High)', xhigh:'Очень высокий (Extra High)', max:'Максимальный (Max)' };
const desktop = window.dialogDesktop;
const sendDialog = createSendDialog(api);
const plusStatus = createPlusStatus(api);
const websiteActions = websiteTools(api,desktop?.desktopUpdate);
desktop?.onWindowHidden?.(sendDialog.cancel);
const welcomeGuide = $('welcome-guide');
let reviewDemo, reviewSent = false, reviewHadPreview = false, guideBusy = false;
let reviewCoachHidden = false, tourSave = Promise.resolve(), reviewTranslatorSteps = false;
const coach = createCoach();
const tourDialogs = new Set(['settings','language-dialog','contact-dialog','email-dialog',
  'book-file-dialog','wa-import-dialog','address-dialog','merge-dialog','lane-dialog','lane-remove-dialog','chat']);
const editedTourDialogs = new WeakSet();
let pendingTour;
let waState, mailState;
const tip = key => tips[key][getLanguage()];
document.addEventListener('input', ({ target }) => {
  if (!target.form || target.id === 'mic-input') return;
  const modal = target.closest('dialog:modal');
  if (modal !== chat && tourDialogs.has(modal?.id)) editedTourDialogs.add(modal);
});
document.addEventListener('close', ({ target }) => {
  editedTourDialogs.delete(target);
  if (tourActive && pendingTour?.modal === target) navigateTour(pendingTour.index);
}, true);
// Each candidate pairs an actual control with the instruction for that screen.
function tourCues(step) {
  const wa = waState === 'connected', mail = mailState === 'connected';
  const settingsCue = key => ['#settings-open',tip(key)];
  const translator = key => [['#settings #openai-open',tip(key)],settingsCue(key)];
  switch (step.id) {
    case 'translator': return translator('noTranslator');
    case 'languages': return [
      ['#language-dialog #primary-language',tip('languages')],
      ['#settings #language-open',tip('chooseLanguages')],settingsCue('openLanguages')];
    case 'demo': return translatorReady ? [['#tour-demo-open',tip('demo')]] : translator('noDemo');
    case 'whatsapp': return [
      ['#settings #qr',tip('waQR')],['#settings #wa-connect',tip('waStart')],
      ['#settings #wa-status',wa ? tip('waDone') : $('wa-status').textContent],
      settingsCue(wa ? 'waDone' : 'waOpen')];
    case 'reply': {
      const state = composition(), channel = state?.reply?.channel || activeContact?.channel;
      const connected = channel ? (channel === 'email' ? mail : wa) : wa || mail;
      const cues = [['#contact-form [name="number"]',tip('newContact')]];
      if (view === 'pipeline' && activeContact && !activeContact.group_jid) {
        if (needsReplyLanguage(state,activeContact)) cues.push(['#right-lang',t('Сначала выбери язык собеседника')]);
        const direct = directCompose(activeContact);
        const ready = readyToSend(state);
        const copy = !connected ? tip('noChannel') : direct ? tip('direct') : !translatorReady ? tip('noTranslator') :
          state?.pending === 'preview' ? t('Переводим…') : ready ? tip('realReady') : tip('realReply');
        cues.push([ready && !direct && connected ? '#compose-translation' : '#compose-text',copy]);
      }
      if (!wa && !mail) cues.push(['#settings #wa-connect, #settings #email-open',tip('noChannel')],settingsCue('noChannel'));
      return [...cues,['#contact-open',tip('openChat')],['#pipeline-open',tip('openBoard')]];
    }
    case 'files': return translatorReady ? [['#tour-demo-open',tip('filesOpen')]] : translator('filesInfo');
    case 'voice': {
      const ready = voiceReady || $('voice-install-status').dataset.state === 'ready';
      if ($('voice-settings').hidden || !$('voice-install-status').dataset.state) return ready
        ? [['#compose-mic',tip('voiceReady')],['#pipeline-open',tip('voiceReady')]]
        : [['#messages .voice-play',tip('listen')],['#pipeline-open',tip('listen')]];
      if (ready) {
        const key = {recording:'voiceTest',success:'voiceSuccess'}[micTest.dataset.phase] || 'voiceReady';
        return [[key === 'voiceSuccess' ? '#mic-result' : '#mic-test',tip(key)],settingsCue('voiceOpen')];
      }
      return [['#voice-install',tip('voice')],
        ['#voice-install-status',$('voice-install-status').textContent],settingsCue('voiceOpen')];
    }
    case 'groups': return wa
      ? [['#group-form .form-error',groupForm.querySelector('.form-error').textContent],['#group-choice',tip('groupChoose')],
        ['#group-add',tip('groupAdd')],['#contact-open',tip('groups')],['#pipeline-open',tip('openBoard')]]
      : [['#settings #qr',tip('waQR')],['#settings #wa-connect',tip('groupsNeedWA')],
        ['#settings #wa-status',$('wa-status').textContent],settingsCue('groupsNeedWA')];
    case 'contacts': return [
      ['#wa-import-search',tip('choosePeople')],['#wa-import-empty',$('wa-import-empty').textContent],
      ['#book-file-choose',tip('chooseFile')],
      wa ? ['#book-import-wa',tip('importWA')] : ['#book-import-file',tip('importFile')],
      ['#address-book-open',tip('contacts')]];
    case 'email': return [
      ['#email-dialog input[name="address"]',tip('mailForm')],
      mail ? ['#settings #email-status',tip('mailDone')] : ['#settings #email-open',tip('mailOpen')],
      settingsCue(mail ? 'mailDone' : 'mail')];
    case 'link': return [
      ['#merge-match, #merge-search',tip('merge')],['#address-form [name="address"]',tip('address')],
      ['#add-email, #add-whatsapp',tip('link')],['#chat-channel',tip('linked')],
      ...(view === 'pipeline' ? [['.chat-list-row:not([data-group]), .contact-card:not([data-group])',tip('linkBoard')]] : []),
      ['#pipeline-open',tip(view === 'pipeline' ? 'linkEmpty' : 'linkBoard')]];
    case 'board': return [['.lane-tools',tip('columns')],['#pipeline-layout',tip('board')],['#pipeline-open',tip('openBoard')]];
    case 'backup': return [['#settings #workspace-save',tip('saveBackup')],settingsCue('backup')];
    case 'problems': return [['#help-open',tip('help')]];
    case 'plus': {
      // A locked phone button opens the Plus window, so one cue serves both plans.
      const copy = tip(phoneState?.locked ? 'plusFree' : 'plusPhone');
      return [['#settings #phone-connect',copy],settingsCue(phoneState?.locked ? 'plusFree' : 'plusPhone')];
    }
  }
}
function revealTourStep(step) {
  for (let modal = activeModal(); modal; modal = activeModal()) {
    if (step && findCue(modal,tourCues(step))) return;
    const draft = modal === chat && composition();
    if (!tourDialogs.has(modal.id) || editedTourDialogs.has(modal) || modal === chat &&
      (chat.inert || dictation || composingText || draft?.text || draft?.files.length || draft?.reply || draft?.pending)) {
      return modal;
    }
    modal.close();
  }
  if (step?.id === 'voice' && $('voice-install-status').dataset.state) settings.showModal();
}
function presentTour() {
  const index = tourSteps.findIndex(step => step.id === tourStep);
  const step = tourSteps[index];
  const practiceButton = $('tour-demo-open');
  practiceButton.hidden = !tourActive || !translatorReady || !['demo','files'].includes(tourStep);
  practiceButton.textContent = t(tourStep === 'files' ? 'Попробовать вложения' : 'Демочат');
  if (!tourActive || !step || aiDialog.open || pendingTour) { coach.hide(); return; }
  const locale = getLanguage();
  const connect = tourStep === 'translator' && !translatorReady;
  const number = tourStep === 'translator' ? 1 : index + aiPages.length;
  coach.show({ id:step.id, cues:() => [...tourCues(step),['#chat-dock .chat-close',tip('backToBoard')]], title:step.titles[locale],
    count:t('Шаг {0}',number),
    close:pauseTour, prev:index === 1 ? () => { if (!languageForm.inert) openTranslatorReview(3); } : index > 1 ? () => navigateTour(index-1) : null,
    next:connect ? () => void openAISettings() : async () => {
      if (step.id === 'languages' && languageDialog.open && !await saveLanguages()) return;
      if (tourActive && tourStep === step.id) navigateTour(index+1);
    },
    nextLabel:connect ? t('Настроить переводчик') : !practiceButton.hidden ? t('Пропустить') :
      index === tourSteps.length-1 ? t('Завершить обучение') : undefined });
}
function pauseTour() { tourActive = false; pendingTour = undefined; presentTour(); }
function navigateTour(index) {
  const next = tourSteps[index];
  // Never advance the counter or saved progress past an unfinished form.
  const modal = revealTourStep(next);
  pendingTour = modal && {modal,index};
  if (pendingTour) { coach.hide(); return; }
  const step = tourStep = next?.id ?? 'done';
  if (step === 'done') tourActive = false;
  tourSave = tourSave.then(() => api('/guide/tour',{step})).catch(showError);
  presentTour();
}
function advanceFromTranslator() {
  if (!tourActive || tourStep !== 'translator' || !translatorReady || aiDialog.open) return false;
  navigateTour(1);
  return true;
}
async function startTour(restart = false) {
  await refreshStatus();
  const index = restart ? 0 : tourSteps.findIndex(step => step.id === tourStep);
  tourActive = true;
  if (index <= 0) {
    navigateTour(translatorReady ? 1 : 0);
    if (!translatorReady) await openAISettings();
  } else navigateTour(index);
}
const setGuideVisibility = state => api('/guide',{state});
function revealSetting(id) {
  if (!settings.open) $('settings-open').click();
  const target = $(id);
  target.scrollIntoView({block:'nearest'});
  if (!target.hidden) target.focus({preventScroll:true});
}
const helpGuide = createHelpGuide({
  save:progress => api('/guide/progress',progress),
  hideReminder:() => setGuideVisibility('hidden'),
  hasTourProgress:() => tourStep !== 'translator' && tourStep !== 'done',
  runAction(id) {
    if (id === 'demo') return translatorReady ? desktop.openPractice() : openAISettings();
    if (id === 'translator') return openAISettings();
    if (id === 'language') { revealSetting('language-open'); $('language-open').click(); return; }
    const setting = { interface:'interface-language',whatsapp:'wa-status',workspace:'workspace-save',settings:'settings-title',phone:'phone-connect' }[id];
    if (setting) { revealSetting(setting); return; }
    if (settings.open) settings.close();
    if (id === 'email') { $('email-open').click(); return; }
    if (chat.open) chat.close();
    showView({contact:'pipeline',board:'pipeline',archive:'archive',contacts:'contacts',groups:'pipeline'}[id]);
    if (id === 'contact' || id === 'groups') $('contact-open').click();
    if (id === 'groups') $('group-add').click();
  },
});
if (desktop?.reviewShortcut) {
  $('review-open').hidden = false;
  $('review-open').onclick = e => void execute(e.currentTarget,desktop.openDemo);
}
async function actOnGuide(control, choice) {
  if (guideBusy) return;
  guideBusy = true;
  try {
    await execute(control,async () => {
      await setGuideVisibility(choice === 'hidden' ? 'hidden' : 'later');
      if (welcomeGuide.open) welcomeGuide.close();
      if (choice === 'try') await startTour();
    }, welcomeGuide.open ? formError(welcomeGuide) : settings.open ? formError(settings) : $('notice'));
  } finally { guideBusy = false; }
}
if (desktop) {
  $('guide-settings').hidden = false;
  $('help-open').hidden = false;
  for (const [id,choice] of [['guide-try','try'],['guide-later','later'],['guide-hide','hidden']]) {
    $(id).onclick = e => void actOnGuide(e.currentTarget,choice);
  }
  for (const id of ['help-open','guide-settings-open']) {
    $(id).onclick = () => {
      if (welcomeGuide.open) { welcomeGuide.close(); void setGuideVisibility('later').catch(showError); }
      if (settings.open) settings.close();
      const atHelpStep = tourActive && tourStep === 'problems';
      pauseTour();
      helpGuide.open();
      // Opening help finishes that step; the Plus step follows once help is closed.
      if (atHelpStep) $('help-guide').addEventListener('close',() => {
        if (tourStep !== 'problems' || activeModal()) return;
        tourActive = true;
        navigateTour(tourSteps.findIndex(step => step.id === 'plus'));
      },{once:true});
    };
  }
  $('help-tour').onclick = () => { $('help-guide').close(); void startTour(); };
  $('help-restart-tour').onclick = () => { $('help-guide').close(); void startTour(true); };
  $('tour-demo-open').onclick = e => void execute(e.currentTarget,() => desktop.openPractice(tourStep === 'files'));
  desktop.onPracticeClosed(mode => {
    if (tourActive && tourStep === (mode === 'files' ? 'files' : 'demo')) navigateTour(tourSteps.findIndex(step => step.id === tourStep)+1);
  });
  welcomeGuide.addEventListener('cancel', e => { e.preventDefault(); $('guide-later').click(); });
}

function updateReviewTip(ready) {
  if (!reviewDemo) return;
  reviewHadPreview ||= ready;
  const state = composition();
  const practice = reviewSent ? ['#review-title',tip('demoSent')] :
    directCompose(activeContact) ? ['#right-lang',tip('sameDemo')] :
    state?.pending === 'preview' ? ['#create-draft',t('Переводим…')] :
    ready && !state.text.trim() ? ['#compose-preview-files',tip('fileReady')] :
    ready ? ['#compose-translation',tip('edit')] :
    state?.files.length && !state.text.trim() ? ['#create-draft',tip('attached')] :
    reviewDemo.files && !hasComposeContent(state) ? ['#compose-attach',tip('attach')] :
    ['#compose-text',tip(reviewHadPreview && hasComposeContent(state) ? 'revised' : 'write')];
  const message = reviewDemo.practice ? practice[1] : reviewSent ? t('Готово! Ответ остался в демочате. Можешь закрыть окно или попробовать ещё раз.')
    : ready ? t('Перевод готов. Попробуй поменять фразу или нажми зелёную стрелку, чтобы отправить ответ в демочат.')
    : reviewHadPreview ? t('Черновик изменился. Синяя стрелка ничего не отправит: дождись нового перевода.')
    : t('Справа сообщение собеседника, слева его перевод. Выбери фразу ниже и посмотри, как переводится твой ответ.');
  const help = $('review-help');
  if (help.textContent !== message) help.textContent = message;
  if (reviewDemo.guided && !reviewCoachHidden) {
    const target = reviewDemo.practice ? practice[0] : ready ? '#create-draft' : '#compose-text';
    coach.show({ id:target, cues:() => [[target,message]], title:t('Демочат'),
      next:() => window.close(),
      close() { reviewCoachHidden = true; coach.hide(); delete document.body.dataset.guidedDemo; } });
  }
}

function showReviewDemo(demo) {
  reviewDemo = demo;
  document.body.dataset.reviewDemo = '';
  document.body.toggleAttribute('data-practice-demo',!!demo.practice);
  document.body.toggleAttribute('data-practice-files',!!demo.files);
  if (demo.guided) document.body.dataset.guidedDemo = '';
  $('review-guide').hidden = false;
  updateReviewTip(false);
  $('chat-name').readOnly = true;
  textBox.setAttribute('aria-describedby','review-help');
  for (const sample of demo.samples) {
    const choice = button(sample, () => {
      if (textBox.disabled || textBox.readOnly) return;
      textBox.value = sample;
      textBox.dispatchEvent(new Event('input'));
      textBox.focus();
    });
    choice.lang = 'en';
    $('review-samples').append(choice);
  }
  chat.querySelector('.chat-close').onclick = () => window.close();
  chat.addEventListener('cancel',e => { e.preventDefault(); window.close(); });
  void openChat(demo.id);
}
let waitingBrowserSignIn = false, agentConnection;
if (desktop) {
  $('workspace-settings').hidden = false;
  for (const [id, run] of [['open',desktop.openWorkspace],['save',desktop.saveBackup],['restore',desktop.restoreBackup]]) {
    $(`workspace-${id}`).onclick = e => void execute(e.currentTarget,async () => {
      $('workspace-result').textContent = localizedError(await run());
    }, settings.querySelector('.form-error'));
  }
}
const phoneErrorCodes = {
  RUNTIME_UNAVAILABLE:'Не удалось создать приглашение. Попробуй ещё раз.',
  NO_PENDING_CANDIDATE:'Срок приглашения истёк.',
  PAIRING_NOT_READY:'Не удалось создать приглашение. Попробуй ещё раз.',
  LIMIT_REACHED:'Можно подключить до 3 устройств. Сначала отсоедините одно.',
  PHONE_STORE_INVALID:'Не удалось сохранить состояние телефона.',
};
const phoneEventLabels = {
  paired:'Сопряжение подтверждено',
  connected:'Подключение к каналу',
  disconnected:'Связь прервана',
  revoked:'Устройство отсоединено',
  rejected:'Запрос отклонён',
  expired:'Приглашение истекло',
};
const phonePairingDialog = $('phone-pairing-dialog');
const phoneForgetDialog = $('phone-forget-dialog');
const phoneEventsDialog = $('phone-events-dialog');
const launchCheckbox = $('launch-at-login');
let phoneState = null, phoneQrTimer, phoneCandidateKey = null, phoneClosingInternally = false, forgetTarget = null;
let launchState = null;
function formatPhoneError(error) {
  const code = localizedError(error?.message);
  return phoneErrorCodes[code] ? new Error(t(phoneErrorCodes[code])) : error;
}
function deviceTypeLabel(type) {
  if (type === 'iphone') return 'iPhone';
  if (type === 'android') return 'Android';
  return t('Телефон');
}
function formatVerifyCode(code) {
  return String(code || '').replace(/^(\d{3})(\d{3})$/, '$1 $2');
}
function stopPhoneTimer() {
  clearInterval(phoneQrTimer);
  phoneQrTimer = undefined;
}
function closePhonePairingInternally() {
  if (!phonePairingDialog.open) return;
  phoneClosingInternally = true;
  phonePairingDialog.close();
}
function renderPhoneEvents() {
  const events = [...(phoneState?.events || [])].reverse();
  const list = $('phone-events-list');
  list.hidden = !events.length;
  $('phone-events-empty').hidden = !!events.length;
  list.replaceChildren(...events.map(entry => {
    const item = el('li', null, 'phone-event-row');
    const when = el('time', new Date(entry.at).toLocaleString(getLocale()));
    when.dateTime = entry.at;
    item.append(el('strong', entry.device), when, el('span', t(phoneEventLabels[entry.event] || entry.event)));
    return item;
  }));
}
function showPhoneExpired() {
  stopPhoneTimer();
  phoneCandidateKey = null;
  $('phone-qr').removeAttribute('src');
  $('phone-qr-view').hidden = true;
  $('phone-candidate-view').hidden = true;
  $('phone-expired-note').hidden = false;
  $('phone-new-qr').hidden = false;
  $('phone-cancel').hidden = false;
  $('phone-cancel').textContent = t('Закрыть');
  $('phone-reject').hidden = true;
  $('phone-approve').hidden = true;
}
function updatePhoneTimer(expiresAt) {
  const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  if (remaining <= 0) {
    showPhoneExpired();
    return;
  }
  const mm = String(Math.floor(remaining / 60)).padStart(2, '0');
  const ss = String(remaining % 60).padStart(2, '0');
  $('phone-qr-timer').textContent = t('Приглашение действует {0}', `${mm}:${ss}`);
}
function renderPhonePairingDialog(status) {
  if (!phonePairingDialog.open) return;
  if (status.paused) {
    closePhonePairingInternally();
    return;
  }
  const invite = status.invite;
  if (!invite) {
    showPhoneExpired();
    return;
  }
  $('phone-expired-note').hidden = true;
  $('phone-cancel').textContent = t('Отмена');
  if (invite.state === 'candidate' && invite.candidate) {
    stopPhoneTimer();
    $('phone-qr').removeAttribute('src');
    $('phone-qr-view').hidden = true;
    $('phone-candidate-view').hidden = false;
    $('phone-new-qr').hidden = true;
    $('phone-cancel').hidden = true;
    $('phone-reject').hidden = false;
    $('phone-approve').hidden = false;
    $('phone-candidate-type').textContent = deviceTypeLabel(invite.candidate.deviceType);
    $('phone-verify-code').textContent = formatVerifyCode(invite.candidate.code);
    const key = `${invite.expiresAt}:${invite.candidate.code}`;
    if (phoneCandidateKey !== key) {
      phoneCandidateKey = key;
      $('phone-device-name').value = invite.candidate.deviceName || '';
      $('phone-pairing-title').focus();
    }
    return;
  }
  phoneCandidateKey = null;
  $('phone-candidate-view').hidden = true;
  $('phone-qr-view').hidden = false;
  $('phone-new-qr').hidden = false;
  $('phone-cancel').hidden = false;
  $('phone-reject').hidden = true;
  $('phone-approve').hidden = true;
  if (invite.qrPng && $('phone-qr').getAttribute('src') !== invite.qrPng) $('phone-qr').src = invite.qrPng;
  else if (!invite.qrPng) $('phone-qr').removeAttribute('src');
  stopPhoneTimer();
  updatePhoneTimer(invite.expiresAt);
  phoneQrTimer = setInterval(() => updatePhoneTimer(invite.expiresAt), 1000);
}
function renderPhonePairing(status = phoneState) {
  if (!status || !desktop?.phonePairingStatus) return;
  phoneState = status;
  $('phone-settings').hidden = false;
  $('phone-count').textContent = t('{0} из {1}', status.count, status.limit);
  $('phone-paused').hidden = !status.paused;
  $('phone-prevent-sleep').checked = Boolean(status.preventSleep);
  const storageError = $('phone-storage-error');
  storageError.textContent = status.storageError ? localizedError(status.storageError) : '';
  storageError.hidden = !status.storageError;
  const list = $('phone-devices');
  list.hidden = !status.devices.length;
  $('phone-empty').hidden = !!status.devices.length;
  const deviceSignature = JSON.stringify([getLanguage(), status.devices.map(d => [d.id, d.name, Boolean(d.online)])]);
  if (list.dataset.signature !== deviceSignature) {
    list.dataset.signature = deviceSignature;
    list.replaceChildren(...status.devices.map(device => {
      const item = el('li', null, 'phone-device-row');
      const info = el('div', null, 'phone-device-info');
      const state = el('span', device.online ? t('На связи сейчас') : t('Сопряжено, сейчас нет связи'), 'phone-device-status');
      state.dataset.online = String(Boolean(device.online));
      info.append(el('strong', device.name), state);
      const forget = button(t('Отсоединить'), () => {
        forgetTarget = { id:device.id, name:device.name };
        $('phone-forget-description').textContent = t('«{0}» потеряет доступ к SameReply на этом компьютере. Чтобы подключить телефон снова, понадобится новый QR.', device.name);
        formError(phoneForgetDialog);
        phoneForgetDialog.showModal();
      });
      forget.setAttribute('aria-label', `${t('Отсоединить')}: ${device.name}`);
      item.append(info, forget);
      return item;
    }));
  }
  const limitReached = status.count >= status.limit;
  $('phone-limit-note').hidden = !limitReached;
  const connect = $('phone-connect');
  $('phone-plan-note').hidden = !status.locked;
  connect.textContent = status.locked ? 'SameReply Plus' : t('Подключить телефон');
  connect.disabled = !status.locked && (limitReached || Boolean(status.paused));
  if (limitReached) connect.setAttribute('aria-describedby', 'phone-limit-note');
  else if (status.paused) connect.setAttribute('aria-describedby', 'phone-paused');
  else connect.removeAttribute('aria-describedby');
  if (phoneEventsDialog.open) renderPhoneEvents();
  if (phoneForgetDialog.open && forgetTarget && !status.devices.some(d => d.id === forgetTarget.id)) phoneForgetDialog.close();
  renderPhonePairingDialog(status);
  if (tourActive && tourStep === 'plus') presentTour();
}
async function refreshPhonePairing() {
  if (!desktop?.phonePairingStatus) return;
  try { renderPhonePairing(await desktop.phonePairingStatus()); }
  catch (error) { showError(formatPhoneError(error), settings.open ? formError(settings) : $('notice')); }
}
function renderLoginItem(state = launchState) {
  if (!state || !desktop?.loginItemGet) return;
  launchState = state;
  $('startup-settings').hidden = false;
  launchCheckbox.checked = Boolean(state.enabled);
  launchCheckbox.disabled = !state.supported;
  const statusEl = $('launch-status');
  const key = {
    'requires-approval':'Требуется разрешение в настройках системы.',
    unavailable:'Автозапуск недоступен в этой сборке.',
    enabled:'Автозапуск включён.',
    disabled:'Автозапуск выключен.',
  }[state.status] || 'Автозапуск недоступен в этой сборке.';
  statusEl.textContent = t(key);
  statusEl.dataset.state = state.status || 'unavailable';
  statusEl.hidden = false;
}
async function refreshLoginItem() {
  if (!desktop?.loginItemGet) return;
  try { renderLoginItem(await desktop.loginItemGet()); }
  catch (error) { showError(error, settings.open ? formError(settings) : $('notice')); }
}
if (desktop?.phonePairingStatus) {
  desktop.onPhonePairingChanged?.(status => renderPhonePairing(status));
  desktop.onWindowHidden?.(() => {
    if (phonePairingDialog.open) phonePairingDialog.close();
  });
  $('phone-connect').onclick = e => phoneState?.locked ? $('license-open').click() : void execute(e.currentTarget, async () => {
    try {
      const next = await desktop.phonePairingCreateInvite();
      formError(phonePairingDialog);
      if (!phonePairingDialog.open) phonePairingDialog.showModal();
      renderPhonePairing(next);
      $('phone-pairing-title').focus();
    } catch (error) { throw formatPhoneError(error); }
  }, formError(settings));
  $('phone-new-qr').onclick = e => void execute(e.currentTarget, async () => {
    formError(phonePairingDialog);
    try {
      const next = await desktop.phonePairingCreateInvite();
      renderPhonePairing(next);
    } catch (error) { throw formatPhoneError(error); }
  }, formError(phonePairingDialog));
  $('phone-approve').onclick = e => void execute(e.currentTarget, async () => {
    try {
      const next = await desktop.phonePairingApprove($('phone-device-name').value);
      closePhonePairingInternally();
      renderPhonePairing(next);
    } catch (error) {
      await refreshPhonePairing();
      throw formatPhoneError(error);
    }
  }, formError(phonePairingDialog));
  $('phone-reject').onclick = e => void execute(e.currentTarget, async () => {
    try {
      const next = await desktop.phonePairingReject();
      closePhonePairingInternally();
      renderPhonePairing(next);
    } catch (error) { throw formatPhoneError(error); }
  }, formError(phonePairingDialog));
  phonePairingDialog.addEventListener('close', () => {
    stopPhoneTimer();
    $('phone-qr').removeAttribute('src');
    const wasInternal = phoneClosingInternally;
    phoneClosingInternally = false;
    const activeState = phoneState?.invite?.state;
    phoneCandidateKey = null;
    if (wasInternal) return;
    if (activeState === 'candidate') {
      void desktop.phonePairingReject().then(renderPhonePairing).catch(error => showError(formatPhoneError(error), formError(settings)));
    } else if (activeState === 'waiting') {
      void desktop.phonePairingCancelInvite().then(renderPhonePairing).catch(error => showError(formatPhoneError(error), formError(settings)));
    }
  });
  $('phone-forget-confirm').onclick = e => void execute(e.currentTarget, async () => {
    if (!forgetTarget) return;
    try {
      const next = await desktop.phonePairingForget(forgetTarget.id);
      phoneForgetDialog.close();
      renderPhonePairing(next);
    } catch (error) { throw formatPhoneError(error); }
  }, formError(phoneForgetDialog));
  phoneForgetDialog.addEventListener('close', () => { forgetTarget = null; });
  $('phone-events-open').onclick = () => {
    renderPhoneEvents();
    phoneEventsDialog.showModal();
  };
  $('phone-prevent-sleep').onchange = async () => {
    const box = $('phone-prevent-sleep');
    const desired = box.checked;
    box.disabled = true;
    try {
      renderPhonePairing(await desktop.phonePairingSetPreventSleep(desired));
    } catch (error) {
      showError(formatPhoneError(error), formError(settings));
      await refreshPhonePairing();
    } finally {
      box.disabled = false;
    }
  };
  void refreshPhonePairing();
}
if (desktop?.loginItemGet && desktop?.loginItemSet) {
  launchCheckbox.onchange = async () => {
    const desired = launchCheckbox.checked;
    launchCheckbox.disabled = true;
    const errorTarget = formError(settings);
    try {
      renderLoginItem(await desktop.loginItemSet(desired));
    } catch (error) {
      showError(error, errorTarget);
      await refreshLoginItem();
    } finally {
      launchCheckbox.disabled = !launchState?.supported;
    }
  };
  void refreshLoginItem();
}
let statusVersion = 0, aiState, aiMode = 'chatgpt', modelVersion = 0, aiStep = 0, aiChoices = [], aiCheck;
const namesFor = kind => Object.fromEntries(Object.entries(providers).filter(([,p]) => p.kind === kind).map(([id,p]) => [id,p.name]));
const agentNames = namesFor('cli'), keyNames = namesFor('key');
const isKeyMode = mode => providers[mode]?.kind === 'key';
const isCliLogin = mode => providers[mode]?.kind === 'cli';
const isExternalMode = mode => externalMethods.some(([id]) => id === mode);
const isConfiguredMode = mode => Object.hasOwn(providers,mode) && mode !== 'codex';
const codexMethod = $('codex-method'), alternative = $('chatgpt-alternative');
const methods = [...aiDialog.querySelectorAll('[name=openai-method]')];
function selectMethod(method) {
  const key = isKeyMode(method.value);
  $('method-accounts').hidden = key;
  $('method-keys').hidden = !key;
  $('method-account').setAttribute('aria-pressed',String(!key));
  $('method-key').setAttribute('aria-pressed',String(key));
  method.checked = true;
  positionCodex();
}
$('openai-method').onchange = () => positionCodex();
for (const [id,key] of [['method-account',false],['method-key',true]]) {
  $(id).onclick = () => {
    const chosen = methods.find(input => input.checked);
    const other = {chatgpt:'api',claude:'claude-api',antigravity:'gemini-api'};
    const match = key ? other[chosen.value] : Object.keys(other).find(id => other[id] === chosen.value);
    const available = methods.filter(input => !input.parentElement.hidden && isKeyMode(input.value) === key);
    selectMethod(available.find(input => input === chosen || input.value === match) || available[0]);
  };
}
let devicePending = false, hasCodex = false, codexCheck = 0;
function positionCodex() {
  // Keep a pending device code accessible even if the wizard was closed.
  const inWizard = aiState && aiDialog.open && !reviewTranslatorSteps && aiStep === 1 && aiMode === 'codex';
  const host = inWizard ? alternative : $('translator-settings');
  codexMethod.hidden = !hasCodex || !!aiState && !devicePending && !inWizard;
  if (codexMethod.parentElement !== host) host.append(codexMethod);
  alternative.hidden = !inWizard || codexMethod.hidden;
  if (aiState) codexMethod.open = !!inWizard || devicePending;
  aiNext.hidden = !!inWizard || (!reviewTranslatorSteps && aiStep === 0 && $('chatgpt-choice').querySelector('input').checked);
}
async function checkCodex(install = false) {
  const check = ++codexCheck;
  const setup = $('codex-setup'), status = $('codex-status');
  const button = $('codex-install'), manual = $('codex-manual'), recheck = $('codex-recheck');
  setup.hidden = false;
  $('codex-auth').hidden = button.hidden = manual.hidden = recheck.hidden = true;
  status.textContent = install ? t('Скачиваем и проверяем Codex…') : t('Проверяем Codex…');
  try {
    if (install) await api('/translation/codex/install',{});
    const {installed,installable,reason,code} = await api('/translation/codex');
    if (check !== codexCheck) return;
    setup.hidden = installed;
    $('codex-auth').hidden = !installed;
    if (installed) return;
    const detail = code || reason || 'unknown';
    status.textContent = reason === 'version_mismatch' ? t('Найден Codex, но версия не подходит ({0}).',detail)
      : reason === 'permission_denied' ? t('Нет прав на запуск найденного Codex.')
      : reason === 'timeout' ? t('Проверка версии Codex не уложилась во время.')
      : reason === 'launch_failed' ? t('Найден Codex, но запустить его не удалось ({0}).',detail)
      : installable ? t('Codex не найден. Установи его для SameReply. Терминал и пароль администратора не нужны.')
      : t('Codex не найден. Установи Codex CLI по инструкции OpenAI, затем нажми «Проверить снова».');
    button.hidden = !installable;
    manual.hidden = installable;
    recheck.hidden = false;
  } catch (error) {
    if (check !== codexCheck) return;
    status.textContent = localizedError(error.message);
    button.hidden = !install;
    recheck.hidden = manual.hidden = false;
  }
}
$('codex-install').onclick = () => void checkCodex(true);
$('codex-recheck').onclick = () => void checkCodex();
let translatorFingerprint = '';
const effortLabel = value => t(effortLabels[value] || value);
let waRetryTimer;
function showWhatsAppStatus(wa) {
  clearInterval(waRetryTimer);
  const status = $('wa-status');
  const connecting = t('Подключаемся…');
  if (wa.state === 'connecting' && wa.retryAt) {
    const tick = () => {
      const seconds = Math.ceil((wa.retryAt - Date.now()) / 1000);
      status.textContent = seconds > 0 ? t('Связь прервалась. Следующая попытка через {0} с.',seconds) : connecting;
      if (seconds <= 0) clearInterval(waRetryTimer);
    };
    waRetryTimer = setInterval(tick,1000);
    tick();
  } else {
    status.textContent = localizedError(wa.message) || ({
      idle:t('Не подключён'), connecting, qr:t('Ожидается привязка с телефона'), connected:t('Подключён · {0}',wa.number),
    })[wa.state];
  }
}
function showVoiceInstall(state,{voiceModels:models,voiceModel,installingModel,voiceContext,voiceReview}) {
  $('voice-settings').hidden = !state && (!canRecord || !!reviewDemo);
  $('voice-install-status').hidden = !state && !voiceReady;
  const select = $('voice-model'), install = $('voice-install');
  $('voice-catalog').hidden = !models;
  $('voice-options').hidden = !voiceReady && !models;
  if (!$('voice-context').disabled) $('voice-context').checked = voiceContext;
  if (!$('voice-review').disabled) $('voice-review').checked = voiceReview;
  if (models) {
    const locale = getLocale();
    if (select.dataset.locale !== locale) {
      const selection = select.value || voiceModel || 'base';
      select.replaceChildren(...models.map(({id,name,mb}) => {
        const size = new Intl.NumberFormat(locale,{style:'unit',unit:mb >= 1000 ? 'gigabyte' : 'megabyte',
          maximumFractionDigits:2}).format(mb >= 1000 ? mb/1000 : mb);
        return new Option(name+' · '+size,id);
      }));
      select.value = selection;
      select.dataset.locale = locale;
    }
    select.disabled = !!installingModel;
    if (installingModel) select.value = installingModel;
    select.onchange = () => {
      const chosen = models.find(item => item.id === select.value);
      install.hidden = !!installingModel || !chosen || chosen.current;
      install.textContent = voiceReady ? t('Установить {0}',chosen?.name) : t('Установить распознавание');
    };
    select.onchange();
  } else install.hidden = true;
  const labels = {
    idle:'Whisper скачивается по кнопке. После установки распознавание работает без интернета.',
    runtime:'Скачиваем среду распознавания…',
    libraries:'Устанавливаем компоненты распознавания…',
    model:'Скачиваем модель Whisper…',
    verifying:'Проверяем распознавание…',
    ready:'Распознавание установлено. Доступны диктовка и расшифровка голосовых.',
    error:'Не удалось установить распознавание. Проверь интернет и свободное место, затем попробуй снова.',
  };
  const status = $('voice-install-status');
  status.dataset.state = state || '';
  const active = models?.find(item => item.id === voiceModel);
  const message = (active ? t('Используется Whisper {0}.',active.name)+' ' : '') +
    (state ? t(labels[state]) : voiceReady ? t(labels.ready) : '');
  if (status.textContent !== message) status.textContent = message;
}
async function refreshStatus() {
  const version = ++statusVersion;
  try {
    const status = await api('/status');
    const { version:appVersion, storeAvailable, websiteLicense, whatsapp: wa, email, translationConfigured, codexLogin = {}, openai,
      externalProvider:mode, translatorFingerprint:fingerprint, translatorReady: readyForPractice, voiceReady: readyForVoice, voiceInstall, demo } = status;
    const external = Object.fromEntries(externalMethods.map(([id,p]) => [id,status[p.adapter]]));
    const nextState = openai || Object.values(external).some(Boolean) ? { ...openai,openai,external,
      ...(mode && { ...external[mode]?.selection,mode }) } : undefined;
    if (version !== statusVersion) return nextState;
    $('store-settings').hidden = !storeAvailable;
    $('privacy-apple').hidden = !storeAvailable;
    $('license-settings').hidden = !websiteLicense;
    sendDialog.setWebsite(websiteLicense);
    websiteActions.enable(websiteLicense,storeAvailable);
    hasCodex = !!status.codexLogin;
    $('chatgpt-codex-option').hidden = !hasCodex;
    // The phone has no license window; its access already required Plus.
    if (!remoteMobile) plusStatus.enable(websiteLicense,storeAvailable);
    if (demo && !reviewDemo) showReviewDemo(demo);
    const practiceChanged = translatorReady !== readyForPractice;
    const waConnected = waState !== 'connected' && wa.state === 'connected';
    const mailConnected = mailState !== 'connected' && email.state === 'connected';
    waState = wa.state;
    mailState = email.state;
    translatorReady = readyForPractice;
    $('about-version').textContent = appVersion;
    $('about-version-line').hidden = !appVersion;
    const voiceChanged = voiceReady !== readyForVoice || ($('voice-install-status').dataset.state || '') !== (voiceInstall || '');
    voiceReady = readyForVoice;
    showVoiceInstall(voiceInstall,status);
    if (voiceChanged && chat.open) void refreshChat();
    if (voiceChanged && tourActive && tourStep === 'voice') presentTour();
    showDictation();
    $('connection-dot').dataset.online = wa.state === 'connected' || email.state === 'connected';
    showWhatsAppStatus(wa);
    $('wa-connect').hidden = !['idle','error'].includes(wa.state);
    $('wa-stop').hidden = !['connected','connecting','qr'].includes(wa.state);
    $('wa-import-open').hidden = wa.state !== 'connected';
    $('qr').hidden = $('qr-help').hidden = wa.state !== 'qr';
    if (wa.image && $('qr').getAttribute('src') !== wa.image) $('qr').src = wa.image;
    else if (!wa.image) $('qr').removeAttribute('src');
    $('email-recover').hidden = email.state !== 'gap';
    $('email-status').textContent = email.state === 'gap' ?
      t('Приём приостановлен: выбери, откуда читать письма. Отправка доступна.') :
      email.state === 'connected' ? t("Подключена · {0}", email.address) :
      email.state === 'error' ? email.outgoingReady ? t('Входящие временно недоступны. Отправка доступна.') :
        t('Нет доступа. Проверь настройки почты.') : t('Не подключена');
    const translatorChanged = translatorFingerprint !== fingerprint;
    translatorFingerprint = fingerprint;
    aiState = nextState;
    const codexIsActive = translationConfigured && !aiState?.mode;
    $('openai-open').hidden = !aiState;
    for (const [id] of externalMethods) $(id+'-method').hidden = !external[id];
    const selected = isConfiguredMode(aiState?.mode);
    const ready = selected && translatorReady;
    const reconnect = aiState?.mode === 'chatgpt' && aiState.chatgptReconnect;
    const currentModel = ready ? `${aiState.name || aiState.model} · ${effortLabel(aiState.effort || '')}` : '';
    $('translator-indicator').hidden = !ready && !reconnect && !codexIsActive;
    $('translator-indicator').toggleAttribute('data-reconnect',!!reconnect);
    $('chatgpt-reconnect').hidden = !reconnect;
    const provider = isCliLogin(aiState?.mode) ? agentNames[aiState.mode] : isKeyMode(aiState?.mode) ? `${keyNames[aiState.mode]} API` : 'ChatGPT';
    const model = (aiState?.name || aiState?.model || '').replace(/^Gemini 4 (Hydrogen|Neon|Carbon)$/i,'$1');
    const effort = effortLabel(aiState?.effort || '').replace(/ \([^)]+\)$/,'');
    const summary = [model, effort].filter(Boolean).join(' · ');
    $('translator-badge').textContent = reconnect ? t('Войти в ChatGPT снова') : ready ? (summary || provider) : 'Codex';
    const details = reconnect ? localizedError(reconnect) : ready ? `${provider} · ${currentModel}` : t('Переводчик · Codex');
    $('translator-indicator').title = details;
    $('translator-indicator').setAttribute('aria-label',reconnect ? t('Войти в ChatGPT снова') : details);
    $('openai-manage').hidden = !(selected || codexIsActive || openai?.chatgptLinked || openai?.api || Object.values(external).some(e => e?.key));
    $('openai-off').hidden = !selected;
    $('openai-remove-chatgpt').hidden = !openai?.chatgptLinked;
    $('openai-remove-api').hidden = !openai?.api;
    for (const [id,p] of externalMethods) if (p.kind === 'key') $('openai-remove-'+id).hidden = !external[id]?.key;
    const usage = $('openai-usage');
    usage.hidden = !openai?.chatgptLinked && !codexIsActive;
    const usageParent = codexIsActive || aiState?.mode === 'chatgpt' ? $('translator-actions') : $('openai-manage').querySelector('.setting-actions');
    if (usage.parentElement !== usageParent) usageParent.append(usage);
    const connected = (ready || codexIsActive) && !reconnect;
    $('translator-connected').hidden = !connected;
    $('translation-help').hidden = !!connected;
    $('openai-open').textContent = connected ? t('Сменить переводчик') : t('Настроить переводчик');
    $('translator-name').textContent = connected ? codexIsActive ? 'ChatGPT · Codex' : provider : '';
    $('translator-logo').hidden = !connected;
    if (connected) {
      const selectedMethod = methods.find(input => input.value === (codexIsActive ? 'chatgpt' : aiState.mode));
      const logo = selectedMethod.parentElement.querySelector('img').src;
      if ($('translator-logo').src !== logo) $('translator-logo').src = logo;
    }
    $('translation-status').textContent = reconnect ? localizedError(reconnect) : ready ? currentModel : codexIsActive
      ? codexLogin.source === 'device' ? t('Codex подключён через ChatGPT по коду') : t('Codex использует вход на этом компьютере')
      : t('Перевод не подключён');
    const waiting = ['starting','pending'].includes(codexLogin.state);
    const deviceFinished = devicePending && !waiting && codexIsActive && codexLogin.source === 'device';
    devicePending = waiting;
    positionCodex();
    $('codex-consent').hidden = waiting;
    $('translation-connect').hidden = waiting || (codexIsActive && codexLogin.source !== 'device');
    $('translation-device').hidden = waiting || (codexIsActive && codexLogin.source === 'device');
    $('translation-stop').hidden = !codexIsActive;
    const stopParent = aiState ? $('openai-manage').querySelector('.setting-actions') : $('translation-connect').parentElement;
    if ($('translation-stop').parentElement !== stopParent) stopParent.prepend($('translation-stop'));
    $('translation-cancel').hidden = !waiting;
    $('device-instructions').hidden = codexLogin.state !== 'pending';
    $('device-code').textContent = codexLogin.code || '';
    $('translation-progress').textContent = localizedError(codexLogin.message) || (codexLogin.state === 'starting' ? t('Запрашиваем код у OpenAI…') : '');
    $('translation-progress').hidden = !$('translation-progress').textContent;
    if (deviceFinished && aiDialog.open && !alternative.hidden) aiDialog.close();
    if (!reviewTranslatorSteps && waitingBrowserSignIn && aiMode === 'chatgpt' && aiDialog.open && aiStep === 1 &&
        (hasConnection() || aiState?.message)) {
      waitingBrowserSignIn = false;
      if (hasConnection()) void enterModels();
      else showAIStep(1);
    }
    if (!reviewTranslatorSteps && aiDialog.open && aiMode === 'chatgpt' && aiStep === 2 && aiState?.chatgptReconnect) showAIStep(1);
    if (tourActive && !(practiceChanged && advanceFromTranslator())) {
      const returnToBoard = tourStep === 'groups' && waConnected ||
        tourStep === 'reply' && (waConnected || mailConnected);
      if (returnToBoard && activeModal() === settings && !editedTourDialogs.has(settings)) settings.close();
      presentTour();
    }
    if (translatorChanged && chat.open) { showComposePreview(); schedulePreview(); }
    return aiState;
  } catch (error) { showError(error, settings.open ? settings.querySelector('.form-error') : $('notice')); }
}

const directPath = '/translation/openai';
const antigravityPath = '/translation/antigravity';
const translatorPath = mode => isExternalMode(mode) ? `/translation/${mode}` : directPath;
const aiNext = $('openai-next'), aiBack = $('openai-back'), aiSkip = $('openai-tour-skip');
const aiShare = $('ai-share');
aiShare.onchange = () => { aiNext.disabled = !aiShare.checked; };
const agentExistingLogin = $('agent-use-login'), agentLoginProgress = $('agent-login-progress');
function hasConnection() {
  return aiMode === 'chatgpt' ? aiState?.chatgpt : aiMode === 'api' ? aiState?.api : aiState?.external?.[aiMode]?.key;
}
function setupError(error) {
  const target = aiDialog.querySelector('.form-error');
  showError(error,target);
  target.focus();
}
function setupHint(step) {
  if (step === 1 && aiMode === 'codex') return t('Проверь, какой аккаунт хочешь использовать. Вход по коду не заменит аккаунт Codex на компьютере.');
  if (step === 1 && hasConnection()) return tip('alreadyIn');
  return tip(['provider',isKeyMode(aiMode) ? 'key' : 'signIn','model','consent'][step]);
}
function showAIStep(step) {
  aiStep = step;
  resetCodexConsent();
  positionCodex();
  modelVersion++;
  formError(aiDialog);
  for (const [index,id] of aiPages.entries()) {
    $(id).hidden = reviewTranslatorSteps || step !== index;
  }
  $('openai-tour-review').hidden = !reviewTranslatorSteps;
  const title = $('openai-title');
  $('openai-step').textContent = t('Шаг {0}',step+1);
  title.textContent = [t('Способ подключения'),t('Подключение'),t('Модель переводчика'),t('Переводчик настроен')][step];
  const inTour = tourActive && tourStep === 'translator' && !reviewTranslatorSteps;
  $('openai-tour-hint').hidden = aiSkip.hidden = !inTour;
  $('openai-result-hint').hidden = inTour;
  $('openai-tour-hint').textContent = inTour ? setupHint(step) : '';
  aiBack.textContent = step === 0 ? t('Отмена') : t('Назад');
  $('openai-checking').hidden = true;
  $('openai-loading').hidden = true;
  $('antigravity-load-effort').hidden = true;
  agentLoginProgress.textContent = '';
  agentExistingLogin.disabled = false;
  modelSelect.disabled = false;
  aiNext.removeAttribute('form');
  aiNext.type = 'button';
  aiNext.disabled = false;
  aiNext.textContent = t('Далее');
  if (reviewTranslatorSteps) {
    const mode = aiState?.mode;
    const provider = agentNames[mode] || (isKeyMode(mode) ? `${keyNames[mode]} API` : mode === 'chatgpt' ? 'ChatGPT' : 'Codex');
    const model = aiState?.model ? `${aiState.name || aiState.model} · ${effortLabel(aiState.effort || '')}` : '';
    $('openai-review-selection').textContent = model && step >= 2 ? `${provider} · ${model}` : provider;
    $('openai-review-note').textContent = t([
      'Это выбранный способ подключения.',
      'Переводчик уже подключён. Повторный вход не нужен.',
      'Здесь показаны сохранённые настройки. Новый перевод не запускается.',
      'Настройки уже сохранены. Нажми «Готово», чтобы вернуться к языкам переписки.',
    ][step]);
    if (step === 0) aiBack.textContent = t('Закрыть');
    if (step === 3) aiNext.textContent = t('Готово');
    title.focus();
    return;
  }
  if (step === 1) {
    if (aiMode === 'codex') {
      title.textContent = t('Войти через Codex');
      if (!devicePending) void checkCodex();
    }
    const linked = hasConnection();
    keyForm.hidden = !isKeyMode(aiMode) || !!linked;
    $('openai-key').value = '';
    if (isKeyMode(aiMode)) $('api-key-help').href = providers[aiMode].help;
    $('antigravity-help').hidden = aiMode !== 'antigravity';
    $('claude-help').hidden = aiMode !== 'claude';
    $('agent-login').hidden = !isCliLogin(aiMode);
    $('openai-account').textContent = aiMode === 'chatgpt' ? linked
      ? t("ChatGPT подключён{0}", aiState.email ? `: ${aiState.email}` : '')
      : localizedError(aiState.message || aiState.chatgptReconnect) || t('Если у тебя подходящая подписка ChatGPT, войди через браузер. Устанавливать Codex не нужно.') :
      isKeyMode(aiMode) && linked ? t('Ключ API подключён.') : '';
    if (isCliLogin(aiMode)) aiNext.textContent = t(aiMode === 'claude' ? 'Войти через Claude' : 'Войти через Google');
    if (!linked && aiMode === 'chatgpt') aiNext.textContent = t('Войти через ChatGPT');
    if (!linked && isKeyMode(aiMode)) {
      aiNext.type = 'submit';
      aiNext.setAttribute('form',keyForm.id);
    }
  }
  if (step === 2) {
    modelForm.hidden = !aiChoices.length;
    if (aiChoices.length) {
      aiNext.type = 'submit';
      aiNext.setAttribute('form',modelForm.id);
      aiNext.textContent = t('Проверить');
    } else {
      aiNext.textContent = t('Загрузить модели');
    }
  }
  if (step === 3) {
    aiNext.textContent = t('Готово');
    aiShare.checked = false;
    $('ai-share-text').textContent = sharingLabel(agentNames[aiMode] || keyNames[aiMode] || 'OpenAI');
    aiNext.disabled = true;
  }
  title.focus();
}
function renderEfforts(preferred) {
  const efforts = aiChoices.find(m => m.id === modelSelect.value)?.efforts || [];
  effortSelect.replaceChildren(new Option(t(effortLabels['']),''), ...efforts.map(value => new Option(t(effortLabels[value]),value)));
  effortSelect.value = preferred !== undefined && (preferred === '' || efforts.includes(preferred)) ? preferred : efforts.includes('low') ? 'low' : '';
  showEffortControl(efforts.length || aiMode === 'antigravity');
  effortSelect.disabled = !efforts.length;
}
function showEffortControl(visible) { $('openai-effort-label').hidden = effortSelect.hidden = !visible; }
let effortVersion = 0;
async function loadAntigravityEfforts(preferred) {
  const version = ++effortVersion, stepVersion = modelVersion, model = modelSelect.value;
  renderEfforts();
  if (!model) return;
  $('antigravity-load-effort').hidden = false;
  modelSelect.disabled = true;
  aiNext.disabled = true;
  try {
    const { efforts } = await api(antigravityPath + '/efforts',{ model });
    if (version !== effortVersion || stepVersion !== modelVersion || !aiDialog.open) return;
    effortSelect.replaceChildren(new Option(t('По умолчанию'),''),...efforts.map(({id,name}) => new Option(t(effortLabels[id] || name),id)));
    effortSelect.value = efforts.some(option => option.id === preferred) ? preferred : efforts.some(option => option.id === 'low') ? 'low' : '';
    effortSelect.disabled = !efforts.length;
    showEffortControl(efforts.length);
  } catch (error) {
    if (version === effortVersion && stepVersion === modelVersion && aiDialog.open) setupError(error);
  } finally {
    if (version === effortVersion && stepVersion === modelVersion) {
      $('antigravity-load-effort').hidden = true;
      modelSelect.disabled = false;
      aiNext.disabled = false;
    }
  }
}
modelSelect.onchange = () => {
  aiCheck = undefined;
  if (aiMode === 'antigravity') void loadAntigravityEfforts();
  else renderEfforts();
};
effortSelect.onchange = () => { aiCheck = undefined; };
async function showModels(models) {
  const remembered = isExternalMode(aiMode) ? aiState?.external?.[aiMode]?.selection : aiState?.openai?.mode === aiMode ? aiState.openai :
    aiMode === 'chatgpt' ? aiState?.openai?.planSelection : aiState?.openai?.apiSelection;
  const previous = aiChoices.length ? modelSelect.value : remembered?.model;
  const effort = aiChoices.length ? effortSelect.value : remembered?.effort;
  const version = ++modelVersion;
  $('openai-loading').hidden = false;
  aiNext.disabled = true;
  try {
    const list = models ?? (isExternalMode(aiMode) ? await api(translatorPath(aiMode) + '/models',{}) : await api(`${directPath}/models/${aiMode}`)).models;
    if (modelVersion !== version || !aiDialog.open) return;
    aiChoices = list;
    showAIStep(2);
    const prompt = new Option(t('Выбрать модель'),'');
    prompt.disabled = true;
    modelSelect.replaceChildren(prompt,...list.map(m => new Option(m.name,m.id)));
    modelSelect.value = list.some(m => m.id === previous) ? previous : '';
    if (aiMode === 'antigravity') void loadAntigravityEfforts(effort);
    else renderEfforts(modelSelect.value ? effort : undefined);
    modelForm.hidden = !list.length;
    if (!list.length) setupError(new Error(t('Нет доступных моделей. Проверь подключение.')));
  } catch (error) {
    if (modelVersion === version && aiDialog.open) setupError(error);
  } finally {
    if (modelVersion === version) { $('openai-loading').hidden = true; aiNext.disabled = false; }
  }
}
async function openAISettings(resume = false) {
  if (aiDialog.open) return;
  if (!settings.open && !(tourActive && tourStep === 'translator')) settings.showModal();
  const loaded = await refreshStatus();
  aiState ??= loaded;
  if (!aiState || aiDialog.open) return;
  aiMode = !resume && isConfiguredMode(aiState.mode) ? aiState.mode : 'chatgpt';
  selectMethod(methods.find(input => input.value === aiMode));
  aiChoices = [];
  aiCheck = undefined;
  reviewTranslatorSteps = false;
  aiDialog.showModal();
  if (tourActive) presentTour();
  showAIStep(resume ? hasConnection() ? 2 : 1 : 0);
  if (resume && hasConnection()) await showModels();
}
function openTranslatorReview(step) {
  if (aiDialog.open) return;
  if (!translatorReady) { navigateTour(0); void openAISettings(); return; }
  reviewTranslatorSteps = true;
  aiDialog.showModal();
  presentTour();
  showAIStep(step);
}
$('openai-open').onclick = () => void openAISettings();
$('chatgpt-reconnect').onclick = () => void openAISettings(true);
$('translator-indicator').onclick = () => {
  if (isConfiguredMode(aiState?.mode)) void openAISettings(aiState.mode === 'chatgpt' && !!aiState.chatgptReconnect);
  else if (!settings.open) { settings.showModal(); void refreshStatus(); }
};
function enterModels(models) {
  showAIStep(2);
  return showModels(models);
}
aiDialog.addEventListener('close', () => {
  resetCodexConsent();
  positionCodex();
  agentConnection?.abort(); $('openai-key').value = ''; modelVersion++; aiCheck = undefined;
  reviewTranslatorSteps = false;
  if (tourActive && !advanceFromTranslator()) presentTour();
});
aiBack.onclick = () => {
  agentConnection?.abort();
  if (!aiStep) { aiDialog.close(); return; }
  aiCheck = undefined;
  showAIStep(aiStep - 1);
};
aiSkip.onclick = () => {
  if (aiSkip.hidden || aiBack.disabled) return;
  aiDialog.close();
  navigateTour(1);
};
async function loadAgentConnection(signIn) {
  const version = ++modelVersion, mode = aiMode;
  const attempt = agentConnection = new AbortController();
  formError(aiDialog);
  agentExistingLogin.disabled = aiNext.disabled = true;
  agentLoginProgress.textContent = t(signIn ? 'Войди в браузере, затем вернись в SameReply.' : 'Загружаем модели…');
  try {
    const {models} = await api(translatorPath(mode) + (signIn ? '/sign-in' : '/models'),{},attempt.signal);
    if (modelVersion === version && aiDialog.open) await enterModels(models);
  } catch (error) {
    if (modelVersion === version && aiDialog.open) setupError(error);
  } finally {
    if (agentConnection === attempt) agentConnection = undefined;
    if (modelVersion === version) {
      agentLoginProgress.textContent = '';
      agentExistingLogin.disabled = aiNext.disabled = false;
    }
  }
}
agentExistingLogin.onclick = () => void loadAgentConnection(false);
function chooseConnection(mode) {
  if (aiMode !== mode) { aiMode = mode; aiChoices = []; }
  showAIStep(1);
}
$('chatgpt-codex').onclick = () => {
  selectMethod($('chatgpt-choice').querySelector('input'));
  chooseConnection('codex');
};
$('chatgpt-direct').onclick = () => {
  selectMethod($('chatgpt-choice').querySelector('input'));
  chooseConnection('chatgpt');
  aiNext.click();
};
aiNext.onclick = () => {
  if (aiNext.type === 'submit') return;
  if (reviewTranslatorSteps) {
    if (aiStep === aiPages.length-1) aiDialog.close();
    else showAIStep(aiStep+1);
    return;
  }
  if (!aiStep) {
    chooseConnection(aiDialog.querySelector('[name=openai-method]:checked').value);
  } else if (aiStep === 1) {
    if (aiMode === 'codex') return;
    if (isCliLogin(aiMode)) { void loadAgentConnection(true); return; }
    if (hasConnection()) { void enterModels(); return; }
    void execute(aiNext, async () => {
      const { url } = await api(directPath + '/sign-in', {});
      const destination = new URL(url);
      if (destination.origin !== 'https://auth.openai.com' || destination.pathname !== '/api/accounts/authorize') {
        throw new Error(t('Страница входа не распознана.'));
      }
      if (desktop) {
        waitingBrowserSignIn = true;
        $('openai-account').textContent = t('Войди в браузере, затем вернись в SameReply.');
        window.open(destination.href,'_blank','noopener');
      } else location.assign(destination.href);
    }, formError(aiDialog));
  } else if (aiStep === 2) {
    void showModels();
  } else if (aiCheck) {
    void execute(aiNext, async () => {
      aiBack.disabled = true;
      try {
        await api(translatorPath(aiMode) + '/finish', { token:aiCheck.token, allowTextSharing:aiShare.checked });
        await refreshStatus();
        aiDialog.close();
        if (settings.open) settings.close();
        advanceFromTranslator();
      } finally { aiBack.disabled = false; }
    }, formError(aiDialog));
  }
};
keyForm.onsubmit = e => {
  e.preventDefault();
  const mode = aiMode, version = modelVersion, input = $('openai-key');
  void execute(e.submitter ?? aiNext, async () => {
    try {
      const data = await api(translatorPath(mode) + '/key', { key:input.value });
      await refreshStatus();
      if (modelVersion === version && aiDialog.open) {
        input.value = '';
        await enterModels(data.models);
      }
    } catch (error) { if (modelVersion === version && aiDialog.open) setupError(error); }
  }, formError(aiDialog));
};
modelForm.onsubmit = async e => {
  e.preventDefault();
  if (aiNext.disabled) return;
  const mode = aiMode, model = modelSelect.value, effort = effortSelect.value, version = modelVersion;
  const checked = await execute(e.submitter || aiNext, async () => {
    $('openai-checking').hidden = false;
    try {
      const data = await api(translatorPath(mode) + '/test', { mode, model, effort });
      if (modelVersion !== version || !aiDialog.open || modelSelect.value !== model || effortSelect.value !== effort) return;
      aiCheck = data;
      const name = isKeyMode(mode) ? `${keyNames[mode]} API` : agentNames[mode];
      $('openai-summary').textContent = `${name ? name + ' · ' : ''}${modelSelect.selectedOptions[0].textContent} · ${effortLabel(effort)}`;
      $('openai-report').textContent = t("«Привет, как дела?» → {0}", data.text);
      return true;
    } catch (error) {
      if (modelVersion === version && aiDialog.open) setupError(error);
    } finally {
      if (modelVersion === version) $('openai-checking').hidden = true;
    }
  }, formError(aiDialog));
  if (checked && modelVersion === version && aiDialog.open) showAIStep(3);
};
for (const mode of ['chatgpt',...Object.keys(keyNames)]) {
  $('openai-remove-' + mode).onclick = e => void execute(e.currentTarget, async () => {
    await api(translatorPath(mode) + '/disconnect', { mode });
    const status = await refreshStatus();
    if (mode === 'chatgpt' && status?.message) showError(new Error(status.message),settings.querySelector('.form-error'));
  }, formError(settings));
}
$('openai-off').onclick = e => void execute(e.currentTarget, async () => {
  await api(translatorPath(aiState?.mode) + '/off', {});
  await refreshStatus();
}, formError(settings));
if (new URLSearchParams(location.search).get('ai') === '1') {
  history.replaceState(null, '', location.pathname);
  void openAISettings(true);
}

for (const [id, verb] of [['translation-device','start'], ['translation-cancel','cancel']]) {
  $(id).onclick = () => void execute($(id), async () => {
    await api(`/translation/device/${verb}`, {allowTextSharing:codexShare.checked});
    await refreshStatus();
  }, formError(aiDialog.open ? aiDialog : settings)).finally(resetCodexConsent);
}
const emailForm = $('email-form');
const mailProviders = [
  { name:'Gmail / Google Workspace', domains:['gmail.com','googlemail.com'], imapHost:'imap.gmail.com',
    smtpHost:'smtp.gmail.com', help:'https://support.google.com/accounts/answer/185833?hl=ru' },
  { name:'iCloud Mail', domains:['icloud.com','me.com','mac.com'], imapHost:'imap.mail.me.com',
    smtpHost:'smtp.mail.me.com', help:'https://support.apple.com/ru-ru/102654' },
  { name:'Yahoo Mail', domains:['yahoo.com','ymail.com','rocketmail.com'], imapHost:'imap.mail.yahoo.com',
    smtpHost:'smtp.mail.yahoo.com', help:'https://help.yahoo.com/kb/SLN15241.html' },
  { name:'Outlook / Hotmail', domains:['outlook.com','hotmail.com','live.com','msn.com'] },
];
const emailFields = emailForm.elements, emailServers = $('email-servers');
const emailProvider = $('email-provider'), emailButton = $('email-connect');
const emailCredentials = $('email-credentials'), emailOpen = $('email-open');
function recoverEmail(button, input) {
  return execute(button, async () => { await api('/email/recover',input); await refreshStatus(); }, formError(settings));
}
$('email-recover').onsubmit = e => {
  e.preventDefault();
  void recoverEmail(e.submitter ?? e.currentTarget.querySelector('[type=submit]'),{ since:e.currentTarget.elements.since.value });
};
$('email-new-only').onclick = e => void recoverEmail(e.currentTarget,{ newOnly:true });
for (const provider of mailProviders.filter(provider => provider.imapHost)) {
  emailProvider.add(new Option(provider.name, provider.name));
}
let emailAddress = '', emailDomain = '', mailSettingsKey = '';
let mailLookup;
function discoverMail(domain) {
  const lookup = mailLookup = { pending:true };
  lookup.timer = setTimeout(async () => {
    for (const source of ['provider','directory']) {
      if (mailLookup !== lookup) return;
      try {
        const { xml } = await api('/email/discover', { domain, source });
        lookup.provider = parseMailConfig(xml, domain);
        if (lookup.provider) break;
      } catch { /* An unavailable source leaves the next one or manual setup. */ }
    }
    if (mailLookup !== lookup) return;
    lookup.pending = false;
    updateEmailForm();
  }, 350);
}
function updateEmailForm() {
  const address = emailFields.address.value.toLowerCase();
  const host = address.split('@').at(-1);
  const domain = emailFields.address.validity.valid && host.includes('.') ? host : '';
  const builtIn = mailProviders.find(provider => provider.domains.includes(domain));
  if (domain !== emailDomain) {
    clearTimeout(mailLookup?.timer);
    mailLookup = undefined;
    emailProvider.value = '';
    if (domain && !builtIn) discoverMail(domain);
  }
  const detected = builtIn ?? mailLookup?.provider;
  const provider = detected ?? mailProviders.find(provider => provider.name === emailProvider.value);
  const unsupported = Boolean(provider && !provider.imapHost);
  const searching = Boolean(mailLookup?.pending);
  const canConnect = Boolean(domain) && !unsupported && !searching;
  const key = domain + '/' + (provider?.name ?? '');
  const settingsChanged = key !== mailSettingsKey;
  if (settingsChanged) {
    for (const [name,value] of Object.entries({ user:'', imapHost:provider?.imapHost ?? '', imapPort:provider?.imapPort ?? 993,
      smtpHost:provider?.smtpHost ?? '', smtpPort:provider?.smtpPort ?? 587, smtpSecure:provider?.smtpSecure ?? 'false' })) emailFields[name].value = value;
    emailServers.open = canConnect && !provider;
    mailSettingsKey = key;
  }
  if (domain && !searching && !provider && emailCredentials.hidden) emailServers.open = true;
  if (provider?.localUser && (settingsChanged || address !== emailAddress)) emailFields.user.value = address.split('@')[0];
  if (address !== emailAddress || settingsChanged) {
    emailFields.password.value = '';
    formError(emailForm);
  }
  emailAddress = address;
  emailDomain = domain;
  $('email-provider-choice').hidden = !domain || Boolean(detected) || searching;
  $('email-discovery-progress').hidden = !searching;
  const status = $('email-provider-status');
  status.textContent = unsupported
    ? t('Outlook / Hotmail требует входа через Microsoft. SameReply пока не поддерживает такой вход.')
    : builtIn ? t("Почтовый сервис: {0}", builtIn.name)
    : detected ? t("Настройки найдены: {0}", detected.name)
    : domain && !searching && !provider ? t('Настройки не найдены. Их можно ввести вручную.') : '';
  emailCredentials.hidden = emailCredentials.disabled = !canConnect;
  $('email-password-label').textContent = provider?.help ? t('Пароль приложения') : t('Пароль почты или приложения');
  const help = $('email-password-help');
  help.hidden = !provider?.help;
  if (provider?.help) help.href = provider.help;
  else help.removeAttribute('href');
  emailButton.hidden = emailButton.disabled = !canConnect;
}
dialogButton('email-open', 'email-dialog', () => { emailForm.reset(); formError(emailForm); updateEmailForm(); });
$('email-dialog').addEventListener('close', () => {
  clearTimeout(mailLookup?.timer);
  mailLookup = undefined;
  emailDomain = '';
  emailFields.password.value = '';
});
emailFields.address.addEventListener('input', updateEmailForm);
emailProvider.addEventListener('change', updateEmailForm);
emailForm.addEventListener('invalid', e => {
  if (emailServers.contains(e.target)) emailServers.open = true;
}, true);
emailForm.onsubmit = async e => {
  e.preventDefault();
  if (emailButton.disabled) return;
  const values = Object.fromEntries(new FormData(emailForm));
  values.smtpSecure = values.smtpSecure === 'true';
  emailOpen.disabled = emailFields.address.disabled = emailProvider.disabled = emailCredentials.disabled = true;
  emailButton.textContent = t('Проверяем подключение…');
  await execute(emailButton, async () => {
    await api('/email/connect', values);
    $('email-dialog').close();
    await refreshStatus();
  }, formError(emailForm));
  emailOpen.disabled = emailFields.address.disabled = emailProvider.disabled = emailCredentials.disabled = false;
  emailButton.textContent = t('Проверить и подключить');
};
for (const [id, verb] of [['wa-connect','connect'], ['wa-stop','disconnect']]) {
  $(id).onclick = () => void execute($(id), () => api(`/whatsapp/${verb}`, {}), formError(settings));
}
$('voice-install').onclick = () => void execute($('voice-install'),async () => {
  await api('/voice/install',{modelId:$('voice-model').value});
  await refreshStatus();
}, formError(settings));
for (const option of ['context','review']) {
  $('voice-'+option).onchange = ({target}) => void execute(target,async () => {
    try { await api('/voice/preferences',{[option]:target.checked}); }
    catch (error) { target.checked = !target.checked; throw error; }
  },formError(settings));
}
const waImportDialog = $('wa-import-dialog'), waImportForm = $('wa-import-form');
const waImportList = $('wa-import-list'), waImportSubmit = $('wa-import-submit'), waImportAll = $('wa-import-all');
const bookFileDialog = $('book-file-dialog');
let waImportId;
function showContactPreview(control, load, parent) {
  return execute(control, async () => {
    const { id, candidates, existing, skipped } = await load();
    if (parent ? !parent.open : view !== 'contacts') return;
    waImportId = id;
    waImportForm.reset();
    formError(waImportForm);
    $('book-import-result').hidden = true;
    $('wa-import-summary').textContent = t('Доступно: {0} · Уже в контактах: {1} · Без доступного адреса: {2}', candidates.length, existing, skipped);
    $('wa-import-empty').hidden = !!candidates.length;
    $('wa-import-search-label').hidden = $('wa-import-fieldset').hidden = !candidates.length;
    $('wa-import-no-match').hidden = true;
    const labelFor = c => c.name || c.email || c.number;
    candidates.sort((a,b) => labelFor(a).localeCompare(labelFor(b),getLocale()));
    waImportList.replaceChildren(...candidates.map(({ key, name, number, email }) => {
      const input = el('input');
      Object.assign(input, { type:'checkbox', name:'contact', value:key });
      const detail = el('bdi', [name,number,email].filter(Boolean).join(' · '));
      const label = el('label');
      label.dataset.number = number || '';
      label.append(input,detail);
      return label;
    }));
    updateImportSelection();
    if (parent === bookFileDialog) parent.close();
    waImportDialog.showModal();
  }, parent ? formError(parent) : undefined);
}
for (const id of ['wa-import-open','book-import-wa']) {
  $(id).onclick = e => {
    const control = e.currentTarget;
    control.textContent = t('Получаем контакты WhatsApp…');
    void showContactPreview(control, () => api('/whatsapp/contacts/preview',{}), id === 'wa-import-open' ? settings : undefined)
      .finally(() => { control.textContent = t('Импортировать контакты WhatsApp'); });
  };
}
dialogButton('book-import-file', 'book-file-dialog', () => formError(bookFileDialog));
$('book-file-choose').onclick = () => $('book-file').click();
$('book-file').onchange = e => {
  const file = e.currentTarget.files[0];
  e.currentTarget.value = '';
  if (!file) return;
  void showContactPreview($('book-file-choose'), async () => {
    if (file.size > 8 * 1024 * 1024) throw new Error(t('Файл контактов должен быть не больше 8 МБ.'));
    return api('/address-book/preview-file',{ text:await file.text() });
  }, bookFileDialog);
};
$('wa-import-search').oninput = e => {
  const query = e.currentTarget.value.trim().normalize('NFKC').toLowerCase();
  const digits = query.replace(/[\s()-]/g,'');
  let visible = false;
  for (const label of waImportList.children) {
    label.hidden = !label.textContent.normalize('NFKC').toLowerCase().includes(query) &&
      !(digits && label.dataset.number.includes(digits));
    visible ||= !label.hidden;
  }
  $('wa-import-no-match').hidden = visible;
};
function updateImportSelection() {
  const count = waImportList.querySelectorAll('input:checked').length;
  waImportAll.checked = count > 0 && count === waImportList.childElementCount;
  waImportAll.indeterminate = count > 0 && !waImportAll.checked;
  waImportSubmit.disabled = !count;
}
waImportList.onchange = updateImportSelection;
waImportAll.onchange = () => {
  for (const input of waImportList.querySelectorAll('input')) input.checked = waImportAll.checked;
  updateImportSelection();
};
waImportDialog.onclose = () => { waImportList.replaceChildren(); waImportId = undefined; };
waImportForm.onsubmit = e => {
  e.preventDefault();
  if (waImportSubmit.disabled) return;
  const selection = waImportAll.checked ? { all:true } : { keys:new FormData(waImportForm).getAll('contact').map(Number) };
  void execute(waImportSubmit, async () => {
    const { saved } = await api('/address-book/import', { id:waImportId, ...selection });
    waImportDialog.close();
    if (settings.open) settings.close();
    $('search').value = '';
    showView('contacts');
    const result = $('book-import-result');
    result.textContent = t('Сохранено контактов: {0}', saved);
    result.hidden = false;
  }, formError(waImportForm));
};
for (const [id, verb] of [['translation-connect','connect'], ['translation-stop','disconnect']]) {
  $(id).onclick = () => void execute($(id), async () => {
    await api(`/translation/${verb}`, {allowTextSharing:codexShare.checked});
    await refreshStatus();
    if (aiDialog.open && verb === 'connect') aiDialog.close();
    else $(verb === 'connect' ? 'translation-stop' : 'translation-device').focus();
  }, formError(aiDialog.open ? aiDialog : settings)).finally(resetCodexConsent);
}

function updateLanes(selected) {
  const select = $('move');
  const isGroup = !!activeContact?.group_jid;
  const signature = JSON.stringify([getLanguage(),isGroup,lanes.map(l => [l.id,l.name])]);
  if (select.dataset.signature !== signature) {
    const ending = new Option(t('Завершено'), 'completed'), cancelled = new Option(t('Отменено'), 'cancelled');
    const group = el('optgroup');
    group.label = t('Убрать с доски');
    group.append(ending, cancelled);
    select.replaceChildren(...lanes.map(l => new Option(laneLabel(l), l.id)));
    if (!isGroup) select.append(group);
    select.dataset.signature = signature;
  }
  if (selected) select.value = selected;
}
function stopVoice() {
  playingVoice?.pause();
  playingVoice = undefined;
}
async function openChat(id) {
  if (active === id && chat.open) return;
  if (active && !composingText && !composingTranslation) void autosaveDraft(composition(),active);
  composingTranslation = false;
  lastComposeBox = textBox;
  stopVoice();
  cancelDictation();
  const inline = usesChatDock();
  if (inline) {
    clearTimeout(previewTimer);
    composingText = false;
    clearFileDrop();
  }
  chat.inert = inline;
  active = id;
  activeContact = undefined;
  if (remoteMobile) {
    mobileSide = 0;
    messages.scrollLeft = 0;
    const sideBtn = $('mobile-side-toggle');
    const seen = readMobileHintCount();
    if (seen < 2) {
      sideBtn.dataset.hint = 'true';
      saveMobileHintCount(seen + 1);
    } else delete sideBtn.dataset.hint;
  }
  reading = { contact:id, opening:true };
  messages.replaceChildren();
  chatFiles.open = false;
  delete $('files-list').dataset.signature;
  $('files-list').replaceChildren();
  $('files-count').textContent = '0';
  showComposeFiles();
  showComposePreview();
  $('chat-error').hidden = true;
  textBox.value = composition().text;
  if (!chat.open) {
    const parent = inline ? chatDock : chatHome;
    if (chat.parentElement !== parent) parent.append(chat);
    // The docked chat is part of the board, not a window over it.
    chat.closedBy = inline ? 'none' : 'any';
    if (inline) chat.show();
    else chat.showModal();
  }
  if (inline) updateChatDock();
  await refreshChat(true);
  schedulePreview();
}
chat.addEventListener('close', () => {
  if (chat.open) return;
  stopVoice();
  cancelDictation();
  emojiPicker.hidePopover?.();
  const previous = active;
  if (previous && !composingText && !composingTranslation) void autosaveDraft(composition(),previous);
  const inline = chat.parentElement === chatDock;
  active = activeContact = undefined;
  reading = undefined;
  if (readFrame != null) cancelAnimationFrame(readFrame);
  readFrame = undefined;
  chatVersion++;
  composingText = false;
  composingTranslation = false;
  clearTimeout(previewTimer);
  clearFileDrop();
  chat.inert = false;
  if (inline) {
    updateChatDock();
    if (usesChatDock()) listRow(previous)?.focus({ preventScroll:true });
  }
});
chat.addEventListener('click', event => {
  if (chatFiles.open && !chatFiles.contains(event.target)) chatFiles.open = false;
});
chat.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !chatFiles.open) return;
  event.preventDefault();
  chatFiles.open = false;
  $('files-summary').focus();
});
textBox.addEventListener('compositionstart', () => {
  composingText = true;
  clearTimeout(previewTimer);
  clearTimeout(composition()?.saveTimer);
  showComposePreview();
});
textBox.addEventListener('compositionend', () => {
  composingText = false;
  const state = composition();
  if (state) { state.text = textBox.value; changedComposition(state); }
});
textBox.oninput = () => {
  const state = composition();
  if (state) { state.text = textBox.value; changedComposition(state); }
};
for (const [id, prop] of [['chat-name','name'], ['move','lane'], ['left-lang','left_lang'], ['right-lang','right_lang'], ['chat-channel','channel_pin']]) {
  $(id).onchange = async event => {
    const ctrl = event.currentTarget, value = ctrl.value, opened = active;
    if (prop.endsWith('_lang') || prop === 'channel_pin') {
      cancelDictation();
      micError();
    }
    const changes = { [prop]: prop === 'channel_pin' ? value || null : value };
    if (prop.endsWith('_lang')) updateMobileLangBadges();
    if (prop.endsWith('_lang') || prop === 'channel_pin') changedComposition(composition(),prop === 'channel_pin');
    await execute(ctrl, () => id === 'move' && Object.hasOwn(outcomes,value) ? moveOut(activeContact, value) : api(`/contacts/${opened}`, changes));
    if (active === opened) await refreshChat();
  };
}
$('chat-delete').onclick = () => { if (activeContact) openDelete(activeContact); };
const chatLock = $('chat-ai-lock');
chatLock.onclick = async () => {
  const state = composition(), opened = active;
  if (!activeContact || activeContact.closed || reviewDemo || state.switchingAI || state.pending === 'send') return;
  const locked = !activeContact.ai_locked;
  clearTimeout(previewTimer);
  state.switchingAI = true;
  showComposePreview();
  try {
    if (!locked) {
      await autosaveDraft(state,opened);
      if (state.saveFailed) throw new Error(t('Черновик не сохранён. Попробуй ещё раз.'));
    }
    await api(`/contacts/${opened}/ai-lock`,{locked});
    // Unlocking is not a request to translate a private draft already in the editor.
    state.previewDue = null;
    state.dictatedFrom = undefined;
    state.attemptedVersion = undefined;
  } catch (error) { if (active === opened) showError(error); }
  finally {
    state.switchingAI = false;
    if (active === opened) await refreshChat();
  }
};
const mergeDialog = $('merge-dialog'), mergeForm = $('merge-form'), mergeOther = $('merge-other');
let mergeSource, mergeCandidates = [], mergeBusy = false;
const contactLabel = c => [c.name, c.number, c.email].filter(Boolean).join(' · ');
function mergeChoice() {
  return mergeCandidates.find(c => c.id === mergeOther.value);
}
function refreshMergeChoice() {
  const other = mergeChoice(), summary = $('merge-summary'), names = $('merge-names');
  formError(mergeForm);
  $('merge-submit').disabled = !other;
  names.replaceChildren();
  $('merge-name-section').hidden = true;
  summary.textContent = '';
  if (!other) return;
  if ((mergeSource.number && other.number && mergeSource.number !== other.number) ||
      (mergeSource.email && other.email && mergeSource.email !== other.email)) {
    $('merge-submit').disabled = true;
    summary.textContent = t('В SameReply у карточки один номер WhatsApp и один адрес почты. Эти карточки нельзя объединить без потери адреса.');
    return;
  }
  const winner = mergeCandidates.find(c => c.id === mergeSource.id || c.id === other.id);
  const stage = laneLabel(lanes.find(l => l.id === winner.lane)) || t('В работе');
  const pair = [langs[winner.left_lang], langs[winner.right_lang]].filter(Boolean).join(' / ');
  summary.textContent = t("Номер, почта, сообщения и файлы останутся в одной карточке. Сохранятся этап «{0}» и языки {1}.", stage, pair || t('более ранней карточки'));
  if (!mergeSource.name || !other.name || mergeSource.name === other.name) return;
  $('merge-name-section').hidden = false;
  for (const c of [mergeSource, other]) {
    const radio = el('input');
    Object.assign(radio, { type:'radio', name:'nameFrom', value:c.id, checked:c.id === winner.id });
    const label = el('label');
    label.append(radio, ' ', c.name);
    names.append(label);
  }
}
function searchMergeCards() {
  const selected = mergeOther.value, query = $('merge-search').value.trim().toLowerCase();
  const digits = query.replace(/[\s()+-]/g, '');
  const cards = mergeCandidates.filter(c => c.id !== mergeSource.id &&
    (contactLabel(c).toLowerCase().includes(query) || (/^\d+$/.test(digits) && c.number?.includes(digits))));
  mergeOther.replaceChildren(new Option(cards.length ? t('Выбери карточку') : t('Подходящих карточек нет'),''),
    ...cards.map(c => new Option(contactLabel(c),c.id)));
  mergeOther.value = cards.some(c => c.id === selected) ? selected : '';
  refreshMergeChoice();
}
function showMerge(id, candidates, matchedChannel) {
  const source = candidates.find(c => c.id === id);
  const match = matchedChannel && candidates.find(c => c.id !== id);
  if (!source || (matchedChannel && !match)) throw new Error(t('Контакт не найден.'));
  mergeSource = source;
  mergeCandidates = candidates;
  mergeForm.reset();
  mergeOther.replaceChildren();
  $('merge-current').textContent = t('Открытая карточка: {0}',contactLabel(source));
  $('merge-search').closest('label').hidden = mergeOther.closest('label').hidden = !!match;
  $('merge-match').hidden = !match;
  if (match) {
    $('merge-match').textContent = matchedChannel === 'email'
      ? t('Эта почта уже указана в другой карточке: {0}',contactLabel(match))
      : t('Этот номер WhatsApp уже указан в другой карточке: {0}',contactLabel(match));
    mergeOther.add(new Option(contactLabel(match),match.id,true,true));
    refreshMergeChoice();
  } else searchMergeCards();
  mergeDialog.showModal();
  if (match) $('merge-title').focus();
}
$('contact-merge').onclick = e => {
  const id = active;
  if (!id || activeContact?.closed) return;
  void execute(e.currentTarget, async () => {
    const candidates = await api(`/contacts/${id}/merge-candidates`);
    if (!chat.open || active !== id) return;
    showMerge(id,candidates);
  });
};
mergeOther.onchange = refreshMergeChoice;
$('merge-search').oninput = searchMergeCards;
mergeDialog.addEventListener('cancel', e => { if (mergeBusy) e.preventDefault(); });
mergeForm.onsubmit = e => {
  e.preventDefault();
  const other = mergeChoice();
  if (!other || mergeBusy || $('merge-submit').disabled) return;
  const error = formError(mergeForm);
  if ([mergeSource.id, other.id].some(id => {
    const state = compositions.get(id);
    return state?.pending || hasComposeContent(state);
  })) {
    showError(new Error(t('Сначала отправь или убери черновики в обеих карточках.')), error);
    return;
  }
  const nameFrom = new FormData(mergeForm).get('nameFrom');
  void execute(e.submitter, async () => {
    mergeBusy = $('merge-cancel').disabled = mergeOther.disabled = $('merge-search').disabled = true;
    try {
      const { id, removed } = await api(`/contacts/${mergeSource.id}/merge`, { other:other.id, nameFrom, confirmed:true });
      compositions.delete(removed);
      mergeDialog.close();
      if ($('address-dialog').open) $('address-dialog').close();
      if (active === id) {
        reading = { contact:id, opening:true };
        await refreshChat(true);
      } else await openChat(id);
      await refreshBoard();
    } finally {
      mergeBusy = $('merge-cancel').disabled = mergeOther.disabled = $('merge-search').disabled = false;
    }
  }, error);
};
const addressForm = $('address-form');
for (const [id, key, title] of [['add-email','email','Адрес почты'], ['add-whatsapp','number','Номер WhatsApp']]) {
  dialogButton(id, 'address-dialog', () => {
    addressKind = key;
    addressForm.reset();
    addressForm.elements.address.type = key === 'email' ? 'email' : 'tel';
    $('address-title').textContent = t(key === 'email' ? 'Добавить адрес почты' : 'Добавить номер WhatsApp');
    $('address-label').textContent = t(title);
    formError(addressForm);
  });
}
addressForm.onsubmit = e => {
  e.preventDefault();
  const id = active, kind = addressKind, value = addressForm.elements.address.value;
  const dialog = $('address-dialog');
  void execute(e.submitter, async () => {
    try {
      await api(`/contacts/${id}`, { [kind]:value });
    } catch (error) {
      if (!dialog.open || active !== id || addressKind !== kind || addressForm.elements.address.value !== value) return;
      if (!error.mergePair) throw error;
      return showMerge(id,error.mergePair,kind);
    }
    if (active !== id) return;
    dialog.close();
    await refreshChat();
  }, formError(addressForm));
};
$('chat-name').onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) event.currentTarget.blur(); };

function newTabLink(label, href, className) {
  const link = el('a', label, className);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}
function messageText(text) {
  const p = el('p', null, 'message-text');
  p.dir = 'auto';
  let cursor = 0;
  for (const { index, value, href } of messageLinks(text)) {
    p.append(text.slice(cursor, index), newTabLink(value, href));
    cursor = index + value.length;
  }
  p.append(text.slice(cursor));
  return p;
}
const fileUrl = (id, file) => `/api/chats/${id}/files/${file.id}`;
const matchesComposeRoute = (draft, contact, reply) => draft && contact &&
  draft.channel === (reply?.channel || contact.channel) && (draft.reply_to ?? null) === (reply?.id ?? null) &&
  draft.left_lang === contact.left_lang && draft.right_lang === contact.right_lang && !!draft.ai_locked === !!contact.ai_locked &&
  draft.address === (draft.channel === 'email' ? contact.email : contact.group_jid || contact.number);
const confirmedPreview = (state, contact = activeContact) => state?.readyAt === state?.version &&
  matchesComposeRoute(state?.draft, contact, state?.reply);
const needsTranslationSave = state => !!state?.previewEdit?.trim() &&
  state.readyAt === state.version && state.previewEdit !== state.draft?.right_text;
const replyText = row => (row.subject || (row.direction === 'out' && row.external ? row.left_text : row.right_text) ||
  row.left_text || (row.voice_state ? t('Голосовое сообщение') : row.files?.[0]?.name || t('Вложение'))).slice(0,180);
function updateReplyPanel(state) {
  const reply = state?.reply;
  $('compose-reply').hidden = !reply;
  $('compose-reply-channel').textContent = reply ? t("Ответ · {0}", channels[reply.channel]) : '';
  $('compose-reply-text').textContent = reply ? replyText(reply) : '';
  const select = $('chat-channel');
  if (activeContact) {
    select.disabled = !!activeContact.closed || !!reply || !!dictation || !!state?.voice && micRoute() === 'whatsapp';
    select.value = reply?.channel || activeContact.channel_pin || '';
    const route = reply?.channel || activeContact.channel;
    if (state?.voice && route !== 'whatsapp') micError(t('Голосовое можно отправить только отдельно в WhatsApp.'));
    const selected = select.selectedOptions[0];
    select.title = `${t('Канал')}: ${selected?.textContent || channels[route]}`;
    $('chat-number').dataset.route = select.parentElement.hidden ? '' : route;
  }
}
function selectReply(row) {
  const state = composition();
  if (!state || activeContact?.closed || inactiveGroup(activeContact) || state.pending === 'send' || dictation ||
      (row && row.contact !== active) || (state.voice && (row?.channel || activeContact.channel) !== 'whatsapp')) return;
  state.reply = row;
  changedComposition(state);
  textBox.focus();
}
$('clear-reply').onclick = () => selectReply(null);
const hasComposeContent = state => !!(state?.text.trim() || state?.files.length);
const directCompose = contact => !!contact?.ai_locked || !!contact?.right_lang && contact.left_lang === contact.right_lang;
const needsReplyLanguage = (state, contact) => !contact?.ai_locked && !contact?.right_lang && !!state?.text.trim();
const readyToSend = state => !composingText && !dictation && !state?.pending &&
  hasComposeContent(state) && (state.voice ? micRoute() === 'whatsapp' && !!state.files[0]?.id : directCompose(activeContact) ||
    !!confirmedPreview(state) && (state.previewProvider === undefined || state.previewProvider === translatorFingerprint));
function schedulePreview() {
  clearTimeout(previewTimer);
  const state = composition();
  if (state?.dictatedFrom !== undefined && chat.open && !dictation && !state.pending && !state.switchingAI && !composingText) {
    const start = state.dictatedFrom;
    state.dictatedFrom = undefined;
    void runComposition(false,start);
    return;
  }
  if (!chat.open || !activeContact || activeContact.closed || inactiveGroup(activeContact) || document.hidden || composingText || dictation ||
      !hasComposeContent(state) || state.voice || directCompose(activeContact) || needsReplyLanguage(state, activeContact) ||
      state.pending || state.switchingAI || state.attemptedVersion === state.version || !state.previewDue) return;
  previewTimer = setTimeout(() => {
    if (Date.now() < state.previewDue) schedulePreview();
    else void runComposition(false);
  }, Math.max(1, state.previewDue - Date.now()));
}
function changedComposition(state,keepText=false) {
  if (state) {
    state.dictatedFrom = undefined;
    if (!keepText) state.whisperText = undefined;
    const right = state.previewEdit ?? (state.readyAt === state.version ? state.draft?.right_text : undefined);
    state.version++;
    state.previewEdit = keepText && right?.trim() ? right : undefined;
    if (hasComposeContent(state)) {
      state.previewDue ??= Date.now() + previewIntervalMs;
    } else {
      Object.assign(state, { preview:null, readyAt:null, previewDue:null });
    }
    clearTimeout(state.saveTimer);
    if (!composingText) {
      const id = active;
      if (hasComposeContent(state)) state.saveTimer = setTimeout(() => void autosaveDraft(state,id),draftSaveDelay);
      else void autosaveDraft(state,id);
    }
  }
  showComposePreview();
  schedulePreview();
}
$('restore-whisper').onclick = () => {
  const state = composition();
  if (!state?.whisperText || state.pending || dictation) return;
  textBox.value = state.whisperText;
  textBox.dispatchEvent(new Event('input',{bubbles:true}));
  textBox.focus();
};
function showComposePreview() {
  const state = composition();
  $('restore-whisper').hidden = !state?.whisperText || !!state.pending || !!dictation;
  const saveStatus = state?.saveFailed ? t('Черновик не сохранён. Попробуй ещё раз.') : hasComposeContent(state) ?
    state.savedVersion === state.version && !needsTranslationSave(state) ? t('Черновик сохранён') : t('Сохраняем черновик…') : '';
  const draftStatus = $('compose-save-status');
  if (draftStatus.textContent !== saveStatus) draftStatus.textContent = saveStatus;
  draftStatus.toggleAttribute('data-error',!!state?.saveFailed);
  draftStatus.hidden = !saveStatus;
  updateReplyPanel(state);
  const direct = state?.voice || directCompose(activeContact);
  const locked = !!activeContact?.ai_locked;
  chatLock.hidden = !!reviewDemo || !!activeContact?.closed;
  chatLock.disabled = !activeContact || !!state?.switchingAI || state?.pending === 'send';
  chatLock.style.visibility = activeContact ? '' : 'hidden';
  chatLock.setAttribute('aria-pressed',String(locked));
  chatLock.title = locked ? t('Без ИИ. Нажми, чтобы снова разрешить перевод в этой переписке.') :
    t('Не передавать эту переписку ИИ');
  textBox.placeholder = locked ? t('Сообщение без перевода…') :
    state?.files.length ? t('Добавить подпись…') : t('Написать на своём языке…');
  const needsLanguage = needsReplyLanguage(state, activeContact);
  $('reply-language-hint').hidden = !needsLanguage;
  const ready = readyToSend(state);
  const blankEdit = ready && !direct && state.previewEdit !== undefined && !state.previewEdit.trim();
  updateReviewTip(ready);
  const arrow = $('create-draft');
  arrow.disabled = !activeContact || !!activeContact.closed || !!state?.pending || !!state?.switchingAI || !!dictation ||
    composingText || composingTranslation || blankEdit || (state?.voice && !ready);
  arrow.toggleAttribute('data-ready', ready);
  const translating = state?.pending === 'preview' || state?.pending === 'review';
  arrow.setAttribute('aria-busy',String(translating));
  const title = state?.pending === 'send' ? t('Отправляем…') : state?.pending === 'review' ? t('Вычитываем…') : translating ? t('Переводим…') :
    needsLanguage ? t('Выбрать язык собеседника') : direct || ready ? t('Отправить') :
      state?.preview ? t('Обновить предпросмотр') : t('Подготовить предпросмотр');
  arrow.setAttribute('aria-label', title);
  $('create-draft-hint').textContent = translating ? title : needsLanguage ? t('Сначала выбери язык собеседника') :
    direct ? t('Отправить без перевода') : ready ? t('Отправить сообщение') :
    state?.preview ? t('Обновить перевод без отправки') : t('Подготовить перевод без отправки');
  $('compose-attach').disabled = !activeContact || !!activeContact.closed || inactiveGroup(activeContact) || !!dictation || !!state?.voice || state?.pending === 'send';
  emojiToggle.disabled = !activeContact || !!activeContact.closed || !!dictation || !!state?.voice || state?.pending === 'send';
  if (emojiToggle.disabled) emojiPicker.hidePopover?.();
  showDictation();
  textBox.disabled = !activeContact;
  textBox.readOnly = state?.pending === 'send' || !!state?.switchingAI;
  const preview = !direct && matchesComposeRoute(state?.preview, activeContact, state?.reply) ? state.preview : null;
  const panel = $('compose-preview');
  panel.hidden = direct || needsLanguage || !hasComposeContent(state) || !preview;
  panel.toggleAttribute('data-ready', ready);
  translationBox.hidden = !preview?.right_text;
  translationBox.readOnly = !ready || panel.hidden || !!activeContact?.closed || inactiveGroup(activeContact);
  const rightText = preview ? state.previewEdit ?? preview.right_text : '';
  if (translationBox.value !== rightText) translationBox.value = rightText;
  const status = blankEdit ? t('Перевод пуст') : !remoteMobile && preview && ready ? t('Готово к отправке') : '';
  if ($('compose-preview-status').textContent !== status) $('compose-preview-status').textContent = status;
  const list = $('compose-preview-files');
  if (list.preview === preview) return;
  list.preview = preview;
  list.hidden = !preview?.files?.length;
  list.replaceChildren(...(preview?.files || []).map(file => el('li',file.name)));
}
function editComposeTranslation() {
  const state = composition();
  if (!state || translationBox.hidden || translationBox.readOnly) return;
  state.previewEdit = translationBox.value;
  clearTimeout(state.saveTimer);
  if (!composingTranslation && needsTranslationSave(state)) {
    const opened = active;
    state.saveTimer = setTimeout(() => void autosaveDraft(state,opened),draftSaveDelay);
  }
  showComposePreview();
}
translationBox.oninput = editComposeTranslation;
translationBox.oncompositionstart = () => { composingTranslation = true; showComposePreview(); };
translationBox.oncompositionend = () => { composingTranslation = false; editComposeTranslation(); showComposePreview(); };
function showComposeFiles() {
  const state = composition();
  const files = !state?.voice && state?.files || [];
  const list = $('compose-files');
  list.hidden = !files.length;
  list.replaceChildren(...files.map((file, index) => {
    const item = el('li', null, 'compose-file');
    const name = el('span', file.name);
    name.title = file.name;
    const remove = button('×', () => {
      if (!canAttach()) return;
      state.files = files.filter((_, i) => i !== index);
      showComposeFiles();
      changedComposition(state,true);
      const controls = list.querySelectorAll('button');
      (controls[Math.min(index, controls.length - 1)] || textBox).focus();
    }, 'button icon');
    remove.setAttribute('aria-label', t("Снять вложение: {0}", file.name));
    remove.title = t('Снять вложение');
    item.append(name, remove);
    return item;
  }));
}
const canAttach = () => (!reviewDemo || reviewDemo.files) && chat.open && !$('compose-attach').disabled;
function stagePickedFile(files) {
  if (!canAttach() || !files.length) return;
  const state = composition();
  const previous = state.files;
  const picked = [...previous];
  const rejected = [];
  let total = picked.reduce((sum, file) => sum + file.size, 0);
  for (const file of files) {
    if (file.id && picked.some(other => other.id === file.id)) continue;
    if (!file.size || file.size > maxFileBytes || picked.length >= maxBatchFiles || total + file.size > maxBatchBytes) {
      rejected.push(file.name);
      continue;
    }
    total += file.size;
    picked.push(file);
  }
  if (picked.length !== previous.length) {
    state.files = picked;
    showComposeFiles();
    changedComposition(state,true);
    chatFiles.open = false;
    $('chat-error').hidden = true;
    textBox.focus();
  }
  if (rejected.length) showError(new Error(t("Не прикреплены: {0}. До 10 файлов, 10 МБ на файл и 30 МБ вместе. Пустые файлы не прикрепляются.", rejected.join(', '))));
}
function readAttachment(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name:file.name, mime:file.type, base64:reader.result.split(',')[1] });
    reader.onerror = reader.onabort = () => reject(new Error(t('Не удалось прочитать файл. Выбери его ещё раз.')));
    reader.readAsDataURL(file);
  });
}
$('compose-attach').onclick = () => { if (canAttach()) $('files-input').click(); };
const picker = microphonePicker($('mic-input'));
const meter = $('mic-meter'), wave = $('mic-wave'), micTest = $('mic-test'), micResult = $('mic-result');
const trialHint = () => t('Проверка проходит на этом компьютере. В чат ничего не попадёт.');
let micTrial;
for (const [node,n] of [[meter,32],[wave,48]]) node.replaceChildren(...Array.from({length:n},() => el('i')));

function trialState(phase, text) {
  micTest.dataset.phase = phase;
  micTest.disabled = ['requesting','recognizing'].includes(phase) || !canRecord || !!dictation;
  micTest.textContent = phase === 'recording' ? t('Завершить проверку') :
    phase === 'success' || phase === 'error' ? t('Ещё раз') : t('Проверить микрофон');
  $('mic-input').disabled = !!micTrial;
  $('mic-done').hidden = phase !== 'success';
  micResult.dataset.phase = phase;
  micResult.textContent = text;
  if (tourActive && tourStep === 'voice') presentTour();
}
function resetTrial() {
  micTrial?.abort.abort();
  micTrial = undefined;
  for (const bar of meter.children) bar.removeAttribute('data-lit');
  $('mic-level-text').textContent = '';
  trialState('idle',trialHint());
}
settings.addEventListener('toggle',() => {
  if (settings.open) {
    void picker.refresh();
    if (!micTrial) resetTrial();
  }
});
settings.addEventListener('close',resetTrial);
$('mic-input').addEventListener('change',resetTrial);
$('mic-done').onclick = () => {
  if (tourActive && tourStep === 'voice') navigateTour(tourSteps.findIndex(step => step.id === 'voice') + 1);
  else settings.close();
};
micTest.onclick = async () => {
  if (micTrial) { micTrial.stop?.(); return; }
  if (dictation) return;
  stopVoice();
  resetTrial();
  const trial = micTrial = {abort:new AbortController()};
  trialState('requesting',t('Открываем микрофон…'));
  try {
    const audio = await recordInput(picker.selected(),trial.abort.signal, stop => {
      trial.stop = stop;
      void picker.refresh();
      trialState('recording',t('Скажи пару слов и заверши проверку.'));
    }, level => {
      for (const [i,bar] of [...meter.children].entries()) bar.toggleAttribute('data-lit',i < Math.round(level * meter.childElementCount));
      $('mic-level-text').textContent = Math.round(100 * level) + '%';
    });
    if (trial !== micTrial) return;
    let result = t('Звук есть. Для расшифровки установи распознавание.');
    if (voiceReady) {
      trialState('recognizing',t('Распознаём…'));
      result = (await transcribe(audio,trial.abort.signal)).text;
    }
    if (trial !== micTrial) return;
    micTrial = undefined;
    trialState('success',result);
  } catch (error) {
    if (trial !== micTrial) return;
    micTrial = undefined;
    trialState('error',error.message);
  }
};
function micRoute() { return composition()?.reply?.channel || activeContact?.channel; }
function voiceMode() {
  if (micRoute() !== 'whatsapp' || !activeContact) return false;
  return activeContact.left_lang === activeContact.right_lang;
}
function micError(text) {
  $('mic-error').hidden = !text;
  $('mic-error').querySelector('p').textContent = text || '';
}
function showDictation() {
  const state = composition(), phase = dictation?.phase;
  const recording = phase === 'recording', voice = voiceMode(), playback = !!state?.voice;
  const label = voice ? t('Записать голосовое') : t('Начать диктовку');
  const blocked = !activeContact || !!activeContact.closed || inactiveGroup(activeContact) || !!reviewDemo || state?.pending === 'send';
  mic.disabled = !canRecord || blocked || !!phase;
  mic.hidden = !!phase || playback;
  mic.toggleAttribute('data-voice',voice);
  mic.setAttribute('aria-label',label);
  mic.title = !canRecord ? t('Этот браузер не даёт записать звук') : label;
  $('mic-live').hidden = !recording;
  $('mic-stop').hidden = !recording;
  const stop = voice ? t('Остановить запись') : t('Остановить диктовку');
  $('mic-stop').setAttribute('aria-label',stop);
  $('mic-stop').title = stop;
  $('mic-discard').hidden = !phase && !playback;
  $('mic-discard').disabled = state?.pending === 'send';
  $('create-draft').hidden = !!phase;
  textBox.hidden = !!phase || playback;
  $('composer').toggleAttribute('data-recording',!!phase || playback);
  const preview = $('voice-preview');
  const file = playback && state.files[0];
  preview.hidden = !file?.id;
  if (file?.id) {
    const url = fileUrl(active,file);
    if (preview.firstChild?.dataset.source !== url) {
      preview.replaceChildren(voicePlayer(url));
      preview.querySelector('audio').preload = 'metadata';
    }
  } else if (preview.firstChild) {
    preview.querySelector('audio').pause();
    preview.replaceChildren();
  }
  dictationStatus.textContent = ({ requesting:t('Открываем микрофон…'),recognizing:t('Распознаём…') })[phase] ||
    (playback && !file?.id && !state?.saveFailed ? t('Сохраняем черновик…') : '');
  if (playback && state.saveFailed) micError(t('Черновик не сохранён. Попробуй ещё раз.'));
}
function cancelDictation() {
  dictation?.abort.abort();
  dictation = undefined;
  micError();
}
window.addEventListener('pagehide',() => { cancelDictation(); micTrial?.abort.abort(); });
$('mic-stop').onclick = () => dictation?.stop?.();
$('mic-discard').onclick = () => {
  const state = composition();
  cancelDictation();
  if (state?.voice && state.pending !== 'send') {
    stopVoice();
    state.voice = false;
    state.files = [];
    showComposeFiles();
    changedComposition(state);
  } else {
    showComposePreview();
    schedulePreview();
  }
  textBox.focus();
};
$('mic-settings').onclick = () => {
  if (!settings.open) $('settings-open').click();
  $('voice-settings').scrollIntoView({block:'center'});
  $('mic-input').focus({preventScroll:true});
};
$('mic-dismiss').onclick = () => micError();
$('mic-retry').onclick = () => {
  micError();
  const state = composition();
  if (state?.voice) void autosaveDraft(state,active);
  else mic.click();
};
mic.onclick = async () => {
  const state = composition();
  if (mic.disabled || dictation || micTrial || state?.voice || !state?.hydrated) return;
  const voice = voiceMode();
  if (voice && (state.text || state.files.length)) {
    micError(t('Сначала отправь или удали черновик.'));
    return;
  }
  if (!voice && !voiceReady) { micError(t('Локальное распознавание не установлено')); return; }
  const opened = active, language = activeContact.left_lang;
  const session = dictation = { phase:'requesting', abort:new AbortController() };
  const current = () => dictation === session && active === opened && chat.open && !activeContact?.closed;
  micError();
  stopVoice();
  $('chat-error').hidden = true;
  clearTimeout(previewTimer);
  showComposePreview();
  try {
    for (const bar of wave.children) bar.style.height = '2px';
    const blob = await recordInput(picker.selected(),session.abort.signal,stop => {
      session.phase = 'recording';
      session.stop = stop;
      showComposePreview();
      $('mic-stop').focus();
    },(level,elapsed) => {
      $('mic-time').textContent = new Date(elapsed).toISOString().slice(14,19);
      const bar = wave.firstChild;
      bar.style.height = Math.max(2,Math.round(level*26)) + 'px';
      wave.append(bar);
    },{ forVoiceNote:voice });
    if (!current()) return;
    if (voice) {
      if (micRoute() !== 'whatsapp' || hasComposeContent(state)) throw new Error(t('Голосовое можно отправить только отдельно в WhatsApp.'));
      state.voice = true;
      const recordedName = blob.type.includes('ogg') ? 'Voice.ogg' : 'Voice.webm';
      state.files = [new File([blob],recordedName,{type:blob.type})];
      state.text = textBox.value = '';
      changedComposition(state);
      await autosaveDraft(state,opened);
    } else {
      session.phase = 'recognizing';
      showComposePreview();
      const data = await transcribe(blob,session.abort.signal,opened);
      if (!current()) return;
      if (activeContact.left_lang !== language || data.language !== language) {
        throw new Error(t('Язык изменился. Запиши диктовку ещё раз.'));
      }
      const value = textBox.value + (textBox.value && !/\s$/.test(textBox.value) ? ' ' : '') + data.text;
      if (value.length > textBox.maxLength) throw new Error(t('В черновике не хватает места для диктовки.'));
      textBox.value = value;
      textBox.dispatchEvent(new Event('input', { bubbles:true }));
      textBox.setSelectionRange(value.length,value.length);
      if (data.proofread && !activeContact.ai_locked) state.dictatedFrom = value.length - data.text.length;
    }
  } catch (error) {
    if (current()) micError(error.message);
  } finally {
    if (dictation === session) {
      dictation = undefined;
      schedulePreview();
      showComposePreview();
      if (!voice) textBox.focus();
    }
  }
};
for (const [emoji, label] of [
  ['😀','Улыбка'], ['😄','Радость'], ['😂','Смех'], ['🙂','Лёгкая улыбка'], ['😉','Подмигивание'], ['😊','Довольная улыбка'],
  ['😍','В глазах сердца'], ['😎','В очках'], ['🤔','Задумался'], ['😅','Неловкий смех'], ['😮','Удивление'], ['😢','Грусть'],
  ['😬','Неловкость'], ['😴','Сон'], ['👍','Палец вверх'], ['👎','Палец вниз'], ['👌','Окей'], ['🙏','Спасибо или просьба'],
  ['👋','Приветствие'], ['👏','Аплодисменты'], ['🤝','Рукопожатие'], ['❤️','Сердце'], ['🔥','Огонь'], ['🎉','Праздник'],
]) {
  const choice = button(emoji, () => {
    if (!chat.open || emojiToggle.disabled) return;
    const target = lastComposeBox === translationBox && !translationBox.hidden && !translationBox.readOnly ? translationBox : textBox;
    const { selectionStart, selectionEnd, value, maxLength } = target;
    if (value.length - (selectionEnd - selectionStart) + emoji.length > maxLength) {
      showError(new Error(t('В черновике больше нет места.')));
      return;
    }
    target.setRangeText(emoji, selectionStart, selectionEnd, 'end');
    $('chat-error').hidden = true;
    target.dispatchEvent(new Event('input', { bubbles:true }));
  }, 'button icon');
  choice.dataset.label = label;
  choice.setAttribute('aria-label', t(label));
  choice.title = t(label);
  emojiPicker.append(choice);
}
$('files-input').onchange = e => {
  const selected = [...e.currentTarget.files];
  e.currentTarget.value = '';
  stagePickedFile(selected);
};
const fileDrag = e => Array.from(e.dataTransfer?.types || []).includes('Files');
let fileDragDepth = 0;
function clearFileDrop() { fileDragDepth = 0; delete chat.dataset.fileDrop; }
chat.addEventListener('dragenter', e => {
  if (!fileDrag(e) || !canAttach()) return;
  fileDragDepth++;
  chat.dataset.fileDrop = '';
});
chat.addEventListener('dragleave', e => {
  if (fileDragDepth && --fileDragDepth === 0) clearFileDrop();
});
chat.addEventListener('dragover', e => {
  if (!fileDrag(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = canAttach() ? 'copy' : 'none';
});
chat.addEventListener('drop', e => {
  clearFileDrop();
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  stagePickedFile([...e.dataTransfer.files]);
});
document.addEventListener('dragover', e => { if (chat.open && fileDrag(e)) e.preventDefault(); });
document.addEventListener('drop', e => {
  if (chat.open && e.dataTransfer?.files.length) { e.preventDefault(); clearFileDrop(); }
});
function showFiles(contact, files) {
  const list = $('files-list');
  const signature = JSON.stringify([contact.id, contact.closed, contact.group_since, files]);
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  $('files-count').textContent = files.length;
  $('files-empty').hidden = !!files.length;
  list.replaceChildren(...files.map(file => {
    const row = el('li');
    row.append(el('span', file.name, 'file-name'));
    const open = newTabLink(t('Открыть'), fileUrl(contact.id, file), 'button');
    open.setAttribute('aria-label', t("Открыть {0}", file.name));
    row.append(open);
    if (!contact.closed && !inactiveGroup(contact)) {
      const send = button(t('Отправить…'), () => stagePickedFile([file]));
      const remove = button(t('Убрать из списка'), e => void execute(e.currentTarget, async () => {
        await api(`/chats/${contact.id}/files/${file.id}/remove`, {});
        if (active === contact.id) { await refreshChat(); $('files-summary').focus(); }
      }));
      send.setAttribute('aria-label', t("Отправить {0}", file.name));
      remove.setAttribute('aria-label', t("Убрать {0} из списка", file.name));
      row.append(send, remove);
    }
    return row;
  }));
}
const acceptedMessage = state => ['sent','delivered','read'].includes(state);
function deliveryMark(state) {
  const label = ({ sending:'Отправляем…', sent:'Отправлено', delivered:'Доставлено', read:'Прочитано',
    uncertain:'Отправка не подтверждена', failed:'Ошибка отправки' })[state];
  if (!label) return null;
  if (!acceptedMessage(state)) return el('small', t(label));
  const mark = el('span', null, 'message-receipt');
  mark.dataset.state = state;
  mark.title = t(label);
  mark.setAttribute('role','img');
  mark.setAttribute('aria-label',mark.title);
  for (let i = 0; i < (state === 'sent' ? 1 : 2); i++) {
    const check = el('span','\u2713');
    check.setAttribute('aria-hidden','true');
    mark.append(check);
  }
  return mark;
}
messages.addEventListener('play', ({ target }) => {
  if (playingVoice === target) return;
  stopVoice();
  playingVoice = target;
}, true);

function voicePlayer(url, previous) {
  const playbackUrl = playableAudioUrl(url);
  const existing = previous?.querySelector('.voice-player');
  if (existing?.dataset.source === url && existing.dataset.language === getLanguage()) return existing;
  const player = el('div', null, 'voice-player');
  player.dataset.source = url;
  player.dataset.language = getLanguage();
  const audio = el('audio');
  audio.preload = 'none';
  audio.src = playbackUrl;
  audio.hidden = true;
  const failed = el('small', t('Не удалось воспроизвести аудио.'), 'voice-error');
  failed.setAttribute('role','status');
  failed.hidden = true;
  const play = button(null, () => {
    if (!audio.paused) { audio.pause(); return; }
    failed.hidden = true;
    void audio.play().catch(error => { if (error.name !== 'AbortError') failed.hidden = false; });
  }, 'voice-play');
  const seek = el('input', null, 'voice-seek');
  seek.type = 'range';
  seek.setAttribute('aria-label',t('Позиция воспроизведения'));
  const clock = el('div', null, 'voice-clock'), time = el('span'), total = el('span');
  clock.append(time,total);
  const timeline = el('div', null, 'voice-timeline');
  timeline.append(seek,clock);
  const stamp = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2,'0')}`;
  const duration = () => Number.isFinite(audio.duration) ? audio.duration : 0;
  function updatePosition() {
    const length = duration();
    seek.disabled = !length || !!audio.error;
    seek.value = length ? audio.currentTime / length * 100 : 0;
    time.textContent = stamp(audio.currentTime);
    total.textContent = length ? stamp(length) : '--:--';
    seek.setAttribute('aria-valuetext',time.textContent);
  }
  function updatePlayback() {
    play.toggleAttribute('data-playing',!audio.paused && !audio.ended);
    play.title = t(play.hasAttribute('data-playing') ? 'Приостановить голосовое сообщение' : 'Прослушать голосовое сообщение');
    play.setAttribute('aria-label',play.title);
  }
  for (const event of ['timeupdate','durationchange','loadedmetadata','seeked','emptied']) audio.addEventListener(event,updatePosition);
  for (const event of ['play','pause','ended','error']) audio.addEventListener(event,updatePlayback);
  audio.addEventListener('error', () => { failed.hidden = false; updatePosition(); });
  seek.addEventListener('input', () => {
    if (duration()) audio.currentTime = seek.valueAsNumber / 100 * duration();
  });
  player.append(audio,play,timeline,failed);
  updatePosition();
  updatePlayback();
  return player;
}
function messageRow(row, reply, previous) {
  const node = el('div', null, 'message-row');
  node.dataset.direction = row.direction;
  if (row.direction === 'in') {
    node.dataset.arrival = row.created;
    node.toggleAttribute('data-unread', !row.seen);
  }
  const left = el('div', null, 'message-side'), right = el('div', null, 'message-side');
  node.append(left,right);
  const outgoing = row.direction === 'out';
  const bubble = (side, text) => {
    const piece = el('div', null, 'bubble');
    if (!outgoing && row.group_sender !== null && row.group_sender !== undefined) {
      piece.append(el('bdi',row.group_sender || t('Участник группы'),'group-sender'));
    }
    if (text) piece.append(messageText(text));
    side.append(piece);
    return piece;
  };
  const via = channels[row.channel] || 'WhatsApp';
  function finishOriginal(original) {
    if (!original) return;
    if (reply) original.prepend(el('small', t("Ответ на: {0}", replyText(reply)), 'message-reply-context'));
    const time = timeTag(row.created, messageClock(row.created), 'message-time');
    time.title = `${via} · ${time.title}`;
    if (outgoing) {
      const footer = el('div', null, 'message-footer message-footer-out');
      const mark = deliveryMark(row.state);
      footer.append(time);
      if (mark) footer.append(mark);
      original.append(footer);
    } else if (!activeContact?.closed && !inactiveGroup(activeContact)) {
      const footer = el('div', null, 'message-footer');
      footer.append(button(t('Ответить'), () => selectReply(row), 'reply-link'), time);
      original.append(footer);
    } else original.append(time);
  }
  function appendMobileMeta(target) {
    if (!remoteMobile || !target) return;
    const time = timeTag(row.created, messageClock(row.created), 'message-time');
    time.title = `${via} · ${time.title}`;
    if (outgoing) {
      const footer = el('div', null, 'message-footer message-footer-out mobile-meta');
      const mark = deliveryMark(row.state);
      footer.append(time);
      if (mark) footer.append(mark);
      target.append(footer);
    } else if (!activeContact?.closed && !inactiveGroup(activeContact)) {
      const footer = el('div', null, 'message-footer mobile-meta');
      footer.append(button(t('Ответить'), () => selectReply(row), 'reply-link'), time);
      target.append(footer);
    } else {
      time.classList.add('mobile-meta');
      target.append(time);
    }
  }
  if (row.voice_state) {
    const [originalText, translatedText] = outgoing ? [row.left_text, row.right_text] : [row.right_text, row.left_text];
    const original = bubble(outgoing ? left : right, originalText);
    if (row.files?.length) {
      const url = fileUrl(row.contact, row.files[0]);
      original.classList.add('voice-bubble');
      original.prepend(voicePlayer(url, previous));
      original.append(newTabLink(t('Открыть аудио'), playableAudioUrl(url), 'attachment-link voice-open'));
    }
    const voiceError = row.voice_state === 'recognize_error', translateError = !activeContact.ai_locked && row.voice_state === 'translate_error';
    const detail = ({ recognizing:t('Распознаём речь…'), recognize_error:t('Не удалось распознать речь.'),
      unavailable:t('Не удалось скачать голосовое. Оригинал можно проверить в WhatsApp.') })[row.voice_state];
    const install = $('voice-install-status');
    if (voiceError && !voiceReady) {
      original.append(el('small', install.textContent || t('Локальное распознавание не установлено')));
      if (!$('voice-install').hidden) original.append(button(t('Установить распознавание'), e =>
        void execute(e.currentTarget,async () => { await api('/voice/install',{}); await refreshStatus(); }), 'voice-install-inline'));
    } else if (detail) original.append(el('small', detail));
    if (!activeContact.ai_locked && row.left_lang !== row.right_lang && originalText.length > maxIncomingTranslationChars)
      original.append(el('small',t('Оригинал сохранён целиком. Сообщение слишком длинное для перевода в SameReply.')));
    const translationText = translatedText || (translateError ? t('Не удалось перевести') :
      row.voice_state === 'translating' ? t('Переводим…') : '');
    const translated = translationText ? bubble(outgoing ? right : left, translationText) : null;
    if (row.voice_state === 'audio' && !activeContact.closed && !inactiveGroup(activeContact) &&
        (row.direction === 'in' || acceptedMessage(row.state)) && (voiceReady || !$('voice-install').hidden)) {
      original.append(button(t('Расшифровать'), e => {
        if (!voiceReady) { $('mic-settings').click(); return; }
        void execute(e.currentTarget, () => api(`/messages/${row.id}/retry-voice`, {}));
      },'reply-link'));
    }
    if ((voiceError && voiceReady || translateError) && !activeContact?.closed && !inactiveGroup(activeContact)) {
      (translateError ? translated : original).append(button(translateError ?
        t('Повторить перевод') : t('Повторить распознавание'),
        e => void execute(e.currentTarget, () => api(`/messages/${row.id}/retry-voice`, {}))));
    }
    finishOriginal(original);
    if (remoteMobile && !outgoing) {
      if (translated) {
        const playerNode = original.querySelector('.voice-player');
        if (playerNode) {
          translated.classList.add('voice-bubble');
          translated.prepend(playerNode);
        }
        appendMobileMeta(translated);
      } else {
        node.dataset.leftOnly = 'right';
      }
    }
    return node;
  }
  const showLeft = outgoing || row.left_text || !activeContact.ai_locked && ['translating','translate_error'].includes(row.state);
  const a = showLeft ? bubble(left, row.left_text.trim() ? row.left_text : (outgoing && row.files?.length ? t('Файл без подписи') :
    row.state === 'translating' ? t('Переводим…') : row.state === 'translate_error' ? t('Не удалось перевести') : '')) : null;
  if (row.state === 'translate_error' && !activeContact.ai_locked && !activeContact.closed && !inactiveGroup(activeContact)) a.append(button(t('Повторить перевод'),
    e => void execute(e.currentTarget, () => api(`/messages/${row.id}/retry-translation`, {}))));
  function attachments(piece) {
    if (row.files?.length) {
      const list = el('ul', null, 'message-files');
      for (const file of row.files) {
        const item = el('li');
        item.append(newTabLink(file.name, fileUrl(row.contact, file), 'attachment-link'));
        list.append(item);
      }
      piece.append(list);
      if (row.state === 'uncertain' && row.files.some(file => file.state)) {
        const sent = row.files.filter(file => acceptedMessage(file.state)).length;
        piece.append(el('small', t("Отправка подтверждена для {0} из {1} файлов. Остальные проверь в WhatsApp.", sent, row.files.length)));
      }
    }
    if (row.missing_files) piece.append(el('small', t("Не сохранено вложений: {0}. Оригинал можно проверить в канале.", row.missing_files)));
  }
  let original = a;
  if (row.right_text || row.mail_notice || ((row.files?.length || row.missing_files) && (!outgoing || !row.left_text.trim()))) {
    const b = bubble(right, row.right_text);
    original = b;
    if (row.subject) b.insertBefore(el('small', row.subject, 'mail-subject'), b.querySelector('p'));
    if (row.mail_notice === 'oversized') b.append(el('small', t('Письмо слишком большое. Открой оригинал в почте.')));
    if (row.mail_notice === 'unreadable') b.append(el('small', t('Не удалось прочитать письмо. Открой оригинал в почте.')));
    if (!outgoing && !activeContact.ai_locked && row.right_lang && row.right_lang !== row.left_lang && row.right_text.length > maxIncomingTranslationChars) {
      b.append(el('small', t('Оригинал сохранён целиком. Сообщение слишком длинное для перевода в SameReply.')));
    }
    attachments(b);
  } else if (a) attachments(a);
  finishOriginal(original);
  if (remoteMobile) {
    if (a && original !== a) {
      if (row.files?.length || row.missing_files) attachments(a);
      appendMobileMeta(a);
    } else if (!a && original) {
      node.dataset.leftOnly = 'right';
    }
  }
  return node;
}
function dayDivider(key, timestamp) {
  const divider = el('div', null, 'chat-day');
  const time = el('time', dayTitle(timestamp));
  time.dateTime = key;
  time.dataset.day = timestamp;
  divider.append(time);
  return divider;
}
function languagePair({ left_lang:left, right_lang:right }) {
  return langs[left] && langs[right] ? `${left}:${right}` : '';
}
function languageDivider(pair) {
  const divider = el('div', null, 'chat-day');
  divider.append(el('span', pair.split(':').map(languageName).join(' · '), 'chat-language-pair'));
  return divider;
}
function unreadDivider() {
  const divider = el('h2', t('Непрочитанные'), 'unread-divider');
  divider.tabIndex = -1;
  return divider;
}
function queueVisibleRead() {
  if (readFrame != null || !chat.open || !reading) return;
  readFrame = requestAnimationFrame(() => {
    readFrame = undefined;
    const current = reading;
    if (!current || current.pending || current.opening || !chat.open || document.hidden ||
        !document.hasFocus() || !chat.contains(document.activeElement)) return;
    const viewport = messages.getBoundingClientRect();
    const incoming = messages.querySelectorAll('[data-arrival][data-unread]');
    for (let i = incoming.length - 1; i >= 0; i--) {
      const row = incoming[i];
      const bounds = row.getBoundingClientRect();
      if (!bounds.height || Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top) < Math.min(24, bounds.height)) continue;
      current.pending = true;
      void api(`/chats/${current.contact}/read`, { message:row.dataset.id })
        .then(() => {
          current.pending = false;
          if (current === reading) {
            for (const unreadRow of incoming) {
              if (Number(unreadRow.dataset.arrival) <= Number(row.dataset.arrival)) unreadRow.removeAttribute('data-unread');
            }
            queueVisibleRead();
          }
        }).catch(() => { current.pending = false; });
      break;
    }
  });
}
messages.addEventListener('scroll', () => {
  queueVisibleRead();
  if (!reading || reading.opening || reading.loading || !chat.open) return;
  if (reading.older && messages.scrollTop < 80) void refreshChat(false,'before');
  else if (reading.newer && messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80)
    void refreshChat(false,'after');
}, { passive:true });
chat.addEventListener('focusin', queueVisibleRead);
window.addEventListener('focus', queueVisibleRead);
window.addEventListener('resize', queueVisibleRead);
document.addEventListener('visibilitychange', queueVisibleRead);
function clearComposition(state) {
  clearTimeout(state.saveTimer);
  Object.assign(state, { text:'', dictatedFrom:undefined, whisperText:undefined, files:[], voice:false, reply:null, draft:null, preview:null, previewEdit:undefined, readyAt:null, previewDue:null,
    saveFailed:false, savedVersion:state.version });
  if (state === composition()) { textBox.value = ''; showComposeFiles(); }
}
async function saveComposition(state, opened, version, contact) {
  while (state.saving) {
    try { await state.saving; } catch { /* A newer edit can still be saved. */ }
  }
  if (!state.hydrated || state.version !== version || (!contact && state.pending === 'send')) return;
  if (state.savedVersion === version && (!contact || matchesComposeRoute(state.draft,contact,state.reply))) {
    if (!needsTranslationSave(state)) return state.draft;
    const { draft, previewEdit } = state;
    state.saving = api(`/drafts/${draft.id}/edit-translation`,{revision:draft.revision,text:previewEdit},undefined,previewEdit.length <= 10000)
      .then(row => {
        state.draft = {...row,files:draft.files};
        if (state.version === version) state.preview = state.draft;
        state.saveFailed = false;
        return state.draft;
      }).finally(() => { state.saving = null; });
    return state.saving;
  }
  const {text,files,reply,draft} = state;
  const keepalive = files.every(file => file.id);
  state.saving = (async () => {
    const attachments = await Promise.all(files.map(file => file.id ? {id:file.id} : readAttachment(file)));
    if (state.version !== version) return;
    const write = previous => {
      if (!text.trim() && !files.length) {
        return previous ? api(`/drafts/${previous.id}/delete`,{revision:previous.revision},undefined,true).then(() => null) : null;
      }
      return api(`/contacts/${opened}/draft`,{text,attachments,voice:state.voice,replyTo:reply?.id ?? null,
        previous:previous ? {id:previous.id,revision:previous.revision,rightText:state.previewEdit} : undefined},undefined,keepalive);
    };
    let saved;
    try { saved = await write(draft); }
    catch (error) {
      if (error.status !== 409 || !draft || state.version !== version) throw error;
      // A translation may have finished and advanced the revision while we were saving.
      const fresh = (await api(`/chats/${opened}`)).messages.find(row => row.id === draft.id);
      if (fresh?.state !== 'draft' || fresh.left_text !== draft.left_text || fresh.revision <= draft.revision) throw error;
      if (state.version !== version) return;
      saved = await write(fresh);
    }
    state.draft = saved;
    state.savedVersion = version;
    state.saveFailed = false;
    if (saved && files.some(file => !file.id)) {
      const stored = new Map(files.map((file,index) => [file,saved.files[index]]));
      state.files = state.files.map(file => stored.get(file) ?? file);
      if (active === opened) showComposeFiles();
    }
    return saved;
  })().finally(() => { state.saving = null; });
  return state.saving;
}
async function autosaveDraft(state, opened) {
  if (!state?.hydrated || state.savedVersion === state.version && !needsTranslationSave(state) || state.pending === 'send') return;
  clearTimeout(state.saveTimer);
  const version = state.version;
  try { await saveComposition(state,opened,version); }
  catch { if (state.version === version) state.saveFailed = true; }
  if (active === opened) showComposePreview();
}
async function flushDrafts() {
  if (workspaceRestoring) return false;
  const drafts = [...compositions].filter(([id]) => id !== active || !composingText && !composingTranslation);
  await Promise.all(drafts.map(([id,state]) => autosaveDraft(state,id)));
  return [...compositions.values()].every(state => state.version === state.savedVersion && !needsTranslationSave(state));
}
if (desktop) {
  window.saveSameReplyDrafts = flushDrafts;
  window.prepareSameReplyUpdate = () => websiteActions.canRestart() && !dictation && !composingText &&
    !composingTranslation && !$('send-delay').open && flushDrafts();
  window.setSameReplyRestoring = restoring => {
    workspaceRestoring = restoring;
    if (!restoring) void flushDrafts();
  };
}
document.addEventListener('visibilitychange', () => { if (document.hidden) flushDrafts(); });
window.addEventListener('pagehide',flushDrafts);
function restoreComposition(rows, listedFiles) {
  const state = composition();
  if (state.pending || state.saving) return;
  if (!state.hydrated) {
    state.hydrated = true;
    const draft = rows.findLast(row => row.state === 'draft');
    if (draft) {
      state.draft = draft;
      if (!state.version) {
        state.text = textBox.value = draft.left_text;
        state.files = draft.files || [];
        state.voice = draft.voice_state === 'audio';
        state.reply = rows.find(row => row.id === draft.reply_to) ?? null;
        if (draft.right_text || !draft.left_text.trim()) {
          state.preview = draft;
          state.readyAt = state.version;
        } else if (!activeContact.ai_locked && !draft.ai_locked) state.previewDue = Date.now() + previewIntervalMs;
        showComposeFiles();
      }
    }
  } else if (state.draft) {
    const row = rows.find(item => item.id === state.draft.id);
    if (row?.state === 'draft' && row.revision > state.draft.revision) {
      state.draft = row;
      state.readyAt = null;
      state.previewEdit = undefined;
    } else if (row?.state !== 'draft' && row?.state !== 'sending') {
      if (row && state.readyAt === state.version) clearComposition(state);
      else Object.assign(state, { draft:null, preview:null, previewEdit:undefined, readyAt:null });
    }
  }
  if (!listedFiles) return;
  const available = new Set([...listedFiles, ...(state.draft?.files || [])].map(file => file.id));
  const files = state.files.filter(file => !file.id || available.has(file.id));
  if (files.length !== state.files.length) {
    state.files = files;
    state.version++;
    showComposeFiles();
  }
}
async function refreshChat(forceScroll = false, direction = '') {
  if (!chat.open || !active || !reading) return;
  const version = ++chatVersion;
  const current = reading;
  const existing = current.rows || [];
  const query = new URLSearchParams();
  if (direction === 'before') query.set('before',existing[0].id);
  else if (direction === 'after') query.set('after',existing.at(-1).id);
  else if (!current.opening && current.newer && !forceScroll) query.set('from',current.pageStart);
  else if (!current.opening) query.set('tail','1');
  if (chatFiles.open) query.set('files','1');
  current.loading = true;
  try {
    const data = await api(`/chats/${active}` + (query.size ? '?'+query : ''));
    if (version !== chatVersion || !chat.open || current !== reading) return;
    const c = data.contact;
    const page = data.messages.filter(row => row.state !== 'draft');
    const drafts = data.messages.filter(row => row.state === 'draft');
    const updates = new Map(page.map(row => [row.id,row]));
    const anchor = direction === 'before' && [...messages.children].find(n => n.dataset.id === existing[0].id);
    const anchorY = anchor && anchor.getBoundingClientRect().top;
    const reset = !existing.length || (!direction && !existing.some(row=>updates.has(row.id)));
    if (reset) {
      current.rows = page;
      current.quotes = new Map();
    } else if (!direction && !data.newer && !data.older) {
      current.rows = page;
      current.older = false;
    } else if (direction === 'before') current.rows = [...page,...existing];
    else current.rows = [...existing.filter(row=>!updates.has(row.id)),...page];
    if (reset || direction === 'before') current.older = data.older;
    if (direction !== 'before') {
      current.newer = data.newer;
      current.pageStart = page[0]?.id;
    }
    for (const quote of data.replies) current.quotes.set(quote.id,quote);
    const rows = current.rows;
    activeContact = c;
    if (c.closed) cancelDictation();
    current.firstUnread ??= rows.find(row => row.direction === 'in' && !row.seen)?.id;
    restoreComposition([...current.quotes.values(),...rows,...drafts],data.files);
    showComposePreview();
    current.lazyFiles = !data.files;
    showFiles(c, data.files ?? []);
    $('files-count').textContent = data.fileCount;
    if (document.activeElement !== $('chat-name')) $('chat-name').value = c.name;
    const addresses = $('chat-number');
    addresses.replaceChildren(...contactEndpoints(c));
    if (c.closed) addresses.append(el('span', outcomes[c.closed]));
    updateLanes(c.lane);
    const multipleChannels = !!(c.number && c.email);
    const select = $('chat-channel');
    select.parentElement.hidden = !multipleChannels;
    if (multipleChannels) {
      const choices = [['',t("Авто · {0}", channels[c.channel])], ['whatsapp',channels.whatsapp], ['email',channels.email]];
      const signature = JSON.stringify(choices);
      if (select.dataset.signature !== signature) {
        select.replaceChildren(...choices.map(([value,label]) => new Option(label,value)));
        select.dataset.signature = signature;
      }
    }
    $('add-email').hidden = !!(c.email || c.closed || c.group_jid);
    $('add-whatsapp').hidden = !!(c.number || c.closed || c.group_jid);
    $('contact-merge').hidden = !!(c.closed || c.group_jid);
    $('move').hidden = inactiveGroup(c);
    $('move').title = t(c.group_jid ? 'Перенести группу в колонку' : 'Перенести контакт в колонку');
    $('move').setAttribute('aria-label',$('move').title);
    $('chat-delete').hidden = !!c.group_jid;
    $('group-off').hidden = !c.group_jid || inactiveGroup(c);
    $('chat-name').readOnly = remoteMobile || !!reviewDemo || !!c.closed || inactiveGroup(c);
    for (const id of ['move','left-lang','right-lang']) $(id).disabled = !!c.closed || inactiveGroup(c) || !!reviewDemo && (!reviewDemo.practice || id === 'move');
    updateReplyPanel(composition());
    composer.closest('.compose').hidden = !!c.closed || inactiveGroup(c);
    const automatic = $('right-lang').querySelector('option[value=""]');
    if (automatic) automatic.disabled = !!c.group_jid || !!reviewDemo?.practice;
    for (const [id, value] of [['left-lang',c.left_lang], ['right-lang',c.right_lang]]) {
      $(id).dataset.saved = $(id).value = value;
    }
    updateMobileLangBadges();
    updateMobileSideToggle();
    const follow = forceScroll || messages.scrollHeight - messages.scrollTop - messages.clientHeight < 55;
    const old = new Map([...messages.children].map(n => [n.dataset.id,n]));
    let position = messages.firstElementChild;
    function place(id, build, signature) {
      let node = old.get(id);
      old.delete(id);
      if (!node || node.dataset.signature !== signature) {
        const replacement = build(node);
        replacement.dataset.id = id;
        if (signature !== undefined) replacement.dataset.signature = signature;
        if (node) { if (position === node) position = replacement; node.replaceWith(replacement); }
        node = replacement;
      }
      if (node !== position) messages.insertBefore(node, position);
      position = node.nextElementSibling;
    }
    let lastDay, lastPair, hasExchange = false;
    const originals = new Map(rows.map(row => [row.id,row]));
    for (const row of rows) {
      if (row.state === 'draft') continue;
      const key = localDay(row.created);
      if (key !== lastDay) {
        place(`day:${key}`, () => dayDivider(key, row.created),getLanguage());
        lastDay = key;
      }
      const exchanged = row.direction === 'in' || acceptedMessage(row.state);
      hasExchange ||= exchanged;
      const pair = exchanged && !row.external && !row.voice_state && languagePair(row);
      if (pair && pair !== lastPair) {
        place(`language:${row.id}`, () => languageDivider(pair), `${getLanguage()}:${pair}`);
        lastPair = pair;
      }
      if (row.id === current.firstUnread) place('unread', unreadDivider,getLanguage());
      const reply = originals.get(row.reply_to) || current.quotes.get(row.reply_to);
      place(row.id, previous => messageRow(row, reply, previous), JSON.stringify([row,c.closed,c.group_since,c.ai_locked,getLanguage(),
        row.voice_state && [voiceReady,$('voice-install-status').dataset.state]]));
    }
    const currentPair = languagePair(c);
    if (hasExchange && currentPair && currentPair !== lastPair) {
      place('language:current', () => languageDivider(currentPair), `${getLanguage()}:${currentPair}`);
    }
    for (const node of old.values()) node.remove();
    chat.inert = !!composition()?.closing;
    const marker = current.opening && messages.querySelector('.unread-divider');
    if (marker) {
      messages.scrollTop += marker.getBoundingClientRect().top - messages.getBoundingClientRect().top;
      marker.focus({ preventScroll:true });
    } else if (anchor) messages.scrollTop += anchor.getBoundingClientRect().top - anchorY;
    else if (follow && !direction) messages.scrollTop = messages.scrollHeight;
    if (current.opening && !marker && !c.closed) textBox.focus({ preventScroll:true });
    const needsEarlier = current.opening && marker && current.older && messages.scrollTop < 80;
    current.opening = false;
    queueVisibleRead();
    schedulePreview();
    if (needsEarlier) void refreshChat(false,'before');
  } catch (error) {
    if (version !== chatVersion) return;
    if (chat.inert) {
      chat.close();
      showError(error, $('notice'));
    } else showError(error);
  } finally {
    if (version === chatVersion) current.loading = false;
  }
}
const composer = $('composer');
const draftArrow = $('create-draft');
async function runComposition(userAction,dictatedFrom) {
  const review = dictatedFrom !== undefined && !activeContact?.ai_locked;
  const fingerprint = translatorFingerprint;
  const state = composition();
  const canPreview = () => !composingText && (review || userAction || (!document.hidden && state?.previewDue &&
    state.previewDue <= Date.now() &&
    state.attemptedVersion !== state.version));
  if (!chat.open || !activeContact || activeContact.closed || inactiveGroup(activeContact) || state?.pending || state?.closing || state?.switchingAI || dictation || !hasComposeContent(state) || !canPreview()) return;
  const contact = activeContact;
  const direct = state.voice || directCompose(contact);
  if (needsReplyLanguage(state, activeContact)) {
    if (userAction) {
      const language = $('right-lang');
      language.focus();
      if (!language.disabled && navigator.userActivation.isActive) language.showPicker?.();
    }
    return;
  }
  if (direct && !userAction && !review) return;
  const opened = active;
  const { version, text, reply } = state;
  const sending = userAction && readyToSend(state);
  if (sending && (composingTranslation || !direct && state.previewEdit !== undefined && !state.previewEdit.trim())) return;
  if (!userAction && !review && readyToSend(state)) return;
  const usablePreview = () => !state.switchingAI && hasComposeContent(state) && fingerprint === translatorFingerprint &&
    (state.version === version || (!review && text.trim() && state.text.startsWith(text)));
  state.attemptedVersion = version;
  state.previewDue = null;
  clearTimeout(previewTimer);
  state.pending = sending ? 'send' : review ? 'review' : 'preview';
  $('chat-error').hidden = true;
  showComposePreview();
  try {
    if (sending) {
      const saved = await saveComposition(state,opened,version,contact);
      if (!saved || state.version !== version || !matchesComposeRoute(saved,contact,reply)) return;
      const sent = await sendDialog.send(saved, () => chat.open && active === opened && state.version === version &&
        matchesComposeRoute(saved,activeContact,state.reply));
      if (!sent) return;
      if (reviewDemo) reviewSent = true;
      clearComposition(state);
    } else {
      const saved = await saveComposition(state,opened,version,contact);
      if (!saved) return;
      let preview = saved;
      if ((!direct || review) && text.trim() && usablePreview() && !(saved.right_text && state.previewEdit === saved.right_text)) {
        const translated = await api(`/drafts/${saved.id}/translate`, { revision:saved.revision, fingerprint, dictatedFrom });
        if (review && usablePreview() && translated.left_text !== text) {
          state.whisperText = text;
          state.text = translated.left_text;
          if (active === opened) textBox.value = state.text;
        }
        preview = { ...translated, files:saved.files };
        if (state.draft?.id === saved.id && state.draft.revision < preview.revision) state.draft = preview;
      }
      if (!direct && usablePreview() && (preview.right_text || (!text.trim() && preview.files.length))) {
        state.preview = preview;
        state.previewEdit = undefined;
        state.previewProvider = fingerprint;
        if (state.version === version && state.draft?.revision === preview.revision) state.readyAt = version;
      }
    }
  } catch (error) {
    if (active === opened && state.version === version && !state.switchingAI && !(activeContact?.ai_locked && !sending)) showError(error);
  } finally {
    state.pending = null;
    if (active === opened) {
      showComposePreview();
      if (sending) await refreshChat(true);
      schedulePreview();
    }
  }
}
composer.onsubmit = e => {
  e.preventDefault();
  if (e.submitter === draftArrow) void runComposition(true);
};
document.addEventListener('visibilitychange', schedulePreview);
document.addEventListener('visibilitychange', updateVisibleTimes);
setInterval(updateVisibleTimes, 15_000);
textBox.onkeydown = translationBox.onkeydown = e => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229 || composingText || composingTranslation ||
      e.currentTarget === translationBox && translationBox.readOnly) return;
  e.preventDefault();
  if (!e.repeat && !draftArrow.disabled) composer.requestSubmit(draftArrow);
};
let arrowAtPress;
function rememberArrow() {
  const state = composition();
  arrowAtPress = { state, version:state?.version, ready:readyToSend(state) };
}
draftArrow.onpointerdown = rememberArrow;
draftArrow.onpointercancel = () => { arrowAtPress = undefined; };
draftArrow.onclick = e => {
  const state = composition();
  if (readyToSend(state) && (e.detail > 1 || (arrowAtPress &&
    (!arrowAtPress.ready || arrowAtPress.state !== state || arrowAtPress.version !== state.version)))) e.preventDefault();
  arrowAtPress = undefined;
};
draftArrow.onkeydown = e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  if (e.repeat) e.preventDefault();
  else rememberArrow();
};
const stream = new EventSource('/api/events');
const soundEnabled = $('sound-enabled'), soundVolume = $('sound-volume');
let audioOutput, lastChime = -Infinity, saveSound = Promise.resolve();
function renderSound() {
  soundVolume.disabled = !soundEnabled.checked;
  $('sound-percent').value = soundVolume.value + '%';
  $('sound-preview').disabled = soundVolume.disabled || !soundVolume.valueAsNumber;
}
soundVolume.oninput = renderSound;
soundVolume.onchange = soundEnabled.onchange = () => {
  renderSound();
  const sound = {enabled:soundEnabled.checked,volume:soundVolume.valueAsNumber};
  saveSound = saveSound.then(() => api('/sound',sound,undefined,true))
    .catch(error => showError(error,formError(settings)));
};
async function chime(preview = false) {
  if (!soundEnabled.checked || !soundVolume.valueAsNumber || dictation || micTrial) return;
  // Coalesce a burst of messages after reconnect into one quiet two-note chime.
  if (!preview && performance.now() - lastChime < 900) return;
  const requested = lastChime = performance.now();
  try {
    audioOutput ??= new AudioContext();
    if (audioOutput.state === 'suspended') await audioOutput.resume();
    if (!soundEnabled.checked || !soundVolume.valueAsNumber || dictation || micTrial ||
        requested !== lastChime || performance.now() - requested > 1000) return;
    const start = audioOutput.currentTime;
    for (const [frequency,offset] of [[660,0],[880,0.09]]) {
      const tone = audioOutput.createOscillator(), gain = audioOutput.createGain();
      const at = start + offset;
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0,at);
      gain.gain.linearRampToValueAtTime(0.0016 * soundVolume.valueAsNumber,at+0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001,at+0.28);
      tone.connect(gain).connect(audioOutput.destination);
      tone.start(at);
      tone.stop(at+0.29);
    }
  } catch {
    if (preview) showError(new Error(t('Не удалось воспроизвести звук.')),formError(settings));
  }
}
$('sound-preview').onclick = () => void chime(true);
stream.addEventListener('incoming',() => void chime());
const interfaceSelect = $('interface-language');
const welcomeLanguage = $('welcome-language');
welcomeLanguage.replaceChildren(...[...interfaceSelect.options].map(option => option.cloneNode(true)));
let localeVersion = 0;
function applyInterface(locale) {
  if (!isInterfaceLanguage(locale)) return;
  const changed = getLanguage() !== locale;
  setLanguage(locale);
  try { localStorage.setItem('dialog.interface-language',locale); } catch { /* SQLite keeps the preference. */ }
  interfaceSelect.value = welcomeLanguage.value = locale;
  if (!changed) return;
  updateStaticText();
  plusStatus.render();
  if (settings.open) {
    void picker.refresh();
    const phase = micTest.dataset.phase || 'idle';
    const prompt = {idle:trialHint(),requesting:t('Открываем микрофон…'),
      recording:t('Скажи пару слов и заверши проверку.'),recognizing:t('Распознаём…')};
    trialState(phase,prompt[phase] ?? micResult.textContent);
  }
  updateConsent();
  helpGuide.refreshLanguage();
  if (tourActive) presentTour();
  if (!$('openai-tour-hint').hidden) $('openai-tour-hint').textContent = setupHint(aiStep);
  updateLanguageOptions();
  for (const choice of emojiPicker.querySelectorAll('[data-label]')) {
    choice.title = t(choice.dataset.label);
    choice.setAttribute('aria-label',choice.title);
  }
  setLanguageForm(savedLanguagePreferences);
  delete $('files-list').dataset.signature;
  showComposeFiles();
  showComposePreview();
  updateView();
  updateVisibleTimes();
  updateMobileSideToggle();
  if (desktop?.phonePairingStatus) renderPhonePairing();
  if (desktop?.loginItemGet) renderLoginItem();
  void refreshBoard();
  void refreshChat();
  void refreshStatus();
}
interfaceSelect.value = welcomeLanguage.value = getLanguage();
function changeInterface(e) {
  const control = e.currentTarget;
  const desired = control.value;
  const version = ++localeVersion;
  void execute(control, async () => {
    try {
      const { locale } = await api('/interface',{ locale:desired });
      if (version === localeVersion) applyInterface(locale);
    } catch (error) { if (version === localeVersion) control.value = getLanguage(); throw error; }
  }, formError(welcomeGuide.open ? welcomeGuide : settings));
}
interfaceSelect.onchange = welcomeLanguage.onchange = changeInterface;
void api('/interface').then(async ({ locale,sound }) => {
  if (sound && !reviewDemo) {
    soundEnabled.checked = sound.enabled;
    soundVolume.value = sound.volume;
    renderSound();
    $('sound-settings').hidden = false;
  }
  if (!localeVersion) applyInterface(locale);
  if (!desktop) return;
  const guide = await api('/guide');
  tourStep = guide.tour;
  helpGuide.load(guide.progress);
  if (guide.state === 'welcome' && !document.querySelector('dialog[open]')) welcomeGuide.showModal();
}).catch(showError);
let refreshTimer;
stream.onmessage = () => {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { void refreshBoard(); void refreshChat(); void refreshStatus(); }, 60);
};
void refreshBoard();
void refreshStatus();

