import assert from 'node:assert/strict';
import { createHmac,generateKeyPairSync,randomBytes } from 'node:crypto';
import { createRelay } from '../relay/core.mjs';
import { openMemoryRelayStore } from '../relay/memory-store.mjs';
import { createDesktopInvite } from '../remote/protocol.mjs';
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

const endpoint = 'https://samereply.com/api/license/';
const keys = generateKeyPairSync('ed25519');
const passKey = Buffer.from(keys.publicKey.export({format:'jwk'}).x,'base64url').toString('base64');
const settle = () => new Promise(resolve => setTimeout(resolve,30));
function setup(t) {
  const db = new DatabaseSync(':memory:');
  const directory = mkdtempSync(join(tmpdir(),'sr-tribute-test-'));
  t.after(() => { db.close(); rmSync(directory,{recursive:true,force:true}); });
  db.exec(readFileSync(new URL('licenses.sql',import.meta.url),'utf8'));
  const env = {
    LICENSE_SECRET:randomBytes(32).toString('hex'),TRIBUTE_API_KEY:randomBytes(32).toString('hex'),
    TELEGRAM_WEBHOOK_SECRET:randomBytes(32).toString('hex'),PASS_KEY:keys.privateKey.export({format:'der',type:'pkcs8'}).toString('base64'),
    TELEGRAM_BOT:'SRSampleBot',SALES_ENABLED:'true',TRIBUTE_PRODUCT_ID:'77',TRIBUTE_PRODUCT_URL:'https://web.tribute.tg/p/plus',
    LICENSES:{batch:async list => list.map(statement => statement.run()),prepare:sql => ({bind:(...args) => ({
      first:() => db.prepare(sql).get(...args),run:() => db.prepare(sql).run(...args),
      all:() => ({results:db.prepare(sql).all(...args)}),
    })})},
  };
  const offline = async () => { throw new Error('Unexpected request'); };
  let time = Date.now(), messageId = 1, purchaseId = 500;
  const now = () => time;
  const advance = ms => { time += ms; };
  const http = (url,opts) => handle(new Request(url,opts),env,offline,now);
  const post = (path,body,headers) => http(endpoint+path,{method:'POST',headers,body});
  function tribute(payload = {},name = 'new_digital_product',tamper = false) {
    const body = JSON.stringify({name,payload:{product_id:77,purchase_id:purchaseId++,telegram_user_id:1111,amount:500,currency:'usd',purchase_created_at:new Date(time).toISOString(),...payload}});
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
  return {db,env,tribute,telegram,getKey,app,http,directory,opened,admin,now,advance};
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
  const product = {product_id:item.product_id,brand_id:env.DODO_BRAND_ID,is_recurring:true,
    license_key_enabled:false,price:{type:'recurring_price',price:500,currency:'USD',payment_frequency_count:1,payment_frequency_interval:'Month'}};
  const session = {id:'cks_example',created_at:new Date(now()).toISOString()};
  const checkout = {session_id:session.id,checkout_url:'https://test.checkout.dodopayments.com/session/'+session.id};
  const payment = {checkout_session_id:session.id,brand_id:env.DODO_BRAND_ID,payment_id:'pay_example',status:'succeeded',
    currency:'USD',total_amount:500,subscription_id:'sub_example',customer:{email:'no-storage@example.test'}};
  const plan = {subscription_id:'sub_example',product_id:item.product_id,status:'active',
    next_billing_date:new Date(now()+30*day).toISOString(),customer:{customer_id:'cus_example',email:'no-storage@example.test'}};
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
      assert.equal(body.feature_flags.allow_discount_code,false);
      assert.equal(body.customer,undefined);
      assert.equal(body.installation,undefined);
      return Response.json(checkout);
    }
    if (path === '/checkouts/'+session.id) return Response.json(session);
    if (path === '/payments/pay_example') return Response.json(payment);
    if (path === '/subscriptions/sub_example') return Response.json(plan);
    if (path === '/customers/cus_example/customer-portal/session') return Response.json({link:'https://customer.dodopayments.com/session/x'});
    throw new Error('Unexpected request');
  };
  const http = (url,opts) => handle(new Request(url.replace('https://samereply.com','http://127.0.0.1:8787'),opts),env,provider ?? fake,now);
  const post = (name,data) => http(endpoint+name,{method:'POST',body:JSON.stringify(data)});
  return {...f,http,post,pay,product,checkout,session,payment,plan,calls,app:(extra={})=>f.app({http,...extra})};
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
    assert.equal(f.db.prepare('SELECT count(*) n FROM samereply_subscriptions').get().n,0);
  });
}

