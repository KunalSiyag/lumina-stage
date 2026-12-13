import type { WorkerOps, WorkerResponse } from './protocol';

/** The part of `Worker` the client uses, so tests can stand in a fake. */
export interface WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, options?: { transfer?: Transferable[] }): void;
  terminate(): void;
}

/** The operations of one worker: each name maps to the payload it takes and the value it resolves to. */
export type OpsOf<Ops> = { [K in keyof Ops]: { payload: unknown; result: unknown } };

export interface WorkerClient<Ops extends OpsOf<Ops> = WorkerOps> {
  /**
   * Runs one operation in the worker. Buffers listed in `transfer` are moved, not copied, so the caller
   * must not use them afterwards. Rejects with an error that keeps the worker-side `name` (for example RangeError).
   */
  call<K extends keyof Ops & string>(op: K, payload: Ops[K]['payload'], transfer?: Transferable[]): Promise<Ops[K]['result']>;
  /** Stops the worker and rejects calls still in flight. A later call starts a fresh worker. */
  terminate(): void;
}

interface Pending {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
}

function toError(payload: { name: string; message: string }): Error {
  const error = new Error(payload.message);
  error.name = payload.name;
  return error;
}

/** The worker is created on the first call, calls are matched to replies by id, and a crashed worker is replaced. */
export function createWorkerClient<Ops extends OpsOf<Ops> = WorkerOps>(factory: () => WorkerLike): WorkerClient<Ops> {
  let worker: WorkerLike | null = null;
  let nextId = 1;
  const pending = new Map<number, Pending>();

  function failAll(error: Error): void {
    const waiting = [...pending.values()];
    pending.clear();
    for (const entry of waiting) entry.reject(error);
  }

  function discard(target: WorkerLike, error: Error): void {
    if (worker === target) worker = null;
    target.terminate();
    failAll(error);
  }

  function ensureWorker(): WorkerLike {
    if (worker) return worker;
    const created = factory();
    created.onmessage = (event) => {
      if (worker !== created) return;
      const response = event.data as WorkerResponse;
      const entry = pending.get(response.id);
      if (!entry) return;
      pending.delete(response.id);
      if (response.ok) entry.resolve(response.result as never);
      else entry.reject(toError(response.error));
    };
    created.onerror = (event) => discard(created, new Error(event.message || 'The worker failed.'));
    created.onmessageerror = () => discard(created, new Error('The worker sent a message that could not be read.'));
    worker = created;
    return created;
  }

  return {
    call(op, payload, transfer = []) {
      return new Promise((resolve, reject) => {
        const target = ensureWorker();
        const id = nextId;
        nextId += 1;
        pending.set(id, { resolve, reject });
        try {
          target.postMessage({ id, op, payload }, { transfer });
        } catch (error) {
          pending.delete(id);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    terminate() {
      if (!worker) return;
      discard(worker, new Error('The worker was terminated.'));
    },
  };
}
