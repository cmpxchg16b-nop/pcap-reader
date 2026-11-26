import type { MediaBinding, RtpFlow } from '../analyzers/types';
import { fiveTupleKey } from '../analyzers/types';
import type { MediaCodec, MediaTrackSelection } from './types';

/** Codecs recognized as signalling facts, independently of the remux/playback whitelist. */
export type SignallingCodec = MediaCodec | 'G722' | 'G7221' | 'G723' | 'G728' | 'G729' | 'G729A' | 'G729B' | 'G729AB'
  | 'GSM' | 'GSM-HR' | 'GSM-EFR' | 'AMR' | 'AMR-WB' | 'ILBC' | 'AAC' | 'L16' | 'CN'
  | 'H261' | 'H263' | 'H263-1998' | 'H263-2000' | 'H265' | 'MPEG4' | 'VP8' | 'VP9' | 'AV1' | 'telephone-event';

export function normalizeSignallingCodec(value: string): SignallingCodec | undefined {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalized === 'telephoneevent') return 'telephone-event';
  if (['pcma', 'alaw', 'g711alaw64k', 'g711a'].includes(normalized)) return 'PCMA';
  if (['pcmu', 'ulaw', 'g711ulaw64k', 'g711u'].includes(normalized)) return 'PCMU';
  if (normalized === 'opus') return 'OPUS';
  if (normalized === 'h264' || normalized.startsWith('h264video') || normalized.startsWith('h264generic')) return 'H264';
  if (['h265', 'hevc'].includes(normalized) || normalized.startsWith('h265video')) return 'H265';
  if (['mpeg4', 'mpeg4part2', 'mp4v', 'mp4ves'].includes(normalized)) return 'MPEG4';
  if (normalized === 'h261' || normalized.startsWith('h261video')) return 'H261';
  if (normalized === 'h263' || normalized.startsWith('h263video')) return 'H263';
  if (normalized === 'h2631998' || normalized === 'h263plus' || normalized === 'h263p') return 'H263-1998';
  if (normalized === 'h2632000' || normalized === 'h263plusplus' || normalized === 'h263pp') return 'H263-2000';
  if (['g722', 'g72264k', 'g72256k', 'g72248k'].includes(normalized)) return 'G722';
  if (normalized === 'g7221') return 'G7221';
  if (normalized === 'g723' || normalized === 'g7231') return 'G723';
  if (normalized === 'g728') return 'G728';
  if (normalized === 'g729') return 'G729';
  if (normalized === 'g729a' || normalized === 'g729annexa') return 'G729A';
  if (normalized === 'g729b' || normalized === 'g729wannexb') return 'G729B';
  if (normalized === 'g729ab' || normalized === 'g729annexawannexb') return 'G729AB';
  if (normalized === 'gsm' || normalized === 'gsmfullrate') return 'GSM';
  if (normalized === 'gsmhalfrate') return 'GSM-HR';
  if (normalized === 'gsmenhancedfullrate' || normalized === 'gsmefr') return 'GSM-EFR';
  if (normalized === 'amr' || normalized === 'amrnb') return 'AMR';
  if (normalized === 'amrwb' || normalized === 'g7222') return 'AMR-WB';
  if (normalized === 'ilbc') return 'ILBC';
  if (['aac', 'aacld', 'mpeg4generic', 'mp4alatm'].includes(normalized)) return 'AAC';
  if (normalized === 'l16') return 'L16';
  if (normalized === 'cn' || normalized === 'rfc3389') return 'CN';
  if (normalized === 'vp8' || normalized === 'vp9' || normalized === 'av1') return normalized.toUpperCase() as 'VP8' | 'VP9' | 'AV1';
  return undefined;
}

/** Only codecs with a real extraction/remux implementation may become playable track selections. */
export function normalizeMediaCodec(value: string): MediaCodec | 'telephone-event' | undefined {
  const codec = normalizeSignallingCodec(value);
  if (codec === 'PCMA' || codec === 'PCMU' || codec === 'OPUS' || codec === 'H264' || codec === 'telephone-event') return codec;
  return undefined;
}

/** Static RTP/AVP assignments relevant to H.245 data types (RFC 3551). */
export function staticPayloadTypeForSignallingCodec(value: string): number | undefined {
  const codec = normalizeSignallingCodec(value);
  const assignments: Partial<Record<SignallingCodec, number>> = {
    PCMU: 0, GSM: 3, G723: 4, PCMA: 8, G722: 9, G728: 15,
    G729: 18, G729A: 18, G729B: 18, G729AB: 18, H261: 31, H263: 34,
  };
  return codec ? assignments[codec] : undefined;
}

export interface SignallingMappingCandidate {
  key: string;
  protocol?: MediaBinding['protocol'];
  declaredPayloadType: number;
  codec: SignallingCodec;
  mediaKind: 'audio' | 'video';
  codecParameters: string[];
  playable: boolean;
  binding?: MediaBinding;
}

/** Accepted and proposed offer/answer or OLC/OLCAck mappings, indexed by declared PT. */
export function signallingMappingCandidatesForFlow(flow: RtpFlow, ssrc: string, bindings: MediaBinding[], allowStaticFallback = true): SignallingMappingCandidate[] {
  const flowKey = fiveTupleKey(flow.fiveTuple);
  const candidates = new Map<string, SignallingMappingCandidate>();
  const fallbackCandidates = new Map<string, SignallingMappingCandidate>();
  let hasSignallingEvidence = false;
  for (const binding of bindings) {
    if (binding.source === 'automatic' && binding.protocol && binding.flowKey === flowKey && binding.ssrc === ssrc
      && (binding.mediaKind === 'audio' || binding.mediaKind === 'video')) hasSignallingEvidence = true;
    if (binding.source !== 'automatic' || binding.negotiation === 'rejected' || !binding.protocol
      || binding.flowKey !== flowKey || binding.ssrc !== ssrc || binding.declaredPayloadType === undefined
      || (binding.mediaKind !== 'audio' && binding.mediaKind !== 'video')) continue;
    const codec = normalizeSignallingCodec(binding.codec);
    if (!codec || codec === 'telephone-event') continue;
    const codecParameters = binding.codecParameters ?? [];
    const key = [binding.protocol, binding.callId ?? '', binding.mediaSessionId ?? '', binding.declaredPayloadType, codec, ...codecParameters].join(':');
    const target = binding.reviewReason === 'unmatched-media-flow' ? fallbackCandidates : candidates;
    if (!target.has(key)) target.set(key, {
      key,
      protocol: binding.protocol,
      declaredPayloadType: binding.declaredPayloadType,
      codec,
      mediaKind: binding.mediaKind,
      codecParameters,
      playable: normalizeMediaCodec(codec) !== undefined,
      binding,
    });
  }
  const sorted = (items: Map<string, SignallingMappingCandidate>) => Array.from(items.values())
    .sort((left, right) => left.declaredPayloadType - right.declaredPayloadType || left.key.localeCompare(right.key));
  if (candidates.size > 0) return sorted(candidates);
  if (fallbackCandidates.size > 0) return sorted(fallbackCandidates);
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
      playable: true,
    }));
}

export function signallingCodecCandidatesForFlow(flow: RtpFlow, ssrc: string, bindings: MediaBinding[]): SignallingCodec[] {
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
