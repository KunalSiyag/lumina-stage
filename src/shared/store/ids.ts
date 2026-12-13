function uuid(): string {
  return typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export const newProjectId = (): string => `proj-${uuid()}`;
export const newAssetId = (): string => `asset-${uuid()}`;
export const newClipId = (): string => `clip-${uuid()}`;
