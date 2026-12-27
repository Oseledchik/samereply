// Visit counter of samereply.com. Writes into the web_events table it has always used; that table is
// shared, so the page language of a visit has a table of its own.
import client from './stats-client.txt';

const events = ['visit','download_menu','mac','windows'];
const sources = ['direct','search','social','internal','other','telegram','youtube','reddit','ai','catalog','email'];
const langs = ['en','ru','es','pt','fr'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const headers = {'cache-control':'no-store','x-content-type-options':'nosniff'};
const reply = status => new Response(null,{status,headers});

export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    if (url.hostname !== 'samereply.com' || url.protocol !== 'https:') return reply(404);
    const h = request.headers;
    if (url.pathname === '/funnel.js' && ['GET','HEAD'].includes(request.method)) {
      return new Response(request.method === 'HEAD' ? null : client,
        {headers:{...headers,'content-type':'text/javascript; charset=utf-8'}});
    }
    if (url.pathname !== '/api/web-stats') return reply(404);
    // A non-identifying opt-out for the operator's browser.
    if (request.method === 'GET' && /^\?exclude=[01]$/.test(url.search)) {
      if (h.get('sec-fetch-dest') !== 'document' || /prefetch/i.test(h.get('sec-purpose') || '')) return reply(403);
      const off = url.search.endsWith('1');
      return new Response(off ? 'Этот браузер исключён из статистики SameReply.' : 'Исключение для этого браузера снято.',
        {headers:{...headers,'content-type':'text/plain; charset=utf-8','x-robots-tag':'noindex',
          'set-cookie':'ignore_site_stats=1; Domain=samereply.com; Path=/; Secure; SameSite=Lax; Max-Age='+(off?31536000:0)}});
    }
    if (request.method !== 'POST') return reply(405);
    if (h.get('origin') !== url.origin || h.get('sec-fetch-site') !== 'same-origin') return reply(403);
    const ua = h.get('user-agent') || '';
    if (h.get('dnt') === '1' || h.get('sec-gpc') === '1' || !ua ||
        /bot|crawler|spider|headless|lighthouse|pagespeed|preview|curl|wget|^node|python|playwright|puppeteer|httpclient|go-http/i.test(ua) ||
        request.cf?.botManagement?.verifiedBot || h.get('cookie')?.includes('ignore_site_stats=1')) return reply(204);
    if (h.get('content-type') !== 'application/json' || !(Number(h.get('content-length')) <= 384) ||
        !h.has('content-length')) return reply(400);
    const limit = await env.RATE.limit({key:h.get('cf-connecting-ip') || 'unknown'});
    if (!limit.success) return reply(429);
    const data = await request.json().catch(()=>null);
    if (!data || !uuid.test(data.visit) || !uuid.test(data.id) || typeof data.visit !== 'string' ||
        typeof data.id !== 'string' || typeof data.test !== 'boolean' || !events.includes(data.event) ||
        !sources.includes(data.source) ||
        Object.keys(data).some(k=>!['visit','id','event','source','test','first','lang'].includes(k)) ||
        (data.event === 'visit') !== (data.visit === data.id)) return reply(400);
    const action = data.event === 'visit' ? 0 : ['base_open','download_menu'].includes(data.event) ? 2 : 4;
    if (data.first != null && ![0,1,action,action|1].includes(data.first)) return reply(400);
    const now = Date.now() - 3*3600000;
    const day = time => new Date(time).toISOString().slice(0,10);
    const device = /Mobile|Android|iPad|Tablet/i.test(ua) ? 'mobile' : 'desktop';
    await env.DB.batch([
      env.DB.prepare('DELETE FROM web_events WHERE day < ?').bind(day(now-89*86400000)),
      env.DB.prepare('INSERT OR IGNORE INTO web_events (site,day,test,visit,id,event,country,device,source,first_flags) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .bind('samereply',day(now),Number(data.test),data.visit,data.id,data.event,request.cf?.country || 'XX',device,data.source,data.first ?? null),
      // Pages cached before this field existed send no language.
      ...(langs.includes(data.lang) ? [
        env.DB.prepare('DELETE FROM samereply_visit_lang WHERE day < ?').bind(day(now-89*86400000)),
        env.DB.prepare('INSERT OR IGNORE INTO samereply_visit_lang (day,test,visit,lang) VALUES (?,?,?,?)')
          .bind(day(now),Number(data.test),data.visit,data.lang),
      ] : [])
    ]);
    return reply(204);
  }
};
