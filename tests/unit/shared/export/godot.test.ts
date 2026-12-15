import { describe, expect, it } from 'vitest';
import { canvasTextureTres, litSpriteFramesTres, spriteFramesTres } from '../../../../src/shared/export/godot';
import { layoutSheet } from '../../../../src/shared/export/sheet';
import { standardClips } from '../../../fixtures/sprite-fixture';

const layout = layoutSheet(standardClips());

const UNLIT_GOLDEN = `[gd_resource type="SpriteFrames" format=3]

[ext_resource type="Texture2D" path="hero.png" id="1_sheet"]

[sub_resource type="AtlasTexture" id="idle_0"]
atlas = ExtResource("1_sheet")
region = Rect2(0, 0, 64, 64)

[sub_resource type="AtlasTexture" id="idle_1"]
atlas = ExtResource("1_sheet")
region = Rect2(64, 0, 64, 64)

[sub_resource type="AtlasTexture" id="idle_2"]
atlas = ExtResource("1_sheet")
region = Rect2(128, 0, 64, 64)

[sub_resource type="AtlasTexture" id="idle_3"]
atlas = ExtResource("1_sheet")
region = Rect2(192, 0, 64, 64)

[sub_resource type="AtlasTexture" id="run_0"]
atlas = ExtResource("1_sheet")
region = Rect2(0, 64, 64, 64)

[sub_resource type="AtlasTexture" id="run_1"]
atlas = ExtResource("1_sheet")
region = Rect2(64, 64, 64, 64)

[sub_resource type="AtlasTexture" id="run_2"]
atlas = ExtResource("1_sheet")
region = Rect2(128, 64, 64, 64)

[sub_resource type="AtlasTexture" id="run_3"]
atlas = ExtResource("1_sheet")
region = Rect2(192, 64, 64, 64)

[sub_resource type="AtlasTexture" id="run_4"]
atlas = ExtResource("1_sheet")
region = Rect2(0, 128, 64, 64)

[sub_resource type="AtlasTexture" id="run_5"]
atlas = ExtResource("1_sheet")
region = Rect2(64, 128, 64, 64)

[resource]
animations = [{
"frames": [{
"duration": 1.0,
"texture": SubResource("idle_0")
}, {
"duration": 1.0,
"texture": SubResource("idle_1")
}, {
"duration": 1.0,
"texture": SubResource("idle_2")
}, {
"duration": 1.0,
"texture": SubResource("idle_3")
}],
"loop": true,
"name": &"idle",
"speed": 8.0
}, {
"frames": [{
"duration": 1.0,
"texture": SubResource("run_0")
}, {
"duration": 1.0,
"texture": SubResource("run_1")
}, {
"duration": 1.0,
"texture": SubResource("run_2")
}, {
"duration": 1.0,
"texture": SubResource("run_3")
}, {
"duration": 1.0,
"texture": SubResource("run_4")
}, {
"duration": 1.0,
"texture": SubResource("run_5")
}],
"loop": true,
"name": &"run",
"speed": 12.0
}]
`;

describe('Godot SpriteFrames and CanvasTexture writers', () => {
  it('writes the verified unlit SpriteFrames golden with all animation data', () => {
    const text = spriteFramesTres(layout, { image: 'hero.png' });
    expect(text).toBe(UNLIT_GOLDEN);
    expect(text.match(/"duration": 1\.0/g)).toHaveLength(10);
    expect(text).not.toContain('load_steps');
    expect(text).not.toContain('uid=');
  });

  it('writes the lit variant with only the external CanvasTexture changed', () => {
    const lit = litSpriteFramesTres(layout, { canvasTexture: 'hero_canvas.tres' });
    expect(lit).toBe(UNLIT_GOLDEN.replace(
      '[ext_resource type="Texture2D" path="hero.png" id="1_sheet"]',
      '[ext_resource type="CanvasTexture" path="hero_canvas.tres" id="1_sheet"]',
    ));
  });

  it('binds diffuse and normal sibling sheets through CanvasTexture', () => {
    expect(canvasTextureTres({ diffuse: 'hero.png', normal: 'hero_n.png' })).toBe(`[gd_resource type="CanvasTexture" format=3]

[ext_resource type="Texture2D" path="hero.png" id="1_diffuse"]
[ext_resource type="Texture2D" path="hero_n.png" id="2_normal"]

[resource]
diffuse_texture = ExtResource("1_diffuse")
normal_texture = ExtResource("2_normal")
`);
  });

  it('requires bundle-relative sibling resource paths', () => {
    for (const image of ['res://hero.png', '/tmp/hero.png', '../hero.png', 'textures/hero.png', '']) {
      expect(() => spriteFramesTres(layout, { image })).toThrow(/sibling file name/i);
    }
    expect(() => canvasTextureTres({ diffuse: 'hero.png', normal: 'res://hero_n.png' })).toThrow(/sibling file name/i);
  });

  it('escapes Godot string literals without changing animation metadata', () => {
    const custom = layoutSheet([{ name: 'say "hello"', fps: 7.5, loop: false, frames: standardClips()[0]!.frames.slice(0, 1) }]);
    const text = spriteFramesTres(custom, { image: 'hero "final".png' });
    expect(text).toContain('path="hero \\"final\\".png"');
    expect(text).toContain('"name": &"say \\"hello\\""');
    expect(text).toContain('"speed": 7.5');
    expect(text).toContain('"loop": false');
  });
});
