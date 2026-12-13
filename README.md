# LuminaStage

**Photorealistic 3D Cinema Relighting & Virtual Camera Stage in WebGL2** — true **2-Layer LDI (Layered Depth Image) 3D reconstruction**, real-time ray-traced studio lighting, optical gobo projection, per-pixel PBR reflections, 3D depth-tested cinema dust motes, golden-angle Bokeh DoF, Steadicam 3D parallax sway, film print LUTs, keyframe dolly direction, and **direct Google Gemini Nano Banana 3** 3D set generation (*zero `fal.ai` dependencies*).

<p align="center">
  <img src="docs/media/demo-preview.gif" alt="LuminaStage Photorealistic 3D WebGL2 Cinema Relighting Reel" width="100%" />
</p>

<p align="center">
  <a href="docs/media/demo.mp4"><strong>Watch Full 720p24 Cinema Reel (MP4, 24s)</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="#quick-start">Quick Start</a>
  &nbsp;&middot;&nbsp;
  <a href="#photorealistic-3d-cinema-sets">5 Cinema Sets</a>
  &nbsp;&middot;&nbsp;
  <a href="#direct-google-gemini-nano-banana-3-integration">Gemini NB3 Pipeline</a>
  &nbsp;&middot;&nbsp;
  <a href="#rendering--2-layer-ldi-3d-pipeline">Architecture</a>
</p>

---

## What LuminaStage Does

Turn any single architectural film plate — paired with metric depth, camera-space normals, and PBR roughness — into a **deep, interactive 3D virtual soundstage** running live in the browser on WebGL2:

- **True 2-Layer LDI (Layered Depth Image) 3D Reconstruction (`src/setLoader.js`)**:
  - **Layer 1 (`640×360` Hero 3D Mesh)**: exact unprojection of 24-bit metric depth with a hybrid silhouette-cliff + 3D grazing-angle filter (`dot(N_face, V)`) that keeps every desk, pedestal, mirror floor, and architectural curve watertight while cleanly excising stretched rubber-sheet silhouette ramps.
  - **Layer 2 (`320×180` Background Disocclusion Fill)**: depth-dilated, dynamically relit background layer tucked behind foreground silhouettes so wide 3D dolly, crane, and Steadicam parallax swoops reveal clean relit backgrounds with zero black cracks or holes.
  - **3D Depth-Tested Atmospheric Dust Motes**: 220 floating sunlit/hearth cinema dust particles moving across real 3D room volume (`zNear .. zFar`) and properly occluded behind foreground furniture and columns.
- **Real-Time Depth-Heightfield Ray Tracing (`src/cinemaShader.js`)**:
  - Up to **6 movable 3D studio lights** with interactive `TransformControls` gizmos, physically modeled **Kelvin blackbody color temperature (`1800K–10000K`)**, or custom **cinema color gels**.
  - **5 Optical Cinema Gobos** projected mathematically through a virtual gobo gate: *Venetian Blinds*, *Window Mullions*, *Pine Canopy*, *Circular Snoot*, and *Studio Egg-Crate Grid*.
  - **Contact-hardening soft ray-traced shadows** (up to 48-step depth marches), **cosine-weighted Fibonacci hemisphere RTAO**, **multi-bounce RTGI color bleeding**, **dual-sample binary-refined glossy RT reflections**, and **volumetric light shafts**.
- **Virtual Cinema Camera & Optics Stack (`src/cinemaPost.js`)**:
  - **3D Steadicam Sway (`P`)**: gentle handheld 3D parallax breathing with 14% VFX overscan framing so wide crane and dolly moves stay edge-to-edge full frame.
  - **Prime Lenses** (`24mm`, `35mm`, `50mm`, `85mm`) with optical DoF scaling, **16-tap Vogel golden-angle Bokeh Depth-of-Field** driven by true linear metric depth in the HDR framebuffer alpha channel, and **Shift+Click / Reticle Click-to-Rack-Focus** on any 3D surface.
  - **HalfFloat Linear HDR Pipeline**: separable Gaussian HDR bloom, horizontal **anamorphic streak flare**, **5 Cinema Film LUTs** (*ACES Filmic*, *Kodak 2383*, *Teal & Orange*, *Noir Silver B&W*, *Nordic Winter*), subtle corner chromatic aberration, 35mm film grain, optical vignette, and **`2.39:1` CinemaScope letterbox**.
