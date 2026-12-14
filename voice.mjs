import { execFile } from 'node:child_process';
import models from './public/voice-models.json' with { type:'json' };
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { fail } from './store.mjs';
import { voiceMime, maxFileBytes } from './attachments.mjs';

const local = path => fileURLToPath(new URL(path, import.meta.url));
export const voiceErrors = {
  empty:'Не удалось разобрать речь. Проверь запись или попробуй ещё раз.',
  invalid:'Не удалось прочитать аудиозапись.',
  too_long:'Распознавание доступно для записей до 2 минут.',
  failed:'Не удалось распознать голос. Попробуй ещё раз.',
};

export const voiceModels = models.map(({id,name,mb,revision}) => ({id,name,mb,revision}));

export function voicePython(data) {
  return process.platform === 'win32' ? join(data,'voice-python','Scripts','python.exe') : join(data,'voice-python','bin','python');
}

export function createVoiceRecognition(data = local('./data/')) {
  const python = voicePython(data);
  const path = join(data,'voice-model');
  const model = existsSync(path) ? path : join(data,'voice-model.previous');
  if (!existsSync(python) || !existsSync(join(model,'model.bin'))) return;
  // Earlier installs have no receipt and always used this pinned Base.
  let installed = { id:'base',revision:'ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66' };
  try {
    const receipt = join(model,'samereply.json');
    if (existsSync(receipt)) installed = JSON.parse(readFileSync(receipt,'utf8'));
  } catch { return; }
  const entry = models.find(item => item.id === installed?.id);
  if (!entry || !['config.json','tokenizer.json',...entry.files].every(name => existsSync(join(model,name)))) return;
  return queueVoice(installed,(audio, format, language, context) =>
    new Promise((resolve, reject) => {
      const child = execFile(python, [local('./voice.py'), format, language], {
        timeout:entry.mb > 500 ? 360_000 : 120_000, killSignal:'SIGKILL', maxBuffer:512 * 1024, windowsHide:true,
        env:{ HOME:process.env.HOME, SystemRoot:process.env.SystemRoot, DIALOG_VOICE_MODEL_DIR:model,
          ...(process.platform === 'win32' && { TEMP:process.env.TEMP,TMP:process.env.TMP,USERPROFILE:process.env.USERPROFILE,PYTHONUTF8:'1' }),
          DIALOG_VOICE_MODEL_ID:entry.id, DIALOG_VOICE_CONTEXT:context ? '1' : '0',
          HF_HUB_OFFLINE:'1', HF_HUB_DISABLE_TELEMETRY:'1' },
      }, (error, stdout) => {
        let value;
        if (!error) {
          try { value = JSON.parse(stdout); } catch { /* Use the generic recognition error. */ }
        }
        if (typeof value?.text === 'string' && value.text.trim() && typeof value.language === 'string') return resolve(value);
        reject(fail(422, Object.hasOwn(voiceErrors, value?.error) ? voiceErrors[value.error] : voiceErrors.failed));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(audio);
    }));
}

export function queueVoice(installed, run) {
  let queued = 0, tail = Promise.resolve();
  const recognize = async (audio, language = '', context = false) => {
    if (!Buffer.isBuffer(audio) || !audio.length || audio.length > maxFileBytes) throw fail(400, voiceErrors.invalid);
    const format = voiceMime(audio) ? 'ogg' : audio.subarray(0, 4).toString('hex') === '1a45dfa3' ? 'webm' :
      audio.toString('ascii', 4, 8) === 'ftyp' ? 'mp4' : '';
    if (!format) throw fail(400, voiceErrors.invalid);
    if (queued >= 6) throw fail(429, 'Распознаём другие записи. Попробуй чуть позже.');
    queued++;
    const job = tail.then(() => run(audio,format,language,context)).finally(() => { queued--; });
    tail = job.catch(() => {});
    return job;
  };
  return Object.assign(recognize,{ modelId:installed.id,revision:installed.revision, idle:() => tail });
}
