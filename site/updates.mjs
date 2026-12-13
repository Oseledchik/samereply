// Explicit allowlist, no bucket listing, user-controlled paths or external redirects.
export async function macUpdate(request, env) {
  const path = new URL(request.url).pathname;
  const headers = {'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff'};
  const empty = status => new Response(null,{status,headers});
  const head = request.method === 'HEAD';
  if (!head && request.method !== 'GET') return empty(405);
  const entries = env.MAC_RELEASES;
  if (!Array.isArray(entries) || !env.UPDATES) return empty(404);
  const json = data => head ? empty(200) : Response.json(data,{headers});
  if (path === '/updates/mac-arm64.json') {
    return json(entries.map(({version,critical,notes}) => ({version,critical,notes})));
  }
  const match = /^\/updates\/mac-arm64\/(\d{1,8}\.\d{1,8}\.\d{1,8})\.(zip|json)$/.exec(path);
  if (!match) return empty(404);
  const [,version,ext] = match;
  const entry = entries.find(item => item.version === version);
  if (!entry) return empty(404);
  const file = 'SameReply-'+version+'-mac-arm64.zip';
  try {
    if (ext === 'json') {
      if (!await env.UPDATES.head(file)) return empty(404);
      const updateTo = {
        version, name:'SameReply '+version, notes:entry.notes?.en || '',
        url:'https://samereply.impria.app/updates/mac-arm64/'+version+'.zip',
      };
      return json({currentRelease:version,releases:[{version,updateTo}]});
    }
    const obj = await (head ? env.UPDATES.head(file) : env.UPDATES.get(file));
    if (!obj) return empty(404);
    return new Response(head ? null : obj.body,{headers:{...headers,
      'Content-Type':'application/zip','Content-Length':String(obj.size),'ETag':obj.httpEtag}});
  } catch { return empty(503); }
}
