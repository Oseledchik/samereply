import { privacyPage } from './privacy.mjs';
import { desktopUpdate } from './updates.mjs';
import { downloadPage } from './downloads.mjs';

const host = 'samereply.impria.app';
const pages = ['', 'support', 'privacy'];
const languages = { en: 'English', ru: 'Русский', es: 'Español', pt: 'Português', fr: 'Français' };
const appTopics = {question:'Question',suggestion:'Suggestion',bug:'Bug',complaint:'Complaint'};
const copy = {
  en: {
    nav: ['Home', 'Support', 'Privacy'],
    help: ['Payment issue', 'Get your key in Telegram', 'Topic', 'Activation', 'Privacy', 'For other questions, use Help in the activated app.'],
    status: 'Site in preparation',
    intro: 'SameReply for Mac. This page is being prepared.',
    note: 'Your email and message will be sent to the developer via Cloudflare so you can get a reply. Please leave out passwords, codes and private conversations.',
    address: 'Your email', message: 'Message', send: 'Send message',
    sent: 'Message sent to support.', invalid: 'Check your email and message.', wait: 'Too many attempts. Try again in a minute.', error: 'Sending failed. Please try again later.'
  },
  ru: {
    nav: ['Главная', 'Поддержка', 'Конфиденциальность'],
    help: ['Проблема с оплатой', 'Получить ключ в Telegram', 'Тема', 'Активация', 'Конфиденциальность', 'По другим вопросам напишите через «Помощь» в активированном приложении.'],
    status: 'Сайт в разработке',
    intro: 'SameReply для Mac. Готовим эту страницу.',
    note: 'Ваш e-mail и сообщение получит разработчик через Cloudflare, чтобы ответить вам. Не указывайте пароли, коды и личную переписку.',
    address: 'Ваш e-mail', message: 'Сообщение', send: 'Отправить',
    sent: 'Сообщение отправлено в поддержку.', invalid: 'Проверьте e-mail и сообщение.', wait: 'Слишком много попыток. Подождите минуту.', error: 'Не удалось отправить. Попробуйте позже.'
  },
  es: {
    nav: ['Inicio', 'Soporte', 'Privacidad'],
    help: ['Problema con el pago', 'Obtener la clave en Telegram', 'Tema', 'Activación', 'Privacidad', 'Para otras consultas, usá la sección Ayuda de la aplicación activada.'],
    status: 'Sitio en preparación',
    intro: 'SameReply para Mac. Estamos preparando esta página.',
    note: 'El desarrollador recibirá tu correo y mensaje a través de Cloudflare para poder responderte. No incluyas contraseñas, códigos ni conversaciones privadas.',
    address: 'Tu correo electrónico', message: 'Mensaje', send: 'Enviar mensaje',
    sent: 'Mensaje enviado a soporte.', invalid: 'Revisa tu correo y tu mensaje.', wait: 'Demasiados intentos. Espera un minuto.', error: 'No se pudo enviar. Inténtalo más tarde.'
  },
  pt: {
    nav: ['Início', 'Suporte', 'Privacidade'],
    help: ['Problema com o pagamento', 'Receber a chave pelo Telegram', 'Assunto', 'Ativação', 'Privacidade', 'Para outras dúvidas, use a Ajuda no aplicativo ativado.'],
    status: 'Site em preparação',
    intro: 'SameReply para Mac. Estamos preparando esta página.',
    note: 'O desenvolvedor receberá seu e-mail e sua mensagem via Cloudflare para responder a você. Não inclua senhas, códigos ou conversas privadas.',
    address: 'Seu e-mail', message: 'Mensagem', send: 'Enviar mensagem',
    sent: 'Mensagem enviada ao suporte.', invalid: 'Confira o e-mail e a mensagem.', wait: 'Muitas tentativas. Aguarde um minuto.', error: 'Não foi possível enviar. Tente novamente mais tarde.'
  },
  fr: {
    nav: ['Accueil', 'Assistance', 'Confidentialité'],
    help: ['Problème de paiement', 'Obtenir la clé sur Telegram', 'Sujet', 'Activation', 'Confidentialité', 'Pour toute autre question, utilisez l’aide de l’application activée.'],
    status: 'Site en préparation',
    intro: 'SameReply pour Mac. Nous préparons cette page.',
    note: 'Votre adresse e-mail et votre message seront transmis au développeur via Cloudflare pour qu’il puisse vous répondre. N’incluez ni mots de passe, ni codes, ni conversations privées.',
    address: 'Votre e-mail', message: 'Message', send: 'Envoyer',
    sent: 'Message envoyé à l’assistance.', invalid: 'Vérifiez votre e-mail et votre message.', wait: 'Trop de tentatives. Réessayez dans une minute.', error: 'Échec de l’envoi. Réessayez plus tard.'
  }
};

const path = (lang, page) => '/' + [lang === 'en' ? '' : lang, page].filter(Boolean).join('/');
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const active = selected => selected ? ' aria-current="page"' : '';

