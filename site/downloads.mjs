const labels = {
  ru:['Скачать бесплатно','Скачать','Mac и Windows','Без цифровой подписи. Windows может показать предупреждение.','Продажи пока закрыты. Ключ или промокод можно ввести в настройках.'],
  en:['Download free','Download','Mac and Windows','Unsigned installer. Windows may show a warning.','Sales are not open yet. You can enter a key or promo code in Settings.'],
  es:['Descargar gratis','Descargar','Mac y Windows','Instalador sin firma digital. Windows puede mostrar una advertencia.','La venta aún no está abierta. Podés ingresar tu clave o código promocional en Ajustes.'],
  pt:['Baixar grátis','Baixar','Mac e Windows','Instalador sem assinatura digital. O Windows pode exibir um aviso.','As vendas ainda não começaram. Insira sua chave ou código promocional nas configurações.'],
  fr:['Télécharger gratuitement','Télécharger','Mac et Windows','Fichier non signé. Windows peut afficher un avertissement.','Les ventes ne sont pas encore ouvertes. Vous pouvez saisir une clé ou un code promo dans les paramètres.'],
};
const pricing = {
  ru: {
    menu:'Бесплатная версия и Plus', question:'Сколько ждать после 15-го сообщения за день?', wait:'10 секунд',
    benefits:'Отправляйте сообщения без паузы, обновляйте SameReply и пишите разработчику прямо из приложения.',
    price:'От $5 за одну установку. Один раз, без подписки.',
  },
  en: {
    menu:'Free and Plus', question:'How long is the wait after 15 messages in a day?', wait:'10 seconds',
    benefits:'Send messages without waiting, update SameReply and contact the developer directly from the app.',
    price:'From $5 for one installation. One payment, no subscription.',
  },
  es: {
    menu:'Versión gratuita y Plus', question:'¿Cuánto hay que esperar después de 15 mensajes en un día?', wait:'10 segundos',
    benefits:'Enviá mensajes sin espera, actualizá SameReply y escribile al desarrollador desde la aplicación.',
    price:'Desde US$5 por una instalación. Un solo pago, sin suscripción.',
  },
  pt: {
    menu:'Versão gratuita e Plus', question:'Quanto tempo é preciso esperar após 15 mensagens no dia?', wait:'10 segundos',
    benefits:'Envie mensagens sem espera, atualize o SameReply e fale com o desenvolvedor pelo próprio aplicativo.',
    price:'A partir de US$ 5 por instalação. Pagamento único, sem assinatura.',
  },
  fr: {
    menu:'Version gratuite et Plus', question:'Combien de temps faut-il attendre après 15 messages dans la journée ?', wait:'10 secondes',
    benefits:'Envoyez vos messages sans attendre, mettez à jour SameReply et contactez le développeur depuis l’application.',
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
.directVersion p{max-width:58ch;margin:6px auto}
.directVersion p:last-of-type{color:var(--m);font-weight:600}
#CTA .downloads-note,.directVersion .sale-note{display:block;color:#b7cbda;font-size:14px;line-height:1.45;max-width:38ch;margin:14px auto 0}
header .download{padding:9px 14px;font-size:14px;white-space:nowrap}
@media(max-width:1100px){header .download{display:none}}
</style>`;

// The live homepage includes extra copy and animation. Enhance it without replacing its assets.
export function downloadPage(html,lang,env) {
  const copy = pricing[lang] || pricing.en;
  const [free,download,platforms,warning,closed] = labels[lang] || labels.en;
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
  const winLink = button('EXE','/updates/win-x64/'+win.version+'.exe');
  return html.replace(/Mac(?=\s*:)/g,platforms)
    .replace('</head>',style+'</head>')
    .replace(/(<button data-dest="CTA">)[^<]+/, '$1'+free)
    .replace('</select></header>',`</select><a class="download" href="#CTA">${free}</a></header>`)
    .replace(/<div class="mac">[\s\S]*?<div class="mockStatus"/,
      `<div class="mac"><h2>macOS</h2><p>Apple Silicon · ${mac.version}</p>${macLink}</div>`+
      `<div class="windows"><h2>Windows</h2><p>x64 · ${win.version}</p>${winLink}<small class="downloads-note">${warning}</small></div><div class="mockStatus"`);
}
