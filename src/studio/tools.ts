/** Hub destinations (architecture.md §12). `ready` flips to true when a tool's own page lands. */

export type ToolSlug =
  | 'sprites'
  | 'library'
  | 'samples'
  | 'relight'
  | 'arena'
  | 'tiles'
  | 'parallax'
  | 'turnaround'
  | 'photo';

export interface ToolDef {
  slug: ToolSlug;
  path: string;
  /** Page heading and navigation label. */
  heading: string;
  summary: string;
  group: 'workshop' | 'experiment';
  /** Which sample the tool opens with, shown on its card. */
  sample: string;
  /** Slug used by `consumers` in demo/manifest.json. */
  consumer?: string;
  ready: boolean;
}

export const TOOLS: readonly ToolDef[] = [
  {
    slug: 'sprites',
    path: '/sprites',
    heading: 'Sprite Generator',
    summary: 'Design a character, generate animation strips, slice and align the frames, then export game-ready files.',
    group: 'workshop',
    sample: 'Fox Mechanic anchor and strips',
    consumer: 'sprites',
    ready: false,
  },
  {
    slug: 'library',
    path: '/library',
    heading: 'Project Library',
    summary: 'Reopen the sprite projects you saved in this browser, with a thumbnail for each one.',
    group: 'workshop',
    sample: 'Saved on this device',
    ready: false,
  },
  {
    slug: 'samples',
    path: '/samples',
    heading: 'Sample Library',
    summary: 'Original art that ships with the studio, so every tool works without a key.',
    group: 'workshop',
    sample: 'Ten local assets',
    ready: true,
  },
  {
    slug: 'relight',
    path: '/relight',
    heading: 'Relightable Sprites',
    summary: 'Light a sprite with a normal map and lights you can move.',
    group: 'experiment',
    sample: 'Fox with a painted normal map',
    consumer: 'relight',
    ready: false,
  },
  {
    slug: 'arena',
    path: '/arena',
    heading: 'Playtest Arena',
    summary: 'Run and jump your sprite across a small keyboard-driven level.',
    group: 'experiment',
    sample: 'Fox idle and walk strips',
    consumer: 'arena',
    ready: false,
  },
  {
    slug: 'tiles',
    path: '/tiles',
    heading: 'Tileset Forge',
    summary: 'Turn one seamless material into a corner or blob autotile set.',
    group: 'experiment',
    sample: 'Mossy cobblestone',
    consumer: 'tiles',
    ready: false,
  },
  {
    slug: 'parallax',
    path: '/parallax',
    heading: 'Parallax Diorama',
    summary: 'Split a scene into depth layers and look around inside it.',
    group: 'experiment',
    sample: 'Meadow layers with a depth map',
    consumer: 'parallax',
    ready: false,
  },
  {
    slug: 'turnaround',
    path: '/turnaround',
    heading: 'Turnaround',
    summary: 'See a character from eight directions and export the sheet.',
    group: 'experiment',
    sample: 'Eight fox views',
    consumer: 'turnaround',
    ready: false,
  },
  {
    slug: 'photo',
    path: '/photo',
    heading: 'Photo to Sprite',
    summary: 'Cut a subject out of a photo and build a walk cycle from it.',
    group: 'experiment',
    sample: 'Clay knight on a plain background',
    consumer: 'photo',
    ready: false,
  },
];

export function toolBySlug(slug: string): ToolDef | undefined {
  return TOOLS.find((tool) => tool.slug === slug);
}

/** Tools that consume sprites or scenes from the sample library. */
export const SPRITE_TOOLS: readonly ToolDef[] = TOOLS.filter((tool) => tool.consumer !== undefined);

/** The eight tool destinations on the hub home page (the sample library has its own entry). */
export const HUB_TOOLS: readonly ToolDef[] = TOOLS.filter((tool) => tool.slug !== 'samples');

/** Label for a `consumers` entry of the sample manifest. */
export function consumerLabel(consumer: string): string {
  if (consumer === 'pixel') return 'Pixel Pass';
  return SPRITE_TOOLS.find((tool) => tool.consumer === consumer)?.heading ?? consumer;
}

export function consumerPath(consumer: string): string | null {
  return SPRITE_TOOLS.find((tool) => tool.consumer === consumer)?.path ?? null;
}
