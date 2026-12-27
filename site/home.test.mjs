import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import worker from './worker.mjs';

const origin = 'https://samereply.com';
const locales = { '/': 'en', '/ru': 'ru', '/es': 'es-AR', '/pt': 'pt-BR', '/fr': 'fr' };
const tags = {...locales,'/es':'es','/pt':'pt'};
const mime = {html:'text/html', css:'text/css', js:'text/javascript', svg:'image/svg+xml', woff2:'font/woff2',
  avif:'image/avif', webp:'image/webp', txt:'text/plain'};
const ASSETS = {
  async fetch(request) {
    const {pathname} = new URL(request.url);
    try {
      const file = await readFile(new URL('./home' + pathname, import.meta.url));
      return new Response(request.method === 'HEAD' ? null : file, {
        headers: {'Content-Type':mime[pathname.split('.').at(-1)]}
      });
    } catch (err) {
      if (err.code === 'ENOENT') return new Response(null, {status:404});
      throw err;
    }
  }
};
const local = (path, method = 'GET') => worker.fetch(new Request(new URL(path, origin), {method}), {ASSETS});
const launch = {
  ASSETS,MAC_DOWNLOAD:{version:'0.2.6',size:4},WINDOWS_RELEASES:[{version:'0.2.6',size:4}],
  UPDATES:{get:async()=>({size:4,body:'test'}),head:async()=>({size:4})},
};
const live = (path,method='GET') => worker.fetch(new Request(new URL(path,origin),{method}),launch);

test('Both downloads in five languages, no checkout, no unknown files, no changes to Mac feed',async()=>{
  const soon = {'/':'Coming soon','/ru':'Скоро','/es':'Próximamente','/pt':'Em breve','/fr':'Bientôt'};
  for (const path of Object.keys(locales)) {
    const page = await live(path);
    assert.match(page.headers.get('content-security-policy'),/connect-src 'self';/);
    const html = await page.text();
    assert.equal(html.split('<script defer src="/funnel.js"></script>').length,2);
    assert.ok(html.includes(` DMG</a><button type="button" class="store-soon" disabled>Mac App Store · ${soon[path]}</button></div>`));
    assert.doesNotMatch(html,/href="[^"]*apps\.apple\.com/);
    assert.match(html,/href="#CTA"/);
    assert.doesNotMatch(html,/downloads-note|Unsigned installer/);
    assert.match(html,/<div class="windows"><h2>Windows<\/h2><p>x64 · 0\.2\.6<\/p><a [^>]+ download>[^<]+ EXE<\/a><\/div>/);
    assert.match(html, /data-dest="PRICE">[^<]*Plus<\/button>/);
    assert.match(html, /class="priceIntro"><h2>[^<]*15[^<]*<\/h2>\s*<div class="ten">15 /);
    const plus = html.match(/class="directVersion">([\s\S]*?)<\/div>/)?.[1] || '';
    assert.match(plus, /<h2>SameReply Plus<\/h2><p>[^<]+<\/p><p>[^<]*5[^<]*<\/p><small class="sale-note">[^<]+<\/small>/);
    assert.match(plus, /<p>(?:\$5 в месяц|\$5 a month|US\$5 por mes|US\$ 5 por mês|5 \$ US par mois)\. /);
    assert.match(plus, /Критические|critical|críticas|critiques/i);
    assert.doesNotMatch(plus, /10|20|Tribute|Supporter|Patron|<a\b|<button|Remove Send Delay/);
    assert.doesNotMatch(html,/web\.tribute\.tg|t\.me\/|\/api\/license|undefined|<title>SameReply (?:for|para|для|pour) Mac\s*:/);
    const links = [...html.matchAll(/href="([^"]+)" download/g)].map(m=>m[1]);
    assert.deepEqual(links,['/downloads/mac-arm64/0.2.6.dmg','/updates/win-x64/0.2.6.exe']);
    for (const link of links) {
      const head = await live(link,'HEAD');
      assert.equal(head.status,200);
      assert.match(head.headers.get('content-disposition'),/attachment; filename="SameReply-/);
      assert.equal(await (await live(link)).text(),'test');
    }
  }
  assert.equal((await live('/downloads/mac-arm64/0.2.5.dmg')).status,404);
  assert.equal((await live('/downloads/mac-arm64/0.2.6.dmg','POST')).status,405);
  assert.equal((await live('/updates/mac-arm64.json')).status,404);
});

