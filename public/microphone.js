import { t, localizedError } from './i18n.js';

const preference = 'samereply.microphone';
export function microphonePicker(select) {
  let id = '';
  try { id = localStorage.getItem(preference) || ''; } catch { /* Use the system input. */ }
  let version = 0;
  async function refresh() {
    const request = ++version;
    const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) || [];
    if (version !== request) return;
    const inputs = devices.filter(d => d.kind === 'audioinput' && d.deviceId);
    const label = inputs.find(d => d.deviceId === 'default')?.label.replace(/^.*? - /,'');
    select.replaceChildren(new Option(t('Системный микрофон') + (label ? ' · ' + label : ''),''));
    for (const d of inputs) {
      if (d.deviceId !== 'default') select.add(new Option(d.label || t('Микрофон'),d.deviceId));
    }
    if (id && !inputs.some(d => d.deviceId === id)) select.add(new Option(t('Выбранный микрофон недоступен'),id));
    select.value = id;
  }
  select.addEventListener('change',() => {
    id = select.value;
    try { localStorage.setItem(preference,id); } catch { /* Keep the choice for this session. */ }
  });
  navigator.mediaDevices?.addEventListener('devicechange',refresh);
  return { refresh, selected:() => id };
}

export function inputProblem(peak) {
  if (peak < 0.0001) return t('Нет звука. Проверь микрофон или выбери другой вход.');
  if (peak < 0.003) return t('Слишком тихо. Подойди ближе или увеличь громкость входа.');
  return '';
}

const OPUS_RECORDER_URL = '/app/vendor/opus/recorder.min.js';
const OPUS_ENCODER_URL = '/app/vendor/opus/encoderWorker.min.js';
let opusRecorderPromise;

export function pickRecorderMimeType(isSupported, { preferOpus = false } = {}) {
  const check = typeof isSupported === 'function' ? isSupported : () => false;
  if (preferOpus) {
    return check('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : null;
  }
  for (const candidate of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']) {
    if (check(candidate)) return candidate;
  }
  return '';
}

function loadOpusRecorder() {
  if (typeof globalThis.Recorder === 'function') return Promise.resolve(globalThis.Recorder);
  if (opusRecorderPromise) return opusRecorderPromise;
  opusRecorderPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = OPUS_RECORDER_URL;
    script.async = true;
    script.onload = () => {
      if (typeof globalThis.Recorder === 'function') resolve(globalThis.Recorder);
      else reject(new Error(t('Не удалось записать звук.')));
    };
    script.onerror = () => {
      opusRecorderPromise = undefined;
      reject(new Error(t('Не удалось записать звук.')));
    };
    document.head.append(script);
  });
  return opusRecorderPromise;
}

