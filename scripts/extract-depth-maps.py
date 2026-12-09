import json
import math
import os
import sys
import numpy as np
from PIL import Image
from scipy import ndimage
import torch
from transformers import AutoImageProcessor, AutoModelForDepthEstimation

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SETS_DIR = os.path.join(ROOT, "public", "sets")
os.makedirs(SETS_DIR, exist_ok=True)

SRC_SETS = [
    {
        "id": "alpine-chalet",
        "name": "Alpine Christmas Chalet",
        "shortName": "Alpine Chalet",
        "description": "Grand Nordic timber-and-stone Christmas chalet, hearth fire, Douglas fir & alpine peaks",
        "defaultRig": "xmas",
        "fov": 46.0,
        "zClamp": (1.80, 11.5),
        "floorGloss": 0.16,
    },
    {
        "id": "venetian-palazzo",
        "name": "Venetian Mirror Colonnade",
        "shortName": "Mirror Hall",
        "description": "Fluted travertine columns, mirror-still black granite pool & brass armillary monument",
        "defaultRig": "moonlit",
        "fov": 46.0,
        "zClamp": (1.85, 13.0),
        "floorGloss": 0.06,
    },
    {
        "id": "noir-detective",
        "name": "1948 Noir Detective Study",
        "shortName": "Noir Study",
        "description": "Mahogany desk, emerald banker's lamp, trench coat, Venetian blinds & rainy 1940s skyline",
        "defaultRig": "noir",
        "fov": 44.0,
        "zClamp": (1.75, 9.5),
        "floorGloss": 0.18,
    },
    {
        "id": "cyber-foundry",
        "name": "Factory Cyber Atelier",
        "shortName": "Cyber Atelier",
        "description": "Obsidian, titanium & copper Droid bust, optical bench & mirror-smooth epoxy lab floor",
        "defaultRig": "cyber",
        "fov": 45.0,
        "zClamp": (1.75, 11.5),
        "floorGloss": 0.08,
    },
    {
        "id": "kyoto-pavilion",
        "name": "Kyoto Cedar Pavilion",
        "shortName": "Kyoto Pavilion",
        "description": "Hinoki pillars, black-lacquer tea table, rain-wet basalt veranda, koi pond & maple garden",
        "defaultRig": "golden",
        "fov": 46.0,
        "zClamp": (1.80, 12.0),
        "floorGloss": 0.10,
    },
]

# Fast edge-preserving Guided Filter (He et al. 2010) to snap depth edges to exact RGB silhouettes
def guided_filter(guide, src, radius=6, eps=1e-3):
    def box(img, r):
        return ndimage.uniform_filter(img, size=2 * r + 1, mode="nearest")
    mean_I = box(guide, radius)
    mean_p = box(src, radius)
    mean_Ip = box(guide * src, radius)
    cov_Ip = mean_Ip - mean_I * mean_p
    mean_II = box(guide * guide, radius)
    var_I = mean_II - mean_I * mean_I
    a = cov_Ip / (var_I + eps)
    b = mean_p - a * mean_I
    mean_a = box(a, radius)
    mean_b = box(b, radius)
    return mean_a * guide + mean_b