test('Dodo: subscribe, recover a lost response, renew, cancel at period end, resume',async t => {
  const f = dodoFixture(t);
  const {env,app,opened,calls,db,pay,advance,now,plan} = f;
  const client = app({http:async (url,opts) => {
    const response = await f.http(url,opts);
    if (url.endsWith('card-check') && (await response.clone().json()).status === 'valid') throw new Error('lost');
    return response;
  }});
  const offer = await client.request('product');
  assert.deepEqual([offer.enabled,offer.delivery,offer.card],[false,false,true]);
  const result = await client.request('card',5);
  assert.equal(result.status,'cardOpen');
  assert.doesNotMatch(JSON.stringify(result),/cks_|proof|installation|key|url/);
  assert.equal((await client.request('card',5)).status,'cardOpen');
  assert.equal(calls.filter(p=>p==='/checkouts').length,1);
  env.DODO_ENABLED = 'false';
  f.session.payment_status = 'processing';
  assert.equal((await client.request('card-check')).status,'cardWaiting');
  pay();
  plan.status = 'pending';
  assert.equal((await client.request('card-check')).status,'cardWaiting');
  assert.equal(db.prepare('SELECT count(*) n FROM samereply_subscriptions').get().n,0);
  plan.status = 'active';
  assert.equal((await client.request('card-check')).status,'cardUnknown');
  assert.equal(client.pass(),undefined);
  let changes = 0;
  const restarted = app({onChange:() => changes++});
  await restarted.request('card-check');
  let state = await restarted.request('entitlement');
  assert.deepEqual([state.owned,state.subscription,state.expiresAt],[true,true,now()+33*day]);
  assert.ok(changes);
  assert.match(restarted.pass(),/^[a-f0-9]{32}\.\d{13}\.[a-f0-9]{128}$/);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM samereply_subscriptions').all()),/example.test|SR-/);
  // Nothing goes to the network between daily checks, however often access is asked.
  const before = calls.length;
  for (let i=0; i<200; i++) assert.equal((await restarted.request('entitlement')).owned,true);
  assert.equal(calls.length,before);
  advance(day+1);
  await restarted.request('entitlement');
  assert.equal(calls.length,before+1);
  assert.equal((await restarted.request('manage')).status,'access');
  assert.equal(opened.at(-1),'https://customer.dodopayments.com/session/x');
  // Renewed.
  advance(29*day);
  plan.next_billing_date = new Date(now()+30*day).toISOString();
  assert.equal((await restarted.request('entitlement')).owned,true);
  // A failed card keeps the paid status at Dodo for its own grace period, then stops.
  plan.status = 'on_hold';
  advance(day+1);
  state = await restarted.request('entitlement');
  assert.deepEqual([state.owned,state.ended],[false,'lapsed']);
  assert.equal(restarted.pass(),undefined);
  assert.equal((await restarted.request('activate','SRP-'+'0'.repeat(32))).status,'invalid');
  plan.status = 'active';
  advance(3600001);
  assert.equal((await restarted.request('entitlement')).owned,true);
  assert.ok(restarted.pass());
});

