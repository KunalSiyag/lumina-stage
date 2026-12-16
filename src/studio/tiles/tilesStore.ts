import { create } from 'zustand';
import type { ExportFile } from '../../shared/export/files';
import { tileSetTres } from '../../shared/export/godot';
import { tiledTsj } from '../../shared/export/tiled';
import type { TilesetManifest, TilesetLayout, TilesetTerrainColor } from '../../shared/export/tileset-manifest';
import { rgbaHash } from '../../shared/image/hash';
import type { RgbaImage } from '../../shared/image/rgba';
import type { SeamReport } from '../../shared/pipeline/seam';
import { createPipelineClient, type WorkerClient } from '../../shared/pipeline/workers';
import { sampleUrl } from '../samples/manifest';
import { triggerFileDownload } from '../sprite/exportClient';
import { messageOf } from '../sprite/failure';
import { cellAt, cellsAlong, PAINTER_COLS, PAINTER_LOG_LIMIT, PAINTER_ROWS, type PainterPoint } from './painter';
import { DEFAULT_MATERIAL_PROMPT } from './materialRequest';
import type { TileGeneration } from './materialGenerate';

export type TilesStatus = 'idle' | 'loading' | 'ready' | 'error';
export type ComposeStatus = 'idle' | 'composing' | 'ready' | 'error';
/** Tile edge lengths the forge offers; the material must divide by the chosen size. */
export type TileSizeId = 32 | 64 | 128;

export const TILE_SIZES: readonly TileSizeId[] = [32, 64, 128];
export const DEFAULT_TILE_SIZE: TileSizeId = 32;

/** The bundled seamless material every keyless flow starts from. */
export const SAMPLE_MATERIAL_ID = 'tile-cobble';
export const SAMPLE_MATERIAL_NAME = 'Mossy Cobblestone';

/**
 * Engine files are named `tiles.png`, `tiles.tres` and `tiles.tsj` for both layouts, because the
 * Godot TileSet and the Tiled tileset resolve their sheet as a sibling file with that exact name.
 * Keep each layout's three files in one folder of their own.
 */
export const SHEET_FILE_NAME = 'tiles.png';
export const GODOT_FILE_NAME = 'tiles.tres';
export const TILED_FILE_NAME = 'tiles.tsj';

/**
 * The external Godot gate checks the exported TileSet against the mission's canonical tileset
 * manifest (tests/fixtures/tileset-fixture.ts), whose terrain is this green. Keep in sync with it
 * or the gate's `terrain_color` assertion fails.
 */
export const TERRAIN_COLOR: TilesetTerrainColor = [0.2, 0.7, 0.3, 1];

export const LAYOUT_LABELS: Record<TilesetLayout, string> = {
  corner: '16-tile corner',
  blob: '47-tile blob',
};

export interface TileMaterial {
  source: 'sample' | 'generated';
  id: string;
  name: string;
  image: RgbaImage;
  hash: string;
  /** The prompt a generated material came from; null for the bundled sample. */
  prompt: string | null;
}

export interface TileComposition {
  layout: TilesetLayout;
  tileSize: number;
  sheet: RgbaImage;
  sheetHash: string;
  manifest: TilesetManifest;
  tileCount: number;
  /** One crop per manifest tile, for the stamp palette. */
  tileImages: RgbaImage[];
}

export interface PaintedCell {
  x: number;
  y: number;
  tile: number;
}

export interface PainterLogEntry {
  seq: number;
  x: number;
  y: number;
  tile: number;
  /** False when the cell already held this stamp. */
  changed: boolean;
  at: number;
}

export interface PainterState {
  cols: number;
  rows: number;
  /** Cell edge in canvas pixels; follows the composed tile size, null before the first composition. */
  tileSize: number | null;
  cells: PaintedCell[];
  selectedTile: number | null;
  painting: boolean;
  log: PainterLogEntry[];
}

export type TileExportKind = 'png' | 'tres' | 'tsj';

export interface TileExportRecord {
  layout: TilesetLayout;
  kind: TileExportKind;
  name: string;
  mime: string;
  byteLength: number;
  sheetWidth: number;
  sheetHeight: number;
  tileSize: number;
  tileCount: number;
  /** The file was read back and matched the composition it came from. */
  verified: boolean;
  at: number;
}

