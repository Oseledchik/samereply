import assert from 'node:assert/strict';
import { createHmac,randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,readFileSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { activationTicket, createWebsiteLicense } from '../website-license.mjs';
import { listenForActivation } from '../desktop-activation.mjs';
import { createSendGate } from '../send-delay.mjs';
import { handle } from './license-worker.mjs';
import { routeTribute } from './tribute-router.mjs';
import site from './worker.mjs';

const endpoint = 'https://samereply.impria.app/api/license/';
const settle = () => new Promise(resolve => setTimeout(resolve,30));
function setup(t) {
  const db = new DatabaseSync(':memory:');
  const directory = mkdtempSync(join(tmpdir(),'sr-tribute-test-'));
  t.after(() => { db.close(); rmSync(directory,{recursive:true,force:true}); });
  db.exec(readFileSync(new URL('licenses.sql',import.meta.url),'utf8'));
  const env = {
    LICENSE_SECRET:randomBytes(32).toString('hex'),TRIBUTE_API_KEY:randomBytes(32).toString('hex'),
    TELEGRAM_WEBHOOK_SECRET:randomBytes(32).toString('hex'),TRIBUTE_PRODUCT_5:'456',
    TELEGRAM_BOT:'SRSampleBot',SALES_ENABLED:'true',TRIBUTE_LINKHUB_URL:'https://web.tribute.tg/test/plus',
    LICENSES:{prepare:sql => ({bind:(...args) => ({
      first:() => db.prepare(sql).get(...args),run:() => db.prepare(sql).run(...args),
      all:() => ({results:db.prepare(sql).all(...args)}),
    })})},
  };
  const product = {};
  const catalog = async (url,opts) => {
    assert.equal(opts.headers['Api-Key'],env.TRIBUTE_API_KEY);
    assert.equal(opts.redirect,'manual');
    const id = Number(url.split('/').pop());
    return Response.json({id,amount:({192054:500,192056:1000,192057:2000})[id],currency:'USD',status:'approved',type:'digital',
      acceptCards:true,isCustom:false,webLink:'https://web.tribute.tg/p/t'+id,...product});
  };
  let time = Date.now(), messageId = 1;
  const now = () => time;
  const advance = ms => { time += ms; };
  const http = (url,opts) => handle(new Request(url,opts),env,catalog,now);
  const post = (path,body,headers) => http(endpoint+path,{method:'POST',headers,body});
  function tribute(payload = {},name = 'new_digital_product',tamper = false) {
    const body = JSON.stringify({name,payload:{purchase_id:712,product_id:192054,telegram_user_id:1111,amount:500,currency:'usd',...payload}});
    const mac = createHmac('sha256',env.TRIBUTE_API_KEY).update(body).digest('hex');
    return post('tribute',tamper ? body+' ' : body,{'trbt-signature':mac});
  }
  const telegram = async (id = 1111,type = 'private',secret = env.TELEGRAM_WEBHOOK_SECRET,language_code = 'ru',start = 'license') => {
    const body = JSON.stringify({message:{chat:{id,type},from:{id,language_code},text:'/start '+start}});
    const r = await post('telegram',body,{'X-Telegram-Bot-Api-Secret-Token':secret});
    return r.json();
  };
  const admin = async (text,options = {}) => {
    const message = {message_id:messageId++,chat:{id:123,type:'private'},from:{id:123},text,...options};
    return (await post('telegram',JSON.stringify({message}),{'X-Telegram-Bot-Api-Secret-Token':env.TELEGRAM_WEBHOOK_SECRET})).json();
  };
  const getKey = async id => (await telegram(id)).text?.match(/SR-[a-f0-9]{32}/)?.[0];
  const opened = [];
  const codec = {seal:text => Buffer.from(text).reverse(),open:b => b.reverse().toString()};
  const app = (extra = {}) => createWebsiteLicense({directory,codec,http,now,openCheckout:url => opened.push(url),...extra});
  return {db,env,tribute,telegram,getKey,app,http,directory,opened,product,admin,now,advance};
}

const day = 86400000;
function dodoFixture(t,provider) {
  const f = setup(t);
  const {env,now} = f;
  delete env.TELEGRAM_WEBHOOK_SECRET;
  delete env.TRIBUTE_API_KEY;
  Object.assign(env,{DODO_MODE:'test',DODO_ENABLED:'true',DODO_PAYMENTS_API_KEY:randomBytes(32).toString('hex'),
    DODO_PRODUCT_ID:'pdt_plus',DODO_BRAND_ID:'brand_sr'});
  const item = {product_id:env.DODO_PRODUCT_ID,quantity:1};
  const product = {product_id:item.product_id,brand_id:env.DODO_BRAND_ID,is_recurring:false,
    license_key_enabled:false,price:{type:'one_time_price',price:500,currency:'USD'}};
  const session = {id:'cks_example',created_at:new Date(now()).toISOString()};
  const checkout = {session_id:session.id,checkout_url:'https://test.checkout.dodopayments.com/session/'+session.id};
  const payment = {checkout_session_id:session.id,brand_id:env.DODO_BRAND_ID,payment_id:'pay_example',status:'succeeded',
    currency:'USD',total_amount:500,product_cart:[item],customer:{email:'no-storage@example.test'}};
  const pay = () => Object.assign(session,{payment_id:payment.payment_id,payment_status:'succeeded'});
  const calls = [];
  const fake = async (url,opts) => {
    assert.equal(opts.headers.Authorization,'Bearer '+env.DODO_PAYMENTS_API_KEY);
    assert.equal(opts.redirect,'manual');
    assert.equal(new URL(url).origin,'https://test.dodopayments.com');
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/products/pdt_plus') return Response.json(product);
    if (path === '/checkouts') {
      const body = JSON.parse(opts.body);
      assert.deepEqual(body.product_cart,[item]);
      assert.equal(body.billing_currency,'USD');
      assert.equal(body.feature_flags.allow_discount_code,!!env.DODO_PLUS_DISCOUNT_ID);
      assert.equal(body.customer,undefined);
      assert.equal(body.installation,undefined);
      return Response.json(checkout);
    }
    if (path === '/checkouts/'+session.id) return Response.json(session);
    if (path === '/payments/pay_example') return Response.json(payment);
    throw new Error('Unexpected request');
  };
  const http = (url,opts) => handle(new Request(url.replace('https://samereply.impria.app','http://127.0.0.1:8787'),opts),env,provider ?? fake,now);
  const post = (name,data) => http(endpoint+name,{method:'POST',body:JSON.stringify(data)});
  return {...f,http,post,pay,product,checkout,session,payment,calls,app:(extra={})=>f.app({http,...extra})};
}

// Explicit operator check only. Create an unpaid session with the real test
// provider, but never open, log or charge it. No production bindings are used.
if (process.env.SAMEREPLY_DODO_CHECKOUT_TEST === '1') {
  test('Dodo Test Mode: open and recheck an unpaid SameReply Plus session',async t => {
    const token = process.env.SAMEREPLY_DODO_TEST_KEY;
    assert.ok(token?.startsWith('dodo_test_'),'A Dodo test key is required');
    const f = dodoFixture(t,async (url,options) => {
      const {origin,pathname} = new URL(url);
      if (origin !== 'https://test.dodopayments.com' ||
          (options.method === 'POST' && pathname !== '/checkouts')) throw Error('Unexpected Dodo request');
      const response = await fetch(url,options);
      if (!response.ok) t.diagnostic('Dodo Test Mode: '+(options.method || 'GET')+' HTTP '+response.status);
      return response;
    });
    Object.assign(f.env,{DODO_PAYMENTS_API_KEY:token,DODO_BRAND_ID:'brnd_0Nu4hs02n7bt1lfoiFymf',
      DODO_PRODUCT_ID:'pdt_0Nu4i41qB768CpgRzbK60'});
    const client = f.app();
    assert.equal((await client.request('product')).card,true);
    assert.equal((await client.request('card',5)).status,'cardOpen');
    assert.equal(f.opened.length,1);
    assert.equal(new URL(f.opened[0]).origin,'https://test.checkout.dodopayments.com');
    const check = await client.request('card-check');
    assert.equal(check.status,'cardOpen');
    assert.equal(check.owned,false);
    assert.equal(f.db.prepare('SELECT count(*) n FROM samereply_purchases').get().n,0);
  });
}

test('Dodo: one payment, no Telegram, no browser proof, recover after lost response and restart, refund',
  async t => {
    const f = dodoFixture(t);
    const {env,app,opened,calls,db,pay,advance,payment} = f;
    const client = app({http:async (url,opts) => {
      const response = await f.http(url,opts);
      if (url.endsWith('card-check') && (await response.clone().json()).status === 'valid') throw new Error('lost');
      return response;
    }});
    const offer = await client.request('product');
    assert.equal(offer.enabled,false);
    assert.equal(offer.delivery,false);
    assert.equal(offer.card,true);
    assert.equal((await client.request('card',10)).status,'unavailable');
    assert.deepEqual(calls,[]);
    const result = await client.request('card',5);
    assert.equal(result.status,'cardOpen');
    assert.doesNotMatch(JSON.stringify(result),/cks_|proof|installation|key|url/);
    assert.equal((await client.request('card',5)).status,'cardOpen');
    assert.deepEqual(opened,[f.checkout.checkout_url,f.checkout.checkout_url]);
    assert.equal(calls.filter(p=>p==='/checkouts').length,1);
    env.DODO_ENABLED='false';
    f.session.payment_status = 'processing';
    assert.equal((await client.request('card-check')).status,'cardWaiting');
    assert.equal(db.prepare('SELECT count(*) n FROM samereply_purchases').get().n,0);
    pay();
    payment.tax = 42; payment.total_amount = 542;
    assert.equal((await client.request('card-check')).status,'cardUnknown');
    const restarted = app();
    assert.equal((await restarted.request('entitlement')).owned,true);
    const rows = db.prepare('SELECT * FROM samereply_purchases').all();
    assert.equal(rows.length,1);
    assert.equal(rows[0].buyer_hash,null);
    assert.doesNotMatch(JSON.stringify(rows),/example.test|SR-/);
    assert.equal((await restarted.request('card',5)).owned,true);
    assert.equal(opened.length,2);
    advance(day+1);
    payment.refund_status='full';
    assert.equal((await restarted.request('entitlement')).ended,'refunded');
    assert.equal(db.prepare('SELECT refunded FROM samereply_purchases').get().refunded,1);
    assert.equal((await app().request('product')).owned,false);
  });

test('Dodo: reject test on public host, disabled sales, wrong price, unsafe link and cross-installation claims',async t => {
  const f = dodoFixture(t);
  const {env,post,product,session,checkout,db} = f;
  const input = {installation:'a'.repeat(64),dollars:5};
  assert.equal((await handle(new Request(endpoint+'card',{method:'POST',body:JSON.stringify(input)}),env)).status,403);
  env.DODO_ENABLED='false';
  assert.equal((await post('card',input)).status,403);
  env.DODO_ENABLED='true';
  product.price.price = 499;
  assert.equal((await post('card',input)).status,409);
  product.price.price = 500;
  const trusted = checkout.checkout_url;
  checkout.checkout_url = 'https://example.test/session/'+session.id;
  assert.equal((await post('card',input)).status,502);
  checkout.checkout_url = trusted;
  const {proof} = await (await post('card',input)).json();
  const claim = {installation:input.installation,session:session.id,proof};
  assert.equal((await post('card-check',{...claim,installation:'b'.repeat(64)})).status,403);
  assert.equal((await post('card-check',{...claim,session:'cks_other'})).status,403);
  f.pay();
  const good = {...f.payment};
  for (const bad of [{currency:'EUR'},{total_amount:499},{product_cart:[{product_id:'pdt_other',quantity:1}]},
    {brand_id:'other'},{status:'processing'},{checkout_session_id:'cks_other'},{payment_id:'pay_other'},
    {refund_status:'full'},{subscription_id:'sub_other'},{disputes:[{}]}]) {
    Object.assign(f.payment,bad);
    assert.notEqual((await (await post('card-check',claim)).json()).status,'valid');
    for (const k of Object.keys(bad)) delete f.payment[k];
    Object.assign(f.payment,good);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM samereply_purchases').get().n,0);
  const second = {...claim,installation:'c'.repeat(64)};
  second.proof = (await (await post('card',{...input,installation:second.installation})).json()).proof;
  const results = await Promise.all([claim,second].map(data=>post('card-check',data)));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
});

test('Dodo: reject redirects without forwarding the API key or opening a checkout',async t => {
  const calls = [];
  const f = dodoFixture(t,async (url,options) => {
    calls.push([url,options.redirect]);
    return Response.redirect('https://example.org/other',307);
  });
  const client = f.app();
  await client.request('product');
  assert.equal((await client.request('card',5)).status,'unavailable');
  assert.deepEqual(calls,[['https://test.dodopayments.com/products/pdt_plus','manual']]);
  assert.deepEqual(f.opened,[]);
});

test('Dodo: public checkout requires a rate limit and never throttles a pending purchase',async t => {
  const {env,product,session} = dodoFixture(t);
  env.DODO_MODE = 'live';
  let calls = 0;
  const http = async url => {
    calls++;
    if (url.endsWith('/products/'+product.product_id)) return Response.json(product);
    if (url.endsWith('/checkouts')) return Response.json({session_id:session.id,
      checkout_url:'https://checkout.dodopayments.com/session/'+session.id});
    return Response.json(session);
  };
  const input = {installation:'a'.repeat(64),dollars:5};
  const post = (action,body) => handle(new Request(endpoint+action,{method:'POST',
    headers:{'CF-Connecting-IP':'192.0.2.2'},body:JSON.stringify(body)}),env,http,
    ()=>Date.parse(session.created_at));
  assert.equal((await post('card',input)).status,403);
  assert.equal((await (await handle(new Request(endpoint+'product'),env,http)).json()).card,undefined);
  const keys = [];
  env.CARD_LIMIT = {limit:async ({key})=>({success:keys.push(key)===1})};
  const {proof} = await (await post('card',input)).json();
  assert.equal((await post('card',input)).status,429);
  assert.equal(calls,2);
  assert.equal((await (await post('card-check',{...input,proof,session:session.id})).json()).status,'cardOpen');
  assert.deepEqual(keys,['192.0.2.2','192.0.2.2']);
});

test('Dodo: only the approved one-use Plus discount permits a zero total',async t => {
  const {env,app,payment,pay,db,opened} = dodoFixture(t);
  const client = app();
  const promo = {discount_id:'dsc_demo',type:'percentage',amount:10000,
    usage_limit:1,restricted_to:[env.DODO_PRODUCT_ID]};
  env.DODO_PLUS_DISCOUNT_ID = promo.discount_id;
  assert.equal(JSON.stringify(await client.request('product')).includes(promo.discount_id),false);
  assert.equal((await client.request('card',5)).status,'cardOpen');
  assert.equal(opened.length,1);
  assert.equal((await client.request('card-check')).owned,false);
  pay();
  const free = {...payment,total_amount:0,tax:0,refund_status:null,discount_id:null,discounts:[promo]};
  for (const invalid of [
    {discounts:[]},{discounts:[promo,promo]},{discount_id:'other'},{total_amount:100},{tax:1},
    {currency:'EUR'},{status:'processing'},{brand_id:'other'},{checkout_session_id:'cks_other'},
    {product_cart:[{product_id:'pdt_other',quantity:1}]},{refund_status:'partial'},
    ...[{discount_id:'other'},{type:'flat'},{amount:9000},{usage_limit:2},{restricted_to:[]},
      {restricted_to:['pdt_other']}].map(change=>({discounts:[{...promo,...change}]})),
  ]) {
    Object.assign(payment,free,invalid);
    assert.equal((await client.request('card-check')).status,'cardUnknown',JSON.stringify(invalid));
  }
  Object.assign(payment,free);
  delete env.DODO_PLUS_DISCOUNT_ID;
  assert.equal((await client.request('card-check')).owned,false);
  assert.equal(db.prepare('SELECT count(*) n FROM samereply_purchases').get().n,0);
  env.DODO_PLUS_DISCOUNT_ID = promo.discount_id;
  assert.equal((await client.request('card-check')).owned,true);
  assert.equal((await app().request('entitlement')).owned,true);
  assert.equal(db.prepare('SELECT count(*) n FROM samereply_purchases').get().n,1);
});

test('Dodo: legacy single discount ID must match; full-price Plus still works when discounts are enabled',async t => {
  for (const total_amount of [0,500]) {
    const {app,env,payment,pay} = dodoFixture(t);
    env.DODO_PLUS_DISCOUNT_ID = 'dsc_demo';
    const client = app();
    await client.request('product');
    await client.request('card',5);
    pay();
    payment.total_amount = total_amount;
    if (total_amount === 0) {
      assert.equal((await client.request('card-check')).owned,false);
      payment.discount_id = 'dsc_other';
      assert.equal((await client.request('card-check')).owned,false);
      payment.discount_id = env.DODO_PLUS_DISCOUNT_ID;
    }
    assert.equal((await client.request('card-check')).owned,true);
  }
});

test('Dodo: a declined or expired checkout never activates and releases the pending state',async t => {
  const f = dodoFixture(t), app = f.app();
  await app.request('product');
  await app.request('card',5);
  f.session.payment_status = 'failed';
  assert.equal((await app.request('card-check')).status,'cardFailed');
  f.session.payment_status = null;
  assert.equal((await app.request('card',5)).status,'cardOpen');
  f.advance(day+1);
  assert.equal((await app.request('card-check')).cardPending,false);
  assert.equal((await app.request('access')).owned,false);
});

const gift = message => message.text?.match(/SRP-[a-f0-9]{32}/)?.[0];
test('Feedback: check the installation server-side, never forward credentials, keep the public form separate',async t => {
  const {app,admin,env,http,advance,tribute,getKey} = setup(t);
  env.TELEGRAM_ADMIN_ID = '123';
  const sent = [];
  const send = (url,options) => {
    if (url.startsWith(endpoint)) return http(url,options);
    const request = new Request(url,options);
    request.headers.set('CF-Connecting-IP','192.0.2.11');
    return site.fetch(request,{LICENSE_SERVICE:{fetch:http},LIMIT:{limit:()=>({success:true})},
      RECIPIENT:'inbox@example.test', MAIL:{send:email => {sent.push(email);return {messageId:'test'};}}});
  };
  const client = app({http:send,version:'0.1.0',os:'15.6.1'});
  const input = {lang:'ru',topic:'bug',message:'Example',email:'user@example.test',to:'other@example.test'};
  const submit = () => client.request('feedback',input);
  assert.equal((await submit()).status,'license');
  const code = gift(await admin('7 дней'));
  await client.request('activate',code);
  const forged = await send('https://samereply.impria.app/api/feedback',{method:'POST',
    body:new URLSearchParams({...input,key:code,installation:'a'.repeat(64)})});
  assert.equal(forged.status,403);
  assert.equal((await submit()).status,'sent');
  assert.equal(sent[0].to,'inbox@example.test');
  assert.equal(sent[0].replyTo,input.email);
  assert.match(sent[0].subject,/Bug · RU/);
  assert.match(sent[0].text,/0.1.0 · macOS 15.6.1/);
  assert.doesNotMatch(JSON.stringify(sent),/SRP-|[a-f0-9]{64}|other@example/);
  await admin('Аннулировать №1');
  assert.equal((await submit()).status,'license');
  advance(7*day);
  assert.equal((await submit()).status,'license');
  assert.equal(sent.length,1);
  await tribute();
  await client.request('activate',await getKey());
  for (const topic of ['question','suggestion','complaint']) {
    assert.equal((await client.request('feedback',{...input,topic})).status,'sent');
  }
  assert.equal(sent.length,4);
});
test('Tribute status: only a private owner command compares the current and three historical products',async t => {
  const {env,db,admin,product,app,opened} = setup(t);
  env.TELEGRAM_ADMIN_ID = '123';
  env.SALES_ENABLED = 'false';
  const request = (message={},secret=env.TELEGRAM_WEBHOOK_SECRET) => new Request(endpoint+'telegram',{
    method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':secret},
    body:JSON.stringify({message:{chat:{id:123,type:'private'},from:{id:123},text:'/status',...message}}),
  });
  const calls = [];
  const statuses = new Map([[456,'new'],[192054,'approved'],[192056,'rejected'],[192057,'pending']]);
  const lookup = async (url,opts) => {
    calls.push([url,opts.method || 'GET',opts.redirect,opts.headers['Cache-Control']]);
    const id = Number(url.split('/').pop());
    return Response.json({id,status:statuses.get(id),webLink:'private',description:'private'});
  };
  for (const m of [{from:{id:555},chat:{id:555,type:'private'}},{from:{id:555}},
    {chat:{id:123,type:'group'}},{forward_origin:{}},{from:{id:123,is_bot:true}}]) {
    assert.deepEqual(await (await handle(request(m),env,lookup)).json(),{ok:true});
  }
  assert.equal((await handle(request({},'wrong'),env,lookup)).status,401);
  assert.equal((await handle(new Request(endpoint+'status'),env,lookup)).status,404);
  assert.equal(calls.length,0);
  const result = await (await handle(request(),env,lookup)).json();
  assert.deepEqual(calls,[...statuses.keys()].map(id=>['https://tribute.tg/api/v1/products/'+id,'GET','manual','no-cache']));
  assert.deepEqual(result,{method:'sendMessage',chat_id:123,
    text:'Tribute\nSameReply Plus №456: Статус не описан в документации (new)\nStandard №192054: Одобрен (approved)'+
      '\nSupporter №192056: Отклонён (rejected)\nPatron №192057: На проверке (pending)\nПродажи через Tribute в приложении: выключены.'});
  const partial = await (await handle(request(),env,(url,opts) =>
    url.endsWith('/192056') ? new Response(null,{status:429}) : lookup(url,opts))).json();
  assert.match(partial.text,/Supporter №192056: Не удалось получить статус \(карточка: HTTP 429\)/);
  assert.match(partial.text,/Patron №192057: На проверке \(pending\)/);
  const viaCatalog = async (url,opts) => {
    if (url.endsWith('/456')) return new Response(null,{status:404});
    assert.equal(opts.headers['Api-Key'],env.TRIBUTE_API_KEY);
    return Response.json({rows:[{id:455,status:'rejected'},{id:'456',status:'approved'}]});
  };
  const catalog = await (await handle(request(),env,viaCatalog)).json();
  assert.match(catalog.text,/Одобрен .*по каталогу/);
  assert.match(catalog.text,/выключены/);
  for (const [status,label] of [['new','Статус не описан в документации'],['approved','Одобрен'],['rejected','Отклонён']]) {
    product.status = status;
    const answer = await admin('/status');
    assert.ok(answer.text.includes(label+' ('+status+')'));
    assert.match(answer.text,/выключены/);
    assert.equal((await app().request('product')).enabled,false);
  }
  for (const fail of [async()=>Response.json({id:999,status:'approved'}),async()=>Response.json({id:456,status:'unknown'}),
    async()=>new Response('private',{status:403}),async()=>{throw new Error('private');}]) {
    const error = await (await handle(request(),env,fail)).json();
    assert.match(error.text,/Не удалось получить статус/);
    assert.doesNotMatch(error.text,/pending|approved|rejected|private/);
  }
  assert.deepEqual(opened,[]);
  const denied = await handle(request(),env,async()=>new Response('private',{status:401}));
  assert.match((await denied.json()).text,/карточка: HTTP 401\)/);
  for (const table of ['samereply_purchases','samereply_promos'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
});

test('Promos: only the configured owner in a private chat can issue, list or revoke; Telegram retries are safe',async t => {
  const {db,admin,env,app,telegram} = setup(t);
  assert.equal((await admin('7 дней')).text,undefined);
  env.TELEGRAM_ADMIN_ID = '123';
  delete env.TRIBUTE_API_KEY;
  const stranger = {from:{id:124},chat:{id:124,type:'private'}};
  for (const options of [stranger,{from:{id:124}},{chat:{id:123,type:'group'}},{forward_origin:{type:'user'}}]) {
    assert.equal((await admin('7 дней',options)).text,undefined);
    assert.equal((await admin('Мои промокоды',options)).text,undefined);
  }
  assert.equal((await telegram(123,'private','incorrect')).ok,false);
  assert.match((await admin('/start')).text,/Промокоды/);
  assert.match((await admin('Создать промокод')).text,/активации/);
  const code = gift(await admin('7 дней',{message_id:91}));
  assert.ok(code);
  assert.equal(gift(await admin('7 дней',{message_id:91})),code);
  assert.equal(gift(await admin('/promo_1')),code);
  assert.equal((await admin('/promo_1',stranger)).text,undefined);
  assert.equal((await admin('Аннулировать №1',stranger)).text,undefined);
  const rows = db.prepare('SELECT * FROM samereply_promos').all();
  assert.equal(rows.length,1);
  assert.equal(JSON.stringify(rows).includes(code),false);
  assert.match((await admin('/revoke_1')).text,/нельзя отменить/);
  await admin('Отмена');
  assert.match((await admin('Мои промокоды')).text,/не использован/);
  await admin('Аннулировать №1');
  assert.equal(gift(await admin('7 дней',{message_id:91})),undefined);
  assert.equal((await app().request('activate',code)).status,'revoked');
  for (let i=0;i<10;i++) await admin('30 дней');
  assert.match((await admin('Мои промокоды')).text,/\/more_2/);
  assert.match((await admin('/more_2')).text,/аннулирован/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM samereply_purchases').get().n,0);
});

for (const days of [7,30]) test('Promo '+days+' days: starts on activation, survives lost replies and expires offline',async t => {
  const {env,app,http,admin,directory,advance,now,opened} = setup(t);
  env.TELEGRAM_ADMIN_ID = '123';
  env.SALES_ENABLED = 'false';
  delete env.TRIBUTE_PRODUCT_5;
  const code = gift(await admin(days+' дней'));
  advance(45*day);
  const expiresAt = now()+days*day;
  const lost = app({http:async (...args)=>{await http(...args); throw new Error('offline');}});
  assert.equal((await lost.request('activate',' '+code.toUpperCase()+' ')).status,'pending');
  advance(day);
  const client = app();
  const active = await client.request('product');
  assert.equal(active.owned,true);
  assert.equal(active.expiresAt,expiresAt);
  assert.match((await admin('Мои промокоды')).text,/действует до/);
  assert.equal(gift(await admin('/promo_1')),undefined);
  const other = app({directory:join(directory,'other')});
  assert.equal((await other.request('activate',code)).status,'used');
  const offline = app({http:async()=>{throw new Error('offline');}});
  const gate = createSendGate({trackDailySends:()=>()=>15},offline);
  const draft = {id:16,revision:1};
  advance((days-1)*day-1);
  assert.equal((await offline.request('access')).owned,true);
  assert.equal(await gate.check(draft),undefined);
  advance(1);
  assert.equal((await gate.check(draft)).remaining,10000);
  assert.equal((await offline.request('access')).owned,false);
  assert.equal((await other.request('activate',code)).status,'expired');
  assert.match((await admin('/promo_1')).text,/срок истёк/);
  assert.deepEqual(opened,[]);
});

test('Lifetime promo: one winner, owner revocation, then paid license unaffected',async t => {
  const {env,admin,directory,advance,app,tribute,getKey} = setup(t);
  env.TELEGRAM_ADMIN_ID = '123';
  const code = gift(await admin('Бессрочно'));
  const clients = [app(),app({directory:join(directory,'second')})];
  const results = await Promise.all(clients.map(x=>x.request('activate',code)));
  assert.deepEqual(results.map(x=>x.status).sort(),['owned','used']);
  const winner = clients[results.findIndex(x=>x.owned)];
  advance(500*day);
  const active = await winner.request('product');
  assert.equal(active.owned,true);
  assert.equal(active.expiresAt,null);
  await admin('/revoke_1');
  await admin('Аннулировать №1');
  advance(3600001);
  assert.equal((await winner.request('product')).ended,'revoked');
  assert.equal((await winner.request('access')).owned,false);
  await tribute();
  assert.equal((await winner.request('activate',await getKey())).owned,true);
  assert.equal((await winner.request('product')).ended,undefined);
});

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

test('Tribute LinkHub checks all offers; legacy checkout stays on Standard; App Store requires a live ID',async t => {
  const {app,env,opened,product,http} = setup(t);
  const blocked = await handle(new Request(endpoint+'checkout',{method:'POST',body:'{"dollars":5}'}),env,
    async () => Response.redirect('https://example.org/'));
  assert.equal(blocked.status,503);
  const a = app();
  assert.equal((await a.request('product')).store,false);
  await a.request('store');
  assert.equal((await a.request('buy',5)).status,'checkout');
  for (const dollars of [10,20,4,'5']) {
    assert.equal((await a.request('buy',dollars)).status,'unavailable');
    const request = new Request(endpoint+'checkout',{method:'POST',body:JSON.stringify({dollars})});
    assert.equal((await handle(request,env,()=>assert.fail('No checkout for other prices'))).status,403);
  }
  await a.request('delivery');
  assert.equal(opened[0],env.TRIBUTE_LINKHUB_URL);
  const legacy = await http(endpoint+'checkout',{method:'POST',body:'{"dollars":5}'});
  assert.deepEqual(await legacy.json(),{slug:'t192054'});
  assert.match(opened[1],/^https:\/\/t\.me\/SRSampleBot\?start=[a-f0-9]{64}$/);
  await a.request('buy',4);
  for (const changes of [{currency:'RUB'},{amount:1000},{acceptCards:false},{status:'pending'},{status:'new'},
    {webLink:'https://web.tribute.tg.evil.test/p/456'},{webLink:'https://web.tribute.tg/d/456'}]) {
    Object.assign(product,changes);
    assert.equal((await a.request('buy',5)).status,'unavailable');
    delete product[Object.keys(changes)[0]];
  }
  env.SALES_ENABLED = 'false';
  await a.request('buy',5);
  assert.equal((await a.request('product')).enabled,false);
  assert.equal(opened.length,2);
  env.APP_STORE_ID = '123456789';
  assert.equal((await a.request('product')).store,false);
  env.APP_STORE_LIVE = 'true';
  assert.equal((await a.request('product')).store,true);
  await a.request('store');
  assert.equal(opened.at(-1),'https://apps.apple.com/app/id123456789');
});

test('LinkHub stays closed for missing or unsafe links and any unapproved or mispriced option',async t=>{
  const {app,env,http,opened} = setup(t);
  const client = app();
  const hub = env.TRIBUTE_LINKHUB_URL;
  for (const url of [undefined,'http://web.tribute.tg/test','https://web.tribute.tg.evil.test/x',
      'https://web.tribute.tg/p/standard','https://web.tribute.tg/test?next=https://example.org']) {
    env.TRIBUTE_LINKHUB_URL = url;
    assert.equal((await client.request('product')).enabled,false);
    const forged = app({http:(path,opts)=>path.endsWith('/checkout') ? Response.json({linkHub:url}) : http(path,opts)});
    env.TRIBUTE_LINKHUB_URL = hub;
    await forged.request('product');
    assert.equal((await forged.request('buy',5)).status,'unavailable');
  }
  for (const bad of [192054,192056,192057]) {
    for (const change of [{status:'new'},{amount:1},{acceptCards:false},{currency:'eur'}]) {
      const request = new Request(endpoint+'checkout',{method:'POST',body:'{"dollars":5,"linkHub":true}'});
      const res = await handle(request,env,async url=>{
        const id = Number(url.split('/').pop());
        return Response.json({id,type:'digital',isCustom:false,status:'approved',acceptCards:true,
          amount:({192054:500,192056:1000,192057:2000})[id],currency:'usd',webLink:'https://web.tribute.tg/p/t'+id,
          ...(id===bad ? change : {})});
      });
      assert.equal(res.status,409);
    }
  }
  assert.deepEqual(opened,[]);
});

test('Repeat purchases of the same product grant one key each, never a donation, wrong amount or email-only identity',async t => {
  const {db,app,directory,tribute,getKey} = setup(t);
  assert.equal((await tribute({amount:499})).status,422);
  assert.equal((await tribute({currency:'eur'})).status,422);
  await tribute({purchase_id:999,telegram_user_id:undefined,trb_user_id:'W-1111'});
  assert.equal(await getKey(),undefined);
  assert.equal(db.prepare('SELECT buyer_hash FROM samereply_purchases').get().buyer_hash,null);
  const keys = new Set();
  for (const [product_id,amount] of [[456,500],[457,1000],[458,2000],[459,500],[192095,500],[191915,500]]) {
    await tribute({purchase_id:product_id,product_id,amount});
    assert.equal(await getKey(),undefined);
  }
  for (let index=0; index<3; index++) {
    const purchase = {purchase_id:712+index,product_id:192054,amount:500};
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

test('The previous listing accepts refunds but no new sales',async t=>{
  const {env,db,tribute,getKey} = setup(t);
  const product_id = Number(env.TRIBUTE_PRODUCT_5);
  await tribute({product_id});
  assert.equal(await getKey(),undefined);
  await tribute({product_id},'digital_product_refunded');
  assert.equal(db.prepare('SELECT refunded FROM samereply_purchases WHERE product_id=?').get(product_id).refunded,1);
});

test('Shared Tribute webhook: buyer gets the same key in five languages; paid and refunded events are idempotent',async t=>{
  const {env,db,http,getKey,telegram,app,directory,tribute} = setup(t);
  env.SALES_ENABLED = 'false';
  const listings = [[192054,500],[192056,1000],[192057,2000]];
  const router = {SAMEREPLY_PRODUCTS:listings.map(([id])=>id),SAME_REPLY:{fetch:http}};
  for (let i=0; i<3; i++) {
    const [product_id,amount] = listings[i];
    const payload = {product_id,purchase_id:500+i,telegram_user_id:1111,amount,currency:'usd'};
    assert.equal((await tribute({...payload,amount:listings[(i+1)%3][1]})).status,422);
    assert.equal((await tribute({...payload,currency:'eur'})).status,422);
    assert.equal(await getKey(),undefined);
    const notify = async(name='new_digital_product')=>{
      const body = JSON.stringify({name,payload},null,2);
      const signature = createHmac('sha256',env.TRIBUTE_API_KEY).update(body).digest('hex');
      const response = await routeTribute(new Request('https://router.example/tribute',{
        method:'POST',headers:{'trbt-signature':signature},body,
      }),router);
      assert.equal(response.status,200);
    };
    await notify();
    await notify();
    assert.equal(await getKey(2222),undefined);
    const key = await getKey();
    assert.match(key,/^SR-[a-f0-9]{32}$/);
    for (const [locale,label] of Object.entries({ru:'Ваш',en:'Your',es:'Tu',pt:'Sua',fr:'Votre',ar:'Your'})) {
      const {text} = await telegram(1111,'private',env.TELEGRAM_WEBHOOK_SECRET,locale);
      assert.ok(text.includes('\n\n'+label+' ') && text.includes(key));
    }
    const client = name=>app({directory:join(directory,name+i)});
    assert.equal((await client('first').request('activate',key)).status,'owned');
    await notify();
    assert.equal(await getKey(),undefined);
    assert.equal((await client('second').request('activate',key)).status,'used');
    await notify('digital_product_refunded');
    await notify('digital_product_refunded');
    await notify();
    assert.equal((await client('third').request('activate',key)).status,'refunded');
  }
  assert.equal(db.prepare('SELECT count(*) n FROM samereply_purchases WHERE refunded=1').get().n,3);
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

const button = message => message.reply_markup?.inline_keyboard[0][0];
const codeFrom = message => new URL(button(message).url).hash.slice(1);

test('Chrome: activation page removes the fragment, targets only SameReply, offers manual entry on phones',
  {skip:!process.env.BROWSER_DRIVER,timeout:15000},async t => {
  const {tribute,telegram,http,getKey} = setup(t);
  await tribute();
  const message = await telegram();
  const url = button(message).url;
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(()=>browser.close());
  for (const phone of [false,true]) {
    const page = await browser.newPage(phone ? {userAgent:'iPhone'} : {});
    // Do not launch a real protocol handler on the test machine.
    await page.addInitScript(()=>Object.defineProperty(document,'hidden',{value:true}));
    const requests = [];
    await page.route('**/*',async route=>{
      const target = route.request().url();
      requests.push(target);
      const response = await http(target);
      await route.fulfill({body:await response.text(),headers:Object.fromEntries(response.headers)});
    });
    await page.goto(url);
    assert.equal(new URL(page.url()).hash,'');
    assert.deepEqual(requests,[url.split('#')[0]]);
    assert.equal(await page.locator('a').isVisible(),!phone);
    if (!phone) assert.equal(activationTicket(await page.locator('a').getAttribute('href')),codeFrom(message));
    assert.match(await page.locator('main').innerText(),/ключ из сообщения бота/);
    await page.goto(url.split('#')[0]+'&test=1#other-scheme');
    assert.equal(await page.locator('a').isVisible(),false);
    assert.ok(await getKey());
  }
});

test('Telegram activation: private paid buyer only, five languages, no credentials in the page or renderer',async t => {
  const {app,env,tribute,telegram,opened,db,http,directory} = setup(t);
  const client = app();
  await client.request('product');
  await client.request('delivery');
  const start = new URL(opened[0]).searchParams.get('start');
  const bot = (lang,id) => telegram(id,'private',env.TELEGRAM_WEBHOOK_SECRET,lang,start);
  assert.equal(button(await bot('ru')),undefined);
  await tribute();
  assert.equal(button(await bot('ru',555)),undefined);
  const key = (await bot('ru')).text.match(/SR-[a-f0-9]{32}/)[0];
  for (const [lang,label] of Object.entries({ru:'Активировать',en:'Activate',fr:'Activer',pt:'Ativar',es:'Activar'})) {
    const message = await bot(lang);
    assert.equal(button(message).text,label+' SameReply');
    const url = new URL(button(message).url);
    assert.equal(url.origin+url.pathname+url.search,endpoint+'open?lang='+lang);
    assert.ok(!url.href.includes(key) && !url.href.includes(start));
    const ticket = codeFrom(message);
    assert.equal(activationTicket('samereply://activate/'+ticket),ticket);
    url.hash = '';
    const response = await http(url);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('referrer-policy'),'no-referrer');
    const html = await response.text();
    assert.match(html,new RegExp('lang="'+lang+'"'));
    assert.ok(!html.includes(key) && !html.includes(ticket));
  }
  const ticket = codeFrom(await bot('ru'));
  const other = app({directory:join(directory,'different')});
  await other.request('product');
  await other.request('delivery');
  assert.equal((await other.request('link',ticket)).status,'stale');
  assert.equal(db.prepare('SELECT installation_hash FROM samereply_purchases').get().installation_hash,null);
  const result = await app().request('link',ticket);
  assert.equal(result.owned,true);
  assert.ok(!JSON.stringify(result).includes(key));
  assert.equal(button(await bot('ru')),undefined);
  assert.equal((await other.request('activate',key)).status,'used');
  const restart = app({http:async()=>{throw new Error('offline');}});
  assert.equal((await restart.request('access')).owned,true);
});

test('Telegram receipt: expired, forged, refunded and duplicate links never grant another installation',async t => {
  const {app,tribute,telegram,advance,getKey,directory} = setup(t);
  await tribute();
  const ticket = codeFrom(await telegram());
  const key = await getKey();
  const client = app();
  const forged = ticket.slice(0,-1)+(ticket.endsWith('0')?'1':'0');
  assert.equal((await client.request('link',forged)).status,'stale');
  advance(600000);
  assert.equal((await client.request('link',ticket)).status,'stale');
  assert.equal(await getKey(),key);
  const fresh = codeFrom(await telegram());
  const other = app({directory:join(directory,'other')});
  const claims = await Promise.all([client.request('link',fresh),other.request('activate',key)]);
  assert.deepEqual(claims.map(r=>r.status).sort(),['owned','used']);
  const winner = claims[0].owned ? client : other;
  const loser = claims[0].owned ? other : client;
  assert.equal((await winner.request('link',fresh)).owned,true);
  assert.equal((await loser.request('link',fresh)).status,'used');
  await tribute({},'digital_product_refunded');
  assert.equal((await loser.request('link',fresh)).status,'refunded');
  assert.equal(button(await telegram()),undefined);
});

test('Telegram receipt: saved before binding, safe after a lost reply and restart past expiry',async t => {
  const {app,env,tribute,http,telegram,advance,directory,getKey} = setup(t);
  await tribute();
  const ticket = codeFrom(await telegram());
  const failed = app({codec:{seal(){throw new Error('denied');}}});
  assert.equal((await failed.request('link',ticket)).owned,false);
  assert.ok(await getKey());
  env.SALES_ENABLED = 'false';
  const lost = app({http:async(...args)=>{await http(...args);throw new Error('offline');}});
  assert.equal((await lost.request('link',ticket)).status,'pending');
  advance(day);
  assert.equal((await app({directory:join(directory,'other')}).request('link',ticket)).owned,false);
  assert.equal((await app().request('product')).owned,true);
  assert.equal((await app().request('product')).expiresAt,null);
  assert.equal(await getKey(),undefined);
});

test('Telegram: two clicks while the bot opens claim once, never replacing a different license',async t => {
  const {app,opened,telegram,env,http,tribute,getKey} = setup(t);
  await tribute();
  const launched = Promise.withResolvers(), close = Promise.withResolvers();
  let attempts = 0;
  const client = app({
    openCheckout(url) { launched.resolve(new URL(url).searchParams.get('start')); return close.promise; },
    http(url,opts) { if (url === endpoint+'activate') attempts++; return http(url,opts); },
  });
  await client.request('product');
  const opening = client.request('delivery');
  const message = await telegram(1111,'private',env.TELEGRAM_WEBHOOK_SECRET,'ru',await launched.promise);
  const claim = () => client.request('link',codeFrom(message));
  const pair = [claim(),claim()];
  close.resolve();
  assert.equal((await opening).status,'delivery');
  assert.deepEqual((await Promise.all(pair)).map(result=>result.owned),[true,true]);
  assert.equal(attempts,1);
  await tribute({purchase_id:713});
  const second = await getKey();
  assert.ok(second);
  await client.request('link',codeFrom(await telegram()));
  assert.equal(await getKey(),second);
  assert.equal(attempts,1);
  assert.deepEqual(opened,[]);
});

test('Telegram: older license service still opens the manual key flow',async t => {
  const {app,opened} = setup(t);
  const legacy = app({http:async()=>Response.json({bot:'SRSampleBot',enabled:false})});
  await legacy.request('product');
  await legacy.request('delivery');
  assert.deepEqual(opened,['https://t.me/SRSampleBot?start=license']);
});

for (const windows of [true,false]) test('Telegram links: cold and warm '+(windows ? 'Windows' : 'Mac')+' startup, only trusted renderer can claim',async t => {
  const {app,tribute,telegram} = setup(t);
  await tribute();
  const ticket = codeFrom(await telegram());
  const url = 'samereply://activate/'+ticket;
  for (const bad of [url+'?key=other',url+'/extra',url+'#',url.replace('activate/','activate:80/'),
    'samereply://activate/SR-'+'f'.repeat(32),'https://activate/'+ticket,'--flag='+url]) assert.equal(activationTicket(bad),undefined);
  const events = new EventEmitter(), ipc = new Map(), client = app();
  const sent = [];
  const sender = {isDestroyed:()=>false,send:(...args)=>sent.push(args)};
  const emit = link => windows ? events.emit('second-instance',{},['SameReply.exe',link,'--other'])
    : events.emit('open-url',{preventDefault(){}},link);
  listenForActivation({app:events,windows,argv:windows ? ['SameReply.exe',url] : [],show(){},
    ipc:{handle:(name,callback)=>ipc.set(name,callback)},trusted:event=>assert.equal(event.sender,sender),
    redeem:code=>client.request('link',code)});
  if (!windows) emit(url);
  assert.deepEqual(sent,[]);
  ipc.get('license:listen')({sender});
  assert.deepEqual(sent,[['license:available']]);
  await assert.rejects(ipc.get('license:claim')({sender:null}));
  const claim = () => ipc.get('license:claim')({sender});
  assert.equal((await claim()).owned,true);
  emit(url+'/bad');
  assert.equal(sent.length,1);
  emit(url);
  assert.deepEqual(sent[1],['license:available']);
  assert.equal((await claim()).owned,true);
});
