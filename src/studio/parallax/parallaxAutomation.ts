import { layerOffset } from './motion';
import { countNonemptyLayers, useParallax } from './parallaxStore';

/**
 * `window.__studio.parallax` (architecture.md §13 plus the fields the parallax assertions read):
 * the active scene with its source dimensions and split metadata, the near-to-far layers with
 * their live transforms, the WebGL2 renderer identity, and the pointer. Read-only, no pixels,
 * no key. The `transform` numbers are exactly what the viewer draws.
 */
export function parallaxSnapshot() {
  const state = useParallax.getState();
  const scene = state.scenes.find((entry) => entry.id === state.sceneId) ?? null;
  return {
    status: state.status,
    error: state.error,
    scenesStatus: state.scenesStatus,
    scenesError: state.scenesError,
    scenes: state.scenes.map((entry) => ({ id: entry.id, name: entry.name, source: entry.source })),
    scene: scene
      ? {
          id: scene.id,
          name: scene.name,
          source: scene.source,
          colorUrl: scene.colorUrl,
          depthUrl: scene.depthUrl,
          depthMode: scene.depthMode,
          zMin: scene.zMin,
          zMax: scene.zMax,
          sourceWidth: state.sourceWidth,
          sourceHeight: state.sourceHeight,
          depthMin: state.depth?.min ?? null,
          depthMax: state.depth?.max ?? null,
          bands: state.bands,
          feather: state.feather,
          layerCount: state.layers.length,
          nonemptyLayers: countNonemptyLayers(state.layers),
          splitMs: state.splitMs,
        }
      : null,
    split: { bands: state.bands, feather: state.feather },
    layers: state.layers.map((layer) => ({
      index: layer.index,
      near: layer.near,
      far: layer.far,
      coverage: layer.coverage,
      visible: layer.visible,
      amp: layer.amp,
      width: layer.image.width,
      height: layer.image.height,
      transform: layerOffset(layer.amp, state.pointer),
    })),
    renderer: { ...state.renderer },
    pointer: { ...state.pointer },
  };
}
