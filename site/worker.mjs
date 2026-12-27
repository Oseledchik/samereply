import { privacyPage } from './privacy.mjs';
import { termsPage, termsTitle } from './terms.mjs';
import { voicePage, voiceLink } from './voice.mjs';
import { desktopUpdate } from './updates.mjs';
import { downloadPage } from './downloads.mjs';

// The second one is what released apps use.
const hosts = ['samereply.com','samereply.impria.app'];
const pages = ['', 'support', 'privacy', 'terms', 'voice'];
const missing = {
  en:['Page not found','Go to the homepage'], ru:['Страница не найдена','Перейти на главную'], es:['Página no encontrada','Ir al inicio'],
  pt:['Página não encontrada','Ir para o início'], fr:['Page introuvable','Aller à l’accueil'],
};
const languages = { en: 'English', ru: 'Русский', es: 'Español', pt: 'Português', fr: 'Français' };
const appTopics = {question:'Question',suggestion:'Suggestion',bug:'Bug',complaint:'Complaint'};
const supportTopics = {general:'General',activation:'Activation',privacy:'Privacy'};
const copy = {
  en: {
    nav: ['Home', 'Support', 'Privacy'],
    source: 'Where did you install SameReply from?',
    web: 'Downloaded from the website', apple: 'Installed from the Mac App Store',
    cardHelp: 'Paid by card with Dodo Payments? Return to SameReply on the same computer. Plus activates automatically. In Settings → SameReply license, click Check payment if needed. If it still isn’t active, contact us below. Don’t pay again.',
    webHelp: 'Sign in to Tribute with Telegram, not email. After paying, open the bot with that account on your computer. Click Start, then Activate SameReply. If the button expires, reopen the bot. Don’t pay again. On a phone or using an older version? Enter the key on your computer:',
    activationPath: 'Settings → SameReply license → SameReply Plus · Key or promo code',
    activate: 'Paste your key and click Activate. A subscription works on one computer. To move it, enter the same key on the new computer: Plus turns off on the old one. A gift promo code works for one installation only.',
    key: 'Get your key in Telegram', payment: 'Payment help from Tribute',
    appleHelp: 'In the Mac App Store version, SameReply Plus is a monthly subscription through Apple: no 15-second wait before sending, SameReply on your phone and in-app support. You can cancel it in your Apple Account settings. To restore it, sign in to the App Store with the Apple Account you used for the purchase. Then open SameReply:',
    restorePath: 'Settings → Mac App Store → SameReply Plus → Restore purchase',
    billing: 'Apple billing support', billingPath: '/billing',
    contact: 'Contact the developer', free: 'You can write to Sergei Oseledchik without buying Plus.',
    topic: 'Topic', general: 'General question', activation: 'Purchase or activation', privacy: 'Privacy',
    status: 'Site in preparation',
    intro: 'SameReply for Mac. This page is being prepared.',
    note: 'Your email and message will be sent to the developer via Cloudflare so you can get a reply. Please leave out passwords, codes and private conversations.',
    address: 'Your email', message: 'Message', send: 'Send message',
    sent: 'Message sent to support.', invalid: 'Check your email and message.', wait: 'Too many attempts. Try again in a minute.', error: 'Sending failed. Please try again later.'
  },
  ru: {
    nav: ['Главная', 'Поддержка', 'Конфиденциальность'],
    source: 'Откуда вы установили SameReply?',
    web: 'Скачал с сайта', apple: 'Установил из Mac App Store',
    cardHelp: 'Оплатили картой через Dodo Payments? Вернитесь в SameReply на этом компьютере. Plus включится автоматически. Если этого не произошло, откройте «Настройки» → «Лицензия SameReply» → «Проверить оплату». Если это не помогло, напишите нам через форму ниже. Не платите повторно.',
    webHelp: 'Войдите в Tribute через Telegram, не через почту. После оплаты откройте бота на компьютере с того же аккаунта. Нажмите «Старт», затем «Активировать SameReply». Если ссылка истекла, откройте бота заново. Не платите повторно. Если Telegram на телефоне или у вас старая версия, введите ключ на компьютере:',
    activationPath: 'Настройки → Лицензия SameReply → SameReply Plus · Ключ или промокод',
    activate: 'Вставьте ключ и нажмите «Активировать». Подписка действует на одном компьютере. Чтобы перенести её, введите тот же ключ на новом компьютере: на прежнем Plus отключится. Подарочный промокод действует только на одну установку.',
    key: 'Получить ключ в Telegram', payment: 'Проблема с оплатой в Tribute',
    appleHelp: 'В версии из Mac App Store SameReply Plus — подписка на месяц через Apple: без паузы в 15 секунд перед отправкой, SameReply на телефоне и техподдержка в приложении. Отменить её можно в настройках аккаунта Apple. Чтобы восстановить покупку, войдите в App Store с тем же аккаунтом Apple, с которого её оплатили. Затем откройте в SameReply:',
    restorePath: 'Настройки → Mac App Store → SameReply Plus → Восстановить покупку',
    billing: 'Помощь Apple с оплатой', billingPath: '/ru-ru/billing',
    contact: 'Написать разработчику', free: 'Задать вопрос Сергею Оселедчику можно и без покупки Plus.',
    topic: 'Тема', general: 'Общий вопрос', activation: 'Покупка или активация', privacy: 'Конфиденциальность',
    status: 'Сайт в разработке',
    intro: 'SameReply для Mac. Готовим эту страницу.',
    note: 'Ваш e-mail и сообщение получит разработчик через Cloudflare, чтобы ответить вам. Не указывайте пароли, коды и личную переписку.',
    address: 'Ваш e-mail', message: 'Сообщение', send: 'Отправить',
    sent: 'Сообщение отправлено в поддержку.', invalid: 'Проверьте e-mail и сообщение.', wait: 'Слишком много попыток. Подождите минуту.', error: 'Не удалось отправить. Попробуйте позже.'
  },
  es: {
    nav: ['Inicio', 'Soporte', 'Privacidad'],
    source: '¿Desde dónde instalaste SameReply?',
    web: 'Lo descargué del sitio web', apple: 'Lo instalé desde la Mac App Store',
    cardHelp: '¿Pagaste con tarjeta por Dodo Payments? Volvé a SameReply en la misma computadora. Plus se activa automáticamente. Si no se activa, abrí Ajustes → Licencia de SameReply → Verificar pago. Si el problema sigue, escribinos con el formulario de abajo. No vuelvas a pagar.',
    webHelp: 'Iniciá sesión en Tribute con Telegram, no con tu correo. Después de pagar, abrí el bot en tu computadora con la misma cuenta. Hacé clic en «Iniciar» y luego en «Activar SameReply». Si el enlace venció, volvé a abrir el bot. No vuelvas a pagar. Si usás Telegram en el celular o tenés una versión anterior, ingresá la clave en tu computadora:',
    activationPath: 'Ajustes → Licencia de SameReply → SameReply Plus · Clave o código promocional',
    activate: 'Pegá la clave y hacé clic en «Activar». La suscripción funciona en una computadora. Para pasarla, ingresá la misma clave en la nueva: en la anterior Plus se desactiva. Un código promocional de regalo sirve para una sola instalación.',
    key: 'Obtener la clave en Telegram', payment: 'Ayuda con el pago en Tribute',
    appleHelp: 'En la versión de la Mac App Store, SameReply Plus es una suscripción mensual a través de Apple: sin la espera de 15 segundos antes de enviar, SameReply en tu celular y soporte en la aplicación. Podés cancelarla en los ajustes de tu cuenta de Apple. Para restaurarla, iniciá sesión en App Store con la misma cuenta de Apple que usaste para la compra. Después, abrí en SameReply:',
    restorePath: 'Ajustes → Mac App Store → SameReply Plus → Restaurar compra',
    billing: 'Ayuda de Apple con la facturación', billingPath: '/es-lamr/billing',
    contact: 'Escribile al desarrollador', free: 'Podés escribirle a Sergei Oseledchik sin comprar Plus.',
    topic: 'Tema', general: 'Consulta general', activation: 'Compra o activación', privacy: 'Privacidad',
    status: 'Sitio en preparación',
    intro: 'SameReply para Mac. Estamos preparando esta página.',
    note: 'El desarrollador recibirá tu correo y mensaje a través de Cloudflare para poder responderte. No incluyas contraseñas, códigos ni conversaciones privadas.',
    address: 'Tu correo electrónico', message: 'Mensaje', send: 'Enviar mensaje',
    sent: 'Mensaje enviado a soporte.', invalid: 'Revisa tu correo y tu mensaje.', wait: 'Demasiados intentos. Espera un minuto.', error: 'No se pudo enviar. Inténtalo más tarde.'
  },
  pt: {
    nav: ['Início', 'Suporte', 'Privacidade'],
    source: 'De onde você instalou o SameReply?',
    web: 'Baixei do site', apple: 'Instalei pela Mac App Store',
    cardHelp: 'Pagou com cartão pelo Dodo Payments? Volte ao SameReply no mesmo computador. O Plus é ativado automaticamente. Se necessário, abra Configurações → Licença do SameReply → Verificar pagamento. Se não funcionar, use o formulário abaixo. Não pague de novo.',
    webHelp: 'Entre no Tribute pelo Telegram, não por e-mail. Após pagar, abra o bot no computador com a mesma conta. Clique em “Iniciar” e depois em “Ativar SameReply”. Se o link expirou, abra o bot novamente. Não pague de novo. Se usa o Telegram no celular ou tem uma versão antiga, insira a chave no computador:',
    activationPath: 'Configurações → Licença do SameReply → SameReply Plus · Chave ou código promocional',
    activate: 'Cole a chave e clique em “Ativar”. A assinatura funciona em um computador. Para transferi-la, insira a mesma chave no novo: o Plus é desativado no anterior. Um código promocional de presente vale para uma única instalação.',
    key: 'Receber a chave pelo Telegram', payment: 'Ajuda com o pagamento no Tribute',
    appleHelp: 'Na versão da Mac App Store, o SameReply Plus é uma assinatura mensal pela Apple: sem a espera de 15 segundos antes do envio, SameReply no celular e suporte no aplicativo. Você pode cancelar nos ajustes da Conta Apple. Para restaurar a compra, entre na App Store com a mesma Conta Apple usada na compra. Depois, abra no SameReply:',
    restorePath: 'Configurações → Mac App Store → SameReply Plus → Restaurar compra',
    billing: 'Suporte da Apple para cobranças', billingPath: '/pt-br/billing',
    contact: 'Fale com o desenvolvedor', free: 'Você pode escrever para Sergei Oseledchik sem comprar o Plus.',
    topic: 'Assunto', general: 'Dúvida geral', activation: 'Compra ou ativação', privacy: 'Privacidade',
    status: 'Site em preparação',
    intro: 'SameReply para Mac. Estamos preparando esta página.',
    note: 'O desenvolvedor receberá seu e-mail e sua mensagem via Cloudflare para responder a você. Não inclua senhas, códigos ou conversas privadas.',
    address: 'Seu e-mail', message: 'Mensagem', send: 'Enviar mensagem',
    sent: 'Mensagem enviada ao suporte.', invalid: 'Confira o e-mail e a mensagem.', wait: 'Muitas tentativas. Aguarde um minuto.', error: 'Não foi possível enviar. Tente novamente mais tarde.'
  },
  fr: {
    nav: ['Accueil', 'Assistance', 'Confidentialité'],
    source: 'Comment avez-vous installé SameReply ?',
    web: 'Depuis le site web', apple: 'Depuis le Mac App Store',
    cardHelp: 'Vous avez payé par carte via Dodo Payments ? Revenez dans SameReply sur le même ordinateur. Plus s’active automatiquement. Sinon, ouvrez Paramètres → Licence SameReply → Vérifier le paiement. Si le problème persiste, écrivez-nous via le formulaire ci-dessous. Ne payez pas à nouveau.',
    webHelp: 'Connectez-vous à Tribute avec Telegram, pas par e-mail. Après le paiement, ouvrez le bot sur votre ordinateur avec le même compte. Cliquez sur « Démarrer », puis « Activer SameReply ». Si le lien a expiré, rouvrez le bot. Ne payez pas à nouveau. Sur téléphone ou avec une ancienne version, saisissez la clé sur votre ordinateur :',
    activationPath: 'Paramètres → Licence SameReply → SameReply Plus · Clé ou code promo',
    activate: 'Collez la clé et cliquez sur « Activer ». L’abonnement fonctionne sur un ordinateur. Pour le transférer, saisissez la même clé sur le nouveau : Plus se désactive sur l’ancien. Un code promo offert ne vaut que pour une seule installation.',
    key: 'Obtenir la clé sur Telegram', payment: 'Aide au paiement sur Tribute',
    appleHelp: 'Dans la version du Mac App Store, SameReply Plus est un abonnement mensuel via Apple : sans les 15 secondes d’attente avant l’envoi, SameReply sur votre téléphone et assistance dans l’application. Vous pouvez le résilier dans les réglages de votre compte Apple. Pour restaurer votre achat, connectez-vous à l’App Store avec le compte Apple utilisé pour l’achat. Puis ouvrez dans SameReply :',
    restorePath: 'Paramètres → Mac App Store → SameReply Plus → Restaurer l’achat',
    billing: 'Assistance Apple pour la facturation', billingPath: '/fr-fr/billing',
    contact: 'Contacter le développeur', free: 'Vous pouvez écrire à Sergei Oseledchik sans acheter Plus.',
    topic: 'Sujet', general: 'Question générale', activation: 'Achat ou activation', privacy: 'Confidentialité',
    status: 'Site en préparation',
    intro: 'SameReply pour Mac. Nous préparons cette page.',
    note: 'Votre adresse e-mail et votre message seront transmis au développeur via Cloudflare pour qu’il puisse vous répondre. N’incluez ni mots de passe, ni codes, ni conversations privées.',
    address: 'Votre e-mail', message: 'Message', send: 'Envoyer',
    sent: 'Message envoyé à l’assistance.', invalid: 'Vérifiez votre e-mail et votre message.', wait: 'Trop de tentatives. Réessayez dans une minute.', error: 'Échec de l’envoi. Réessayez plus tard.'
  }
};

