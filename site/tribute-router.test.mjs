import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac, randomBytes} from 'node:crypto';
import {routeTribute} from './tribute-router.mjs';

const env = {SAMEREPLY_PRODUCTS:[191915,191916,191917,191918]};
const secret = randomBytes(32);
const sign = raw => createHmac('sha256',secret).update(raw).digest('hex');
function request(body, signature = sign(body)) {
  return new Request('https://router.example/tribute',{method:'POST',body,headers:{
    'trbt-signature':signature,'X-SR-Setup':'do-not-forward','Cookie':'do-not-forward',
  }});
}

test('Tribute sends each signed event to one fixed destination, without altering the bytes',async()=>{
  for (const id of [...env.SAMEREPLY_PRODUCTS,42]) {
    for (const name of ['new_digital_product','digital_product_refunded','new_donation']) {
      const body = JSON.stringify({name,payload:{product_id:id,product_name:'caf\u00e9'}},null,2)+'\n';
      const targets = [];
      const receiver = name => ({async fetch(url,options) {
        targets.push([name,url]);
        assert.equal(options.redirect,'manual');
        assert.equal(options.method,'POST');
        assert.deepEqual(options.headers,{'Content-Type':'application/json','trbt-signature':sign(Buffer.from(options.body))});
        assert.equal(Buffer.from(options.body).toString(),body);
        return new Response('private');
      }});
      const response = await routeTribute(request(body),{...env,SAME_REPLY:receiver('sr'),ORIGINAL:receiver('old')});
      assert.equal(response.status,200);
      assert.equal(await response.text(),'');
      assert.deepEqual(targets,[id===42 || name==='new_donation' ?
        ['old','https://impria.app/api/pro/tribute-webhook'] : ['sr','https://samereply.impria.app/api/license/tribute']]);
    }
  }
});

test('Tribute router refuses invalid requests and never reroutes a failed payment',async()=>{
  const calls = [];
  const fail = {async fetch(url) { calls.push(url); throw new Error('offline'); }};
  const setup = {...env,SAME_REPLY:fail,ORIGINAL:fail};
  const body = '{"name":"new_digital_product","payload":{"product_id":191915}}';
  assert.equal((await routeTribute(request(body,''),setup)).status,401);
  assert.equal((await routeTribute(request('{'),setup)).status,400);
  assert.equal((await routeTribute(request(' '.repeat(65537)),setup)).status,413);
  assert.equal((await routeTribute(request(body),{...setup,SAMEREPLY_PRODUCTS:null})).status,503);
  assert.equal((await routeTribute(request(body),{...setup,SAMEREPLY_PRODUCTS:[]})).status,503);
  assert.equal((await routeTribute(request(body),{...setup,SAMEREPLY_PRODUCTS:[42,42]})).status,503);
  assert.deepEqual(calls,[]);
  assert.equal((await routeTribute(request(body),setup)).status,502);
  assert.deepEqual(calls,['https://samereply.impria.app/api/license/tribute']);
  assert.equal((await routeTribute(request(body),{...setup,SAME_REPLY:{fetch:async()=>new Response(null,{status:401})}})).status,401);
  assert.equal((await routeTribute(request(body),{...setup,SAME_REPLY:{fetch:async()=>Response.redirect('https://example.org/')}})).status,502);
});
