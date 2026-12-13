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

// The chat and the settings test use exactly the same input and recording path.
export async function recordInput(deviceId, signal, started, level) {
  let stream, context, frame, timer;
  try {
    const audio = { channelCount:1, ...(deviceId ? {deviceId:{exact:deviceId}} : {}) };
    stream = await navigator.mediaDevices.getUserMedia({audio});
    signal.throwIfAborted();
    context = new AudioContext();
    await context.resume();
    signal.throwIfAborted();
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const recorder = new MediaRecorder(stream,{mimeType:'audio/webm;codecs=opus',audioBitsPerSecond:48000});
    const chunks = [];
    const start = performance.now();
    let peak = 0, last = -100;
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
    const stop = () => { if (recorder.state === 'recording') recorder.stop(); };
    await new Promise((resolve,reject) => {
      signal.addEventListener('abort',() => { stop(); reject(signal.reason); },{once:true});
      stream.getAudioTracks()[0].onended = () => reject(new Error(t('Выбранный микрофон недоступен')));
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onerror = () => reject(new Error(t('Не удалось записать звук.')));
      recorder.onstop = resolve;
      recorder.start();
      timer = setTimeout(stop,119000);
      tick();
      started(stop);
    });
    signal.throwIfAborted();
    // A hidden window can suspend the animation loop. Check the actual recording
    // before treating a missing or low visual reading as an input error.
    stream.getTracks().forEach(track => track.stop());
    cancelAnimationFrame(frame);
    const blob = new Blob(chunks,{type:recorder.mimeType});
    if (!blob.size) throw new Error(t('Нет звука. Проверь микрофон или выбери другой вход.'));
    if (inputProblem(peak)) {
      const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      for (let i = 0; i < decoded.numberOfChannels; i++) {
        for (const sample of decoded.getChannelData(i)) peak = Math.max(peak,Math.abs(sample));
      }
      if (inputProblem(peak)) throw new Error(inputProblem(peak));
    }
    return blob;
  } catch (error) {
    if (error.name === 'NotAllowedError') throw new Error(t('Нет доступа к микрофону. На Mac разреши SameReply доступ в разделе «Конфиденциальность и безопасность» → «Микрофон».'));
    if (['OverconstrainedError','NotFoundError','NotReadableError'].includes(error.name))
      throw new Error(t('Выбранный микрофон недоступен'));
    if (error instanceof DOMException) throw new Error(t('Не удалось записать звук.'));
    throw error;
  } finally {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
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
