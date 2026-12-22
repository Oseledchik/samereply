import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { pickRecorderMimeType } from './public/microphone.js';
import { matchRoute } from './remote/allowlist.mjs';
import { validateOggOpus, voiceNote } from './voice-note.mjs';
import { createVoiceWavConverter } from './voice-wav.mjs';

function makeValidOggOpus(granule = 960n) {
  // Build a minimal valid Ogg/Opus header + short silent Opus packet.
  const makePage = (payload, seq, flags, pos = 0n) => {
    const out = Buffer.alloc(28 + payload.length);
    out.write('OggS', 0);
    out[5] = flags;
    out.writeBigUInt64LE(pos, 6);
    out.writeUInt32LE(1, 14);
    out.writeUInt32LE(seq, 18);
    out[26] = 1;
    out[27] = payload.length;
    payload.copy(out, 28);
    return out;
  };
  const head = Buffer.alloc(19);
  head.write('OpusHead', 0);
  head[8] = 1; // version
  head[9] = 1; // mono
  head.writeUInt32LE(48000, 12);
  head[18] = 0; // mapping family 0
  const tags = Buffer.alloc(16);
  tags.write('OpusTags', 0);
  const packet = Buffer.from([0xf8, 0xff, 0xfe]); // valid Opus silence frame
  return Buffer.concat([makePage(head, 0, 2, 0n), makePage(tags, 1, 0, 0n), makePage(packet, 2, 4, granule)]);
}

test('voiceNote accepts valid Ogg/Opus directly and rejects malformed or >120s OggS', () => {
  const valid = makeValidOggOpus();
  assert.deepEqual(validateOggOpus(valid), { content: valid, name: 'Voice.ogg', mime: 'audio/ogg' });
  assert.deepEqual(voiceNote(valid), { content: valid, name: 'Voice.ogg', mime: 'audio/ogg' });

  const tooLong = makeValidOggOpus(122n * 48000n);
  assert.throws(() => validateOggOpus(tooLong));
  assert.throws(() => voiceNote(tooLong));

  const fakeOgg = Buffer.alloc(100);
  fakeOgg.write('OggS', 0);
  assert.throws(() => validateOggOpus(fakeOgg));
  assert.throws(() => voiceNote(fakeOgg));
});

test('pickRecorderMimeType selects native WebM/Opus, WASM fallback for voice notes, and MP4 for dictation', () => {
  const safari = type => type === 'audio/mp4';
  const chrome = type => type === 'audio/webm;codecs=opus' || type === 'audio/webm';
  const empty = () => false;

  assert.equal(pickRecorderMimeType(chrome, { preferOpus: true }), 'audio/webm;codecs=opus');
  assert.equal(pickRecorderMimeType(safari, { preferOpus: true }), null);
  assert.equal(pickRecorderMimeType(empty, { preferOpus: true }), null);

  assert.equal(pickRecorderMimeType(chrome, { preferOpus: false }), 'audio/webm;codecs=opus');
  assert.equal(pickRecorderMimeType(safari, { preferOpus: false }), 'audio/mp4');
  assert.equal(pickRecorderMimeType(empty, { preferOpus: false }), '');
});

test('allowlist permits ?format=wav on chat file downloads and rejects unknown query params', () => {
  assert.equal(matchRoute('GET', '/api/chats/c1/files/f1?format=wav').ok, true);
  assert.equal(matchRoute('GET', '/api/chats/c1/files/f1').ok, true);
  assert.equal(matchRoute('GET', '/api/chats/c1/files/f1?evil=1').status, 403);
});

test('vendored opus-recorder browser files contain no node:* imports or browser-reachable Buffer usage', async () => {
  for (const name of ['recorder.min.js', 'encoderWorker.min.js']) {
    const src = await readFile(new URL(`./remote/vendor/opus/${name}`, import.meta.url), 'utf8');
    assert.equal(/\bnode:/.test(src), false, `${name} must not reference node:*`);
    const matches = [...src.matchAll(/.{0,40}\bBuffer\b.{0,40}/g)].map(match => match[0]);
    if (name === 'recorder.min.js') {
      assert.deepEqual(matches, [], `${name} must not reference Buffer`);
    } else {
      assert.ok(
        matches.every(snippet => snippet.includes('ENVIRONMENT_IS_NODE')),
        `${name} must only reference Buffer inside Emscripten ENVIRONMENT_IS_NODE guard`,
      );
    }
  }
});

test('voice-wav converts real Ogg/Opus to 16 kHz mono WAV and caches result', async t => {
  const helper = '/Applications/SameReply.app/Contents/Helpers/voice-decode';
  const hasDecoder = existsSync(helper);
  let hasFfmpeg = false;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    hasFfmpeg = true;
  } catch { /* Optional in CI. */ }
  if (!hasDecoder || !hasFfmpeg) {
    t.skip('voice-decode or ffmpeg not present');
    return;
  }

  const ogg = execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4',
    '-c:a', 'libopus', '-f', 'ogg', 'pipe:1',
  ]);
  const toWav = createVoiceWavConverter({ voiceKit: { decoder: helper } });
  const wav1 = await toWav(ogg);
  assert.equal(wav1.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav1.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav1.readUInt16LE(22), 1); // mono
  assert.equal(wav1.readUInt32LE(24), 16000); // 16 kHz
  const wav2 = await toWav(ogg);
  assert.equal(wav1, wav2, 'second call must return cached WAV buffer');

  assert.deepEqual(validateOggOpus(ogg).mime, 'audio/ogg');
  await assert.rejects(() => toWav(Buffer.from('not-ogg')));
});
