import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readSecret,writeSecret } from './credentials.mjs';

const endpoint = 'https://samereply.com/api/license/';
const isKey = value => typeof value === 'string' && /^SRP?-[0-9a-f]{32}$/.test(value);
// A blogger's promo word. The service decides which words work, so a new one needs no release.
const isWord = value => typeof value === 'string' && /^[\p{L}\p{M}\p{N} ]{4,60}$/u.test(value);
const isTicket = value => typeof value === 'string' && /^[bu]\d{10}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(value);
const activationPrefix = 'samereply://activate/';
export function activationTicket(url) {
  if (typeof url !== 'string' || !url.startsWith(activationPrefix)) return;
  const value = url.slice(activationPrefix.length);
  if (isTicket(value)) return value;
}
export const isPass = value => typeof value === 'string' && /^[a-f0-9]{32}\.\d{13}\.[a-f0-9]{128}$/.test(value);
const isTribute = value => typeof value === 'string' &&
  /^https:\/\/(?:(?:web\.)?tribute\.tg|t\.me\/tribute)\/[A-Za-z0-9_\/?=-]+$/.test(value);
const validExpiry = value => value === null || (Number.isSafeInteger(value) && value > 0);
const validCard = data => typeof data?.session === 'string' && /^cks_[a-zA-Z0-9_-]{1,90}$/.test(data.session) &&
  typeof data.proof === 'string' && /^[a-f0-9]{64}$/.test(data.proof) &&
  typeof data.installation === 'string' && /^[a-f0-9]{64}$/.test(data.installation) &&
  ['https://checkout.dodopayments.com','https://test.checkout.dodopayments.com']
    .some(origin => data.url === origin+'/session/'+data.session);

// In-app support, for either kind of purchase: the site checks the proof before mailing.
export async function sendFeedback(http,{topic,email,message,lang} = {},proof) {
  if (!['question','suggestion','bug','complaint'].includes(topic) ||
      typeof email !== 'string' || typeof message !== 'string' || !message.trim() ||
      message.length > 3000 || email.length > 254) return {status:'invalid'};
  const locale = ['ru','en','es','pt','fr'].includes(lang) ? lang : 'en';
  const response = await http('https://samereply.com/api/feedback?lang='+locale,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    body:new URLSearchParams({topic,email,message,...proof}),
  });
  return {status:({204:'sent',400:'invalid',403:'license',429:'wait'})[response.status] || 'error'};
}

