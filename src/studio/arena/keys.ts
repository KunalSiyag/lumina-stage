export type ArenaAction = 'left' | 'right' | 'jump';

/** Documented controls, as `KeyboardEvent.code` values. */
export const ARENA_CONTROLS: Readonly<Record<ArenaAction, readonly string[]>> = {
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  jump: ['Space', 'ArrowUp', 'KeyW'],
};

const BY_KEY: Record<string, ArenaAction> = {
  ArrowLeft: 'left',
  a: 'left',
  A: 'left',
  ArrowRight: 'right',
  d: 'right',
  D: 'right',
  ' ': 'jump',
  Spacebar: 'jump',
  ArrowUp: 'jump',
  w: 'jump',
  W: 'jump',
};

export interface KeyLike {
  key: string;
  code?: string;
}

export function actionForKey(event: KeyLike): ArenaAction | null {
  if (event.code) {
    for (const action of Object.keys(ARENA_CONTROLS) as ArenaAction[]) {
      if (ARENA_CONTROLS[action].includes(event.code)) return action;
    }
  }
  return BY_KEY[event.key] ?? null;
}

/** A stable identity for one physical key, so keyup releases exactly what keydown pressed. */
export function keyIdentity(event: KeyLike): string {
  return event.code || event.key;
}