const path = (lang, page, appStore = false) => '/' + [lang === 'en' ? '' : lang, page].filter(Boolean).join('/')
  + (page === 'support' && appStore ? '?source=appstore' : '');
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const active = selected => selected ? ' aria-current="page"' : '';

function render(lang, page, {notice = '', email = '', message = '', topic = 'general', appStore = false} = {}) {
  const t = copy[lang];
  const nav = pages.slice(0,3).map((p,i) => `<a href="${path(lang,p,appStore)}"${active(page === p)}>${t.nav[i]}</a>`).join('');
  const switcher = Object.entries(languages).map(([code,name]) =>
    `<a href="${path(code,page === 'missing' ? '' : page,appStore)}" lang="${code}" hreflang="${code}" title="${name}"${active(lang === code)}>${code.toUpperCase()}</a>`).join('');
  const policy = page === 'privacy' ? privacyPage(lang, path(lang,'support')) : null;
  const terms = page === 'terms' ? termsPage(lang, path(lang,'support')) : null;
  const lost = page === 'missing' ? missing[lang] : null;
  const voice = page === 'voice' ? voicePage(lang, path(lang,'')) : null;
  const pageName = policy?.title ?? terms?.title ?? voice?.title ?? lost?.[0] ?? t.nav[pages.indexOf(page)];
  const title = page ? pageName : 'SameReply';
  let body = policy?.body ?? terms?.body ?? voice?.body ?? (lost && `<p><a href="${path(lang,'')}">${lost[1]} →</a></p>`) ?? `<p>${t.intro}</p><a href="${path(lang,'support')}">${t.nav[1]} →</a>`;
  if (page === 'support') body = `
    <section class="support" aria-labelledby="source">
      <h2 id="source">${t.source}</h2>
      <nav class="source" aria-labelledby="source">
        <a href="${path(lang,'support')}"${active(!appStore)}>${t.web}</a>
        <a href="${path(lang,'support',true)}"${active(appStore)}>${t.apple}</a>
      </nav>
      ${appStore ? `
        <p>${t.appleHelp}</p>
        <p class="steps">${t.restorePath}</p>
        <a href="https://support.apple.com${t.billingPath}">${t.billing}</a>` : `
        <p>${t.cardHelp}</p>
        <p><b>Tribute</b> · ${t.webHelp}</p>
        <p class="steps">${t.activationPath}</p>
        <p>${t.activate}</p>
        <div class="support-links"><a href="https://t.me/SameReplyKeysBot?start=license">${t.key}</a>
          <a href="https://t.me/TributeSupportBot">${t.payment}</a></div>`}
    </section>
    <h2 id="contact">${t.contact}</h2>
    <p class="contact-note">${t.free} ${t.note}</p>
    ${notice ? `<strong role="status" class="${notice === 'sent' ? 'success' : 'error'}">${t[notice]}</strong>` : ''}
    <form method="post" action="${path(lang,'support',appStore)}" aria-labelledby="contact">
      <label>${t.topic}<select name="topic">${Object.keys(supportTopics).map(key =>
        `<option value="${key}"${topic===key?' selected':''}>${t[key]}</option>`).join('')}</select></label>
      <label>${t.address}<input type="email" name="email" autocomplete="email" maxlength="254" required value="${escape(email)}"></label>
      <label>${t.message}<textarea name="message" rows="5" maxlength="3000" required>${escape(message)}</textarea></label>
      <label hidden>Website<input name="website" tabindex="-1" autocomplete="off"></label>
      <button type="submit">${t.send}</button>
    </form>`;
  return `<!doctype html><html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${voice ? `<meta name="description" content="${voice.description}">` + Object.keys(languages).map(code => `<link rel="alternate" hreflang="${code}" href="https://samereply.com${path(code,page)}">`).join('') + '<script defer src="/funnel.js"></script>' : ''}
${['privacy','terms','voice'].includes(page) ? `<link rel="canonical" href="https://samereply.com${path(lang,page)}">` : '<meta name="robots" content="noindex,nofollow">'}<title>${pageName} · SameReply</title>
<style>
:root{color-scheme:dark;--mint:#a6e6cd;--line:#354959}
*{box-sizing:border-box}
body{margin:0 auto;padding:0 5vw;width:min(100%,68rem);background:radial-gradient(ellipse at 25% 0%,#132d38,transparent 40rem),#0b121e;color:#eff7fc;font:16px/1.5 'Avenir Next','Helvetica Neue',sans-serif;min-height:100vh}
header,nav,footer{display:flex;align-items:center;flex-wrap:wrap;gap:1rem}
header,footer{justify-content:space-between;padding:1.25rem 0}
header{border-bottom:1px solid var(--line)}footer{border-top:1px solid var(--line);color:#adc3cf;font-size:.9rem}
a{color:var(--mint);text-underline-offset:.38rem}
nav a,.logo{text-decoration:none;color:#c3d6e0}
nav a[aria-current],a:hover{text-decoration:underline;color:var(--mint)}
.logo{font-size:1.4rem;font-weight:800;letter-spacing:-.05em;color:var(--mint)}.logo span{color:#85ced1}
main{padding:clamp(2rem,7vw,6rem) 0;max-width:38rem}
small{color:var(--mint)}h1{font-size:clamp(1.75rem,5vw,3.4rem);letter-spacing:-.04em;line-height:1.12;margin:.45em 0;overflow-wrap:anywhere}
p{color:#c3d6e0;margin:1rem 0 1.6rem}
form{display:grid;gap:1rem;margin:1.2rem 0 0}
input,textarea,select,button{font:inherit;border-radius:.55rem;padding:.64rem .85rem}
input,textarea,select{display:block;margin-top:.35rem;width:100%;background:#0f1d2c;color:inherit;border:1px solid var(--line);resize:vertical}
button{background:var(--mint);color:#0b1824;border:0;font-weight:700;justify-self:start;cursor:pointer}
button:hover{background:#c5f5df}:focus-visible{outline:2px solid #85ced1;outline-offset:4px}
.success{color:var(--mint)}.error{color:#ffbbac}
.support-page{padding-block:clamp(1.4rem,4vw,3rem);max-width:43rem;margin:auto}
.support-page h1{margin-top:0}
.support-page h2{font-size:1.2rem;line-height:1.35;margin:0 0 .8rem}
.support{padding-bottom:1.6rem;margin-bottom:1.6rem;border-bottom:1px solid var(--line)}
.support p,.contact-note{margin:.95rem 0}
.support-links{display:flex;flex-wrap:wrap;gap:.8rem 1.5rem}
.support .source{display:grid;grid-template-columns:1fr 1fr;align-items:stretch;gap:.25rem;padding:.25rem;background:#0b1521;border:1px solid var(--line);border-radius:.8rem}
.source a{display:grid;place-items:center;text-align:center;line-height:1.35;padding:.7rem .45rem;border-radius:.55rem;font-weight:600}
.source a[aria-current]{background:var(--mint);color:#0b1824;text-decoration:none}
.support .steps{padding:.7rem 1rem;border-left:3px solid var(--mint);background:#102431;color:#eff7fc;font-weight:600}
@media(max-width:32rem){.support .source{grid-template-columns:1fr}.source a{font-size:1rem}}
@media(max-width:42rem){nav{gap:.8rem;font-size:.89rem}header nav{width:100%}}
${policy?.style ?? ''}${voice?.style ?? ''}</style></head><body>
<header><a class="logo" href="${path(lang,'')}">${policy?.logo ?? ''}Same<span>Reply</span></a><nav>${nav}</nav>${policy ? `<nav aria-label="Language">${switcher}</nav>` : ''}</header>
<main${page === 'support' ? ' class="support-page"' : ''}>${page === 'support' || lost || voice ? '' : `<small>${policy?.date ?? terms?.date ?? t.status}</small>`}<h1>${title}</h1>${body}</main>
<footer><span>© Sergei Oseledchik · <a href="${path(lang,'terms')}">${termsTitle(lang)}</a> · <a href="${path(lang,'voice')}">${voiceLink(lang)}</a></span><nav aria-label="Language">${switcher}</nav></footer>
</body></html>`;
}