def compute_discontinuity_aware_normals(z, rgb_gray, fov_deg):
    h, w = z.shape
    focal = (h * 0.5) / math.tan(math.radians(fov_deg * 0.5))
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    cx, cy = w * 0.5, h * 0.5

    # Edge-preserving pre-smooth in inverse-depth space removes micro-noise on flat floors & walls
    disp_n = guided_filter(rgb_gray, 1.0 / np.clip(z, 0.3, 100.0), radius=7, eps=8e-4)
    z_smooth = 1.0 / np.clip(disp_n, 1e-3, 4.0)

    # Unproject 3D camera-space positions
    X = (xs - cx) * z_smooth / focal
    Y = -(ys - cy) * z_smooth / focal
    Z = -z_smooth

    # One-sided min-gradient differences prevent dark halo artifacts across foreground silhouettes
    z_l = np.pad(z[:, :-1], ((0, 0), (1, 0)), mode="edge")
    z_r = np.pad(z[:, 1:], ((0, 0), (0, 1)), mode="edge")
    z_u = np.pad(z[:-1, :], ((1, 0), (0, 0)), mode="edge")
    z_d = np.pad(z[1:, :], ((0, 1), (0, 0)), mode="edge")

    def shift_x(arr, s):
        if s > 0:
            return np.pad(arr[:, s:], ((0, 0), (0, s)), mode="edge")
        return np.pad(arr[:, :s], ((0, 0), (-s, 0)), mode="edge")

    def shift_y(arr, s):
        if s > 0:
            return np.pad(arr[s:, :], ((0, s), (0, 0)), mode="edge")
        return np.pad(arr[:s, :], ((-s, 0), (0, 0)), mode="edge")

    use_r = np.abs(z_r - z) <= np.abs(z - z_l)
    use_d = np.abs(z_d - z) <= np.abs(z - z_u)

    dXx = np.where(use_r, shift_x(X, 1) - X, X - shift_x(X, -1))
    dYx = np.where(use_r, shift_x(Y, 1) - Y, Y - shift_x(Y, -1))
    dZx = np.where(use_r, shift_x(Z, 1) - Z, Z - shift_x(Z, -1))

    # Upward tangent (+y in world is -row in image)
    dXy = np.where(use_d, X - shift_y(X, 1), shift_y(X, -1) - X)
    dYy = np.where(use_d, Y - shift_y(Y, 1), shift_y(Y, -1) - Y)
    dZy = np.where(use_d, Z - shift_y(Z, 1), shift_y(Z, -1) - Z)

    nx = dYx * dZy - dZx * dYy
    ny = dZx * dXy - dXx * dZy
    nz = dXx * dYy - dYx * dXy

    norm = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-8
    nx /= norm
    ny /= norm
    nz /= norm

    # Ensure normals face the camera ray V = normalize(-P), NOT just nz > 0!
    # This mathematically guarantees horizontal floors stay upward (+Y green) and ceilings stay downward (-Y purple).
    dot_v = -(nx * X + ny * Y + nz * Z)
    flip = dot_v < 0
    nx = np.where(flip, -nx, nx)
    ny = np.where(flip, -ny, ny)
    nz = np.where(flip, -nz, nz)

    # Edge-preserving guided smoothing on normal components (keeps corners crisp, smooths flat planes)
    nx = guided_filter(rgb_gray, nx, radius=6, eps=0.006)
    ny = guided_filter(rgb_gray, ny, radius=6, eps=0.006)
    nz = guided_filter(rgb_gray, nz, radius=6, eps=0.006)
    norm2 = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-8
    nx /= norm2
    ny /= norm2
    nz /= norm2

    # Blend subtle high-frequency RGB micro-bump so brick/stone/wood/metal catches crisp grazing speculars
    gx = ndimage.sobel(rgb_gray, axis=1)
    gy = -ndimage.sobel(rgb_gray, axis=0)
    micro = 0.045
    nx = nx - gx * micro
    ny = ny - gy * micro
    norm3 = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-8
    nx /= norm3
    ny /= norm3
    nz /= norm3

    return np.stack([nx, ny, nz], axis=-1)

