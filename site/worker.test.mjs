import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';

const origin = 'https://samereply.impria.app';
const inbox = 'verified@example.test';
function form(overrides = {}, headers = {}) {
  const body = new URLSearchParams({email:'reader@example.test',message:'Hello',...overrides});
  return new Request(origin+'/ru/support', {method:'POST',body,headers:{
    Origin:origin, 'CF-Connecting-IP':'192.0.2.1','Content-Length':String(body.toString().length), ...headers
  }});
}

test('SameReply preview: all 15 pages and their navigation links resolve without disclosing the inbox',async () => {
  for (const lang of ['en','ru','es','pt','fr']) {
    for (const page of ['','support','privacy']) {
      const pathname = '/' + [lang==='en'?'':lang,page].filter(Boolean).join('/');
      const response = await worker.fetch(new Request(origin+pathname),{RECIPIENT:inbox});
      assert.equal(response.status,200);
      assert.match(response.headers.get('x-robots-tag'),/noindex/);
      const html = await response.text();
      assert.ok(html.includes('lang="'+lang+'"'));
      assert.equal(html.includes(inbox),false);
      assert.equal(html.includes('<form'),page==='support');
      for (const [,link] of html.matchAll(/href="([^"]+)"/g)) {
        assert.equal((await worker.fetch(new Request(origin+link),{})).status,200,link);
      }
    }
  }
  for(const url of ['https://impria.app/',origin+'/unknown',origin+'/ru/support/invalid']) {
    assert.equal((await worker.fetch(new Request(url),{})).status,404);
  }
});

test('SameReply preview: recipient is fixed and refresh after submission does not send again',async () => {
  const sent = [];
  const env = {RECIPIENT:inbox,LIMIT:{limit:()=>({success:true})},MAIL:{send:m=>{sent.push(m);return {messageId:'stub'}}}};
  const request = form({to:'other@example.test',message:'Тест'});
  request.headers.delete('Content-Length');
  const res = await worker.fetch(request,env);
  assert.equal(res.status,303);
  assert.equal(res.headers.get('location'),'/ru/support?sent=1');
  const page = await worker.fetch(new Request(origin+res.headers.get('location')),env);
  assert.match(await page.text(),/Сообщение отправлено/);
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,inbox);
  assert.equal(sent[0].replyTo,'reader@example.test');
  assert.match(sent[0].text,/Тест/);
});

test('SameReply preview: bad posts blocked, failure preserves text without rendering markup',async () => {
  let calls = 0;
  const env = {RECIPIENT:inbox,LIMIT:{limit:()=>({success:false})},MAIL:{send:()=>{calls++;throw new Error('not sent')}}};
  for (const [req,status] of [
    [form({},{Origin:'https://other.example'}),403],
    [form({message:'x'.repeat(40001)}),413],
    [form({website:'bot'}),400], [form({message:' '}),400], [form({message:'a'.repeat(3001)}),400],
    [form({email:'mail@example.test\r\nBcc: another@example.org'}),400], [form(),429]
  ]) assert.equal((await worker.fetch(req,env)).status,status);
  assert.equal(calls,0);
  env.LIMIT.limit = ()=>({success:true});
  const err=await worker.fetch(form({message:'</textarea><script>test</script>'}),env);
  assert.equal(err.status,502);
  assert.equal(calls,1);
  assert.match(await err.text(),/&lt;script&gt;test/);
});
