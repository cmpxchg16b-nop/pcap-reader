import { fiveTupleKey } from '../analyzers/types';
import type { JsonValue, MediaPacketEvent, PacketReference, RtcpFlow } from '../analyzers/types';
import type { DiagnosticCollector } from './diagnostics';
import { packetTimestamp } from './types';
import type { UdpDatagram } from './types';

const MAX_RTCP_EVENTS = 200_000;
const PACKET_TYPES: Record<number, string> = {
  200: 'SR',
  201: 'RR',
  202: 'SDES',
  203: 'BYE',
  204: 'APP',
  205: 'RTPFB',
  206: 'PSFB',
  207: 'XR',
};

export interface RtcpPacketAnalysis {
  flows: RtcpFlow[];
  events: MediaPacketEvent[];
  complete: boolean;
}

function u16(bytes: Uint8Array, offset: number): number { return (bytes[offset] << 8) | bytes[offset + 1]; }
function u32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}
function ssrc(value: number): string { return `0x${value.toString(16).toUpperCase().padStart(8, '0')}`; }
function reference(datagram: UdpDatagram): PacketReference {
  return { sourceId: datagram.sourceId, packetIndex: datagram.packetIndex, byteOffset: datagram.byteOffset, timestamp: packetTimestamp(datagram.timestamp) };
}

function minimumLength(type: number, count: number): number {
  switch (type) {
    case 200: return 28 + count * 24;
    case 201: return 8 + count * 24;
    case 202: return 4;
    case 203: return 4 + count * 4;
    case 204: return 12;
    case 205:
    case 206: return 12;
    case 207: return 8;
    default: return 4;
  }
}

interface MutableRtcpFlow {
  fiveTuple: UdpDatagram['fiveTuple'];
  packetCount: number;
  messageCount: number;
  totalBytes: number;
  packetTypes: Set<string>;
  ssrcs: Set<string>;
  sourceIds: string[];
  firstPacket: PacketReference;
  lastPacket: PacketReference;
}

