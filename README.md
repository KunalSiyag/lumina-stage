# LuminaStage Sprite Studio

**A characters-first 2D sprite studio plus the original WebGL2 cinema stage, in one static web app.**
Design or upload a character, slice and align animation strips in your browser, preview, repair single
frames, convert to pixel art, and export game-ready files — PNG sheet + JSON, ZIP frames, GIF, APNG,
TexturePacker/Aseprite metadata, Godot 4 `SpriteFrames`/`TileSet` resources, and Tiled `.tsj`.
Six sprite experiments ship beside the generator, and every non-generation flow runs **keyless** on the
bundled original sample library.

<p align="center">
  <img src="docs/media/studio-overview.png" alt="LuminaStage Sprite Studio hub" width="88%" />
</p>

<p align="center">
  <a href="docs/media/studio-demo.mp4"><strong>Watch the studio tour (MP4, 1280×720, 37 s)</strong></a>
</p>

<p align="center">
  <img src="docs/media/studio-demo.gif" alt="LuminaStage Sprite Studio demo tour: hub, sample library, sprite generator, relight, arena, tile forge, parallax, turnaround, photo, cinema stage" width="86%" />
</p>

---

## What's inside

| Tool | Where | What it does |
| :--- | :--- | :--- |
| **Sprite Generator** | `/#/sprites` | Anchor a character (sample, upload, or generate) → build 4–8 frame strips → content-aware slicing → strip-wide alignment with a shared baseline → fps-true preview → masked single-frame repair → pixel-art pass → export |
| **Project Library** | `/#/library` | Saved projects with thumbnails, persisted in IndexedDB in your browser |
| **Sample Library** | `/#/samples` | Ten original bundled assets; every flow works without an API key |
| **Relightable Sprites** | `/#/relight` | Three.js preview of any library sprite under movable colored lights, with a real normal map |
| **Playtest Arena** | `/#/arena` | Keyboard physics playground (run, jump, platforms, camera follow) that imports any project from your library |
| **Tileset Forge** | `/#/tiles` | Seamless material → local autotile composition (16-tile corner and 47-tile blob layouts) → grid painter → Godot `TileSet` + Tiled exports |
| **Parallax Diorama** | `/#/parallax` | Depth-band layer split (the five stage scenes plus a meadow sample) with a WebGL2 multi-plane viewer and pointer parallax |
| **Turnaround** | `/#/turnaround` | Eight-direction viewer and sheet export; optionally one priced generation call |
| **Photo to Sprite** | `/#/photo` | Upload a photo, automatic cutout, locally built idle-bob and walk cycles, sprite-sheet export |
| **Cinema Stage** | `/stage.html` | The original photorealistic WebGL2 relighting stage, unchanged (separate page) |

The hub lives at `/`; the cinema stage lives at `/stage.html`. The hub uses hash routes
(`/#/sprites`, `/#/arena`, …), so it works on any static host and below any subpath without server
rewrites.

### Sprite Generator

| Aligned preview | Playtest Arena | Tileset Forge painter | Parallax Diorama |
| :---: | :---: | :---: | :---: |
| ![Sprite Generator aligned preview](docs/media/studio-sprite-preview.png) | ![Playtest Arena](docs/media/studio-arena.png) | ![Tileset Forge painter](docs/media/studio-tiles.png) | ![Parallax Diorama](docs/media/studio-parallax.png) |

The heavy pixel work (alpha masks, connected-component slicing, alignment, normal maps, depth-band
splits, pixelization) runs in pure functions on RGBA buffers inside Web Workers, so the UI stays
responsive and every step is unit-tested.

### Cinema Stage

`/stage.html` is the original LuminaStage: a single architectural film plate plus metric depth,
camera-space normals, and PBR roughness becomes a deep, interactive 3D soundstage in WebGL2 —
2-layer LDI reconstruction, ray-traced studio lights with Kelvin/gel color, projected gobos,
soft shadows, RTAO/RTGI, glossy reflections, 3D dust motes, golden-angle bokeh DoF, five film LUTs,
a keyframe dolly director, and a direct Gemini Nano Banana 3 set-generation modal.

