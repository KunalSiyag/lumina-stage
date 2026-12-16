import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Exported files from the unit tests are kept under the system temp folder, never in the repository. */
export function writeEvidence(name: string, bytes: Uint8Array | string, folder = 'lumina-m2-writers'): string {
  const dir = path.join(os.tmpdir(), folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}
