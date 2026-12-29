// Separate Worker for samereply.com/api/license/* and the older samereply.impria.app one; never needs access to the support inbox.
import { Buffer } from 'node:buffer';
import { X509Certificate } from 'node:crypto';

const bytes = text => new TextEncoder().encode(text);
const hex = buffer => Array.from(new Uint8Array(buffer),n => n.toString(16).padStart(2,'0')).join('');
const keyFor = (secret,usage) => crypto.subtle.importKey('raw',bytes(secret),{name:'HMAC',hash:'SHA-256'},false,[usage]);
const sign = async (secret,value) => hex(await crypto.subtle.sign('HMAC',await keyFor(secret,'sign'),bytes(value)));
const digest = async value => hex(await crypto.subtle.digest('SHA-256',bytes(value)));
const reply = (body,status = 200) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const reject = status => reply({ok:false},status);
const id = value => Number.isSafeInteger(value) && value > 0;
const issueKey = async (env,purchase) => 'SR-'+(await sign(env.LICENSE_SECRET,'remove-delay:'+purchase)).slice(0,32);

const priceUSD = 5;
const day = 86400000;
const month = 31*day;
// Time for a late renewal or a computer that was offline on the billing date.
const grace = 3*day;
const passLife = 10*day;

const link = value => typeof value === 'string' &&
  /^https:\/\/(?:(?:web\.)?tribute\.tg|t\.me\/tribute)\/[A-Za-z0-9_\/?=-]+$/.test(value) ? value : undefined;
const tributeLink = env => env.SALES_ENABLED === 'true' && id(Number(env.TRIBUTE_PRODUCT_ID)) ? link(env.TRIBUTE_PRODUCT_URL) : undefined;

// The relay checks this signature itself, so phones never wait for the license service.
async function phonePass(env,installationHash,expiresAt,now) {
  if (!env.PASS_KEY) return;
  const key = await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(env.PASS_KEY),c => c.charCodeAt(0)),'Ed25519',false,['sign']);
  const body = installationHash.slice(0,32)+'.'+Math.min(expiresAt ?? Infinity,now+passLife);
  return body+'.'+hex(await crypto.subtle.sign('Ed25519',key,bytes(body)));
}
// prepaid: paid month by month in Tribute, nothing renews by itself.
const valid = async (env,installationHash,expiresAt,now,key,prepaid) =>
  reply({status:'valid',expiresAt,...(prepaid && {prepaid}),pass:await phonePass(env,installationHash,expiresAt,now),...(key && {key})});

// The browser is only a payment surface. Never accept a redirect or a client-supplied
// payment ID as evidence of payment. Test receipts cannot be issued on the public host.
function dodoReady(env,local) {
  return env.DODO_MODE === (local ? 'test' : 'live') && !!env.DODO_PAYMENTS_API_KEY &&
    !!env.DODO_BRAND_ID && /^pdt_[a-zA-Z0-9_-]+$/.test(env.DODO_PRODUCT_ID);
}

async function dodo(env,http,path,body) {
  const host = env.DODO_MODE === 'live' ? 'live' : 'test';
  const response = await http('https://'+host+'.dodopayments.com/'+path,{
    headers:{Authorization:'Bearer '+env.DODO_PAYMENTS_API_KEY,'Content-Type':'application/json'},
    ...(body && {method:'POST',body:JSON.stringify(body)}),redirect:'manual',signal:AbortSignal.timeout(3500),
  });
  if (!response.ok) throw new Error('Dodo unavailable');
  return response.json();
}

const sessionId = value => typeof value === 'string' && /^cks_[a-zA-Z0-9_-]{1,90}$/.test(value);
const subscriptionId = value => typeof value === 'string' && /^sub_[a-zA-Z0-9_-]{1,90}$/.test(value);
const paymentId = value => typeof value === 'string' && /^pay_[a-zA-Z0-9_-]{1,90}$/.test(value);
const cardProof = (env,session,installation) =>
  ['checkout',env.DODO_MODE,env.DODO_BRAND_ID,env.DODO_PRODUCT_ID,session,installation].join(':');

// SHA-256 of Apple Root CA - G3: apple.com/certificateauthority
const appleRoot = '63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79';
// Apple marks the certificates that sign purchases. Its other certificates share the same root.
const appleMark = tail => Buffer.from('060a2a864886f7636406'+tail,'hex');

