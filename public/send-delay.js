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
  const form = $('license-form'), key = $('license-key'), enter = $('license-enter');
  const delivery = $('license-delivery'), store = $('license-store');
  const prices = $('license-prices').querySelectorAll('button');
  let current, website = false;

  function stopTicket(state) {
    clearTimeout(state.timer);
    if (!state.ticket) return;
    void api('/store/cancel',{ticket:state.ticket},undefined,true).catch(() => {});
    state.ticket = undefined;
    state.resolve(null);
  }

  function cancel() {
    const state = current;
    if (!state || state.dispatching) return;
    current = null;
    stopTicket(state);
    key.value = '';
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
    $('delay-apple-actions').hidden = state.website;
    $('delay-apple-copy').hidden = state.website;
    $('delay-detail').hidden = state.website;
    const choosing = state.website && !state.entering && !state.owned && !state.blocked;
    $('license-options').hidden = !choosing || !state.enabled;
    for (const button of prices) button.disabled = !!state.busy;
    store.hidden = !choosing || !state.store;
    store.disabled = !!state.busy;
    form.hidden = !state.entering || state.owned;
    enter.hidden = !choosing;
    enter.disabled = !!state.busy;
    delivery.hidden = !state.website || !state.delivery || state.owned || state.blocked;
    delivery.disabled = !!state.busy;
    form.querySelector('button').disabled = !!state.busy || !!state.loading;
    key.disabled = !!state.busy;
    buy.hidden = state.website;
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
  function startActivation(state) {
    if (!state || state.busy || state.dispatching || state.owned) return;
    // The external checkout may stay open indefinitely. Never send while the user is away.
    if (state.ticket) {
      stopTicket(state);
      $('delay-footer').hidden = true;
      $('license-draft').hidden = false;
    }
    state.entering = true;
    renderStore(state,t('Вставьте ключ из Telegram. Активировать его можно только на этой установке.'));
    key.focus();
  }
  async function websiteAction(state,operation,dollars) {
    if (!state || state.dispatching || state.busy) return;
    if (['buy','delivery','store'].includes(operation)) startActivation(state);
    const input = operation === 'activate' ? {key:key.value.trim()} : {dollars};
    const loading = operation === 'status';
    state.loading = loading;
    state.busy = !loading;
    renderStore(state,operation === 'activate' ? t('Проверяем ключ…') : '');
    let reply;
    try { reply = await api('/license/'+operation,input); }
    catch { reply = {status:'unavailable'}; }
    if (current !== state || state.dispatching) return;
    state.loading = false;
    state.busy = false;
    state.enabled = reply.enabled ?? state.enabled;
    state.delivery = reply.delivery ?? state.delivery;
    state.store = reply.store ?? state.store;
    state.owned = reply.owned === true;
    state.blocked = ['storage','pending'].includes(reply.status);
    if (state.blocked || operation === 'store') state.entering = false;
    if (state.owned) key.value = '';
    const message = {
      unconfigured:'Покупка пока недоступна. Можно продолжать бесплатно.',
      checkout:'После оплаты нажмите «Получить ключ в Telegram» и вставьте ключ сюда.',
      delivery:'Вставьте ключ из Telegram. Активировать его можно только на этой установке.',
      used:'Этот ключ уже использован. Перенос и восстановление не предусмотрены.',
      storage:'Не удалось открыть данные активации. Проверьте доступ к связке ключей и перезапустите SameReply. Не платите повторно.',
      pending:'Не удалось подтвердить активацию. Откройте это окно ещё раз, чтобы повторить проверку. Не платите повторно.',
      invalid:'Ключ не подошёл. Проверьте, что это ключ SameReply.',
      unavailable:'Не удалось проверить покупку. Попробуйте позже.',
      refunded:'Покупка возвращена. Задержка снова действует.',
    }[reply.status];
    renderStore(state,state.owned ? accessMessage(reply) : message ? t(message) : '');
  }
  enter.onclick = () => startActivation(current);
  for (const button of prices) button.onclick = () => websiteAction(current,'buy',Number(button.dataset.usd));
  delivery.onclick = () => websiteAction(current,'delivery');
  store.onclick = () => websiteAction(current,'store');
  form.onsubmit = event => {
    event.preventDefault();
    if (current?.entering && key.value.trim()) void websiteAction(current,'activate');
  };
  buy.onclick = () => shop(current,'buy');
  redeem.onclick = () => shop(current,'redeem');
  restore.onclick = () => shop(current,'restore');

  function show(state) {
    current = state;
    state.website = website;
    key.value = '';
    $('license-draft').hidden = true;
    $('delay-footer').hidden = !state.ticket;
    $('delay-terms').hidden = !!state.ticket;
    result.hidden = true;
    close.disabled = false;
    renderStore(state,'');
    dialog.showModal();
    if (state.ticket) cancelButton.focus();
    if (state.website) void websiteAction(state,'status');
    else void shop(state,'product');
  }
  $('store-open').onclick = () => show({});
  $('license-open').onclick = () => show({});
  $('about-license').onclick = () => show({});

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
  return {send,cancel,setWebsite(value) { website = !!value; }};
}
