// Standalone preview. Replace the three page bodies when the copy is approved.
const host = 'samereply.impria.app';
const pages = ['', 'support', 'privacy'];
const languages = { en: 'English', ru: 'Русский', es: 'Español', pt: 'Português', fr: 'Français' };
const copy = {
  en: {
    nav: ['Home', 'Support', 'Privacy'],
    status: 'Site in preparation',
    intro: 'SameReply for Mac. This page is being prepared.',
    privacy: 'The privacy policy is being prepared. For questions, contact support.',
    note: 'Your email and message will be sent to the developer via Cloudflare so you can get a reply. Please leave out passwords, codes and private conversations.',
    address: 'Your email', message: 'Message', send: 'Send message',
    sent: 'Message sent to support.', invalid: 'Check your email and message.', wait: 'Too many attempts. Try again in a minute.', error: 'Sending failed. Please try again later.'
  },
  ru: {
    nav: ['Главная', 'Поддержка', 'Конфиденциальность'],
    status: 'Сайт в разработке',
    intro: 'SameReply для Mac. Готовим эту страницу.',
    privacy: 'Готовим политику конфиденциальности. Если есть вопросы, напишите в поддержку.',
    note: 'Ваш e-mail и сообщение получит разработчик через Cloudflare, чтобы ответить вам. Не указывайте пароли, коды и личную переписку.',
    address: 'Ваш e-mail', message: 'Сообщение', send: 'Отправить',
    sent: 'Сообщение отправлено в поддержку.', invalid: 'Проверьте e-mail и сообщение.', wait: 'Слишком много попыток. Подождите минуту.', error: 'Не удалось отправить. Попробуйте позже.'
  },
  es: {
    nav: ['Inicio', 'Soporte', 'Privacidad'],
    status: 'Sitio en preparación',
    intro: 'SameReply para Mac. Estamos preparando esta página.',
    privacy: 'Estamos preparando la política de privacidad. Si tienes preguntas, escribe a soporte.',
    note: 'El desarrollador recibirá tu correo y mensaje a través de Cloudflare para poder responderte. No incluyas contraseñas, códigos ni conversaciones privadas.',
    address: 'Tu correo electrónico', message: 'Mensaje', send: 'Enviar mensaje',
    sent: 'Mensaje enviado a soporte.', invalid: 'Revisa tu correo y tu mensaje.', wait: 'Demasiados intentos. Espera un minuto.', error: 'No se pudo enviar. Inténtalo más tarde.'
  },
  pt: {
    nav: ['Início', 'Suporte', 'Privacidade'],
    status: 'Site em preparação',
    intro: 'SameReply para Mac. Estamos preparando esta página.',
    privacy: 'Estamos preparando a política de privacidade. Em caso de dúvidas, fale com o suporte.',
    note: 'O desenvolvedor receberá seu e-mail e sua mensagem via Cloudflare para responder a você. Não inclua senhas, códigos ou conversas privadas.',
    address: 'Seu e-mail', message: 'Mensagem', send: 'Enviar mensagem',
    sent: 'Mensagem enviada ao suporte.', invalid: 'Confira o e-mail e a mensagem.', wait: 'Muitas tentativas. Aguarde um minuto.', error: 'Não foi possível enviar. Tente novamente mais tarde.'
  },
  fr: {
    nav: ['Accueil', 'Assistance', 'Confidentialité'],
    status: 'Site en préparation',
    intro: 'SameReply pour Mac. Nous préparons cette page.',
    privacy: 'La politique de confidentialité est en préparation. Pour toute question, contactez l’assistance.',
    note: 'Votre adresse e-mail et votre message seront transmis au développeur via Cloudflare pour qu’il puisse vous répondre. N’incluez ni mots de passe, ni codes, ni conversations privées.',
    address: 'Votre e-mail', message: 'Message', send: 'Envoyer',
    sent: 'Message envoyé à l’assistance.', invalid: 'Vérifiez votre e-mail et votre message.', wait: 'Trop de tentatives. Réessayez dans une minute.', error: 'Échec de l’envoi. Réessayez plus tard.'
  }
};