const headers = {
  'Content-Type':'text/html; charset=utf-8',
  'Cache-Control':'no-store',
  'X-Robots-Tag':'noindex, nofollow',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
};

const immutable = /^\/assets\/[\w-]+\.[0-9a-f]{12}\.(?:css|js|svg|woff2|avif|webp|png)$/;
const homeHeaders = {
  ...headers,
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
};

async function homeFile(request, env, filename, lang) {
  const isPage = !!lang;
  const file = await env.ASSETS.fetch(new Request(new URL(filename, request.url), {method:request.method}));
  if (file.status !== 200) return new Response(null, {status:isPage ? 503 : 404, headers});
  const metadata = new Headers(homeHeaders);
  if (!isPage) {
    metadata.set('Content-Type', file.headers.get('Content-Type') || 'application/octet-stream');
    if (immutable.test(filename)) metadata.set('Cache-Control', 'public, max-age=31536000, immutable');
  }
  return new Response(request.method === 'HEAD' ? null :
    isPage ? downloadPage(await file.text(),lang,env) : file.body, {headers:metadata});
}

async function contact(request,env,lang,{inApp = false,appStore = false} = {}) {
  let topic;
  const problem = (status,notice,fields) => inApp ? new Response(null,{status,headers})
    : new Response(render(lang,'support',{notice,topic,appStore,...fields}),{status,headers});
  if (!inApp && request.headers.get('Origin') !== new URL(request.url).origin) return problem(403,'invalid');
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return problem(415,'invalid');
  if (!request.body) return problem(400,'invalid');
  // Some clients stream the form without a Content-Length header.
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 40000) {
      await reader.cancel();
      return problem(413,'invalid');
    }
    chunks.push(value);
  }
  const data = new URLSearchParams(await new Blob(chunks).text());
  topic = data.get('topic') ?? 'general';
  const topics = inApp ? appTopics : supportTopics;
  if (!Object.hasOwn(topics,topic)) return problem(400,'invalid');
  const email = (data.get('email') || '').trim();
  const message = (data.get('message') || '').trim();
  if (data.get('website') || !message || message.length > 3000 || email.length > 254 ||
      !/^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(email) ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message)) {
    return problem(400,'invalid',{email:email.slice(0,254),message:message.slice(0,3000)});
  }
  try {
    const key = request.headers.get('CF-Connecting-IP');
    if (!key || !env.RECIPIENT) return problem(503,'error',{email,message});
    if (!(await env.LIMIT.limit({key})).success) return problem(429,'wait',{email,message});
    let details = '';
    if (inApp) {
      if (!env.LICENSE_SERVICE) return problem(503,'error');
      // The App Store version proves its subscription with Apple's signed purchase instead of a key.
      const transaction = data.get('transaction');
      if (transaction) appStore = true;
      const check = await env.LICENSE_SERVICE.fetch(new URL(request.url).origin+'/api/license/'+(transaction ? 'apple' : 'check'),{
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify(transaction ? {transaction} : {key:data.get('key'),installation:data.get('installation')})
      });
      if (!check.ok) return problem(503,'error');
      if ((await check.json()).status !== 'valid') return problem(403,'invalid');
      const version = data.get('version'), os = data.get('os');
      if (/^\d+\.\d+\.\d+$/.test(version) && /^\d+(?:\.\d+){0,3}$/.test(os))
        details = 'SameReply '+version+' · macOS '+os+'\n';
    }
    const result = await env.MAIL.send({
      from:'samereply@samereply.com', to:env.RECIPIENT, replyTo:email,
      subject:'[SameReply] '+(appStore ? 'Mac App Store · ' : '')+topics[topic]+' · '+lang.toUpperCase(),
      text:`SameReply · ${lang.toUpperCase()}\n${details}Reply to: ${email}\n\n${message}`
    });
    if (!result?.messageId) return problem(502,'error',{email,message});
  } catch {
    return problem(502,'error',{email,message});
  }
  if (inApp) return new Response(null,{status:204,headers});
  const location = path(lang,'support',appStore)+(appStore ? '&' : '?')+'sent=1';
  return new Response(null,{status:303,headers:{...headers,Location:location}});
}

