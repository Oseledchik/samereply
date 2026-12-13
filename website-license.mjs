import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readSecret,writeSecret } from './credentials.mjs';

const endpoint = 'https://samereply.impria.app/api/license/';
const isKey = value => typeof value === 'string' && /^SRP?-[0-9a-f]{32}$/.test(value);
const validExpiry = value => value === null || (Number.isSafeInteger(value) && value > 0);

// Kept outside the .app, chat profile and Workspace backups. Neither the secret
// used for binding nor the stored receipt is returned to the renderer.
export function createWebsiteLicense({ directory, codec, openCheckout, http = fetch, now = Date.now, version = '', os = '' }) {
  const file = join(directory,'remove-send-delay.license');
  let record, offer, busy = false, nextCheck = 0, unreadable = false, ended;
  const result = status => ({status,owned:record?.active === true,enabled:!!offer?.enabled,
    expiresAt:record?.active ? record.expiresAt ?? null : undefined,
    ended,delivery:!!offer?.bot,store:!!offer?.store});
  try {
    if (!codec) throw new Error('No secure storage');
    const data = JSON.parse(readSecret(file,codec));
    if (!isKey(data.key) || !/^[a-f0-9]{64}$/.test(data.installation) || typeof data.active !== 'boolean')
      throw new Error('Invalid receipt');
    if (data.active && data.key.startsWith('SRP-') && !validExpiry(data.expiresAt))
      throw new Error('Missing promo duration');
    record = data;
  } catch (error) {
    // A denied keychain prompt must never cause a second purchase or overwrite.
    unreadable = error.code !== 'ENOENT';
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

  async function activate(key) {
    if (!isKey(key)) return result('invalid');
    if (record && record.key !== key) return result('pending');
    if (!record) {
      mkdirSync(directory,{recursive:true,mode:0o700});
      // Persist first: retrying after a crash or timeout proves the same installation.
      save({key,installation:randomBytes(32).toString('hex'),active:false});
    }
    const {installation} = record;
    const data = await query('activate',{key,installation});
    if (data.status === 'valid') {
      const promo = key.startsWith('SRP-');
      if (promo && !validExpiry(data.expiresAt)) return result('pending');
      const expiresAt = promo ? data.expiresAt : null;
      if (expiresAt && expiresAt <= now()) {
        endLicense('expired');
        return result('expired');
      }
      save({key,installation,active:true,expiresAt});
      ended = undefined;
      nextCheck = now() + (promo ? 3600000 : 86400000);
      return result('owned');
    }
    if (!['invalid','used','refunded','revoked','expired'].includes(data.status)) return result('pending');
    save(undefined);
    return result(data.status);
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
  return {
    async request(operation,input) {
      if (record?.active && record.expiresAt && now() >= record.expiresAt) endLicense('expired');
      if (operation === 'access') {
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
      busy = true;
      try {
        if (operation === 'product') {
          offer = undefined;
          if (record) return await activate(record.key);
          const data = await query('product');
          const bot = typeof data?.bot === 'string' && /^[a-zA-Z0-9_]{2,29}bot$/i.test(data.bot) ? data.bot : null;
          const store = typeof data?.store === 'string' && /^[1-9][0-9]{5,14}$/.test(data.store) ? data.store : null;
          offer = {enabled:!!bot && data?.enabled === true,bot,store};
          return result(offer.enabled ? 'product' : 'unconfigured');
        }
        if (operation === 'activate') {
          const code = typeof input === 'string' ? input.trim() : '';
          return await activate(code.replace(/^(srp?)-([a-f0-9]{32})$/i,
            (_,prefix,value) => prefix.toUpperCase()+'-'+value.toLowerCase()));
        }
        if (record) return result('pending');
        // Only construct allowlisted URLs here; never open arbitrary service data.
        if (operation === 'buy' && offer?.enabled && [5,10,20].includes(input)) {
          const {slug} = await query('checkout',{dollars:input});
          if (typeof slug !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(slug)) return result('unavailable');
          await openCheckout('https://web.tribute.tg/p/'+slug);
          return result('checkout');
        }
        if (operation === 'delivery' && offer?.bot) {
          await openCheckout('https://t.me/'+offer.bot+'?start=license');
          return result('delivery');
        }
        if (operation === 'store' && offer?.store) {
          await openCheckout('https://apps.apple.com/app/id'+offer.store);
          return result('store');
        }
        return result('unavailable');
      } catch { return result(record ? 'pending' : 'unavailable'); }
      finally { busy = false; }
    },
  };
}
