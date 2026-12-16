import type { PhysicsPlayer } from './physics';
import { ARENA_VIEW, type ArenaWorld } from './world';

export type FrameSource = CanvasImageSource;

export interface ArenaSpriteDraw {
  source: FrameSource;
  /** On-screen size of the frame and where its pivot column and foot row sit inside it. */
  width: number;
  height: number;
  pivotX: number;
  footOffset: number;
  flip: boolean;
}

export interface ArenaScene {
  dpr: number;
  world: ArenaWorld;
  camera: { x: number; y: number };
  player: PhysicsPlayer;
  /** Surface under the player, for the contact shadow. */
  shadowY: number;
  sprite: ArenaSpriteDraw | null;
}

const COLORS = {
  skyTop: '#0d121b',
  skyBottom: '#06080b',
  grid: 'rgba(255, 255, 255, 0.035)',
  ground: '#11151d',
  groundEdge: 'rgba(245, 165, 36, 0.75)',
  tick: 'rgba(255, 255, 255, 0.16)',
  label: '#636c7e',
  platform: '#1a2030',
  shadow: 'rgba(0, 0, 0, 0.55)',
  sectionLine: 'rgba(34, 211, 238, 0.28)',
  sectionLabel: 'rgba(34, 211, 238, 0.7)',
};

export function drawArena(context: CanvasRenderingContext2D, scene: ArenaScene): void {
  const { world, camera, player, dpr } = scene;
  const width = ARENA_VIEW.width;
  const height = ARENA_VIEW.height;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);

  const sky = context.createLinearGradient(0, 0, 0, world.groundY);
  sky.addColorStop(0, COLORS.skyTop);
  sky.addColorStop(1, COLORS.skyBottom);
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);

  context.strokeStyle = COLORS.grid;
  context.lineWidth = 1;
  context.beginPath();
  const gridOffset = -((camera.x * 0.5) % 48);
  for (let x = gridOffset; x < width; x += 48) {
    context.moveTo(Math.round(x) + 0.5, 0);
    context.lineTo(Math.round(x) + 0.5, world.groundY);
  }
  for (let y = world.groundY - 48; y > 0; y -= 48) {
    context.moveTo(0, y + 0.5);
    context.lineTo(width, y + 0.5);
  }
  context.stroke();

  const groundTop = world.groundY - camera.y;
  context.fillStyle = COLORS.ground;
  context.fillRect(0, groundTop, width, height - groundTop);
  context.fillStyle = COLORS.groundEdge;
  context.fillRect(0, groundTop, width, 2);

  context.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
  context.textBaseline = 'top';
  context.strokeStyle = COLORS.tick;
  context.beginPath();
  const firstTick = Math.floor(camera.x / 48) * 48;
  for (let wx = firstTick; wx <= camera.x + width; wx += 48) {
    const sx = Math.round(wx - camera.x) + 0.5;
    const major = wx % 192 === 0;
    context.moveTo(sx, groundTop + 4);
    context.lineTo(sx, groundTop + (major ? 16 : 9));
    if (major) {
      context.fillStyle = COLORS.label;
      context.fillText(String(wx), sx + 4, groundTop + 8);
    }
  }
  context.stroke();

  // Section boundaries are drawn in world space so the level visibly scrolls past the viewport.
  context.setLineDash([4, 6]);
  context.strokeStyle = COLORS.sectionLine;
  context.fillStyle = COLORS.sectionLabel;
  for (const section of world.sections) {
    const sx = Math.round(section.x0 - camera.x) + 0.5;
    if (sx < -200 || sx > width) continue;
    if (section.x0 > 0) {
      context.beginPath();
      context.moveTo(sx, 34);
      context.lineTo(sx, groundTop);
      context.stroke();
    }
    context.fillText(`▸ ${section.label.toUpperCase()}`, sx + 6, 36);
  }
  context.setLineDash([]);

  for (const platform of world.platforms) {
    const px = platform.x - camera.x;
    const py = platform.y - camera.y;
    context.fillStyle = COLORS.platform;
    context.fillRect(px, py, platform.w, platform.h);
    context.fillStyle = COLORS.groundEdge;
    context.fillRect(px, py, platform.w, 2);
  }

  const section = world.sections.find((candidate) => player.x >= candidate.x0 && player.x <= candidate.x1);
  if (section) {
    context.fillStyle = COLORS.label;
    context.fillText(section.label.toUpperCase(), 14, 14);
  }

  const screenX = player.x - camera.x;
  const footY = player.y - camera.y;
  const lift = Math.max(0, scene.shadowY - player.y);
  const shadowScale = Math.max(0.35, 1 - lift / 260);
  context.fillStyle = COLORS.shadow;
  context.beginPath();
  context.ellipse(screenX, scene.shadowY - camera.y + 1, 30 * shadowScale, 6 * shadowScale, 0, 0, Math.PI * 2);
  context.fill();

  const sprite = scene.sprite;
  if (!sprite) return;
  context.save();
  context.translate(screenX, 0);
  if (sprite.flip) context.scale(-1, 1);
  context.imageSmoothingEnabled = true;
  context.drawImage(sprite.source, -sprite.pivotX, footY - sprite.footOffset, sprite.width, sprite.height);
  context.restore();
}