async function appleTransaction(jws,root) {
  const [header,body,signature] = jws.split('.');
  const part = value => JSON.parse(Buffer.from(value,'base64url'));
  const {alg,x5c} = part(header);
  const data = part(body);
  if (alg !== 'ES256' || x5c?.length !== 3) throw new Error('Not signed by Apple');
  const [leaf,middle,top] = x5c.map(der => new X509Certificate(Buffer.from(der,'base64')));
  const current = cert => Date.parse(cert.validFrom) <= data.signedDate && data.signedDate <= Date.parse(cert.validTo);
  if (top.fingerprint256 !== root || !middle.ca || ![leaf,middle,top].every(current) ||
      !middle.checkIssued(top) || !middle.verify(top.publicKey) || !leaf.checkIssued(middle) || !leaf.verify(middle.publicKey) ||
      !leaf.raw.includes(appleMark('0b01')) || !middle.raw.includes(appleMark('0201'))) throw new Error('Not signed by Apple');
  const key = await crypto.subtle.importKey('spki',leaf.publicKey.export({type:'spki',format:'der'}),
    {name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if (!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Buffer.from(signature,'base64url'),bytes(header+'.'+body)))
    throw new Error('Not signed by Apple');
  return data;
}

// shortcut: a refund is seen only when the app stops sending the purchase; ask Apple's server API if refunds are abused.
async function apple(env,{transaction},now,root) {
  const t = await appleTransaction(transaction,root).catch(() => null);
  if (!t || t.bundleId !== 'app.samereply.store' || t.productId !== 'app.samereply.store.plus.monthly' ||
      !['Production','Sandbox'].includes(t.environment) || !t.originalTransactionId || !id(t.expiresDate)) return reply({status:'invalid'});
  if (t.revocationDate != null) return reply({status:'revoked'});
  const expiresAt = t.expiresDate+grace;
  if (expiresAt <= now) return reply({status:'expired'});
  return valid(env,await digest('apple:'+t.environment+':'+t.originalTransactionId),expiresAt,now);
}

async function cardSubscription(env,http,id,now) {
  const s = await dodo(env,http,'subscriptions/'+id);
  const next = Date.parse(s.next_billing_date);
  if (s.subscription_id !== id || !Number.isFinite(next)) throw new Error('Wrong subscription');
  const paid = ['active','past_due'].includes(s.status);
  return {...s,expiresAt:paid ? Math.max(next,now)+grace : 0};
}

async function cardCheckout(env,http,{installation,dollars}) {
  if (dollars !== priceUSD || typeof installation !== 'string' || !/^[a-f0-9]{64}$/.test(installation)) return reject(400);
  const product = await dodo(env,http,'products/'+env.DODO_PRODUCT_ID);
  const price = product.price;
  if (product.product_id !== env.DODO_PRODUCT_ID || product.brand_id !== env.DODO_BRAND_ID ||
      product.is_recurring !== true || product.license_key_enabled !== false || product.pricing_mode === 'by_country' ||
      price?.type !== 'recurring_price' || price.price !== priceUSD*100 || price.currency !== 'USD' ||
      price.payment_frequency_count !== 1 || String(price.payment_frequency_interval).toLowerCase() !== 'month' || price.purchasing_power_parity || price.discount || price.discount_bps) return reject(409);
  const {session_id:session,checkout_url:url} = await dodo(env,http,'checkouts',{
    product_cart:[{product_id:product.product_id,quantity:1}],billing_currency:'USD',
    allowed_payment_method_types:['credit','debit'],
    feature_flags:{allow_currency_selection:false,allow_discount_code:false,allow_editing_addons:false},
  });
  const origin = env.DODO_MODE === 'test' ? 'https://test.checkout.dodopayments.com' : 'https://checkout.dodopayments.com';
  if (!sessionId(session) || url !== origin+'/session/'+session) return reject(502);
  const proof = await sign(env.LICENSE_SECRET,cardProof(env,session,installation));
  return reply({session,proof,url});
}

async function cardPayment(env,http,id) {
  const p = await dodo(env,http,'payments/'+id);
  if (p.payment_id !== id || p.brand_id !== env.DODO_BRAND_ID) throw new Error('Wrong payment');
  return p;
}

async function cardCheck(env,http,{installation,session,proof},now) {
  if (!sessionId(session) || typeof installation !== 'string' || !/^[a-f0-9]{64}$/.test(installation) ||
      typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof)) return reject(400);
  const mac = Uint8Array.from(proof.match(/../g),part => parseInt(part,16));
  if (!await crypto.subtle.verify('HMAC',await keyFor(env.LICENSE_SECRET,'verify'),mac,
      bytes(cardProof(env,session,installation)))) return reject(403);
  const checkout = await dodo(env,http,'checkouts/'+session);
  if (checkout.id !== session) return reject(409);
  if (['failed','cancelled'].includes(checkout.payment_status)) return reply({status:'cardFailed'});
  if (!checkout.payment_status && !checkout.payment_id) {
    return reply({status:now >= Date.parse(checkout.created_at)+86400000 ? 'cardFailed' : 'cardOpen'});
  }
  if (checkout.payment_status !== 'succeeded' || !paymentId(checkout.payment_id)) return reply({status:'cardWaiting'});
  const p = await cardPayment(env,http,checkout.payment_id);
  if (p.checkout_session_id !== session || p.status !== 'succeeded' || !subscriptionId(p.subscription_id)) return reject(409);
  if (p.refund_status === 'full') return reply({status:'refunded'});
  const plan = await cardSubscription(env,http,p.subscription_id,now);
  if (plan.product_id !== env.DODO_PRODUCT_ID) return reject(409);
  if (plan.status === 'pending') return reply({status:'cardWaiting'});
  if (!plan.expiresAt) return reply({status:'cardFailed'});
  const purchase = 'dodo:'+env.DODO_MODE+':'+p.subscription_id;
  const key = await issueKey(env,purchase);
  const hash = await digest(installation);
  // Bind atomically. A retry after a lost response may recover only the same receipt.
  await env.LICENSES.prepare(`INSERT INTO samereply_subscriptions (id,key_hash,installation_hash,expires_at)
    VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING`).bind(purchase,await digest(key),hash,plan.expiresAt).run();
  const row = await env.LICENSES.prepare('SELECT installation_hash FROM samereply_subscriptions WHERE id=?').bind(purchase).first();
  return row?.installation_hash === hash ? valid(env,hash,plan.expiresAt,now,key) : reject(409);
}

