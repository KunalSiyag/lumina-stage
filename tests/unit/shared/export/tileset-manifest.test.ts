import { describe, expect, it } from 'vitest';
import { BLOB_MASKS, CORNER_MASKS } from '../../../../src/shared/export/tileset-manifest';

const EXPECTED_CORNER = [0, 2, 8, 10, 32, 34, 40, 42, 128, 130, 136, 138, 160, 162, 168, 170];
const EXPECTED_BLOB = [
  0, 1, 4, 5, 7, 16, 17, 20,
  21, 23, 28, 29, 31, 64, 65, 68,
  69, 71, 80, 81, 84, 85, 87, 92,
  93, 95, 112, 113, 116, 117, 119, 124,
  125, 127, 193, 197, 199, 209, 213, 215,
  221, 223, 241, 245, 247, 253, 255,
];

describe('canonical TileSet manifest mask tables', () => {
  it('holds exactly the 16 ascending corner-only masks', () => {
    expect([...CORNER_MASKS]).toEqual(EXPECTED_CORNER);
    expect(CORNER_MASKS.every((mask) => (mask & ~(2 | 8 | 32 | 128)) === 0)).toBe(true);
  });

  it('holds exactly the 47 ascending blob masks without duplicates', () => {
    expect([...BLOB_MASKS]).toEqual(EXPECTED_BLOB);
    expect(new Set(BLOB_MASKS).size).toBe(47);
    expect(BLOB_MASKS.every((mask, index) => index === 0 || mask > BLOB_MASKS[index - 1]!)).toBe(true);
  });

  it('sets a blob corner only when both adjacent edge bits are set', () => {
    const corners = [[2, 1, 4], [8, 4, 16], [32, 16, 64], [128, 64, 1]] as const;
    for (const mask of BLOB_MASKS) {
      for (const [corner, firstEdge, secondEdge] of corners) {
        if (mask & corner) expect(mask & (firstEdge | secondEdge)).toBe(firstEdge | secondEdge);
      }
    }
    expect(BLOB_MASKS).toHaveLength(47);
  });
});
