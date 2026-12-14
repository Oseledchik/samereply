import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readSecret,writeSecret } from './credentials.mjs';

const endpoint = 'https://samereply.impria.app/api/license/';
const isKey = value => typeof value === 'string' && /^SRP?-[0-9a-f]{32}$/.test(value);
const isTicket = value => typeof value === 'string' && /^[bu]\d{10}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(value);
const activationPrefix = 'samereply://activate/';
export function activationTicket(url) {
  if (typeof url !== 'string' || !url.startsWith(activationPrefix)) return;
  const value = url.slice(activationPrefix.length);
  if (isTicket(value)) return value;
}
const validExpiry = value => value === null || (Number.isSafeInteger(value) && value > 0);
const validCard = data => typeof data?.session === 'string' && /^cks_[a-zA-Z0-9_-]{1,90}$/.test(data.session) &&
  typeof data.proof === 'string' && /^[a-f0-9]{64}$/.test(data.proof) &&
  typeof data.installation === 'string' && /^[a-f0-9]{64}$/.test(data.installation) &&
  ['https://checkout.dodopayments.com','https://test.checkout.dodopayments.com']
    .some(origin => data.url === origin+'/session/'+data.session);

// Kept outside the .app, chat profile and Workspace backups. Neither the secret
// used for binding nor the stored receipt is returned to the renderer.
export function createWebsiteLicense({ directory, codec, openCheckout, http = fetch, now = Date.now, version = '', os = '' }) {
  const file = join(directory,'remove-send-delay.license');
  const challengeFile = join(directory,'telegram.request');
  const cardFile = join(directory,'dodo.request');
  let pendingCard;
  let record, offer, busy = false, nextCheck = 0, unreadable = false, ended;
  const result = status => ({status,owned:record?.active === true,enabled:!!offer?.enabled,
    expiresAt:record?.active ? record.expiresAt ?? null : undefined,
    ended,delivery:!!offer?.bot,store:!!offer?.store,card:!!offer?.card,cardPending:!!pendingCard && !record?.active});
  try {
    if (!codec) throw new Error('No secure storage');
    const data = JSON.parse(readSecret(file,codec));
    const pendingLink = data.active === false && data.key === undefined && isTicket(data.ticket);
    if ((!isKey(data.key) && !pendingLink) || !/^[a-f0-9]{64}$/.test(data.installation) || typeof data.active !== 'boolean')
      throw new Error('Invalid receipt');
    if (data.active && data.key.startsWith('SRP-') && !validExpiry(data.expiresAt))
      throw new Error('Missing promo duration');
    record = data;
  } catch (error) {
    // A denied keychain prompt must never cause a second purchase or overwrite.
    unreadable = error.code !== 'ENOENT';
  }
  if (!record && !unreadable) {
    try {
      const data = JSON.parse(readSecret(cardFile,codec));
      if (!validCard(data)) throw new Error('Invalid checkout');
      pendingCard = data;
    } catch (error) { unreadable = error.code !== 'ENOENT'; }
  }

  async function query(path,input) {
    const response = await http(endpoint+path,{
      method:input ? 'POST' : 'GET',redirect:'error',signal:AbortSignal.timeout(8000),
      ...(input && {headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}),
    });
    if (response.status === 404 && !input) return null;
    if (!response.ok) throw new Error('License service unavailable');
    return response.json();
  }

  function save(value) {
    if (value) writeSecret(file,JSON.stringify(value),codec);
    else rmSync(file,{force:true});
    record = value;
  }

  function clearCard() {
    rmSync(cardFile,{force:true});
    pendingCard = undefined;
  }

  async function checkCard() {
    if (!pendingCard) return result('unavailable');
    const {session,installation,proof} = pendingCard;
    const data = await query('card-check',{session,installation,proof});
    if (data.status === 'valid' && isKey(data.key) && data.key.startsWith('SR-')) {
      save({key:data.key,installation,active:true,expiresAt:null});
      ended = undefined;
      nextCheck = now()+86400000;
      try { clearCard(); } catch { /* The saved receipt takes priority after a restart. */ }
      return result('owned');
    }
    if (['cardFailed','refunded'].includes(data.status)) clearCard();
    return result(['cardOpen','cardWaiting','cardFailed','refunded'].includes(data.status) ? data.status : 'cardUnknown');
  }

  async function openCard(dollars) {
    if (dollars !== 5 || !offer?.card) return result('unavailable');
    if (pendingCard) {
      const checked = await checkCard();
      if (checked.status !== 'cardOpen') return checked;
    } else {
      const installation = randomBytes(32).toString('hex');
      const {session,proof,url} = await query('card',{installation,dollars});
      const data = {session,proof,url,installation};
      if (!validCard(data)) return result('unavailable');
      // Never launch a checkout we couldn't recover after a crash.
      mkdirSync(directory,{recursive:true,mode:0o700});
      writeSecret(cardFile,JSON.stringify(data),codec);
      pendingCard = data;
    }
    await openCheckout(pendingCard.url);
    return result('cardOpen');
  }

  function endLicense(reason) {
    ended = reason;
    try { save(undefined); }
    catch { record = undefined; unreadable = true; }
  }

  async function validate() {
    if (!record?.active) return;
    if (record.expiresAt && now() >= record.expiresAt) return endLicense('expired');
    if (now() < nextCheck) return;
    const checked = record;
    const {key,installation} = checked;
    nextCheck = now() + 3600000;
    try {
      const data = await query('check',{key,installation});
      if (record !== checked) return;
      if (data.status === 'valid' && key.startsWith('SR-')) nextCheck = now() + 86400000;
      if (['refunded','revoked','expired'].includes(data.status)) endLicense(data.status);
    } catch { /* A confirmed purchase stays usable offline. */ }
  }

  function deliveryInstallation(create) {
    try {
      const {installation,until} = JSON.parse(readSecret(challengeFile,codec));
      if (until > now() + (create ? 600000 : 0) && /^[a-f0-9]{64}$/.test(installation)) return installation;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!create) return;
    const installation = randomBytes(32).toString('hex');
    mkdirSync(directory,{recursive:true,mode:0o700});
    writeSecret(challengeFile,JSON.stringify({installation,until:now()+3600000}),codec);
    return installation;
  }

  async function activate(key,ticket) {
    const link = isTicket(ticket);
    if (!link && !isKey(key)) return result('invalid');
    if (record && (record.key !== key || record.ticket !== ticket)) return result('pending');
    if (!record) {
      const installation = link && ticket[0] === 'b' ? deliveryInstallation(false) : randomBytes(32).toString('hex');
      if (!installation) return result('stale');
      mkdirSync(directory,{recursive:true,mode:0o700});
      // Persist first: retrying after a crash or timeout proves the same installation.
      save({key,ticket,installation,active:false});
    }
    const {installation} = record;
    const data = await query('activate',{key,ticket,installation});
    if (data.status === 'valid') {
      if (link) {
        if (!isKey(data.key) || !data.key.startsWith('SR-') ||
            createHash('sha256').update(data.key).digest('hex') !== ticket.split('.')[1]) return result('pending');
        key = data.key;
      }
      const promo = key.startsWith('SRP-');
      if (promo && !validExpiry(data.expiresAt)) return result('pending');
      const expiresAt = promo ? data.expiresAt : null;
      if (expiresAt && expiresAt <= now()) {
        endLicense('expired');
        return result('expired');
      }
      save({key,installation,active:true,expiresAt});
      if (pendingCard) try { clearCard(); } catch { /* Active receipt takes priority. */ }
      try { rmSync(challengeFile,{force:true}); } catch { /* The receipt is already safe. */ }
      ended = undefined;
      nextCheck = now() + (promo ? 3600000 : 86400000);
      return result('owned');
    }
    if (!['invalid','used','refunded','revoked','expired','stale'].includes(data.status)) return result('pending');
    save(undefined);
    return result(link && data.status === 'invalid' ? 'stale' : data.status);
  }

  let validation;
  function refresh() {
    return validation ??= validate().finally(() => { validation = null; });
  }
  async function feedback({topic,email,message,lang} = {}) {
    if (!record?.active) return {status:'license'};
    if (!['question','suggestion','bug','complaint'].includes(topic) ||
        typeof email !== 'string' || typeof message !== 'string' || !message.trim() ||
        message.length > 3000 || email.length > 254) return {status:'invalid'};
    const {key,installation} = record;
    const locale = ['ru','en','es','pt','fr'].includes(lang) ? lang : 'en';
    const response = await http('https://samereply.impria.app/api/feedback?lang='+locale,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      body:new URLSearchParams({topic,email,message,version,os,key,installation}),
    });
    return {status:({204:'sent',400:'invalid',403:'license',429:'wait'})[response.status] || 'error'};
  }
  void refresh();
  const client = {
    async request(operation,input) {
      // A native link can arrive while opening Telegram or loading the offer.
      if (operation === 'link' || (pendingCard && ['product','entitlement','card-check'].includes(operation))) {
        while (busy) await busy;
      }
      if (record?.active && record.expiresAt && now() >= record.expiresAt) endLicense('expired');
      if (operation === 'access') {
        if (pendingCard && !record && !busy) void client.request('card-check');
        void refresh();
        return result('access');
      }
      if (operation === 'entitlement') {
        await refresh();
        return result(unreadable ? 'storage' : 'access');
      }
      if (operation === 'feedback') return feedback(input).catch(() => ({status:'error'}));
      if (record?.active && operation === 'product') await refresh();
      if (record?.active) return result('owned');
      if (unreadable) return result('storage');
      if (busy) return result('unavailable');
      const lock = Promise.withResolvers();
      busy = lock.promise;
      try {
        if (operation === 'product') {
          offer = undefined;
          if (record) return await activate(record.key,record.ticket);
          const data = await query('product');
          const bot = typeof data?.bot === 'string' && /^[a-zA-Z0-9_]{2,29}bot$/i.test(data.bot) ? data.bot : null;
          const store = typeof data?.store === 'string' && /^[1-9][0-9]{5,14}$/.test(data.store) ? data.store : null;
          offer = {enabled:!!bot && data?.enabled === true,bot,store,activationLink:data?.activationLink === true,
            card:data?.card === true};
          if (pendingCard) return await checkCard();
          return result(offer.enabled || offer.card ? 'product' : 'unconfigured');
        }
        if (pendingCard && !record && (operation === 'activate' || operation === 'link')) {
          const checked = await checkCard();
          if (checked.owned || checked.status === 'cardWaiting' || checked.status === 'cardUnknown') return checked;
        }
        if (operation === 'activate') {
          const code = typeof input === 'string' ? input.trim() : '';
          return await activate(code.replace(/^(srp?)-([a-f0-9]{32})$/i,
            (_,prefix,value) => prefix.toUpperCase()+'-'+value.toLowerCase()));
        }
        if (operation === 'link') return await activate(undefined,input);
        if (record) return result('pending');
        if (operation === 'card-check') return await checkCard();
        if (operation === 'card') return await openCard(input);
        // Only construct allowlisted URLs here; never open arbitrary service data.
        if (operation === 'buy' && !pendingCard && offer?.enabled && input === 5) {
          const {linkHub} = await query('checkout',{dollars:input,linkHub:true});
          if (typeof linkHub !== 'string' || !/^https:\/\/(?:web\.)?tribute\.tg\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(linkHub)
              || linkHub.startsWith('https://web.tribute.tg/p/')) return result('unavailable');
          await openCheckout(linkHub);
          return result('checkout');
        }
        if (operation === 'delivery' && offer?.bot) {
          const start = offer.activationLink
            ? createHash('sha256').update(deliveryInstallation(true)).digest('hex') : 'license';
          await openCheckout('https://t.me/'+offer.bot+'?start='+start);
          return result('delivery');
        }
        if (operation === 'store' && offer?.store) {
          await openCheckout('https://apps.apple.com/app/id'+offer.store);
          return result('store');
        }
        return result('unavailable');
      } catch { return result(record ? 'pending' : pendingCard ? 'cardUnknown' : 'unavailable'); }
      finally { busy = false; lock.resolve(); }
    },
  };
  if (pendingCard) void client.request('card-check');
  return client;
}
