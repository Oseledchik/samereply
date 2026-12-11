export { maxFileBytes, maxBatchBytes, maxBatchFiles } from './public/attachment-limits.js';
export const fileName = value => (typeof value === 'string' ? value : '')
  .split(/[/\\]/).pop().replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 220).toWellFormed() || 'Вложение';

export const voiceMime = content => content.toString('ascii', 0, 4) === 'OggS' &&
  content.subarray(4, 128).includes('OpusHead') ? 'audio/ogg' : '';

export function previewType(content) {
  const prefix = content.subarray(0, 12);
  const ascii = prefix.toString('latin1');
  if (ascii.startsWith('%PDF-')) return 'application/pdf';
  if (prefix.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (prefix.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (/^GIF8[79]a/.test(ascii)) return 'image/gif';
  if (ascii.startsWith('RIFF') && ascii.endsWith('WEBP')) return 'image/webp';
  return voiceMime(content) || undefined;
}
