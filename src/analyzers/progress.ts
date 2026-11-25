export type AnalysisProgressPhase = 'reading' | 'decoding' | 'signalling' | 'media' | 'complete' | 'saving';

export interface AnalysisProgress {
  phase: AnalysisProgressPhase;
  filesCompleted: number;
  filesTotal: number;
  packetsRead: number;
  packetsProcessed: number;
  /** Null until all capture containers have been read. */
  packetsTotal: number | null;
  calls: number;
  flows: number;
  currentSourceName: string | null;
}

export type AnalysisProgressListener = (progress: AnalysisProgress) => void;

export function initialAnalysisProgress(filesTotal: number): AnalysisProgress {
  return {
    phase: 'reading',
    filesCompleted: 0,
    filesTotal,
    packetsRead: 0,
    packetsProcessed: 0,
    packetsTotal: null,
    calls: 0,
    flows: 0,
    currentSourceName: null,
  };
}
