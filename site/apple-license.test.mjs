import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createApplePass } from '../apple-pass.mjs';
import { createRelay } from '../relay/core.mjs';
import { openMemoryRelayStore } from '../relay/memory-store.mjs';
import { createDesktopInvite } from '../remote/protocol.mjs';
import { handle } from './license-worker.mjs';
import site from './worker.mjs';

// A stand-in for Apple: the same three certificates and marks, made for this run only.
const dir = mkdtempSync(join(tmpdir(),'sr-apple-test-'));
after(() => rmSync(dir,{recursive:true,force:true}));
const openssl = (...args) => execFileSync('openssl',args,{cwd:dir,stdio:'pipe'});
const mark = tail => '1.2.840.113635.100.6.'+tail+'=DER:0500\n';
for (const [name,curve] of [['root','secp384r1'],['middle','secp384r1'],['leaf','prime256v1']])
  openssl('ecparam','-name',curve,'-genkey','-noout','-out',name+'.key');
function issue(name,key,parent,extensions) {
  writeFileSync(join(dir,name+'.ext'),extensions);
  openssl('req','-new','-key',key+'.key','-subj','/CN='+name,'-out',name+'.csr');
  openssl('x509','-req','-in',name+'.csr','-sha384','-days','3650','-extfile',name+'.ext','-out',name+'.pem',
    ...(parent ? ['-CA',parent+'.pem','-CAkey',parent+'.key','-CAcreateserial'] : ['-signkey',key+'.key']));
}
const ca = 'basicConstraints=critical,CA:TRUE\n', end = 'basicConstraints=critical,CA:FALSE\n';
issue('root','root',null,ca);
issue('middle','middle','root',ca+mark('2.1'));
issue('leaf','leaf','middle',end+mark('11.1'));
issue('unmarked','leaf','middle',end);
const cert = name => new X509Certificate(readFileSync(join(dir,name+'.pem')));
const testRoot = cert('root').fingerprint256;

const day = 86400000;
const keys = generateKeyPairSync('ed25519');
const passKey = Buffer.from(keys.publicKey.export({format:'jwk'}).x,'base64url').toString('base64');
const env = {LICENSES:{},LICENSE_SECRET:randomBytes(32).toString('hex'),
  PASS_KEY:keys.privateKey.export({format:'der',type:'pkcs8'}).toString('base64')};
const start = Date.now()+60000;
const purchase = (changes = {}) => ({bundleId:'app.samereply.store',productId:'app.samereply.store.plus.monthly',
  environment:'Production',originalTransactionId:'2000000000000001',signedDate:start,expiresDate:start+30*day,...changes});
function signed(data,chain = ['leaf','middle','root'],alg = 'ES256') {
  const text = [{alg,x5c:chain.map(name => cert(name).raw.toString('base64'))},data]
    .map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  return text+'.'+sign('sha256',Buffer.from(text),{key:readFileSync(join(dir,'leaf.key')),dsaEncoding:'ieee-p1363'}).toString('base64url');
}
const server = (now = () => start,...root) => (url,options) =>
  handle(new Request(url,options),env,() => assert.fail('No outside request'),now,...root);
const ask = async (transaction,now,root = testRoot) => (await server(() => now ?? start,root)(
  'https://samereply.com/api/license/apple',{method:'POST',body:JSON.stringify({transaction})})).json();

test('Apple: a signed subscription gets a pass, capped at 10 days and at the paid date plus grace',async () => {
  const until = reply => Number(reply.pass.split('.')[1]);
  const early = await ask(signed(purchase()));
  assert.equal(early.status,'valid');
  assert.equal(until(early),start+10*day);
  assert.equal(until(await ask(signed(purchase()),start+32*day)),start+33*day);
  assert.deepEqual(await ask(signed(purchase()),start+33*day),{status:'expired'});
  assert.equal((await ask(signed(purchase({environment:'Sandbox'})))).status,'valid');
  // Renewals keep the same computer identity; another buyer gets a different one.
  const plan = reply => reply.pass.slice(0,32);
  assert.equal(plan(await ask(signed(purchase({expiresDate:start+60*day})))),plan(early));
  assert.notEqual(plan(await ask(signed(purchase({originalTransactionId:'2'})))),plan(early));
});

