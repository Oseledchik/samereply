import { getLanguage, t } from './i18n.js';

const $ = id => document.getElementById(id);
export function websiteTools(api, desktopUpdate) {
  const notice = $('update-notice'), dialog = $('update-dialog'), install = $('update-install');
  const status = $('update-status'), notes = $('update-notes'), check = $('update-check');
  const settingsCheck = $('settings-update-check');
  const feedback = $('feedback-dialog'), form = $('feedback-form'), result = $('feedback-result');
  let started = false, pending = false, selected, sending = false, checked = false, apple = false;
  const openLicense = () => $('license-open').click();

  function announce(update) {
    selected = update;
    $('update-open').textContent = t(update.critical ? 'Важное обновление SameReply {0}' : 'Доступна SameReply {0}',update.version);
    notice.hidden = false;
  }
  function present(update) {
    notice.hidden = notes.hidden = install.hidden = true;
    if (update.status === 'license') {
      dialog.close();
      openLicense();
      return;
    }
    if (!dialog.open) dialog.showModal();
    if (update.status === 'available' || update.status === 'ready') {
      selected = update;
      status.textContent = t(update.critical ? 'Важное обновление SameReply {0}' : 'Доступна SameReply {0}',update.version);
      notes.textContent = update.notes?.[getLanguage()] || update.notes?.en || '';
      notes.hidden = !notes.textContent;
      install.hidden = false;
      return;
    }
    status.textContent = t(({
      current:'Установлена последняя версия.',
      checking:'Проверяем обновления…',
      downloading:'Скачиваем обновление…',
      blocked:'Обновление скачано. Завершите работу с открытыми формами и повторите запуск обновления.',
    })[update.status] || 'Не удалось обновить SameReply. Повторите попытку позже.');
    if (update.status === 'blocked') install.hidden = false;
  }
  $('update-open').onclick = () => present(selected);
  $('update-later').onclick = () => { notice.hidden = true; };
  settingsCheck.onclick = check.onclick = async () => {
    if (pending) return present({status:'downloading'});
    checked = true;
    settingsCheck.disabled = check.disabled = true;
    present({status:'checking'});
    const response = await desktopUpdate('check').catch(() => ({status:'error'}));
    settingsCheck.disabled = check.disabled = false;
    if (dialog.open) present(response);
  };
  install.onclick = async () => {
    if (pending || !selected) return;
    pending = true;
    present({status:'downloading'});
    const response = await desktopUpdate('install',selected.version).catch(() => ({status:'error'}));
    pending = false;
    if (dialog.open) present(response ?? {status:'error'});
    else if (response?.status === 'blocked') announce(selected);
  };

  $('feedback-open').onclick = async () => {
    if (apple) {
      const lang = getLanguage();
      const prefix = lang === 'en' ? '' : '/' + lang;
      window.open('https://samereply.impria.app' + prefix + '/support?source=appstore','_blank','noopener,noreferrer');
      return;
    }
    const open = $('feedback-open');
    open.disabled = true;
    const access = await api('/license/access',{}).catch(() => null);
    open.disabled = false;
    if (!$('help-guide').open) return;
    if (!access?.owned) return openLicense();
    if (!sending) result.hidden = true;
    feedback.showModal();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (sending) return;
    const input = Object.fromEntries(new FormData(form));
    sending = true;
    result.hidden = true;
    for (const element of form.elements) element.disabled = true;
    const response = await api('/license/feedback',{...input,lang:getLanguage()}).catch(() => ({status:'error'}));
    for (const element of form.elements) element.disabled = false;
    sending = false;
    if (response.status === 'sent') form.reset();
    result.textContent = t(({
      sent:'Обращение отправлено. Ответ придёт на ваш e-mail.',
      invalid:'Проверьте адрес и текст обращения.',
      wait:'Слишком много обращений. Повторите через минуту.',
      license:'Для отправки нужна действующая лицензия.',
    })[response.status] || 'Не удалось подтвердить отправку. Текст сохранён в форме.');
    result.hidden = false;
  };
  return {
    canRestart:() => dialog.open && !sending && !form.elements.message.value,
    enable(website,storeAvailable) {
      apple = !!storeAvailable;
      $('feedback-open').hidden = !website && !apple;
      settingsCheck.hidden = check.hidden = !website || !desktopUpdate;
      if (!website || !desktopUpdate || started) return;
      started = true;
      desktopUpdate('startup').then(update => {
        if (!checked && update.status === 'available') announce(update);
      }).catch(() => {});
    },
  };
}
