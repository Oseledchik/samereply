import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createVoiceRecognition, voiceModels, voicePython } from './voice.mjs';

const run = promisify(execFile);
const uvBase = 'https://github.com/astral-sh/uv/releases/download/0.13.14/';
export function voiceInstaller(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin' && arch === 'arm64') return {
    file:'uv-aarch64-apple-darwin.tar.gz', member:'uv-aarch64-apple-darwin/uv',
    sha256:'698daab0890891db80485b6f400c1952b322c651f0a2a0213ce933da91e6a368',
  };
  if (platform === 'win32' && arch === 'x64') return {
    file:'uv-x86_64-pc-windows-msvc.zip', member:'uv.exe',
    sha256:'6590eab7ee7abf178b34ac8213e3b9ecff61c79c04a4f84cc381481cd0269113',
  };
}
const voiceScript = fileURLToPath(new URL('./voice.py',import.meta.url));

export async function installLocalVoice(directory,{ signal, onPhase, modelId = 'base', previous }) {
  const entry = voiceModels.find(item => item.id === modelId);
  if (!entry) throw new Error('Unknown Whisper model');
  const installer = voiceInstaller();
  if (!installer) throw new Error('Unsupported voice platform');
  const windows = process.platform === 'win32';
  await mkdir(directory,{ recursive:true,mode:0o700 });
  const scratch = await mkdtemp(join(directory,'.setup-'));
  const venv = join(directory,'voice-python');
  const python = voicePython(directory);
  const model = join(scratch,'voice-model');
  const uv = join(scratch,installer.member);
  const home = join(scratch,'home');
  const system = windows ? join(process.env.SystemRoot,'System32') : '/usr/bin';
  const env = { HOME:home, PATH:windows ? system : '/usr/bin:/bin', TMPDIR:scratch,
    ...(windows && {SystemRoot:process.env.SystemRoot,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,
      TEMP:scratch,TMP:scratch,PYTHONUTF8:'1'}),
    UV_CACHE_DIR:join(scratch,'uv-cache'), UV_PYTHON_INSTALL_DIR:join(directory,'python'),
    UV_NO_CONFIG:'1', UV_NO_PROGRESS:'1', UV_NO_MODIFY_PATH:'1',
    HF_HOME:join(scratch,'huggingface'), HF_HUB_DISABLE_PROGRESS_BARS:'1', HF_HUB_DISABLE_TELEMETRY:'1',
    DIALOG_VOICE_MODEL_DIR:model, DIALOG_VOICE_MODEL_ID:modelId };
  const options = { cwd:scratch,env,signal,timeout:180_000,maxBuffer:2 * 1024 * 1024,windowsHide:true };
  try {
    await mkdir(home);
    if (!createVoiceRecognition(directory)) {
      const response = await fetch(uvBase + installer.file,{ signal:AbortSignal.any([signal,AbortSignal.timeout(90_000)]) });
      if (!response.ok) throw new Error(`uv download HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== installer.sha256) throw new Error('uv checksum mismatch');
      const archive = join(scratch,installer.file);
      await writeFile(archive,bytes);
      await run(join(system,windows ? 'tar.exe' : 'tar'),['-xf',archive,installer.member],options);
      await run(uv,['python','install','--no-bin','3.12'],options);
      await run(uv,['venv','--managed-python','--no-python-downloads','--clear','--python','3.12',venv],options);
      onPhase('libraries');
      await run(uv,['pip','install','--only-binary',':all:','--python',python,'faster-whisper==1.2.1'],options);
    }
    onPhase('model');
    await run(python,[voiceScript,'--setup'],{ ...options,timeout:3600_000 });
    onPhase('verifying');
    await run(python,[voiceScript,'--verify'],{ ...options,env:{ ...env,HF_HUB_OFFLINE:'1' } });
    await writeFile(join(model,'samereply.json'),JSON.stringify({ id:modelId,revision:entry.revision }));
    // Wait for queued recordings as well. No new job can start during the synchronous swap.
    if (previous?.idle) {
      let tail;
      do { tail = previous.idle(); await tail; } while (tail !== previous.idle());
    }
    signal.throwIfAborted();
    const next = switchVoiceModel(directory,model);
    await rm(join(directory,'voice-model.previous'),{ recursive:true,force:true }).catch(() => {});
    return next;
  } finally {
    await rm(scratch,{ recursive:true,force:true }).catch(() => {});
  }
}

export function switchVoiceModel(directory,model) {
  const active = join(directory,'voice-model');
  const backup = join(directory,'voice-model.previous');
  const replacing = existsSync(active);
  if (replacing) renameSync(active,backup);
  try {
    renameSync(model,active);
    const next = createVoiceRecognition(directory);
    if (next) return next;
    renameSync(active,model);
    throw new Error('Voice model unavailable');
  } catch (error) {
    if (replacing) renameSync(backup,active);
    throw error;
  }
}