def estimate_pbr_roughness(rgb_f, normals, z, floor_gloss=0.14):
    h, w, _ = rgb_f.shape
    ny = normals[..., 1]
    lum = 0.2126 * rgb_f[..., 0] + 0.7152 * rgb_f[..., 1] + 0.0722 * rgb_f[..., 2]
    sat = np.max(rgb_f, axis=-1) - np.min(rgb_f, axis=-1)

    # Local texture variance (smooth marble/water/lacquer/metal has lower micro-variance than stone/fur/foliage)
    mean_l = ndimage.uniform_filter(lum, size=7)
    var_l = np.clip(ndimage.uniform_filter((lum - mean_l) ** 2, size=7), 0.0, 1.0)
    smoothness_cue = np.exp(-var_l * 180.0)

    # Base architectural wall/prop roughness ~ 0.62
    rough = np.full((h, w), 0.62, dtype=np.float32)

    # Upward surfaces (floors, pools, tabletops, verandas) in lower 62% of frame -> glossy/reflective!
    y_norm = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, None]
    floor_mask = np.clip((ny - 0.58) / 0.25, 0.0, 1.0) * np.clip((y_norm - 0.36) / 0.16, 0.0, 1.0)
    floor_r = floor_gloss + (1.0 - smoothness_cue) * 0.22
    rough = rough * (1.0 - floor_mask) + floor_r * floor_mask

    # Specular metallic/glass highlights on non-floor objects (brass armillary, copper droid, glass, brass lamps)
    spec_cue = np.clip((lum - 0.55) / 0.35, 0.0, 1.0) * smoothness_cue
    rough = np.minimum(rough, 0.55 - 0.36 * spec_cue)

    # Dark sleek surfaces with low variance (obsidian, dark lacquer, black basalt) -> satin-gloss
    dark_sleek = np.clip((0.35 - lum) / 0.30, 0.0, 1.0) * smoothness_cue * np.clip((0.25 - sat) / 0.25, 0.0, 1.0)
    rough = rough - 0.22 * dark_sleek

    # Ceilings & downward surfaces -> matte
    ceil_mask = np.clip((-ny - 0.45) / 0.35, 0.0, 1.0)
    rough = rough * (1.0 - ceil_mask) + 0.85 * ceil_mask

    rough = ndimage.gaussian_filter(np.clip(rough, 0.05, 0.94), sigma=1.2)
    return rough