- **ARRI / DaVinci-Inspired Production Workflow (`src/main.js`)**:
  - **Live A/B Split Wipe (`B`)** comparing the raw original camera plate against the ray-traced relit output in real time.
  - **6-Mode G-Buffer & 3D Geometry Inspector**: *Beauty RT*, *Clay Relight*, **3D LiDAR Mesh** (world-space topological contour wireframe), *Metric Depth* (log-normalized), *Camera-Space Normals*, and *Roughness* — with raw diagnostic LUT bypass so maps display accurately.
  - **Keyframe Dolly / Crane Director**: capture camera position, target, focal length, aperture, and focus distance keyframes, play back smooth Catmull-Rom spline moves, and **record WebM video**, **PNG stills**, or **3D `.glb` meshes** straight from the browser.
- **Direct Google Gemini Nano Banana 3 Integration (`src/gemini.js`, `vite.config.js`, `scripts/generate-set.mjs`)**:
  - Calls Google's official Interactions API (`https://generativelanguage.googleapis.com/v1beta/interactions`, model `gemini-nano-banana-3`) directly — **zero `fal.ai` proxy or SDK**.
  - Supports both **text-to-3D-set** generation and **bring-your-own-photo** upload (extracts aligned rainbow metric depth + camera-space normals in parallel).

---

## Studio Interface & Live A/B Comparison

| ARRI / DaVinci-Inspired Cinema Viewport | Live A/B Split Wipe (`Original Plate` vs `Lumina RT`) |
| :---: | :---: |
| ![LuminaStage Studio Interface](docs/media/hero-chalet-ui.png) | ![Live A/B Split Wipe on Alpine Christmas Chalet](docs/media/ab-split-chalet.png) |

---

## Photorealistic 3D Cinema Sets

LuminaStage ships with **5 photorealistic deep-3D architectural cinema sets** paired with pixel-aligned `1280×720` **24-bit RGB metric depth** (`depth.png`, extracted via **Depth Anything V2 Metric-Indoor-Large** + edge-snapped disparity-space guided filtering in `scripts/extract-depth-maps.py`), **camera-ray-oriented surface normals** (`normals.png`), and **per-pixel PBR roughness** (`roughness.png`):

| **Alpine Christmas Chalet** (`Xmas Hearth`) | **Venetian Mirror Colonnade** (`Moonlit Gallery`) |
| :---: | :---: |
| ![Alpine Christmas Chalet CinemaScope](docs/media/hero-chalet-cinema.png) | ![Venetian Mirror Colonnade Reflections & Bokeh](docs/media/venetian-palazzo.png) |
| Timber-and-stone mountain lodge, glowing hearth fire, snowy alpine twilight peaks, twinkling pine tree & herringbone oak reflections | Grand neoclassical marble colonnade, gleaming brass armillary sphere, glacial moonlit arches & black mirror reflection pool |

| **1948 Noir Detective Study** (`Noir Blinds` Gobo) | **Factory Cyber Atelier** (`Cyber Neon`) |
| :---: | :---: |
| ![1948 Noir Detective Study Venetian Blinds Gobo](docs/media/noir-detective.png) | ![Factory Cyber Atelier Droid Bust](docs/media/cyber-atelier.png) |
| Mahogany detective desk, emerald banker's lamp, walnut bookshelves, typewriter & live sweeping Venetian blind moonlight shadows | Chrome-and-carbon sculpted Droid bust on a rotary steel pedestal with optical bench, wet epoxy reflections & anamorphic neon flare |

<p align="center">
  <img src="docs/media/kyoto-pavilion.png" alt="Kyoto Cedar Pavilion Golden Hour 3D Stage" width="76%" />
</p>
<p align="center">
  <strong>Kyoto Cedar Pavilion</strong> (<code>Golden Hour</code>) — Open-air hinoki veranda, wet cedar deck, ceramic teapot &amp; shoji frame looking across crimson autumn maples, glowing mossy stone lantern &amp; koi pond stepping stones
