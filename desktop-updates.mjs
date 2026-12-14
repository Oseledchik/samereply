const stable = /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/;
const compare = (a,b) => {
  const [x,y,z] = a.split('.').map(Number), [i,j,k] = b.split('.').map(Number);
  return x-i || y-j || z-k;
};

// A later ordinary release must not hide a missed security fix.
export function selectUpdate(releases, current, owned) {
  if (!Array.isArray(releases) || !stable.test(current)) throw new Error('Invalid catalog');
  let selected;
  const seen = new Set();
  for (const entry of releases) {
    if (typeof entry?.version !== 'string' || !stable.test(entry.version) || seen.has(entry.version) ||
        typeof entry.critical !== 'boolean') throw new Error('Invalid release');
    seen.add(entry.version);
    if (!owned && !entry.critical) continue;
    if (compare(entry.version, selected?.version ?? current) > 0) selected = entry;
  }
  return selected;
}

export function createUpdates({current, access, base, prepare, install, authenticate, http = fetch}) {
  let checking, available, downloading, ready, started;
  async function lookup() {
    const response = await http(base+'.json',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('Catalog unavailable');
    const entries = await response.json();
    if (authenticate) for (const entry of entries) authenticate(entry);
    const owned = await access();
    available = selectUpdate(entries,current,owned);
    if (!available) return {status:owned ? 'current' : 'license'};
    const {version,critical,notes} = available;
    const localized = {};
    for (const lang of ['ru','en','es','pt','fr']) {
      if (typeof notes?.[lang] === 'string') localized[lang] = notes[lang].slice(0,1000);
    }
    return {status:'available',version,critical,notes:localized};
  }
  function check() {
    if (ready) return Promise.resolve({status:'ready',version:ready});
    if (downloading) return Promise.resolve({status:'downloading'});
    checking ??= lookup().catch(() => { available = null; return {status:'error'}; })
      .finally(() => { checking = null; });
    return checking;
  }
  async function download(selected) {
    if (!selected.critical && !await access()) return {status:'license'};
    await prepare(selected);
    ready = selected.version;
    return {status:'ready',version:ready};
  }
  return {
    startup() { return started ??= check(); },
    check,
    async prepare(version) {
      if (ready && ready === version) return {status:'ready',version};
      if (!available || available.version !== version || checking || ready) return {status:'error'};
      if (downloading) return {status:'downloading'};
      downloading = true;
      try { return await download(available); }
      catch { return {status:'error'}; }
      finally { downloading = false; }
    },
    async install(shutdown) {
      if (!ready) throw new Error('Update not ready');
      await install(shutdown);
    },
  };
}
