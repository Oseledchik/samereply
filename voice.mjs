import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { fail } from './store.mjs';
import { voiceMime, maxFileBytes } from './attachments.mjs';

const local = path => fileURLToPath(new URL(path, import.meta.url));
const errors = {
  empty:'Не удалось разобрать речь. Проверь запись или попробуй ещё раз.',
  invalid:'Не удалось прочитать аудиозапись.',
  too_long:'Распознавание доступно для записей до 2 минут.',
  failed:'Не удалось распознать голос. Попробуй ещё раз.',
};

export function createVoiceRecognition(data = local('./data/')) {
  const python = join(data,'voice-python',...(process.platform === 'win32' ? ['Scripts','python.exe'] : ['bin','python']));
  const model = join(data,'voice-model');
  if (!existsSync(python) || !['model.bin','config.json','tokenizer.json','vocabulary.txt']
    .every(name => existsSync(join(model,name)))) return;
  let queued = 0, tail = Promise.resolve();
  return async (audio, language = '') => {
    if (!Buffer.isBuffer(audio) || !audio.length || audio.length > maxFileBytes) throw fail(400, errors.invalid);
    const format = voiceMime(audio) ? 'ogg' : audio.subarray(0, 4).toString('hex') === '1a45dfa3' ? 'webm' :
      audio.toString('ascii', 4, 8) === 'ftyp' ? 'mp4' : '';
    if (!format) throw fail(400, errors.invalid);
    if (queued >= 6) throw fail(429, 'Распознаём другие записи. Попробуй чуть позже.');
    queued++;
    const job = tail.then(() => new Promise((resolve, reject) => {
      const child = execFile(python, [local('./voice.py'), format, language], {
        timeout:90_000, killSignal:'SIGKILL', maxBuffer:512 * 1024,
        env:{ HOME:process.env.HOME, SystemRoot:process.env.SystemRoot, DIALOG_VOICE_MODEL_DIR:model,
          HF_HUB_OFFLINE:'1', HF_HUB_DISABLE_TELEMETRY:'1' },
      }, (error, stdout) => {
        let value;
        if (!error) {
          try { value = JSON.parse(stdout); } catch { /* Use the generic recognition error. */ }
        }
        if (typeof value?.text === 'string' && value.text.trim() && typeof value.language === 'string') return resolve(value);
        reject(fail(422, Object.hasOwn(errors, value?.error) ? errors[value.error] : errors.failed));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(audio);
    })).finally(() => { queued--; });
    tail = job.catch(() => {});
    return job;
  };
}