def main():
    model_id = "depth-anything/Depth-Anything-V2-Metric-Indoor-Large-hf"
    print(f"Loading {model_id}...", flush=True)
    processor = AutoImageProcessor.from_pretrained(model_id)
    model = AutoModelForDepthEstimation.from_pretrained(model_id)
    model.eval()
    torch.set_num_threads(min(12, os.cpu_count() or 8))

    manifest_sets = []
    for cfg in SRC_SETS:
        sid = cfg["id"]
        print(f"\n=== Processing {sid} ({cfg['name']}) ===", flush=True)
        src_path = os.path.join(SETS_DIR, sid, "color.jpg")
        img = Image.open(src_path).convert("RGB")
        # Standardize cleanly to crisp 1280x720 (exact 16:9 HD cinema resolution)
        if img.size != (1280, 720):
            img = img.resize((1280, 720), Image.Resampling.LANCZOS)
        w, h = img.size
        rgb_np = np.asarray(img, dtype=np.float32) / 255.0
        rgb_gray = (0.299 * rgb_np[..., 0] + 0.587 * rgb_np[..., 1] + 0.114 * rgb_np[..., 2]).astype(np.float32)

        inputs = processor(images=img, return_tensors="pt")
        with torch.no_grad():
            outputs = model(**inputs)
            pred = outputs.predicted_depth

        # Interpolate predicted metric depth to 1280x720
        depth_t = torch.nn.functional.interpolate(
            pred.unsqueeze(1), size=(h, w), mode="bicubic", align_corners=False
        ).squeeze().cpu().numpy().astype(np.float32)

        # Robust percentile calibration + strong 3D depth expansion for dramatic, physically grounded parallax
        p01, p50, p99 = np.percentile(depth_t, [1.0, 50.0, 99.0])
        print(f"  Raw metric depth percentiles (m): p01={p01:.2f}, p50={p50:.2f}, p99={p99:.2f}", flush=True)

        # Razor-sharp radius=2 guided filter snaps silhouettes to RGB edges WITHOUT creating wide ramps!
        z_safe = np.clip(depth_t, max(0.35, p01 * 0.7), p99 * 1.45)
        disp = 1.0 / z_safe
        disp_ref = guided_filter(rgb_gray, disp, radius=2, eps=5e-5)
        z_ref = 1.0 / np.clip(disp_ref, 1.0 / (p99 * 1.6), 1.0 / 0.35)

        # Remap gently into clean target architectural range so foreground is punchy (~1.2m) and deep bg stretches out
        z_lo_target, z_hi_target = cfg["zClamp"]
        # Use smooth log-depth calibration preserving relative metric ratios
        z_p01, z_p99 = np.percentile(z_ref, [0.5, 99.5])
        log_z = np.log(np.clip(z_ref, z_p01 * 0.85, z_p99 * 1.15))
        u = (log_z - math.log(z_p01)) / max(1e-4, math.log(z_p99) - math.log(z_p01))
        u = np.clip(u, 0.0, 1.0)
        z_final = np.exp(math.log(z_lo_target) + u * (math.log(z_hi_target) - math.log(z_lo_target))).astype(np.float32)

        z_min = float(z_final.min())
        z_max = float(z_final.max())
        print(f"  Calibrated 3D depth range: {z_min:.3f}m .. {z_max:.3f}m (median {np.median(z_final):.2f}m)", flush=True)

        # Compute discontinuity-aware camera-space normals & PBR roughness
        normals = compute_discontinuity_aware_normals(z_final, rgb_gray, cfg["fov"])
        rough = estimate_pbr_roughness(rgb_np, normals, z_final, cfg["floorGloss"])

        out_dir = os.path.join(SETS_DIR, sid)
        os.makedirs(out_dir, exist_ok=True)

        # Preserve existing color.jpg unless resizing/importing a new source plate
        dst_color = os.path.join(out_dir, "color.jpg")
        if os.path.abspath(src_path) != os.path.abspath(dst_color) or img.size != (1280, 720):
            img.save(dst_color, quality=94, subsampling=0)

        # Save exact 24-bit RGB metric depth.png
        q = np.clip(np.round((z_final - z_min) / max(1e-5, z_max - z_min) * 16777215.0), 0, 16777215).astype(np.uint32)
        d_rgb = np.stack([(q >> 16) & 255, (q >> 8) & 255, q & 255], axis=-1).astype(np.uint8)
        Image.fromarray(d_rgb, mode="RGB").save(os.path.join(out_dir, "depth.png"), compress_level=6)

        # Save camera-space normals.png
        n_rgb = np.clip(np.round((normals * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
        Image.fromarray(n_rgb, mode="RGB").save(os.path.join(out_dir, "normals.png"), compress_level=6)

        # Save per-pixel PBR roughness.png
        r_u8 = np.clip(np.round(rough * 255.0), 0, 255).astype(np.uint8)
        Image.fromarray(r_u8, mode="L").save(os.path.join(out_dir, "roughness.png"), compress_level=6)



        manifest_sets.append({
            "id": sid,
            "name": cfg["name"],
            "shortName": cfg["shortName"],
            "description": cfg["description"],
            "defaultRig": cfg["defaultRig"],
            "depthMode": "rgb24",
            "files": {
                "color": "color.jpg",
                "depth": "depth.png",
                "normals": "normals.png",
                "roughness": "roughness.png",
            },
            "zMin": round(z_min, 4),
            "zMax": round(z_max, 4),
            "fov": cfg["fov"],
            "width": w,
            "height": h,
        })

    manifest_path = os.path.join(SETS_DIR, "manifest.json")
    with open(manifest_path, "w") as f:
        json.dump({"sets": manifest_sets}, f, indent=2)
        f.write("\n")
    print(f"\nWrote {len(manifest_sets)} photorealistic sets -> {manifest_path}", flush=True)

if __name__ == "__main__":
    main()
