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
