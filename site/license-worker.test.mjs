import assert from 'node:assert/strict';
import { createHmac,randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,readFileSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWebsiteLicense } from '../website-license.mjs';
import { handle } from './license-worker.mjs';

const endpoint = 'https://samereply.impria.app/api/license/';
const settle = () => new Promise(resolve => setTimeout(resolve,30));
function setup(t) {
  const db = new DatabaseSync(':memory:');
  const directory = mkdtempSync(join(tmpdir(),'sr-tribute-test-'));
  t.after(() => { db.close(); rmSync(directory,{recursive:true,force:true}); });
  db.exec(readFileSync(new URL('licenses.sql',import.meta.url),'utf8'));
  const env = {
    LICENSE_SECRET:randomBytes(32).toString('hex'),TRIBUTE_API_KEY:randomBytes(32).toString('hex'),
    TELEGRAM_WEBHOOK_SECRET:randomBytes(32).toString('hex'),TRIBUTE_PRODUCT_5:'456',TRIBUTE_PRODUCT_10:'457',TRIBUTE_PRODUCT_20:'458',
    TELEGRAM_BOT:'SRSampleBot',SALES_ENABLED:'true',
    LICENSES:{prepare:sql => ({bind:(...args) => ({
      first:() => db.prepare(sql).get(...args),run:() => db.prepare(sql).run(...args),
    })})},
  };
  const product = {};
  const catalog = async (url,opts) => {
    assert.equal(opts.headers['Api-Key'],env.TRIBUTE_API_KEY);
    assert.equal(opts.redirect,'error');
    const id = Number(url.split('/').pop());
    return Response.json({id,amount:[500,1000,2000][id-456],currency:'USD',status:'approved',type:'digital',
      acceptCards:true,isCustom:false,webLink:'https://web.tribute.tg/p/t'+id,...product});
  };
  const http = (url,opts) => handle(new Request(url,opts),env,catalog);
  const post = (path,body,headers) => http(endpoint+path,{method:'POST',headers,body});
  function tribute(payload = {},name = 'new_digital_product',tamper = false) {
    const body = JSON.stringify({name,payload:{purchase_id:712,product_id:456,telegram_user_id:1111,amount:500,currency:'usd',...payload}});
    const mac = createHmac('sha256',env.TRIBUTE_API_KEY).update(body).digest('hex');
    return post('tribute',tamper ? body+' ' : body,{'trbt-signature':mac});
  }
  const telegram = async (id = 1111,type = 'private',secret = env.TELEGRAM_WEBHOOK_SECRET) => {
    const body = JSON.stringify({message:{chat:{id,type},from:{id,language_code:'ru'},text:'/start license'}});
    const r = await post('telegram',body,{'X-Telegram-Bot-Api-Secret-Token':secret});
    return r.json();
  };
  const getKey = async id => (await telegram(id)).text?.match(/SR-[a-f0-9]{32}/)?.[0];
  const opened = [];
  const codec = {seal:text => Buffer.from(text).reverse(),open:b => b.reverse().toString()};
  const app = (extra = {}) => createWebsiteLicense({directory,codec,http,openCheckout:url => opened.push(url),...extra});
  return {db,env,tribute,telegram,getKey,app,http,directory,opened,product};
}

test('The staged bot answers in private but no checkout is possible before integration',async t => {
  const {env,telegram,app,opened} = setup(t);
  delete env.TRIBUTE_API_KEY;
  assert.match((await telegram()).text,/Продажи ещё не открыты/);
  assert.equal((await telegram(1111,'private','bad')).ok,false);
  assert.equal((await telegram(1111,'group')).text,undefined);
  const a = app();
  assert.equal((await a.request('product')).enabled,false);
  await a.request('buy',5);
  assert.deepEqual(opened,[]);
});

test('Tribute: only a signed purchase of this product grants a key, only in the buyer’s private chat',async t => {
  const {db,tribute,telegram,getKey,env} = setup(t);
  assert.equal((await tribute({},'new_digital_product',true)).status,401);
  assert.equal((await tribute({purchase_id:null})).status,400);
  await tribute({},'new_donation');
  await tribute({product_id:555});
  assert.equal(await getKey(),undefined);
  assert.equal((await tribute()).status,200);
  await tribute();
  assert.equal((await telegram(1111,'private','bad')).ok,false);
  assert.equal((await telegram(1111,'group')).text,undefined);
  assert.equal(await getKey(2222),undefined);
  const key = await getKey();
  assert.match(key,/^SR-[a-f0-9]{32}$/);
  assert.equal(await getKey(),key);
  const rows = db.prepare('SELECT * FROM samereply_purchases').all();
  assert.equal(rows.length,1);
  assert.equal(JSON.stringify(rows).includes(key),false);
  assert.equal(JSON.stringify(rows).includes(env.LICENSE_SECRET),false);
  await tribute({purchase_id:713},'digital_product_refunded');
  await tribute({purchase_id:713});
  assert.equal(await getKey(),key);
});

