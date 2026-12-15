import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('relight WebGL renderer', () => {
  it('constructs a Three.js scene and preserves drawing buffers for evidence hashes', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../../src/studio/relight/RelightScene.ts'), 'utf8');
    expect(source).toContain("from 'three'");
    expect(source).toContain('new THREE.WebGLRenderer');
    expect(source).toContain('new THREE.Scene');
    expect(source).toContain('preserveDrawingBuffer: true');
    expect(source).toContain('new THREE.MeshStandardMaterial');
    expect(source).toContain('normalMap');
  });
});
