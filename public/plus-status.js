import { getLocale, t } from './i18n.js';

const $ = id => document.getElementById(id);
const day = 86400000;

// What the logo and the About window say about Plus. The state is text, the button names an action.
export function createPlusStatus(api) {
  const button = $('about-license'), line = $('about-plus-status');
  let enabled = false, apple = false, access, version = 0, expiry;
  const date = at => new Date(at).toLocaleDateString(getLocale(),{day:'numeric',month:'long',year:'numeric'});

  function render() {
    // No answer, or an unreadable receipt, must not pass for the free version.
    if (!access || access.status === 'storage') return;
    const owned = access.owned === true;
    $('brand-plus').hidden = $('about-plus').hidden = !owned;
    let text, action;
    if (!owned) {
      text = t(access.ended === 'lapsed' ? 'Подписка закончилась' : 'Бесплатная версия');
      action = 'Подключить Plus';
    } else if (apple || access.subscription) {
      // The license service adds three spare days to the paid month; App Store gives the real date.
      const until = access.expiresAt && date(access.expiresAt-(apple ? 0 : 3*day));
      text = until ? t('Plus активен · оплачен до {0}',until) : t('Plus активен');
      action = access.prepaid ? 'Продлить на месяц' : 'Управление подпиской';
    } else if (access.expiresAt) {
      const days = Math.max(1,Math.ceil((access.expiresAt-Date.now())/day));
      text = t('Plus по промокоду · Осталось: {0}',
        new Intl.NumberFormat(getLocale(),{style:'unit',unit:'day',unitDisplay:'long'}).format(days));
    } else text = t('Plus активирован навсегда');
    line.textContent = text;
    line.hidden = false;
    // A promo code cannot be replaced by a purchase while it runs, so there is nothing to offer.
    button.hidden = !action;
    if (action) button.textContent = t(action);
  }
  async function refresh() {
    if (!enabled) return;
    const mine = ++version;
    const reply = await api('/license/access',{}).catch(() => null);
    if (!reply || mine !== version) return;
    access = reply;
    render();
    clearTimeout(expiry);
    expiry = setTimeout(refresh,600000);
  }
  $('about-open').addEventListener('click',() => void refresh());
  $('send-delay').addEventListener('close',() => void refresh());
  window.addEventListener('focus',() => void refresh());

  return {render,enable(website,store) {
    if (enabled || !(website || store)) return;
    enabled = true;
    apple = !website;
    button.hidden = false;
    void refresh();
  }};
}