async function tribute(request,raw,env,now) {
  const signature = request.headers.get('trbt-signature') || '';
  if (!/^[a-f0-9]{64}$/i.test(signature)) return reject(401);
  const mac = Uint8Array.from(signature.match(/../g),part => parseInt(part,16));
  if (!await crypto.subtle.verify('HMAC',await keyFor(env.TRIBUTE_API_KEY,'verify'),mac,raw)) return reject(401);
  const {name,payload:p} = JSON.parse(new TextDecoder().decode(raw));
  const refund = name === 'digital_product_refunded';
  const product = p?.product_id;
  const additional = Number(env.TRIBUTE_ADDITIONAL_PRODUCT_ID);
  if ((!refund && name !== 'new_digital_product') ||
      (product !== Number(env.TRIBUTE_PRODUCT_ID) && !(id(additional) && product === additional))) return reply({ok:true});
  if (!id(p.telegram_user_id) || !id(p.purchase_id)) return reject(400);
  // One key per Telegram account: every purchase adds a month to it.
  const stored = 'tribute:'+await sign(env.LICENSE_SECRET,'subscriber:'+p.telegram_user_id);
  const paidAt = Date.parse(p.purchase_created_at);
  await env.LICENSES.prepare(`INSERT INTO samereply_months (purchase_id,subscription_id,paid_at,refunded) VALUES (?,?,?,?)
    ON CONFLICT(purchase_id) DO UPDATE SET refunded=1 WHERE excluded.refunded=1`)
    .bind(String(p.purchase_id),stored,id(paidAt) && paidAt < now ? paidAt : now,refund ? 1 : 0).run();
  // Always counted from all purchases, so a repeated or late event cannot add a month twice.
  const {results} = await env.LICENSES.prepare(`SELECT paid_at FROM samereply_months
    WHERE subscription_id=? AND refunded=0 ORDER BY paid_at`).bind(stored).all();
  const paid = results.reduce((until,item) => Math.max(until,item.paid_at)+month,0);
  await env.LICENSES.prepare(`INSERT INTO samereply_subscriptions (id,buyer_hash,key_hash,expires_at)
    VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET expires_at=excluded.expires_at`)
    .bind(stored,await sign(env.LICENSE_SECRET,'buyer:'+p.telegram_user_id),await digest(await issueKey(env,stored)),paid && paid+grace).run();
  return reply({ok:true});
}

const messages = {
  ru:['Ваш ключ SameReply Plus','Настройки → Лицензия SameReply → Ключ или промокод. Подписка работает на одном компьютере. Чтобы перенести её, введите этот ключ на новом: на прежнем Plus отключится. Чтобы продлить, оплатите ещё месяц в Tribute: ключ останется тем же.','Не нашёл действующую подписку. Если вы только что заплатили, проверьте аккаунт Telegram и повторите /start через минуту. Не платите повторно.'],
  en:['Your SameReply Plus key','Settings → SameReply license → Key or promo code. The subscription works on one computer. To move it, enter this key on the new one: Plus will turn off on the old one. To extend it, pay for another month in Tribute: the key stays the same.','No active subscription found. If you just paid, check your Telegram account and retry /start in a minute. Do not pay again.'],
  es:['Tu clave de SameReply Plus','Ajustes → Licencia de SameReply → Clave o código promocional. La suscripción funciona en una computadora. Para pasarla, ingresá esta clave en la nueva: Plus se desactivará en la anterior. Para extenderla, pagá otro mes en Tribute: la clave no cambia.','No encontré una suscripción activa. Si acabás de pagar, revisá tu cuenta de Telegram y probá /start en un minuto. No vuelvas a pagar.'],
  pt:['Sua chave do SameReply Plus','Configurações → Licença do SameReply → Chave ou código promocional. A assinatura funciona em um computador. Para transferi-la, insira esta chave no novo: o Plus será desativado no anterior. Para prolongar, pague mais um mês no Tribute: a chave continua a mesma.','Nenhuma assinatura ativa encontrada. Se acabou de pagar, confira a conta do Telegram e tente /start em um minuto. Não pague novamente.'],
  fr:['Votre clé SameReply Plus','Paramètres → Licence SameReply → Clé ou code promo. L’abonnement fonctionne sur un ordinateur. Pour le transférer, saisissez cette clé sur le nouveau : Plus sera désactivé sur l’ancien. Pour prolonger, payez un autre mois dans Tribute : la clé reste la même.','Aucun abonnement actif trouvé. Si vous venez de payer, vérifiez votre compte Telegram et réessayez /start dans une minute. Ne payez pas à nouveau.'],
};

