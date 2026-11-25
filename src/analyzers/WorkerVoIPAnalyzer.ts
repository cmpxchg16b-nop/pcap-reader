import type { AnalysisProgressListener } from './progress';
import type { VoIPAnalyzer } from './VoIPAnalyzer';
import { DefaultVoIPAnalyzer } from './DefaultVoIPAnalyzer';
import { FileContentUnavailableError, FileDataSource } from './types';
import type { DataSource, VoIPAnalyzeResult } from './types';
import { CaptureParseError } from '../parsers/errors';
import type { CaptureErrorCode } from '../parsers/errors';
import type { CaptureWorkerRequest, CaptureWorkerResponse, SerializedAnalysisError, WorkerSourceInput } from '../workers/capture-worker-protocol';

const captureErrorCodes: CaptureErrorCode[] = ['unsupported-capture-format', 'invalid-capture-header', 'capture-read-failed'];

function deserializeError(error: SerializedAnalysisError): Error {
  if (error.code === 'file-content-unavailable') {
    return new FileContentUnavailableError(error.sourceId ?? '', error.sourceName ?? '');
  }
  if (error.code && captureErrorCodes.includes(error.code as CaptureErrorCode)) {
    return new CaptureParseError(error.code as CaptureErrorCode, error.sourceId ?? '', error.sourceName ?? '', error.message);
  }
  const result = new Error(error.message);
  result.name = error.name;
  return result;
}

/** Runs capture parsing in a browser Worker and transparently falls back where Worker is unavailable. */
export class WorkerVoIPAnalyzer implements VoIPAnalyzer {
  private readonly fallback = new DefaultVoIPAnalyzer();

  public async analyze(dataSources: DataSource[], onProgress: AnalysisProgressListener = () => undefined): Promise<VoIPAnalyzeResult> {
    const workerSources: WorkerSourceInput[] = dataSources.map((source) => {
      if (!(source instanceof FileDataSource) || !source.runtimeFile) {
        throw new FileContentUnavailableError(source.id, source.name);
      }
      return {
        id: source.id,
        name: source.name,
        size: source.size,
        lastModified: source.lastModified,
        addedAt: source.addedAt,
        file: source.runtimeFile,
      };
    });
    if (typeof Worker === 'undefined') return this.fallback.analyze(dataSources, onProgress);

    let worker: Worker;
    try {
      worker = new Worker(new URL('../workers/capture-worker.ts', import.meta.url));
    } catch {
      return this.fallback.analyze(dataSources, onProgress);
    }

    return new Promise<VoIPAnalyzeResult>((resolve, reject) => {
      const finish = () => worker.terminate();
      worker.onmessage = (event: MessageEvent<CaptureWorkerResponse>) => {
        const message = event.data;
        if (message.type === 'progress') onProgress(message.progress);
        else if (message.type === 'result') {
          finish();
          resolve(message.result);
        } else {
          finish();
          reject(deserializeError(message.error));
        }
      };
      worker.onerror = (event) => {
        finish();
        reject(new Error(event.message || 'Capture worker failed.'));
      };
      worker.onmessageerror = () => {
        finish();
        reject(new Error('Capture worker returned an unreadable message.'));
      };
      try {
        worker.postMessage({ type: 'analyze', sources: workerSources } satisfies CaptureWorkerRequest);
      } catch (error) {
        finish();
        reject(error);
      }
    });
  }
}
