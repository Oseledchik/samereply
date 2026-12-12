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

const tiers = [5,10,20];

async function checkout(dollars,products,env,http) {
  if (env.SALES_ENABLED !== 'true' || !tiers.includes(dollars)) return reject(403);
  const id = products[tiers.indexOf(dollars)];
  const response = await http('https://tribute.tg/api/v1/products/'+id,{
    headers:{'Api-Key':env.TRIBUTE_API_KEY},redirect:'error',signal:AbortSignal.timeout(5500),
  });
  if (!response.ok) return reject(503);
  const item = await response.json();
  if (item.id !== id || item.type !== 'digital' || item.isCustom !== false ||
      item.status !== 'approved' || item.acceptCards !== true ||
      item.amount !== dollars*100 || item.currency?.toLowerCase() !== 'usd') return reject(409);
  const slug = /^https:\/\/web\.tribute\.tg\/p\/([A-Za-z0-9_-]{1,100})\/?$/.exec(item.webLink)?.[1];
  return slug ? reply({slug}) : reject(409);
}

async function tribute(request,raw,env,products) {
  const signature = request.headers.get('trbt-signature') || '';
  if (!/^[a-f0-9]{64}$/i.test(signature)) return reject(401);
  const mac = Uint8Array.from(signature.match(/../g),part => parseInt(part,16));
  if (!await crypto.subtle.verify('HMAC',await keyFor(env.TRIBUTE_API_KEY,'verify'),mac,raw)) return reject(401);
  const {name,payload:p} = JSON.parse(new TextDecoder().decode(raw));
  const refund = name === 'digital_product_refunded';
  const tier = tiers[products.indexOf(p?.product_id)];
  if ((!refund && name !== 'new_digital_product') || !tier) return reply({ok:true});
  if (!id(p.purchase_id)) return reject(400);
  if (!refund && (p.amount !== tier*100 || p.currency?.toLowerCase() !== 'usd')) return reject(422);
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
  ru:['Ваш одноразовый ключ SameReply','Настройки → Лицензия SameReply → Remove Send Delay → У меня есть ключ. Один ключ на одну установку, без переноса и восстановления. Обновления сохраняют активацию.','Не нашёл неиспользованный ключ. Если вы только что заплатили, проверьте аккаунт Telegram и повторите /start через минуту. Не платите повторно.'],
  en:['Your single-use SameReply key','Settings → SameReply license → Remove Send Delay → I have a key. One installation only. No transfers or recovery. Updates keep your activation.','No unused key found. If you just paid, check your Telegram account and retry /start in a minute. Do not pay again.'],
  es:['Tu clave de un solo uso de SameReply','Ajustes → Licencia de SameReply → Remove Send Delay → Ya tengo una clave. Una sola instalación, sin transferencia ni recuperación. La activación se conserva al actualizar.','No encontré una clave sin usar. Si acabás de pagar, revisá tu cuenta de Telegram y probá /start en un minuto. No vuelvas a pagar.'],
  pt:['Sua chave de uso único do SameReply','Configurações → Licença do SameReply → Remove Send Delay → Já tenho uma chave. Uma instalação, sem transferência ou recuperação. As atualizações mantêm a ativação.','Nenhuma chave disponível. Se acabou de pagar, confira a conta do Telegram e tente /start em um minuto. Não pague novamente.'],
  fr:['Votre clé SameReply à usage unique','Paramètres → Licence SameReply → Remove Send Delay → J’ai déjà une clé. Une seule installation, sans transfert ni récupération. Les mises à jour conservent l’activation.','Aucune clé inutilisée. Si vous venez de payer, vérifiez votre compte Telegram et réessayez /start dans une minute. Ne payez pas à nouveau.'],
};

