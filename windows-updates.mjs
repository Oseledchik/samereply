import { spawn } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createUpdates } from './desktop-updates.mjs';

const base = 'https://samereply.impria.app/updates/win-x64';
const releaseKey = createPublicKey({format:'der',type:'spki',
  key:Buffer.from('MCowBQYDK2VwAyEADIK1O1AX+SmJSDsKvJt5xYWXLDqnX1irxqEvhCew3mg=','base64')});

// Bind platform, price policy and exact installer bytes to the publisher's signature.
export function windowsPayload({version,critical,size,sha256,notes}) {
  return Buffer.from(JSON.stringify(['SameReply-win-x64-v1',version,critical,size,sha256,
    ...['ru','en','es','pt','fr'].map(lang=>notes?.[lang] ?? '')]));
}

export function verifyWindowsRelease(entry,key=releaseKey) {
  if (!Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > 512*1024*1024 ||
      !/^[0-9a-f]{64}$/.test(entry.sha256) || typeof entry.signature !== 'string' ||
      !verify(null,windowsPayload(entry),key,Buffer.from(entry.signature,'base64'))) {
    throw new Error('Invalid SameReply update signature');
  }
}

async function verifyFile(path,entry) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    if (size > entry.size) throw new Error('Invalid update length');
    hash.update(chunk);
  }
  if (size !== entry.size || hash.digest('hex') !== entry.sha256) throw new Error('Invalid update');
}

async function runInstaller(file) {
  const child = spawn(file,['--updated','--force-run'],{detached:true,stdio:'ignore'});
  await once(child,'spawn');
  child.unref();
}

export function createWindowsUpdates({current,access,directory,quit,http=fetch,launch=runInstaller,key}) {
  const installer = version => join(directory,'SameReply-'+version+'-Setup.exe');
  let pending;
  // Remove only our own installer after a successful upgrade, never the profile.
  void rm(installer(current),{force:true}).catch(()=>{});
  return createUpdates({current,access,base,http,
    authenticate:entry=>verifyWindowsRelease(entry,key),
    async prepare(entry) {
      const url = base+'/'+entry.version+'.exe';
      const response = await http(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(600000)});
      if (response.status !== 200 || !response.body ||
          (response.headers.has('content-length') && Number(response.headers.get('content-length')) !== entry.size)) {
        throw new Error('Invalid installer response');
      }
      await mkdir(directory,{recursive:true,mode:0o700});
      const file = installer(entry.version);
      const part = file+'.part';
      await rm(part,{force:true});
      try {
        await pipeline(response.body,async function* (body) {
          let received = 0;
          for await (const chunk of body) {
            received += chunk.length;
            if (received > entry.size) throw new Error('Installer too large');
            yield chunk;
          }
        },createWriteStream(part,{flags:'wx',mode:0o600}));
        await verifyFile(part,entry);
        await rename(part,file);
        pending = {entry,file};
      } finally { await rm(part,{force:true}); }
    },
    async install(shutdown) {
      const {file,entry} = pending;
      await shutdown();
      // A blocked update can be retried much later. Check the on-disk file again.
      await verifyFile(file,entry);
      await launch(file);
      quit();
    },
  });
}
