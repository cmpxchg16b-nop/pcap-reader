import type { H323BusinessResult } from './h323-business';

export type MediaBindingSource = 'automatic' | 'manual' | 'unknown';
export type MediaBindingStatus = 'automatic' | 'manual' | 'needs-review' | 'stale' | 'unknown';
export type MediaBindingProtocol = 'sip' | 'h323';
export type MediaBindingReviewReason =
  | 'pt-mismatch'
  | 'multiple-flow-candidates'
  | 'multiple-ssrc-candidates'
  | 'multiple-track-candidates'
  | 'missing-media-address'
  | 'missing-acknowledgement'
  | 'unmatched-media-flow'
  | 'unsupported-codec'
  | 'unmapped-dynamic-pt'
  | 'inactive-or-rejected'
  | 'stale-input';

export interface MediaBinding {
  id: string;
  source: MediaBindingSource;
  status: MediaBindingStatus;
  protocol?: MediaBindingProtocol;
  /** Whether the signalling parameters were merely proposed or accepted by the peer. */
  negotiation?: 'proposed' | 'accepted' | 'rejected';
  /** Prefer the newest accepted channel during mid-call changes; historical bindings remain available by session ID. */
  current?: boolean;
  /** Negotiation generation and its half-open capture-time window in milliseconds. */
  segmentId?: string;
  segmentStart?: number;
  segmentEnd?: number;
  reviewReason?: MediaBindingReviewReason;
  inputSnapshot?: string;
  projectId?: string;
  callId?: string;
  mediaSessionId?: string;
  flowKey: string;
  ssrc: string;
  mediaKind: 'audio' | 'video' | 'telephone-event' | 'unknown';
  codec: string;
  /** Raw codec parameters from signalling, such as H.264 profile-level-id and packetization-mode. */
  codecParameters?: string[];
  declaredPayloadType?: number;
  actualPayloadType?: number;
  actualPayloadTypes: number[];
  evidenceRefs: string[];
}

export interface DataSource {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly addedAt: string;
}

export class FileContentUnavailableError extends Error {
  public readonly code = 'file-content-unavailable' as const;

  public constructor(
    public readonly sourceId: string,
    public readonly sourceName: string,
  ) {
    super(`File content is no longer available for "${sourceName}". Select the file again before analyzing.`);
    this.name = 'FileContentUnavailableError';
  }
}

export interface FileDataSourceMetadata {
  id: string;
  kind: 'file';
  name: string;
  size: number;
  lastModified: string;
  addedAt: string;
}

export class FileDataSource implements DataSource {
  public readonly kind = 'file' as const;
  readonly #file?: File;

  public constructor(
    public readonly id: string,
    public readonly name: string,
    public readonly size: number,
    public readonly lastModified: string,
    public readonly addedAt: string,
    file?: File,
  ) {
    this.#file = file;
  }

  public get hasContent(): boolean {
    return this.#file !== undefined;
  }

  /** Structured-cloneable browser handle for Worker transfer; never included in toJSON(). */
  public get runtimeFile(): File | undefined {
    return this.#file;
  }

