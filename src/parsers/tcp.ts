import { fiveTupleKey } from '../analyzers/types';
import type { PacketReference } from '../analyzers/types';
import type { DiagnosticCollector } from './diagnostics';
import { sipMessageFrameLength } from './sip';
import { comparePackets, packetTimestamp } from './types';
import type { SipInput, TcpSegment } from './types';

const TCP_SYN = 0x02;
const MAX_TCP_STREAM_BYTES = 16 * 1024 * 1024;

interface PositionedSegment {
  segment: TcpSegment;
  start: number;
  end: number;
}

function relativeSequence(sequence: number, origin: number): number {
  const delta = (sequence - origin) >>> 0;
  return delta < 0x80000000 ? delta : delta - 0x100000000;
}

function streamOrigin(segments: TcpSegment[]): number {
  const syn = segments.find((segment) => (segment.flags & TCP_SYN) !== 0);
  if (syn) return (syn.sequenceNumber + 1) >>> 0;
  const withPayload = segments.filter((segment) => segment.payload.length > 0);
  let origin = withPayload[0].sequenceNumber;
  for (const segment of withPayload.slice(1)) {
    if (relativeSequence(segment.sequenceNumber, origin) < 0) origin = segment.sequenceNumber;
  }
  return origin;
}

function reference(segment: TcpSegment): PacketReference {
  return {
    sourceId: segment.sourceId,
    packetIndex: segment.packetIndex,
    byteOffset: segment.byteOffset,
    timestamp: packetTimestamp(segment.timestamp),
  };
}

function messageReferences(ranges: PositionedSegment[], start: number, end: number): PacketReference[] {
  const references = new Map<string, PacketReference>();
  for (const range of ranges) {
    if (range.start >= end || range.end <= start) continue;
    const value = reference(range.segment);
    references.set(`${value.sourceId}:${value.packetIndex}`, value);
  }
  return Array.from(references.values());
}

/**
 * Reassembles one directional TCP connection. The origin is SYN+1 when present, otherwise the
 * earliest observed sequence in the capture window. Only a contiguous, byte-consistent prefix is parsed.
 */
export function extractTcpSipInputs(segments: TcpSegment[], diagnostics: DiagnosticCollector): SipInput[] {
  const streams = new Map<string, TcpSegment[]>();
  for (const segment of segments) {
    const key = fiveTupleKey(segment.fiveTuple);
    const stream = streams.get(key) ?? [];
    stream.push(segment);
    streams.set(key, stream);
  }
  const results: SipInput[] = [];

  for (const streamSegments of streams.values()) {
    streamSegments.sort(comparePackets);
    if (!streamSegments.some((segment) => segment.payload.length > 0)) continue;
    const origin = streamOrigin(streamSegments);
    const positioned: PositionedSegment[] = [];
    for (const segment of streamSegments) {
      if (segment.payload.length === 0) continue;
      const payloadSequence = (segment.sequenceNumber + ((segment.flags & TCP_SYN) !== 0 ? 1 : 0)) >>> 0;
      const start = relativeSequence(payloadSequence, origin);
      if (start < 0) {
        diagnostics.warning(segment.sourceId, 'tcp.gap', 'TCP payload predates the selected stream origin and was not combined.', segment.packetIndex, segment.byteOffset);
        continue;
      }
      positioned.push({ segment, start, end: start + segment.payload.length });
    }
    if (positioned.length === 0) continue;
    const maximumEnd = Math.max(...positioned.map((item) => item.end));
    const first = streamSegments[0];
    if (maximumEnd > MAX_TCP_STREAM_BYTES) {
      diagnostics.warning(first.sourceId, 'tcp.streamTooLarge', `Directional TCP stream requires ${maximumEnd} bytes; the 16 MiB safety limit was applied.`, first.packetIndex, first.byteOffset);
      continue;
    }
    positioned.sort((left, right) => left.start - right.start || comparePackets(left.segment, right.segment));
    const bytes = new Uint8Array(maximumEnd);
    const acceptedRanges: PositionedSegment[] = [];
    let contiguous = 0;
    for (const range of positioned) {
      if (range.start > contiguous) {
        diagnostics.warning(range.segment.sourceId, 'tcp.gap', `Missing ${range.start - contiguous} TCP byte(s) before sequence offset ${range.start}; later data was not parsed.`, range.segment.packetIndex, range.segment.byteOffset);
        break;
      }
      let conflicting = false;
      const overlapEnd = Math.min(contiguous, range.end);
      for (let index = range.start; index < overlapEnd; index += 1) {
        if (bytes[index] !== range.segment.payload[index - range.start]) {
          diagnostics.error(range.segment.sourceId, 'tcp.overlapConflict', 'Retransmitted/overlapping TCP bytes differ from the first captured copy; the ambiguous suffix was not parsed.', range.segment.packetIndex, range.segment.byteOffset);
          conflicting = true;
          break;
        }
      }
      if (conflicting) break;
      acceptedRanges.push(range);
      if (range.end > contiguous) {
        bytes.set(range.segment.payload.subarray(contiguous - range.start), contiguous);
        contiguous = range.end;
      }
    }
    if (contiguous === 0 || acceptedRanges.length === 0) continue;

    let offset = 0;
    while (offset < contiguous) {
      // SIP permits CRLF keepalives between stream messages.
      if (bytes[offset] === 13 && offset + 1 < contiguous && bytes[offset + 1] === 10) {
        offset += 2;
        continue;
      }
      const firstRange = acceptedRanges.find((range) => range.start <= offset && range.end > offset) ?? acceptedRanges[0];
      const firstSegment = firstRange.segment;
      const input: SipInput = {
        sourceId: firstSegment.sourceId,
        sourceOrder: firstSegment.sourceOrder,
        packetIndex: firstSegment.packetIndex,
        byteOffset: firstSegment.byteOffset,
        timestamp: firstSegment.timestamp,
        fiveTuple: firstSegment.fiveTuple,
        payload: bytes.subarray(offset, contiguous),
        messageOffset: offset,
      };
      const frame = sipMessageFrameLength(input);
      if (frame.status === 'not-sip') break;
      if (frame.status === 'invalid') {
        diagnostics.warning(firstSegment.sourceId, frame.code, frame.message, firstSegment.packetIndex, firstSegment.byteOffset);
        break;
      }
      if (frame.status === 'incomplete') {
        diagnostics.warning(firstSegment.sourceId, 'tcp.incompleteMessage', `TCP capture ended with ${contiguous - offset} byte(s) of an incomplete SIP message.`, firstSegment.packetIndex, firstSegment.byteOffset);
        break;
      }
      const end = offset + frame.length;
      results.push({
        ...input,
        payload: bytes.subarray(offset, end),
        packetReferences: messageReferences(acceptedRanges, offset, end),
      });
      offset = end;
    }
  }
  return results;
}