| Studio viewport | Live A/B split wipe | G-buffer inspector | Alpine Christmas Chalet |
| :---: | :---: | :---: | :---: |
| ![LuminaStage Studio Interface](docs/media/hero-chalet-ui.png) | ![Live A/B Split Wipe](docs/media/ab-split-chalet.png) | ![G-Buffer Grid](docs/media/gbuffer-grid.png) | ![Alpine Chalet](docs/media/hero-chalet-cinema.png) |

Five photorealistic sets ship in `public/sets/` and load locally with no key:
[Venetian Mirror Colonnade](docs/media/venetian-palazzo.png),
[1948 Noir Detective Study](docs/media/noir-detective.png),
[Factory Cyber Atelier](docs/media/cyber-atelier.png), and
[Kyoto Cedar Pavilion](docs/media/kyoto-pavilion.png).

---

## Quick Start

### Prerequisites

- **Node.js 22+**
- A WebGL2-capable browser with hardware acceleration enabled

### Install & run locally

```bash
git clone https://github.com/KunalSiyag/lumina-stage.git
cd lumina-stage
npm install
npm run dev
```

`npm run dev` serves the app on **http://localhost:5190/**:

- **Studio hub** — `http://localhost:5190/`
- **Cinema stage** — `http://localhost:5190/stage.html`

Everything except live generation works **without an API key**: load the Fox Mechanic sample, slice
and align strips, run the arena, forge tilesets, split parallax layers, and export every format. See
[Bring your own key](#bring-your-own-key-byok) for what a key adds.

## Build & Preview

```bash
npm run build
npm run preview
```

`npm run build` emits the production bundle to `dist/` with both entry points
(`dist/index.html` and `dist/stage.html`) and all assets referenced with relative URLs.
`npm run preview` serves that bundle on **http://localhost:5190/** exactly as a static host would —
this is the configuration GitHub Pages deploys. The build needs no API keys and no backend.

## Validation

Each of these commands runs from the repository root after `npm install` and exits 0 on a healthy
checkout:

```bash
npm run typecheck
npm run lint
npm run test
node scripts/verify-stage.mjs
```

- `npm run typecheck` — strict TypeScript (`tsc --noEmit`) over the whole hub, with no errors.
- `npm run lint` — ESLint over the repository, with no findings.
- `npm run test` — the full Vitest suite: pipeline and export-writer units, store, wizard flows,
  and the Pages workflow contract, all passing.
- `node scripts/verify-stage.mjs` — the cinema-stage regression gate: it exits 0, prints
  `ERRORS: []`, reports WebGL2 plus the five shipped set ids in `GL_INFO`, and leaves seven named
  screenshots under `/tmp/lumina-verify-v2/`. It starts its own server on port 5193 and Chrome on
  9333, so keep those ports free while it runs (it takes a few seconds to about half a minute).

Export writers are additionally verified by a headless Godot 4.7 import gate under `tests/godot/`;
the browser-downloaded sprite bundles and tilesets import cleanly into a real project.

## Bring your own key (BYOK)

All generation is **bring-your-own-key** and runs **zero-cost until you paste one**:

- Paste your Google Gemini API key in the hub's key panel (or the stage's modal). It is stored only
  in your browser's `localStorage`, is masked while typing, and is sent only to Google's
  `generativelanguage.googleapis.com` endpoint as the `x-goog-api-key` header.
- On a static host — GitHub Pages, or `npm run preview` locally — the app calls Google **directly
  from your browser**. There is no server-side proxy in production: the built app never requests
  `/api/*`, so your key never touches any server but Google's.
- The local dev server optionally reads `GEMINI_API_KEY` from a git-ignored `.env.local` and offers
  a dev-only proxy; production builds never use it.
- Generation calls are made one at a time, never retried automatically, time out after 300 s, and
  every call that reaches the network is logged in a visible cost ledger.
- The current Gemini free tier has no paid image-model quota: without paid access a generation
  returns the real quota error and the app shows it honestly — no fabricated images, no sample
  quietly relabeled as generated output.

Live generation commands (excluded from the validated command set above — they call Google's paid
API with your key and need paid-tier access to succeed):

```bash
# Standalone 3D set generator for the cinema stage (requires GEMINI_API_KEY)
GEMINI_API_KEY="AIza..." npm run generate -- \
  --name "Kyoto Rainy Tea House" \
  --prompt "Cedar-and-stone Kyoto tea house interior overlooking a misty bamboo courtyard" \
  --rig golden
```

