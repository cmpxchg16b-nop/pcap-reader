import type { DiagnosticCollector } from './diagnostics';
import { sipMessageFrameLength } from './sip';
import { contributingSegment, reassembleTcpStreams, tcpMessageReferences } from './tcp-reassembly';
import type { ReassembledTcpStream } from './tcp-reassembly';
import type { SipInput, TcpSegment } from './types';

export function extractTcpSipInputsFromStreams(streams: ReassembledTcpStream[], diagnostics: DiagnosticCollector): SipInput[] {
  const results: SipInput[] = [];
  for (const stream of streams) {
    const { bytes, ranges } = stream;
    let offset = 0;
    while (offset < bytes.length) {
      // SIP permits CRLF keepalives between stream messages.
      if (bytes[offset] === 13 && offset + 1 < bytes.length && bytes[offset + 1] === 10) {
        offset += 2;
        continue;
      }
      const firstSegment = contributingSegment(ranges, offset);
      const input: SipInput = {
        sourceId: firstSegment.sourceId,
        sourceOrder: firstSegment.sourceOrder,
        packetIndex: firstSegment.packetIndex,
        byteOffset: firstSegment.byteOffset,
        timestamp: firstSegment.timestamp,
        fiveTuple: firstSegment.fiveTuple,
        payload: bytes.subarray(offset),
        messageOffset: offset,
      };
      const frame = sipMessageFrameLength(input);
      if (frame.status === 'not-sip') break;
      if (frame.status === 'invalid') {
        diagnostics.warning(firstSegment.sourceId, frame.code, frame.message, firstSegment.packetIndex, firstSegment.byteOffset);
        break;
      }
      if (frame.status === 'incomplete') {
        diagnostics.warning(firstSegment.sourceId, 'tcp.incompleteMessage', `TCP capture ended with ${bytes.length - offset} byte(s) of an incomplete SIP message.`, firstSegment.packetIndex, firstSegment.byteOffset);
        break;
      }
      const end = offset + frame.length;
      results.push({
        ...input,
        payload: bytes.subarray(offset, end),
        packetReferences: tcpMessageReferences(ranges, offset, end),
      });
      offset = end;
    }
  }
  return results;
}

/** Backwards-compatible adapter for callers that only have captured segments. */
export function extractTcpSipInputs(segments: TcpSegment[], diagnostics: DiagnosticCollector): SipInput[] {
  return extractTcpSipInputsFromStreams(reassembleTcpStreams(segments, diagnostics), diagnostics);
}
