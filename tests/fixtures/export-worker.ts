import { handleExportRequest } from '../../src/shared/export/workers/handlers';
import type { ExportWorkerOps, ExportWorkerRequest } from '../../src/shared/export/workers/protocol';
import { createWorkerClient, type WorkerClient, type WorkerLike } from '../../src/shared/pipeline/workers/client';

/** Runs the real export worker handlers across structuredClone + transferables, just like a real Worker. */
class CloningExportWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;

  constructor(private readonly hooks?: { onMessage?: (request: ExportWorkerRequest, deliver: () => void) => void }) {}

  postMessage(message: unknown, options?: { transfer?: Transferable[] }): void {
    const request = structuredClone(message, { transfer: options?.transfer ?? [] }) as ExportWorkerRequest;
    const deliver = () => {
      const { response, transfer } = handleExportRequest(request);
      const delivered = structuredClone(response, { transfer });
      setTimeout(() => {
        if (!this.terminated) this.onmessage?.({ data: delivered, ports: [] } as unknown as MessageEvent);
      }, 0);
    };
    if (this.hooks?.onMessage) {
      this.hooks.onMessage(request, deliver);
    } else {
      deliver();
    }
  }

  terminate(): void {
    this.terminated = true;
  }
}

export function inProcessExportClient(): WorkerClient<ExportWorkerOps> {
  return createWorkerClient<ExportWorkerOps>(() => new CloningExportWorker());
}

/** Export worker client where callers can pause and release individual worker replies to assert visible busy states. */
export function createControlledExportClient() {
  const pending: Array<{ request: ExportWorkerRequest; release: () => void }> = [];
  const calls: ExportWorkerRequest[] = [];
  let hold = false;

  const client = createWorkerClient<ExportWorkerOps>(
    () =>
      new CloningExportWorker({
        onMessage(request, deliver) {
          calls.push(request);
          if (hold) {
            pending.push({ request, release: deliver });
          } else {
            deliver();
          }
        },
      }),
  );

  return {
    client,
    calls,
    pending,
    setHold(next: boolean) {
      hold = next;
    },
    releaseNext() {
      const item = pending.shift();
      item?.release();
      return item?.request ?? null;
    },
    releaseAll() {
      while (pending.length > 0) pending.shift()!.release();
    },
  };
}