test('Dodo: offline works until the paid date plus grace, never longer',async t => {
  const f = dodoFixture(t);
  const client = f.app();
  await client.request('product');
  await client.request('card',5);
  f.pay();
  assert.equal((await client.request('card-check')).owned,true);
  const offline = f.app({http:async () => { throw new Error('offline'); }});
  f.advance(32*day);
  assert.equal((await offline.request('entitlement')).owned,true);
  f.advance(2*day);
  assert.equal((await offline.request('entitlement')).owned,false);
  f.plan.next_billing_date = new Date(f.now()+20*day).toISOString();
  assert.equal((await f.app().request('entitlement')).owned,true);
});

test('Dodo: cancelling at once still leaves the paid month, but no more',async t => {
  const f = dodoFixture(t);
  const client = f.app();
  await client.request('product');
  await client.request('card',5);
  f.pay();
  const {expiresAt} = await client.request('card-check');
  f.plan.status = 'cancelled';
  f.plan.next_billing_date = new Date(f.now()+60*day).toISOString();
  f.advance(20*day);
  const state = await client.request('entitlement');
  assert.deepEqual([state.owned,state.expiresAt],[true,expiresAt]);
  f.advance(14*day);
  assert.equal((await client.request('entitlement')).owned,false);
});

test('Entering the key on another computer moves the subscription there',async t => {
  const f = dodoFixture(t);
  const old = f.app();
  await old.request('product');
  await old.request('card',5);
  f.pay();
  await old.request('card-check');
  const {key} = await old.request('key');
  const fresh = f.app({directory:join(f.directory,'new')});
  assert.equal((await fresh.request('activate',key)).owned,true);
  f.advance(day+1);
  const state = await old.request('entitlement');
  assert.deepEqual([state.owned,state.ended],[false,'moved']);
  assert.equal((await fresh.request('entitlement')).owned,true);
});

test('Relay: only a signed, current pass opens the computer side',async t => {
  const {app,admin,env,now,advance} = setup(t);
  env.TELEGRAM_ADMIN_ID = '123';
  const client = app();
  await client.request('activate',gift(await admin('Бессрочно')));
  const relay = createRelay(openMemoryRelayStore(),{now,passKey});
  const {auth} = await createDesktopInvite({relay:'wss://relay.example/relay'});
  const connect = pass => relay.connect('id',{...auth,pass});
  assert.ok((await connect(client.pass())).connection.plan);
  assert.ok(JSON.stringify({...auth,pass:client.pass()}).length <= 512);
  const forged = client.pass().replace(/\.\d{13}\./,'.'+(now()+900*day)+'.');
  for (const bad of [undefined,'',forged]) await assert.rejects(connect(bad),{code:'PLAN'});
  const stale = client.pass();
  advance(11*day);
  await assert.rejects(connect(stale),{code:'PLAN'});
  await client.request('entitlement');
  assert.ok(await connect(client.pass()));
});

