import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const cssPath = path.resolve(__dirname, '../../../../src/studio/parallax/parallax.css');

/** One declaration block of the stylesheet, so the sizing rules stay pinned. */
function ruleOf(selector: string): string {
  const css = readFileSync(cssPath, 'utf8');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const match = css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`));
  if (!match) throw new Error(`No CSS rule for "${selector}" in parallax.css.`);
  return match[0];
}

describe('parallax viewer aspect box', () => {
  it('fills the stage aspect box instead of the canvas intrinsic 300x150 ratio', () => {
    // The page gives .st-parallax-stage an inline aspect-ratio from the source dimensions; the
    // canvas must fill that box. `height: auto` sizes the canvas by its width/height attribute
    // ratio (the 300x150 default = 2:1), which stretches every 16:9 stage scene horizontally.
    const canvasRule = ruleOf('.st-parallax-stage canvas');
    expect(canvasRule).toContain('width: 100%');
    expect(canvasRule).toContain('height: 100%');
    expect(canvasRule).not.toContain('height: auto');
  });

  it('keeps the aspect box on the stage, not on the canvas', () => {
    // The stage box carries the source aspect inline (Parallax.tsx); a fixed height or a canvas
    // aspect-ratio here would fight that source-driven ratio.
    const stageRule = ruleOf('.st-parallax-stage');
    expect(stageRule).not.toMatch(/height:/);
    expect(stageRule).not.toContain('aspect-ratio');
    expect(ruleOf('.st-parallax-stage canvas')).not.toContain('aspect-ratio');
  });
});
