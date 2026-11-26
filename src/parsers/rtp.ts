import { fiveTupleKey } from '../analyzers/types';
import type { MediaPacketEvent, PacketReference, RtpFlow } from '../analyzers/types';
import type { DiagnosticCollector } from './diagnostics';
import { comparePackets, packetTimestamp } from './types';
import type { UdpDatagram } from './types';

const MAX_RTP_EVENTS = 200_000;

export interface RtpHeader {
  payloadType: number;
  marker: boolean;
  sequence: number;
  timestamp: number;
  ssrc: number;
  csrcs: number[];
  payloadOffset: number;
  payloadEnd: number;
}

interface RtpCandidate {
  datagram: UdpDatagram;
  header: RtpHeader;
}

export interface RtpPacketAnalysis {
  flows: RtpFlow[];
  events: MediaPacketEvent[];
  complete: boolean;
}

function u32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function sourceIdentifier(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;
}

/** Returns null for non-RTP/RTCP, a reason for malformed RTP-like data, or a validated header. */
export function parseRtpHeader(payload: Uint8Array): { header?: RtpHeader; error?: string } {
  if (payload.length < 2 || payload[0] >> 6 !== 2) return {};
  // RFC 5761 reserves the RTCP packet-type byte range to avoid RTP/RTCP mux ambiguity.
  if (payload[1] >= 192 && payload[1] <= 223) return {};
  if (payload.length < 12) return { error: 'RTP version-2 packet is shorter than the 12-byte fixed header.' };
  const contributingCount = payload[0] & 0x0f;
  const hasExtension = (payload[0] & 0x10) !== 0;
  const hasPadding = (payload[0] & 0x20) !== 0;
  const csrcs: number[] = [];
  let headerLength = 12 + contributingCount * 4;
  if (headerLength > payload.length) return { error: 'RTP CSRC list exceeds the UDP payload.' };
  for (let index = 0; index < contributingCount; index += 1) csrcs.push(u32(payload, 12 + index * 4));
  if (hasExtension) {
    if (headerLength + 4 > payload.length) return { error: 'RTP extension header is truncated.' };
    const extensionWords = (payload[headerLength + 2] << 8) | payload[headerLength + 3];
    headerLength += 4 + extensionWords * 4;
    if (headerLength > payload.length) return { error: 'RTP extension data exceeds the UDP payload.' };
  }
  let payloadEnd = payload.length;
  if (hasPadding) {
    const paddingLength = payload[payload.length - 1];
    if (paddingLength === 0 || paddingLength > payload.length - headerLength) {
      return { error: 'RTP padding is zero or exceeds the remaining packet payload.' };
    }
    payloadEnd -= paddingLength;
  }
  return {
    header: {
      payloadType: payload[1] & 0x7f,
      marker: (payload[1] & 0x80) !== 0,
      sequence: (payload[2] << 8) | payload[3],
      timestamp: u32(payload, 4),
      ssrc: u32(payload, 8),
      csrcs,
      payloadOffset: headerLength,
      payloadEnd,
    },
  };
}

function hasContinuity(candidates: RtpCandidate[]): boolean {
  for (let index = 1; index < candidates.length; index += 1) {
    const previous = candidates[index - 1].header;
    const current = candidates[index].header;
    const sequenceDelta = (current.sequence - previous.sequence) & 0xffff;
    const timestampDelta = (current.timestamp - previous.timestamp) >>> 0;
    // Multiple packets may share a video timestamp, so zero is valid; large backward jumps are not.
    if (sequenceDelta >= 1 && sequenceDelta <= 100 && timestampDelta < 0x80000000) return true;
  }
  return false;
}

function packetReference(candidate: RtpCandidate): PacketReference {
  return {
    sourceId: candidate.datagram.sourceId,
    packetIndex: candidate.datagram.packetIndex,
    byteOffset: candidate.datagram.byteOffset,
    timestamp: packetTimestamp(candidate.datagram.timestamp),
  };
}

