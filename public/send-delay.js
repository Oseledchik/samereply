import { t } from './i18n.js';

const $ = id => document.getElementById(id);
const accessMessage = result => {
  if (result.testFreeCode === true) return t('Задержка отключена. Тест Apple: бесплатный код подтверждён.');
  if (result.testFreeCode === false) return t('Задержка отключена. Тест Apple: бесплатный код не подтверждён.');
  return t('Задержка отключена.');
};
const storeMessage = result => result.owned ? accessMessage(result) : t(({
  pending:'Покупка ожидает подтверждения Apple.',
  restored:'Покупка не найдена.',
  redeemed:'Активация пока не подтверждена. Попробуйте восстановить покупку.',
  cancelled:'Покупка отменена.',
  unverified:'Apple не подтвердила покупку.',
  requires15:'Для ввода кода нужна macOS 15 или новее.',
  product:'',
})[result.status] ?? 'App Store недоступен. Попробуйте позже.');

export function createSendDialog(api) {
  const dialog = $('send-delay'), result = $('delay-result'), status = $('delay-store-status');
  const buy = $('delay-buy'), redeem = $('delay-redeem'), restore = $('delay-restore');
  const close = $('delay-close'), cancelButton = $('delay-cancel');
  const progress = $('delay-progress'), count = $('delay-count');
  const title = $('delay-title'), productName = title.textContent;
  let current;

  function cancel() {
    const state = current;
    if (!state || state.dispatching) return;
    current = null;
    clearTimeout(state.timer);
    if (state.ticket) {
      void api('/store/cancel',{ticket:state.ticket},undefined,true).catch(() => {});
      state.resolve(null);
    }
    dialog.close();
  }
  close.onclick = cancelButton.onclick = cancel;
  dialog.oncancel = event => { event.preventDefault(); cancel(); };
  dialog.onclose = () => { if (!dialog.open) cancel(); };
  window.addEventListener('pagehide',cancel);
  document.addEventListener('visibilitychange',() => { if (document.hidden && current?.ticket) cancel(); });

  function renderStore(state,message) {
    if (current !== state || state.dispatching) return;
    title.textContent = state.owned ? productName : t('Нравится SameReply?');
    $('delay-offer').hidden = !!state.owned;
    buy.textContent = state.price ? t('Поддержать разработчика за {0}',state.price) : t('Поддержать разработчика');
    buy.disabled = state.busy || !state.price;
    redeem.disabled = restore.disabled = state.busy;
    status.textContent = message;
    status.hidden = !message;
  }
  async function shop(state,operation) {
    if (!state || state.dispatching || state.busy || state.owned) return;
    const load = operation === 'product';
    if (!load) {
      state.busy = true;
      clearTimeout(state.timer);
      if (state.ticket) count.textContent = t('Отправка на паузе');
      renderStore(state,t('Ожидаем ответ App Store…'));
    }
    let reply;
    try { reply = await api('/store/'+operation,{ticket:state.ticket}); }
    catch {
      if (state !== current) return;
      if (!load && state.ticket) { cancel(); return; }
      reply = { status:'unavailable' };
    }
    if (state !== current || state.dispatching) return;
    if (reply.price) state.price = reply.price;
    if (load && (state.busy || state.owned)) return;
    state.owned = reply.owned === true;
    state.busy = false;
    renderStore(state,storeMessage(reply));
    if (!load && state.ticket) countdown(state,reply.remaining);
  }
  buy.onclick = () => shop(current,'buy');
  redeem.onclick = () => shop(current,'redeem');
  restore.onclick = () => shop(current,'restore');

  function show(state) {
    current = state;
    $('delay-footer').hidden = !state.ticket;
    $('delay-terms').hidden = !!state.ticket;
    result.hidden = true;
    close.disabled = false;
    renderStore(state,'');
    dialog.showModal();
    if (state.ticket) cancelButton.focus();
    void shop(state,'product');
  }
  $('store-open').onclick = () => show({});

  function countdown(state,ms) {
    if (!Number.isFinite(ms) || ms < 0) return cancel();
    const end = performance.now()+ms;
    function tick() {
      if (state !== current || state.busy || state.dispatching) return;
      if (document.hidden || !dialog.open || !state.valid()) return cancel();
      const left = Math.ceil(end-performance.now());
      if (left <= 0) { void dispatch(state); return; }
      const seconds = Math.ceil(left/1000);
      count.textContent = seconds === 1 ? t('Ваше сообщение отправится через 1 секунду')
        : seconds <= 4 ? t('Ваше сообщение отправится через {0} секунды',seconds)
        : t('Ваше сообщение отправится через {0} секунд',seconds);
      progress.value = left;
      state.timer = setTimeout(tick,Math.min(100,left));
    }
    tick();
  }
  function displayResult(label,kind) {
    title.textContent = productName;
    $('delay-footer').hidden = $('delay-offer').hidden = status.hidden = true;
    result.hidden = false;
    result.dataset.state = kind;
    result.textContent = t(label);
  }
  async function dispatch(state) {
    state.dispatching = close.disabled = true;
    displayResult('Отправляем…','sending');
    try {
      const row = await state.attempt(state.ticket);
      if (row.delay) {
        // The server clock is authoritative even if the renderer woke early.
        state.dispatching = close.disabled = false;
        $('delay-footer').hidden = false;
        result.hidden = true;
        renderStore(state,'');
        return countdown(state,row.delay.remaining);
      }
      state.ticket = undefined;
      const ok = ['sent','delivered','read'].includes(row.state);
      displayResult(ok ? 'Отправлено' : row.state === 'failed' ? 'Не удалось отправить' : 'Отправка не подтверждена',
        ok ? 'sent' : 'failed');
      state.resolve(row);
      if (ok) state.timer = setTimeout(cancel,1800);
    } catch (error) {
      state.ticket = undefined;
      displayResult(error.status ? 'Не удалось отправить' : 'Отправка не подтверждена','failed');
      state.reject(error);
    } finally {
      state.dispatching = close.disabled = false;
    }
  }
  async function send(saved,valid) {
    const attempt = ticket => api(`/drafts/${saved.id}/send`,{revision:saved.revision,checkRoute:true,ticket});
    const row = await attempt();
    if (!row.delay) return row;
    const { ticket,remaining } = row.delay;
    return new Promise((resolve,reject) => {
      const state = { ticket,valid,attempt,resolve,reject };
      show(state);
      countdown(state,remaining);
    });
  }
  return {send,cancel};
}
