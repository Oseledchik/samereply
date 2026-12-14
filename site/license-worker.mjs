// Separate Worker for samereply.impria.app/api/license/*; never needs access to the support inbox.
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
// Only these three listings grant Plus. The separate comparison listing is not for sale.
const tributePlus = new Map([
  [192054,{name:'Standard', cents:500}],
  [192056,{name:'Supporter', cents:1000}],
  [192057,{name:'Patron', cents:2000}],
]);

function linkHub(env) {
  const url = env.TRIBUTE_LINKHUB_URL;
  if (env.SALES_ENABLED !== 'true' || typeof url !== 'string') return;
  if (/^https:\/\/(?:web\.)?tribute\.tg\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(url) &&
      !url.startsWith('https://web.tribute.tg/p/')) return url;
}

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
const paymentId = value => typeof value === 'string' && /^pay_[a-zA-Z0-9_-]{1,90}$/.test(value);
const cardProof = (env,session,installation) =>
  ['checkout',env.DODO_MODE,env.DODO_BRAND_ID,env.DODO_PRODUCT_ID,session,installation].join(':');

// Only the server-side payment receipt can authorize a free checkout.
// Dodo reports an array for stacked discounts and a single ID on older receipts.
function matchesCardPrice(env,payment) {
  const cents = priceUSD*100;
  if (payment.currency !== 'USD') return false;
  if (payment.total_amount === cents ||
      (Number.isSafeInteger(payment.tax) && payment.tax > 0 && payment.total_amount === cents+payment.tax)) return true;
  const expected = env.DODO_PLUS_DISCOUNT_ID;
  if (payment.total_amount !== 0 || !expected || (payment.tax ?? 0) !== 0) return false;
  const {discount_id,discounts} = payment;
  if (discount_id != null && discount_id !== expected) return false;
  if (discounts == null || (Array.isArray(discounts) && !discounts.length)) return discount_id === expected;
  if (!Array.isArray(discounts) || discounts.length !== 1) return false;
  const offer = discounts[0];
  return offer?.discount_id === expected && offer.type === 'percentage' && offer.amount === 10000 &&
    offer.usage_limit === 1 && offer.restricted_to?.length === 1 && offer.restricted_to[0] === env.DODO_PRODUCT_ID;
}

