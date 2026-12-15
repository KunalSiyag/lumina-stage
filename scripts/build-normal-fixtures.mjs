// Rewrites tests/fixtures/normals/*.png from the deterministic builder and independent brute-force oracle.
// Needs Node's built-in TypeScript stripping (Node >= 22.18): node scripts/build-normal-fixtures.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAsymmetricSprite,
  encodeNormalFixturePng,
  referenceInflateNormalMap,
} from '../tests/fixtures/normals/builders.ts';

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tests/fixtures/normals');
fs.mkdirSync(outDir, { recursive: true });

const sprite = buildAsymmetricSprite();
const golden = referenceInflateNormalMap(sprite);

const files = [
  ['asymmetric-sprite.png', sprite],
  ['asymmetric-sprite-golden-normal.png', golden],
];

for (const [name, image] of files) {
  const bytes = encodeNormalFixturePng(image);
  fs.writeFileSync(path.join(outDir, name), bytes);
  console.log(`wrote ${name} (${bytes.length} bytes, ${image.width}x${image.height})`);
}
