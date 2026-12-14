import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync,createHash,sign } from 'node:crypto';
import { mkdtemp,rm,readdir,readFile,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWindowsUpdates,windowsPayload } from './windows-updates.mjs';
import site from './site/worker.mjs';

const {privateKey,publicKey} = generateKeyPairSync('ed25519');
const setup = Buffer.from('fixture, not an executable');
function release(version,critical) {
  const entry = {version,critical,size:setup.length,sha256:createHash('sha256').update(setup).digest('hex'),notes:{ru:'Тест'}};
  return {...entry,signature:sign(null,windowsPayload(entry),privateKey).toString('base64')};
}

async function fixture(t,owned=true) {
  const directory = await mkdtemp(join(tmpdir(),'samereply-update-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const events = [], calls = [];
  const data = {body:setup,size:setup.length,httpEtag:'"sample"'};
  const entries = [release('0.2.7',false),release('0.2.6',true)];
  const env = { WINDOWS_RELEASES:entries.slice(0,1), WINDOWS_RELEASES_2:entries.slice(1), UPDATES:{
    get(file) {events.push(file); return data;}, head() {return data;},
  }};
  const http = (url,options={})=>{
    calls.push(url);
    return site.fetch(new Request(url,options),env);
  };
  const updates = createWindowsUpdates({current:'0.2.5',key:publicKey,directory,http,access:async()=>owned,
    launch:async file=>{assert.deepEqual(await readFile(file),setup);events.push('run');},quit:()=>events.push('quit')});
  return {entries,http,events,calls,data,directory,updates,expire:()=>{owned=false;}};
}
test('Windows: startup once, manual check, critical for all, one install only after shutdown', async t=>{
  for(const owned of [true,false]) {
    const {updates,calls,events}=await fixture(t,owned);
    const version=owned?'0.2.7':'0.2.6';
    assert.equal((await updates.startup()).version,version);
    assert.equal((await updates.startup()).notes.ru,'Тест');
    assert.deepEqual(calls,['https://samereply.impria.app/updates/win-x64.json']);
    assert.equal((await updates.check()).critical,!owned);
    assert.equal(calls.length,2);
    assert.equal((await updates.prepare('../wrong')).status,'error');
    const pending=updates.prepare(version);
    assert.equal((await updates.prepare(version)).status,'downloading');
    assert.equal((await pending).status,'ready');
    assert.equal((await updates.prepare(version)).status,'ready');
    await assert.rejects(updates.install(async()=>{throw Error('unsaved');}));
    await updates.install(async()=>events.push('shutdown'));
    assert.deepEqual(events,['SameReply-'+version+'-win-x64-Setup.exe','shutdown','run','quit']);
  }
});
test('Windows: expired license, bad signature, edited policy, truncated or replaced EXE never run',async t=>{
  for (const problem of ['signature','policy','expired','short','oversized','hash','replaced']) {
    const {data,entries,updates,expire,events,directory}=await fixture(t);
    if (problem==='signature') entries[0].signature='bad';
    if (problem==='policy') entries[0].critical=true;
    const result=await updates.startup();
    if (['signature','policy'].includes(problem)) {
      assert.equal(result.status,'error');assert.equal(events.length,0);continue;
    }
    if (problem==='expired') expire();
    if (problem==='short') data.body=setup.subarray(1);
    if (problem==='oversized') data.body=Buffer.concat([setup,setup]);
    if (problem==='hash') data.body=Buffer.alloc(setup.length);
    const {status}=await updates.prepare(result.version);
    if (problem==='replaced') {
      assert.equal(status,'ready');
      await writeFile(join(directory,(await readdir(directory))[0]),'new bytes');
    } else {
      assert.equal(status,problem==='expired'?'license':'error');
      assert.deepEqual(await readdir(directory),[]);
    }
    await assert.rejects(updates.install(async()=>{}));
    assert.ok(!events.includes('run'));
  }
});
test('Windows: download routes serve only published versions and matching sizes',async t=>{
  const {http,data}=await fixture(t);
  const root='https://samereply.impria.app/updates/win-x64/';
  const head=await http(root+'0.2.7.exe',{method:'HEAD'});
  assert.equal(head.status,200);
  assert.match(head.headers.get('content-disposition'),/SameReply-0\.2\.7-win-x64-Setup.exe/);
  assert.equal((await http(root+'1.0.0.exe')).status,404);
  assert.equal((await http(root+'0.2.7.exe',{method:'POST'})).status,405);
  data.size++;
  assert.equal((await http(root+'0.2.7.exe')).status,404);
});
