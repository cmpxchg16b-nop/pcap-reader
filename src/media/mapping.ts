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
    kind: codec === 'H264' ? 'video' : 'audio',
    codec,
  };
}

export function defaultTrackForFlow(flow: RtpFlow, ssrc: string, bindings: MediaBinding[]): MediaTrackSelection | null {
  const key = fiveTupleKey(flow.fiveTuple);
  const relevant = bindings.filter((binding) => binding.flowKey === key && binding.ssrc === ssrc);
  const manual = relevant.find((binding) => binding.source === 'manual' && binding.status === 'manual' && binding.mediaKind !== 'telephone-event');
  const automatic = relevant.find((binding) => binding.source === 'automatic' && binding.status === 'automatic' && binding.mediaKind !== 'telephone-event');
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
