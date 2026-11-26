import type { WorkerSourceInput } from './capture-worker-protocol';
import type { MediaContainer, MediaExtractionSelection, MediaDiagnostic, MediaTaskState, MediaSegmentHealth, MediaSegmentStatus, MediaPlaybackContainer, MediaPlaybackMode } from '../media/types';

export interface MediaExportRequestOptions {
  container: Exclude<MediaContainer, 'fmp4'>;
  mode: 'video' | 'audio';
  fileStem: string;
}

export interface MediaWorkerStart {
  type: 'start';
  taskId: string;
  operation: 'playback' | 'export';
  sources: WorkerSourceInput[];
  selection: MediaExtractionSelection;
  playbackMode?: MediaPlaybackMode;
  exportOptions?: MediaExportRequestOptions;
}
export interface MediaWorkerCancel { type: 'cancel'; taskId: string }
export type MediaWorkerRequest = MediaWorkerStart | MediaWorkerCancel;

export interface MediaTrackSummary {
  id: string;
  kind: 'audio' | 'video';
  codec: string;
  actualPayloadType: number;
  declaredPayloadType?: number;
  sampleCount: number;
  durationMs: number;
  inputPacketCount: number;
  duplicatePacketCount: number;
  discardedPacketCount: number;
  sequenceGapCount: number;
  missingPacketCount: number;
  telephoneEventSequenceCount: number;
  payloadByteCount: number;
  status: MediaSegmentStatus;
  segments: MediaSegmentHealth[];
}

export interface MediaTaskSummary {
  tracks: MediaTrackSummary[];
  diagnostics: MediaDiagnostic[];
  telephoneEventCount: number;
  packetsExamined: number;
  matchedPacketCount: number;
  playback?: {
    mode: MediaPlaybackMode;
    container: MediaPlaybackContainer;
    mimeType: string;
    durationMs: number;
  };
  output?: {
    fileName: string;
    mimeType: string;
    byteLength: number;
    trackList: string[];
    omittedAudioReason?: string;
  };
}

export interface MediaPlaybackWireCandidate {
  container: MediaPlaybackContainer;
  mimeType: string;
  durationMs: number;
  initialization?: ArrayBuffer;
  fragments: Array<{ trackId: number; sequence: number; data: ArrayBuffer }>;
}

export type MediaWorkerResponse =
  | { taskId: string; type: 'state'; state: MediaTaskState; packetsExamined?: number }
  | { taskId: string; type: 'playback-candidates'; candidates: MediaPlaybackWireCandidate[] }
  | { taskId: string; type: 'export-start'; fileName: string; mimeType: string }
  | { taskId: string; type: 'export-chunk'; index: number; data: ArrayBuffer }
  | { taskId: string; type: 'complete'; summary: MediaTaskSummary }
  | { taskId: string; type: 'error'; error: { code: string; message: string; trackId?: string; sourceId?: string; sourceName?: string } };

export function mediaError(error: unknown): { code: string; message: string; trackId?: string; sourceId?: string; sourceName?: string } {
  const value = error as { code?: string; message?: string; trackId?: string; sourceId?: string; sourceName?: string };
  return {
    code: value.code ?? 'media-failed',
    message: value.message ?? String(error),
    trackId: value.trackId,
    sourceId: value.sourceId,
    sourceName: value.sourceName,
  };
}
