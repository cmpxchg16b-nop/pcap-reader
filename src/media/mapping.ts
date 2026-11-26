import type { MediaBinding, RtpFlow } from '../analyzers/types';
import { fiveTupleKey } from '../analyzers/types';
import type { MediaCodec, MediaTrackSelection } from './types';

export function normalizeMediaCodec(value: string): MediaCodec | 'telephone-event' | undefined {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalized === 'telephoneevent') return 'telephone-event';
  if (['pcma', 'alaw', 'g711alaw64k', 'g711a'].includes(normalized)) return 'PCMA';
  if (['pcmu', 'ulaw', 'g711ulaw64k', 'g711u'].includes(normalized)) return 'PCMU';
  if (normalized === 'opus') return 'OPUS';
  if (normalized === 'h264' || normalized.startsWith('h264video') || normalized.startsWith('h264generic')) return 'H264';
  return undefined;
}

export interface SignallingMappingCandidate {
  key: string;
  protocol?: MediaBinding['protocol'];
  declaredPayloadType: number;
  codec: MediaCodec;
  mediaKind: 'audio' | 'video';
  codecParameters: string[];
  binding?: MediaBinding;
}

/** Accepted offer/answer or OLC/OLCAck mappings, indexed by their declared PT rather than only by codec. */
export function signallingMappingCandidatesForFlow(flow: RtpFlow, ssrc: string, bindings: MediaBinding[], allowStaticFallback = true): SignallingMappingCandidate[] {
  const flowKey = fiveTupleKey(flow.fiveTuple);
  const candidates = new Map<string, SignallingMappingCandidate>();
  let hasSignallingEvidence = false;
  for (const binding of bindings) {
    if (binding.source === 'automatic' && binding.protocol && binding.flowKey === flowKey && binding.ssrc === ssrc
      && (binding.mediaKind === 'audio' || binding.mediaKind === 'video')) hasSignallingEvidence = true;
    if (binding.source !== 'automatic' || binding.negotiation !== 'accepted' || !binding.protocol
      || binding.flowKey !== flowKey || binding.ssrc !== ssrc || binding.declaredPayloadType === undefined
      || (binding.mediaKind !== 'audio' && binding.mediaKind !== 'video')) continue;
    const codec = normalizeMediaCodec(binding.codec);
    if (!codec || codec === 'telephone-event') continue;
    const codecParameters = binding.codecParameters ?? [];
    const key = [binding.protocol, binding.callId ?? '', binding.mediaSessionId ?? '', binding.declaredPayloadType, codec, ...codecParameters].join(':');
    if (!candidates.has(key)) candidates.set(key, {
      key,
      protocol: binding.protocol,
      declaredPayloadType: binding.declaredPayloadType,
      codec,
      mediaKind: binding.mediaKind,
      codecParameters,
      binding,
    });
  }
  if (candidates.size > 0) return Array.from(candidates.values()).sort((left, right) => left.declaredPayloadType - right.declaredPayloadType || left.key.localeCompare(right.key));
  if (hasSignallingEvidence || !allowStaticFallback) return [];

  // RFC 3551 assigns PT 0/8 statically, so these are observations rather than free-form manual choices.
  const observedTypes = flow.tracks
    ? flow.tracks.filter((track) => track.ssrc === ssrc).map((track) => track.payloadType)
    : flow.payloadTypes;
  return Array.from(new Set(observedTypes)).filter((payloadType) => payloadType === 0 || payloadType === 8).sort((left, right) => left - right)
    .map((payloadType) => ({
      key: `static:${flowKey}:${ssrc}:${payloadType}`,
      declaredPayloadType: payloadType,
      codec: payloadType === 8 ? 'PCMA' as const : 'PCMU' as const,
      mediaKind: 'audio' as const,
      codecParameters: [],
    }));
}

export function signallingCodecCandidatesForFlow(flow: RtpFlow, ssrc: string, bindings: MediaBinding[]): MediaCodec[] {
  return Array.from(new Set(signallingMappingCandidatesForFlow(flow, ssrc, bindings).map((candidate) => candidate.codec))).sort();
}

export function trackFromBinding(binding: MediaBinding): MediaTrackSelection | null {
  if (binding.status !== 'automatic' && binding.status !== 'manual') return null;
  const codec = normalizeMediaCodec(binding.codec);
  if (!codec || codec === 'telephone-event' || binding.actualPayloadType === undefined) return null;
  return {
    id: binding.id,
    flowKey: binding.flowKey,
    ssrc: binding.ssrc,
    payloadType: binding.actualPayloadType,
    declaredPayloadType: binding.declaredPayloadType,
    codecParameters: binding.codecParameters,
    kind: codec === 'H264' ? 'video' : 'audio',
    codec,
  };
}

export function defaultTrackForFlow(flow: RtpFlow, ssrc: string, bindings: MediaBinding[]): MediaTrackSelection | null {
  const key = fiveTupleKey(flow.fiveTuple);
  const relevant = bindings.filter((binding) => binding.flowKey === key && binding.ssrc === ssrc);
  const manual = relevant.find((binding) => binding.source === 'manual' && binding.status === 'manual' && binding.mediaKind !== 'telephone-event');
  const automatic = relevant.find((binding) => binding.source === 'automatic' && binding.status === 'automatic' && binding.current === true && binding.mediaKind !== 'telephone-event')
    ?? relevant.find((binding) => binding.source === 'automatic' && binding.status === 'automatic' && binding.mediaKind !== 'telephone-event');
  const bound = manual ?? automatic;
  if (bound) return trackFromBinding(bound);
  const observedTypes = flow.tracks
    ? flow.tracks.filter((track) => track.ssrc === ssrc).map((track) => track.payloadType)
    : flow.payloadTypes;
  const staticTypes = Array.from(new Set(observedTypes)).filter((payloadType) => payloadType === 0 || payloadType === 8);
  if (staticTypes.length !== 1) return null;
  return {
    id: `static:${key}:${ssrc}:${staticTypes[0]}`,
    flowKey: key,
    ssrc,
    payloadType: staticTypes[0],
    declaredPayloadType: staticTypes[0],
    kind: 'audio',
    codec: staticTypes[0] === 8 ? 'PCMA' : 'PCMU',
  };
}
