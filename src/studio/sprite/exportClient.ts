import type { ExportFile } from '../../shared/export/files';
import { createExportClient, type ExportWorkerOps } from '../../shared/export/workers';
import type { WorkerClient } from '../../shared/pipeline/workers';

const REVOKE_DELAY_MS = 10_000;

let shared: WorkerClient<ExportWorkerOps> | null = null;
const pendingRevokes = new Map<string, ReturnType<typeof setTimeout>>();

/** One export worker for the Sprite Generator; created on first export so heavy encoding stays off the UI thread. */
export function exportClient(): WorkerClient<ExportWorkerOps> {
  shared ??= createExportClient();
  return shared;
}

/** Stops the cached export worker and clears any scheduled blob URL cleanups (used on test teardown). */
export function resetExportClient(): void {
  shared?.terminate();
  shared = null;
  for (const [url, timer] of pendingRevokes) {
    clearTimeout(timer);
    if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
  }
  pendingRevokes.clear();
}

/** Triggers a native browser file download from an `ExportFile` returned by the export worker. */
export function triggerFileDownload(file: ExportFile): void {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Browser file downloads are not available in this environment.');
  }
  const blob = new Blob([file.bytes], { type: file.mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.name;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
  // Keep the blob URL alive briefly so Chromium's download manager finishes reading it before revocation.
  const timer = setTimeout(() => {
    pendingRevokes.delete(url);
    if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
  }, REVOKE_DELAY_MS);
  pendingRevokes.set(url, timer);
}
