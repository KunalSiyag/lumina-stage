import os, json, math, time, random
import bpy
import numpy as np
from mathutils import Vector, Euler, Matrix

OUT_ROOT = "/home/kunalsiyag/code/experiments/lumina-stage/public/sets"
os.makedirs(OUT_ROOT, exist_ok=True)

W, H = 1152, 648
BEAUTY_SAMPLES = 56
random.seed(42)

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.cycles.max_bounces = 6
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 3
    scene.cycles.transmission_bounces = 4
    scene.cycles.transparent_max_bounces = 4
    scene.render.resolution_x = W
    scene.render.resolution_y = H
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = 'AgX'
    try:
        scene.view_settings.look = 'AgX - Medium High Contrast'
    except Exception:
        scene.view_settings.look = 'None'
    scene.view_settings.exposure = 0.0

def make_camera(loc, target, lens=30.0):
    cam_data = bpy.data.cameras.new("StageCam")
    cam_data.lens = lens
    cam_data.sensor_width = 36.0
    cam_data.clip_start = 0.1
    cam_data.clip_end = 120.0
    cam = bpy.data.objects.new("StageCam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = Vector(loc)
    cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.scene.camera = cam
    bpy.context.view_layer.update()
    aspect = W / H
    sensor_h = cam_data.sensor_width / aspect
    vfov = 2.0 * math.degrees(math.atan(sensor_h / (2.0 * cam_data.lens)))
    return cam, vfov

def make_mat(name, base_col, rough=0.5, metallic=0.0, noise_scale=8.0, noise_amp=0.10,
             bump_str=0.08, wave_scale=0.0, wave_dir='X', emit_col=None, emit_str=0.0,
             rough_var=0.0, coat=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])

    bsdf.inputs['Metallic'].default_value = metallic
    if 'Coat Weight' in bsdf.inputs:
        bsdf.inputs['Coat Weight'].default_value = coat
    if emit_col is not None and emit_str > 0.0:
        bsdf.inputs['Emission Color'].default_value = (*emit_col, 1.0)
        bsdf.inputs['Emission Strength'].default_value = emit_str

    tc = nt.nodes.new('ShaderNodeTexCoord')
    c1 = (*base_col, 1.0)
    c2 = (
        max(0.0, min(1.0, base_col[0] * (1.0 - noise_amp * 1.5))),
        max(0.0, min(1.0, base_col[1] * (1.0 - noise_amp * 1.5))),
        max(0.0, min(1.0, base_col[2] * (1.0 - noise_amp * 1.5))),
        1.0
    )

    if wave_scale > 0.0:
        tex = nt.nodes.new('ShaderNodeTexWave')
        tex.wave_type = 'BANDS'
        tex.bands_direction = wave_dir
        tex.inputs['Scale'].default_value = wave_scale
        tex.inputs['Distortion'].default_value = 3.6
        tex.inputs['Detail'].default_value = 7.0
        tex.inputs['Detail Roughness'].default_value = 0.65
        nt.links.new(tc.outputs['Object'], tex.inputs['Vector'])
        fac_out = tex.outputs['Fac']
    else:
        tex = nt.nodes.new('ShaderNodeTexNoise')
        tex.inputs['Scale'].default_value = noise_scale
        tex.inputs['Detail'].default_value = 8.0
        tex.inputs['Roughness'].default_value = 0.65
        nt.links.new(tc.outputs['Object'], tex.inputs['Vector'])
        fac_out = tex.outputs['Fac']

    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.inputs['A'].default_value = c1
    mix.inputs['B'].default_value = c2
    nt.links.new(fac_out, mix.inputs['Factor'])
    nt.links.new(mix.outputs['Result'], bsdf.inputs['Base Color'])

    if rough_var > 0.0:
        rnoise = nt.nodes.new('ShaderNodeTexNoise')
        rnoise.inputs['Scale'].default_value = max(2.0, noise_scale * 0.45)
        rnoise.inputs['Detail'].default_value = 5.0
        nt.links.new(tc.outputs['Object'], rnoise.inputs['Vector'])
        rmap = nt.nodes.new('ShaderNodeMapRange')
        rmap.inputs['From Min'].default_value = 0.30
        rmap.inputs['From Max'].default_value = 0.72
        rmap.inputs['To Min'].default_value = max(0.02, rough - rough_var)
        rmap.inputs['To Max'].default_value = min(0.98, rough + rough_var)
        rmap.clamp = True
        nt.links.new(rnoise.outputs['Fac'], rmap.inputs['Value'])
        nt.links.new(rmap.outputs['Result'], bsdf.inputs['Roughness'])
    else:
        bsdf.inputs['Roughness'].default_value = rough

    if bump_str > 0.001:
        bump = nt.nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value = bump_str
        bump.inputs['Distance'].default_value = 0.02
        nt.links.new(fac_out, bump.inputs['Height'])
        nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])

    mat["base_roughness"] = float(rough)
    mat["rough_var"] = float(rough_var)
    mat["noise_scale"] = float(noise_scale)
    return mat

def add_box(name, loc, scale, mat, rot=(0, 0, 0), bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    o.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0.0:
        mod = o.modifiers.new("Bevel", 'BEVEL')
        mod.width = bevel
        mod.segments = 3
    o.data.materials.append(mat)
    return o

def add_cyl(name, loc, radius, depth, mat, rot=(0, 0, 0), verts=36):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(mat)
    return o

def add_cone(name, loc, r1, r2, depth, mat, rot=(0, 0, 0), verts=32):
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r1, radius2=r2, depth=depth, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(mat)
    return o

def add_sphere(name, loc, radius, mat, scale=(1, 1, 1), segs=32, rings=20):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segs, ring_count=rings, radius=radius, location=loc)
    o = bpy.context.active_object
    o.name = name
    o.scale = scale
    for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(mat)
    return o

