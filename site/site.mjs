import {downloadPage} from './downloads.mjs';
import existing from './index.mjs';
import resources from './static.mjs';
const host='samereply.com';
// Released apps keep using the first address.
const hosts=[host,'samereply.impria.app'];
const source='https://'+host;
const pages=['/','/ru','/es','/pt','/fr'];
const sitemap='<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+[...pages,...['/privacy','/terms','/voice'].flatMap(p=>pages.map(l=>l==='/'?p:l+p))].map(p=>'  <url><loc>'+source+p+'</loc></url>').join('\n')+'\n</urlset>\n';
const discovery={
 '/sitemap.xml':['application/xml; charset=utf-8',sitemap],
 '/robots.txt':['text/plain; charset=utf-8','User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: '+source+'/sitemap.xml\n']
};
export default {
 async fetch(req,env,ctx){
  const u=new URL(req.url),key=u.pathname;
  // Pages move to the new address. Released apps fail on a redirect, so their calls stay where they are.
  const moved=u.hostname!==host&&hosts.includes(u.hostname)&&['GET','HEAD'].includes(req.method)&&!/^\/(api|updates)\//.test(key);
  if(moved||u.hostname==='www.'+host)return Response.redirect(source+key+u.search,301);
  if(!hosts.includes(u.hostname)||!['GET','HEAD'].includes(req.method))return existing.fetch(req,env,ctx);
  const asset=Object.hasOwn(resources,key)?resources[key]:Object.hasOwn(discovery,key)?discovery[key]:null;
  if(!asset)return existing.fetch(req,env,ctx);
  const [type,data]=asset;
  const headers={
    'Content-Type':type,'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
    'Cache-Control':key.startsWith('/assets/')?'public, max-age=31536000, immutable':'public, max-age=0, must-revalidate',
  };
  if(pages.includes(key)) headers['Content-Security-Policy']="default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";
  const body = pages.includes(key) && req.method !== 'HEAD' ? downloadPage(new TextDecoder().decode(data),key.slice(1)||'en',env) : data;
  return new Response(req.method==='HEAD'?null:body,{headers});
 }
};
