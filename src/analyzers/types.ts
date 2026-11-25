export interface DataSource {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly addedAt: string;
}

export class FileDataSource implements DataSource {
  public readonly kind = 'file' as const;

  public constructor(
    public readonly id: string,
    public readonly name: string,
    public readonly size: number,
    public readonly lastModified: string,
    public readonly addedAt: string,
  ) {}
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

export type MessageKind = 'request' | 'provisional' | 'success';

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
}

export interface RtpFlow {
  id: string;
  fiveTuple: FiveTuple;
  packetCount: number;
  totalBytes: number;
  payloadTypes: number[];
  /** Synchronization sources, distinct from contributing sources. */
  ssrcs: string[];
  /** Contributing sources shown by the media summary. */
  csrcs: string[];
}

export interface MediaAnalyzeResult {
  rtpFlows: RtpFlow[];
}

export type VoIPAnalyzeResult = {
  /** Inputs covered by this result. */
  sourceIds: string[];
  /** True for built-in static data; false for a future real packet analysis. */
  synthetic: boolean;
  signalling: SignallingAnalyzeResult;
  media: MediaAnalyzeResult;
};