def add_torus(name, loc, maj_r, min_r, mat, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_torus_add(major_radius=maj_r, minor_radius=min_r, major_segments=72, minor_segments=32, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(mat)
    return o

def add_area_light(name, loc, target, energy, color, size=2.0, size_y=None):
    ldata = bpy.data.lights.new(name, type='AREA')
    ldata.energy = energy
    ldata.color = color
    ldata.shape = 'RECTANGLE' if size_y else 'SQUARE'
    ldata.size = size
    if size_y: ldata.size_y = size_y
    lobj = bpy.data.objects.new(name, ldata)
    bpy.context.scene.collection.objects.link(lobj)
    lobj.location = Vector(loc)
    lobj.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    return lobj

def set_world(col, strength=0.35):
    world = bpy.data.worlds.new("StageWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs['Color'].default_value = (*col, 1.0)
    bg.inputs['Strength'].default_value = strength

def save_numpy_png(arr_rgba_u8, path):
    h, w, _ = arr_rgba_u8.shape
    img = bpy.data.images.new("_tmp_out", width=w, height=h, alpha=False, float_buffer=False)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set((arr_rgba_u8.astype(np.float32) / 255.0).ravel())
    scene = bpy.context.scene
    old_fmt = scene.render.image_settings.file_format
    old_mode = scene.render.image_settings.color_mode
    old_depth = scene.render.image_settings.color_depth
    old_vt = scene.view_settings.view_transform
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.color_depth = '8'
    scene.view_settings.view_transform = 'Raw'
    img.save_render(filepath=path, scene=scene)
    scene.render.image_settings.file_format = old_fmt
    scene.render.image_settings.color_mode = old_mode
    scene.render.image_settings.color_depth = old_depth
    scene.view_settings.view_transform = old_vt
    bpy.data.images.remove(img)

def render_exr_to_numpy(exr_path):
    bpy.context.scene.render.filepath = exr_path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(exr_path)
    arr = np.empty(W * H * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    bpy.data.images.remove(img)
    os.remove(exr_path)
    return arr.reshape((H, W, 4))

def render_set_maps(slug, cam, vfov):
    out_dir = os.path.join(OUT_ROOT, slug)
    os.makedirs(out_dir, exist_ok=True)
    scene = bpy.context.scene
    t0 = time.time()

    # 1. Beauty neutral-lit Cycles plate (color.jpg)
    scene.cycles.samples = BEAUTY_SAMPLES
    scene.cycles.use_denoising = True
    scene.render.image_settings.file_format = 'JPEG'
    scene.render.image_settings.quality = 94
    scene.view_settings.view_transform = 'AgX'
    scene.render.filepath = os.path.join(out_dir, 'color.jpg')
    bpy.ops.render.render(write_still=True)
    print(f"[{slug}] color.jpg rendered in {time.time() - t0:.1f}s")

    # Fast exact raw passes
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 0
    scene.cycles.use_adaptive_sampling = False
    scene.render.image_settings.file_format = 'OPEN_EXR'
    scene.render.image_settings.color_depth = '32'
    scene.view_settings.view_transform = 'Raw'
    try: scene.view_settings.look = 'None'
    except Exception: pass
    scene.view_settings.exposure = 0.0
    if scene.world and scene.world.use_nodes:
        bg = scene.world.node_tree.nodes.get("Background")
        if bg: bg.inputs['Color'].default_value = (0.0, 0.0, 0.0, 1.0); bg.inputs['Strength'].default_value = 0.0

    # 2. Exact Metric Camera Z-Depth -> 24-bit RGB depth.png
    dmat = bpy.data.materials.new("_PassDepth")
    dmat.use_nodes = True
    nt = dmat.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    emit = nt.nodes.new('ShaderNodeEmission')
    cdata = nt.nodes.new('ShaderNodeCameraData')
    comb = nt.nodes.new('ShaderNodeCombineColor')
    for ch in ('Red', 'Green', 'Blue'):
        nt.links.new(cdata.outputs['View Z Depth'], comb.inputs[ch])
    nt.links.new(comb.outputs['Color'], emit.inputs['Color'])
    nt.links.new(emit.outputs['Emission'], out.inputs['Surface'])
    scene.view_layers[0].material_override = dmat

    depth_exr = render_exr_to_numpy(os.path.join(out_dir, '_depth.exr'))
    z = depth_exr[:, :, 0]
    valid = (z > 0.05) & (z < 95.0)
    z_min = float(np.percentile(z[valid], 0.1)) * 0.96 if np.any(valid) else 0.5
    z_max = float(np.percentile(z[valid], 99.95)) * 1.04 if np.any(valid) else 25.0
    z_clamped = np.where(valid, np.clip((z - z_min) / max(z_max - z_min, 1e-4), 0.0, 1.0), 1.0)
    q24 = np.round(z_clamped * 16777215.0).astype(np.uint32)
    depth_u8 = np.zeros((H, W, 4), dtype=np.uint8)
    depth_u8[:, :, 0] = (q24 >> 16) & 255
    depth_u8[:, :, 1] = (q24 >> 8) & 255
    depth_u8[:, :, 2] = q24 & 255
    depth_u8[:, :, 3] = 255
    save_numpy_png(depth_u8, os.path.join(out_dir, 'depth.png'))

    # 3. Exact WORLD normals -> transform by cam_matrix_world.inverted() in numpy!
    # Zero ambiguity: +X right, +Y up, +Z toward camera -> camera-facing walls = (128, 128, 255) light blue!
    nmat = bpy.data.materials.new("_PassWorldNormal")
    nmat.use_nodes = True
    nt = nmat.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    emit = nt.nodes.new('ShaderNodeEmission')
    geom = nt.nodes.new('ShaderNodeNewGeometry')
    vadd = nt.nodes.new('ShaderNodeVectorMath'); vadd.operation = 'ADD'; vadd.inputs[1].default_value = (1.0, 1.0, 1.0)
    vsc = nt.nodes.new('ShaderNodeVectorMath'); vsc.operation = 'SCALE'; vsc.inputs['Scale'].default_value = 0.5
    nt.links.new(geom.outputs['Normal'], vadd.inputs[0])
    nt.links.new(vadd.outputs['Vector'], vsc.inputs[0])
    nt.links.new(vsc.outputs['Vector'], emit.inputs['Color'])
    nt.links.new(emit.outputs['Emission'], out.inputs['Surface'])
    scene.view_layers[0].material_override = nmat

    wn_exr = render_exr_to_numpy(os.path.join(out_dir, '_norm.exr'))
    wn = wn_exr[:, :, :3] * 2.0 - 1.0
    # Transform world normal -> Blender/Three.js camera space (+X right, +Y up, +Z toward viewer)
    cam_rot_inv = np.array(cam.matrix_world.to_3x3().inverted(), dtype=np.float32)
    cn = np.einsum('ij,hwj->hwi', cam_rot_inv, wn)
    nlen = np.linalg.norm(cn, axis=2, keepdims=True)
    cn = np.where(nlen > 0.05, cn / np.maximum(nlen, 1e-5), np.array([0.0, 0.0, 1.0], dtype=np.float32))
    norm_u8 = np.zeros((H, W, 4), dtype=np.uint8)
    norm_u8[:, :, :3] = np.clip(np.round((cn * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    norm_u8[:, :, 3] = 255
    save_numpy_png(norm_u8, os.path.join(out_dir, 'normals.png'))

    # 4. Per-Pixel PBR Roughness pass -> roughness.png
    scene.view_layers[0].material_override = None
    for mat in list(bpy.data.materials):
        if mat.name.startswith("_Pass") or not mat.use_nodes: continue
        rval = mat.get("base_roughness", 0.5)
        rvar = mat.get("rough_var", 0.0)
        nscale = mat.get("noise_scale", 8.0)
        nt = mat.node_tree; nt.nodes.clear()
        out = nt.nodes.new('ShaderNodeOutputMaterial')
        emit = nt.nodes.new('ShaderNodeEmission')
        if rvar > 0.0:
            tc = nt.nodes.new('ShaderNodeTexCoord')
            rn = nt.nodes.new('ShaderNodeTexNoise'); rn.inputs['Scale'].default_value = max(2.0, nscale * 0.45); rn.inputs['Detail'].default_value = 5.0
            rm = nt.nodes.new('ShaderNodeMapRange')
            rm.inputs['From Min'].default_value = 0.30; rm.inputs['From Max'].default_value = 0.72
            rm.inputs['To Min'].default_value = max(0.02, rval - rvar); rm.inputs['To Max'].default_value = min(0.98, rval + rvar)
            rm.clamp = True
            comb = nt.nodes.new('ShaderNodeCombineColor')
            nt.links.new(tc.outputs['Object'], rn.inputs['Vector'])
            nt.links.new(rn.outputs['Fac'], rm.inputs['Value'])
            for ch in ('Red', 'Green', 'Blue'): nt.links.new(rm.outputs['Result'], comb.inputs[ch])
            nt.links.new(comb.outputs['Color'], emit.inputs['Color'])
        else:
            emit.inputs['Color'].default_value = (rval, rval, rval, 1.0)
        nt.links.new(emit.outputs['Emission'], out.inputs['Surface'])

    rough_exr = render_exr_to_numpy(os.path.join(out_dir, '_rough.exr'))
    r_u8 = np.zeros((H, W, 4), dtype=np.uint8)
    r_val = np.clip(np.round(rough_exr[:, :, 0] * 255.0), 0, 255).astype(np.uint8)
    r_u8[:, :, 0] = r_val; r_u8[:, :, 1] = r_val; r_u8[:, :, 2] = r_val; r_u8[:, :, 3] = 255
    save_numpy_png(r_u8, os.path.join(out_dir, 'roughness.png'))

    print(f"[{slug}] Complete in {time.time() - t0:.1f}s (z={z_min:.2f}..{z_max:.2f}m, vfov={vfov:.1f}deg)")
    return {"zMin": round(z_min, 4), "zMax": round(z_max, 4), "fov": round(vfov, 2), "width": W, "height": H}


# ==============================================================================
# SET 1: NORDIC WINTER CHALET (Refined Factory Xmas Architectural Hero Set)
# ==============================================================================
def build_winter_chalet():
    clear_scene()
    set_world((0.14, 0.20, 0.34), strength=0.45)

    m_oak_floor = make_mat("OakFloor", (0.28, 0.17, 0.09), rough=0.14, rough_var=0.05, wave_scale=14.0, wave_dir='Y', bump_str=0.07, coat=0.45)
    m_cedar_wall = make_mat("CedarWall", (0.36, 0.22, 0.12), rough=0.58, wave_scale=9.0, wave_dir='Z', bump_str=0.12)
    m_beam = make_mat("DarkBeam", (0.12, 0.075, 0.045), rough=0.62, wave_scale=6.0, bump_str=0.12)
    m_stone = make_mat("HearthStone", (0.24, 0.23, 0.22), rough=0.84, noise_scale=16.0, noise_amp=0.25, bump_str=0.26)
    m_slate = make_mat("DarkSlate", (0.09, 0.095, 0.105), rough=0.28, noise_scale=10.0, bump_str=0.08)
    m_steel = make_mat("BlackSteel", (0.05, 0.05, 0.06), rough=0.30, metallic=0.88, bump_str=0.02)
    m_pine = make_mat("PineNeedles", (0.045, 0.14, 0.065), rough=0.74, noise_scale=34.0, noise_amp=0.28, bump_str=0.28)
    m_pine_far = make_mat("FarSpruce", (0.04, 0.08, 0.11), rough=0.85, noise_scale=14.0)
    m_mountain = make_mat("AlpinePeak", (0.16, 0.22, 0.34), rough=0.88, noise_scale=6.0, noise_amp=0.18)
    m_snow = make_mat("SnowDrift", (0.76, 0.83, 0.94), rough=0.62, noise_scale=12.0, noise_amp=0.08, bump_str=0.10)
    m_sky_bg = make_mat("NordicTwilight", (0.10, 0.16, 0.30), rough=0.95, emit_col=(0.18, 0.28, 0.52), emit_str=0.95)
    m_gold = make_mat("OrnamentGold", (0.92, 0.72, 0.24), rough=0.07, metallic=0.98, bump_str=0.005)
    m_ruby = make_mat("OrnamentRuby", (0.72, 0.06, 0.08), rough=0.08, metallic=0.45, coat=0.9, bump_str=0.005)
    m_silver = make_mat("OrnamentSilver", (0.86, 0.90, 0.94), rough=0.06, metallic=0.98, bump_str=0.005)
    m_fairy = make_mat("FairyLight", (1.0, 0.86, 0.52), rough=0.2, emit_col=(1.0, 0.82, 0.42), emit_str=7.5)
    m_ember = make_mat("EmberGlow", (1.0, 0.36, 0.05), rough=0.85, emit_col=(1.0, 0.44, 0.08), emit_str=6.5)
    m_cream = make_mat("BoucleCream", (0.78, 0.73, 0.65), rough=0.90, noise_scale=46.0, noise_amp=0.12, bump_str=0.18)
    m_rug = make_mat("WoolRug", (0.64, 0.58, 0.50), rough=0.92, noise_scale=38.0, noise_amp=0.14, bump_str=0.20)
    m_walnut = make_mat("Walnut", (0.16, 0.085, 0.045), rough=0.18, wave_scale=11.0, bump_str=0.05, coat=0.4)
    m_gift_burg = make_mat("GiftBurgundy", (0.48, 0.07, 0.09), rough=0.42, bump_str=0.02)
    m_gift_pine = make_mat("GiftPine", (0.06, 0.24, 0.19), rough=0.40, bump_str=0.02)
    m_gift_linen = make_mat("GiftLinen", (0.76, 0.70, 0.60), rough=0.52, bump_str=0.04)
    m_brass = make_mat("BrushedBrass", (0.82, 0.62, 0.24), rough=0.16, metallic=0.94, bump_str=0.02)

    # Architecture
    add_box("Floor", (0, 2.8, -0.05), (9.4, 11.0, 0.1), m_oak_floor)
    add_box("LeftWall", (-3.8, 2.8, 2.4), (0.24, 11.0, 5.2), m_cedar_wall)
    add_box("RightWall", (3.8, 2.8, 2.4), (0.24, 11.0, 5.2), m_cedar_wall)
    # Slatted oak feature ribs on right wall for architectural depth
    for sy in [0.6, 1.0, 1.4, 1.8, 2.2, 2.6, 3.0, 3.4, 3.8, 4.2, 4.6, 5.0, 5.4, 5.8]:
        add_box(f"SlatR_{sy}", (3.65, sy, 2.1), (0.06, 0.08, 4.2), m_beam)
    add_box("RoofL", (-2.05, 2.8, 4.35), (4.8, 11.0, 0.20), m_cedar_wall, rot=(0, math.radians(-26), 0))
    add_box("RoofR", (2.05, 2.8, 4.35), (4.8, 11.0, 0.20), m_cedar_wall, rot=(0, math.radians(26), 0))
    for y in [0.4, 2.4, 4.4, 6.4]:
        add_box(f"BeamL_{y}", (-1.95, y, 4.18), (4.4, 0.22, 0.24), m_beam, rot=(0, math.radians(-26), 0))
        add_box(f"BeamR_{y}", (1.95, y, 4.18), (4.4, 0.22, 0.24), m_beam, rot=(0, math.radians(26), 0))
        add_box(f"Tie_{y}", (0.0, y, 3.65), (6.2, 0.18, 0.20), m_beam)
    add_box("RidgeBeam", (0, 2.8, 5.10), (0.24, 11.0, 0.30), m_beam)

    # Back wall + black-steel panoramic window
    add_box("BackWallL", (-3.25, 6.92, 2.5), (2.2, 0.28, 5.4), m_cedar_wall)
    add_box("BackWallR", (3.25, 6.92, 2.5), (2.2, 0.28, 5.4), m_cedar_wall)
    add_box("BackWallBot", (0.0, 6.9, 0.36), (5.0, 0.28, 0.72), m_cedar_wall)
    add_box("BackWallTop", (0.0, 6.9, 4.48), (5.0, 0.28, 1.65), m_cedar_wall)
    for x in [-2.26, -0.75, 0.75, 2.26]:
        add_box(f"MulV_{x}", (x, 6.84, 2.2), (0.065, 0.14, 3.05), m_steel)
    for z in [0.72, 1.72, 2.72, 3.68]:
        add_box(f"MulH_{z}", (0, 6.84, z), (4.58, 0.14, 0.065), m_steel)

    # Realistic misty Nordic alpine exterior (snowy ridge + dark distant mountain peaks + pine silhouettes)
    add_box("OutsideSky", (0, 26.0, 6.0), (40.0, 0.2, 22.0), m_sky_bg)
    add_box("SnowGround", (0, 12.5, -0.15), (22.0, 12.0, 0.5), m_snow)
    # Distant dramatic alpine mountain silhouettes
    add_cone("Peak1", (-3.2, 19.5, 3.4), 6.2, 0.4, 7.2, m_mountain, verts=7)
    add_cone("Peak2", (1.6, 21.5, 4.2), 7.4, 0.3, 8.8, m_mountain, verts=7)
    add_cone("Peak3", (5.8, 18.5, 2.8), 5.2, 0.5, 6.2, m_mountain, verts=6)
    # Distant snow-dusted dark spruce forest silhouettes (natural scale & spacing)
    for idx, (px, py, sc) in enumerate([(-2.8, 11.2, 0.9), (-1.6, 12.4, 1.15), (-0.4, 13.8, 1.05), (0.7, 12.0, 0.85), (1.9, 13.4, 1.2)]):
        for k in range(5):
            add_cone(f"FarTree_{idx}_{k}", (px, py, 0.65 + k * 0.55 * sc), (0.68 - k * 0.11) * sc, 0.06, 0.82 * sc, m_pine_far, verts=10)

    # Stacked river-stone fireplace on left with carved stone blocks & glowing firebox
    add_box("Chimney", (-3.18, 3.8, 2.6), (1.28, 2.1, 5.4), m_stone, bevel=0.03)
    add_box("HearthBase", (-2.85, 3.8, 0.14), (1.90, 2.45, 0.28), m_slate, bevel=0.02)
    add_box("Mantel", (-2.88, 3.8, 1.56), (1.60, 2.30, 0.14), m_beam, bevel=0.02)
    add_box("FireboxInner", (-2.62, 3.8, 0.72), (0.28, 1.12, 0.88), m_steel)
    # Brass fireplace screen frame + logs + glowing fire embers
    add_cyl("Log1", (-2.40, 3.66, 0.36), 0.08, 0.78, m_beam, rot=(math.radians(82), 0, math.radians(16)))
    add_cyl("Log2", (-2.38, 3.92, 0.42), 0.075, 0.72, m_beam, rot=(math.radians(100), 0, math.radians(-20)))
    add_sphere("EmberBed1", (-2.42, 3.78, 0.38), 0.24, m_ember, scale=(0.55, 1.45, 0.55))
    add_sphere("FlameCore", (-2.42, 3.80, 0.58), 0.14, m_fairy, scale=(0.45, 0.85, 1.35))

    # Hero Christmas Tree with organic scalloped branches, metallic ornaments, and warm glowing fairy lights
    tx, ty = 1.62, 4.35
    add_cyl("TreeTrunk", (tx, ty, 0.30), 0.11, 0.60, m_beam)
    add_cyl("TreeStand", (tx, ty, 0.07), 0.34, 0.14, m_brass)
    for k in range(8):
        z = 0.72 + k * 0.33
        rad = 1.06 - k * 0.115
        # Cluster 7 slightly angled boughs around each tier for rich organic pine silhouette!
        n_boughs = max(5, 10 - k)
        for b in range(n_boughs):
            ang = b * (2 * math.pi / n_boughs) + k * 0.41
            bx = tx + math.cos(ang) * (rad * 0.34)
            by = ty + math.sin(ang) * (rad * 0.34)
            add_cone(f"Bough_{k}_{b}", (bx, by, z), rad * 0.62, rad * 0.10, 0.52, m_pine,
                     rot=(math.sin(ang) * 0.22, -math.cos(ang) * 0.22, ang), verts=10)
        # Ornaments & glowing golden fairy lights
        n_orn = max(3, 8 - k)
        for j in range(n_orn):
            ang = j * (2 * math.pi / n_orn) + k * 0.72
            r_o = rad * 0.88
            ox, oy, oz = tx + math.cos(ang) * r_o, ty + math.sin(ang) * r_o, z - 0.12
            omat = [m_gold, m_ruby, m_silver][(j + k) % 3]
            add_sphere(f"Orn_{k}_{j}", (ox, oy, oz), 0.062, omat, segs=18, rings=12)
            # Micro glowing fairy bulb offset beside each ornament
            fang = ang + 0.32
            fx, fy, fz = tx + math.cos(fang) * (r_o * 0.96), ty + math.sin(fang) * (r_o * 0.96), z - 0.04
            add_sphere(f"Fairy_{k}_{j}", (fx, fy, fz), 0.024, m_fairy, segs=10, rings=8)
    add_sphere("TreeStar", (tx, ty, 3.38), 0.12, m_fairy, scale=(0.45, 0.9, 1.2))

    # Rich holiday gift boxes with satin gold ribbons
    gifts = [
        ((1.05, 3.55, 0.19), (0.38, 0.34, 0.38), m_gift_burg, 0.28),
        ((1.54, 3.35, 0.15), (0.34, 0.28, 0.30), m_gift_pine, -0.32),
        ((2.15, 3.55, 0.21), (0.40, 0.34, 0.42), m_gift_linen, 0.14),
        ((0.76, 3.95, 0.13), (0.28, 0.26, 0.26), m_gift_pine, 0.48),
        ((1.96, 3.15, 0.12), (0.25, 0.24, 0.24), m_gift_burg, -0.18),
    ]
    for idx, (gloc, gsc, gmat, grot) in enumerate(gifts):
        add_box(f"Gift_{idx}", gloc, gsc, gmat, rot=(0, 0, grot), bevel=0.012)
        add_box(f"RibA_{idx}", gloc, (gsc[0] + 0.014, 0.042, gsc[2] + 0.014), m_gold, rot=(0, 0, grot))
        add_box(f"RibB_{idx}", gloc, (0.042, gsc[1] + 0.014, gsc[2] + 0.014), m_gold, rot=(0, 0, grot))

    # Cozy textured wool rug, walnut coffee table, brass candles, boucle lounge chair
    add_box("Rug", (-0.30, 3.05, 0.014), (2.70, 2.05, 0.028), m_rug, bevel=0.01)
    add_box("TableTop", (-0.25, 2.95, 0.40), (1.28, 0.70, 0.055), m_walnut, bevel=0.018)
    for lx in [-0.50, 0.50]:
        for ly in [-0.24, 0.24]:
            add_cyl(f"TLeg_{lx}_{ly}", (-0.25 + lx, 2.95 + ly, 0.20), 0.024, 0.40, m_walnut)
    add_cyl("Candle1", (-0.50, 2.90, 0.55), 0.032, 0.24, m_brass)
    add_sphere("CandleFlame1", (-0.50, 2.90, 0.70), 0.022, m_fairy, scale=(0.7, 0.7, 1.5))
    add_cyl("Candle2", (-0.36, 3.02, 0.51), 0.028, 0.16, m_brass)
    add_sphere("CandleFlame2", (-0.36, 3.02, 0.62), 0.020, m_fairy, scale=(0.7, 0.7, 1.5))
    add_cyl("Mug", (0.14, 2.86, 0.48), 0.052, 0.11, m_cream)

    # Modern rounded boucle lounge chair
    ax, ay = -1.52, 2.15
    add_box("ChairSeat", (ax, ay, 0.34), (0.86, 0.80, 0.26), m_cream, rot=(0, 0, math.radians(-28)), bevel=0.09)
    add_box("ChairBack", (ax - 0.18, ay - 0.24, 0.66), (0.86, 0.24, 0.58), m_cream, rot=(0, 0, math.radians(-28)), bevel=0.09)
    add_box("ChairArmL", (ax - 0.38, ay + 0.16, 0.50), (0.18, 0.76, 0.30), m_cream, rot=(0, 0, math.radians(-28)), bevel=0.07)
    add_box("ChairArmR", (ax + 0.28, ay - 0.18, 0.50), (0.18, 0.76, 0.30), m_cream, rot=(0, 0, math.radians(-28)), bevel=0.07)

    # Hanging spun-brass dome pendant
    add_cyl("LampCord", (0.0, 3.1, 4.15), 0.010, 1.9, m_steel)
    add_cone("LampShade", (0.0, 3.1, 3.12), 0.34, 0.09, 0.24, m_brass)

    # Balanced soft lighting
    add_area_light("FillFront", (0.0, -0.4, 2.5), (0.0, 3.8, 1.2), 145, (1.0, 0.95, 0.90), 3.6, 2.2)
    add_area_light("FillWindow", (0.0, 6.2, 2.4), (0.0, 2.6, 1.0), 120, (0.76, 0.86, 1.0), 3.8, 2.2)
    add_area_light("HearthWarm", (-2.05, 3.8, 0.75), (0.5, 3.4, 0.7), 95, (1.0, 0.56, 0.22), 0.9, 0.7)

    cam, vfov = make_camera((0.0, -1.15, 1.50), (0.05, 3.9, 1.42), lens=28.0)
    return render_set_maps("winter-chalet", cam, vfov)


# ==============================================================================
# SET 2: BRUTALIST CONCRETE GALLERY (Seamless, Monumental, Mirror Pool)
# ==============================================================================
def build_brutalist_gallery():
    clear_scene()
    set_world((0.36, 0.40, 0.46), strength=0.35)

    m_conc = make_mat("BoardConcrete", (0.48, 0.47, 0.45), rough=0.80, noise_scale=9.0, noise_amp=0.14, bump_str=0.14)
    m_conc_dark = make_mat("DarkConcrete", (0.24, 0.24, 0.25), rough=0.72, noise_scale=12.0, noise_amp=0.12, bump_str=0.10)
    m_trav = make_mat("HonedTravertine", (0.66, 0.63, 0.57), rough=0.28, rough_var=0.06, wave_scale=6.0, bump_str=0.04)
    m_pool = make_mat("BlackMirrorPool", (0.025, 0.03, 0.04), rough=0.03, metallic=0.18, coat=1.0, noise_scale=4.0, bump_str=0.003)
    m_basalt = make_mat("BasaltPlinth", (0.10, 0.10, 0.11), rough=0.20, noise_scale=14.0, bump_str=0.04)
    m_gold = make_mat("SculptureGold", (0.92, 0.72, 0.26), rough=0.07, metallic=0.98, bump_str=0.008)
    m_chrome = make_mat("SculptureChrome", (0.88, 0.91, 0.95), rough=0.05, metallic=0.98, bump_str=0.008)
    m_sky = make_mat("SkylightGlow", (0.90, 0.94, 1.0), rough=0.9, emit_col=(0.88, 0.93, 1.0), emit_str=1.6)

    # Reflection pool + honed travertine walkways (zero edge gaps!)
    add_box("PoolWater", (0.0, 4.5, -0.02), (4.0, 13.0, 0.06), m_pool)
    add_box("WalkL", (-3.15, 4.5, 0.04), (2.9, 13.0, 0.14), m_trav, bevel=0.015)
    add_box("WalkR", (3.15, 4.5, 0.04), (2.9, 13.0, 0.14), m_trav, bevel=0.015)
    add_box("WalkFront", (0.0, -1.0, 0.04), (9.6, 2.0, 0.14), m_trav, bevel=0.015)
    add_box("WalkBack", (0.0, 9.8, 0.04), (9.6, 2.6, 0.14), m_trav, bevel=0.015)

    # Seamless outer concrete enclosure
    add_box("WallL", (-4.45, 4.5, 2.8), (0.35, 14.0, 6.2), m_conc)
    add_box("WallR", (4.45, 4.5, 2.8), (0.35, 14.0, 6.2), m_conc)
    add_box("BackWall", (0.0, 10.4, 2.8), (9.8, 0.4, 6.2), m_conc_dark)
    add_box("BackPortalL", (-2.9, 9.62, 2.8), (3.4, 0.9, 6.0), m_conc, bevel=0.03)
    add_box("BackPortalR", (2.9, 9.62, 2.8), (3.4, 0.9, 6.0), m_conc, bevel=0.03)
    add_box("BackPortalTop", (0.0, 9.56, 4.95), (6.6, 0.9, 1.8), m_conc, bevel=0.03)

    for y in [1.2, 3.6, 6.0, 8.2]:
        add_box(f"ColL_{y}", (-2.25, y, 2.75), (0.56, 0.60, 5.5), m_conc, bevel=0.025)
        add_box(f"ColR_{y}", (2.25, y, 2.75), (0.56, 0.60, 5.5), m_conc, bevel=0.025)
        add_box(f"CeilBeam_{y}", (0.0, y, 5.05), (9.4, 0.65, 0.72), m_conc, bevel=0.02)
        add_box(f"Skylight_{y}", (0.0, y + 1.2, 5.42), (4.6, 1.5, 0.08), m_sky)
    add_box("CeilL", (-3.4, 4.5, 5.45), (3.0, 14.0, 0.25), m_conc)
    add_box("CeilR", (3.4, 4.5, 5.45), (3.0, 14.0, 0.25), m_conc)

    # Central dark-basalt plinth + interlocking brushed-gold & chrome torus sculpture
    add_box("PlinthBase", (0.0, 4.8, 0.55), (1.42, 1.42, 1.20), m_basalt, bevel=0.02)
    add_box("PlinthCap", (0.0, 4.8, 1.22), (1.58, 1.58, 0.14), m_basalt, bevel=0.015)
    add_torus("HeroTorus1", (0.0, 4.8, 2.25), 0.78, 0.145, m_gold, rot=(math.radians(52), math.radians(24), 0))
    add_torus("HeroTorus2", (0.0, 4.8, 2.25), 0.58, 0.105, m_chrome, rot=(math.radians(-48), math.radians(65), math.radians(20)))
    add_sphere("HeroCore", (0.0, 4.8, 2.25), 0.28, m_gold)
    add_cyl("HeroStem", (0.0, 4.8, 1.50), 0.08, 0.60, m_basalt)

    # Flanking minimalist benches & monoliths
    add_box("BenchL", (-3.15, 4.8, 0.28), (0.65, 2.1, 0.42), m_basalt, bevel=0.02)
    add_box("BenchR", (3.15, 4.8, 0.28), (0.65, 2.1, 0.42), m_basalt, bevel=0.02)
    add_cyl("SideSculptL", (-3.25, 7.2, 1.15), 0.26, 2.1, m_trav)
    add_sphere("SideOrbL", (-3.25, 7.2, 2.42), 0.24, m_chrome)
    add_cyl("SideSculptR", (3.25, 7.2, 1.15), 0.26, 2.1, m_trav)
    add_sphere("SideOrbR", (3.25, 7.2, 2.42), 0.24, m_gold)

    add_area_light("SkyFill1", (0.0, 2.4, 5.1), (0.0, 3.8, 0.5), 240, (0.96, 0.98, 1.0), 3.4, 2.0)
    add_area_light("SkyFill2", (0.0, 6.6, 5.1), (0.0, 5.2, 0.5), 220, (0.98, 0.96, 0.92), 3.4, 2.0)
    add_area_light("FrontSoft", (0.0, -0.5, 2.6), (0.0, 4.8, 1.8), 110, (1.0, 0.98, 0.95), 4.0, 2.4)

    cam, vfov = make_camera((0.0, -1.25, 1.62), (0.0, 4.8, 1.62), lens=27.0)
    return render_set_maps("brutalist-gallery", cam, vfov)


# ==============================================================================
# SET 3: 1948 NOIR DETECTIVE OFFICE (Zero Seams, Rich Moody Walnut & Leather)
# ==============================================================================
def build_noir_office():
    clear_scene()
    set_world((0.14, 0.18, 0.26), strength=0.35)

    m_parquet = make_mat("Parquet", (0.24, 0.13, 0.065), rough=0.16, rough_var=0.05, wave_scale=18.0, wave_dir='X', bump_str=0.06, coat=0.4)
    m_plaster = make_mat("WarmPlaster", (0.48, 0.44, 0.37), rough=0.82, noise_scale=12.0, noise_amp=0.16, bump_str=0.12)
    m_wainscot = make_mat("WalnutPanel", (0.14, 0.075, 0.04), rough=0.30, wave_scale=10.0, bump_str=0.06)
    m_mahog = make_mat("MahoganyDesk", (0.18, 0.065, 0.03), rough=0.14, wave_scale=12.0, bump_str=0.04, coat=0.65)
    m_leather = make_mat("CognacLeather", (0.28, 0.11, 0.05), rough=0.32, noise_scale=24.0, noise_amp=0.14, bump_str=0.09)
    m_emerald = make_mat("BankerEmerald", (0.03, 0.40, 0.16), rough=0.09, coat=0.95, emit_col=(0.06, 0.60, 0.24), emit_str=1.5)
    m_brass = make_mat("VintageBrass", (0.80, 0.58, 0.22), rough=0.16, metallic=0.95, bump_str=0.02)
    m_steel = make_mat("Gunmetal", (0.10, 0.11, 0.12), rough=0.32, metallic=0.88, bump_str=0.03)
    m_paper = make_mat("CasePaper", (0.84, 0.79, 0.68), rough=0.88, noise_scale=18.0, bump_str=0.04)
    m_blind = make_mat("VenetianBlind", (0.68, 0.64, 0.57), rough=0.45, bump_str=0.02)
    m_win_bg = make_mat("CityRainNight", (0.16, 0.22, 0.36), rough=0.95, emit_col=(0.28, 0.38, 0.58), emit_str=1.25)
    book_mats = [
        make_mat("BookOxblood", (0.28, 0.05, 0.05), rough=0.62),
        make_mat("BookMidnight", (0.06, 0.09, 0.16), rough=0.65),
        make_mat("BookHunter", (0.06, 0.15, 0.09), rough=0.65),
        make_mat("BookTobacco", (0.30, 0.19, 0.08), rough=0.62),
        make_mat("BookCharcoal", (0.12, 0.12, 0.13), rough=0.68),
    ]

    # Seamless room architecture
    add_box("Floor", (0, 2.5, -0.05), (7.8, 9.4, 0.1), m_parquet)
    add_box("Ceiling", (0, 2.5, 3.65), (7.8, 9.4, 0.18), m_plaster)
    add_box("WallL", (-3.4, 2.5, 1.8), (0.25, 9.4, 3.9), m_plaster)
    add_box("WallR", (3.4, 2.5, 1.8), (0.25, 9.4, 3.9), m_plaster)
    add_box("WainL", (-3.26, 2.5, 0.58), (0.08, 9.4, 1.16), m_wainscot)
    add_box("WainR", (3.26, 2.5, 0.58), (0.08, 9.4, 1.16), m_wainscot)
    add_box("CrownL", (-3.24, 2.5, 3.52), (0.12, 9.4, 0.14), m_wainscot)
    add_box("CrownR", (3.24, 2.5, 3.52), (0.12, 9.4, 0.14), m_wainscot)

    # Seamless back wall around recessed bay window (overlaps cleanly!)
    add_box("BackL", (-2.42, 6.2, 1.85), (2.40, 0.30, 3.9), m_plaster)
    add_box("BackR", (2.42, 6.2, 1.85), (2.40, 0.30, 3.9), m_plaster)
    add_box("BackWainL", (-2.42, 6.06, 0.58), (2.40, 0.08, 1.16), m_wainscot)
    add_box("BackWainR", (2.42, 6.06, 0.58), (2.40, 0.08, 1.16), m_wainscot)
    add_box("BackBot", (0.0, 6.2, 0.48), (3.0, 0.32, 0.96), m_wainscot)
    add_box("BackTop", (0.0, 6.2, 3.30), (3.2, 0.32, 0.85), m_plaster)
    add_box("WinBack", (0.0, 6.85, 1.9), (3.4, 0.1, 2.8), m_win_bg)
    # Chunky walnut window casing
    add_box("WinFrameL", (-1.24, 6.14, 1.92), (0.14, 0.36, 2.08), m_wainscot)
    add_box("WinFrameR", (1.24, 6.14, 1.92), (0.14, 0.36, 2.08), m_wainscot)
    add_box("WinFrameTop", (0.0, 6.11, 2.94), (2.66, 0.36, 0.14), m_wainscot)
    add_box("WinSill", (0.0, 6.12, 0.94), (2.68, 0.42, 0.10), m_wainscot)
    for i in range(15):
        sz = 1.42 + i * 0.10
        add_box(f"Slat_{i}", (0.0, 6.20, sz), (2.38, 0.08, 0.018), m_blind, rot=(math.radians(30), 0, 0))

    # Hero Executive Mahogany Desk
    dx, dy = 0.05, 3.45
    add_box("DeskTop", (dx, dy, 0.78), (2.18, 1.02, 0.07), m_mahog, bevel=0.015)
    add_box("DeskPedL", (dx - 0.74, dy, 0.38), (0.56, 0.88, 0.74), m_mahog, bevel=0.015)
    add_box("DeskPedR", (dx + 0.74, dy, 0.38), (0.56, 0.88, 0.74), m_mahog, bevel=0.015)
    add_box("DeskModesty", (dx, dy - 0.24, 0.44), (1.05, 0.06, 0.62), m_wainscot)
    for sx in [-0.74, 0.74]:
        for sz in [0.22, 0.42, 0.62]:
            add_box(f"Pull_{sx}_{sz}", (dx + sx, dy - 0.45, sz), (0.16, 0.03, 0.025), m_brass)

    # Desk props
    lx, ly = dx - 0.68, dy + 0.12
    add_cyl("LampBase", (lx, ly, 0.84), 0.11, 0.05, m_brass)
    add_cyl("LampNeck", (lx, ly, 1.04), 0.018, 0.38, m_brass)
    add_cyl("LampShade", (lx, ly - 0.02, 1.24), 0.11, 0.28, m_emerald, rot=(0, math.radians(90), 0))
    add_box("TypeBody", (dx + 0.02, dy - 0.04, 0.90), (0.42, 0.36, 0.16), m_steel, rot=(0, 0, math.radians(-8)), bevel=0.02)
    add_cyl("TypeRoller", (dx + 0.04, dy + 0.10, 1.03), 0.042, 0.48, m_steel, rot=(0, math.radians(90), math.radians(-8)))
    add_box("TypePage", (dx + 0.04, dy + 0.12, 1.15), (0.24, 0.01, 0.24), m_paper, rot=(math.radians(-14), 0, math.radians(-8)))
    add_box("Files1", (dx + 0.64, dy - 0.08, 0.84), (0.34, 0.26, 0.05), m_paper, rot=(0, 0, 0.18))
    add_box("Files2", (dx + 0.60, dy - 0.04, 0.89), (0.32, 0.24, 0.04), m_paper, rot=(0, 0, -0.10))
    add_box("Decanter", (dx + 0.78, dy + 0.26, 0.95), (0.11, 0.11, 0.26), m_brass, bevel=0.02)
    # Brass desktop globe on left corner
    add_cyl("GlobeBase", (dx - 0.86, dy - 0.26, 0.85), 0.07, 0.06, m_brass)
    add_sphere("GlobeOrb", (dx - 0.86, dy - 0.26, 1.02), 0.13, m_paper)
    add_torus("GlobeRing", (dx - 0.86, dy - 0.26, 1.02), 0.15, 0.012, m_brass, rot=(math.radians(23), math.radians(90), 0))

    # Leather Executive Chair + Client Club Chair
    add_box("ExecBack", (dx, dy + 0.82, 1.02), (0.72, 0.18, 0.82), m_leather, bevel=0.06)
    add_box("ExecSeat", (dx, dy + 0.56, 0.52), (0.72, 0.64, 0.16), m_leather, bevel=0.05)
    cx, cy = 2.05, 2.25
    add_box("ClubSeat", (cx, cy, 0.36), (0.86, 0.82, 0.28), m_leather, rot=(0, 0, math.radians(32)), bevel=0.06)
    add_box("ClubBack", (cx + 0.20, cy - 0.20, 0.72), (0.86, 0.22, 0.64), m_leather, rot=(0, 0, math.radians(32)), bevel=0.06)
    add_box("ClubArmL", (cx - 0.30, cy - 0.20, 0.54), (0.18, 0.80, 0.34), m_leather, rot=(0, 0, math.radians(32)), bevel=0.05)
    add_box("ClubArmR", (cx + 0.36, cy + 0.16, 0.54), (0.18, 0.80, 0.34), m_leather, rot=(0, 0, math.radians(32)), bevel=0.05)

    # Rich leather-bound bookcase on left wall
    bx, by = -2.92, 3.65
    add_box("BookFrame", (bx, by, 1.50), (0.48, 2.48, 2.95), m_wainscot, bevel=0.015)
    for shelf_idx, sz in enumerate([0.45, 0.95, 1.45, 1.95, 2.45]):
        add_box(f"Shelf_{shelf_idx}", (bx + 0.04, by, sz), (0.46, 2.40, 0.04), m_mahog)
        for bi in range(13):
            by_pos = by - 1.08 + bi * 0.178
            bh = 0.24 + ((bi * 7 + shelf_idx * 3) % 5) * 0.032
            add_box(f"Book_{shelf_idx}_{bi}", (bx + 0.14, by_pos, sz + 0.02 + bh * 0.5),
                    (0.24, 0.13, bh), book_mats[(bi * 2 + shelf_idx) % len(book_mats)], bevel=0.008)

    # Framed print & vintage brass floor lamp
    add_box("FrameOuter", (3.24, 3.8, 1.98), (0.06, 1.18, 0.90), m_mahog)
    add_box("FrameArt", (3.20, 3.8, 1.98), (0.02, 1.00, 0.72), m_paper)
    add_cyl("FloorLampPole", (2.68, 4.95, 0.96), 0.022, 1.90, m_brass)
    add_cyl("FloorLampBase", (2.68, 4.95, 0.04), 0.22, 0.06, m_brass)
    add_cone("FloorLampShade", (2.68, 4.95, 1.95), 0.28, 0.18, 0.32, m_paper)

    add_area_light("NoirFront", (0.0, -0.3, 2.4), (0.0, 3.6, 1.1), 150, (1.0, 0.96, 0.90), 3.4, 2.0)
    add_area_light("NoirWin", (0.0, 5.7, 2.1), (0.0, 2.8, 0.9), 155, (0.78, 0.88, 1.0), 2.2, 1.8)
    add_area_light("NoirDesk", (lx, ly, 1.18), (dx, dy, 0.78), 32, (0.70, 1.0, 0.80), 0.4, 0.3)

    cam, vfov = make_camera((0.0, -0.75, 1.48), (0.05, 3.55, 1.24), lens=31.0)
    return render_set_maps("noir-office", cam, vfov)


# ==============================================================================
# SET 4: FACTORY CYBER ATELIER (Sculpted Droid Bust + Wet Epoxy Soundstage)
# ==============================================================================
def build_neon_atelier():
    clear_scene()
    set_world((0.15, 0.18, 0.23), strength=0.35)

    m_epoxy = make_mat("WetEpoxy", (0.10, 0.11, 0.13), rough=0.12, rough_var=0.09, noise_scale=5.5, bump_str=0.02, coat=0.90)
    m_panel = make_mat("AnodizedPanel", (0.17, 0.19, 0.22), rough=0.40, metallic=0.68, noise_scale=12.0, bump_str=0.05)
    m_rib = make_mat("DarkSteelRib", (0.08, 0.09, 0.11), rough=0.28, metallic=0.90, bump_str=0.03)
    m_cyc = make_mat("StudioCyc", (0.22, 0.23, 0.26), rough=0.66, noise_scale=8.0, noise_amp=0.07, bump_str=0.03)
    m_titanium = make_mat("Titanium", (0.30, 0.32, 0.36), rough=0.20, metallic=0.94, bump_str=0.02)
    m_obsidian = make_mat("ObsidianShell", (0.07, 0.08, 0.10), rough=0.09, metallic=0.48, coat=0.95, bump_str=0.01)
    m_copper = make_mat("BrushedCopper", (0.84, 0.45, 0.24), rough=0.14, metallic=0.96, bump_str=0.02)
    m_visor = make_mat("DroidVisor", (0.08, 0.80, 0.90), rough=0.05, metallic=0.2, emit_col=(0.12, 0.88, 1.0), emit_str=3.0)
    m_amber_led = make_mat("AmberStrip", (1.0, 0.62, 0.14), rough=0.2, emit_col=(1.0, 0.65, 0.15), emit_str=2.6)

    add_box("Floor", (0, 3.5, -0.05), (9.8, 12.0, 0.1), m_epoxy)
    add_box("Ceiling", (0, 3.5, 4.4), (9.8, 12.0, 0.2), m_rib)
    add_box("BackCyc", (0, 7.6, 2.15), (9.6, 0.25, 4.6), m_cyc)
    add_box("WallL", (-4.1, 3.5, 2.15), (0.25, 12.0, 4.6), m_panel)
    add_box("WallR", (4.1, 3.5, 2.15), (0.25, 12.0, 4.6), m_panel)
    # Subtle rear architectural acoustic vertical fins
    for fx in [-2.8, -2.2, -1.6, 1.6, 2.2, 2.8]:
        add_box(f"RearFin_{fx}", (fx, 7.42, 2.15), (0.10, 0.14, 4.3), m_rib)

    for y in [0.8, 2.3, 3.8, 5.3, 6.8]:
        add_box(f"RibL_{y}", (-3.85, y, 2.15), (0.32, 0.22, 4.3), m_rib, bevel=0.015)
        add_box(f"RibR_{y}", (3.85, y, 2.15), (0.32, 0.22, 4.3), m_rib, bevel=0.015)
        add_box(f"Truss_{y}", (0.0, y, 3.92), (7.9, 0.20, 0.24), m_rib)
    add_box("LightBarL", (-2.1, 3.8, 3.74), (0.14, 4.6, 0.10), m_amber_led)
    add_box("LightBarR", (2.1, 3.8, 3.74), (0.14, 4.6, 0.10), m_visor)

    # Central turntable pedestal + sculpted Droid Bust
    px, py = 0.0, 4.15
    add_cyl("PedBase", (px, py, 0.14), 1.15, 0.28, m_rib, verts=48)
    add_cyl("PedRing", (px, py, 0.30), 1.02, 0.04, m_copper, verts=48)
    add_cyl("PedBody", (px, py, 0.68), 0.72, 0.72, m_titanium, verts=48)
    add_cyl("PedTop", (px, py, 1.07), 0.78, 0.06, m_obsidian, verts=48)

    add_box("Chest", (px, py, 1.38), (0.82, 0.44, 0.56), m_obsidian, bevel=0.05)
    add_box("ChestPlate", (px, py - 0.20, 1.40), (0.58, 0.10, 0.38), m_titanium, bevel=0.025)
    add_box("ChestAccent", (px, py - 0.25, 1.40), (0.28, 0.03, 0.04), m_amber_led)
    add_box("ShoulderL", (px - 0.54, py, 1.46), (0.34, 0.42, 0.36), m_titanium, rot=(0, math.radians(14), 0), bevel=0.04)
    add_box("ShoulderR", (px + 0.54, py, 1.46), (0.34, 0.42, 0.36), m_titanium, rot=(0, math.radians(-14), 0), bevel=0.04)
    add_torus("CollarRing", (px, py, 1.72), 0.24, 0.045, m_copper)
    add_cyl("Neck", (px, py, 1.84), 0.14, 0.26, m_rib)
    add_sphere("HeadDome", (px, py, 2.18), 0.34, m_obsidian, scale=(0.94, 1.05, 1.08))
    add_box("FaceMask", (px, py - 0.26, 2.15), (0.46, 0.18, 0.26), m_titanium, bevel=0.03)
    add_box("VisorGlow", (px, py - 0.34, 2.18), (0.38, 0.05, 0.085), m_visor, bevel=0.01)
    add_cyl("EarL", (px - 0.34, py, 2.18), 0.11, 0.08, m_copper, rot=(0, math.radians(90), 0))
    add_cyl("EarR", (px + 0.34, py, 2.18), 0.11, 0.08, m_copper, rot=(0, math.radians(90), 0))
    add_box("FinL", (px - 0.36, py + 0.02, 2.38), (0.03, 0.10, 0.34), m_copper, rot=(math.radians(-15), 0, 0))
    add_box("FinR", (px + 0.36, py + 0.02, 2.38), (0.03, 0.10, 0.34), m_copper, rot=(math.radians(-15), 0, 0))

    for side, sx in [("L", -2.55), ("R", 2.55)]:
        add_box(f"Rack_{side}", (sx, 5.45, 1.18), (0.95, 0.78, 2.36), m_panel, bevel=0.025)
        add_box(f"RackStrip_{side}", (sx, 5.04, 1.95), (0.62, 0.04, 0.05), m_amber_led if side == "L" else m_visor)
        add_cyl(f"SpecBase_{side}", (sx * 0.76, 3.25, 0.45), 0.34, 0.90, m_rib)
        add_cyl(f"SpecRing_{side}", (sx * 0.76, 3.25, 0.92), 0.36, 0.05, m_copper)
        add_sphere(f"SpecOrb_{side}", (sx * 0.76, 3.25, 1.24), 0.24, m_titanium if side == "L" else m_copper)

    add_area_light("StageFront", (0.0, -0.5, 2.4), (0.0, 4.15, 1.65), 185, (0.96, 0.98, 1.0), 3.6, 2.2)
    add_area_light("StageTop", (0.0, 3.6, 3.7), (0.0, 4.15, 1.4), 160, (0.98, 0.96, 0.94), 3.0, 2.2)
    add_area_light("StageBackL", (-2.6, 6.4, 2.4), (0.0, 4.15, 1.7), 90, (1.0, 0.85, 0.72), 2.0, 1.6)
    add_area_light("StageBackR", (2.6, 6.4, 2.4), (0.0, 4.15, 1.7), 90, (0.72, 0.92, 1.0), 2.0, 1.6)

    cam, vfov = make_camera((0.0, -0.85, 1.68), (0.0, 4.15, 1.52), lens=32.0)
    return render_set_maps("neon-atelier", cam, vfov)


if __name__ == "__main__":
    manifest = {"sets": []}
    defs = [
        ("winter-chalet", "Nordic Winter Chalet", "Factory Xmas A-frame cabin, river-stone hearth & fairy-lit pine tree", "xmas", build_winter_chalet),
        ("brutalist-gallery", "Brutalist Gallery", "Board-formed concrete colonnade, mirror reflection pool & gold sculpture", "moonlit", build_brutalist_gallery),
        ("noir-office", "1948 Noir Office", "Mahogany detective desk, Venetian blinds, walnut bookcase & parquet", "noir", build_noir_office),
        ("neon-atelier", "Factory Cyber Atelier", "Obsidian-and-copper Droid bust on wet poured-epoxy studio soundstage", "cyber", build_neon_atelier),
    ]
    for slug, name, desc, default_rig, fn in defs:
        meta = fn()
        manifest["sets"].append({
            "id": slug,
            "name": name,
            "description": desc,
            "defaultRig": default_rig,
            "files": {
                "color": "color.jpg",
                "depth": "depth.png",
                "normals": "normals.png",
                "roughness": "roughness.png"
            },
            **meta
        })
    with open(os.path.join(OUT_ROOT, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=2)
    print("ALL 4 REFINED ORIGINAL SETS RENDERED SUCCESSFULLY!")