Inside the app, the same calls are available through the Sprite Generator's anchor/strip/repair
steps, the Turnaround generator, the Tile Forge material call, Relight's normal-map call, and the
stage's `+ AI Set` modal.

## Deployment — GitHub Pages

The repository deploys itself: `.github/workflows/pages.yml` triggers on every push to `main` (and
manual dispatch), installs from the lockfile with `npm ci`, runs the production build, and publishes
`dist/` through the official GitHub Pages actions. The workflow carries no secrets.

The live site is served at **https://kunalsiyag.github.io/lumina-stage/** — the hub at that URL and
the cinema stage at **https://kunalsiyag.github.io/lumina-stage/stage.html**. Because the build uses
relative asset URLs and hash routes, it works unchanged under the `/lumina-stage/` subpath, and
`dist/` can be dropped onto any static host.

## Project structure

```text
lumina-stage/
├── index.html                  # Studio hub entry (React 19 + strict TypeScript SPA)
├── stage.html                  # Cinema stage entry (plain JS, unchanged)
├── vite.config.js              # Multi-page build; dev-only Gemini + save-set middleware
├── src/
│   ├── main.js                 # Stage: 2-layer LDI orchestrator, gizmos, exports (read-only)
│   ├── cinemaShader.js         # Stage: WebGL2 RT shadows, gobos, RTAO/RTGI, reflections
│   ├── cinemaPost.js           # Stage: HDR bokeh DoF, bloom, film LUTs
│   ├── setLoader.js            # Stage: LDI builder, depth decoder, GLB export
│   ├── rigs.js                 # Stage: six curated lighting rigs
│   ├── gemini.js               # Stage: direct Gemini NB3 browser client
│   ├── style.css               # Stage: carbon/amber UI theme
│   ├── shared/                 # Hub-shared modules: Gemini client, RGBA/image utils,
│   │                           #   pipeline (alpha, slice, align, normals, depth, pixelize, …),
│   │                           #   export writers (sheet, PNG, GIF, APNG, ZIP, Godot, Tiled),
│   │                           #   IndexedDB store (idb)
│   └── studio/                 # Hub app: hash router, pages, sprite wizard, components,
│                               #   theme tokens, read-only automation surface
├── public/
│   ├── sets/                   # Five cinema stage sets (color + 24-bit depth + normals + roughness)
│   └── demo/                   # Original sample library (manifest + ten assets, all local)
├── tests/                      # Vitest units + fixtures + the Godot headless import gate
├── scripts/
│   ├── verify-stage.mjs        # Stage regression gate (headless Chrome + WebGL2)
│   ├── generate-set.mjs        # Standalone Gemini NB3 set generator (BYOK)
│   └── build-*-fixtures.mjs    # Synthetic fixture builders for the test suite
├── docs/media/                 # Screenshots, demo GIF and MP4
└── .github/workflows/pages.yml # Pages deploy workflow
```

## Sample library

`public/demo/` holds ten original assets generated for this project — no third-party or stock art.
One character (the Fox Mechanic) covers the full workflow: a 702×768 anchor, uneven 4-frame idle and
walk strips that must be sliced by alpha components, an 8-view turnaround sheet, and a painted
normal map. A seamless mossy cobblestone tile feeds the forge, a solid-background knight photo feeds
Photo to Sprite, a painted mushroom feeds the pixel pass, and a meadow scene with a gray8 depth map
feeds the parallax viewer. `public/demo/manifest.json` lists every asset with its consumers and
provenance.

## Stage controls & shortcuts

| Input / Shortcut | Action |
| :--- | :--- |
| **Left Drag / Right Drag / Scroll** | Orbit, pan, and dolly the virtual cinema camera |
| **`W A S D` + `Q E`** | Camera trucking and vertical pedestal crane |
| **Click Light / Drag Gizmo** | Select and move any studio light in 3D |
| **`Shift + Click`** | Rack focus — sample metric depth at the cursor and glide the bokeh plane |
| **`1` – `5`** | Switch between the five sets |
| **`P` / `B` / `C` / `G` / `H` / `R`** | Sway, A/B split wipe, CinemaScope, gizmos, clean view, reset camera |
| **`Space`** | Play / pause the keyframe dolly spline |

## License

Released under the [MIT License](LICENSE).
