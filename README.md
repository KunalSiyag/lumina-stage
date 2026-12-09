# LuminaStage

**Virtual Cinema Relighting & Camera Stage in WebGL2** — real-time ray-traced studio lighting, optical gobo projection, per-pixel PBR reflections, golden-angle Bokeh DoF, film print LUTs, keyframe dolly camera direction, and **direct Google Gemini Nano Banana 3** 3D set generation (*zero `fal.ai` dependencies*).

<p align="center">
  <img src="docs/media/demo-preview.gif" alt="LuminaStage Real-Time WebGL2 Cinema Relighting Reel" width="100%" />
</p>

<p align="center">
  <a href="docs/media/demo.mp4"><strong>Watch Full 720p30 Cinema Reel (MP4, 22s)</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="#quick-start">Quick Start</a>
  &nbsp;&middot;&nbsp;
  <a href="#original-cinema-sets">Cinema Sets</a>
  &nbsp;&middot;&nbsp;
  <a href="#direct-google-gemini-nano-banana-3-integration">Gemini NB3 Pipeline</a>
  &nbsp;&middot;&nbsp;
  <a href="#rendering--optics-pipeline">Architecture</a>
</p>

---

## What LuminaStage Does

Turn any single architectural film plate — paired with metric depth, camera-space normals, and optional PBR roughness — into a **live interactive virtual cinema soundstage** running entirely in the browser on WebGL2:

- **Real-Time Depth-Heightfield Ray Tracing (`src/cinemaShader.js`)**:
  - Up to **6 movable 3D studio lights** with interactive `TransformControls` gizmos, physically modeled **Kelvin blackbody color temperature (`1800K–10000K`)** or custom **cinema color gels**.
  - **5 Optical Cinema Gobos** projected mathematically through a virtual gobo gate: *Venetian Blinds*, *Window Mullions*, *Pine Canopy*, *Circular Snoot*, and *Studio Egg-Crate Grid*.
  - **Contact-hardening soft ray-traced shadows** (up to 48-step depth marches), **cosine-weighted Fibonacci hemisphere RTAO**, **multi-bounce RTGI color bleeding** (including emissive hearth/lamp/fairy-light bounce), **dual-sample binary-refined glossy RT reflections**, and **volumetric light shafts**.
  - **Watertight 3D stage reconstruction** (`src/setLoader.js`) with **background-snap parallax skirt protection** so orbiting the virtual camera shows zero silhouette cracks or rubber-sheet smearing.
- **Virtual Cinema Camera & Optics Stack (`src/cinemaPost.js`)**:
  - **Prime Lenses** (`24mm`, `35mm`, `50mm`, `85mm`) with optical DoF scaling, **16-tap Vogel golden-angle Bokeh Depth-of-Field** driven by true linear metric depth in the HDR framebuffer alpha channel, and **Shift+Click / Reticle Click-to-Rack-Focus** directly on any 3D surface.
  - **HalfFloat Linear HDR Pipeline**: separable Gaussian HDR bloom, horizontal **anamorphic streak flare**, **5 Cinema Film LUTs** (*ACES Filmic*, *Kodak 2383*, *Teal & Orange*, *Noir Silver B&W*, *Nordic Winter*), subtle corner chromatic aberration, 35mm film grain, optical vignette, and **`2.39:1` CinemaScope letterbox**.
- **ARRI / DaVinci-Inspired Production Workflow (`src/main.js`)**:
  - **Live A/B Split Wipe** comparing the raw original camera plate against the ray-traced relit output in real time.
  - **Real-Time G-Buffer Inspector** (*Beauty RT*, *Clay Relight*, *Metric Depth*, *Camera-Space Normals*, *Roughness*).
  - **Keyframe Dolly / Crane Director**: capture camera position, target, focal length, aperture, and focus distance keyframes, play back smooth Catmull-Rom spline moves, and **record WebM video**, **PNG stills**, or **3D `.glb` meshes** straight from the browser.
- **Direct Google Gemini Nano Banana 3 Integration (`src/gemini.js`, `vite.config.js`, `scripts/generate-set.mjs`)**:
  - Calls Google's official Interactions API (`https://generativelanguage.googleapis.com/v1beta/interactions`, model `gemini-nano-banana-3`) directly — **zero `fal.ai` proxy or SDK**.
  - Supports both **text-to-3D-set** generation and **bring-your-own-photo** upload (extracts aligned rainbow metric depth + camera-space normals in parallel).

---

## Studio Interface & Live A/B Comparison

| ARRI / DaVinci-Inspired Cinema Viewport | Live A/B Split Wipe (`Original Plate` vs `Lumina RT`) |
| :---: | :---: |
| ![LuminaStage Studio Interface](docs/media/hero-chalet-ui.png) | ![Live A/B Split Wipe on Nordic Winter Chalet](docs/media/ab-split-chalet.png) |

