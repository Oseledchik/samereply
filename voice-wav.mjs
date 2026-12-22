import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fail } from './store.mjs';
import { maxFileBytes, voiceMime } from './attachments.mjs';
import { voiceErrors, voicePython } from './voice.mjs';

const local = path => fileURLToPath(new URL(path, import.meta.url));
const MAX_WAV_BYTES = 44 + 120 * 16000 * 2;
const MAX_CACHE_ENTRIES = 4;
const MAX_CACHE_BYTES = 12 * 1024 * 1024;

function runBinary(file, args, input, options = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { encoding: 'buffer', killSignal: 'SIGKILL', windowsHide: true, timeout: 30_000, maxBuffer: MAX_WAV_BYTES + 6400, ...options },
      (error, out) => (error ? reject(error) : resolve(out)),
    );
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function findDecoder({ voiceKit, voiceData, legacyVoiceData, allowSystemFfmpeg }) {
  if (voiceKit?.decoder && existsSync(voiceKit.decoder)) {
    return { kind: 'ffmpeg', bin: voiceKit.decoder };
  }
  for (const dir of [voiceData, legacyVoiceData]) {
    if (!dir) continue;
    const py = voicePython(dir);
    if (existsSync(py)) return { kind: 'python', bin: py };
  }
  if (allowSystemFfmpeg) {
    return { kind: 'ffmpeg', bin: 'ffmpeg' };
  }
  return null;
}

export function createVoiceWavConverter({ voiceKit, voiceData, legacyVoiceData, allowSystemFfmpeg = false } = {}) {
  const cache = new Map(); // sha256 -> Buffer
  let cacheBytes = 0;

  function cacheGet(key) {
    const hit = cache.get(key);
    if (!hit) return null;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  function cacheSet(key, wav) {
    if (wav.length > MAX_CACHE_BYTES) return;
    while (cache.size >= MAX_CACHE_ENTRIES || cacheBytes + wav.length > MAX_CACHE_BYTES) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cacheBytes -= cache.get(oldestKey).length;
      cache.delete(oldestKey);
    }
    cache.set(key, wav);
    cacheBytes += wav.length;
  }

  return async function toWav(audio) {
    if (!Buffer.isBuffer(audio) || !audio.length || audio.length > maxFileBytes || voiceMime(audio) !== 'audio/ogg') {
      throw fail(422, voiceErrors.invalid);
    }
    const key = createHash('sha256').update(audio).digest('hex');
    const cached = cacheGet(key);
    if (cached) return cached;

    const decoder = findDecoder({ voiceKit, voiceData, legacyVoiceData, allowSystemFfmpeg });
    if (!decoder) {
      throw fail(503, 'Не удалось воспроизвести аудио.');
    }

    let wav;
    try {
      if (decoder.kind === 'ffmpeg') {
        wav = await runBinary(decoder.bin, [
          '-nostdin', '-v', 'error', '-xerror',
          '-protocol_whitelist', 'pipe',
          '-codec_whitelist', 'opus,aac',
          '-f', 'ogg', '-i', 'pipe:0',
          '-map', '0:a:0', '-t', '120.1',
          '-ac', '1', '-ar', '16000', '-bitexact',
          '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
        ], audio);
      } else {
        wav = await runBinary(decoder.bin, [local('./voice.py'), '--wav'], audio, {
          env: {
            HOME: process.env.HOME,
            SystemRoot: process.env.SystemRoot,
            ...(process.platform === 'win32' && {
              TEMP: process.env.TEMP,
              TMP: process.env.TMP,
              USERPROFILE: process.env.USERPROFILE,
              PYTHONUTF8: '1',
            }),
          },
        });
      }
    } catch {
      throw fail(422, voiceErrors.invalid);
    }

    if (!wav || wav.length <= 44 || wav.toString('ascii', 0, 4) !== 'RIFF') {
      throw fail(422, voiceErrors.invalid);
    }
    if (wav.length > MAX_WAV_BYTES) {
      throw fail(422, voiceErrors.too_long);
    }
    cacheSet(key, wav);
    return wav;
  };
}