test('Main button: direct file for the visitor’s system, share on a phone', async () => {
  const main = async (path,agent) => (await (await worker.fetch(new Request(new URL(path,origin),{headers:{'User-Agent':agent}}),launch)).text());
  for (const path of Object.keys(locales)) {
    const mac = await main(path,'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    assert.match(mac,/heroDownload" href="\/downloads\/mac-arm64\/0\.2\.6\.dmg" download>/);
    assert.match(await main(path,'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'),/heroDownload" href="\/updates\/win-x64\/0\.2\.6\.exe" download>/);
    assert.match(mac,/class="heroNote">[^<]*ChatGPT/);
    assert.doesNotMatch(mac,/shareLink"/);
    const phone = await main(path,'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Mobile');
    assert.equal(phone.match(/<button type="button" class="download shareLink/g)?.length,2);
    const [script] = phone.match(/\/assets\/share\.[0-9a-f]{12}\.js/);
    assert.equal((await local(script)).status,200);
  }
});

test('Windows scan note appears only for the exact scanned build, in five languages', async () => {
  const env = {...launch, WINDOWS_RELEASES:[{version:'1.2.0',size:4}]};
  const sha = '7ed2d0a843c074e4f2926345d96b0fd84100d23e61d31fca475c9b05da9dc5bb';
  for (const path of Object.keys(locales)) {
    const html = await (await worker.fetch(new Request(new URL(path,origin)),env)).text();
    assert.ok(html.includes(`<p class="scan">`));
    assert.ok(html.includes(`href="https://www.virustotal.com/gui/file/${sha}"`));
    assert.ok(html.includes(`SHA-256: ${sha}`));
    assert.doesNotMatch(await (await live(path)).text(), /<p class="scan">|virustotal/);
  }
});

test('Home: five real pages before release, no checkout and working navigation', async () => {
  for (const [path, lang] of Object.entries(locales)) {
    const response = await local(path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('x-robots-tag'), /noindex/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const html = await response.text();
    assert.ok(html.includes('<html lang="' + lang + '">'));
    assert.ok(html.includes('<link rel="canonical" href="' + origin + path + '">'));
    for (const [other, tag] of Object.entries(tags)) {
      assert.ok(html.includes('hreflang="' + tag + '" href="' + origin + other + '"'));
      assert.ok(html.includes('value="' + other + '"'));
    }
    assert.doesNotMatch(html, /<meta name="robots"/);
    assert.match(html, /<div id="phoneAccess"[\s\S]*?<div id="life">/);
    assert.ok(html.includes('<button data-dest="phoneAccess">'));
    assert.match(html, /<h1>[^<]{3,}/);
    assert.match(html, /class="priceIntro">[\s\S]*?15[\s\S]*?16[\s\S]*?15/);
    assert.doesNotMatch(html, /web\.tribute\.tg|t\.me|\/api\/license|(?:\$|USD\s*)(?:10|20)\b|<form\b|\.dmg|ru-01-preview|undefined|index\.html/i);
    assert.deepEqual(html.match(/<dialog\b[^>]*>/g), [
      '<dialog id="advisor" aria-labelledby="chooseTitle">',
      '<dialog class="languagesList" aria-labelledby="langTitle">'
    ]);
    const scripts = html.match(/<script\b[^>]*>/g);
    assert.equal(scripts.length, 2);
    assert.match(scripts[0], /^<script defer src="\/assets\/[a-z]{2}\.[0-9a-f]{12}\.js">$/);
    assert.match(scripts[1], /^<script defer src="\/assets\/context\.[0-9a-f]{12}\.js">$/);
    assert.equal(html.match(/loading="lazy"/g)?.length, 6);
    // The page script moves #familiar right after #HERO, so the screenshots must stay inside #HERO.
    assert.match(html, /<details class="appLook"><summary>[\s\S]*?<\/details><\/div><div id="familiar"/);
    for (const name of ['desk','chat','phone']) assert.match(html, new RegExp(`"/assets/look-${name}-${locales[path].slice(0,2)}\\.[0-9a-f]{12}\\.webp"`));
    assert.equal(html.match(/<source type="image\/avif"/g)?.length, 4);
    for (const [,link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (['https://impria.app/','https://github.com/Oseledchik/samereply','https://github.com/WhiskeySockets/Baileys'].includes(link)) continue;
      const target = new URL(link, origin + path);
      assert.equal(target.origin, origin);
      assert.equal((await local(target, 'HEAD')).status, 200, link);
    }
    for (const suffix of ['support','privacy','terms']) {
      const href = (path === '/' ? '' : path) + '/' + suffix;
      assert.ok(html.includes('href="' + href + '"'));
      const dest = await local(href);
      assert.equal(dest.headers.get('cache-control'), 'no-store');
      assert.ok((await dest.text()).includes('href="' + path + '"'));
    }
  }
});

test('Home: only content-addressed static files are immutable', async () => {
  for (const file of await readdir(new URL('./home/assets/', import.meta.url))) {
    const path = '/assets/' + file;
    const res = await local(path);
    assert.equal(res.status, 200);
    const data = Buffer.from(await res.arrayBuffer());
    assert.equal(file.split('.')[1], createHash('sha256').update(data).digest('hex').slice(0,12));
    assert.match(res.headers.get('cache-control'), /immutable/);
    if (file.endsWith('.js')) assert.doesNotMatch(data.toString(), /tribute\.tg|t\.me\/|\/api\/license|\.dmg|ru-01-preview/i);
    assert.equal((await local(path, 'POST')).status, 405);
  }
  for (const path of ['/home-en.html','/assets/main.css','/assets/ru-01-preview.png','/assets/missing.012345abcdef.js','/index.html']) {
    const res = await local(path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
});

test('Chrome: local worker, cold page and full scroll, desktop and phone', {skip: !process.env.BROWSER_DRIVER}, async t => {
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  for (const [width,height] of [[1440,900],[390,844]]) {
    for (const path of Object.keys(locales)) {
      const page = await browser.newPage({viewport:{width,height},deviceScaleFactor:width < 500 ? 2 : 1,serviceWorkers:'block'});
      page.setDefaultTimeout(5000);
      const errors = [], requests = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        // Served by the separate web-download-stats Worker.
        if (url.pathname === '/funnel.js') return route.fulfill({contentType:'text/javascript',body:''});
        if (url.origin !== origin || route.request().method() !== 'GET') {
          errors.push(url.href);
          return route.abort();
        }
        const response = await live(url);
        if (!response.ok) errors.push(url.pathname);
        const body = Buffer.from(await response.arrayBuffer());
        requests.push([url.pathname, body.length]);
        await route.fulfill({status:response.status, headers:Object.fromEntries(response.headers), body});
      });
      const size = () => requests.reduce((sum, [,bytes]) => sum + bytes, 0);
      await page.goto(origin + path, {waitUntil:'networkidle'});
      const initial = size();
      assert.deepEqual(errors, []);
      assert.ok(initial < 115000, JSON.stringify(requests)); // без сжатия, с блоками про контекст и телефон
      assert.ok(!requests.some(([url]) => /\.(avif|webp)$/.test(url)));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await page.locator('.showNames').click();
      assert.equal(await page.locator('.languagesList[open] li').count(), 61);
      await page.keyboard.press('Escape');
      for (const index of [1,2,3,0]) {
        const button = page.locator('.modes button').nth(index);
        await button.click();
        assert.equal(await button.getAttribute('aria-pressed'), 'true');
      }
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += innerHeight * .7) {
          scrollTo({top:y,behavior:'instant'});
          await new Promise(requestAnimationFrame);
        }
      });
      await page.waitForFunction(() => [...document.querySelectorAll('picture img')].filter(i => !i.closest('.appLook')).every(i => i.complete && i.naturalWidth));
      const photos = requests.filter(([url]) => /\.(avif|webp)$/.test(url));
      t.diagnostic(path + ' ' + width + ' px: ' + initial + ' / ' + size() + ' B; ' + photos.map(([url])=>url.split('.')[0].slice(8)).join(', '));
      assert.equal(photos.length,4);
      assert.ok(photos.every(([url]) => url.endsWith('.avif')));
      assert.ok(size() < 500000);
      await page.locator('.appLook summary').click();
      await page.waitForFunction(() => [...document.querySelectorAll('.appLook img')].every(i => i.complete && i.naturalWidth));
      const shots = requests.map(([url]) => url).filter(url => url.startsWith('/assets/look-')).map(url => url.split('.')[0].slice(13, -3)).sort();
      assert.deepEqual(shots, [width < 500 ? 'chat' : 'desk', 'phone']);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await page.locator('.directVersion a,.directVersion button').count(),0);
      assert.equal(await page.locator('.directVersion h2').innerText(),'SameReply Plus');
      assert.equal(await page.locator('.directVersion').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
      assert.equal(await page.locator('#CTA a[download]').count(),2);
      assert.equal(await page.evaluate(()=>[...document.querySelectorAll('#CTA a[download]')].every(el=>{
        const r=el.getBoundingClientRect();
        return r.width>80 && r.left>=0 && r.right<=innerWidth;
      })),true);
      await page.locator('#chooseAI').click();
      await page.locator('#advisor .options button').last().click();
      assert.equal(await page.locator('#advisor .options button').last().getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('Escape');
      const next = path === '/ru' ? '/' : '/ru';
      await page.locator('#lang').selectOption(next);
      await page.waitForURL(origin + next);
      assert.equal(await page.getAttribute('html','lang'), locales[next]);
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
});