interface TilesState {
  status: TilesStatus;
  error: string | null;
  material: TileMaterial | null;
  seam: SeamReport | null;
  layout: TilesetLayout;
  tileSize: TileSizeId;
  composeStatus: ComposeStatus;
  composeError: string | null;
  composition: TileComposition | null;
  compositions: Record<string, TileComposition>;
  painter: PainterState;
  /** Canvas-pixel point the pointer last painted from; null while not painting. */
  lastPaintPoint: PainterPoint | null;
  prompt: string;
  generation: TileGeneration;
  exportBusy: string | null;
  exportError: string | null;
  exports: TileExportRecord[];
  lastExport: TileExportRecord | null;
  loadSample: () => Promise<void>;
  /** Puts a decoded generated material (or a locally built one in tests) into the forge. */
  adoptGeneratedMaterial: (image: RgbaImage, hash: string, prompt: string) => Promise<void>;
  setLayout: (layout: TilesetLayout) => void;
  setTileSize: (size: TileSizeId) => void;
  selectTile: (index: number | null) => void;
  beginPaint: (point: PainterPoint) => void;
  paintTo: (point: PainterPoint) => void;
  endPaint: () => void;
  clearPainter: () => void;
  setPrompt: (prompt: string) => void;
  setGeneration: (patch: Partial<TileGeneration>) => void;
  dismissGeneration: () => void;
  download: (layout: TilesetLayout, kind: TileExportKind) => Promise<ExportFile | null>;
}

let client: WorkerClient | null = null;
let sampleCache: TileMaterial | null = null;
let loadSeq = 0;
let composeSeq = 0;
let paintSeq = 0;

export function tilesPipeline(): WorkerClient {
  client ??= createPipelineClient();
  return client;
}

function compositionKey(hash: string, layout: TilesetLayout, tileSize: number): string {
  return `${hash}|${layout}|${tileSize}`;
}

function emptyPainter(): PainterState {
  return { cols: PAINTER_COLS, rows: PAINTER_ROWS, tileSize: null, cells: [], selectedTile: null, painting: false, log: [] };
}

function painterFor(composition: TileComposition | null): PainterState {
  return { ...emptyPainter(), tileSize: composition ? composition.tileSize : null };
}

async function measureSeams(image: RgbaImage): Promise<SeamReport> {
  return tilesPipeline().call('seamCheck', { image });
}

/** Composes one layout for the current material, reusing a cached sheet when the key matches. */
async function ensureComposition(state: TilesState, layout: TilesetLayout, tileSize: number): Promise<TileComposition> {
  const material = state.material;
  if (!material) throw new Error('No material is loaded.');
  const key = compositionKey(material.hash, layout, tileSize);
  const cached = state.compositions[key];
  if (cached) return cached;
  const seq = ++composeSeq;
  const composed = await tilesPipeline().call('composeTiles', {
    material: material.image,
    layout,
    options: { tileSize, image: SHEET_FILE_NAME, terrainColor: TERRAIN_COLOR },
  });
  const [sheetHash, tileImages] = await Promise.all([
    rgbaHash(composed.sheet),
    tilesPipeline().call('extractFrames', {
      image: composed.sheet,
      boxes: composed.manifest.tiles.map((tile) => ({
        x: tile.atlas.x * tileSize,
        y: tile.atlas.y * tileSize,
        w: tileSize,
        h: tileSize,
      })),
    }),
  ]);
  const result: TileComposition = {
    layout,
    tileSize,
    sheet: composed.sheet,
    sheetHash,
    manifest: composed.manifest,
    tileCount: composed.manifest.tiles.length,
    tileImages,
  };
  if (seq !== composeSeq) return result;
  return result;
}

/** Keeps the newest composition in the store; a superseded one (material or size changed mid-flight) is dropped. */
function commitComposition(composition: TileComposition, key: string): Partial<TilesState> {
  const current = useTiles.getState();
  const material = current.material;
  if (!material || compositionKey(material.hash, composition.layout, composition.tileSize) !== key) {
    return { composeStatus: current.composeStatus === 'composing' ? 'idle' : current.composeStatus };
  }
  return {
    composeStatus: 'ready',
    composeError: null,
    composition,
    compositions: { ...current.compositions, [key]: composition },
    painter: painterFor(composition),
  };
}

async function composeFor(layout: TilesetLayout, tileSize: number): Promise<void> {
  const material = useTiles.getState().material;
  if (!material) return;
  const key = compositionKey(material.hash, layout, tileSize);
  if (useTiles.getState().compositions[key]) {
    const cached = useTiles.getState().compositions[key]!;
    useTiles.setState({ composeStatus: 'ready', composeError: null, composition: cached, painter: painterFor(cached) });
    return;
  }
  useTiles.setState({ composeStatus: 'composing', composeError: null });
  try {
    const composition = await ensureComposition(useTiles.getState(), layout, tileSize);
    useTiles.setState(() => commitComposition(composition, key));
  } catch (error) {
    if (useTiles.getState().compositions[key]) return;
    useTiles.setState({ composeStatus: 'error', composeError: messageOf(error) });
  }
}

