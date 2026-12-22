// Chromium's audio-only MediaRecorder writes Opus in WebM. WhatsApp needs
// Ogg Opus. Repackage the packets without decoding or installing a codec.
function invalid() { throw new Error('Invalid microphone recording'); }
const nested = new Set([0x18538067, 0x1654ae6b, 0xae, 0x1f43b675, 0xa0]);
function opusPackets(bytes) {
  const packets = [];
  let header, offset = 0;
  function vint(id = false) {
    const first = bytes[offset++];
    if (!first) invalid();
    const length = Math.clz32(first) - 23;
    if (length > (id ? 4 : 8)) invalid();
    let n = id ? first : first & (255 >> length);
    for (let i = 1; i < length; i++) n = n * 256 + bytes[offset++];
    return n;
  }
  function scan(end, depth) {
    if (depth > 5) invalid();
    while (offset < end) {
      const id = vint(true), length = vint();
      // A live segment or cluster can have an unknown length.
      const limit = id === 0x18538067 || id === 0x1f43b675 ? Math.min(end, offset + length) : offset + length;
      if (!Number.isSafeInteger(limit) || limit > end) invalid();
      if (nested.has(id)) scan(limit, depth + 1);
      if (id === 0x63a2) {
        header = bytes.subarray(offset, limit);
        if (header.length !== 19 || header.toString('ascii',0,8) !== 'OpusHead' ||
            ![1,2].includes(header[9]) || header[18] !== 0) invalid();
      }
      if (id === 0xa3 || id === 0xa1) {
        // Single track, no lacing. The two bytes following the track are timecode.
        if (vint() !== 1 || bytes[offset + 2] & 6 || limit - offset < 4 || limit - offset > 4096 || packets.length >= 50000) invalid();
        packets.push(bytes.subarray(offset + 3,limit));
      }
      offset = limit;
    }
  }
  scan(bytes.length, 0);
  if (!header || !packets.length) invalid();
  return { header, packets };
}

function samples(packet) {
  const config = packet[0] >> 3, code = packet[0] & 3;
  const frames = code === 3 ? packet[1] & 63 : code ? 2 : 1;
  const perFrame = config >= 16 ? 120 << (config & 3) : config >= 12 ? 480 << (config & 1) :
    (config & 3) === 3 ? 2880 : 480 << (config & 3);
  if (!frames || frames * perFrame > 5760) invalid();
  return frames * perFrame;
}

function page(packet, index, position, flags) {
  const count = Math.floor(packet.length / 255) + 1;
  const out = Buffer.alloc(27 + count + packet.length);
  out.write('OggS');
  out[5] = flags;
  out.writeUInt32LE(position,6);
  out.writeUInt32LE(1,14);
  out.writeUInt32LE(index,18);
  out[26] = count;
  out.fill(255,27,26 + count);
  out[26 + count] = packet.length % 255;
  packet.copy(out,27 + count);
  let crc = 0;
  for (const byte of out) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
  }
  out.writeUInt32LE(crc >>> 0,22);
  return out;
}

export function validateOggOpus(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 64 || bytes.length > 10 * 1024 * 1024) invalid();
  if (bytes.toString('ascii', 0, 4) !== 'OggS' || !bytes.subarray(4, 128).includes('OpusHead')) invalid();
  const segments = bytes[26];
  const headOffset = 27 + segments;
  if (headOffset + 19 > bytes.length) invalid();
  const head = bytes.subarray(headOffset, headOffset + 19);
  if (head.toString('ascii', 0, 8) !== 'OpusHead' || ![1, 2].includes(head[9]) || head[18] !== 0) invalid();
  const preSkip = head.readUInt16LE(10);
  // Walk Ogg pages sequentially: verify OpusTags on page 2 and enforce the 120s duration cap (same 121s ceiling as WebM).
  let pageOffset = 0;
  let pageIndex = 0;
  let lastGranule = null;
  while (pageOffset < bytes.length) {
    if (pageOffset + 27 > bytes.length || bytes.toString('ascii', pageOffset, pageOffset + 4) !== 'OggS') invalid();
    const segCount = bytes[pageOffset + 26];
    const bodyStart = pageOffset + 27 + segCount;
    if (bodyStart > bytes.length) invalid();
    let bodyLength = 0;
    for (let i = 0; i < segCount; i++) bodyLength += bytes[pageOffset + 27 + i];
    if (bodyStart + bodyLength > bytes.length) invalid();
    if (pageIndex === 1 && (bodyLength < 8 || bytes.toString('ascii', bodyStart, bodyStart + 8) !== 'OpusTags')) invalid();
    const granule = bytes.readBigUInt64LE(pageOffset + 6);
    if (granule !== 0xffffffffffffffffn) {
      lastGranule = granule;
      if (pageIndex >= 2 && lastGranule > BigInt(preSkip) && lastGranule - BigInt(preSkip) > 121n * 48000n) invalid();
    }
    pageOffset = bodyStart + bodyLength;
    pageIndex++;
  }
  if (pageIndex < 3 || lastGranule === null) invalid();
  if (lastGranule > BigInt(preSkip) && lastGranule - BigInt(preSkip) > 121n * 48000n) invalid();
  return { content: bytes, name: 'Voice.ogg', mime: 'audio/ogg' };
}

export function voiceNote(bytes) {
  if (Buffer.isBuffer(bytes) && bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS') {
    return validateOggOpus(bytes);
  }
  const { header, packets } = opusPackets(bytes);
  const tags = Buffer.alloc(16);
  tags.write('OpusTags');
  const pages = [page(header,0,0,2), page(tags,1,0,0)];
  let position = 0;
  for (const packet of packets) {
    position += samples(packet);
    if (position > 121 * 48000) invalid();
    pages.push(page(packet,pages.length,position,pages.length === packets.length + 1 ? 4 : 0));
  }
  return { content:Buffer.concat(pages), name:'Voice.ogg', mime:'audio/ogg' };
}