// Telegram accepts HTTPS buttons, not a native scheme. Only the desktop app
// redeems the ticket: loading or previewing this page cannot bind a purchase.
const activationCopy = {
  ru:['Активировать SameReply','Открыть SameReply','Спасибо за подписку SameReply Plus! Нажмите кнопку ниже на том компьютере, где хотите пользоваться Plus. Кнопка действует 10 минут. Если вы на телефоне, введите ключ вручную на компьютере.','Если приложение не открылось, нажмите кнопку ниже и разрешите браузеру открыть SameReply.','На телефоне или в старой версии используйте ключ из сообщения бота в настройках SameReply на компьютере.'],
  en:['Activate SameReply','Open SameReply','Thank you for subscribing to SameReply Plus! Click the button below on the computer you want to activate. The button works for 10 minutes. On your phone? Enter the key manually on your computer.','If the app did not launch, click below and allow your browser to open SameReply.','On a phone or with an older version, enter the key from the bot in SameReply settings on your computer.'],
  es:['Activar SameReply','Abrir SameReply','¡Gracias por suscribirte a SameReply Plus! Hacé clic en el botón de abajo en la computadora que querés activar. El botón funciona durante 10 minutos. Si estás en el celular, ingresá la clave a mano en la computadora.','Si la aplicación no se abrió, hacé clic abajo y permití que el navegador abra SameReply.','Si estás en el celular o usás una versión anterior, ingresá la clave del bot en los ajustes de SameReply en tu computadora.'],
  pt:['Ativar SameReply','Abrir SameReply','Obrigado por assinar o SameReply Plus! Clique no botão abaixo no computador que deseja ativar. O botão funciona por 10 minutos. Se estiver no celular, digite a chave manualmente no computador.','Se o aplicativo não abriu, clique abaixo e permita que o navegador abra o SameReply.','Se estiver no celular ou usando uma versão antiga, insira a chave do bot nas configurações do SameReply no computador.'],
  fr:['Activer SameReply','Ouvrir SameReply','Merci pour votre abonnement à SameReply Plus ! Cliquez sur le bouton ci-dessous sur l’ordinateur à activer. Le bouton fonctionne pendant 10 minutes. Sur téléphone, saisissez la clé manuellement sur votre ordinateur.','Si l’application ne s’est pas ouverte, cliquez ci-dessous et autorisez le navigateur à ouvrir SameReply.','Sur téléphone ou avec une ancienne version, saisissez la clé du bot dans les paramètres de SameReply sur votre ordinateur.'],
};
const linkPattern = /^([bu])(\d{10})\.([a-f0-9]{64})\.([a-f0-9]{64})$/;

function activationPage(language) {
  const lang = Object.hasOwn(activationCopy,language) ? language : 'en';
  const [,open,,hint,manual] = activationCopy[lang];
  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="${lang}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>SameReply Plus</title>
<style nonce="${nonce}">
body{margin:0;background:#0b121e;color:#eaf1fa;font:16px/1.5 -apple-system,"Segoe UI",sans-serif;display:grid;place-items:center;min-height:100vh}
main{max-width:28rem;padding:2rem}h1{color:#9de5cd}p{color:#becfdf}a{display:inline-block;background:#9de5cd;color:#0b2030;text-decoration:none;padding:.7rem 1.2rem;border-radius:.6rem;font-weight:600}[hidden]{display:none}
</style><main><h1>SameReply Plus</h1><section hidden><p>${hint}</p><a>${open}</a></section><p>${manual}</p></main>
<script nonce="${nonce}">
const ticket = location.hash.slice(1);
history.replaceState(null,'',location.pathname+location.search);
if (${linkPattern}.test(ticket) && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) &&
    !(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
  const link = document.querySelector('a');
  link.href = 'samereply://activate/'+ticket;
  document.querySelector('section').hidden = false;
  if (!document.hidden) location.replace(link.href);
}
</script></html>`,{headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
    'X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  }});
}

const promoEnd = row => row.days && row.activated_at != null ? row.activated_at + row.days*day : null;
const promoCode = async (env,seed) => 'SRP-'+(await sign(env.LICENSE_SECRET,'gift:'+seed)).slice(0,32);
// The same spelling for «Españolinfo», «ESPANOLINFO» and «español info».
const plainWord = value => value.normalize('NFD').replace(/[\p{M}\s]/gu,'').toLowerCase();
const isWord = word => /^\p{L}[\p{L}\p{N}]{3,39}$/u.test(word);
const argentina = 3*3600000;
const lastDay = ms => new Date(ms-argentina-1).toISOString().slice(0,10).split('-').reverse().join('.');

// One shared word gives every installation its own promo code, kept like any other gift.
async function redeemWord(env,value,installationHash,now) {
  const word = value.length <= 60 ? plainWord(value) : '';
  const db = env.LICENSES;
  const offer = isWord(word) && await db.prepare('SELECT * FROM samereply_words WHERE word=?').bind(word).first();
  if (!offer) return reply({status:'invalid'});
  const seed = await digest('word:'+word+':'+installationHash);
  const code = await promoCode(env,seed);
  let row = await db.prepare('SELECT * FROM samereply_promos WHERE request_hash=?').bind(seed).first();
  if (!row) {
    if (offer.stopped_at != null) return reply({status:'revoked'});
    if (now >= offer.until) return reply({status:'expired'});
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO samereply_promos(request_hash,key_hash,days,issued_at,activated_at,installation_hash)
        VALUES (?,?,?,?,?,?)`).bind(seed,await digest(code),offer.days,now,now,installationHash),
      db.prepare('INSERT OR IGNORE INTO samereply_word_uses(request_hash,word) VALUES (?,?)').bind(seed,word),
    ]);
    row = await db.prepare('SELECT * FROM samereply_promos WHERE request_hash=?').bind(seed).first();
    if (!row) return reply({status:'used'});
  }
  if (row.revoked_at != null) return reply({status:'revoked'});
  const expiresAt = promoEnd(row);
  if (expiresAt <= now) return reply({status:'expired'});
  return valid(env,installationHash,expiresAt,now,code);
}

