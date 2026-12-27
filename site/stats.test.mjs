import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// The Worker bundles the client script as text.
registerHooks({load:(url,context,next) => url.endsWith('/stats-client.txt')
  ? {format:'module',shortCircuit:true,source:'export default '+JSON.stringify(readFileSync(new URL(url),'utf8'))}
  : next(url,context)});
const { default:stats } = await import('./stats.mjs');

test('Stats: only samereply.com visits are counted, as SameReply',async () => {
  const rows = [];
  const env = {RATE:{limit:async () => ({success:true})},
    DB:{prepare:() => ({bind:(...args) => args}),batch:async list => rows.push(list[1])}};
  const id = '11111111-1111-4111-8111-111111111111';
  const body = JSON.stringify({visit:id,id,event:'visit',source:'direct',test:true});
  const post = origin => stats.fetch(new Request(origin+'/api/web-stats',{method:'POST',body,headers:{origin,
    'sec-fetch-site':'same-origin','user-agent':'Safari','content-type':'application/json','content-length':String(body.length)}}),env);
  assert.equal((await post('https://samereply.com')).status,204);
  assert.equal((await post('https://impria.app')).status,404);
  assert.equal(rows.length,1);
  assert.equal(rows[0][0],'samereply');
  assert.match(await (await stats.fetch(new Request('https://samereply.com/funnel.js'),env)).text(),/hostname === 'samereply\.com'/);
});

test('Stats: source comes from the link or the referrer, page language is stored apart',async () => {
  const stored = [];
  const env = {RATE:{limit:async () => ({success:true})},
    DB:{prepare:sql => ({bind:(...args) => ({sql,args})}),batch:async list => stored.push(...list)}};
  const id = '22222222-2222-4222-8222-222222222222';
  const send = async data => {
    const body = JSON.stringify({visit:id,id,event:'visit',test:true,...data});
    return (await stats.fetch(new Request('https://samereply.com/api/web-stats',{method:'POST',body,headers:{
      origin:'https://samereply.com','sec-fetch-site':'same-origin','user-agent':'Safari',
      'content-type':'application/json','content-length':String(body.length)}}),env)).status;
  };
  assert.equal(await send({source:'telegram',lang:'ru'}),204);
  assert.deepEqual(stored.find(q => q.sql.startsWith('INSERT OR IGNORE INTO samereply_visit_lang')).args.slice(1),[1,id,'ru']);
  assert.equal(stored.find(q => q.sql.startsWith('INSERT OR IGNORE INTO web_events')).args[8],'telegram');
  assert.equal(await send({source:'somewhere'}),400);

  const client = readFileSync(new URL('./stats-client.txt',import.meta.url),'utf8');
  const code = client.slice(client.indexOf('const tags'),client.indexOf('function session()'));
  const source = (search,referrer) => new Function('location','document',code+'return referral();')({search},{referrer});
  assert.equal(source('?from=telegram',''),'telegram');
  assert.equal(source('?utm_source=Reddit','https://example.com/'),'reddit');
  assert.equal(source('?from=anything',''),'direct');
  for (const [referrer,expected] of [['https://gemini.google.com/','ai'],['https://www.google.com.ar/','search'],
    ['https://youtu.be/x','youtube'],['https://news.ycombinator.com/item','catalog'],['https://t.me/x','telegram'],
    ['https://l.facebook.com/','social'],['https://samereply.com/ru','internal'],['https://notgithub.com/','other']])
    assert.equal(source('',referrer),expected,referrer);
});
