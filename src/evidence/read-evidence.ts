import { FileContentUnavailableError, FileDataSource, fiveTupleKey } from '../analyzers/types';
import type { EvidenceRef, FiveTuple } from '../analyzers/types';
import { DiagnosticCollector } from '../parsers/diagnostics';
import { decodeTransportPacket } from '../parsers/packets';
import { readCapture } from '../parsers/pipeline';
import { reassembleTcpStreams } from '../parsers/tcp-reassembly';
import { comparePackets, isTcpSegment, isUdpDatagram } from '../parsers/types';
import type { PacketRecord, TcpSegment } from '../parsers/types';

export type PacketEvidenceErrorCode = 'missing-reference' | 'packet-not-found' | 'stream-not-found' | 'evidence-truncated' | 'transport-mismatch';

export class PacketEvidenceError extends Error {
  public constructor(public readonly code: PacketEvidenceErrorCode, message: string) {
    super(message);
    this.name = 'PacketEvidenceError';
  }
}

export interface EvidenceBytes {
  /** UDP protocol payload or one complete reassembled TCP message. */
  payload: Uint8Array;
  /** Captured link-layer frame; intentionally absent for TCP messages. */
  frame?: Uint8Array;
  mode: 'udp' | 'tcp';
  /** Selected RTCP submessage range within payload. */
  selectedRange?: { offset: number; length: number };
}

function requireContent(source: FileDataSource): void {
  if (!source.hasContent) throw new FileContentUnavailableError(source.id, source.name);
}

async function readPackets(sources: FileDataSource[]): Promise<PacketRecord[]> {
  const packets: PacketRecord[] = [];
  for (let index = 0; index < sources.length; index += 1) {
    const source = sources[index];
    requireContent(source);
    const diagnostics = new DiagnosticCollector();
    packets.push(...readCapture(new Uint8Array(await source.read()), source, index, diagnostics));
  }
  return packets.sort(comparePackets);
}

async function readUdpEvidence(sources: FileDataSource[], evidence: EvidenceRef): Promise<EvidenceBytes> {
  const reference = evidence.packetReferences[0];
  if (!reference) throw new PacketEvidenceError('missing-reference', 'The evidence has no captured packet reference.');
  const sourceIndex = sources.findIndex((source) => source.id === reference.sourceId);
  if (sourceIndex < 0) throw new PacketEvidenceError('packet-not-found', 'The evidence source is no longer in this project.');
  const packets = await readPackets([sources[sourceIndex]]);
  const packet = packets.find((candidate) => candidate.packetIndex === reference.packetIndex);
  if (!packet) throw new PacketEvidenceError('packet-not-found', 'The referenced frame no longer exists in the selected capture.');
  const decoded = decodeTransportPacket(packet, new DiagnosticCollector());
  if (!decoded || !isUdpDatagram(decoded)) {
    throw new PacketEvidenceError('transport-mismatch', 'The referenced frame is not the expected UDP datagram.');
  }
  const selectedRange = evidence.encapsulation === 'rtcp-compound'
    && evidence.streamOffset !== undefined && evidence.streamLength !== undefined
    ? { offset: evidence.streamOffset, length: evidence.streamLength }
    : undefined;
  if (selectedRange && selectedRange.offset + selectedRange.length > decoded.payload.length) {
    throw new PacketEvidenceError('evidence-truncated', 'The RTCP submessage range exceeds the UDP payload.');
  }
  return { payload: decoded.payload.slice(), frame: packet.data.slice(), mode: 'udp', selectedRange };
}

async function readTcpEvidence(sources: FileDataSource[], transport: FiveTuple, evidence: EvidenceRef): Promise<EvidenceBytes> {
  if (evidence.streamOffset === undefined || evidence.streamLength === undefined) {
    throw new PacketEvidenceError('missing-reference', 'The reassembled TCP message has no byte range.');
  }
  const packets = await readPackets(sources);
  const segments: TcpSegment[] = [];
  const diagnostics = new DiagnosticCollector();
  for (const packet of packets) {
    const decoded = decodeTransportPacket(packet, diagnostics);
    if (decoded && isTcpSegment(decoded)) segments.push(decoded);
  }
  const streamKey = evidence.streamKey ?? fiveTupleKey(transport);
  const stream = reassembleTcpStreams(segments, diagnostics).find((candidate) => candidate.key === streamKey);
  if (!stream) throw new PacketEvidenceError('stream-not-found', 'The referenced TCP stream could not be reassembled from the selected files.');
  const end = evidence.streamOffset + evidence.streamLength;
  if (end > stream.bytes.length) {
    throw new PacketEvidenceError('evidence-truncated', 'The reassembled TCP stream is shorter than the evidence message range.');
  }
  return { payload: stream.bytes.slice(evidence.streamOffset, end), mode: 'tcp' };
}

/** Re-reads local capture bytes only on demand; no frame or stream bytes enter persisted analysis state. */
export function readEvidenceBytes(sources: FileDataSource[], transport: FiveTuple, evidence: EvidenceRef): Promise<EvidenceBytes> {
  return transport.protocol === 'TCP' ? readTcpEvidence(sources, transport, evidence) : readUdpEvidence(sources, evidence);
}
