import { getLanguage, getLocale, t } from './i18n.js';

const $ = id => document.getElementById(id);
const accessMessage = result => {
  if (result.testFreeCode === true) return t('Задержка отключена. Тест Apple: бесплатный код подтверждён.');
  if (result.testFreeCode === false) return t('Задержка отключена. Тест Apple: бесплатный код не подтверждён.');
  return t('Подписка SameReply Plus активна.');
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
  const choose = $('license-choose'), checkout = $('license-checkout');
  const card = $('license-card'), check = $('license-check'), resume = $('license-resume');
  let current, website = false, listening = false, pendingCard = false;
  const desktop = window.dialogDesktop;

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
    clearTimeout(state.poll);
    clearTimeout(state.expiryTimer);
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
    title.textContent = state.website && state.ticket ? t('Не хотите ждать?') : productName;
    $('delay-offer').hidden = !!state.owned;
    const paid = state.website && !state.ticket && !state.busy;
    $('license-owned').hidden = !paid || !(state.subscription || state.lapsed);
    $('license-show-key').hidden = !state.subscription;
    $('license-manage').textContent = t(state.prepaid ? 'Продлить на месяц' : 'Управлять подпиской');
    $('delay-apple-actions').hidden = state.website;
    $('delay-apple-copy').hidden = state.website;
    $('delay-detail').hidden = state.website;
    $('delay-apple-legal').hidden = state.website;
    $('delay-apple-privacy').href = 'https://samereply.impria.app/'+(getLanguage()==='en' ? '' : getLanguage()+'/')+'privacy';
    $('delay-apple-manage').hidden = state.website || !state.owned;
    const available = state.website && !state.owned && !state.blocked;
    const choosing = available && !state.entering;
    const canBuy = choosing && !state.cardPending && (state.enabled || state.card);
    $('license-intro').hidden = !canBuy || !!state.options;
    $('license-summary').hidden = !choosing || !!state.options;
    $('license-help').hidden = !state.website || !!state.ticket || !!state.options;
    $('license-help').href = 'https://samereply.impria.app/'+(getLanguage()==='en' ? '' : getLanguage()+'/')+'support';
    $('license-options').hidden = !canBuy || !state.options;
    $('license-card-note').hidden = card.hidden = !state.card;
    $('license-telegram-note').hidden = checkout.hidden = !state.enabled;
    checkout.classList.toggle('primary',!state.card);
    card.disabled = checkout.disabled = choose.disabled = !!state.busy || !canBuy;
    $('license-pending').hidden = !choosing || !state.cardPending;
    resume.hidden = !state.card || !state.resumable;
    check.disabled = resume.disabled = !!state.busy;
    store.hidden = !choosing || !state.store;
    store.disabled = !!state.busy;
    form.hidden = !available || !!state.ticket || !!state.options || (state.cardPending && !state.entering);
    enter.hidden = !choosing || !form.hidden;
    enter.disabled = !!state.busy;
    delivery.hidden = !available || !state.delivery || !!state.cardPending || (state.card && !state.enabled && !state.entering);
    delivery.textContent = t(state.card ? 'Оплатили через Tribute? Открыть Telegram' : 'Уже оплатили? Активировать через Telegram');
    delivery.classList.toggle('primary',!!state.entering);
    delivery.disabled = !!state.busy;
    form.querySelector('button').disabled = !!state.busy || !!state.loading;
    key.disabled = !!state.busy;
    buy.hidden = state.website;
    buy.textContent = state.price ? t('SameReply Plus за {0} в месяц',state.price) : t('Подписаться на SameReply Plus');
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
  function leaveCountdown(state) {
    // Do not send while the user is reviewing the purchase or leaving the app.
    if (state.ticket) {
      stopTicket(state);
      $('delay-footer').hidden = true;
      $('license-draft').hidden = false;
    }
  }
  function startActivation(state) {
    if (!state || state.busy || state.dispatching || state.owned) return;
    clearTimeout(state.poll);
    leaveCountdown(state);
    state.entering = true;
    state.options = false;
    renderStore(state,'');
    key.focus();
  }
  function showLicense(state,expiresAt) {
    if (state.subscription) {
      if (!state.prepaid) return renderStore(state,t('Подписка SameReply Plus активна.'));
      // The service adds three spare days to the paid month.
      return renderStore(state,t('SameReply Plus оплачен до {0}',new Date(expiresAt-3*86400000).toLocaleDateString(getLocale(),{day:'numeric',month:'long',year:'numeric'})));
    }
    if (!expiresAt) return renderStore(state,t('Бессрочная лицензия · Активирована'));
    const remaining = expiresAt-Date.now();
    if (remaining <= 0) {
      state.owned = state.entering = false;
      return websiteAction(state,'status');
    }
    const days = Math.ceil(remaining/86400000);
    const length = new Intl.NumberFormat(getLocale(),{style:'unit',unit:'day',unitDisplay:'long'}).format(days);
    renderStore(state,t('Пробная лицензия · Осталось: {0}',length));
    state.expiryTimer = setTimeout(() => showLicense(state,expiresAt),remaining-(days-1)*86400000);
  }
  async function websiteAction(state,operation,dollars) {
    if (!state || state !== current || state.dispatching || state.busy) return;
    clearTimeout(state.poll);
    if (operation === 'card' || operation === 'card-check') leaveCountdown(state);
    if (['buy','delivery','store'].includes(operation)) startActivation(state);
    const input = operation === 'activate' ? {key:key.value.trim()} : {dollars};
    const loading = operation === 'status';
    state.loading = loading;
    state.busy = !loading;
    renderStore(state,['activate','link'].includes(operation) ? t('Проверяем код…') :
      operation === 'card-check' ? t('Проверяем оплату…') : '');
    let reply;
    try {
      reply = operation === 'link' ? await desktop.claimLicenseLink() : await api('/license/'+operation,input);
    }
    catch { reply = {status:'unavailable'}; }
    pendingCard = reply.cardPending ?? pendingCard;
    if (current !== state || state.dispatching) return;
    state.loading = false;
    state.busy = false;
    state.enabled = reply.enabled ?? state.enabled;
    state.card = reply.card ?? state.card;
    state.cardPending = pendingCard;
    state.resumable = reply.status === 'cardOpen';
    if (state.cardPending) state.options = false;
    state.delivery = reply.delivery ?? state.delivery;
    state.store = reply.store ?? state.store;
    state.owned = reply.owned === true;
    state.subscription = reply.subscription === true;
    state.lapsed = reply.ended === 'lapsed';
    state.prepaid = reply.prepaid === true;
    state.blocked = ['storage','pending'].includes(reply.status);
    if (state.blocked || operation === 'store') state.entering = false;
    if (state.owned) {
      key.value = '';
      state.options = false;
      if (operation === 'key' && reply.key)
        return renderStore(state,t('Введите этот ключ на новом компьютере. На этом Plus отключится. Сохраните его и никому не передавайте: {0}',reply.key));
      return showLicense(state,reply.expiresAt);
    }
    const notice = loading && !state.blocked && !state.cardPending && reply.ended ? reply.ended : reply.status;
    const message = {
      cardOpen:'Завершите оплату в браузере и вернитесь в SameReply. Plus включится автоматически.',
      cardWaiting:'Dodo Payments обрабатывает платёж. Не платите повторно.',
      cardFailed:'Оплата не прошла или время для оплаты истекло.',
      cardUnknown:'Не удалось подтвердить оплату. Проверьте её позже. Не платите повторно.',
      unconfigured:'Покупка пока недоступна. Можно продолжать бесплатно.',
      checkout:'После оплаты откройте бота в том же аккаунте Telegram и нажмите «Активировать SameReply» на этом компьютере.',
      delivery:'В боте нажмите «Активировать SameReply». Если Telegram на телефоне, введите сюда ключ из сообщения.',
      stale:'Ссылка истекла или предназначена для другого компьютера. Откройте бота заново или введите ключ вручную. Не платите повторно.',
      used:'Этот ключ уже использован. Перенос и восстановление не предусмотрены.',
      storage:'Не удалось открыть данные активации. Проверьте доступ к связке ключей и перезапустите SameReply. Не платите повторно.',
      pending:'Не удалось подтвердить активацию. Откройте это окно ещё раз, чтобы повторить проверку. Не платите повторно.',
      invalid:'Ключ или промокод не подошёл. Проверьте код и попробуйте снова.',
      lapsed:'Подписка закончилась или платёж не прошёл. Пауза снова действует, телефон отключён. После продления Plus включится сам.',
      moved:'Подписка перенесена на другой компьютер.',
      expired:'Срок действия промокода истёк. Задержка снова действует.',
      revoked:'Промокод аннулирован. Задержка снова действует.',
      unavailable:'Не удалось проверить покупку. Попробуйте позже.',
      refunded:'Покупка возвращена. Задержка снова действует.',
    }[notice];
    renderStore(state,message ? t(message) : '');
    if (state.cardPending && !state.ticket && !state.entering && !state.blocked) {
      state.pollUntil ??= Date.now()+120000;
      if (Date.now() < state.pollUntil) state.poll = setTimeout(() => websiteAction(state,'card-check'),5000);
    }
    if (operation === 'buy' && !delivery.hidden) delivery.focus();
  }
  function incomingLink() {
    if (!website) return;
    if (current?.dispatching) { current.linkAfterSend = true; return; }
    if (current) {
      clearTimeout(current.expiryTimer);
      leaveCountdown(current);
    }
    show({link:true,entering:true});
  }
  for (const id of ['delay-apple-legal','delay-apple-manage']) $(id).addEventListener('click',() => {
    if (current) leaveCountdown(current);
  });
  $('license-manage').onclick = () => {
    if (current) current.away = true;
    void websiteAction(current,'manage');
  };
  $('license-show-key').onclick = () => websiteAction(current,'key');
  enter.onclick = () => startActivation(current);
  choose.onclick = () => {
    if (!current?.website || choose.disabled || current.dispatching || current.owned) return;
    leaveCountdown(current);
    current.options = true;
    checkout.textContent = current.card ? t('Оплатить через Tribute (Telegram) · $5 за месяц') : t('Перейти в Tribute · $5 за месяц');
    renderStore(current,'');
    (current.card ? card : checkout).focus();
  };
  card.onclick = resume.onclick = () => {
    if (!current?.website || !current.card || !(current.options || current.resumable)) return;
    current.pollUntil = undefined;
    void websiteAction(current,'card',5);
  };
  check.onclick = () => {
    if (!current?.cardPending) return;
    current.pollUntil = undefined;
    void websiteAction(current,'card-check');
  };
  window.addEventListener('focus',async () => {
    if (website && current?.away && !current.busy) {
      current.away = false;
      return void websiteAction(current,'status');
    }
    if (!website || !pendingCard) return;
    if (current) {
      if (current.cardPending && !current.ticket && !current.entering) check.onclick();
      return;
    }
    // Closing the license window while in the browser must not lose the purchase.
    const reply = await api('/license/card-check',{}).catch(() => null);
    if (!current && reply) pendingCard = reply.cardPending ?? pendingCard;
  });
  checkout.onclick = () => {
    if (current?.website && current.enabled && current.options && !current.ticket)
      void websiteAction(current,'buy',5);
  };
  delivery.onclick = () => websiteAction(current,'delivery');
  store.onclick = () => websiteAction(current,'store');
  form.onsubmit = event => {
    event.preventDefault();
    if (current?.website && !form.hidden && !current.loading && key.value.trim()) void websiteAction(current,'activate');
  };
  buy.onclick = () => shop(current,'buy');
  redeem.onclick = () => shop(current,'redeem');
  restore.onclick = () => shop(current,'restore');

  function show(state) {
    current = state;
    state.website = website;
    if (website) state.options = false;
    key.value = '';
    if (!state.link || !dialog.open) $('license-draft').hidden = true;
    $('delay-footer').hidden = !state.ticket;
    $('delay-terms').hidden = !!state.ticket;
    result.hidden = true;
    close.disabled = false;
    renderStore(state,'');
    if (!dialog.open) dialog.showModal();
    if (state.ticket) cancelButton.focus();
    if (state.website) void websiteAction(state,state.link ? 'link' : 'status');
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
    title.textContent = current.website ? 'SameReply' : productName;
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
      if (state.linkAfterSend) incomingLink();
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
  return {send,cancel,setWebsite(value) {
    website = !!value;
    if (website && !listening && desktop?.onLicenseLink) {
      listening = true;
      desktop.onLicenseLink(incomingLink);
    }
  }};
}
