import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

export const readSecret = (file, codec) => {
  const bytes = readFileSync(file);
  return codec ? codec.open(bytes) : bytes.toString('utf8');
};

export function writeSecret(file, value, codec) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, codec ? codec.seal(value) : value, { flag:'wx', mode:0o600, flush:true });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force:true }); }
}