</p>

---

## True 3D LiDAR Mesh & Real-Time G-Buffer Breakdown

Inspect the live 3D reconstructed geometry and every intermediate physical buffer from the top bar (`Beauty` · `Clay` · `Mesh` · `Depth` · `Norm` · `Rough`):

<p align="center">
  <img src="docs/media/gbuffer-grid.png" alt="2x2 Pipeline Breakdown: 3D LiDAR Mesh Wireframe, 24-bit Metric Depth, Camera-Space Normals, and Clay Ray-Traced Relight" width="100%" />
</p>

*Top-left: **3D LiDAR Mesh** (world-space topological contour wireframe proving real sculpted 3D depth) · Top-right: **24-bit Metric Depth** (`FloatType` GPU G-buffer) · Bottom-left: **Camera-Space Surface Normals** · Bottom-right: **Clay Ray-Traced Relight** (shadows, RTAO, RTGI & gobos isolated).*

---

## Rendering & 2-Layer LDI 3D Pipeline

```mermaid
flowchart LR
  A["Film Plate + Depth Anything V2 / Gemini NB3<br/>(Color, 24-bit Depth, Normals, Roughness)"] --> B["setLoader.js (2-Layer LDI)<br/>L1 640x360 Hero Mesh + L2 Disocclusion Fill<br/>+ Float32 Metric Depth G-Buffer"]
  B --> C["cinemaShader.js (WebGL2)<br/>GGX PBR + Gobos + Soft RT Shadows<br/>RTAO/RTGI + Glossy Refl + Volumetrics<br/>+ 3D Dust Motes + LiDAR Mesh View"]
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

Open **http://localhost:5190/stage.html** in your browser for the cinema stage. All 5 photorealistic 3D cinema sets load locally with zero external API keys required. The Studio hub lives at **http://localhost:5190/**.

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
4. LuminaStage generates/loads the neutral plate, extracts aligned **rainbow metric depth** and **camera-space normals** in parallel, saves the set under `public/sets/<slug>/`, updates `public/sets/manifest.json`, and mounts it live as a 2-Layer LDI 3D stage.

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
| **`1` – `5`** | Switch between all 5 photorealistic cinema sets |
| **`P`** | Toggle **3D Sway** (subtle Steadicam 3D parallax breathing) |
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
├── index.html                  # Studio hub entry (React + TypeScript)
├── stage.html                  # Cinema Studio viewport, inspector, camera dock & Gemini modal
├── vite.config.js              # Local Gemini v1beta/interactions proxy & /api/save-set writer
├── src/
│   ├── main.js                 # Three.js 2-Layer LDI orchestrator, 3D dust motes, Steadicam sway, gizmos, export
│   ├── cinemaShader.js         # WebGL2 RT shadows, gobos, Cook-Torrance GGX, RTAO/RTGI, reflections, 3D Mesh view
│   ├── cinemaPost.js           # HalfFloat HDR optical Bokeh DoF, bloom, anamorphic flare, 5 film LUTs, raw pass bypass
│   ├── setLoader.js            # 2-Layer LDI builder (grazing-angle L1 + dilated L2 fill), depth decoder & GLB export
│   ├── rigs.js                 # 6 curated lighting rigs, Kelvin blackbody physics, gobos, primes, LUTs
│   ├── gemini.js               # Direct Google Gemini Nano Banana 3 browser client (zero fal.ai)
│   └── style.css               # Carbon/amber ARRI-inspired floating studio UI theme
├── public/sets/                # 5 photorealistic deep-3D sets (color + 24-bit depth + normals + roughness)
├── scripts/
│   ├── extract-depth-maps.py   # Depth Anything V2 Metric-Indoor-Large + disparity guided filter + normals/roughness
│   ├── generate-set.mjs        # Standalone direct Gemini Nano Banana 3 CLI generator
│   ├── verify-stage.mjs        # Automated headless Chrome WebGL2 zero-error verification harness
│   └── record-reel.mjs         # Deterministic 720p24 showreel & G-buffer media capture pipeline
└── docs/media/                 # Showcase 720p24 MP4 reel, preview GIF & rendered stills
```

---

## License

Released under the [MIT License](LICENSE).
