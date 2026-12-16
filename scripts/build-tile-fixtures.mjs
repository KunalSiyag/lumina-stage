// Rewrites tests/fixtures/tiles/*.png from the deterministic builders.
// Needs Node's built-in TypeScript stripping (Node >= 22.18): node scripts/build-tile-fixtures.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_FIXTURES, encodeFixturePng } from '../tests/fixtures/tiles/builders.ts';

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tests/fixtures/tiles');
for (const [name, build] of Object.entries(TILE_FIXTURES)) {
  const bytes = encodeFixturePng(build());
  fs.writeFileSync(path.join(outDir, name), bytes);
  console.log(`wrote ${name} (${bytes.length} bytes)`);
}