function render(lang, page, {notice = '', email = '', message = '', topic = ''} = {}) {
  const t = copy[lang];
  const nav = pages.map((p,i) => `<a href="${path(lang,p)}"${active(page === p)}>${t.nav[i]}</a>`).join('');
  const switcher = Object.entries(languages).map(([code,name]) =>
    `<a href="${path(code,page)}" lang="${code}" hreflang="${code}" title="${name}"${active(lang === code)}>${code.toUpperCase()}</a>`).join('');
  const policy = page === 'privacy' ? privacyPage(lang, path(lang,'support')) : null;
  const pageName = policy?.title ?? t.nav[pages.indexOf(page)];
  const title = page ? pageName : 'SameReply';
  let body = policy?.body ?? `<p>${t.intro}</p><a href="${path(lang,'support')}">${t.nav[1]} →</a>`;
  if (page === 'support') body = `
    <nav><a href="https://t.me/TributeSupportBot">${t.help[0]} · Tribute</a>
      <a href="https://t.me/SameReplyKeysBot?start=license">${t.help[1]}</a></nav>
    <p>${t.help[5]}</p>
    <p>${t.note}</p>
    ${notice ? `<strong role="status" class="${notice === 'sent' ? 'success' : 'error'}">${t[notice]}</strong>` : ''}
    <form method="post" action="${path(lang,'support')}">
      <label>${t.help[2]}<select name="topic"><option value="activation">${t.help[3]}</option><option value="privacy"${topic==='privacy'?' selected':''}>${t.help[4]}</option></select></label>
      <label>${t.address}<input type="email" name="email" autocomplete="email" maxlength="254" required value="${escape(email)}"></label>
      <label>${t.message}<textarea name="message" rows="5" maxlength="3000" required>${escape(message)}</textarea></label>
      <label hidden>Website<input name="website" tabindex="-1" autocomplete="off"></label>
      <button type="submit">${t.send}</button>
    </form>`;
  return `<!doctype html><html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${pageName} · SameReply</title>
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
@media(max-width:42rem){nav{gap:.8rem;font-size:.89rem}header nav{width:100%}}
${policy?.style ?? ''}</style></head><body>
<header><a class="logo" href="${path(lang,'')}">${policy?.logo ?? ''}Same<span>Reply</span></a><nav>${nav}</nav>${policy ? `<nav aria-label="Language">${switcher}</nav>` : ''}</header>
<main><small>${policy?.date ?? t.status}</small><h1>${title}</h1>${body}</main>
<footer><span>© Sergei Oseledchik</span><nav aria-label="Language">${switcher}</nav></footer>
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

const immutable = /^\/assets\/[\w-]+\.[0-9a-f]{12}\.(?:css|js|svg|woff2|avif|webp)$/;
const homeHeaders = {
  ...headers,
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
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

async function contact(request,env,lang,inApp = false) {
  let topic;
  const problem = (status,notice,fields) => inApp ? new Response(null,{status,headers})
    : new Response(render(lang,'support',{notice,topic,...fields}),{status,headers});
  if (!inApp && request.headers.get('Origin') !== 'https://'+host) return problem(403,'invalid');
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
  topic = data.get('topic') ?? 'activation';
  if (inApp ? !Object.hasOwn(appTopics,topic) : !['activation','privacy'].includes(topic)) return problem(400,'invalid');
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
      const check = await env.LICENSE_SERVICE.fetch('https://'+host+'/api/license/check',{
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({key:data.get('key'),installation:data.get('installation')})
      });
      if (!check.ok) return problem(503,'error');
      if ((await check.json()).status !== 'valid') return problem(403,'invalid');
      const version = data.get('version'), os = data.get('os');
      if (/^\d+\.\d+\.\d+$/.test(version) && /^\d+(?:\.\d+){0,3}$/.test(os))
        details = 'SameReply '+version+' · macOS '+os+'\n';
    }
    const result = await env.MAIL.send({
      from:'samereply@impria.app', to:env.RECIPIENT, replyTo:email,
      subject:'[SameReply] '+(inApp ? appTopics[topic] : topic === 'privacy' ? 'Privacy' : 'Activation')+' · '+lang.toUpperCase(),
      text:`SameReply · ${lang.toUpperCase()}\n${details}Reply to: ${email}\n\n${message}`
    });
    if (!result?.messageId) return problem(502,'error',{email,message});
  } catch {
    return problem(502,'error',{email,message});
  }
  if (inApp) return new Response(null,{status:204,headers});
  return new Response(null,{status:303,headers:{...headers,Location:path(lang,'support')+'?sent=1'}});
}

export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    const {pathname} = url;
    if (url.hostname !== host) return new Response(null,{status:404,headers});
    if (pathname.startsWith('/updates/') || pathname.startsWith('/downloads/')) return desktopUpdate(request,env);
    if (pathname === '/api/feedback' && request.method === 'POST') {
      const language = url.searchParams.get('lang');
      return contact(request,env,Object.hasOwn(languages,language) ? language : 'en',true);
    }
    if (env.ASSETS && (immutable.test(pathname) || pathname === '/nunito-OFL.txt')) {
      if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers});
      return homeFile(request,env,pathname);
    }
    const parts = pathname.slice(1).split('/');
    const lang = Object.hasOwn(languages,parts[0]) ? parts.shift() : 'en';
    const page = parts[0] || '';
    if (!pages.includes(page) || pathname !== path(lang,page)) return new Response(null,{status:404,headers});
    if (request.method === 'POST' && page === 'support') return contact(request,env,lang);
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers});
    if (!page && env.ASSETS) return homeFile(request,env,'/home-'+lang+'.html',lang);
    const notice = url.searchParams.get('sent') === '1' ? 'sent' : '';
    return new Response(request.method === 'HEAD' ? null : render(lang,page,{notice}),{headers});
  }
};
