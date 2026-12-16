import type { Box, RgbaImage } from '../../image/rgba';
import type { TilesetLayout, TilesetManifest } from '../../export/tileset-manifest';
import type { AlignOptions, AlignResult, AlignedFrame, AlignSettings, CellSize } from '../align';
import type { AlphaStats } from '../alpha';
import type { ComposeTilesOptions } from '../autotile';
import type { SeamReport } from '../seam';
import type { LayoutGuide } from '../guide';
import type { ConvertNormalOptions, InflateNormalOptions } from '../normals';
import type { BinaryMaskInspection, LocalCellEditOp } from '../repair';
import type { SliceOptions, SliceResult } from '../slice';
import type { DepthBandOptions, DepthBandsResult, DepthMap, DepthMode } from '../depth';
import type { ChromaKeyOptions, CutoutResult } from '../chroma';
import type { CycleKind, CycleOptions, CycleResult, PhotoCyclesResult } from '../cycles';
import type { GridDetectOptions, GridDetection, PixelizeOptions, PixelizeResult } from '../pixelize';

/** Every operation the pipeline worker offers, with the payload it takes and the value it resolves to. */
export interface WorkerOps {
  decode: { payload: { bytes: Uint8Array | ArrayBuffer }; result: { image: RgbaImage; hash: string } };
  slice: { payload: { image: RgbaImage; options?: SliceOptions }; result: SliceResult };
  sliceFrames: { payload: { image: RgbaImage; options?: SliceOptions }; result: { result: SliceResult; frames: RgbaImage[] } };
  extractFrames: { payload: { image: RgbaImage; boxes: Box[] }; result: RgbaImage[] };
  alignClips: { payload: { clips: RgbaImage[][]; options: AlignOptions }; result: AlignResult[] };
  alignSingleFrame: {
    payload: { frame: RgbaImage; scale: number; cell: CellSize; settings?: Partial<AlignSettings> };
    result: { frame: AlignedFrame; fits: boolean; baselineY: number; hash: string };
  };
  /** Tight box around the pixels with alpha 16 or more (for example the anchor's visible height), or null when there are none. */
  bounds: { payload: { image: RgbaImage }; result: Box | null };
  /** Alpha census of one image (transparent, soft, solid, content pixels and the content box), for example to vet an uploaded anchor. */
  alphaStats: { payload: { image: RgbaImage }; result: AlphaStats };
  /** The layout reference for a strip request: equal cells and one ground line, drawn in the strip's aspect ratio. */
  layoutGuide: { payload: { frameCount: number }; result: LayoutGuide };
  /** Lossless 8-bit RGBA PNG of one image, so a request carries exactly the pixels the project holds. */
  encodePng: { payload: { image: RgbaImage }; result: { bytes: Uint8Array<ArrayBuffer> } };
  /** Hard single-cell binary PNG mask: white only inside `box`, black everywhere else, zero antialiasing. */
  buildCellMask: {
    payload: { width: number; height: number; box: Box };
    result: { mask: RgbaImage; pngBytes: Uint8Array<ArrayBuffer>; hash: string; inspection: BinaryMaskInspection };
  };
  /** Commits a patch strictly inside `box` of `strip`, returning the new strip, its hash, and the extracted cell frame. */
  applyCellPatch: {
    payload: { strip: RgbaImage; patch: RgbaImage; box: Box; allowResize?: boolean };
    result: { strip: RgbaImage; hash: string; cellFrame: RgbaImage; cellHash: string };
  };
  /** Applies a deterministic local RGBA operation strictly inside `box` of `strip`. */
  localCellEdit: {
    payload: { strip: RgbaImage; box: Box; op: LocalCellEditOp };
    result: { strip: RgbaImage; hash: string; cellFrame: RgbaImage; cellHash: string };
  };
  /** Converts an NB3 camera-space normal map into a tangent-space normal map masked by `sprite`'s alpha. */
  convertNormals: {
    payload: { rawNormal: RgbaImage; sprite: RgbaImage; options?: ConvertNormalOptions };
    result: { image: RgbaImage; hash: string };
  };
  /** Generates a deterministic tangent-space normal map via silhouette distance-transform inflation and luminance Sobel. */
  inflateNormals: {
    payload: { sprite: RgbaImage; options?: InflateNormalOptions };
    result: { image: RgbaImage; hash: string };
  };
  /** Toggles between OpenGL Y+ and DirectX Y- normal maps by setting `G' = 255 - G` on every pixel. */
  flipNormalGreen: {
    payload: { normalMap: RgbaImage };
    result: { image: RgbaImage; hash: string };
  };
  /** Wrap-seam report of one opaque material, the horizontal and vertical axes judged independently. */
  seamCheck: { payload: { image: RgbaImage }; result: SeamReport };
  /** Composes the 16-tile corner or 47-tile blob autotile sheet and its manifest from a seamless material. */
  composeTiles: {
    payload: { material: RgbaImage; layout: TilesetLayout; options: ComposeTilesOptions };
    result: { sheet: RgbaImage; manifest: TilesetManifest };
  };
  /** Decodes a depth image (rgb24 stage sets, gray8 samples) into z values on its manifest scale. */
  decodeDepth: {
    payload: { image: RgbaImage; mode: DepthMode; zMin: number; zMax: number };
    result: DepthMap;
  };
  /** Splits a colour image into near-to-far depth-band layers with feathered boundaries. */
  splitDepthBands: {
    payload: { color: RgbaImage; depth: DepthMap; options?: DepthBandOptions };
    result: DepthBandsResult;
  };
  /**
   * Alpha-first cutout of a photo: keeps usable source alpha (clearing only the under-threshold
   * pixels) and falls back to border-keyed chroma removal with un-mixed edges on opaque sources.
   * Options are `ChromaKeyOptions` on purpose: functions cannot cross a worker message.
   */
  cutout: { payload: { image: RgbaImage; options?: ChromaKeyOptions }; result: CutoutResult };
  /** One locally built photo cycle (6-frame idle bob or 8-frame walk) on its own cell. */
  buildCycle: {
    payload: { image: RgbaImage; kind: CycleKind; options?: CycleOptions };
    result: CycleResult;
  };
  /** Both photo cycles from one cutout on a single shared cell and pivot, ready for one sheet. */
  buildPhotoCycles: {
    payload: { image: RgbaImage; options?: CycleOptions };
    result: PhotoCyclesResult;
  };
  /** One character-level pixel-grid detection pass over every frame; reports confidence. */
  detectGrid: {
    payload: { frames: RgbaImage[]; options?: GridDetectOptions };
    result: GridDetection;
  };
  /** The pixel-art pass: one shared grid and palette per character, optional ordered dither, binary alpha. */
  pixelize: {
    payload: { frames: RgbaImage[]; options?: PixelizeOptions };
    result: PixelizeResult;
  };
}

export type WorkerOp = keyof WorkerOps;

export type WorkerRequest = { [K in WorkerOp]: { id: number; op: K; payload: WorkerOps[K]['payload'] } }[WorkerOp];

export interface WorkerErrorPayload {
  name: string;
  message: string;
}

export type WorkerResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: WorkerErrorPayload };

export function toErrorPayload(error: unknown): WorkerErrorPayload {
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { name: 'Error', message: String(error) };
}
