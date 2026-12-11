import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createVoiceRecognition } from './voice.mjs';

const run = promisify(execFile);
const uvArchive = 'https://github.com/astral-sh/uv/releases/download/0.13.14/uv-aarch64-apple-darwin.tar.gz';
const uvHash = '698daab0890891db80485b6f400c1952b322c651f0a2a0213ce933da91e6a368';
const voiceScript = fileURLToPath(new URL('./voice.py',import.meta.url));

export async function installLocalVoice(directory,{ signal, onPhase }) {
  await mkdir(directory,{ recursive:true,mode:0o700 });
  const scratch = await mkdtemp(join(directory,'.setup-'));
  const venv = join(directory,'voice-python');
  const python = join(venv,'bin','python');
  const model = join(scratch,'voice-model');
  const uv = join(scratch,'uv');
  const home = join(scratch,'home');
  const env = { HOME:home, PATH:'/usr/bin:/bin', TMPDIR:scratch,
    UV_CACHE_DIR:join(scratch,'uv-cache'), UV_PYTHON_INSTALL_DIR:join(directory,'python'),
    UV_NO_CONFIG:'1', UV_NO_PROGRESS:'1', UV_NO_MODIFY_PATH:'1',
    HF_HOME:join(scratch,'huggingface'), HF_HUB_DISABLE_PROGRESS_BARS:'1', HF_HUB_DISABLE_TELEMETRY:'1',
    DIALOG_VOICE_MODEL_DIR:model };
  const options = { cwd:scratch,env,signal,timeout:180_000,maxBuffer:2 * 1024 * 1024 };
  try {
    await mkdir(home);
    const response = await fetch(uvArchive,{ signal:AbortSignal.any([signal,AbortSignal.timeout(90_000)]) });
    if (!response.ok) throw new Error(`uv download HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== uvHash) throw new Error('uv checksum mismatch');
    const archive = join(scratch,'uv.tar.gz');
    await writeFile(archive,bytes);
    const { stdout } = await run('/usr/bin/tar',['-xOzf',archive,'uv-aarch64-apple-darwin/uv'],
      { ...options,encoding:'buffer',maxBuffer:64 * 1024 * 1024 });
    await writeFile(uv,stdout,{ mode:0o700 });
    await run(uv,['python','install','--no-bin','3.12'],options);
    await run(uv,['venv','--managed-python','--no-python-downloads','--clear','--python','3.12',venv],options);
    onPhase('libraries');
    await run(uv,['pip','install','--only-binary',':all:','--python',python,'faster-whisper==1.2.1'],options);
    onPhase('model');
    await run(python,[voiceScript,'--setup'],{ ...options,timeout:600_000 });
    onPhase('verifying');
    await run(python,[voiceScript,'--verify'],{ ...options,env:{ ...env,HF_HUB_OFFLINE:'1' } });
    signal.throwIfAborted();
    // Publish the verified model last. The virtual environment must keep its original path.
    const installedModel = join(directory,'voice-model');
    await rm(installedModel,{ recursive:true,force:true });
    await rename(model,installedModel);
    return createVoiceRecognition(directory);
  } finally {
    await rm(scratch,{ recursive:true,force:true });
  }
}