test('Three dollar amounts open only the matching approved card checkout; App Store requires a live ID',async t => {
  const {app,env,opened,product} = setup(t);
  const a = app();
  assert.equal((await a.request('product')).store,false);
  await a.request('store');
  for (const amount of [5,10,20]) assert.equal((await a.request('buy',amount)).status,'checkout');
  await a.request('delivery');
  assert.deepEqual(opened,['456','457','458'].map(id=>'https://web.tribute.tg/p/t'+id)
    .concat('https://t.me/SRSampleBot?start=license'));
  await a.request('buy',4);
  for (const changes of [{currency:'RUB'},{amount:1000},{acceptCards:false},{status:'pending'},
    {webLink:'https://web.tribute.tg.evil.test/p/456'},{webLink:'https://web.tribute.tg/d/456'}]) {
    Object.assign(product,changes);
    assert.equal((await a.request('buy',5)).status,'unavailable');
    delete product[Object.keys(changes)[0]];
  }
  env.SALES_ENABLED = 'false';
  await a.request('buy',5);
  assert.equal((await a.request('product')).enabled,false);
  assert.equal(opened.length,4);
  env.APP_STORE_ID = '123456789';
  assert.equal((await a.request('product')).store,false);
  env.APP_STORE_LIVE = 'true';
  assert.equal((await a.request('product')).store,true);
  await a.request('store');
  assert.equal(opened.at(-1),'https://apps.apple.com/app/id123456789');
});

test('All three purchases grant one key each, never a donation, wrong amount or email-only identity',async t => {
  const {db,app,directory,tribute,getKey} = setup(t);
  assert.equal((await tribute({amount:499})).status,422);
  assert.equal((await tribute({currency:'eur'})).status,422);
  await tribute({purchase_id:999,telegram_user_id:undefined,trb_user_id:'W-1111'});
  assert.equal(await getKey(),undefined);
  assert.equal(db.prepare('SELECT buyer_hash FROM samereply_purchases').get().buyer_hash,null);
  const keys = new Set();
  for (const [index,dollars] of [5,10,20].entries()) {
    const purchase = {purchase_id:712+index,product_id:456+index,amount:100*dollars};
    await tribute(purchase);
    const key = await getKey();
    keys.add(key);
    const a = app({directory:join(directory,String(index))});
    assert.equal((await a.request('activate',key)).status,'owned');
    await tribute(purchase);
    assert.equal(await getKey(),undefined);
  }
  assert.equal(keys.size,3);
});

test('One key, competing installs, retained across an offline upgrade but not a clean install',async t => {
  const {app,tribute,getKey,directory,db} = setup(t);
  await tribute();
  const key = await getKey();
  const locations = ['one','two'].map(name=>join(directory,name));
  const clients = locations.map(directory=>app({directory}));
  const attempts = await Promise.all(clients.map(a=>a.request('activate',key)));
  assert.deepEqual(attempts.map(r=>r.status).sort(),['owned','used']);
  const winner = locations[attempts.findIndex(r=>r.owned)];
  const file = join(winner,readdirSync(winner)[0]);
  assert.equal(readFileSync(file).includes(key),false);
  assert.equal(JSON.stringify(attempts).includes(key),false);
  assert.equal(db.prepare('SELECT count(installation_hash) n FROM samereply_purchases').get().n,1);
  const offline = app({directory:winner,http:async () => {throw new Error('offline');}});
  assert.equal((await offline.request('access')).owned,true);
  const locked = app({directory:winner,codec:{open(){throw new Error('Keychain denied');}}});
  assert.equal((await locked.request('product')).status,'storage');
  assert.equal((await locked.request('activate',key)).status,'storage');
  rmSync(file);
  assert.equal((await app({directory:winner}).request('activate',key)).status,'used');
});

test('A lost response is retried after restart by the same installation only',async t => {
  const {app,tribute,getKey,http,directory} = setup(t);
  await tribute();
  const key = await getKey();
  const a = app({http:async (...args)=>{await http(...args); throw new Error('disconnected');}});
  assert.equal((await a.request('activate',key)).status,'pending');
  assert.equal((await a.request('access')).owned,false);
  assert.equal((await app({directory:join(directory,'other')}).request('activate',key)).status,'used');
  assert.equal((await app().request('product')).owned,true);
  assert.equal((await app().request('access')).owned,true);
  await settle();
});

test('A failed local write cannot consume a key; signed refund wins even with sales paused',async t => {
  const {app,env,tribute,getKey,directory} = setup(t);
  await tribute();
  const key = await getKey();
  const failed = app({codec:{seal(){throw new Error('denied');}}});
  assert.equal((await failed.request('activate',key)).owned,false);
  assert.equal(await getKey(),key);
  let time = Date.now();
  const a = app({now:()=>time});
  assert.equal((await a.request('activate','SR-'+'0'.repeat(32))).status,'invalid');
  assert.equal((await a.request('activate',key)).owned,true);
  env.SALES_ENABLED = 'false';
  await tribute({telegram_user_id:undefined},'digital_product_refunded');
  await tribute();
  time += 86400001;
  await a.request('access');
  await settle();
  assert.equal((await a.request('access')).owned,false);
  assert.equal((await app().request('activate',key)).status,'refunded');
  assert.deepEqual(readdirSync(directory),[]);
});
