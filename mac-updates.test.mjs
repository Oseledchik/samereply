import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMacUpdates } from './mac-updates.mjs';
import { selectUpdate } from './desktop-updates.mjs';
import site from './site/worker.mjs';

const releases = [
  {version:'0.1.10',critical:false,notes:{ru:'Новый интерфейс'}},
  {version:'0.1.3',critical:true,notes:{ru:'Исправление'}},
  {version:'0.1.2',critical:false},
];
const origin = 'https://samereply.impria.app';
function fixture({current='0.1.0',owned=false,verifyApp=async()=>{}}={}) {
  const native = new EventEmitter();
  const requests = [], files = [];
  let installs = 0;
  const env = {MAC_RELEASES:releases, UPDATES:{
    head(name) { files.push(name); return {size:3}; },
    get(name) { files.push(name); return {size:3,body:'zip',httpEtag:'"demo"'}; },
  }};
  const http = (url,options) => {
    requests.push(url);
    return site.fetch(new Request(url,options),env);
  };
  native.setFeedURL = data => { native.feed = data; };
  native.checkForUpdates = () => { native.called = (native.called || 0)+1; };
  native.quitAndInstall = () => { installs++; };
  const updates = createMacUpdates({current,access:async()=>owned,verifyApp,native,http});
  return {updates,http,native,requests,files,env,expire:()=>{owned=false;},installs:()=>installs};
}

test('Updates: split catalog retains older critical releases, feeds and archives',async () => {
  const f = fixture();
  f.env.MAC_RELEASES = releases.slice(0,1);
  f.env.MAC_RELEASES_2 = releases.slice(1,2);
  f.env.MAC_RELEASES_3 = releases.slice(2);
  assert.deepEqual(await (await f.http(origin+'/updates/mac-arm64.json')).json(),releases);
  assert.equal((await f.updates.check()).version,'0.1.3');
  assert.equal((await (await f.http(origin+'/updates/mac-arm64/0.1.3.json')).json()).currentRelease,'0.1.3');
  assert.equal(await (await f.http(origin+'/updates/mac-arm64/0.1.2.zip')).text(),'zip');
  delete f.env.MAC_RELEASES;
  assert.equal((await f.http(origin+'/updates/mac-arm64.json')).status,404);
});

test('Updates: missed security release, normal releases, no downgrades, invalid feeds',async () => {
  assert.equal(selectUpdate(releases,'0.1.3',false),undefined);
  assert.equal(selectUpdate(releases,'0.1.9',true).version,'0.1.10');
  assert.equal(selectUpdate(releases,'0.2.0',true),undefined);
  assert.throws(()=>selectUpdate([{version:'1.0.1-dev',critical:true}],'0.1.0',true));
  assert.throws(()=>selectUpdate([{version:'1.0.1',critical:'false'}],'0.1.0',false));
  const f = fixture();
  assert.equal((await f.updates.startup()).version,'0.1.3');
  assert.equal((await f.updates.startup()).critical,true);
  assert.deepEqual(f.requests,[origin+'/updates/mac-arm64.json']);
  assert.deepEqual(f.files,[]);
  assert.equal(f.native.feed,undefined);
  assert.equal((await f.updates.prepare('0.1.10')).status,'error');
  assert.equal((await f.updates.check()).version,'0.1.3');
  assert.equal(f.requests.length,2);
  assert.equal((await fixture({current:'0.1.3'}).updates.check()).status,'license');
  assert.equal((await fixture({current:'0.1.10',owned:true}).updates.check()).status,'current');
});

test('Updates: explicit click requests one fixed Electron feed and only the listed archive',async () => {
  for (const owned of [false,true]) {
    const f = fixture({owned});
    const {version} = await f.updates.check();
    assert.equal(version,owned?'0.1.10':'0.1.3');
    await assert.rejects(f.updates.install(async()=>{}),/not ready/);
    const waiting = f.updates.prepare(version);
    assert.equal((await f.updates.prepare(version)).status,'downloading');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.native.called,1);
    const url = origin+'/updates/mac-arm64/'+version;
    assert.deepEqual(f.native.feed,{url:url+'.json',serverType:'json'});
    const feed = await (await f.http(url+'.json')).json();
    assert.equal(feed.currentRelease,version);
    const archive = feed.releases[0].updateTo.url;
    assert.equal(archive,url+'.zip');
    assert.equal(await (await f.http(archive)).text(),'zip');
    assert.deepEqual(f.files,Array(2).fill('SameReply-'+version+'-mac-arm64.zip'));
    f.native.emit('update-downloaded');
    assert.equal((await waiting).status,'ready');
    assert.equal(f.installs(),0);
    assert.equal((await f.updates.prepare(version)).status,'ready');
    assert.equal(f.native.called,1);
    await assert.rejects(f.updates.install(async()=>{throw Error('database close failed');}),/database close failed/);
    assert.equal(f.installs(),0);
    await f.updates.install(async()=>{});
    assert.equal(f.installs(),1);
  }
});

test('Updates: expired activation, failed signature, missing file or network do not install',async () => {
  const f = fixture({owned:true});
  const {version} = await f.updates.check();
  f.expire();
  assert.equal((await f.updates.prepare(version)).status,'license');
  assert.equal(f.native.feed,undefined);
  const unsigned = fixture({verifyApp:async()=>{throw Error('unsigned');}});
  await unsigned.updates.startup();
  assert.equal((await unsigned.updates.prepare('0.1.3')).status,'error');
  assert.equal(unsigned.native.feed,undefined);
  const g = fixture();
  await g.updates.startup();
  const download = g.updates.prepare('0.1.3');
  await new Promise(resolve=>setImmediate(resolve));
  g.native.emit('error',Error('failed'));
  assert.equal((await download).status,'error');
  await assert.rejects(g.updates.install(async()=>{}),/not ready/);
  assert.equal(g.installs(),0);
  assert.equal((await g.http(origin+'/updates/mac-arm64/0.0.1.zip')).status,404);
  g.env.UPDATES.head=()=>null;
  assert.equal((await g.http(origin+'/updates/mac-arm64/0.1.3.json')).status,404);
  delete g.env.MAC_RELEASES;
  assert.equal((await g.updates.check()).status,'error');
});
