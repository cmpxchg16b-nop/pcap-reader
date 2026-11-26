import { FileDataSource } from '../analyzers/types';
import { extractMediaSamples } from '../media/extract';
import { createMediaExport } from '../media/exporters';
import { createMediaPlaybackCandidates } from '../media/playback';
import { MediaProcessingError } from '../media/types';
import type { MediaExtractionResult, MediaTaskState } from '../media/types';
import type { MediaWorkerRequest, MediaWorkerResponse, MediaTaskSummary } from './media-worker-protocol';
import { mediaError } from './media-worker-protocol';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<MediaWorkerRequest>) => void) | null;
  postMessage: (message: MediaWorkerResponse, transfer?: Transferable[]) => void;
};
let activeTask: string | null = null;

function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}
function post(message: MediaWorkerResponse, transfer: ArrayBuffer[] = []): void {
  if (activeTask === message.taskId) scope.postMessage(message, transfer);
}
function state(taskId: string, value: MediaTaskState, packetsExamined?: number): void { post({ taskId, type: 'state', state: value, packetsExamined }); }
function summarize(extraction: MediaExtractionResult): MediaTaskSummary {
  return {
    tracks: extraction.tracks.map((track) => ({
      id: track.selection.id,
      kind: track.selection.kind,
      codec: track.selection.codec,
      actualPayloadType: track.selection.payloadType,
      declaredPayloadType: track.selection.declaredPayloadType,
      sampleCount: track.samples.length,
      durationMs: track.durationMs,
      inputPacketCount: track.inputPacketCount,
      duplicatePacketCount: track.duplicatePacketCount,
      discardedPacketCount: track.discardedPacketCount,
      sequenceGapCount: track.sequenceGapCount,
      missingPacketCount: track.missingPacketCount,
      telephoneEventSequenceCount: track.telephoneEventSequenceCount,
      payloadByteCount: track.payloadByteCount,
      status: track.status ?? 'complete',
      segments: track.segments ?? [],
    })),
    diagnostics: extraction.diagnostics,
    telephoneEventCount: extraction.telephoneEvents.length,
    packetsExamined: extraction.packetsExamined,
    matchedPacketCount: extraction.matchedPacketCount,
  };
}

async function run(request: Extract<MediaWorkerRequest, { type: 'start' }>): Promise<void> {
  const sources = request.sources.map((source) => new FileDataSource(source.id, source.name, source.size, source.lastModified, source.addedAt, source.file));
  state(request.taskId, 'extracting');
  const extraction = await extractMediaSamples(sources, request.selection, (packetsExamined) => {
    if (activeTask !== request.taskId) throw new MediaProcessingError('cancelled', 'The media task was cancelled.');
    state(request.taskId, 'extracting', packetsExamined);
  });
  if (activeTask !== request.taskId) return;
  state(request.taskId, 'remuxing');
  const summary = summarize(extraction);
  if (request.operation === 'playback') {
    const mode = request.playbackMode ?? (extraction.tracks.some((track) => track.selection.kind === 'video')
      ? extraction.tracks.some((track) => track.selection.kind === 'audio') ? 'video-audio' : 'video' : 'audio');
    const candidates = createMediaPlaybackCandidates(extraction, mode);
    if (candidates.length === 0) throw new MediaProcessingError('playback-no-candidates', 'No container candidate can be created for the selected tracks.');
    const transfers: ArrayBuffer[] = [];
    const wireCandidates = candidates.map((candidate) => ({
      container: candidate.container,
      mimeType: candidate.mimeType,
      durationMs: candidate.durationMs,
      initialization: candidate.initialization ? exactArrayBuffer(candidate.initialization) : undefined,
      fragments: candidate.fragments.map((fragment) => {
        const data = exactArrayBuffer(fragment.data);
        transfers.push(data);
        return { trackId: fragment.trackId, sequence: fragment.sequence, data };
      }),
    }));
    for (const candidate of wireCandidates) if (candidate.initialization) transfers.push(candidate.initialization);
    post({ taskId: request.taskId, type: 'playback-candidates', candidates: wireCandidates }, transfers);
  } else {
    if (!request.exportOptions) throw new MediaProcessingError('export-options-missing', 'Export container and track mode are required.');
    const output = createMediaExport(extraction, request.exportOptions);
    post({ taskId: request.taskId, type: 'export-start', fileName: output.fileName, mimeType: output.mimeType });
    output.chunks.forEach((chunk, index) => {
      const data = exactArrayBuffer(chunk);
      post({ taskId: request.taskId, type: 'export-chunk', index, data }, [data]);
    });
    summary.output = { fileName: output.fileName, mimeType: output.mimeType, byteLength: output.byteLength, trackList: output.trackList, omittedAudioReason: output.omittedAudioReason };
  }
  post({ taskId: request.taskId, type: 'complete', summary });
}

scope.onmessage = (event) => {
  if (event.data.type === 'cancel') {
    if (activeTask === event.data.taskId) activeTask = null;
    return;
  }
  activeTask = event.data.taskId;
  void run(event.data).catch((error: unknown) => {
    post({ taskId: event.data.taskId, type: 'error', error: mediaError(error) });
  });
};
