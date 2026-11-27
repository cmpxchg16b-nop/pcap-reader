import type {
  MediaBinding,
  MediaBindingReviewReason,
  RtpFlow,
  RtpTrackObservation,
  SignallingMessage,
  SipCall,
} from './types';
import { fiveTupleKey } from './types';
import { normalizeMediaCodec } from '../media/mapping';
import { normalizeNetworkAddress } from '../network-address';

type MediaKind = 'audio' | 'video';
type SdpDirection = 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive';

interface SdpPayload {
  payloadType: number;
  codec: string;
  clockRate?: number;
  channels?: number;
  fmtp: string[];
  mapped: boolean;
}

interface SdpMedia {
  index: number;
  kind: MediaKind;
  port: number;
  address?: string;
  direction: SdpDirection;
  ssrcs: string[];
  payloads: SdpPayload[];
}

interface ParsedSdp {
  message: SignallingMessage;
  media: SdpMedia[];
}

interface ResolvedMedia extends SdpMedia {
  callId: string;
  transactionId: string;
  evidenceRefs: string[];
  fromOffer: boolean;
  answered: boolean;
  negotiated: boolean;
  current: boolean;
  segmentId: string;
  segmentStart: number;
  segmentEnd?: number;
}

interface ObservationCandidate {
  observation: RtpTrackObservation;
  payload?: SdpPayload;
}