// Owner's commands for blogger words.
async function wordAdmin(env,text,now,send) {
  const db = env.LICENSES;
  const added = /^\/blogger (.+?) (\d{1,2})\.(\d{1,2})(?: (7|30))?$/.exec(text);
  if (added) {
    const [,label,d,month,days = '30'] = added;
    const word = plainWord(label);
    const today = new Date(now-argentina);
    let year = today.getUTCFullYear();
    if (Date.UTC(year,month-1,d) < Date.UTC(year,today.getUTCMonth(),today.getUTCDate())) year++;
    const date = new Date(Date.UTC(year,month-1,d));
    if (!isWord(word) || date.getUTCMonth() !== month-1) return send('Нужно слово из 4–40 букв и цифр и дата: /blogger Слово 07.01');
    // The same word again moves its date and turns it back on.
    await db.prepare(`INSERT INTO samereply_words(word,label,days,until,created_at) VALUES (?,?,?,?,?)
      ON CONFLICT(word) DO UPDATE SET label=excluded.label,days=excluded.days,until=excluded.until,stopped_at=NULL`)
      .bind(word,label.trim(),Number(days),Date.UTC(year,month-1,Number(d)+1)+argentina,now).run();
    return send('Слово <code>'+label.trim()+'</code> действует: '+days+' дней Plus, активировать до '+
      lastDay(Date.UTC(year,month-1,Number(d)+1)+argentina)+' включительно.\nНужна версия SameReply 1.5.2 или новее.');
  }
  if (text === '/bloggers') {
    const {results} = await db.prepare(`SELECT w.label,w.days,w.until,w.stopped_at,COUNT(u.request_hash) AS uses
      FROM samereply_words w LEFT JOIN samereply_word_uses u ON u.word=w.word
      GROUP BY w.word ORDER BY w.created_at DESC LIMIT ?`).bind(40).all();
    return send(results.length ? results.map(r => r.label+' · активаций: '+r.uses+'\n'+r.days+' дней · '+
      (r.stopped_at != null ? 'остановлено' : now >= r.until ? 'срок вышел' : 'до '+lastDay(r.until))).join('\n\n')
      : 'Слов пока нет. Добавить: /blogger Слово 07.01');
  }
  const stop = /^\/stop (.+)$/.exec(text);
  if (stop) {
    const found = await db.prepare('UPDATE samereply_words SET stopped_at=? WHERE word=? AND stopped_at IS NULL RETURNING label')
      .bind(now,plainWord(stop[1])).first();
    return send(found ? 'Слово '+found.label+' остановлено. Кто уже активировал, пользуется до конца срока.' : 'Такого действующего слова нет.');
  }
  return send('Команды:\n/blogger Слово 07.01 — новое слово, 30 дней (для 7 дней допишите 7)\n/bloggers — список и активации\n/stop Слово');
}

const duration = days => days ? days+' дней' : 'Бессрочно';
const stamp = ms => new Date(ms).toISOString().slice(0,16).replace('T',' ')+' UTC';

