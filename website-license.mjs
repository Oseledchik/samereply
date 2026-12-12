import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readSecret,writeSecret } from './credentials.mjs';

const endpoint = 'https://samereply.impria.app/api/license/';
const isKey = value => typeof value === 'string' && /^SR-[0-9a-f]{32}$/.test(value);

// Kept outside the .app, chat profile and Workspace backups. Neither the secret
// used for binding nor the stored receipt is returned to the renderer.
export function createWebsiteLicense({ directory, codec, openCheckout, http = fetch, now = Date.now }) {
  const file = join(directory,'remove-send-delay.license');
  let record, offer, busy = false, nextCheck = 0, unreadable = false;
  const result = status => ({status,owned:record?.active === true,enabled:!!offer?.enabled,
    delivery:!!offer?.bot,store:!!offer?.store});
  try {
    if (!codec) throw new Error('No secure storage');
    const data = JSON.parse(readSecret(file,codec));
    if (!isKey(data.key) || !/^[a-f0-9]{64}$/.test(data.installation) || typeof data.active !== 'boolean')
      throw new Error('Invalid receipt');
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

  async function validate() {
    if (!record?.active || now() < nextCheck) return;
    const {key,installation} = record;
    nextCheck = now() + 3600000;
    try {
      const data = await query('check',{key,installation});
      if (record?.key !== key) return;
      if (data.status === 'valid') nextCheck = now() + 86400000;
      if (data.status === 'refunded') save(undefined);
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
      save({key,installation,active:true});
      nextCheck = now() + 86400000;
      return result('owned');
    }
    if (!['invalid','used','refunded'].includes(data.status)) return result('pending');
    save(undefined);
    return result(data.status);
  }

  void validate();
  return {
    async request(operation,input) {
      if (operation === 'access') {
        void validate();
        return result('access');
      }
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
        if (operation === 'activate') return await activate(typeof input === 'string' ? input.trim() : '');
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