function stableId(prefix: string, value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${prefix}:${hash.toString(16).padStart(8, '0')}:${value.length.toString(16)}`;
}

function ssrcIdentifier(value: string): string | undefined {
  if (!/^\d{1,10}$/.test(value)) return undefined;
  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric) || numeric > 0xffffffff) return undefined;
  return `0x${numeric.toString(16).toUpperCase().padStart(8, '0')}`;
}

function connectionAddress(value: string): string | undefined {
  const match = /^IN\s+IP[46]\s+(\S+)$/i.exec(value.trim());
  if (!match) return undefined;
  return normalizeNetworkAddress(match[1].split('/')[0]);
}

function staticCodec(payloadType: number): string | undefined {
  if (payloadType === 0) return 'PCMU';
  if (payloadType === 8) return 'PCMA';
  return undefined;
}

/** Parses only SDP fields that can contribute explicit media-mapping evidence. */
export function parseSdpMessage(message: SignallingMessage): ParsedSdp | null {
  if (!message.body || !/(?:^|\r?\n)v=0(?:\r?\n|$)/.test(message.body)) return null;
  const lines = message.body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let sessionAddress: string | undefined;
  let sessionDirection: SdpDirection = 'sendrecv';
  let current: SdpMedia | undefined;
  const media: SdpMedia[] = [];
  const rtpmaps = new Map<number, { codec: string; clockRate?: number; channels?: number }>();
  const fmtps = new Map<number, string[]>();

  const flush = () => {
    if (!current) return;
    current.payloads = current.payloads.map((payload) => ({
      ...payload,
      ...rtpmaps.get(payload.payloadType),
      codec: rtpmaps.get(payload.payloadType)?.codec ?? staticCodec(payload.payloadType) ?? 'unknown',
      mapped: rtpmaps.has(payload.payloadType) || staticCodec(payload.payloadType) !== undefined,
      fmtp: fmtps.get(payload.payloadType) ?? [],
    }));
    media.push(current);
    rtpmaps.clear();
    fmtps.clear();
  };

  for (const line of lines) {
    if (line.startsWith('c=')) {
      const address = connectionAddress(line.slice(2));
      if (current) current.address = address;
      else sessionAddress = address;
      continue;
    }
    const direction = /^a=(sendrecv|sendonly|recvonly|inactive)\s*$/i.exec(line)?.[1].toLowerCase() as SdpDirection | undefined;
    if (direction) {
      if (current) current.direction = direction;
      else sessionDirection = direction;
      continue;
    }
    const mediaMatch = /^m=(audio|video)\s+(\d+)\s+\S+\s+(.+)$/i.exec(line);
    if (mediaMatch) {
      flush();
      const payloadTypes = mediaMatch[3].split(/\s+/).map((value) => /^\d{1,3}$/.test(value) ? Number(value) : -1)
        .filter((value) => value >= 0 && value <= 127);
      current = {
        index: media.length,
        kind: mediaMatch[1].toLowerCase() as MediaKind,
        port: Number(mediaMatch[2]),
        address: sessionAddress,
        direction: sessionDirection,
        ssrcs: [],
        payloads: payloadTypes.map((payloadType) => ({ payloadType, codec: staticCodec(payloadType) ?? 'unknown', fmtp: [], mapped: staticCodec(payloadType) !== undefined })),
      };
      continue;
    }
    if (!current) continue;
    const rtpmap = /^a=rtpmap:(\d{1,3})\s+([^\s/]+)(?:\/(\d+))?(?:\/(\d+))?/i.exec(line);
    if (rtpmap) {
      const payloadType = Number(rtpmap[1]);
      if (payloadType <= 127) rtpmaps.set(payloadType, {
        codec: rtpmap[2],
        clockRate: rtpmap[3] ? Number(rtpmap[3]) : undefined,
        channels: rtpmap[4] ? Number(rtpmap[4]) : undefined,
      });
      continue;
    }
    const fmtp = /^a=fmtp:(\d{1,3})\s+(.+)$/i.exec(line);
    if (fmtp) {
      const payloadType = Number(fmtp[1]);
      const entries = fmtps.get(payloadType) ?? [];
      entries.push(fmtp[2]);
      fmtps.set(payloadType, entries);
      continue;
    }
    const ssrc = /^a=ssrc:(\d{1,10})(?:\s|$)/i.exec(line);
    if (ssrc) {
      const identifier = ssrcIdentifier(ssrc[1]);
      if (identifier && !current.ssrcs.includes(identifier)) current.ssrcs.push(identifier);
    }
  }
  flush();
  return { message, media };
}

function cseq(message: SignallingMessage): { number: number; method: string } | undefined {
  const match = /^\s*(\d+)\s+([A-Za-z]+)/.exec(message.headers.CSeq ?? '');
  return match ? { number: Number(match[1]), method: match[2].toUpperCase() } : undefined;
}

function resolveNegotiations(call: SipCall): ResolvedMedia[] {
  const parsed = call.messages.map(parseSdpMessage).filter((item): item is ParsedSdp => Boolean(item?.media.length));
  const offers: ParsedSdp[] = [];
  const answers = new Map<string, ParsedSdp>();
  const responseOffers = new Map<string, ParsedSdp>();

  for (const item of parsed) {
    const sequence = cseq(item.message);
    if (!sequence) {
      offers.push(item);
      continue;
    }
    if (item.message.kind === 'request' && sequence.method !== 'ACK') {
      offers.push(item);
      continue;
    }
    if (item.message.kind === 'request' && sequence.method === 'ACK') {
      const response = Array.from(responseOffers.values()).reverse().find((candidate) => cseq(candidate.message)?.number === sequence.number);
      if (response) {
        answers.set(response.message.id, item);
        responseOffers.delete(response.message.id);
      } else offers.push(item);
      continue;
    }
    const offer = [...offers].reverse().find((candidate) => {
      const candidateCseq = cseq(candidate.message);
      return !answers.has(candidate.message.id) && candidateCseq?.number === sequence.number && candidateCseq.method === sequence.method;
    });
    if (offer) answers.set(offer.message.id, item);
    else {
      offers.push(item);
      responseOffers.set(item.message.id, item);
    }
  }

  const resolved: ResolvedMedia[] = [];
  for (const offer of offers) {
    const answer = answers.get(offer.message.id);
    for (const offered of offer.media) {
      const answered = answer?.media[offered.index];
      const accepted = answer !== undefined && answered !== undefined && answered.port !== 0 && answered.direction !== 'inactive';
      const selectedPayloads = accepted && answered
        ? offered.payloads.filter((payload) => answered.payloads.some((item) => item.payloadType === payload.payloadType))
        : offered.payloads;
      const timingMessage = accepted ? answer ?? offer : offer;
      const parsedStart = Date.parse(timingMessage.message.timestamp ?? call.startedAt);
      const common = {
        callId: call.callId,
        transactionId: offer.message.id,
        evidenceRefs: answer ? [offer.message.id, answer.message.id] : [offer.message.id],
        answered: answered !== undefined,
        negotiated: accepted,
        current: false,
        segmentId: stableId('sip-segment', `${call.callId}:${offer.message.id}`),
        segmentStart: Number.isFinite(parsedStart) ? parsedStart : 0,
      };
      resolved.push({ ...offered, ...common, fromOffer: true, payloads: selectedPayloads });
      if (answered) resolved.push({ ...answered, ...common, fromOffer: false, payloads: answered.payloads });
    }
  }
  const transactionOrder = new Map<string, number>();
  const transactionStarts = new Map<string, number>();
  const latestAccepted = new Map<number, { transactionId: string; order: number }>();
  for (const media of resolved) {
    if (!transactionOrder.has(media.transactionId)) {
      transactionOrder.set(media.transactionId, transactionOrder.size);
      transactionStarts.set(media.transactionId, media.segmentStart);
    }
    const order = transactionOrder.get(media.transactionId)!;
    if (media.answered && (latestAccepted.get(media.index)?.order ?? -1) <= order) {
      latestAccepted.set(media.index, { transactionId: media.transactionId, order });
    }
  }
  return resolved.map((media) => {
    const order = transactionOrder.get(media.transactionId)!;
    const nextStart = transactionStarts.get(Array.from(transactionOrder.entries()).find(([, value]) => value === order + 1)?.[0] ?? '');
    return {
      ...media,
      current: media.negotiated && latestAccepted.get(media.index)?.transactionId === media.transactionId,
      segmentEnd: nextStart !== undefined && nextStart > media.segmentStart ? nextStart : undefined,
    };
  });
}

function observations(flow: RtpFlow): RtpTrackObservation[] {
  if (flow.tracks) return flow.tracks;
  return flow.ssrcs.flatMap((ssrc) => flow.payloadTypes.map((payloadType) => ({
    ssrc,
    payloadType,
    packetCount: flow.packetCount,
    totalBytes: flow.totalBytes,
    firstPacket: flow.firstPacket,
    lastPacket: flow.lastPacket,
  })));
}

function hasAddress(address: string | undefined): address is string {
  return Boolean(address && address !== '0.0.0.0' && address !== '::');
}

function rtpEvidence(observation: RtpTrackObservation): string[] {
  const packet = observation.firstPacket;
  return packet ? [`rtp:${packet.sourceId}:${packet.packetIndex}`] : [];
}

function makeBinding(
  media: ResolvedMedia,
  flow: RtpFlow,
  candidate: ObservationCandidate,
  status: MediaBinding['status'],
  reviewReason?: MediaBindingReviewReason,
): MediaBinding {
  const flowKey = fiveTupleKey(flow.fiveTuple);
  const codec = candidate.payload?.codec ?? 'unknown';
  const normalized = normalizeMediaCodec(codec);
  const telephoneEvent = normalized === 'telephone-event';
  const mediaKind = telephoneEvent ? 'telephone-event' : media.kind;
  const declaredPayloadType = candidate.payload?.payloadType;
  const actualPayloadType = candidate.observation.payloadType;
  const finalStatus = status === 'automatic' && (!normalized || (mediaKind !== 'telephone-event' && normalized === 'telephone-event'))
    ? 'needs-review' : status;
  const finalReason = finalStatus === status ? reviewReason : normalized ? reviewReason : candidate.payload?.mapped ? 'unsupported-codec' : 'unmapped-dynamic-pt';
  return {
    id: stableId('media-binding', ['sip', media.callId, media.segmentId, media.index, flowKey, candidate.observation.ssrc, declaredPayloadType ?? '', actualPayloadType, mediaKind, codec].join(':')),
    source: finalStatus === 'unknown' ? 'unknown' : 'automatic',
    status: finalStatus,
    protocol: 'sip',
    negotiation: media.negotiated ? 'accepted' : 'proposed',
    current: media.current,
    segmentId: media.segmentId,
    segmentStart: media.segmentStart,
    segmentEnd: media.segmentEnd,
    reviewReason: finalReason,
    callId: media.callId,
    mediaSessionId: stableId('sip-media', `${media.callId}:${media.evidenceRefs.join(',')}:${media.index}`),
    flowKey,
    ssrc: candidate.observation.ssrc,
    mediaKind,
    codec,
    codecParameters: candidate.payload?.fmtp ?? [],
    declaredPayloadType,
    actualPayloadType,
    actualPayloadTypes: flow.payloadTypes,
    evidenceRefs: Array.from(new Set([...media.evidenceRefs, ...rtpEvidence(candidate.observation)])).sort(),
  };
}

function candidatesForMedia(media: ResolvedMedia, flow: RtpFlow): ObservationCandidate[] {
  const available = observations(flow).filter((observation) => media.ssrcs.length === 0 || media.ssrcs.includes(observation.ssrc));
  const candidates = media.payloads.flatMap((payload) => available
    .filter((observation) => observation.payloadType === payload.payloadType)
    .map((observation) => ({ observation, payload })));
  if (candidates.length > 0) return candidates;
  const declaredPayloads: Array<SdpPayload | undefined> = media.payloads.length > 0 ? media.payloads : [undefined];
  return available.flatMap((observation) => declaredPayloads.map((payload) => ({ observation, payload })));
}

function bindResolvedMedia(media: ResolvedMedia, flows: RtpFlow[]): MediaBinding[] {
  if (media.port === 0 || media.direction === 'inactive' || media.direction === 'sendonly') return [];
  const addressKnown = hasAddress(media.address);
  const matched = flows.filter((flow) => flow.fiveTuple.destinationPort === media.port
    && (!addressKnown || flow.fiveTuple.destinationAddress === media.address));
  if (matched.length === 0) return [];
  const bindings: MediaBinding[] = [];
  for (const flow of matched) {
    const candidates = candidatesForMedia(media, flow);
    if (candidates.length === 0) continue;
    const distinctPayloads = new Set(candidates.filter((candidate) => candidate.payload
      && candidate.observation.payloadType === candidate.payload.payloadType
      && normalizeMediaCodec(candidate.payload.codec) !== 'telephone-event').map((candidate) => candidate.payload?.payloadType));
    for (const candidate of candidates) {
      const isExact = candidate.payload !== undefined && candidate.observation.payloadType === candidate.payload.payloadType;
      let status: MediaBinding['status'] = 'automatic';
      let reason: MediaBindingReviewReason | undefined;
      if (!media.negotiated) { status = 'needs-review'; reason = 'missing-acknowledgement'; }
      else if (!addressKnown) { status = 'needs-review'; reason = 'missing-media-address'; }
      else if (matched.length > 1) { status = 'needs-review'; reason = 'multiple-flow-candidates'; }
      else if (!isExact) { status = 'needs-review'; reason = candidate.payload ? 'pt-mismatch' : 'multiple-track-candidates'; }
      else if (distinctPayloads.size > 1) { status = 'needs-review'; reason = 'multiple-track-candidates'; }
      else if (candidates.filter((item) => item.payload?.payloadType === candidate.payload?.payloadType).length > 1 && media.ssrcs.length === 0) {
        status = 'needs-review'; reason = 'multiple-ssrc-candidates';
      } else if (!candidate.payload?.mapped) { status = 'unknown'; reason = 'unmapped-dynamic-pt'; }
      else if (!normalizeMediaCodec(candidate.payload.codec)) { status = 'needs-review'; reason = 'unsupported-codec'; }
      bindings.push(makeBinding(media, flow, candidate, status, reason));
    }
  }
  return bindings;
}

/**
 * An unanswered or inactive/rejected offer can still supply manual mapping evidence.
 * It never becomes an automatic track and never replaces an existing direct binding.
 */
function bindProposedMediaFallback(media: ResolvedMedia, flows: RtpFlow[], existing: MediaBinding[]): MediaBinding[] {
  if (!media.fromOffer || media.negotiated || media.port === 0 || media.direction === 'inactive' || media.direction === 'sendonly') return [];
  const boundTracks = new Set(existing.map((binding) => [binding.flowKey, binding.ssrc, binding.actualPayloadType].join(':')));
  const bindings: MediaBinding[] = [];
  for (const flow of flows) {
    const flowKey = fiveTupleKey(flow.fiveTuple);
    const candidates = candidatesForMedia(media, flow)
      .filter((candidate) => !boundTracks.has([flowKey, candidate.observation.ssrc, candidate.observation.payloadType].join(':')));
    for (const candidate of candidates) bindings.push(makeBinding(media, flow, candidate, 'needs-review', 'unmatched-media-flow'));
  }
  return bindings;
}

/** Pure SIP Call-ID/dialog-scoped projection. It never uses global PT similarity as an automatic binding. */
export function buildSipMediaBindings(calls: SipCall[], flows: RtpFlow[]): MediaBinding[] {
  const resolved = calls.flatMap((call) => resolveNegotiations(call));
  const direct = resolved.flatMap((media) => bindResolvedMedia(media, flows));
  const uniqueDirect = Array.from(new Map(direct.map((binding) => [binding.id, binding])).values());
  const all = [...uniqueDirect, ...resolved.flatMap((media) => bindProposedMediaFallback(media, flows, uniqueDirect))];
  const unique = Array.from(new Map(all.map((binding) => [binding.id, binding])).values());
  const byTrack = new Map<string, MediaBinding[]>();
  for (const binding of unique.filter((item) => item.status === 'automatic')) {
    const key = [binding.flowKey, binding.ssrc, binding.actualPayloadType, binding.mediaKind].join(':');
    const group = byTrack.get(key) ?? [];
    group.push(binding);
    byTrack.set(key, group);
  }
  for (const group of byTrack.values()) {
    if (new Set(group.map((binding) => binding.callId)).size <= 1) continue;
    for (const binding of group) {
      binding.status = 'needs-review';
      binding.reviewReason = 'multiple-track-candidates';
    }
  }
  return unique.sort((left, right) => left.id.localeCompare(right.id));
}