async function promoAdmin(env,m,now) {
  const menu = [['Создать промокод'],['Мои промокоды','Аннулировать код']];
  const send = (text,rows = menu) => reply({method:'sendMessage',chat_id:m.chat.id,text,parse_mode:'HTML',
    reply_markup:{keyboard:rows.map(row=>row.map(text=>({text}))),resize_keyboard:true}});
  const db = env.LICENSES;
  const text = m.text;
  if (/^\/(blogger|bloggers|stop)(\s|$)/.test(text)) return wordAdmin(env,text,now,send);
  // For a subscriber who lost the computer: find the subscription number in Dodo.
  const lost = /^\/key (sub_[a-zA-Z0-9_-]{1,90})$/.exec(text)?.[1];
  if (lost) {
    const purchase = 'dodo:'+env.DODO_MODE+':'+lost;
    const row = await db.prepare('SELECT id FROM samereply_subscriptions WHERE id=?').bind(purchase).first();
    return send(row ? '<code>'+await issueKey(env,purchase)+'</code>' : 'Подписка не найдена.');
  }
  const terms = [7,30,0];
  if (text === 'Создать промокод') {
    return send('На какой срок включить Plus? Срок начнётся с активации.',[terms.map(duration),['Отмена']]);
  }
  const days = terms.find(n=>duration(n) === text);
  const command = /^\/(promo|revoke|more)_([1-9]\d{0,14})$/.exec(text);
  let row;
  if (days !== undefined) {
    if (!id(m.message_id)) return reject(400);
    // Telegram may deliver the same message again. Never issue a second gift for it.
    const seed = await digest('gift:'+m.from.id+':'+m.message_id);
    const hash = await digest(await promoCode(env,seed));
    await db.prepare(`INSERT INTO samereply_promos(request_hash,key_hash,days,issued_at)
      VALUES (?,?,?,?) ON CONFLICT(request_hash) DO NOTHING`).bind(seed,hash,days,now).run();
    row = await db.prepare('SELECT * FROM samereply_promos WHERE request_hash=?').bind(seed).first();
  } else if (text === 'Мои промокоды' || text === 'Аннулировать код' || command?.[1] === 'more') {
    const before = command ? Number(command[2]) : Number.MAX_SAFE_INTEGER;
    const {results} = await db.prepare(`SELECT id,days,issued_at,activated_at,revoked_at FROM samereply_promos WHERE id < ?
      AND request_hash NOT IN (SELECT request_hash FROM samereply_word_uses) ORDER BY id DESC LIMIT 11`)
      .bind(before).all();
    if (!results.length) return send('Промокодов пока нет.');
    const lines = results.slice(0,10).map(item => {
      const end = promoEnd(item);
      const info = item.revoked_at != null ? 'аннулирован' : end && end <= now ? 'срок истёк'
        : item.activated_at == null ? 'не использован' : end ? 'действует до '+stamp(end) : 'активирован';
      return '№'+item.id+' · '+duration(item.days)+' · '+info+'\n'+stamp(item.issued_at)+' · /promo_'+item.id;
    });
    if (results.length>10) lines.push('Ещё: /more_'+results[9].id);
    return send('Выберите номер, чтобы открыть или аннулировать промокод.\n\n'+lines.join('\n\n'));
  } else if (command) {
    row = await db.prepare('SELECT * FROM samereply_promos WHERE id=?').bind(Number(command[2])).first();
  } else {
    const confirm = /^Аннулировать №([1-9]\d{0,14})$/.exec(text);
    if (!confirm) return send('SameReply · Промокоды для версии с сайта. Один код на одну установку.\nСлова для блогеров: /blogger Слово 07.01, /bloggers, /stop Слово');
    const n = Number(confirm[1]);
    const revoked = await db.prepare('UPDATE samereply_promos SET revoked_at=? WHERE id=? AND revoked_at IS NULL RETURNING id')
      .bind(now,n).first();
    return send(revoked ? 'Промокод №'+n+' аннулирован. Приложение узнает об этом при следующей проверке.'
      : 'Код уже аннулирован или не найден.');
  }
  if (!row) return send('Промокод не найден.');
  const end = promoEnd(row);
  const label = 'Промокод №'+row.id+' · '+duration(row.days);
  if (row.revoked_at != null) return send(label+' · аннулирован');
  if (end && end <= now) return send(label+' · срок истёк');
  if (command?.[1] === 'revoke') return send('Аннулировать промокод №'+row.id+'? Это нельзя отменить.',
    [['Аннулировать №'+row.id],['Отмена']]);
  const info = row.activated_at != null ? 'Активирован '+stamp(row.activated_at)+(end ? '\nДо '+stamp(end) : '')
    : '<code>'+await promoCode(env,row.request_hash)+'</code>\nПередайте другу только код. Он действует на одну установку.';
  return send(label+'\n'+info+'\n\nАннулировать: /revoke_'+row.id);
}