async function telegram(request,raw,env,ready) {
  const token = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (!token || !await crypto.subtle.verify('HMAC',await keyFor(env.LICENSE_SECRET,'verify'),
    await crypto.subtle.sign('HMAC',await keyFor(env.LICENSE_SECRET,'sign'),bytes(env.TELEGRAM_WEBHOOK_SECRET)),bytes(token))) return reject(401);
  const {message:m} = JSON.parse(new TextDecoder().decode(raw));
  if (m?.chat?.type !== 'private' || !id(m.from?.id) || m.from.id !== m.chat.id ||
      !/^\/start(?: license)?$/.test(m.text)) return reply({ok:true});
  const locale = m.from.language_code?.split('-')[0];
  if (!ready) {
    const closed = {ru:'Продажи ещё не открыты.',en:'Sales are not open yet.',es:'Las ventas todavía no están abiertas.',
      pt:'As vendas ainda não foram abertas.',fr:'Les ventes ne sont pas encore ouvertes.'};
    return reply({method:'sendMessage',chat_id:m.chat.id,text:'SameReply · '+(Object.hasOwn(closed,locale) ? closed[locale] : closed.en)});
  }
  const buyer = await sign(env.LICENSE_SECRET,'buyer:'+m.from.id);
  const row = await env.LICENSES.prepare(`SELECT purchase_id FROM samereply_purchases
    WHERE buyer_hash=? AND refunded=0 AND installation_hash IS NULL ORDER BY rowid DESC LIMIT 1`).bind(buyer).first();
  const [title,help,missing] = Object.hasOwn(messages,locale) ? messages[locale] : messages.en;
  const text = row ? title+':\n<code>'+await issueKey(env,row.purchase_id)+'</code>\n\n'+help : missing;
  return reply({method:'sendMessage',chat_id:m.chat.id,text,parse_mode:'HTML'});
}

async function license(env,action,{key,installation}) {
  if (typeof key !== 'string' || !/^SR-[0-9a-f]{32}$/.test(key) ||
      typeof installation !== 'string' || !/^[0-9a-f]{64}$/.test(installation)) return reply({status:'invalid'});
  const keyHash = await digest(key), installationHash = await digest(installation);
  if (action === 'activate') {
    // Only the first competing installation can claim the key. Same-install retries
    // are safe even if the response to a successful activation was lost.
    await env.LICENSES.prepare(`UPDATE OR IGNORE samereply_purchases SET installation_hash=?
      WHERE key_hash=? AND installation_hash IS NULL AND refunded=0`).bind(installationHash,keyHash).run();
  }
  const row = await env.LICENSES.prepare('SELECT refunded,installation_hash FROM samereply_purchases WHERE key_hash=?')
    .bind(keyHash).first();
  if (!row) return reply({status:'invalid'});
  if (row.refunded) return reply({status:'refunded'});
  if (!row.installation_hash) return reply({status:'invalid'});
  return reply({status:row.installation_hash === installationHash ? 'valid' : 'used'});
}

export async function handle(request,env,http = fetch) {
  const url = new URL(request.url);
  if (url.origin !== 'https://samereply.impria.app' || !url.pathname.startsWith('/api/license/')) return reject(404);
  const action = url.pathname.slice('/api/license/'.length);
  const products = tiers.map(tier => Number(env['TRIBUTE_PRODUCT_'+tier]));
  const installed = env.LICENSES && env.LICENSE_SECRET?.length >= 32 && env.TELEGRAM_WEBHOOK_SECRET?.length >= 32;
  const configured = installed && env.TRIBUTE_API_KEY && products.every(id) && new Set(products).size === tiers.length;
  const bot = configured && /^[a-zA-Z0-9_]{2,29}bot$/i.test(env.TELEGRAM_BOT || '') ? env.TELEGRAM_BOT : null;
  if (action === 'product' && request.method === 'GET') {
    const store = env.APP_STORE_LIVE === 'true' && /^[1-9][0-9]{5,14}$/.test(env.APP_STORE_ID) ? env.APP_STORE_ID : null;
    return reply({enabled:!!bot && env.SALES_ENABLED === 'true',bot,store});
  }
  if (!installed) return reject(503);
  if (request.method !== 'POST' || !['check','activate','checkout','tribute','telegram'].includes(action)) return reject(404);
  if (!configured && action === 'checkout') return reject(403);
  if (!configured && action === 'tribute') return reject(503);
  try {
    const chunks = [], limit = ['tribute','telegram'].includes(action) ? 65536 : 256;
    let size = 0;
    if (!request.body) return reject(400);
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > limit) return reject(413);
      chunks.push(chunk);
    }
    const raw = await new Blob(chunks).arrayBuffer();
    if (action === 'tribute') return await tribute(request,raw,env,products);
    if (action === 'telegram') return await telegram(request,raw,env,configured);
    const input = JSON.parse(new TextDecoder().decode(raw));
    if (action === 'checkout') return bot ? await checkout(input.dollars,products,env,http) : reject(503);
    return await license(env,action,input);
  } catch (error) { return reject(error instanceof SyntaxError ? 400 : 503); }
}

export default { fetch:(request,env) => handle(request,env) };