// The chat and the settings test use exactly the same input and recording path.
export async function recordInput(deviceId, signal, started, level, { forVoiceNote = false } = {}) {
  let stream, context, frame, timer, opusRecorder;
  try {
    const audio = { channelCount:1, ...(deviceId ? {deviceId:{exact:deviceId}} : {}) };
    stream = await navigator.mediaDevices.getUserMedia({audio});
    signal.throwIfAborted();
    context = new AudioContext();
    await context.resume();
    signal.throwIfAborted();
    const analyser = context.createAnalyser();
    const sourceNode = context.createMediaStreamSource(stream);
    sourceNode.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const isSupported = typeof MediaRecorder === 'function' && typeof MediaRecorder.isTypeSupported === 'function'
      ? type => MediaRecorder.isTypeSupported(type)
      : () => false;
    const useOpusWasm = forVoiceNote && !pickRecorderMimeType(isSupported, { preferOpus: true });
    let peak = 0, last = -100;
    const start = performance.now();
    function tick() {
      const elapsed = performance.now() - start;
      if (elapsed - last >= 45) {
        analyser.getFloatTimeDomainData(samples);
        let max = 0;
        for (const sample of samples) max = Math.max(Math.abs(sample),max);
        peak = Math.max(peak,max);
        level(Math.min(1,Math.log10(1 + max*150)/2),elapsed);
        last = elapsed;
      }
      frame = requestAnimationFrame(tick);
    }

    let blob;
    if (useOpusWasm) {
      const Recorder = await loadOpusRecorder();
      signal.throwIfAborted();
      const chunks = [];
      let stopping = false;
      opusRecorder = new Recorder({
        sourceNode,
        encoderPath: OPUS_ENCODER_URL,
        numberOfChannels: 1,
        encoderApplication: 2048,
        encoderSampleRate: 48000,
        encoderBitRate: 48000,
        encoderComplexity: 5,
        streamPages: false,
      });
      await new Promise((resolve, reject) => {
        let settled = false;
        let finishTimer;
        const done = fn => value => {
          if (settled) return;
          settled = true;
          clearTimeout(finishTimer);
          fn(value);
        };
        const ok = done(resolve), failRec = done(reject);
        const stop = () => {
          if (stopping) return;
          stopping = true;
          try { opusRecorder.stop(); } catch (error) { failRec(error); }
          finishTimer = setTimeout(() => ok(), 2000);
        };
        signal.addEventListener('abort', () => { stop(); failRec(signal.reason); }, { once: true });
        stream.getAudioTracks()[0].onended = () => { stop(); failRec(new Error(t('Выбранный микрофон недоступен'))); };
        opusRecorder.ondataavailable = data => {
          if (data && data.byteLength) chunks.push(data);
          if (stopping) ok();
        };
        opusRecorder.onstop = () => {
          if (chunks.length) ok();
        };
        opusRecorder.start().then(() => {
          signal.throwIfAborted();
          timer = setTimeout(stop, 119000);
          tick();
          started(stop);
        }).catch(failRec);
      });
      signal.throwIfAborted();
      stream.getTracks().forEach(track => track.stop());
      cancelAnimationFrame(frame);
      blob = new Blob(chunks, { type: 'audio/ogg;codecs=opus' });
    } else {
      const mime = pickRecorderMimeType(isSupported, { preferOpus: false });
      const recorder = mime
        ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 48000 })
        : new MediaRecorder(stream, { audioBitsPerSecond: 48000 });
      const chunks = [];
      const stop = () => { if (recorder.state === 'recording') recorder.stop(); };
      await new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => { stop(); reject(signal.reason); }, { once: true });
        stream.getAudioTracks()[0].onended = () => reject(new Error(t('Выбранный микрофон недоступен')));
        recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
        recorder.onerror = () => reject(new Error(t('Не удалось записать звук.')));
        recorder.onstop = resolve;
        recorder.start();
        timer = setTimeout(stop, 119000);
        tick();
        started(stop);
      });
      signal.throwIfAborted();
      // A hidden window can suspend the animation loop. Check the actual recording
      // before treating a missing or low visual reading as an input error.
      stream.getTracks().forEach(track => track.stop());
      cancelAnimationFrame(frame);
      blob = new Blob(chunks, { type: recorder.mimeType || mime || 'audio/mp4' });
    }

    if (!blob.size) throw new Error(t('Нет звука. Проверь микрофон или выбери другой вход.'));
    if (inputProblem(peak)) {
      let decoded;
      try { decoded = await context.decodeAudioData(await blob.arrayBuffer()); }
      catch { decoded = null; }
      if (decoded) {
        for (let i = 0; i < decoded.numberOfChannels; i++) {
          for (const sample of decoded.getChannelData(i)) peak = Math.max(peak, Math.abs(sample));
        }
      }
      if (inputProblem(peak)) throw new Error(inputProblem(peak));
    }
    return blob;
  } catch (error) {
    if (error.name === 'NotAllowedError') throw new Error(t('Нет доступа к микрофону. Разреши SameReply использовать микрофон в настройках конфиденциальности системы.'));
    if (['OverconstrainedError','NotFoundError','NotReadableError'].includes(error.name))
      throw new Error(t('Выбранный микрофон недоступен'));
    if (error instanceof DOMException) throw new Error(t('Не удалось записать звук.'));
    throw error;
  } finally {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    try { opusRecorder?.close(); } catch { /* Already closed. */ }
    stream?.getTracks().forEach(track => track.stop());
    if (context) void context.close();
  }
}

export async function transcribe(blob, signal, chatId) {
  const url = chatId ? '/api/chats/' + chatId + '/dictation' : '/api/voice/test';
  const res = await fetch(url, {method:'POST', signal, headers:{'Content-Type':'application/octet-stream'}, body:blob});
  const data = await res.json();
  if (!res.ok) throw new Error(localizedError(data.error));
  return data;
}