async function telegram(request,raw,env,ready,now) {
  const token = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (!token || !await crypto.subtle.verify('HMAC',await keyFor(env.LICENSE_SECRET,'verify'),
    await crypto.subtle.sign('HMAC',await keyFor(env.LICENSE_SECRET,'sign'),bytes(env.TELEGRAM_WEBHOOK_SECRET)),bytes(token))) return reject(401);
  const {message:m} = JSON.parse(new TextDecoder().decode(raw));
  if (m?.chat?.type !== 'private' || !id(m.from?.id) || m.from.id !== m.chat.id ||
      m.from.is_bot || m.forward_origin || typeof m.text !== 'string') return reply({ok:true});
  const challenge = /^\/start ([a-f0-9]{64})$/.exec(m.text)?.[1];
  if (env.TELEGRAM_ADMIN_ID === String(m.from.id) && m.text !== '/start license' && !challenge) {
    if (m.text === '/status') {
      return reply({method:'sendMessage',chat_id:m.chat.id,
        text:'Оплата через Tribute в приложении: '+(ready && tributeLink(env) ? 'включена' : 'выключена')+'.'});
    }
    return promoAdmin(env,m,now);
  }
  if (!challenge && !/^\/start(?: license)?$/.test(m.text)) return reply({ok:true});
  const locale = m.from.language_code?.split('-')[0];
  if (!ready) {
    const closed = {ru:'Продажи ещё не открыты.',en:'Sales are not open yet.',es:'Las ventas todavía no están abiertas.',
      pt:'As vendas ainda não foram abertas.',fr:'Les ventes ne sont pas encore ouvertes.'};
    return reply({method:'sendMessage',chat_id:m.chat.id,text:'SameReply · '+(Object.hasOwn(closed,locale) ? closed[locale] : closed.en)});
  }
  const buyer = await sign(env.LICENSE_SECRET,'buyer:'+m.from.id);
  const row = await env.LICENSES.prepare(`SELECT id,key_hash FROM samereply_subscriptions
    WHERE buyer_hash=? AND expires_at>?`).bind(buyer,now).first();
  const lang = Object.hasOwn(messages,locale) ? locale : 'en';
  const [title,help,missing] = messages[lang];
  if (!row) return reply({method:'sendMessage',chat_id:m.chat.id,text:missing});
  const [label,,hint] = activationCopy[lang];
  // A link requested by the app also requires proof from that installation.
  // The fixed link in the Tribute receipt has no prior desktop session.
  const payload = (challenge ? 'b' : 'u')+(Math.floor(now/1000)+600)+'.'+row.key_hash;
  const mac = await sign(env.LICENSE_SECRET,'open:'+payload+':'+(challenge || ''));
  const url = 'https://samereply.com/api/license/open?lang='+lang+'#'+payload+'.'+mac;
  const text = hint+'\n\n'+title+':\n<code>'+await issueKey(env,row.id)+'</code>\n\n'+help;
  return reply({method:'sendMessage',chat_id:m.chat.id,text,parse_mode:'HTML',
    reply_markup:{inline_keyboard:[[{text:label,url}]]}});
}

async function license(env,action,{key,installation,ticket},now,http,local) {
  if (typeof installation !== 'string' || !/^[0-9a-f]{64}$/.test(installation)) return reply({status:'invalid'});
  const installationHash = await digest(installation);
  let keyHash, stale = false;
  if (ticket !== undefined) {
    const parts = typeof ticket === 'string' && linkPattern.exec(ticket);
    if (!parts || action !== 'activate' || key !== undefined) return reply({status:'invalid'});
    const [,mode,expires,hash,signature] = parts;
    const mac = Uint8Array.from(signature.match(/../g),part => parseInt(part,16));
    const signed = 'open:'+mode+expires+'.'+hash+':'+(mode === 'b' ? installationHash : '');
    if (!await crypto.subtle.verify('HMAC',await keyFor(env.LICENSE_SECRET,'verify'),mac,bytes(signed)))
      return reply({status:'invalid'});
    keyHash = hash;
    stale = now >= Number(expires)*1000;
  } else {
    if (action === 'activate' && typeof key === 'string' && !/^SRP?-/i.test(key)) return redeemWord(env,key,installationHash,now);
    if (typeof key !== 'string' || !/^SRP?-[0-9a-f]{32}$/.test(key)) return reply({status:'invalid'});
    keyHash = await digest(key);
  }
  if (key?.startsWith('SRP-')) {
    if (action === 'activate') {
      // Claim and start the clock in one write. A retry cannot restart a trial.
      await env.LICENSES.prepare(`UPDATE OR IGNORE samereply_promos SET installation_hash=?,activated_at=?
        WHERE key_hash=? AND installation_hash IS NULL AND revoked_at IS NULL`).bind(installationHash,now,keyHash).run();
    }
    const row = await env.LICENSES.prepare('SELECT * FROM samereply_promos WHERE key_hash=?').bind(keyHash).first();
    if (!row) return reply({status:'invalid'});
    if (row.revoked_at != null) return reply({status:'revoked'});
    if (row.activated_at == null) return reply({status:'invalid'});
    const expiresAt = promoEnd(row);
    if (expiresAt && expiresAt <= now) return reply({status:'expired'});
    if (row.installation_hash !== installationHash) return reply({status:'used'});
    return valid(env,installationHash,expiresAt,now);
  }
  // The latest computer to enter the key keeps the subscription.
  if (action === 'activate' && !stale) {
    await env.LICENSES.prepare('UPDATE samereply_subscriptions SET installation_hash=? WHERE key_hash=?')
      .bind(installationHash,keyHash).run();
  }
  const row = await env.LICENSES.prepare('SELECT * FROM samereply_subscriptions WHERE key_hash=?').bind(keyHash).first();
  if (!row) return reply({status:'invalid'});
  // After a lost reply, only the installation that already won can recover its receipt.
  if (row.installation_hash !== installationHash) return reply({status:stale ? 'stale' : 'moved'});
  const [provider,mode,number] = row.id.split(':');
  let plan = {expiresAt:row.expires_at};
  if (provider === 'dodo') {
    if (mode !== env.DODO_MODE || !dodoReady(env,local)) return reject(503);
    plan = await cardSubscription(env,http,number,now);
    // "Cancel now" in Dodo also ends at the last paid date. A failed renewal never extends it.
    if (plan.status === 'cancelled') plan.expiresAt = row.expires_at;
    else if (plan.expiresAt && plan.expiresAt !== row.expires_at) {
      await env.LICENSES.prepare('UPDATE samereply_subscriptions SET expires_at=? WHERE id=?').bind(plan.expiresAt,row.id).run();
    }
  }
  if (action === 'manage') {
    if (provider !== 'dodo') return tributeLink(env) ? reply({url:tributeLink(env)}) : reject(403);
    if (!/^cus_[a-zA-Z0-9_-]{1,90}$/.test(plan.customer?.customer_id)) return reject(502);
    return reply({url:(await dodo(env,http,'customers/'+plan.customer.customer_id+'/customer-portal/session',{})).link});
  }
  if (plan.expiresAt <= now) return reply({status:'expired'});
  return valid(env,installationHash,plan.expiresAt,now,ticket && await issueKey(env,row.id),provider === 'tribute');
}