const path = (lang, page) => '/' + [lang === 'en' ? '' : lang, page].filter(Boolean).join('/');
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const active = selected => selected ? ' aria-current="page"' : '';

function render(lang, page, {notice = '', email = '', message = ''} = {}) {
  const t = copy[lang];
  const nav = pages.map((p,i) => `<a href="${path(lang,p)}"${active(page === p)}>${t.nav[i]}</a>`).join('');
  const switcher = Object.entries(languages).map(([code,name]) =>
    `<a href="${path(code,page)}" lang="${code}" hreflang="${code}" title="${name}"${active(lang === code)}>${code.toUpperCase()}</a>`).join('');
  const title = page ? t.nav[pages.indexOf(page)] : 'SameReply';
  let body = `<p>${page === 'privacy' ? t.privacy : t.intro}</p><a href="${path(lang,'support')}">${t.nav[1]} →</a>`;
  if (page === 'support') body = `
    <p>${t.note}</p>
    ${notice ? `<strong role="status" class="${notice === 'sent' ? 'success' : 'error'}">${t[notice]}</strong>` : ''}
    <form method="post" action="${path(lang,'support')}">
      <label>${t.address}<input type="email" name="email" autocomplete="email" maxlength="254" required value="${escape(email)}"></label>
      <label>${t.message}<textarea name="message" rows="5" maxlength="3000" required>${escape(message)}</textarea></label>
      <label hidden>Website<input name="website" tabindex="-1" autocomplete="off"></label>
      <button type="submit">${t.send}</button>
    </form>`;
  return `<!doctype html><html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${t.nav[pages.indexOf(page)]} · SameReply</title>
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
input,textarea,button{font:inherit;border-radius:.55rem;padding:.64rem .85rem}
input,textarea{display:block;margin-top:.35rem;width:100%;background:#0f1d2c;color:inherit;border:1px solid var(--line);resize:vertical}
button{background:var(--mint);color:#0b1824;border:0;font-weight:700;justify-self:start;cursor:pointer}
button:hover{background:#c5f5df}:focus-visible{outline:2px solid #85ced1;outline-offset:4px}
.success{color:var(--mint)}.error{color:#ffbbac}
@media(max-width:42rem){nav{gap:.8rem;font-size:.89rem}header nav{width:100%}}
</style></head><body>
<header><a class="logo" href="${path(lang,'')}">Same<span>Reply</span></a><nav>${nav}</nav></header>
<main><small>${t.status}</small><h1>${title}</h1>${body}</main>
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

async function contact(request,env,lang) {
  const problem = (status,notice,fields) => new Response(render(lang,'support',{notice,...fields}),{status,headers});
  if (request.headers.get('Origin') !== 'https://'+host) return problem(403,'invalid');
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
    const result = await env.MAIL.send({
      from:'samereply@impria.app', to:env.RECIPIENT, replyTo:email,
      subject:'[SameReply] Support · '+lang.toUpperCase(),
      text:`SameReply · ${lang.toUpperCase()}\nReply to: ${email}\n\n${message}`
    });
    if (!result?.messageId) return problem(502,'error',{email,message});
  } catch {
    return problem(502,'error',{email,message});
  }
  return new Response(null,{status:303,headers:{...headers,Location:path(lang,'support')+'?sent=1'}});
}

export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    const {pathname} = url;
    if (url.hostname !== host) return new Response(null,{status:404,headers});
    const parts = pathname.slice(1).split('/');
    const lang = Object.hasOwn(languages,parts[0]) ? parts.shift() : 'en';
    const page = parts[0] || '';
    if (!pages.includes(page) || pathname !== path(lang,page)) return new Response(null,{status:404,headers});
    if (request.method === 'POST' && page === 'support') return contact(request,env,lang);
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers});
    const notice = url.searchParams.get('sent') === '1' ? 'sent' : '';
    return new Response(request.method === 'HEAD' ? null : render(lang,page,{notice}),{headers});
  }
};
