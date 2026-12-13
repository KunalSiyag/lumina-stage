export type StoreErrorKind =
  | 'unavailable'
  | 'invalid'
  | 'missing_asset'
  | 'not_found'
  | 'quota'
  | 'storage';

export class StoreError extends Error {
  readonly kind: StoreErrorKind;

  constructor(kind: StoreErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StoreError';
    this.kind = kind;
  }
}

/** Maps a raw IndexedDB failure to a typed error the UI can word honestly. */
export function toStoreError(error: unknown): StoreError {
  if (error instanceof StoreError) return error;
  const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
  const detail = error instanceof Error ? error.message : String(error);
  if (name === 'QuotaExceededError') {
    return new StoreError('quota', 'The browser has no storage left for this project. Delete a project and try again.', {
      cause: error,
    });
  }
  return new StoreError('storage', `Browser storage failed: ${detail}`, { cause: error });
}