export async function handle(request,env,http = fetch,clock = Date.now,root = appleRoot) {
  const url = new URL(request.url);
  const local = env.DODO_MODE === 'test' && url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if ((!local && !['https://samereply.com','https://samereply.impria.app'].includes(url.origin)) || !url.pathname.startsWith('/api/license/')) return reject(404);
  const action = url.pathname.slice('/api/license/'.length);
  if (action === 'open' && request.method === 'GET') return activationPage(url.searchParams.get('lang'));
  const installed = env.LICENSES && env.LICENSE_SECRET?.length >= 32;
  const configured = installed && env.TELEGRAM_WEBHOOK_SECRET?.length >= 32 && !!env.TRIBUTE_API_KEY;
  const card = !!installed && dodoReady(env,local) && env.DODO_ENABLED === 'true' && (local || !!env.CARD_LIMIT);
  const bot = configured && /^[a-zA-Z0-9_]{2,29}bot$/i.test(env.TELEGRAM_BOT || '') ? env.TELEGRAM_BOT : null;
  if (action === 'product' && request.method === 'GET') {
    const store = env.APP_STORE_LIVE === 'true' && /^[1-9][0-9]{5,14}$/.test(env.APP_STORE_ID) ? env.APP_STORE_ID : null;
    // Versions before the subscription sold a lifetime license. Nothing is offered to them.
    return reply({enabled:false,bot,store,activationLink:!!bot,monthly:{enabled:!!bot && !!tributeLink(env),card}});
  }
  if (!installed) return reject(503);
  if (request.method !== 'POST' || !['check','activate','manage','checkout','tribute','telegram','card','card-check','apple'].includes(action)) return reject(404);
  if (action === 'telegram' && !(env.TELEGRAM_WEBHOOK_SECRET?.length >= 32)) return reject(503);
  if (action === 'card' && !card) return reject(403);
  if (action === 'card-check' && !dodoReady(env,local)) return reject(503);
  if (!configured && action === 'checkout') return reject(403);
  if (!configured && action === 'tribute') return reject(503);
  try {
    const chunks = [], limit = ['tribute','telegram'].includes(action) ? 65536 : action === 'apple' ? 16384 : action === 'card-check' ? 320 : 256;
    let size = 0;
    if (!request.body) return reject(400);
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > limit) return reject(413);
      chunks.push(chunk);
    }
    const raw = await new Blob(chunks).arrayBuffer();
    if (action === 'tribute') return await tribute(request,raw,env,clock());
    if (action === 'telegram') return await telegram(request,raw,env,configured,clock());
    const input = JSON.parse(new TextDecoder().decode(raw));
    if (action === 'apple') return await apple(env,input,clock(),root);
    if (action === 'checkout') return bot && tributeLink(env) ? reply({url:tributeLink(env)}) : reject(403);
    if (action === 'card') {
      // Limit new sessions only. Checking an existing purchase must still work.
      const key = request.headers.get('CF-Connecting-IP') || 'unknown';
      if (!local && !(await env.CARD_LIMIT.limit({key})).success) return reject(429);
      return await cardCheckout(env,http,input);
    }
    if (action === 'card-check') return await cardCheck(env,http,input,clock());
    return await license(env,action,input,clock(),http,local);
  } catch (error) { return reject(error instanceof SyntaxError ? 400 : 503); }
}

export default { fetch:(request,env) => handle(request,env) };