---

## Original Cinema Sets

LuminaStage ships with **4 original architectural cinema sets** built and rendered from scratch in **Blender 5.3 Cycles** (`scripts/render-sets.py`) with pixel-aligned `color.jpg`, **24-bit RGB exact metric depth** (`depth.png`), **camera-space surface normals** (`normals.png`), and **per-pixel PBR roughness** (`roughness.png`):

| **Nordic Winter Chalet** (`Xmas Hearth`) | **Brutalist Gallery** (`Moonlit Gallery`) |
| :---: | :---: |
| ![Nordic Winter Chalet CinemaScope](docs/media/hero-chalet-cinema.png) | ![Brutalist Gallery Reflections & Bokeh](docs/media/gallery-reflections.png) |
| Festive A-frame timber cabin, river-stone hearth, glowing fairy-lit pine tree, wrapped gifts & alpine night peaks | Board-formed concrete colonnade, black mirror reflection pool & brushed-gold/chrome torus sculpture |

| **1948 Noir Office** (`Noir Blinds` Gobo) | **Factory Cyber Atelier** (`Cyber Neon`) |
| :---: | :---: |
| ![1948 Noir Office Venetian Blinds Gobo](docs/media/noir-gobo.png) | ![Factory Cyber Atelier Droid Bust](docs/media/cyber-atelier.png) |
| Mahogany detective desk, emerald banker's lamp, walnut bookcase & animated Venetian blind shadows | Obsidian-and-copper sculpted Droid bust on a wet poured-epoxy studio soundstage with anamorphic neon flare |

---

## Real-Time G-Buffer & Ray-Tracing Breakdown

Inspect every intermediate physical buffer live from the top bar (`Beauty` · `Clay` · `Depth` · `Norm` · `Rough`):

<p align="center">
  <img src="docs/media/gbuffer-grid.png" alt="2x2 G-Buffer Pipeline Breakdown: Metric Depth, Camera-Space Normals, Clay Ray-Traced Relight, and Final Beauty RT" width="100%" />
</p>

*Top-left: 24-bit Metric Depth (`FloatType` GPU G-buffer) · Top-right: Camera-Space Surface Normals · Bottom-left: Clay Ray-Traced Relight (shadows, RTAO, RTGI & gobos isolated) · Bottom-right: Final Linear HDR Beauty RT + Kodak 2383 Grade.*

---

## Rendering & Optics Pipeline

```mermaid
flowchart LR
  A["Input Set / Gemini NB3<br/>(Color, Depth, Normals, Roughness)"] --> B["setLoader.js<br/>Watertight Mesh + Float32 Depth Tex"]
  B --> C["cinemaShader.js (WebGL2)<br/>GGX PBR + Gobos + Soft RT Shadows<br/>RTAO/RTGI + Glossy Refl + Volumetrics"]
  C -->|"HalfFloat Linear HDR RGB<br/>+ View Metric Depth in .a"| D["cinemaPost.js Pass 1<br/>16-Tap Vogel Bokeh DoF"]
  D --> E["Pass 2-3<br/>Separable HDR Bloom +<br/>Anamorphic Streak"]
  E --> F["Pass 4 Composite<br/>Film LUT + Grain + 2.39:1 + A/B Wipe"]
  F --> G["Overlay Pass<br/>3D Light TransformControls Gizmos"]
```

### Curated Cinema Lighting Rigs (`src/rigs.js`)
- **Xmas Hearth** — `2200K` golden hearth key, `9200K` Nordic window mullions rim, `3000K` dappled pine canopy sparkle, Kodak 2383 print LUT.
- **Moonlit Gallery** — `3000K` sculptural amber egg-crate key, glacial cyan rim, circular plinth snoot, Teal & Orange LUT.
- **Noir Blinds** — `6800K` moonlight through angled Venetian Blinds gobo, emerald banker's desk snoot, silver-gelatin Noir B&W LUT.
- **Cyber Neon** — magenta snoot key, electric cyan studio-grid rim, copper hair kicker, ACES Filmic + heavy horizontal anamorphic streak flare.
- **Golden Hour** — low `2700K` dappled golden sun + `7500K` twilight sky fill.
- **High-Key Studio** — balanced `5600K` / `6200K` / `4800K` commercial 3-point softbox lighting.

---

## Quick Start

### Prerequisites
- **Node.js 20+** (Node 22+ recommended)
- A WebGL2-capable browser with hardware acceleration enabled

### Install & Run Locally

```bash
git clone https://github.com/KunalSiyag/lumina-stage.git
cd lumina-stage
npm install
npm run dev
```

Open **http://localhost:5190/** in your browser. All 4 original cinema sets load locally with zero external API keys required.

### Build Production Bundle

```bash
npm run build
npm run preview
```

---