  /** Reads browser-owned bytes only when requested; no bytes are copied into workspace state. */
  public async read(): Promise<ArrayBuffer> {
    if (!this.#file) throw new FileContentUnavailableError(this.id, this.name);
    return this.#file.arrayBuffer();
  }

  /** Explicit persistence boundary for JSON.stringify(localStorage). */
  public toJSON(): FileDataSourceMetadata {
    return {
      id: this.id,
      kind: this.kind,
      name: this.name,
      size: this.size,
      lastModified: this.lastModified,
      addedAt: this.addedAt,
    };
  }
}

export interface FiveTuple {
  protocol: string;
  sourceAddress: string;
  sourcePort: number;
  destinationAddress: string;
  destinationPort: number;
}

/** Stable entity key for a directional flow; display text is not an identity. */
export function fiveTupleKey(tuple: FiveTuple): string {
  return JSON.stringify([
    tuple.protocol,
    tuple.sourceAddress,
    tuple.sourcePort,
    tuple.destinationAddress,
    tuple.destinationPort,
  ]);
}

export type MessageKind = 'request' | 'provisional' | 'success' | 'error';

export interface SignallingMessage {
  id: string;
  sequence: number;
  time: string;
  method: string;
  kind: MessageKind;
  sourceId: string;
  transport: FiveTuple;
  headers: Record<string, string>;
  body?: string;
  /** Full capture timestamp; time remains the compact UI representation. */
  timestamp?: string;
  startLine?: string;
  statusCode?: number;
  /** Zero-based packet index within the source capture. */
  packetIndex?: number;
  /** Absolute offset of the captured link-layer frame in the source file. */
  byteOffset?: number;
  /** All TCP segments contributing to this message; empty/undefined for a single UDP datagram. */
  packetReferences?: PacketReference[];
  /** Exact datagram or reassembled TCP message bytes used by the packet inspector. */
  evidence?: EvidenceRef;
}

export interface SipCall {
  id: string;
  callId: string;
  from: string;
  to: string;
  startedAt: string;
  transport: string;
  messages: SignallingMessage[];
}

export interface SipSignallingAnalyzeResult {
  calls: SipCall[];
}

export interface SignallingAnalyzeResult {
  sip: SipSignallingAnalyzeResult;
  h323: { events: H323SignallingEvent[]; business: H323BusinessResult };
}

export interface PacketReference {
  sourceId: string;
  packetIndex: number;
  byteOffset: number;
  timestamp: string;
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type ProtocolLayer = 'ras' | 'h225' | 'h245' | 'rtp-rtcp';
export type DecodeStatus = 'decoded' | 'partial' | 'unsupported';
export type EvidenceEncapsulation = 'udp' | 'sip-tcp' | 'tpkt-tcp' | 'h225-h245Control' | 'rtcp-compound';

export interface EvidenceRef {
  packetReferences: PacketReference[];
  encapsulation: EvidenceEncapsulation;
  streamKey?: string;
  streamOffset?: number;
  streamLength?: number;
  fieldPath?: string;
  nestedIndex?: number;
}

export interface ProtocolEventOrder {
  timestamp: number;
  sourceOrder: number;
  packetIndex: number;
  byteOffset: number;
  streamOffset: number;
  nestedIndex: number;
}

export interface ProtocolEvent {
  id: string;
  layer: ProtocolLayer;
  protocol: 'H.225.0 RAS' | 'H.225.0' | 'H.245' | 'RTP' | 'RTCP';
  messageType: string;
  timestamp: string;
  transport: FiveTuple;
  summary: string;
  decodeStatus: DecodeStatus;
  evidence: EvidenceRef;
  attributes: Record<string, JsonValue>;
  correlationHints: Record<string, JsonValue>;
  order: ProtocolEventOrder;
}

export type H323SignallingEvent = ProtocolEvent & { layer: 'ras' | 'h225' | 'h245' };
export type MediaPacketEvent = ProtocolEvent & { layer: 'rtp-rtcp'; protocol: 'RTP' | 'RTCP' };

export function compareProtocolEvents(left: ProtocolEvent, right: ProtocolEvent): number {
  return left.order.timestamp - right.order.timestamp
    || left.order.sourceOrder - right.order.sourceOrder
    || left.order.packetIndex - right.order.packetIndex
    || left.order.byteOffset - right.order.byteOffset
    || left.order.streamOffset - right.order.streamOffset
    || left.order.nestedIndex - right.order.nestedIndex
    || left.id.localeCompare(right.id);
}

export interface RtpRecognition {
  confidence: 'heuristic';
  reasons: string[];
}

export interface RtpTrackObservation {
  ssrc: string;
  payloadType: number;
  packetCount: number;
  /** Complete RTP packet bytes, including headers, extensions and padding. */
  totalBytes: number;
  firstPacket?: PacketReference;
  lastPacket?: PacketReference;
}

export interface RtpFlow {
  id: string;
  fiveTuple: FiveTuple;
  packetCount: number;
  /** Sum of complete RTP packet lengths, including RTP headers, extensions and padding. */
  totalBytes: number;
  payloadTypes: number[];
  /** Synchronization sources, distinct from contributing sources. */
  ssrcs: string[];
  /** Contributing sources shown by the media summary. */
  csrcs: string[];
  /** Complete per-SSRC/PT observations; independent of the capped packetEvents list. */
  tracks?: RtpTrackObservation[];
  sourceIds?: string[];
  firstPacket?: PacketReference;
  lastPacket?: PacketReference;
  recognition?: RtpRecognition;
}

export interface RtcpFlow {
  id: string;
  fiveTuple: FiveTuple;
  /** UDP datagrams containing at least one valid RTCP submessage. */
  packetCount: number;
  /** Individual RTCP submessages, including compound-packet members. */
  messageCount: number;
  /** Complete RTCP datagram payload bytes, including compound submessage headers. */
  totalBytes: number;
  packetTypes: string[];
  ssrcs: string[];
  sourceIds: string[];
  firstPacket: PacketReference;
  lastPacket: PacketReference;
}

export interface MediaSegmentAnalysis {
  id: string;
  protocol?: MediaBindingProtocol;
  callId?: string;
  startTimestamp?: number;
  endTimestampExclusive?: number;
  current: boolean;
  bindingIds: string[];
}

export interface MediaAnalyzeResult {
  rtpFlows: RtpFlow[];
  rtcpFlows: RtcpFlow[];
  packetEvents: MediaPacketEvent[];
  bindings: MediaBinding[];
  /** Negotiation generations available independently for mapping, playback and export. */
  mediaSegments?: MediaSegmentAnalysis[];
}

export interface AnalysisCoverage {
  h323EventsComplete: boolean;
  mediaPacketEventsComplete: boolean;
}

export type DiagnosticSeverity = 'info' | 'warning' | 'error';

export interface AnalysisDiagnostic {
  severity: DiagnosticSeverity;
  code: string;
  sourceId: string;
  packetIndex?: number;
  byteOffset?: number;
  /** Stable English fallback and developer-facing detail; console output localizes known codes. */
  message: string;
}

export type VoIPAnalyzeResult = {
  /** Inputs covered by this result. */
  sourceIds: string[];
  /** True only for built-in static data; real capture analysis is always false. */
  synthetic: boolean;
  signalling: SignallingAnalyzeResult;
  media: MediaAnalyzeResult;
  /** Non-fatal, source- and packet-addressable diagnostics. */
  diagnostics: AnalysisDiagnostic[];
  coverage: AnalysisCoverage;
};

function emptyBusiness(): H323BusinessResult {
  return { endpoints: [], gatekeepers: [], registrations: [], calls: [], capabilitySets: [], mediaSessions: [], events: [], issues: [] };
}

/** Restore defaults at the persistence boundary; old saved results remain readable. */
export function withAnalysisResultDefaults(result: VoIPAnalyzeResult): VoIPAnalyzeResult {
  const h323 = result.signalling?.h323;
  return {
    ...result,
    signalling: {
      ...result.signalling,
      sip: result.signalling?.sip ?? { calls: [] },
      h323: {
        events: h323?.events ?? [],
        business: { ...emptyBusiness(), ...h323?.business },
      },
    },
    media: {
      ...result.media,
      rtpFlows: result.media?.rtpFlows ?? [],
      rtcpFlows: result.media?.rtcpFlows ?? [],
      packetEvents: result.media?.packetEvents ?? [],
      bindings: result.media?.bindings ?? [],
      mediaSegments: result.media?.mediaSegments ?? [],
    },
    diagnostics: result.diagnostics ?? [],
    coverage: result.coverage ?? { h323EventsComplete: true, mediaPacketEventsComplete: true },
  };
}
