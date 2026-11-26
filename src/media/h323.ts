import type { VoIPAnalyzeResult } from '../analyzers/types';
import type { MediaExtractionSelection, MediaTrackSelection } from './types';
import { trackFromBinding } from './mapping';

export interface H323MediaSelection {
  selection: MediaExtractionSelection;
  issue?: string;
  fileStem: string;
}

export function selectH323SessionMedia(result: VoIPAnalyzeResult, sessionId: string): H323MediaSelection | null {
  const session = result.signalling.h323.business.mediaSessions.find((item) => item.id === sessionId);
  if (!session) return null;
  const call = result.signalling.h323.business.calls.find((item) => item.id === session.callId);
  const related = result.signalling.h323.business.mediaSessions.filter((item) => item.callId === session.callId
    && item.direction.sourceAddress === session.direction.sourceAddress
    && item.direction.destinationAddress === session.direction.destinationAddress
    && (item.id === session.id || session.mediaKind === 'video' && item.mediaKind === 'audio'));
  const tracks: MediaTrackSelection[] = [];
  let issue: string | undefined;
  for (const item of related) {
    const bound = result.media.bindings.filter((binding) => binding.mediaSessionId === item.id);
    const mapped = bound.map(trackFromBinding).filter((track): track is MediaTrackSelection => Boolean(track));
    if (mapped.length !== 1) {
      issue = bound.some((binding) => binding.declaredPayloadType !== undefined && binding.actualPayloadType === undefined)
        ? 'Signalling and actual RTP payload types differ or are ambiguous. Confirm the mapping from the media flow detail.'
        : 'The selected media session does not have one unambiguous supported track.';
      continue;
    }
    if (item.mediaKind === 'audio' && tracks.some((track) => track.kind === 'audio')) {
      issue = 'Multiple same-direction audio tracks are ambiguous; select them manually from the media flow detail.';
      continue;
    }
    tracks.push(mapped[0]);
  }
  const flowKeys = new Set(related.map((item) => item.id));
  const sourceIds = new Set(result.media.bindings.filter((binding) => flowKeys.has(binding.mediaSessionId ?? '')).flatMap((binding) => result.media.rtpFlows.find((flow) => flow.id === binding.flowKey)?.sourceIds ?? []));
  const sources = result.sourceIds.filter((id) => sourceIds.has(id));
  return {
    selection: { tracks, telephoneEvents: [], sourceIds: sources.length ? sources : result.sourceIds },
    issue,
    fileStem: `${call?.id ?? 'h323-call'}-${session.direction.sourceAddress}-${session.direction.destinationAddress}-${session.mediaKind}`,
  };
}