test('Versions sold before the subscription are offered nothing',async t => {
  const f = dodoFixture(t);
  const offer = await (await f.http(endpoint+'product')).json();
  assert.equal(offer.enabled,false);
  assert.equal(offer.card,undefined);
  assert.equal(offer.monthly.card,true);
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
  product.price.payment_frequency_interval = 'Year';
  assert.equal((await post('card',input)).status,409);
  product.price.payment_frequency_interval = 'Month';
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
  for (const bad of [{brand_id:'other'},{status:'processing'},{checkout_session_id:'cks_other'},{payment_id:'pay_other'},
    {refund_status:'full'},{subscription_id:null},{subscription_id:'sub_other'}]) {
    Object.assign(f.payment,bad);
    assert.notEqual((await (await post('card-check',claim)).json()).status,'valid');
    for (const k of Object.keys(bad)) delete f.payment[k];
    Object.assign(f.payment,good);
  }
  for (const bad of [{product_id:'pdt_other'},{status:'cancelled'},{next_billing_date:null}]) {
    const saved = {...f.plan};
    Object.assign(f.plan,bad);
    assert.notEqual((await (await post('card-check',claim)).json()).status,'valid');
    Object.assign(f.plan,saved);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM samereply_subscriptions').get().n,0);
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
  assert.equal((await (await handle(new Request(endpoint+'product'),env,http)).json()).monthly.card,false);
  const keys = [];
  env.CARD_LIMIT = {limit:async ({key})=>({success:keys.push(key)===1})};
  const {proof} = await (await post('card',input)).json();
  assert.equal((await post('card',input)).status,429);
  assert.equal(calls,2);
  assert.equal((await (await post('card-check',{...input,proof,session:session.id})).json()).status,'cardOpen');
  assert.deepEqual(keys,['192.0.2.2','192.0.2.2']);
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
  const forged = await send('https://samereply.com/api/feedback',{method:'POST',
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
  assert.equal(db.prepare('SELECT count(*) AS n FROM samereply_subscriptions').get().n,0);
});

for (const days of [7,30]) test('Promo '+days+' days: starts on activation, survives lost replies and expires offline',async t => {
  const {env,app,http,admin,directory,advance,now,opened} = setup(t);
  env.TELEGRAM_ADMIN_ID = '123';
  env.SALES_ENABLED = 'false';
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
  assert.equal((await gate.check(draft)).remaining,15000);
  assert.equal((await offline.request('access')).owned,false);
  assert.equal((await other.request('activate',code)).status,'expired');
  assert.match((await admin('/promo_1')).text,/срок истёк/);
  assert.deepEqual(opened,[]);
});

test('Blogger word: every installation gets 30 days until the last day in Argentina; stop keeps active users',async t => {
  const {env,app,admin,directory,advance,now,db} = setup(t);
  const other = name => app({directory:join(directory,name)});
  assert.equal((await admin('/blogger Españolinfo 07.01')).text,undefined);
  env.TELEGRAM_ADMIN_ID = '123';
  advance(Date.UTC(2026,11,29,15)-now());
  assert.equal((await admin('/blogger Españolinfo 07.01',{from:{id:124},chat:{id:124,type:'private'}})).text,undefined);
  assert.match((await admin('/blogger Españolinfo 07.01')).text,/30 дней Plus, активировать до 07\.01\.2027/);
  assert.match((await admin('/blogger Анастасиади 07.01 7')).text,/7 дней/);
  assert.match((await admin('/blogger ab 07.01')).text,/Нужно слово/);
  assert.match((await admin('/blogger Слово 31.02')).text,/Нужно слово/);

  const first = app();
  const started = now();
  assert.equal((await first.request('activate',' ESPANOLINFO ')).status,'owned');
  assert.equal((await first.request('product')).expiresAt,started+30*day);
  assert.equal((await other('b').request('activate','españolinfo')).status,'owned');
  assert.equal((await other('c').request('activate','анастасиади')).status,'owned');
  assert.equal((await other('d').request('activate','Ispalingvo')).status,'invalid');
  assert.match((await admin('/bloggers')).text,/Españolinfo · активаций: 2/);
  assert.equal((await admin('Мои промокоды')).text.includes('/promo_'),false);
  advance(day);
  assert.equal((await first.request('product')).owned,true);

  assert.match((await admin('/stop espanolinfo')).text,/остановлено/);
  assert.equal((await other('e').request('activate','Españolinfo')).status,'revoked');
  advance(day);
  assert.equal((await first.request('product')).owned,true);

  await admin('/blogger Españolinfo 07.01');
  advance(Date.UTC(2027,0,8,3)-1-now());
  assert.equal((await other('f').request('activate','Españolinfo')).status,'owned');
  advance(1);
  assert.equal((await other('g').request('activate','Españolinfo')).status,'expired');
  assert.equal(db.prepare('SELECT count(*) AS n FROM samereply_word_uses').get().n,4);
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
  // Checked once a day, so a revocation is not seen within the hour.
  advance(3600001);
  assert.equal((await winner.request('product')).owned,true);
  advance(day);
  assert.equal((await winner.request('product')).ended,'revoked');
  assert.equal((await winner.request('access')).owned,false);
  await tribute();
  assert.equal((await winner.request('activate',await getKey())).owned,true);
  assert.equal((await winner.request('product')).ended,undefined);
});

test('Tribute: only a signed purchase of this product grants a key, only in the buyer’s private chat',async t => {
  const {db,env,tribute,telegram,getKey,app,http,opened} = setup(t);
  assert.equal((await tribute({},'new_digital_product',true)).status,401);
  assert.equal((await tribute({telegram_user_id:null})).status,400);
  assert.equal((await tribute({purchase_id:'x'})).status,400);
  await tribute({},'new_donation');
  await tribute({product_id:78});
  assert.equal(await getKey(),undefined);
  const body = JSON.stringify({name:'new_digital_product',payload:{product_id:77,purchase_id:1,telegram_user_id:1111,amount:500,currency:'usd'}});
  const signature = createHmac('sha256',env.TRIBUTE_API_KEY).update(body).digest('hex');
  const route = ids => routeTribute(new Request('https://router.example/tribute',{method:'POST',headers:{'trbt-signature':signature},body}),
    {SAMEREPLY_PRODUCTS:ids,SAME_REPLY:{fetch:http},ORIGINAL:{fetch:async()=>new Response(null,{status:202})}});
  assert.equal((await route([78])).status,200);
  assert.equal(await getKey(),undefined);
  assert.equal((await route([77])).status,200);
  assert.equal((await telegram(1111,'private','bad')).ok,false);
  assert.equal((await telegram(1111,'group')).text,undefined);
  assert.equal(await getKey(2222),undefined);
  const key = await getKey();
  assert.match(key,/^SR-[a-f0-9]{32}$/);
  const rows = JSON.stringify([db.prepare('SELECT * FROM samereply_subscriptions').all(),db.prepare('SELECT * FROM samereply_months').all()]);
  assert.ok(!rows.includes(key) && !rows.includes('1111') && !rows.includes(env.LICENSE_SECRET));
  const client = app();
  await client.request('product');
  await client.request('buy',5);
  assert.deepEqual(opened,['https://web.tribute.tg/p/plus']);
  const state = await client.request('activate',key);
  assert.deepEqual([state.subscription,state.prepaid],[true,true]);
});

test('Tribute: each purchase adds a month to the same key, repeats and refunds are counted once',async t => {
  const {tribute,getKey,advance,now,app,opened} = setup(t);
  const start = now();
  await tribute({purchase_id:1});
  const key = await getKey();
  const client = app();
  assert.equal((await client.request('activate',key)).expiresAt,start+34*day);
  // Paying early keeps the remaining days. The window asks at once after a payment.
  advance(10*day);
  await client.request('manage');
  assert.equal(opened.at(-1),'https://web.tribute.tg/p/plus');
  const second = {purchase_id:2,purchase_created_at:new Date(now()).toISOString()};
  await Promise.all([tribute(second),tribute(second)]);
  advance(3600000);
  await tribute(second);
  assert.equal((await client.request('product')).expiresAt,start+65*day);
  await tribute(second,'digital_product_refunded');
  await tribute(second);
  advance(day);
  assert.equal((await client.request('product')).expiresAt,start+34*day);
  advance(25*day);
  assert.equal((await client.request('entitlement')).ended,'lapsed');
  assert.equal(await getKey(),undefined);
  // A later payment starts a full month and Plus returns without entering the key.
  advance(20*day);
  await tribute({purchase_id:3});
  assert.equal(await getKey(),key);
  const back = await client.request('product');
  assert.deepEqual([back.owned,back.expiresAt],[true,now()+34*day]);
});

test('Tribute: old and new products share a key, handle retries and refunds, and reject unknown payments',async t => {
  const {env,tribute,getKey,now,advance,app,db} = setup(t);
  env.TRIBUTE_ADDITIONAL_PRODUCT_ID = '78';
  const start = now();
  assert.equal((await tribute({product_id:77,purchase_id:101})).status,200);
  const key = await getKey();
  const client = app();
  assert.equal((await client.request('activate',key)).expiresAt,start+34*day);
  advance(day);
  const next = {product_id:78,purchase_id:102,purchase_created_at:new Date(now()).toISOString()};
  assert.equal((await tribute(next)).status,200);
  assert.equal((await tribute(next)).status,200);
  assert.equal(await getKey(),key);
  assert.equal((await client.request('product')).expiresAt,start+65*day);
  assert.equal((await tribute({product_id:79,purchase_id:103})).status,200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM samereply_months').get().n,2);
  assert.equal((await tribute(next,'digital_product_refunded')).status,200);
  assert.equal((await tribute(next,'digital_product_refunded')).status,200);
  assert.equal(db.prepare('SELECT expires_at FROM samereply_subscriptions').get().expires_at,start+34*day);
  assert.equal((await tribute({product_id:77,purchase_id:101},'digital_product_refunded')).status,200);
  assert.equal(await getKey(),undefined);
});

test('Tribute: signed purchases are accepted independent of amount and currency',async t => {
  const {env,tribute,getKey,db,now,advance} = setup(t);
  env.TRIBUTE_ADDITIONAL_PRODUCT_ID = '78';
  const start = now();
  const first = {product_id:77,purchase_id:201,amount:700,currency:'usd'};
  const second = {product_id:78,purchase_id:202,amount:385,currency:'XTR'};
  assert.equal((await tribute(first,'new_digital_product',true)).status,401);
  assert.equal((await tribute({...second,telegram_user_id:null})).status,400);
  assert.equal((await tribute({product_id:79,purchase_id:203,amount:0,currency:'XTR'})).status,200);
  assert.equal((await tribute({...first},'new_donation')).status,200);
  assert.equal(await getKey(),undefined);
  assert.equal((await tribute(first)).status,200);
  const key = await getKey();
  assert.match(key,/^SR-[a-f0-9]{32}$/);
  advance(day);
  assert.equal((await tribute(second)).status,200);
  assert.equal((await tribute(second)).status,200);
  assert.equal(await getKey(),key);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM samereply_months').get().n,2);
  assert.equal(db.prepare('SELECT expires_at FROM samereply_subscriptions').get().expires_at,start+65*day);
  assert.equal((await tribute(second,'digital_product_refunded')).status,200);
  assert.equal((await tribute(second,'digital_product_refunded')).status,200);
  assert.equal((await tribute(second)).status,200);
  assert.equal(db.prepare('SELECT expires_at FROM samereply_subscriptions').get().expires_at,start+34*day);
  assert.equal(await getKey(),key);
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








test('A lost response is retried after restart by the same installation only',async t => {
  const {app,tribute,getKey,http} = setup(t);
  await tribute();
  const key = await getKey();
  const a = app({http:async (...args)=>{await http(...args); throw new Error('disconnected');}});
  assert.equal((await a.request('activate',key)).status,'pending');
  assert.equal((await a.request('access')).owned,false);
  assert.equal((await app().request('product')).owned,true);
  assert.equal((await app().request('access')).owned,true);
  await settle();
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
  assert.equal(db.prepare('SELECT installation_hash FROM samereply_subscriptions').get().installation_hash,null);
  const result = await app().request('link',ticket);
  assert.equal(result.owned,true);
  assert.ok(!JSON.stringify(result).includes(key));
  const restart = app({http:async()=>{throw new Error('offline');}});
  assert.equal((await restart.request('access')).owned,true);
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
});

test('Telegram: two clicks while the bot opens claim once, never replacing a different license',async t => {
  const {app,opened,telegram,env,http,tribute} = setup(t);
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
  await client.request('link',codeFrom(await telegram()));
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
