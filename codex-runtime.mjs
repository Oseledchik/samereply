import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { localAgentEnvironment } from './agent-selection.mjs';

const run = promisify(execFile);
const release = '0.177.4';
const packages = {
  'darwin-arm64': ['codex-aarch64-apple-darwin',115173177,'3e43ec65bf306ff632639c68dda3be8569abae488898e5ac32fd33ddaf0338f1'],
  'win32-x64': ['codex-x86_64-pc-windows-msvc.exe',131936588,'16a0ee67afa1a9bbf5efe294784ea35ebcc655485a5d903d310374b74065d6b3'],
};

// Only the app-private copy is writable. Never run an installer script or change the user's CLI.
export function codexRuntime(directory,{allowInstall=false,env=localAgentEnvironment(),http=fetch,override=process.env.DIALOG_CODEX_BIN}={}) {
  const windows = process.platform === 'win32';
  const name = windows ? 'codex.exe' : 'codex';
  const managed = join(directory,name);
  const artifact = packages[process.platform+'-'+process.arch];
  const installable = !!(allowInstall && artifact && !override && !process.mas);
  const paths = (env.PATH || '').split(delimiter).filter(isAbsolute).map(dir=>join(dir,name));
  if (process.platform === 'darwin') paths.push('/opt/homebrew/bin/codex','/usr/local/bin/codex','/Applications/Codex.app/Contents/Resources/codex');
  const binary = () => override || (existsSync(managed) ? managed : paths.find(file => existsSync(file)) || name);
  let pending, controller;
  async function probe(file) {
    try {
      const {stdout} = await run(file,['--version'],{env,timeout:5000,windowsHide:true,maxBuffer:16384});
      return /^codex-cli\s+\d+\./i.test(stdout.trim());
    } catch { return false; }
  }
  async function download(signal) {
    if (await probe(binary())) return;
    const [member,size,hash] = artifact;
    await mkdir(directory,{recursive:true,mode:0o700});
    const scratch = await mkdtemp(join(directory,'.download-'));
    try {
      const archive = join(scratch,'codex.tar.gz');
      const res = await http('https://github.com/openai/codex/releases/download/rust-v'+release+'/'+member+'.tar.gz',{signal});
      if (!res.ok || !res.body) throw new Error('Codex download failed');
      const digest = createHash('sha256');
      let bytes = 0;
      await pipeline(res.body,async function* (chunks) {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > size) throw new Error('Codex size mismatch');
          digest.update(chunk);
          yield chunk;
        }
      },createWriteStream(archive,{flags:'wx',mode:0o600}),{signal});
      if (bytes !== size || digest.digest('hex') !== hash) throw new Error('Codex integrity check failed');
      const tar = windows ? join(env.SystemRoot,'System32','tar.exe') : '/usr/bin/tar';
      await run(tar,['-xzf',archive,'-C',scratch,member],{signal,timeout:60000,windowsHide:true});
      const file = join(scratch,member);
      await chmod(file,0o700);
      if (!windows) await run('/usr/bin/codesign',['--verify','--strict',file],{signal,timeout:15000});
      if (!await probe(file)) throw new Error('Codex did not start');
      signal.throwIfAborted();
      await rename(file,managed);
    } finally { await rm(scratch,{recursive:true,force:true}); }
  }
  return {
    binary,
    async check() { return {installed:await probe(binary()),installable}; },
    install:installable ? () => {
      if (pending) return pending;
      controller = new AbortController();
      pending = download(AbortSignal.any([controller.signal,AbortSignal.timeout(300000)]))
        .finally(()=>{ pending = controller = undefined; });
      return pending;
    } : undefined,
    async stop() { controller?.abort(); await pending?.catch(()=>{}); },
  };
}
