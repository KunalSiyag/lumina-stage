import { handleExportRequest } from './handlers';
import { toErrorPayload, type ExportWorkerRequest } from './protocol';

interface Scope {
  onmessage: ((event: MessageEvent<ExportWorkerRequest>) => void) | null;
  postMessage(message: unknown, options?: { transfer: Transferable[] }): void;
}

const scope = self as unknown as Scope;

scope.onmessage = (event) => {
  const { response, transfer } = handleExportRequest(event.data);
  try {
    scope.postMessage(response, { transfer });
  } catch (error) {
    // A reply that cannot be cloned must still answer the call, or the caller would wait forever.
    scope.postMessage({ id: response.id, ok: false, error: toErrorPayload(error) });
  }
};
