import type { RgbaImage } from '../../shared/image/rgba';
import { resolveArenaClips } from '../library/projectCodec';
import type { ChosenSpriteProject } from '../library/types';
import type { PlayerRole } from './physics';

export type ArenaRoleName = 'run' | 'idle' | 'jump';

export interface ArenaClip {
  id: string;
  name: string;
  fps: number;
  loop: boolean;
  frames: RgbaImage[];
  frameHashes: string[];
  /** False for a clip the role mapping derived (a jump made from the run clip's first frame). */
  listed: boolean;
}

/** How the shared aligned cell maps onto the world: the pivot column and the row the feet stand on. */
export interface ArenaGeometry {
  cellW: number;
  cellH: number;
  pivotX: number;
  baselineY: number;
}

export interface ArenaCharacter {
  source: 'sample' | 'saved';
  projectId: string;
  projectName: string;
  /** Every clip of the project in project order, then any derived role clip. */
  clips: ArenaClip[];
  roles: Record<ArenaRoleName, string | null>;
  geometry: ArenaGeometry;
}

/** Sample and generated sprites face screen-right; facing left mirrors them. */
export const SOURCE_FACING = 'right' as const;

export function roleClipFor(role: PlayerRole): ArenaRoleName {
  if (role === 'run') return 'run';
  if (role === 'idle') return 'idle';
  return 'jump';
}

export function buildArenaCharacter(project: ChosenSpriteProject): ArenaCharacter {
  const clips: ArenaClip[] = project.clips.map((clip) => ({
    id: clip.id,
    name: clip.name,
    fps: clip.fps,
    loop: clip.loop,
    frames: clip.frames,
    frameHashes: clip.frameHashes,
    listed: true,
  }));
  const resolved = resolveArenaClips(project);
  const jump = resolved.jump;
  if (jump && !clips.some((clip) => clip.id === jump.id)) {
    clips.push({
      id: jump.id,
      name: jump.name,
      fps: jump.fps,
      loop: jump.loop,
      frames: jump.frames,
      frameHashes: jump.frameHashes,
      listed: false,
    });
  }

  const firstFrame = clips.find((clip) => clip.frames.length > 0)?.frames[0];
  const cellW = project.alignment.cell?.w ?? firstFrame?.width ?? 1;
  const cellH = project.alignment.cell?.h ?? firstFrame?.height ?? 1;
  return {
    source: project.source,
    projectId: project.id,
    projectName: project.name,
    clips,
    roles: { run: resolved.run?.id ?? null, idle: resolved.idle?.id ?? null, jump: jump?.id ?? null },
    geometry: {
      cellW,
      cellH,
      pivotX: project.alignment.pivot.x * cellW,
      baselineY: cellH - 1 - project.alignment.baselineOffset,
    },
  };
}
