import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, renameSync, statSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fail } from './store.mjs';
import { queueVoice, voiceErrors, voiceModels } from './voice.mjs';

const source = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/';
const weights = {
  tiny:[77691713,'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21'],
  base:[147951465,'60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'],
  small:[487601967,'1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b'],
  medium:[1533763059,'6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208'],
  'large-v3':[3095033483,'64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2'],
};
const models = voiceModels.filter(m => weights[m.id]).map(({id,name}) => {
  const [bytes,revision] = weights[id];
  return {id,name:name+' (whisper.cpp)',bytes,revision,mb:Math.ceil(bytes/1e6)};
});

function run(file,args,input,options) {
  return new Promise((resolve,reject) => {
    const child = execFile(file,args,{encoding:'buffer',killSignal:'SIGKILL',windowsHide:true,...options},
      (error,out) => error ? reject(error) : resolve(out));
    child.stdin.on('error',()=>{});
    child.stdin.end(input);
  });
}

// Keep audio in memory. Accept only the formats produced by WhatsApp and the recorder.
async function decode(decoder,audio,format) {
  const container = {ogg:'ogg',webm:'matroska',mp4:'mov'}[format];
  const limit = 44 + 120 * 16000 * 2;
  // Safari's WebM starts with a timestamp step back that -xerror treats as fatal, so WebM is decoded without it.
  const strict = format === 'webm' ? [] : ['-xerror'];
  const wav = await run(decoder,['-nostdin','-v','error',...strict,'-protocol_whitelist','pipe',
    '-codec_whitelist','opus,aac','-f',container,'-i','pipe:0','-map','0:a:0','-t','120.1',
    '-ac','1','-ar','16000','-bitexact','-c:a','pcm_s16le','-f','wav','pipe:1'],audio,
    {timeout:30000,maxBuffer:limit+6400}).catch(()=>{ throw fail(422,voiceErrors.invalid); });
  if (wav.length > limit) throw fail(422,voiceErrors.too_long);
  if (wav.length <= 44) throw fail(422,voiceErrors.empty);
  return wav;
}

export function cppVoice(directory,kit,http = fetch) {
  const model = join(directory,'model.bin');
  async function infer(file,wav,language,context,signal) {
    const args = ['-m',file,'-l',language || 'auto','-mc',context ? '224' : '0','-bs','5','-t','4',
      '-np','-nt','--vad','-vm',kit.vad,'-oj','-of','-','-f','-'];
    const raw = await run(kit.whisper,args,wav,{signal,timeout:360000,maxBuffer:512*1024});
    const {result,transcription} = JSON.parse(raw.toString());
    return {language:language || result.language,text:transcription.map(s=>s.text.trim()).join(' ').trim()};
  }

  function current() {
    // Only a verified complete download is atomically renamed to this file.
    const size = statSync(model,{throwIfNoEntry:false})?.size;
    const entry = models.find(item => item.bytes === size);
    if (!entry) return;
    return queueVoice(entry,async (audio,format,language,context) => {
      const wav = await decode(kit.decoder,audio,format);
      const value = await infer(model,wav,language,context).catch(()=>{ throw fail(422,voiceErrors.failed); });
      if (!value.text) throw fail(422,voiceErrors.empty);
      return value;
    });
  }

  async function install({modelId,signal,onPhase,previous}) {
    const entry = models.find(item => item.id === modelId);
    if (!entry) throw new Error('Unknown Whisper model');
    await mkdir(directory,{recursive:true,mode:0o700});
    const tmp = join(directory,randomUUID()+'.part');
    try {
      onPhase('model');
      const response = await http(source+'ggml-'+entry.id+'.bin',
        {signal:AbortSignal.any([signal,AbortSignal.timeout(3600000)])});
      if (!response.ok || !response.body) throw new Error('Model unavailable');
      const hash = createHash('sha256');
      let size = 0;
      await pipeline(response.body,async function* (chunks) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > entry.bytes) throw new Error('Model too large');
          hash.update(chunk);
          yield chunk;
        }
      },createWriteStream(tmp,{flags:'wx',mode:0o600}),{signal});
      if (size !== entry.bytes || hash.digest('hex') !== entry.revision) throw new Error('Wrong model');
      onPhase('verifying');
      // Actually load the weights before replacing a working model.
      const probe = Buffer.alloc(44+32000);
      Buffer.from('52494646247d000057415645666d74201000000001000100803e0000007d00000200100064617461007d0000','hex').copy(probe);
      await infer(tmp,probe,'en',false,signal);
      if (previous?.idle) {
        let tail;
        do { tail = previous.idle(); await tail; } while (previous.idle() !== tail);
      }
      signal.throwIfAborted();
      renameSync(tmp,model);
      return current();
    } finally { await rm(tmp,{force:true}); }
  }
  return {current,install,models};
}