test('Apple: anything not signed by Apple for this subscription is refused',async () => {
  const good = signed(purchase());
  const [header,,signature] = good.split('.');
  const edited = header+'.'+Buffer.from(JSON.stringify(purchase({expiresDate:start+900*day}))).toString('base64url')+'.'+signature;
  const refused = {
    'edited after signing':edited,
    'certificate without the purchase mark':signed(purchase(),['unmarked','middle','root']),
    'missing certificate':signed(purchase(),['leaf','root']),
    'middle without its mark':signed(purchase(),['leaf','leaf','root']),
    'other algorithm':signed(purchase(),undefined,'none'),
    'signed outside the certificate dates':signed(purchase({signedDate:1})),
    'no signing date':signed(purchase({signedDate:undefined})),
    'another app':signed(purchase({bundleId:'app.other'})),
    'old one-time purchase':signed(purchase({productId:'app.samereply.store.removeSendDelay',expiresDate:undefined})),
    'Xcode purchase':signed(purchase({environment:'Xcode'})),
    'no expiry':signed(purchase({expiresDate:undefined})),
    'not a signature':'abc','no value':undefined,
  };
  for (const [reason,value] of Object.entries(refused)) assert.deepEqual(await ask(value),{status:'invalid'},reason);
  assert.deepEqual(await ask(signed(purchase({revocationDate:start}))),{status:'revoked'});
  // Production uses Apple's own root, so this stand-in must fail there.
  const live = await server()('https://samereply.com/api/license/apple',{method:'POST',body:JSON.stringify({transaction:good})});
  assert.deepEqual(await live.json(),{status:'invalid'});
});

test('Apple: the app opens the relay after a purchase, survives an outage, closes when it ends',async () => {
  let time = start, online = true, calls = 0, store = {status:'transaction',owned:false};
  const now = () => time;
  const client = createApplePass({now,request:async operation => (assert.equal(operation,'transaction'),store),
    http:async (...args) => { calls++; if (!online) throw new Error('offline'); return server(now,testRoot)(...args); }});
  await client.refresh();
  assert.equal(client.pass(),undefined);
  assert.equal(calls,0);

  store = {status:'transaction',owned:true,jws:signed(purchase())};
  await client.refresh();
  const relay = createRelay(openMemoryRelayStore(),{now,passKey});
  const {auth} = await createDesktopInvite({relay:'wss://relay.example/relay'});
  assert.ok((await relay.connect('id',{...auth,pass:client.pass()})).connection.plan);
  await client.refresh();
  assert.equal(calls,1);

  online = false;
  time += 9.5*day;
  await client.refresh();
  assert.ok(client.pass(),'an outage keeps the current pass');
  time += day;
  assert.equal(client.pass(),undefined);
  online = true;
  await client.refresh();
  assert.ok(client.pass());

  store = {status:'unavailable',owned:false};
  await client.refresh();
  assert.ok(client.pass(),'a StoreKit failure is not the end of the subscription');
  store = {status:'transaction',owned:false};
  await client.refresh();
  assert.equal(client.pass(),undefined);
});

test('Apple: in-app support is mailed only for a current subscription',async () => {
  const mail = [];
  const siteEnv = {RECIPIENT:'owner@example.com',LIMIT:{limit:async () => ({success:true})},
    MAIL:{send:async message => (mail.push(message),{messageId:'1'})},
    LICENSE_SERVICE:{fetch:(url,options) => server(() => start,testRoot)(url,options)}};
  let store = {status:'transaction',owned:false};
  const client = createApplePass({version:'1.3.0',os:'15.1',request:async () => store,
    http:(url,options) => site.fetch(new Request(url,{...options,headers:{'CF-Connecting-IP':'203.0.113.1'}}),siteEnv)});
  const input = {topic:'bug',email:'user@example.com',message:'Hello',lang:'en'};
  assert.deepEqual(await client.feedback(input),{status:'license'});
  store = {status:'unavailable',owned:false};
  assert.deepEqual(await client.feedback(input),{status:'error'});
  store = {status:'transaction',owned:true,jws:signed(purchase({expiresDate:start-10*day}))};
  assert.deepEqual(await client.feedback(input),{status:'license'});
  assert.equal(mail.length,0);
  store = {status:'transaction',owned:true,jws:signed(purchase())};
  assert.deepEqual(await client.feedback(input),{status:'sent'});
  assert.match(mail[0].subject,/Mac App Store/);
  assert.doesNotMatch(mail[0].text+mail[0].subject,new RegExp(store.jws.slice(0,40)));
});

test('Released apps still reach the license service at the first address; strangers do not',async () => {
  const at = async origin => (await server(() => start,testRoot)(origin+'/api/license/apple',
    {method:'POST',body:JSON.stringify({transaction:signed(purchase())})})).status;
  assert.equal(await at('https://samereply.impria.app'),200);
  assert.equal(await at('https://samereply.com'),200);
  assert.equal(await at('https://samereply.example'),404);
  const page = url => site.fetch(new Request(url),{});
  assert.equal((await page('https://samereply.impria.app/privacy')).status,200);
  assert.equal((await page('https://samereply.com/privacy')).status,200);
  assert.equal((await page('https://samereply.example/privacy')).status,404);
});