// Kept outside the .app, chat profile and Workspace backups. Neither the secret
// used for binding nor the stored receipt is returned to the renderer.
export function createWebsiteLicense({ directory, codec, openCheckout, http = fetch, now = Date.now, version = '', os = '', onChange }) {
  const file = join(directory,'remove-send-delay.license');
  const challengeFile = join(directory,'telegram.request');
  const cardFile = join(directory,'dodo.request');
  let pendingCard;
  let record, offer, busy = false, paying = false, nextCheck = 0, unreadable = false, ended;
  const subscribed = () => !!record?.active && record.key.startsWith('SR-');
  // Paid until a date saved here: no network is needed until then.
  const live = () => !!record?.active && (record.expiresAt === null || now() < record.expiresAt);
  const result = status => ({status,owned:live(),enabled:!!offer?.enabled,
    expiresAt:live() ? record.expiresAt : undefined,subscription:live() && subscribed(),prepaid:subscribed() && !!record.prepaid,
    ended:subscribed() && !live() ? 'lapsed' : ended,
    delivery:!!offer?.bot,store:!!offer?.store,card:!!offer?.card,cardPending:!!pendingCard && !live()});
  try {
    if (!codec) throw new Error('No secure storage');
    const data = JSON.parse(readSecret(file,codec));
    const pendingLink = data.active === false && data.key === undefined && isTicket(data.ticket);
    if ((!isKey(data.key) && !pendingLink) || !/^[a-f0-9]{64}$/.test(data.installation) || typeof data.active !== 'boolean')
      throw new Error('Invalid receipt');
    if (data.active && data.key.startsWith('SRP-') && !validExpiry(data.expiresAt))
      throw new Error('Missing promo duration');
    // A key from before the subscription has no date: ask the service first.
    if (data.active && data.key.startsWith('SR-') && !data.expiresAt) data.expiresAt = 1;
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
    onChange?.();
  }
  const saveValid = (key,installation,data) =>
    save({key,installation,active:true,expiresAt:data.expiresAt,...(data.prepaid === true && {prepaid:true}),...(isPass(data.pass) && {pass:data.pass})});

  function clearCard() {
    rmSync(cardFile,{force:true});
    pendingCard = undefined;
  }

  async function checkCard() {
    if (!pendingCard) return result('unavailable');
    const {session,installation,proof} = pendingCard;
    const data = await query('card-check',{session,installation,proof});
    if (data.status === 'valid' && isKey(data.key) && data.key.startsWith('SR-') && data.expiresAt > now()) {
      saveValid(data.key,installation,data);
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
    catch { record = undefined; unreadable = true; onChange?.(); }
  }

  async function validate() {
    if (!record?.active) return;
    if (!live() && !subscribed()) return endLicense('expired');
    if (now() < nextCheck) return;
    const checked = record;
    const {key,installation} = checked;
    // Once a day while the service says it is valid. A failed or lapsed check repeats hourly and resumes by itself.
    nextCheck = now() + 3600000;
    try {
      const data = await query('check',{key,installation});
      if (record !== checked) return;
      if (data.status === 'valid' && validExpiry(data.expiresAt)) {
        nextCheck = now() + 86400000;
        if (data.expiresAt !== checked.expiresAt || data.pass !== checked.pass) saveValid(key,installation,data);
      } else if (data.status === 'expired' && subscribed()) {
        if (live()) save({...checked,expiresAt:1,pass:undefined});
      } else if (['invalid','moved','revoked','expired'].includes(data.status)) endLicense(data.status);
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

  // Nothing is saved until the service answers with a personal code, so a typo leaves no trace.
  async function redeem(word) {
    const lapsed = record?.active && !live();
    if (record && !lapsed) return result('pending');
    const installation = randomBytes(32).toString('hex');
    const data = await query('activate',{key:word,installation});
    if (data.status === 'valid' && isKey(data.key) && data.key.startsWith('SRP-') && data.expiresAt > now()) {
      mkdirSync(directory,{recursive:true,mode:0o700});
      saveValid(data.key,installation,data);
      if (pendingCard) try { clearCard(); } catch { /* Active receipt takes priority. */ }
      ended = undefined;
      nextCheck = now() + 86400000;
      return result('owned');
    }
    return result(['invalid','revoked','expired'].includes(data.status) ? data.status : 'unavailable');
  }

  async function activate(key,ticket) {
    const link = isTicket(ticket);
    if (!link && isWord(key)) return redeem(key);
    if (!link && !isKey(key)) return result('invalid');
    // A mistyped code must not erase a subscription that may still renew.
    const lapsed = record?.active && !live() && record;
    if (record && !lapsed && (record.key !== key || record.ticket !== ticket)) return result('pending');
    if (!record || lapsed) {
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
      if (!validExpiry(data.expiresAt)) return result('pending');
      if (data.expiresAt && data.expiresAt <= now()) {
        endLicense('expired');
        return result('expired');
      }
      saveValid(key,installation,data);
      if (pendingCard) try { clearCard(); } catch { /* Active receipt takes priority. */ }
      try { rmSync(challengeFile,{force:true}); } catch { /* The receipt is already safe. */ }
      ended = undefined;
      nextCheck = now() + 86400000;
      return result('owned');
    }
    if (!['invalid','used','moved','revoked','expired','stale'].includes(data.status)) return result('pending');
    save(lapsed || undefined);
    return result(link && data.status === 'invalid' ? 'stale' : data.status);
  }

  let validation;
  function refresh() {
    return validation ??= validate().finally(() => { validation = null; });
  }
  async function feedback(input) {
    if (!live()) return {status:'license'};
    const {key,installation} = record;
    return sendFeedback(http,input,{version,os,key,installation});
  }
  void refresh();
  const client = {
    // Shown to the relay once per connection. Only the relay verifies it.
    pass:() => live() ? record.pass : undefined,
    async request(operation,input) {
      // A native link can arrive while opening Telegram or loading the offer.
      if (operation === 'link' || (pendingCard && ['product','entitlement','card-check'].includes(operation))) {
        while (busy) await busy;
      }
      if (record?.active && !live() && !subscribed()) endLicense('expired');
      if (operation === 'access') {
        if (pendingCard && !live() && !busy) void client.request('card-check');
        void refresh();
        return result('access');
      }
      if (operation === 'entitlement') {
        await refresh();
        return result(unreadable ? 'storage' : 'access');
      }
      if (operation === 'feedback') return feedback(input).catch(() => ({status:'error'}));
      if (record?.active && operation === 'product') {
        // Opening the window after a payment, or without Plus, asks at once.
        if (paying || !live()) nextCheck = 0;
        paying = false;
        await refresh();
      }
      // The key is shown on request only, to move the subscription to another computer.
      if (operation === 'key') return {...result('access'),...(live() && subscribed() && {key:record.key})};
      if (operation === 'manage' && record?.active) {
        const data = await query('manage',{key:record.key,installation:record.installation}).catch(() => null);
        if (!isTribute(data?.url) && !/^https:\/\/([a-z0-9-]+\.)+dodopayments\.com\//.test(data?.url)) return result('unavailable');
        await openCheckout(data.url);
        paying = true;
        return result('access');
      }
      if (live()) return result('owned');
      if (unreadable) return result('storage');
      if (busy) return result('unavailable');
      const lock = Promise.withResolvers();
      busy = lock.promise;
      try {
        if (operation === 'product') {
          offer = undefined;
          if (record && !record.active) return await activate(record.key,record.ticket);
          const data = await query('product');
          const bot = typeof data?.bot === 'string' && /^[a-zA-Z0-9_]{2,29}bot$/i.test(data.bot) ? data.bot : null;
          const store = typeof data?.store === 'string' && /^[1-9][0-9]{5,14}$/.test(data.store) ? data.store : null;
          offer = {enabled:!!bot && data?.monthly?.enabled === true,bot,store,activationLink:data?.activationLink === true,
            card:data?.monthly?.card === true};
          if (pendingCard) return await checkCard();
          return result(offer.enabled || offer.card ? 'product' : 'unconfigured');
        }
        if (pendingCard && !live() && (operation === 'activate' || operation === 'link')) {
          const checked = await checkCard();
          if (checked.owned || checked.status === 'cardWaiting' || checked.status === 'cardUnknown') return checked;
        }
        if (operation === 'activate') {
          const code = typeof input === 'string' ? input.trim() : '';
          return await activate(code.replace(/^(srp?)-([a-f0-9]{32})$/i,
            (_,prefix,value) => prefix.toUpperCase()+'-'+value.toLowerCase()));
        }
        if (operation === 'link') return await activate(undefined,input);
        if (record && !record.active) return result('pending');
        if (operation === 'card-check') return await checkCard();
        if (operation === 'card') return await openCard(input);
        // Only construct allowlisted URLs here; never open arbitrary service data.
        if (operation === 'buy' && !pendingCard && offer?.enabled && input === 5) {
          const {url} = await query('checkout',{});
          if (!isTribute(url)) return result('unavailable');
          await openCheckout(url);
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
