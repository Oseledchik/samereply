import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { delimiter, isAbsolute, join, win32 } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { localAgentEnvironment } from './agent-selection.mjs';

const run = promisify(execFile);
const release = '0.177.4';
const packages = {
  'darwin-arm64': ['codex-aarch64-apple-darwin',115173177,'3e43ec65bf306ff632639c68dda3be8569abae488898e5ac32fd33ddaf0338f1'],
  'win32-x64': ['codex-x86_64-pc-windows-msvc.exe',131936588,'16a0ee67afa1a9bbf5efe294784ea35ebcc655485a5d903d310374b74065d6b3'],
};

export function codexCandidates({ platform = process.platform, env = {} } = {}) {
  const windows = platform === 'win32';
  const name = windows ? 'codex.exe' : 'codex';
  const pathJoin = windows ? win32.join : join;
  const checkAbs = windows ? win32.isAbsolute : isAbsolute;
  const paths = (env.PATH || '').split(windows ? ';' : delimiter).filter(dir => dir && checkAbs(dir)).map(dir => pathJoin(dir, name));
  if (platform === 'darwin') paths.push('/opt/homebrew/bin/codex', '/usr/local/bin/codex', '/Applications/Codex.app/Contents/Resources/codex');
  if (windows) {
    const local = env.LOCALAPPDATA || (env.USERPROFILE ? win32.join(env.USERPROFILE, 'AppData', 'Local') : '');
    if (local) paths.push(
      win32.join(local, 'Programs', 'Codex', 'resources', 'codex.exe'),
      win32.join(local, 'Programs', 'Codex', 'codex.exe'),
      win32.join(local, 'Microsoft', 'WindowsApps', 'codex.exe'),
      win32.join(local, 'Microsoft', 'WinGet', 'Links', 'codex.exe'),
    );
  }
  return [...new Set(paths)];
}

// Only the app-private copy is writable. Never run an installer script or change the user's CLI.
export function codexRuntime(directory,{allowInstall=false,env=localAgentEnvironment(),http=fetch,override=process.env.DIALOG_CODEX_BIN,platform=process.platform,exists=existsSync,runCommand=run}={}) {
  const windows = platform === 'win32';
  const name = windows ? 'codex.exe' : 'codex';
  const managed = (windows ? win32.join : join)(directory,name);
  const artifact = packages[platform+'-'+process.arch];
  const installable = !!(allowInstall && artifact && !override && !process.mas);
  const paths = codexCandidates({ platform, env });
  const safeExists = file => { try { return exists(file); } catch { return false; } };
  const candidates = () => override ? [override] : [...new Set([managed, ...paths])].filter(safeExists);
  let verified = '', pending, controller;
  const binary = () => override || (verified && safeExists(verified) ? verified : candidates()[0] || name);
  async function probe(file) {
    try {
      const {stdout} = await runCommand(file,['--version'],{env,timeout:5000,windowsHide:true,maxBuffer:16384});
      return /^codex-cli\s+\d+\./i.test(String(stdout || '').trim()) ? { installed:true } : { installed:false, reason:'version_mismatch' };
    } catch (error) {
      if (error?.code === 'ENOENT') return { installed:false, reason:'missing', code:'ENOENT' };
      if (error?.code === 'EACCES' || error?.code === 'EPERM') return { installed:false, reason:'permission_denied', code:error.code };
      if (error?.killed || error?.code === 'ETIMEDOUT') return { installed:false, reason:'timeout' };
      const code = typeof error?.code === 'number' && Number.isInteger(error.code) ? `exit_${error.code}`
        : typeof error?.code === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(error.code) ? error.code : '';
      return { installed:false, reason:'launch_failed', ...(code ? { code } : {}) };
    }
  }
  async function check() {
    const found = candidates();
    if (!found.length) { verified = ''; return { installed:false, installable, reason:'missing', code:'ENOENT' }; }
    let failure;
    for (const file of found) {
      const result = await probe(file);
      if (result.installed) { verified = file; return { installed:true, installable }; }
      failure ??= result;
    }
    verified = '';
    return { ...failure, installable };
  }
  async function download(signal) {
    if ((await check()).installed) return;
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
      const tar = windows ? win32.join(env.SystemRoot || 'C:\\Windows','System32','tar.exe') : '/usr/bin/tar';
      await runCommand(tar,['-xzf',archive,'-C',scratch,member],{signal,timeout:60000,windowsHide:true});
      const file = join(scratch,member);
      await chmod(file,0o700);
      if (!windows) await runCommand('/usr/bin/codesign',['--verify','--strict',file],{signal,timeout:15000});
      if (!(await probe(file)).installed) throw new Error('Codex did not start');
      signal.throwIfAborted();
      await rename(file,managed);
      verified = managed;
    } finally { await rm(scratch,{recursive:true,force:true}); }
  }
  return {
    binary,
    check,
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
