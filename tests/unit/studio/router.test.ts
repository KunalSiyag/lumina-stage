import { describe, expect, it } from 'vitest';
import { hrefFor, parseRoute } from '../../../src/studio/router';
import { SPRITE_TOOLS, TOOLS, consumerLabel, consumerPath } from '../../../src/studio/tools';

describe('parseRoute', () => {
  it('maps the empty hash and #/ to the hub home', () => {
    for (const hash of ['', '#', '#/', '/', '#//']) {
      expect(parseRoute(hash)).toEqual({ path: '/', name: 'home', params: {} });
    }
  });

  it('maps every architecture §12 destination to a distinct route name', () => {
    const expected: Record<string, string> = {
      '#/sprites': 'sprites',
      '#/library': 'library',
      '#/samples': 'samples',
      '#/relight': 'relight',
      '#/arena': 'arena',
      '#/tiles': 'tiles',
      '#/parallax': 'parallax',
      '#/turnaround': 'turnaround',
      '#/photo': 'photo',
    };
    for (const [hash, name] of Object.entries(expected)) {
      expect(parseRoute(hash)).toMatchObject({ name, params: {} });
    }
    expect(new Set(Object.values(expected)).size).toBe(9);
  });

  it('carries the project id of an open sprite project', () => {
    expect(parseRoute('#/sprites/abc-123')).toEqual({
      path: '/sprites/abc-123',
      name: 'sprites',
      params: { projectId: 'abc-123' },
    });
    expect(parseRoute('#/sprites/a%20b').params.projectId).toBe('a b');
  });

  it('tolerates a trailing slash and a query string', () => {
    expect(parseRoute('#/arena/').name).toBe('arena');
    expect(parseRoute('#/relight?x=1').path).toBe('/relight');
  });

  it('reports unknown and over-deep paths as not-found without throwing', () => {
    expect(parseRoute('#/nope')).toEqual({ path: '/nope', name: 'not-found', params: {} });
    expect(parseRoute('#/arena/extra').name).toBe('not-found');
    expect(parseRoute('#/sprites/a/b').name).toBe('not-found');
    expect(parseRoute('#/%E0%A4%A').name).toBe('not-found');
  });
});

describe('tool table', () => {
  it('uses the exact headings and hash paths of architecture §12', () => {
    expect(TOOLS.map((tool) => [tool.path, tool.heading])).toEqual([
      ['/sprites', 'Sprite Generator'],
      ['/library', 'Project Library'],
      ['/samples', 'Sample Library'],
      ['/relight', 'Relightable Sprites'],
      ['/arena', 'Playtest Arena'],
      ['/tiles', 'Tileset Forge'],
      ['/parallax', 'Parallax Diorama'],
      ['/turnaround', 'Turnaround'],
      ['/photo', 'Photo to Sprite'],
    ]);
  });

  it('never starts a link with a slash, so the static build works below a subpath', () => {
    expect(hrefFor('/samples')).toBe('#/samples');
    expect(hrefFor('/')).toBe('#/');
  });

  it('labels manifest consumers by tool heading', () => {
    expect(SPRITE_TOOLS.map((tool) => tool.consumer)).toEqual([
      'sprites',
      'relight',
      'arena',
      'tiles',
      'parallax',
      'turnaround',
      'photo',
    ]);
    expect(consumerLabel('relight')).toBe('Relightable Sprites');
    expect(consumerLabel('pixel')).toBe('Pixel Pass');
    expect(consumerPath('tiles')).toBe('/tiles');
    expect(consumerPath('pixel')).toBeNull();
  });
});
