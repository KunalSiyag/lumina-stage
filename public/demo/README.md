# Demo Library (public/demo/)

Original AI-generated demo assets created for LuminaStage in December 2026. They contain no
third-party game, brand, or character IP, and they exist so every flow in the app works without
an API key (see the "sample library" flows). The character ("Fox Mechanic"), the clay knight
figurine photo, the mushroom wizard painting, the cobblestone tile, and the meadow scene were
all generated from original prompts.

Contents are listed in `manifest.json`. Do not add third-party assets here.

## Provenance

Every asset is orchestrator-generated original art (Factory session image generation tool,
December 2026), served locally from this directory. The manifest carries a machine-readable
`provenance` block (`origin`, `tool`, `created`, `thirdPartyIP: false`) so the app and the
validators can confirm the library is original local art rather than hotlinked or third-party
stock.

## Consumers

Each manifest asset lists the hub tools that use it, by route slug:

| Tool | Route | Sample assets |
|---|---|---|
| Sprite Generator | `#/sprites` | `fox-anchor`, `fox-strip-idle`, `fox-strip-walk` |
| Relightable Sprites | `#/relight` | `fox-anchor` + `fox-normal` |
| Playtest Arena | `#/arena` | `fox-anchor`, `fox-strip-idle`, `fox-strip-walk` |
| Tileset Forge | `#/tiles` | `tile-cobble` |
| Parallax Diorama | `#/parallax` | `scene-meadow` + `scene-meadow-depth` (plus the five stage sets) |
| Turnaround | `#/turnaround` | `fox-turnaround` |
| Photo to Sprite | `#/photo` | `photo-knight` |
| Pixel-art pass (in the generator) | `#/sprites` | `mushroom-wizard` (and any sprite project) |

## Asset notes

- **Sprite strips and turnaround** (`fox-strip-idle.png`, `fox-strip-walk.png`,
  `fox-turnaround.png`) are tagged `uneven`: the views are not on an equal grid, so they must be
  sliced by their alpha shapes, never by dividing the width. In the turnaround the first three
  views sit so close that their bounding boxes touch or overlap by a few pixels while the shapes
  themselves stay separate. A few stray 1 to 2 pixel specks of alpha exist and must be ignored.
- **Turnaround directions.** `directions` lists the eight views in sheet order, left to right:
  S, SE, E, NE, N, NW, W, SW. S is the front view (facing the camera), N is the back view, E
  faces screen-right, and W faces screen-left.
- **`tile-cobble.png`** is an opaque 1024 x 1024 texture that wraps on both axes. It was made
  seamless by shifting the original by half its size, repainting the seams, and keeping the
  untouched wrap-around pixels. Measured edge-continuity ratios (mean absolute difference between
  the two opposite edges, divided by the mean absolute difference between neighbouring interior
  columns or rows) are 0.89 across the left/right edges and 0.75 across the top/bottom edges.
  A ratio near 1.0 or lower means the wrap is as smooth as the interior. Use the file as
  committed: do not roll, crop, or re-pad it.
- **`scene-meadow-depth.png`** is the depth map for `scene-meadow.png` (same size). It is
  `gray8`: all three colour channels carry the same 8-bit value, 0 is nearest and 255 is farthest.
- **`fox-normal.png`** is a model-style painted normal map (red is inverted relative to the
  tangent convention: the source paints left-facing surfaces red). It is registered to
  `fox-anchor.png` with silhouette IoU about 0.82; convert it (invert red) and mask it by the
  anchor's alpha before use.
