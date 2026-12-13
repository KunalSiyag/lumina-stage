import { create } from 'zustand';
import { assetsForConsumer, loadManifest, sampleUrl, type SampleAsset, type SampleManifest } from './manifest';

export type SamplesStatus = 'idle' | 'loading' | 'ready' | 'error';
/** `'all'` or a consumer slug from the manifest. */
export type SamplesFilter = string;

interface SamplesState {
  status: SamplesStatus;
  error: string | null;
  manifest: SampleManifest | null;
  selectedId: string | null;
  filter: SamplesFilter;
  images: Record<string, 'loaded' | 'failed'>;
  load: () => Promise<void>;
  select: (id: string) => void;
  setFilter: (filter: SamplesFilter) => void;
  reportImage: (id: string, ok: boolean) => void;
}

export const useSamples = create<SamplesState>((set, get) => ({
  status: 'idle',
  error: null,
  manifest: null,
  selectedId: null,
  filter: 'all',
  images: {},
  async load() {
    if (get().status === 'loading' || get().status === 'ready') return;
    set({ status: 'loading', error: null });
    try {
      const manifest = await loadManifest();
      set((state) => ({
        status: 'ready',
        manifest,
        selectedId: state.selectedId ?? manifest.assets[0]?.id ?? null,
      }));
    } catch (error) {
      set({ status: 'error', error: error instanceof Error ? error.message : String(error) });
    }
  },
  select: (id) => set({ selectedId: id }),
  setFilter: (filter) => set({ filter }),
  reportImage: (id, ok) => set((state) => ({ images: { ...state.images, [id]: ok ? 'loaded' : 'failed' } })),
}));

export function visibleAssets(manifest: SampleManifest | null, filter: SamplesFilter): SampleAsset[] {
  if (!manifest) return [];
  return filter === 'all' ? manifest.assets : assetsForConsumer(manifest, filter);
}

/** JSON-serializable view for `window.__studio.samples`. */
export function samplesSnapshot() {
  const { status, error, manifest, selectedId, filter, images } = useSamples.getState();
  return {
    status,
    error,
    count: manifest?.assets.length ?? 0,
    selectedId,
    filter,
    provenance: manifest ? { origin: manifest.provenance.origin, thirdPartyIP: manifest.provenance.thirdPartyIP } : null,
    assets: (manifest?.assets ?? []).map((asset) => ({
      id: asset.id,
      kind: asset.kind,
      url: sampleUrl(asset.file),
      width: asset.width,
      height: asset.height,
      frameCount: asset.frameCount,
      consumers: asset.consumers,
      image: images[asset.id] ?? 'pending',
    })),
  };
}
