export type MediaCodec = 'H264' | 'PCMA' | 'PCMU' | 'OPUS';
export type PlayableMediaKind = 'audio' | 'video';
export type MediaContainer = 'fmp4' | 'mp4' | 'mkv' | 'wav' | 'ogg';
export type MediaPlaybackMode = 'video-audio' | 'video' | 'audio';
export type MediaPlaybackContainer = 'fmp4' | 'webm' | 'wav' | 'ogg';

export interface MediaTrackSelection {
  id: string;
  flowKey: string;
  ssrc: string;
  payloadType: number;
  declaredPayloadType?: number;
  codecParameters?: string[];
  kind: PlayableMediaKind;
  codec: MediaCodec;
}

export interface TelephoneEventSelection {
  flowKey: string;
  ssrc: string;
  payloadType: number;
}

export interface MediaExtractionSelection {
  tracks: MediaTrackSelection[];
  telephoneEvents: TelephoneEventSelection[];
  sourceIds: string[];
  startTimestamp?: number;
  endTimestamp?: number;
  /** Preferred half-open upper bound for one negotiation generation. */
  endTimestampExclusive?: number;
}

export interface RtpPayloadPacket {
  sourceId: string;
  timestamp: number;
  sourceOrder: number;
  packetIndex: number;
  byteOffset: number;
  sequence: number;
  extendedSequence: number;
  rtpTimestamp: number;
  payloadType: number;
  marker: boolean;
  payload?: Uint8Array;
}

export interface MediaDiagnostic {
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  trackId?: string;
  sourceId?: string;
  packetIndex?: number;
}

export interface H264TrackConfig {
  profileIdc: number;
  constraintFlags: number;
  levelIdc: number;
  codec: string;
  width: number;
  height: number;
  sps: Uint8Array;
  pps: Uint8Array;
}

export interface MediaSample {
  /** Compressed bytes: AVCC-length-prefixed H.264 NALs, raw G.711, or raw Opus. */
  data: Uint8Array;
  /** Capture-arrival-based presentation time relative to this track's first sample. */
  presentationTimeMs: number;
  durationMs: number;
  captureTimestamp: number;
  rtpTimestamp: number;
  keyframe: boolean;
  /** Number of encoded source samples (G.711 bytes or Opus 48 kHz sample duration). */
  sourceSampleCount: number;
  configurationId?: string;
  segmentId?: string;
}

export type MediaSegmentStatus = 'complete' | 'degraded' | 'partial' | 'unplayable';
export interface MediaSegmentHealth {
  segmentId: string;
  trackId: string;
  mappingGeneration: string;
  configurationGeneration?: string;
  timelineGeneration: string;
  status: MediaSegmentStatus;
  usableSamples: number;
  droppedSamples: number;
  firstUsableCaptureTime?: number;
  lastUsableCaptureTime?: number;
  diagnostics: MediaDiagnostic[];
}

export interface MediaTrackSamples {
  selection: MediaTrackSelection;
  clockRate: 8000 | 48000 | 1000000;
  samples: MediaSample[];
  config?: H264TrackConfig;
  /** Distinct in-band configurations retained as evidence for local recovery and diagnostics. */
  configurations?: H264TrackConfig[];
  segments?: MediaSegmentHealth[];
  status?: MediaSegmentStatus;
  firstCaptureTimestamp?: number;
  lastCaptureTimestamp?: number;
  durationMs: number;
  inputPacketCount: number;
  duplicatePacketCount: number;
  discardedPacketCount: number;
  sequenceGapCount: number;
  missingPacketCount: number;
  telephoneEventSequenceCount: number;
  payloadByteCount: number;
}

export interface DtmfEventObservation {
  flowKey: string;
  ssrc: string;
  payloadType: number;
  event: number;
  end: boolean;
  volume: number;
  duration: number;
  rtpTimestamp: number;
  captureTimestamp: number;
}

export interface MediaExtractionResult {
  tracks: MediaTrackSamples[];
  telephoneEvents: DtmfEventObservation[];
  diagnostics: MediaDiagnostic[];
  filesRead: number;
  packetsExamined: number;
  matchedPacketCount: number;
}

export type MediaTaskState = 'idle' | 'checking' | 'extracting' | 'remuxing' | 'appending' | 'ready' | 'playing' | 'ended' | 'unsupported' | 'failed' | 'cancelled' | 'needs-files';

export class MediaProcessingError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
    public readonly trackId?: string,
  ) {
    super(message);
    this.name = 'MediaProcessingError';
  }
}