export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    const {pathname} = url;
    if (!hosts.includes(url.hostname)) return new Response(null,{status:404,headers});
    if (pathname.startsWith('/updates/') || pathname.startsWith('/downloads/')) return desktopUpdate(request,env);
    if (pathname === '/api/feedback' && request.method === 'POST') {
      const language = url.searchParams.get('lang');
      return contact(request,env,Object.hasOwn(languages,language) ? language : 'en',{inApp:true});
    }
    if (env.ASSETS && (immutable.test(pathname) || pathname === '/nunito-OFL.txt' || pathname === '/favicon.ico')) {
      if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers});
      return homeFile(request,env,pathname);
    }
    const parts = pathname.slice(1).split('/');
    const lang = Object.hasOwn(languages,parts[0]) ? parts.shift() : 'en';
    const page = parts[0] || '';
    if (!pages.includes(page) || pathname !== path(lang,page)) {
      if (!['GET','HEAD'].includes(request.method) || /^\/(api|assets)\//.test(pathname)) return new Response(null,{status:404,headers});
      // Links are often shared as /ru/ or /RU. Only our own pages can be the target.
      const [first,...rest] = pathname.toLowerCase().split('/').filter(Boolean);
      const code = Object.hasOwn(languages,first) ? first : 'en';
      const name = (code === first ? rest : [first,...rest]).filter(Boolean).join('/');
      if (pages.includes(name)) return new Response(null,{status:301,headers:{...headers,Location:path(code,name)+url.search}});
      return new Response(request.method === 'HEAD' ? null : render(code,'missing'),{status:404,headers});
    }
    const appStore = page === 'support' && url.searchParams.get('source') === 'appstore';
    if (request.method === 'POST' && page === 'support') return contact(request,env,lang,{appStore});
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers});
    if (!page && env.ASSETS) return homeFile(request,env,'/home-'+lang+'.html',lang);
    const notice = url.searchParams.get('sent') === '1' ? 'sent' : '';
    const own = ['privacy','terms','voice'].includes(page) ? Object.fromEntries(Object.entries(headers).filter(([name]) => name !== 'X-Robots-Tag')) : {...headers};
    // The voice page has a picture and the same visit counter as the homepage.
    if (page === 'voice') own['Content-Security-Policy'] += "; img-src 'self'; script-src 'self'; connect-src 'self'";
    return new Response(request.method === 'HEAD' ? null : render(lang,page,{notice,appStore}),{headers:own});
  }
};