/** Extracts every RTCP submessage while retaining per-datagram flow totals independently of the event cap. */
export function extractRtcpPacketAnalysis(datagrams: UdpDatagram[], diagnostics: DiagnosticCollector): RtcpPacketAnalysis {
  const events: MediaPacketEvent[] = [];
  const flows = new Map<string, MutableRtcpFlow>();
  let complete = true;
  let limitDiagnosed = false;

  for (const datagram of datagrams) {
    const bytes = datagram.payload;
    if (bytes.length < 4 || bytes[0] >> 6 !== 2 || !PACKET_TYPES[bytes[1]]) continue;
    let offset = 0;
    let nestedIndex = 0;
    let datagramMessageCount = 0;
    const datagramTypes = new Set<string>();
    const datagramSsrcs = new Set<string>();

    while (offset < bytes.length) {
      if (offset + 4 > bytes.length) {
        diagnostics.warning(datagram.sourceId, 'rtcp.truncated', 'RTCP compound packet ends inside a submessage header.', datagram.packetIndex, datagram.byteOffset);
        break;
      }
      const first = bytes[offset];
      const type = bytes[offset + 1];
      const count = first & 0x1f;
      const name = PACKET_TYPES[type];
      if (first >> 6 !== 2 || !name) {
        diagnostics.warning(datagram.sourceId, 'rtcp.invalidType', `Unsupported RTCP version or packet type ${type}.`, datagram.packetIndex, datagram.byteOffset);
        break;
      }
      const length = (u16(bytes, offset + 2) + 1) * 4;
      if (length < minimumLength(type, count) || offset + length > bytes.length) {
        diagnostics.warning(datagram.sourceId, 'rtcp.invalidLength', `RTCP ${name} declares ${length} bytes, inconsistent with its count or datagram boundary.`, datagram.packetIndex, datagram.byteOffset);
        break;
      }
      const attributes: Record<string, JsonValue> = { packetType: type, reportCount: count, length };
      const key = fiveTupleKey(datagram.fiveTuple);
      const hints: Record<string, JsonValue> = { flowKey: key, rtcpPacketType: name, compoundIndex: nestedIndex, datagramLength: bytes.length };
      if (length >= 8) {
        const source = ssrc(u32(bytes, offset + 4));
        attributes.ssrc = source;
        hints.ssrc = source;
        datagramSsrcs.add(source);
      }
      if (type === 200 && length >= 28) {
        attributes.rtpTimestamp = u32(bytes, offset + 16);
        attributes.senderPacketCount = u32(bytes, offset + 20);
        attributes.senderOctetCount = u32(bytes, offset + 24);
      } else if (type === 202) {
        let itemOffset = offset + 8;
        while (itemOffset < offset + length && bytes[itemOffset] !== 0) {
          const itemType = bytes[itemOffset];
          const itemLength = bytes[itemOffset + 1] ?? 0;
          if (itemOffset + 2 + itemLength > offset + length) break;
          if (itemType === 1) {
            try { attributes.cname = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(itemOffset + 2, itemOffset + 2 + itemLength)); }
            catch { attributes.cname = '<invalid UTF-8>'; }
          }
          itemOffset += 2 + itemLength;
        }
      } else if (type === 203) {
        const reasonOffset = offset + 4 + count * 4;
        if (reasonOffset < offset + length) {
          const reasonLength = bytes[reasonOffset];
          if (reasonOffset + 1 + reasonLength <= offset + length) {
            try { attributes.reason = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(reasonOffset + 1, reasonOffset + 1 + reasonLength)); }
            catch { attributes.reason = '<invalid UTF-8>'; }
          }
        }
      } else if (type === 204) {
        attributes.applicationName = String.fromCharCode(...bytes.subarray(offset + 8, offset + 12));
      }

      datagramMessageCount += 1;
      datagramTypes.add(name);
      if (events.length < MAX_RTCP_EVENTS) {
        events.push({
          id: `media:rtcp:${datagram.sourceId}:${datagram.packetIndex}:${nestedIndex}`,
          layer: 'rtp-rtcp',
          protocol: 'RTCP',
          messageType: name,
          timestamp: packetTimestamp(datagram.timestamp),
          transport: datagram.fiveTuple,
          summary: `RTCP ${name}${attributes.ssrc ? ` · ${attributes.ssrc}` : ''} · ${length} B`,
          decodeStatus: type <= 204 ? 'decoded' : 'partial',
          evidence: {
            packetReferences: [reference(datagram)],
            encapsulation: 'rtcp-compound',
            fieldPath: `rtcp[${nestedIndex}]`,
            nestedIndex,
            streamOffset: offset,
            streamLength: length,
          },
          attributes,
          correlationHints: hints,
          order: {
            timestamp: datagram.timestamp,
            sourceOrder: datagram.sourceOrder,
            packetIndex: datagram.packetIndex,
            byteOffset: datagram.byteOffset,
            streamOffset: offset,
            nestedIndex,
          },
        });
      } else {
        complete = false;
        if (!limitDiagnosed) {
          diagnostics.warning(datagram.sourceId, 'media.eventsTooLarge', `Media event output reached the ${MAX_RTCP_EVENTS}-event RTCP safety limit.`, datagram.packetIndex, datagram.byteOffset);
          limitDiagnosed = true;
        }
      }
      offset += length;
      nestedIndex += 1;
    }

    if (datagramMessageCount === 0) continue;
    const key = fiveTupleKey(datagram.fiveTuple);
    const packetReference = reference(datagram);
    const flow = flows.get(key) ?? {
      fiveTuple: datagram.fiveTuple,
      packetCount: 0,
      messageCount: 0,
      totalBytes: 0,
      packetTypes: new Set<string>(),
      ssrcs: new Set<string>(),
      sourceIds: [],
      firstPacket: packetReference,
      lastPacket: packetReference,
    };
    flow.packetCount += 1;
    flow.messageCount += datagramMessageCount;
    flow.totalBytes += bytes.length;
    flow.lastPacket = packetReference;
    for (const type of datagramTypes) flow.packetTypes.add(type);
    for (const source of datagramSsrcs) flow.ssrcs.add(source);
    if (!flow.sourceIds.includes(datagram.sourceId)) flow.sourceIds.push(datagram.sourceId);
    flows.set(key, flow);
  }

  return {
    flows: Array.from(flows.entries()).map(([id, flow]) => ({
      id,
      fiveTuple: flow.fiveTuple,
      packetCount: flow.packetCount,
      messageCount: flow.messageCount,
      totalBytes: flow.totalBytes,
      packetTypes: Array.from(flow.packetTypes).sort(),
      ssrcs: Array.from(flow.ssrcs).sort(),
      sourceIds: flow.sourceIds,
      firstPacket: flow.firstPacket,
      lastPacket: flow.lastPacket,
    })),
    events,
    complete,
  };
}
