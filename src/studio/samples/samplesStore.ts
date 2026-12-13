import { create } from 'zustand';
import { consumerLabel, consumerPath, toolBySlug } from '../tools';
import { assetsForConsumer, loadManifest, manifestConsumers, sampleUrl, type SampleAsset, type SampleManifest } from './manifest';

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

/** Concurrent callers (the Samples page and a tool page) share one manifest request. */
let loading: Promise<void> | null = null;

export const useSamples = create<SamplesState>((set, get) => ({
  status: 'idle',
  error: null,
  manifest: null,
  selectedId: null,
  filter: 'all',
  images: {},
  load() {
    const { status } = get();
    if (status === 'ready') return Promise.resolve();
    if (status === 'loading' && loading) return loading;
    set({ status: 'loading', error: null });
    loading = loadManifest().then(
      (manifest) => {
        set((state) => ({
          status: 'ready',
          manifest,
          selectedId: state.selectedId ?? manifest.assets[0]?.id ?? null,
        }));
      },
      (error: unknown) => {
        set({ status: 'error', error: error instanceof Error ? error.message : String(error) });
      },
    ).finally(() => {
      loading = null;
    });
    return loading;
  },
  select: (id) => set({ selectedId: id }),
  setFilter: (filter) => set({ filter }),
  reportImage: (id, ok) => set((state) => ({ images: { ...state.images, [id]: ok ? 'loaded' : 'failed' } })),
}));

export function visibleAssets(manifest: SampleManifest | null, filter: SamplesFilter): SampleAsset[] {
  if (!manifest) return [];
  return filter === 'all' ? manifest.assets : assetsForConsumer(manifest, filter);
}

/** One entry per tool that takes samples (the seven tools plus the pixel pass), with the samples it opens with. */
function consumersSnapshot(manifest: SampleManifest) {
  return manifestConsumers(manifest).map((slug) => ({
    slug,
    label: consumerLabel(slug),
    path: consumerPath(slug),
    ready: toolBySlug(slug)?.ready ?? false,
    assetIds: assetsForConsumer(manifest, slug).map((asset) => asset.id),
  }));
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
    consumers: manifest ? consumersSnapshot(manifest) : [],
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
