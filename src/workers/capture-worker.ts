import { analyzeCaptureSources } from '../parsers/pipeline';
import { FileDataSource } from '../analyzers/types';
import type { CaptureWorkerRequest, CaptureWorkerResponse, SerializedAnalysisError } from './capture-worker-protocol';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<CaptureWorkerRequest>) => void) | null;
  postMessage: (message: CaptureWorkerResponse) => void;
};

function serializeError(error: unknown): SerializedAnalysisError {
  if (error instanceof Error) {
    const withDetails = error as Error & { code?: string; sourceId?: string; sourceName?: string };
    return {
      name: error.name,
      message: error.message,
      code: withDetails.code,
      sourceId: withDetails.sourceId,
      sourceName: withDetails.sourceName,
    };
  }
  return { name: 'Error', message: String(error) };
}

scope.onmessage = (event) => {
  if (event.data.type !== 'analyze') return;
  const sources = event.data.sources.map((source) => new FileDataSource(
    source.id,
    source.name,
    source.size,
    source.lastModified,
    source.addedAt,
    source.file,
  ));
  void analyzeCaptureSources(sources, (progress) => {
    scope.postMessage({ type: 'progress', progress });
  }).then((result) => {
    scope.postMessage({ type: 'result', result });
  }).catch((error: unknown) => {
    scope.postMessage({ type: 'error', error: serializeError(error) });
  });
};
