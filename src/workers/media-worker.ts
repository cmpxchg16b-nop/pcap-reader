import { FileDataSource } from '../analyzers/types';
import { extractMediaSamples } from '../media/extract';
import { createMediaExport } from '../media/exporters';
import { createFragmentedMp4 } from '../media/mp4';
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
    const fmp4 = createFragmentedMp4(extraction);
    const initialization = exactArrayBuffer(fmp4.initialization);
    post({ taskId: request.taskId, type: 'playback-init', mimeType: fmp4.mimeType, durationMs: fmp4.durationMs, data: initialization }, [initialization]);
    for (const fragment of fmp4.fragments) {
      const data = exactArrayBuffer(fragment.data);
      post({ taskId: request.taskId, type: 'playback-fragment', sequence: fragment.sequence, trackId: fragment.trackId, data }, [data]);
    }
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