export function extractRtpPacketAnalysis(datagrams: UdpDatagram[], diagnostics: DiagnosticCollector): RtpPacketAnalysis {
  const groups = new Map<string, RtpCandidate[]>();
  for (const datagram of datagrams) {
    const parsed = parseRtpHeader(datagram.payload);
    if (parsed.error) {
      diagnostics.warning(datagram.sourceId, 'rtp.invalid', parsed.error, datagram.packetIndex, datagram.byteOffset);
      continue;
    }
    if (!parsed.header) continue;
    const candidate = { datagram, header: parsed.header };
    const key = JSON.stringify([fiveTupleKey(datagram.fiveTuple), parsed.header.ssrc]);
    const group = groups.get(key) ?? [];
    group.push(candidate);
    groups.set(key, group);
  }

  const accepted: RtpCandidate[] = [];
  for (const candidates of groups.values()) {
    candidates.sort((left, right) => comparePackets(left.datagram, right.datagram));
    if (candidates.length >= 2 && hasContinuity(candidates)) {
      accepted.push(...candidates);
    } else {
      const first = candidates[0].datagram;
      diagnostics.info(
        first.sourceId,
        'rtp.lowConfidence',
        `${candidates.length} structurally valid RTP candidate(s) lacked same-SSRC sequence/timestamp continuity and were not counted.`,
        first.packetIndex,
        first.byteOffset,
      );
    }
  }
  accepted.sort((left, right) => comparePackets(left.datagram, right.datagram));

  const flows = new Map<string, { candidates: RtpCandidate[]; tuple: UdpDatagram['fiveTuple'] }>();
  const events: MediaPacketEvent[] = [];
  let complete = true;
  let limitDiagnosed = false;
  for (const candidate of accepted) {
    const datagram = candidate.datagram;
    const key = fiveTupleKey(datagram.fiveTuple);
    const flow = flows.get(key) ?? { candidates: [], tuple: datagram.fiveTuple };
    flow.candidates.push(candidate);
    flows.set(key, flow);
    const source = sourceIdentifier(candidate.header.ssrc);
    if (events.length < MAX_RTP_EVENTS) {
      events.push({
        id: `media:rtp:${datagram.sourceId}:${datagram.packetIndex}`,
        layer: 'rtp-rtcp',
        protocol: 'RTP',
        messageType: 'RTP',
        timestamp: packetTimestamp(datagram.timestamp),
        transport: datagram.fiveTuple,
        summary: `RTP · PT ${candidate.header.payloadType} · Seq ${candidate.header.sequence} · ${source}`,
        decodeStatus: 'decoded',
        evidence: { packetReferences: [packetReference(candidate)], encapsulation: 'udp' },
        attributes: {
          payloadType: candidate.header.payloadType,
          marker: candidate.header.marker,
          sequenceNumber: candidate.header.sequence,
          rtpTimestamp: candidate.header.timestamp,
          ssrc: source,
          csrcs: candidate.header.csrcs.map(sourceIdentifier),
          packetLength: datagram.payload.length,
        },
        correlationHints: {
          flowKey: key,
          payloadType: candidate.header.payloadType,
          sequenceNumber: candidate.header.sequence,
          rtpTimestamp: candidate.header.timestamp,
          ssrc: source,
          callAssociation: 'unknown',
        },
        order: {
          timestamp: datagram.timestamp,
          sourceOrder: datagram.sourceOrder,
          packetIndex: datagram.packetIndex,
          byteOffset: datagram.byteOffset,
          streamOffset: 0,
          nestedIndex: 0,
        },
      });
    } else {
      complete = false;
      if (!limitDiagnosed) {
        diagnostics.warning(datagram.sourceId, 'media.eventsTooLarge', `Media event output reached the ${MAX_RTP_EVENTS}-event RTP safety limit.`, datagram.packetIndex, datagram.byteOffset);
        limitDiagnosed = true;
      }
    }
  }

  const flowResults = Array.from(flows.entries()).map(([key, flow]) => {
    const payloadTypes = new Set<number>();
    const ssrcs = new Set<number>();
    const csrcs = new Set<number>();
    const sourceIds: string[] = [];
    const tracks = new Map<string, {
      ssrc: number;
      payloadType: number;
      packetCount: number;
      totalBytes: number;
      first: RtpCandidate;
      last: RtpCandidate;
    }>();
    let totalBytes = 0;
    for (const candidate of flow.candidates) {
      payloadTypes.add(candidate.header.payloadType);
      ssrcs.add(candidate.header.ssrc);
      for (const csrc of candidate.header.csrcs) csrcs.add(csrc);
      if (!sourceIds.includes(candidate.datagram.sourceId)) sourceIds.push(candidate.datagram.sourceId);
      totalBytes += candidate.datagram.payload.length;
      const trackKey = `${candidate.header.ssrc}:${candidate.header.payloadType}`;
      const track = tracks.get(trackKey);
      if (track) {
        track.packetCount += 1;
        track.totalBytes += candidate.datagram.payload.length;
        track.last = candidate;
      } else {
        tracks.set(trackKey, {
          ssrc: candidate.header.ssrc,
          payloadType: candidate.header.payloadType,
          packetCount: 1,
          totalBytes: candidate.datagram.payload.length,
          first: candidate,
          last: candidate,
        });
      }
    }
    return {
      id: key,
      fiveTuple: flow.tuple,
      packetCount: flow.candidates.length,
      totalBytes,
      payloadTypes: Array.from(payloadTypes).sort((left, right) => left - right),
      ssrcs: Array.from(ssrcs).sort((left, right) => left - right).map(sourceIdentifier),
      csrcs: Array.from(csrcs).sort((left, right) => left - right).map(sourceIdentifier),
      tracks: Array.from(tracks.values())
        .sort((left, right) => left.ssrc - right.ssrc || left.payloadType - right.payloadType)
        .map((track) => ({
          ssrc: sourceIdentifier(track.ssrc),
          payloadType: track.payloadType,
          packetCount: track.packetCount,
          totalBytes: track.totalBytes,
          firstPacket: packetReference(track.first),
          lastPacket: packetReference(track.last),
        })),
      sourceIds,
      firstPacket: packetReference(flow.candidates[0]),
      lastPacket: packetReference(flow.candidates[flow.candidates.length - 1]),
      recognition: {
        confidence: 'heuristic',
        reasons: ['version-2', 'valid-cc-extension-padding-boundaries', 'same-ssrc-sequence-timestamp-continuity'],
      },
    } satisfies RtpFlow;
  });
  return { flows: flowResults, events, complete };
}

export function extractRtpFlows(datagrams: UdpDatagram[], diagnostics: DiagnosticCollector): RtpFlow[] {
  return extractRtpPacketAnalysis(datagrams, diagnostics).flows;
}
