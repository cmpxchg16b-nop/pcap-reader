import type { AnalysisProgress } from '../analyzers/progress';
import type { VoIPAnalyzeResult } from '../analyzers/types';

export interface WorkerSourceInput {
  id: string;
  name: string;
  size: number;
  lastModified: string;
  addedAt: string;
  file: File;
}

export interface CaptureWorkerRequest {
  type: 'analyze';
  sources: WorkerSourceInput[];
}

export interface SerializedAnalysisError {
  name: string;
  message: string;
  code?: string;
  sourceId?: string;
  sourceName?: string;
}

export type CaptureWorkerResponse =
  | { type: 'progress'; progress: AnalysisProgress }
  | { type: 'result'; result: VoIPAnalyzeResult }
  | { type: 'error'; error: SerializedAnalysisError };
