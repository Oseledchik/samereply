import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';
import {translate} from '../public/i18n.js';

const origin = 'https://samereply.com';
const inbox = 'verified@example.test';
function form(overrides = {}, headers = {}) {
  const body = new URLSearchParams({email:'reader@example.test',message:'Hello',...overrides});
  return new Request(origin+'/ru/support', {method:'POST',body,headers:{
    Origin:origin, 'CF-Connecting-IP':'192.0.2.1','Content-Length':String(body.toString().length), ...headers
  }});
}

test('SameReply preview: all 20 pages and their navigation links resolve without disclosing the inbox',async () => {
  for (const lang of ['en','ru','es','pt','fr']) {
    for (const page of ['','support','privacy','terms','voice']) {
      const pathname = '/' + [lang==='en'?'':lang,page].filter(Boolean).join('/');
      const response = await worker.fetch(new Request(origin+pathname),{RECIPIENT:inbox});
      assert.equal(response.status,200);
      if (page === 'voice') assert.match(response.headers.get('content-security-policy'),/img-src 'self'; script-src 'self'/);
      const html = await response.text();
      // Privacy and Terms may be found in search; the home stand-in and support may not.
      const open = ['privacy','terms','voice'].includes(page);
      assert.equal(/noindex/.test(response.headers.get('x-robots-tag') || ''),!open,pathname);
      assert.equal(/name="robots" content="noindex/.test(html),!open,pathname);
      if (open) assert.ok(html.includes('<link rel="canonical" href="'+origin+pathname+'">'));
      assert.ok(html.includes('lang="'+lang+'"'));
      assert.equal(html.includes(inbox),false);
      assert.doesNotMatch(html,/web\.tribute\.tg|\/api\/license|\$(?:10|20)\b|<dialog\b/i);
      assert.equal(/<script\b/i.test(html),page==='voice',pathname);
      assert.equal(html.includes('<form'),page==='support');
      for (const [,link] of html.matchAll(/href="([^"]+)"/g)) {
        const target = new URL(link, origin);
        if (target.origin === origin) {
          assert.equal((await worker.fetch(new Request(target),{})).status,200,link);
        } else {
          if (page === 'support') {
            assert.ok(['https://t.me/TributeSupportBot','https://t.me/SameReplyKeysBot?start=license'].includes(link),link);
            continue;
          }
          assert.notEqual(page, 'voice', link);
          if (page === 'terms') { assert.equal(link,'https://github.com/Oseledchik/samereply/blob/main/LICENSE'); continue; }
          assert.equal(page, 'privacy');
          assert.equal(target.protocol, 'https:');
          assert.ok(['openai.com','www.anthropic.com','policies.google.com','ai.google.dev','www.cloudflare.com'].includes(target.hostname),link);
        }
      }
    }
  }
  for(const url of ['https://impria.app/',origin+'/unknown',origin+'/ru/support/invalid']) {
    assert.equal((await worker.fetch(new Request(url),{})).status,404);
  }
});

test('Slashes and capitals lead to our own pages, anything else gets a readable 404',async()=>{
  const get = (path,method='GET') => worker.fetch(new Request(origin+path,{method}),{});
  for (const [from,to] of [['/ru/','/ru'],['/RU','/ru'],['/es/support/','/es/support'],['/Privacy','/privacy'],['/fr/terms/?a=1','/fr/terms?a=1'],['/en/','/']]) {
    const res = await get(from);
    assert.equal(res.status,301,from);
    assert.equal(res.headers.get('location'),to);
  }
  const lost = await get('/ru/nothing');
  assert.equal(lost.status,404);
  assert.match(await lost.text(),/Страница не найдена[\s\S]*href="\/ru"/);
  assert.equal((await get('//evil.example/')).status,404);
  for (const path of ['/api/nothing','/assets/nothing.js']) assert.equal(await (await get(path)).text(),'');
  assert.equal((await get('/ru/','POST')).status,404);
});