## Direct Google Gemini Nano Banana 3 Integration

LuminaStage talks **directly** to Google's Gemini Interactions API (`v1beta/interactions`, model `gemini-nano-banana-3`) — no third-party wrapper or `fal.ai` dependency.

### Option 1 — In-Browser `+ AI Set` Studio Modal
1. Start the dev server with your Google Gemini key (or paste your key directly in the modal — it stays in your browser / local Vite proxy):
   ```bash
   GEMINI_API_KEY="AIza..." npm run dev
   ```
2. Click **`+ AI Set`** in the top bar.
3. Enter an architectural prompt **or upload any photo**, and click **Generate & Load Stage**.
4. LuminaStage generates/loads the neutral plate, extracts aligned **rainbow metric depth** and **camera-space normals** in parallel, saves the set under `public/sets/<slug>/`, updates `public/sets/manifest.json`, and mounts it live on the WebGL2 stage.

### Option 2 — Standalone Node CLI

```bash
# Generate from a text prompt
GEMINI_API_KEY="AIza..." npm run generate -- \
  --name "Kyoto Rainy Tea House" \
  --prompt "Cedar-and-stone Kyoto tea house interior overlooking a misty bamboo courtyard, tatami floor, shoji screens" \
  --rig golden

# Or convert an existing photograph into a relightable 3D stage
GEMINI_API_KEY="AIza..." npm run generate -- \
  --name "My Studio Loft" \
  --image ./my-photo.jpg \
  --rig studio
```

### Option 3 — Drag & Drop Custom Maps
Drag any color plate (plus optional files named `*depth*`, `*norm*`, `*rough*`) directly onto the LuminaStage viewport to reconstruct and relight it instantaneously.

---

## Controls & Keyboard Shortcuts

| Input / Shortcut | Action |
| :--- | :--- |
| **Left Drag / Right Drag / Scroll** | Orbit, pan, and dolly virtual cinema camera |
| **`W A S D` + `Q E`** | Smooth cinema camera trucking & vertical pedestal crane |
| **Click Light Fixture / Drag Gizmo** | Select & translate any studio light in 3D space |
| **`Shift + Click`** or **`F` + Click** | **Rack Focus** — sample exact metric depth at cursor & glide optical bokeh plane |
| **`1` – `4`** | Switch between included cinema sets |
| **`B`** | Toggle interactive **A/B Split Wipe** (Original Plate vs Lumina RT) |
| **`C`** | Toggle **`2.39:1` CinemaScope** letterbox framing |
| **`G`** | Show / hide 3D studio light gizmos |
| **`H`** | Toggle **Clean Cinema View** (hide all UI chrome) |
| **`R`** | Reset camera to calibrated master framing |
| **`Space`** | Play / pause **Dolly / Crane Keyframe** camera spline |

---

## Project Structure

```text
lumina-stage/
├── index.html                  # Cinema Studio viewport, inspector, camera dock & Gemini modal
├── vite.config.js              # Local Gemini v1beta/interactions proxy & /api/save-set writer
├── src/
│   ├── main.js                 # Three.js stage orchestrator, gizmos, dolly spline, WebM/PNG/GLB export
│   ├── cinemaShader.js         # WebGL2 RT shadows, gobos, Cook-Torrance GGX, RTAO/RTGI, reflections, haze
│   ├── cinemaPost.js           # HalfFloat HDR optical Bokeh DoF, bloom, anamorphic flare, 5 film LUTs
│   ├── setLoader.js            # 24-bit RGB / rainbow / grayscale depth decoder + watertight mesh + GLB export
│   ├── rigs.js                 # 6 curated lighting rigs, Kelvin blackbody physics, gobos, primes, LUTs
│   ├── gemini.js               # Direct Google Gemini Nano Banana 3 browser client (zero fal.ai)
│   └── style.css               # Carbon/amber ARRI-inspired floating studio UI theme
├── public/sets/                # 4 original Blender Cycles sets (color + 24-bit depth + normals + roughness)
├── scripts/
│   ├── render-sets.py          # Reproducible Blender 5.x Cycles generator for all 4 original sets
│   ├── generate-set.mjs        # Standalone direct Gemini Nano Banana 3 CLI generator
│   ├── verify-stage.mjs        # Automated headless Chrome WebGL2 zero-error verification harness
│   └── record-reel.mjs         # Deterministic 720p30 showreel & G-buffer media capture pipeline
└── docs/media/                 # Showcase 720p30 MP4 reel, preview GIF & rendered stills
```

### Re-rendering the 4 Included Sets Locally (Optional)
If you have Blender 4.x/5.x installed, you can regenerate all 4 original Cycles sets (albedo, 24-bit metric depth, exact camera-space normals, and PBR roughness) with:

```bash
blender --background --python scripts/render-sets.py
```

---

## License

Released under the [MIT License](LICENSE).
