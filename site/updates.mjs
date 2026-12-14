// Explicit allowlist, no bucket listing, user-controlled paths or external redirects.
export async function desktopUpdate(request, env) {
  const path = new URL(request.url).pathname;
  const headers = {'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff'};
  const empty = status => new Response(null,{status,headers});
  const head = request.method === 'HEAD';
  if (!head && request.method !== 'GET') return empty(405);
  const disk = env.MAC_DOWNLOAD;
  if (disk && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(disk.version) && path === '/downloads/mac-arm64/'+disk.version+'.dmg') {
    return installer('SameReply-'+disk.version+'-mac-arm64.dmg',disk.size);
  }
  async function installer(name,size) {
    try {
      const obj = head ? await env.UPDATES.head(name) : await env.UPDATES.get(name);
      if (!obj || obj.size !== size) return empty(404);
      return new Response(head ? null : obj.body,{headers:{...headers,
        'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+name+'"',
        'Content-Length':String(obj.size),'ETag':obj.httpEtag}});
    } catch { return empty(503); }
  }
  const windows = path.startsWith('/updates/win-x64');
  // Cloudflare limits each JSON binding to 5 KiB. Older releases follow in order.
  const catalog = windows ? 'WINDOWS_RELEASES' : 'MAC_RELEASES';
  if (!Array.isArray(env[catalog]) || !env.UPDATES) return empty(404);
  const entries = [...env[catalog]];
  for (let part=2; Array.isArray(env[catalog+'_'+part]); part++) {
    entries.push(...env[catalog+'_'+part]);
  }
  const json = data => head ? empty(200) : Response.json(data,{headers});
  if (windows) {
    if (path === '/updates/win-x64.json') {
      return json(entries.map(({version,critical,notes,sha256,size,signature}) =>
        ({version,critical,notes,sha256,size,signature})));
    }
    const match = /^\/updates\/win-x64\/(\d{1,8}\.\d{1,8}\.\d{1,8})\.exe$/.exec(path);
    const release = match && entries.find(item => item.version === match[1]);
    if (!release) return empty(404);
    return installer('SameReply-'+release.version+'-win-x64-Setup.exe',release.size);
  }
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