const supportUrls = {en:'/support',ru:'/ru/support',es:'/es/support',pt:'/pt/support',fr:'/fr/support'};
test('Support: five languages, source-specific instructions, direct Apple links and a shared free contact form',async()=>{
  for (const [lang,url] of Object.entries(supportUrls)) {
    for (const apple of [false,true]) {
      const suffix = apple ? '?source=appstore' : '';
      const page = await worker.fetch(new Request(origin+url+suffix),{});
      assert.equal(page.status,200);
      const html = await page.text();
      const source = html.match(/<nav class="source"[^>]*>([\s\S]*?)<\/nav>/)[1];
      assert.equal(source.match(/aria-current/g).length,1);
      assert.ok(source.includes('href="'+url+suffix+'" aria-current="page"'));
      assert.ok(source.includes('href="'+url+(apple?'':'?source=appstore')+'"'));
      for (const [code,target] of Object.entries(supportUrls))
        assert.ok(html.includes('href="'+target+suffix+'" lang="'+code+'"'),lang+' → '+code);
      assert.ok(html.includes('<form method="post" action="'+url+suffix+'"'));
      for (const fragment of ['name="email"','name="message"','value="general" selected','value="activation"','value="privacy"','type="submit"','Sergei Oseledchik'])
        assert.ok(html.includes(fragment),fragment);
      const text = key => translate(lang,key);
      if (apple) {
        assert.ok(html.includes(text('Настройки')+' → Mac App Store → SameReply Plus → '+text('Восстановить покупку')));
        const locale = {en:'',ru:'/ru-ru',es:'/es-lamr',pt:'/pt-br',fr:'/fr-fr'}[lang];
        assert.ok(html.includes('href="https://support.apple.com'+locale+'/billing"'));
        assert.doesNotMatch(html,/Dodo Payments|Tribute|Telegram|t\.me\/|SameReplyKeysBot|Remove Send Delay/i);
        assert.ok(!html.includes(text('Ключ или промокод')));
      } else {
        assert.ok(html.includes(text('Настройки')+' → '+text('Лицензия SameReply')+' → SameReply Plus · '+text('Ключ или промокод')));
        assert.ok(html.includes(text('Активировать')+' SameReply'));
        assert.match(html,/Dodo Payments/);
        assert.match(html,/https:\/\/t\.me\/SameReplyKeysBot\?start=license/);
        assert.match(html,/https:\/\/t\.me\/TributeSupportBot/);
        assert.doesNotMatch(html,/support\.apple\.com/);
      }
    }
  }
});

test('Chrome: support source selection on desktop and mobile without submitting the form', {skip:!process.env.BROWSER_DRIVER}, async t=>{
  const {chromium} = await import(process.env.BROWSER_DRIVER);
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  const unexpected = [];
  await page.route('**/*', async route=>{
    const req = route.request();
    if (req.method()!=='GET' || new URL(req.url()).origin!==origin) {
      unexpected.push(req.method());
      return route.abort();
    }
    const response = await worker.fetch(new Request(req.url()),{});
    await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  for (const width of [375,1280]) {
    await page.setViewportSize({width,height:820});
    await page.goto(origin+'/support?source=appstore');
    for (const [lang,path] of Object.entries(supportUrls)) {
      await page.locator('footer a[lang="'+lang+'"]').click();
      for (const suffix of ['?source=appstore','']) {
        assert.equal(page.url(),origin+path+suffix);
        assert.equal(await page.locator('.source [aria-current]').getAttribute('href'),path+suffix);
        assert.equal(await page.locator('form button').isEnabled(),true);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.locator('.source a:not([aria-current])').click();
        await page.waitForURL(origin+path+(suffix?'':'?source=appstore'));
      }
    }
  }
  assert.deepEqual(unexpected,[]);
});

test('Privacy pages include the lock states, data disclosures and local support links', async () => {
  const locales = [
    ['', 'Privacy Policy', 'Unlocked', 'No AI', 'Turn off translation'],
    ['/ru', 'Политика конфиденциальности', 'Замок открыт', 'Без ИИ', 'Выключить перевод'],
    ['/es', 'Política de privacidad', 'Candado abierto', 'Sin IA', 'Desactivar traducción'],
    ['/pt', 'Política de privacidade', 'Cadeado aberto', 'Sem IA', 'Desativar tradução'],
    ['/fr', 'Politique de confidentialité', 'Cadenas ouvert', 'Sans IA', 'Désactiver la traduction']
  ];
  for (const [prefix, title, open, closed, disable] of locales) {
    const response = await worker.fetch(new Request(origin + prefix + '/privacy'), {});
    const html = await response.text();
    const main = html.split('<main>')[1].split('</main>')[0];
    for (const phrase of ['2026', '<h1>'+title+'</h1>', open, closed, disable, 'WhatsApp',
      'OpenAI', 'Anthropic', 'Google', 'Gemini', 'Cloudflare', 'Sergei Oseledchik', 'Dodo Payments', 'Tribute', 'Telegram']) {
      assert.ok(main.includes(phrase), prefix + ': ' + phrase);
    }
    assert.match(main, /<p>[^<]*Mac App Store[^<]*SameReply Plus[^<]*15[^<]*Apple[^<]*<\/p>/);
    assert.doesNotMatch(main, /Remove Send Delay|undefined|\{support\}|<script|<form/);
    assert.equal(main.match(/<h2 /g)?.length, 8);
    assert.equal(main.split('href="'+prefix+'/support"').length - 1, 2);
    for (const [target] of locales) assert.ok(html.includes('href="'+target+'/privacy" lang='));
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
    [form({topic:'question'}),400], [form({topic:'bug'}),400],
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