async function loadMaterial(
  material: TileMaterial,
  onSeam: (seam: SeamReport) => void,
): Promise<void> {
  useTiles.setState({ material, seam: null, compositions: {}, composition: null, painter: emptyPainter() });
  const seam = await measureSeams(material.image);
  if (useTiles.getState().material !== material) return;
  onSeam(seam);
  const { layout, tileSize } = useTiles.getState();
  await composeFor(layout, tileSize);
}

function textBytes(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text);
}

async function exportFileFor(kind: TileExportKind, composition: TileComposition): Promise<ExportFile> {
  if (kind === 'png') {
    const { bytes } = await tilesPipeline().call('encodePng', { image: composition.sheet });
    return { name: SHEET_FILE_NAME, mime: 'image/png', bytes };
  }
  if (kind === 'tres') {
    return { name: GODOT_FILE_NAME, mime: 'text/plain', bytes: textBytes(tileSetTres(composition.manifest)) };
  }
  return { name: TILED_FILE_NAME, mime: 'application/json', bytes: textBytes(tiledTsj(composition.manifest)) };
}

/** Reads a produced file back and checks it against the composition it claims to come from. */
async function verifyExport(kind: TileExportKind, composition: TileComposition, file: ExportFile): Promise<boolean> {
  if (kind === 'png') {
    const bytes = file.bytes.slice();
    const { image, hash } = await tilesPipeline().call('decode', { bytes }, [bytes.buffer]);
    return image.width === composition.sheet.width && image.height === composition.sheet.height && hash === composition.sheetHash;
  }
  const text = new TextDecoder().decode(file.bytes);
  if (kind === 'tres') {
    return text.startsWith('[gd_resource type="TileSet" format=3]') && text.includes(`path="${SHEET_FILE_NAME}"`);
  }
  try {
    const parsed = JSON.parse(text) as { type?: string; image?: string; tilecount?: number };
    return parsed.type === 'tileset' && parsed.image === SHEET_FILE_NAME && parsed.tilecount === composition.manifest.columns * composition.manifest.rows;
  } catch {
    return false;
  }
}

