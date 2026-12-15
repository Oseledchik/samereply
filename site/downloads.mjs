const labels = {
  ru:['Скачать бесплатно','Скачать','Mac и Windows','Продажи пока закрыты. Ключ или промокод можно ввести в настройках.'],
  en:['Download free','Download','Mac and Windows','Sales are not open yet. You can enter a key or promo code in Settings.'],
  es:['Descargar gratis','Descargar','Mac y Windows','La venta aún no está abierta. Podés ingresar tu clave o código promocional en Ajustes.'],
  pt:['Baixar grátis','Baixar','Mac e Windows','As vendas ainda não começaram. Insira sua chave ou código promocional nas configurações.'],
  fr:['Télécharger gratuitement','Télécharger','Mac et Windows','Les ventes ne sont pas encore ouvertes. Vous pouvez saisir une clé ou un code promo dans les paramètres.'],
};
const storeSoon = { ru:'Скоро', en:'Coming soon', es:'Próximamente', pt:'Em breve', fr:'Bientôt' };
const pricing = {
  ru: {
    menu:'Бесплатная версия и Plus', question:'Сколько ждать после 15-го сообщения за день?', wait:'10 секунд',
    benefits:'Критические обновления доступны бесплатно. С Plus вы отправляете сообщения без паузы, получаете все обновления и можете обратиться в техподдержку прямо из приложения.',
    price:'От $5 за одну установку. Один раз, без подписки.',
  },
  en: {
    menu:'Free and Plus', question:'How long is the wait after 15 messages in a day?', wait:'10 seconds',
    benefits:'Get critical updates for free. With Plus, send without waiting, get all updates and request technical support in the app.',
    price:'From $5 for one installation. One payment, no subscription.',
  },
  es: {
    menu:'Versión gratuita y Plus', question:'¿Cuánto hay que esperar después de 15 mensajes en un día?', wait:'10 segundos',
    benefits:'Las actualizaciones críticas son gratuitas. Con Plus enviás sin espera, recibís todas las actualizaciones y podés pedir soporte técnico desde la app.',
    price:'Desde US$5 por una instalación. Un solo pago, sin suscripción.',
  },
  pt: {
    menu:'Versão gratuita e Plus', question:'Quanto tempo é preciso esperar após 15 mensagens no dia?', wait:'10 segundos',
    benefits:'Receba atualizações críticas gratuitamente. Com o Plus, envie sem espera, receba todas as atualizações e solicite suporte técnico no aplicativo.',
    price:'A partir de US$ 5 por instalação. Pagamento único, sem assinatura.',
  },
  fr: {
    menu:'Version gratuite et Plus', question:'Combien de temps faut-il attendre après 15 messages dans la journée ?', wait:'10 secondes',
    benefits:'Les mises à jour critiques sont gratuites. Avec Plus, envoyez sans attendre, recevez toutes les mises à jour et demandez une assistance technique dans l’application.',
    price:'À partir de 5 $ US pour une installation. Paiement unique, sans abonnement.',
  },
};
const version = /^\d{1,8}\.\d{1,8}\.\d{1,8}$/;
const style = `<style>
#CTA{scroll-margin-top:110px}
#CTA .download,header .download{display:inline-flex;align-items:center;justify-content:center;gap:10px;border-radius:10px;padding:13px 21px;background:var(--m,#a5efcf);color:#10222d;font-size:16px;font-weight:700;text-decoration:none;line-height:1.3}
#CTA .download:hover,header .download:hover{background:#d1ffeb}
#CTA .download:focus-visible,header .download:focus-visible{outline:2px solid white;outline-offset:4px}
#CTA .download::before{content:"↓";font-size:20px;line-height:1}
#CTA.directCTA{align-items:start}
#CTA .store-soon:disabled{display:block;max-width:100%;margin:12px auto 0;padding:10px 16px;border:1px solid #51616e;border-radius:10px;background:#2b3945;color:#c0c9d0;font:inherit;font-size:14px;font-weight:600;line-height:1.35;opacity:1;cursor:default}
.directVersion p{max-width:58ch;margin:6px auto}
.directVersion p:last-of-type{color:var(--m);font-weight:600}
.directVersion .sale-note{display:block;color:#b7cbda;font-size:14px;line-height:1.45;max-width:38ch;margin:14px auto 0}
header .download{padding:9px 14px;font-size:14px;white-space:nowrap}
@media(max-width:1100px){header .download{display:none}}
</style>`;

// The live homepage includes extra copy and animation. Enhance it without replacing its assets.
export function downloadPage(html,lang,env) {
  const copy = pricing[lang] || pricing.en;
  const [free,download,platforms,closed] = labels[lang] || labels.en;
  const note = env.SALES_OPEN === true ? '' : `<small class="sale-note">${closed}</small>`;
  html = html.replace(/(<button data-dest="PRICE">)[^<]+/, '$1'+copy.menu)
    .replace(/(<div class="priceIntro"><h2>)[^<]+(<\/h2>\s*<div class="ten">)[^<]+/,
      (_,intro,ten)=>intro+copy.question+ten+copy.wait)
    .replace(/<div class="directVersion">[\s\S]*?<\/div>/, () =>
      `<div class="directVersion"><h2>SameReply Plus</h2><p>${copy.benefits}</p><p>${copy.price}</p>${note}</div>`);
  const mac = env.MAC_DOWNLOAD, win = env.WINDOWS_RELEASES?.[0];
  if (!version.test(mac?.version) || !version.test(win?.version)) return html;
  const button = (file,href) => `<a class="download" href="${href}" download>${download} ${file}</a>`;
  const macLink = button('DMG','/downloads/mac-arm64/'+mac.version+'.dmg');
  const store = `<button type="button" class="store-soon" disabled>Mac App Store · ${storeSoon[lang] || storeSoon.en}</button>`;
  const winLink = button('EXE','/updates/win-x64/'+win.version+'.exe');
  return html.replace(/Mac(?=\s*:)/g,platforms)
    .replace('</head>',style+'<script defer src="/funnel.js"></script></head>')
    .replace(/(<button data-dest="CTA">)[^<]+/, '$1'+free)
    .replace('</select></header>',`</select><a class="download" href="#CTA">${free}</a></header>`)
    .replace(/<div class="mac">[\s\S]*?<div class="mockStatus"/,
      `<div class="mac"><h2>macOS</h2><p>Apple Silicon · ${mac.version}</p>${macLink}${store}</div>`+
      `<div class="windows"><h2>Windows</h2><p>x64 · ${win.version}</p>${winLink}</div><div class="mockStatus"`);
}