async function cardCheckout(env,http,{installation,dollars}) {
  if (dollars !== priceUSD || typeof installation !== 'string' || !/^[a-f0-9]{64}$/.test(installation)) return reject(400);
  const product = await dodo(env,http,'products/'+env.DODO_PRODUCT_ID);
  const price = product.price;
  if (product.product_id !== env.DODO_PRODUCT_ID || product.brand_id !== env.DODO_BRAND_ID ||
      product.is_recurring !== false || product.license_key_enabled !== false || product.pricing_mode === 'by_country' ||
      price?.type !== 'one_time_price' || price.price !== priceUSD*100 || price.currency !== 'USD' ||
      price.pay_what_you_want || price.purchasing_power_parity || price.discount || price.discount_bps) return reject(409);
  const {session_id:session,checkout_url:url} = await dodo(env,http,'checkouts',{
    product_cart:[{product_id:product.product_id,quantity:1}],billing_currency:'USD',
    allowed_payment_method_types:['credit','debit'],
    feature_flags:{allow_currency_selection:false,allow_discount_code:!!env.DODO_PLUS_DISCOUNT_ID,allow_editing_addons:false},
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
  const item = p.product_cart?.[0];
  if (p.checkout_session_id !== session || p.status !== 'succeeded' || p.subscription_id || p.subscription_ids?.length ||
      p.product_cart?.length !== 1 || item?.product_id !== env.DODO_PRODUCT_ID || item.quantity !== 1 ||
      !matchesCardPrice(env,p)) return reject(409);
  if (p.refund_status === 'full') return reply({status:'refunded'});
  if (p.refund_status || p.disputes?.length || p.refunds?.some(r => r.status !== 'failed')) return reject(409);
  const purchase = 'dodo:'+env.DODO_MODE+':'+p.payment_id;
  const key = await issueKey(env,purchase);
  const hash = await digest(installation);
  // Bind atomically. A retry after a lost response may recover only the same receipt.
  await env.LICENSES.prepare(`INSERT INTO samereply_purchases (purchase_id,product_id,key_hash,installation_hash)
    VALUES (?,?,?,?) ON CONFLICT(purchase_id) DO NOTHING`)
    .bind(purchase,item.product_id,await digest(key),hash).run();
  const row = await env.LICENSES.prepare('SELECT installation_hash,refunded FROM samereply_purchases WHERE purchase_id=?')
    .bind(purchase).first();
  if (row?.installation_hash !== hash) return reject(409);
  return row.refunded ? reply({status:'refunded'}) : reply({status:'valid',key});
}

async function readProduct(product,env,http,catalog=false) {
  if (!id(product) || !env.TRIBUTE_API_KEY) return {error:'нет настроек товара'};
  const path = catalog ? '?type=digital&size=100&page=1&desc=true' : '/'+product;
  try {
    const response = await http('https://tribute.tg/api/v1/products'+path,{
      headers:{'Api-Key':env.TRIBUTE_API_KEY,'Cache-Control':'no-cache'},redirect:'manual',signal:AbortSignal.timeout(5500),
    });
    if (!response.ok) return {error:'HTTP '+response.status};
    const body = await response.json();
    if (catalog && !Array.isArray(body?.rows)) return {error:'неожиданный формат'};
    const matches = row => row?.id === product || row?.id === String(product);
    const item = catalog ? body.rows.find(matches) : body;
    if (!matches(item)) return {error:catalog ? 'товар не найден' : 'не совпал номер товара'};
    return {item};
  } catch (e) {
    return {error:e instanceof SyntaxError ? 'неверный формат' : e?.name === 'TimeoutError' ? 'тайм-аут' : 'ошибка связи'};
  }
}

async function moderation(product,env,http) {
  // Tribute also returns "new" for a live card. Do not infer moderation from its availability.
  const labels = {new:'Статус не описан в документации',pending:'На проверке',approved:'Одобрен',rejected:'Отклонён'};
  const errors = [];
  for (const catalog of [false,true]) {
    const {item,error} = await readProduct(product,env,http,catalog);
    const status = item?.status;
    if (typeof status === 'string' && Object.hasOwn(labels,status))
      return labels[status]+' ('+status+')'+(catalog ? ' · по каталогу' : '');
    const reason = typeof status === 'string' && /^[a-z_]{1,24}$/i.test(status)
      ? 'неизвестный статус: '+status : 'нет статуса';
    errors.push((catalog ? 'каталог: ' : 'карточка: ')+(error || reason));
    if (!id(product) || !env.TRIBUTE_API_KEY || ['HTTP 401','HTTP 403','HTTP 429','тайм-аут'].includes(error)) break;
  }
  return 'Не удалось получить статус ('+errors.join('; ')+').';
}

async function checkout(input,env,http) {
  const hub = linkHub(env);
  if (!hub || input?.dollars !== priceUSD) return reject(403);
  // Older clients only know the fixed $5 checkout and a single product slug.
  const listings = [...tributePlus].filter(([,offer])=>input.linkHub === true || offer.cents === priceUSD*100);
  const results = await Promise.all(listings.map(([number])=>readProduct(number,env,http)));
  let standard;
  for (const {item} of results) {
    if (!item) return reject(503);
    const offer = tributePlus.get(item.id);
    const slug = /^https:\/\/web\.tribute\.tg\/p\/([A-Za-z0-9_-]{1,100})\/?$/.exec(item.webLink)?.[1];
    if (!offer || !slug || item.type !== 'digital' || item.isCustom !== false ||
        item.status !== 'approved' || item.acceptCards !== true ||
        item.amount !== offer.cents || item.currency?.toLowerCase() !== 'usd') return reject(409);
    if (offer.cents === priceUSD*100) standard = slug;
  }
  return reply(input.linkHub === true ? {linkHub:hub} : {slug:standard});
}

async function tribute(request,raw,env) {
  const signature = request.headers.get('trbt-signature') || '';
  if (!/^[a-f0-9]{64}$/i.test(signature)) return reject(401);
  const mac = Uint8Array.from(signature.match(/../g),part => parseInt(part,16));
  if (!await crypto.subtle.verify('HMAC',await keyFor(env.TRIBUTE_API_KEY,'verify'),mac,raw)) return reject(401);
  const {name,payload:p} = JSON.parse(new TextDecoder().decode(raw));
  const refund = name === 'digital_product_refunded';
  const offer = tributePlus.get(p?.product_id);
  // Accept refunds on the previous listing, but do not issue new licenses for it.
  const oldRefund = refund && id(p?.product_id) && p.product_id === Number(env.TRIBUTE_PRODUCT_5);
  if ((!refund && name !== 'new_digital_product') || (!offer && !oldRefund)) return reply({ok:true});
  if (!id(p.purchase_id)) return reject(400);
  if (!refund && (p.amount !== offer.cents || p.currency?.toLowerCase() !== 'usd')) return reject(422);
  // An email-only checkout has no verified Telegram identity. Never guess a match.
  const buyer = id(p.telegram_user_id) ? await sign(env.LICENSE_SECRET,'buyer:'+p.telegram_user_id) : null;
  const purchase = String(p.purchase_id);
  const hash = await digest(await issueKey(env,purchase));
  // Refunds win even if the notification arrives first. Retries never reset a binding.
  await env.LICENSES.prepare(`INSERT INTO samereply_purchases (purchase_id,product_id,buyer_hash,key_hash,refunded)
    VALUES (?,?,?,?,?) ON CONFLICT(purchase_id) DO UPDATE SET refunded=1
    WHERE excluded.refunded=1 AND product_id=excluded.product_id`)
    .bind(purchase,p.product_id,buyer,hash,refund ? 1 : 0).run();
  return reply({ok:true});
}

const messages = {
  ru:['Ваш одноразовый ключ SameReply','Настройки → Лицензия SameReply → Ключ или промокод. Один ключ на одну установку, без переноса и восстановления. Обновления сохраняют активацию.','Не нашёл неиспользованный ключ. Если вы только что заплатили, проверьте аккаунт Telegram и повторите /start через минуту. Не платите повторно.'],
  en:['Your single-use SameReply key','Settings → SameReply license → Key or promo code. One installation only. No transfers or recovery. Updates keep your activation.','No unused key found. If you just paid, check your Telegram account and retry /start in a minute. Do not pay again.'],
  es:['Tu clave de un solo uso de SameReply','Ajustes → Licencia de SameReply → Clave o código promocional. Una sola instalación, sin transferencia ni recuperación. La activación se conserva al actualizar.','No encontré una clave sin usar. Si acabás de pagar, revisá tu cuenta de Telegram y probá /start en un minuto. No vuelvas a pagar.'],
  pt:['Sua chave de uso único do SameReply','Configurações → Licença do SameReply → Chave ou código promocional. Uma instalação, sem transferência ou recuperação. As atualizações mantêm a ativação.','Nenhuma chave disponível. Se acabou de pagar, confira a conta do Telegram e tente /start em um minuto. Não pague novamente.'],
  fr:['Votre clé SameReply à usage unique','Paramètres → Licence SameReply → Clé ou code promo. Une seule installation, sans transfert ni récupération. Les mises à jour conservent l’activation.','Aucune clé inutilisée. Si vous venez de payer, vérifiez votre compte Telegram et réessayez /start dans une minute. Ne payez pas à nouveau.'],
};

// Telegram accepts HTTPS buttons, not a native scheme. Only the desktop app
// redeems the ticket: loading or previewing this page cannot bind a purchase.
const activationCopy = {
  ru:['Активировать SameReply','Открыть SameReply','Спасибо за покупку SameReply Plus! Нажмите кнопку ниже на том компьютере, где хотите пользоваться Plus. Кнопка действует 10 минут. Если вы на телефоне, введите ключ вручную на компьютере.','Если приложение не открылось, нажмите кнопку ниже и разрешите браузеру открыть SameReply.','На телефоне или в старой версии используйте ключ из сообщения бота в настройках SameReply на компьютере.'],
  en:['Activate SameReply','Open SameReply','Thank you for buying SameReply Plus! Click the button below on the computer you want to activate. The button works for 10 minutes. On your phone? Enter the key manually on your computer.','If the app did not launch, click below and allow your browser to open SameReply.','On a phone or with an older version, enter the key from the bot in SameReply settings on your computer.'],
  es:['Activar SameReply','Abrir SameReply','¡Gracias por comprar SameReply Plus! Hacé clic en el botón de abajo en la computadora que querés activar. El botón funciona durante 10 minutos. Si estás en el celular, ingresá la clave a mano en la computadora.','Si la aplicación no se abrió, hacé clic abajo y permití que el navegador abra SameReply.','Si estás en el celular o usás una versión anterior, ingresá la clave del bot en los ajustes de SameReply en tu computadora.'],
  pt:['Ativar SameReply','Abrir SameReply','Obrigado por comprar o SameReply Plus! Clique no botão abaixo no computador que deseja ativar. O botão funciona por 10 minutos. Se estiver no celular, digite a chave manualmente no computador.','Se o aplicativo não abriu, clique abaixo e permita que o navegador abra o SameReply.','Se estiver no celular ou usando uma versão antiga, insira a chave do bot nas configurações do SameReply no computador.'],
  fr:['Activer SameReply','Ouvrir SameReply','Merci pour votre achat de SameReply Plus ! Cliquez sur le bouton ci-dessous sur l’ordinateur à activer. Le bouton fonctionne pendant 10 minutes. Sur téléphone, saisissez la clé manuellement sur votre ordinateur.','Si l’application ne s’est pas ouverte, cliquez ci-dessous et autorisez le navigateur à ouvrir SameReply.','Sur téléphone ou avec une ancienne version, saisissez la clé du bot dans les paramètres de SameReply sur votre ordinateur.'],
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

const day = 86400000;
const promoEnd = row => row.days && row.activated_at != null ? row.activated_at + row.days*day : null;
const promoCode = async (env,seed) => 'SRP-'+(await sign(env.LICENSE_SECRET,'gift:'+seed)).slice(0,32);
const duration = days => days ? days+' дней' : 'Бессрочно';
const stamp = ms => new Date(ms).toISOString().slice(0,16).replace('T',' ')+' UTC';

async function promoAdmin(env,m,now) {
  const menu = [['Создать промокод'],['Мои промокоды','Аннулировать код']];
  const send = (text,rows = menu) => reply({method:'sendMessage',chat_id:m.chat.id,text,parse_mode:'HTML',
    reply_markup:{keyboard:rows.map(row=>row.map(text=>({text}))),resize_keyboard:true}});
  const db = env.LICENSES;
  const text = m.text;
  const terms = [7,30,0];
  if (text === 'Создать промокод') {
    return send('На какой срок отключить задержку? Срок начнётся с активации.',[terms.map(duration),['Отмена']]);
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
    const {results} = await db.prepare('SELECT id,days,issued_at,activated_at,revoked_at FROM samereply_promos WHERE id < ? ORDER BY id DESC LIMIT 11')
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
    if (!confirm) return send('SameReply · Промокоды для версии с сайта. Один код на одну установку.');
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

async function telegram(request,raw,env,ready,now,http) {
  const token = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (!token || !await crypto.subtle.verify('HMAC',await keyFor(env.LICENSE_SECRET,'verify'),
    await crypto.subtle.sign('HMAC',await keyFor(env.LICENSE_SECRET,'sign'),bytes(env.TELEGRAM_WEBHOOK_SECRET)),bytes(token))) return reject(401);
  const {message:m} = JSON.parse(new TextDecoder().decode(raw));
  if (m?.chat?.type !== 'private' || !id(m.from?.id) || m.from.id !== m.chat.id ||
      m.from.is_bot || m.forward_origin || typeof m.text !== 'string') return reply({ok:true});
  const challenge = /^\/start ([a-f0-9]{64})$/.exec(m.text)?.[1];
  if (env.TELEGRAM_ADMIN_ID === String(m.from.id) && m.text !== '/start license' && !challenge) {
    if (m.text === '/status') {
      const product = Number(env.TRIBUTE_PRODUCT_5);
      const listings = Array.from(tributePlus,([number,offer])=>[number,offer.name]);
      if (id(product) && !tributePlus.has(product)) listings.unshift([product,'SameReply Plus']);
      const lines = await Promise.all(listings.map(async ([number,name]) => {
        const title = id(number) ? name+' №'+number : name;
        return title+': '+await moderation(number,env,http);
      }));
      const sales = ready && linkHub(env) ? 'включены' : 'выключены';
      return reply({method:'sendMessage',chat_id:m.chat.id,
        text:'Tribute\n'+lines.join('\n')+'\nПродажи через Tribute в приложении: '+sales+'.'});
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
  const row = await env.LICENSES.prepare(`SELECT purchase_id,key_hash FROM samereply_purchases
    WHERE buyer_hash=? AND refunded=0 AND installation_hash IS NULL ORDER BY rowid DESC LIMIT 1`).bind(buyer).first();
  const lang = Object.hasOwn(messages,locale) ? locale : 'en';
  const [title,help,missing] = messages[lang];
  if (!row) return reply({method:'sendMessage',chat_id:m.chat.id,text:missing});
  const [label,,hint] = activationCopy[lang];
  // A link requested by the app also requires proof from that installation.
  // The fixed link in the Tribute receipt has no prior desktop session.
  const payload = (challenge ? 'b' : 'u')+(Math.floor(now/1000)+600)+'.'+row.key_hash;
  const mac = await sign(env.LICENSE_SECRET,'open:'+payload+':'+(challenge || ''));
  const url = 'https://samereply.impria.app/api/license/open?lang='+lang+'#'+payload+'.'+mac;
  const text = hint+'\n\n'+title+':\n<code>'+await issueKey(env,row.purchase_id)+'</code>\n\n'+help;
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
    return reply({status:'valid',expiresAt});
  }
  if (action === 'activate' && !stale) {
    // Only the first competing installation can claim the key. Same-install retries
    // are safe even if the response to a successful activation was lost.
    await env.LICENSES.prepare(`UPDATE OR IGNORE samereply_purchases SET installation_hash=?
      WHERE key_hash=? AND installation_hash IS NULL AND refunded=0`).bind(installationHash,keyHash).run();
  }
  const row = await env.LICENSES.prepare('SELECT purchase_id,refunded,installation_hash FROM samereply_purchases WHERE key_hash=?')
    .bind(keyHash).first();
  if (!row) return reply({status:'invalid'});
  if (row.refunded) return reply({status:'refunded'});
  if (!row.installation_hash) return reply({status:stale ? 'stale' : 'invalid'});
  if (row.installation_hash !== installationHash) return reply({status:'used'});
  if (row.purchase_id.startsWith('dodo:')) {
    const [,mode,id] = row.purchase_id.split(':');
    if (mode !== env.DODO_MODE || !paymentId(id) || !dodoReady(env,local)) return reject(503);
    const payment = await cardPayment(env,http,id);
    if (payment.refund_status === 'full') {
      await env.LICENSES.prepare('UPDATE samereply_purchases SET refunded=1 WHERE purchase_id=?').bind(row.purchase_id).run();
      return reply({status:'refunded'});
    }
    if (payment.status !== 'succeeded') return reject(503);
  }
  // After a lost reply, only the installation that already won can recover its receipt.
  return reply({status:'valid',...(ticket && {key:await issueKey(env,row.purchase_id)})});
}

export async function handle(request,env,http = fetch,clock = Date.now) {
  const url = new URL(request.url);
  const local = env.DODO_MODE === 'test' && url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if ((!local && url.origin !== 'https://samereply.impria.app') || !url.pathname.startsWith('/api/license/')) return reject(404);
  const action = url.pathname.slice('/api/license/'.length);
  if (action === 'open' && request.method === 'GET') return activationPage(url.searchParams.get('lang'));
  const installed = env.LICENSES && env.LICENSE_SECRET?.length >= 32;
  const configured = installed && env.TELEGRAM_WEBHOOK_SECRET?.length >= 32 && !!env.TRIBUTE_API_KEY;
  const card = !!installed && dodoReady(env,local) && env.DODO_ENABLED === 'true' && (local || !!env.CARD_LIMIT);
  const bot = configured && /^[a-zA-Z0-9_]{2,29}bot$/i.test(env.TELEGRAM_BOT || '') ? env.TELEGRAM_BOT : null;
  if (action === 'product' && request.method === 'GET') {
    const store = env.APP_STORE_LIVE === 'true' && /^[1-9][0-9]{5,14}$/.test(env.APP_STORE_ID) ? env.APP_STORE_ID : null;
    return reply({enabled:!!bot && !!linkHub(env),bot,store,activationLink:!!bot,...(card && {card:true})});
  }
  if (!installed) return reject(503);
  if (request.method !== 'POST' || !['check','activate','checkout','tribute','telegram','card','card-check'].includes(action)) return reject(404);
  if (action === 'telegram' && !(env.TELEGRAM_WEBHOOK_SECRET?.length >= 32)) return reject(503);
  if (action === 'card' && !card) return reject(403);
  if (action === 'card-check' && !dodoReady(env,local)) return reject(503);
  if (!configured && action === 'checkout') return reject(403);
  if (!configured && action === 'tribute') return reject(503);
  try {
    const chunks = [], limit = ['tribute','telegram'].includes(action) ? 65536 : action === 'card-check' ? 320 : 256;
    let size = 0;
    if (!request.body) return reject(400);
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > limit) return reject(413);
      chunks.push(chunk);
    }
    const raw = await new Blob(chunks).arrayBuffer();
    if (action === 'tribute') return await tribute(request,raw,env);
    if (action === 'telegram') return await telegram(request,raw,env,configured,clock(),http);
    const input = JSON.parse(new TextDecoder().decode(raw));
    if (action === 'checkout') return bot ? await checkout(input,env,http) : reject(503);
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