export const useTiles = create<TilesState>((set, get) => ({
  status: 'idle',
  error: null,
  material: null,
  seam: null,
  layout: 'corner',
  tileSize: DEFAULT_TILE_SIZE,
  composeStatus: 'idle',
  composeError: null,
  composition: null,
  compositions: {},
  painter: emptyPainter(),
  lastPaintPoint: null,
  prompt: DEFAULT_MATERIAL_PROMPT,
  generation: {
    status: 'idle',
    attempts: 0,
    request: null,
    failure: null,
    result: null,
    returned: null,
    startedAt: null,
    finishedAt: null,
  },
  exportBusy: null,
  exportError: null,
  exports: [],
  lastExport: null,

  async loadSample() {
    const seq = ++loadSeq;
    if (sampleCache) {
      set({ status: 'ready', error: null });
      await loadMaterial(sampleCache, (seam) => set({ seam }));
      return;
    }
    set({ status: 'loading', error: null });
    try {
      const url = sampleUrl(`${SAMPLE_MATERIAL_ID}.png`);
      const response = await globalThis.fetch(url);
      if (!response.ok) throw new Error(`The sample file ${url} answered HTTP ${response.status}.`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const { image, hash } = await tilesPipeline().call('decode', { bytes }, [bytes.buffer]);
      sampleCache = { source: 'sample', id: SAMPLE_MATERIAL_ID, name: SAMPLE_MATERIAL_NAME, image, hash, prompt: null };
      if (seq !== loadSeq) return;
      set({ status: 'ready', error: null });
      await loadMaterial(sampleCache, (seam) => set({ seam }));
    } catch (error) {
      if (seq !== loadSeq) return;
      set({ status: 'error', error: `The sample material could not be loaded: ${messageOf(error)}` });
    }
  },

  async adoptGeneratedMaterial(image, hash, prompt) {
    loadSeq += 1;
    const material: TileMaterial = { source: 'generated', id: 'generated-material', name: prompt, image, hash, prompt };
    await loadMaterial(material, (seam) => set({ seam }));
  },

  setLayout(layout) {
    if (get().layout === layout) return;
    set({ layout, compositions: {}, composition: null, composeStatus: 'idle', painter: emptyPainter() });
    void composeFor(layout, get().tileSize);
  },

  setTileSize(tileSize) {
    if (get().tileSize === tileSize) return;
    set({ tileSize, compositions: {}, composition: null, composeStatus: 'idle', painter: emptyPainter() });
    void composeFor(get().layout, tileSize);
  },

  selectTile(index) {
    const { composition, painter } = get();
    if (index !== null && (!composition || index < 0 || index >= composition.tileCount)) return;
    if (painter.selectedTile === index) return;
    set({ painter: { ...painter, selectedTile: index } });
  },

  beginPaint(point) {
    const { painter } = get();
    if (painter.painting) return;
    set({ painter: { ...painter, painting: true } });
    get().paintTo(point);
  },

  paintTo(point) {
    const state = get();
    const { painter } = state;
    if (!painter.painting || painter.selectedTile === null || painter.tileSize === null) return;
    const tile = painter.selectedTile;
    const { cols, rows } = painter;
    const size = painter.tileSize;
    const from = state.lastPaintPoint ?? point;
    // A segment is interpolated only while both of its ends sit inside the grid: a drag that
    // leaves the canvas must not paint the cells it crosses on its way out, and the release
    // itself never paints, so only cells the pointer actually pointed at ever change.
    const toCell = cellAt(point, cols, rows, size);
    const fromCell = cellAt(from, cols, rows, size);
    const cells = fromCell && toCell ? cellsAlong(from, point, cols, rows, size) : toCell ? [toCell] : [];
    const grid = new Map(painter.cells.map((cell) => [`${cell.x},${cell.y}`, cell]));
    const log = [...painter.log];
    for (const cell of cells) {
      const existing = grid.get(`${cell.x},${cell.y}`);
      if (existing?.tile === tile) continue;
      grid.set(`${cell.x},${cell.y}`, { x: cell.x, y: cell.y, tile });
      log.push({ seq: ++paintSeq, x: cell.x, y: cell.y, tile, changed: existing === undefined, at: Date.now() });
    }
    const cellsList = [...grid.values()].sort((a, b) => a.y - b.y || a.x - b.x);
    set({
      lastPaintPoint: point,
      painter: { ...painter, cells: cellsList, log: log.slice(-PAINTER_LOG_LIMIT) },
    });
  },

  endPaint() {
    const { painter } = get();
    if (!painter.painting) return;
    set({ painter: { ...painter, painting: false }, lastPaintPoint: null });
  },

  clearPainter() {
    const { painter } = get();
    if (painter.cells.length === 0 && painter.log.length === 0) return;
    set({ painter: { ...painter, cells: [], painting: false, log: [] } });
  },

  setPrompt(prompt) {
    set({ prompt });
  },

  setGeneration(patch) {
    set((state) => ({ generation: { ...state.generation, ...patch } }));
  },

  dismissGeneration() {
    const { generation } = get();
    if (generation.status === 'running') return;
    set({ generation: { ...generation, status: 'idle', failure: null, returned: null } });
  },

  async download(layout, kind) {
    const state = get();
    if (!state.material || state.exportBusy) return null;
    const key = compositionKey(state.material.hash, layout, state.tileSize);
    const busy = `${layout}-${kind}`;
    set({ exportBusy: busy, exportError: null });
    try {
      if (!state.compositions[key]) await composeFor(layout, state.tileSize);
      const composition = useTiles.getState().compositions[key];
      if (!composition) throw new Error(useTiles.getState().composeError ?? 'The autotile sheet could not be composed.');
      const file = await exportFileFor(kind, composition);
      triggerFileDownload(file);
      const verified = await verifyExport(kind, composition, file);
      const record: TileExportRecord = {
        layout,
        kind,
        name: file.name,
        mime: file.mime,
        byteLength: file.bytes.byteLength,
        sheetWidth: composition.sheet.width,
        sheetHeight: composition.sheet.height,
        tileSize: composition.tileSize,
        tileCount: composition.tileCount,
        verified,
        at: Date.now(),
      };
      set((current) => ({
        exportBusy: null,
        exports: [...current.exports, record].slice(-12),
        lastExport: record,
      }));
      return file;
    } catch (error) {
      set({ exportBusy: null, exportError: messageOf(error) });
      return null;
    }
  },
}));

export function resetTiles(): void {
  loadSeq += 1;
  composeSeq += 1;
  paintSeq = 0;
  sampleCache = null;
  client?.terminate();
  client = null;
  useTiles.setState({
    status: 'idle',
    error: null,
    material: null,
    seam: null,
    layout: 'corner',
    tileSize: DEFAULT_TILE_SIZE,
    composeStatus: 'idle',
    composeError: null,
    composition: null,
    compositions: {},
    painter: emptyPainter(),
    lastPaintPoint: null,
    prompt: DEFAULT_MATERIAL_PROMPT,
    generation: {
      status: 'idle',
      attempts: 0,
      request: null,
      failure: null,
      result: null,
      returned: null,
      startedAt: null,
      finishedAt: null,
    },
    exportBusy: null,
    exportError: null,
    exports: [],
    lastExport: null,
  });
}
