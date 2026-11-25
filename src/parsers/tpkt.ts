import type { FiveTuple, PacketReference } from '../analyzers/types';
import type { DiagnosticCollector } from './diagnostics';
import { contributingSegment, tcpMessageReferences } from './tcp-reassembly';
import type { ReassembledTcpStream } from './tcp-reassembly';

export interface TpktFrame {
  sourceId: string;
  sourceOrder: number;
  packetIndex: number;
  byteOffset: number;
  timestamp: number;
  transport: FiveTuple & { protocol: 'TCP' };
  payload: Uint8Array;
  streamKey: string;
  streamOffset: number;
  streamLength: number;
  packetReferences: PacketReference[];
}

export function isH225Candidate(stream: ReassembledTcpStream): boolean {
  const tuple = stream.fiveTuple;
  if (tuple.sourcePort === 1720 || tuple.destinationPort === 1720) return true;
  if (stream.bytes.length < 8 || stream.bytes[0] !== 3 || stream.bytes[1] !== 0) return false;
  const length = (stream.bytes[2] << 8) | stream.bytes[3];
  return length >= 8 && stream.bytes[4] === 0x08;
}

export function extractTpktFrames(
  stream: ReassembledTcpStream,
  diagnostics: DiagnosticCollector,
  diagnosticPrefix: 'h323.h225' | 'h323.h245',
): TpktFrame[] {
  const frames: TpktFrame[] = [];
  let offset = 0;
  while (offset < stream.bytes.length) {
    const segment = contributingSegment(stream.ranges, offset);
    if (stream.bytes.length - offset < 4) {
      diagnostics.warning(segment.sourceId, `${diagnosticPrefix}.tpktIncomplete`, 'TCP capture ended inside a TPKT header.', segment.packetIndex, segment.byteOffset);
      break;
    }
    const version = stream.bytes[offset];
    const reserved = stream.bytes[offset + 1];
    const declaredLength = (stream.bytes[offset + 2] << 8) | stream.bytes[offset + 3];
    if (version !== 3 || reserved !== 0 || declaredLength < 4) {
      diagnostics.warning(segment.sourceId, `${diagnosticPrefix}.tpktInvalid`, `Invalid TPKT version, reserved byte, or declared length ${declaredLength}.`, segment.packetIndex, segment.byteOffset);
      break;
    }
    const end = offset + declaredLength;
    if (end > stream.bytes.length) {
      diagnostics.warning(segment.sourceId, `${diagnosticPrefix}.tpktIncomplete`, `TPKT declares ${declaredLength} bytes but only ${stream.bytes.length - offset} contiguous bytes are available.`, segment.packetIndex, segment.byteOffset);
      break;
    }
    frames.push({
      sourceId: segment.sourceId,
      sourceOrder: segment.sourceOrder,
      packetIndex: segment.packetIndex,
      byteOffset: segment.byteOffset,
      timestamp: segment.timestamp,
      transport: stream.fiveTuple,
      payload: stream.bytes.subarray(offset + 4, end),
      streamKey: stream.key,
      streamOffset: offset,
      streamLength: declaredLength,
      packetReferences: tcpMessageReferences(stream.ranges, offset, end),
    });
    offset = end;
  }
  return frames;
}
