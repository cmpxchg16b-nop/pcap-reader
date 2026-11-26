import type { MediaBinding, MediaSegmentAnalysis } from '../analyzers/types';
import type { MediaExtractionSelection } from './types';

export type MediaSegmentWindow = MediaSegmentAnalysis;

export const FULL_MEDIA_SEGMENT_ID = 'full';

/** Groups binding generations without using capped RTP presentation events. */
export function collectMediaSegments(bindings: MediaBinding[]): MediaSegmentWindow[] {
  const segments = new Map<string, MediaSegmentWindow & { openEnded: boolean }>();
  for (const binding of bindings) {
    if (!binding.segmentId) continue;
    const existing = segments.get(binding.segmentId);
    if (!existing) {
      segments.set(binding.segmentId, {
        id: binding.segmentId,
        protocol: binding.protocol,
        callId: binding.callId,
        startTimestamp: binding.segmentStart,
        endTimestampExclusive: binding.segmentEnd,
        current: binding.current === true,
        bindingIds: [binding.id],
        openEnded: binding.segmentEnd === undefined,
      });
      continue;
    }
    existing.bindingIds.push(binding.id);
    existing.current ||= binding.current === true;
    if (binding.segmentStart !== undefined) existing.startTimestamp = Math.min(existing.startTimestamp ?? binding.segmentStart, binding.segmentStart);
    if (binding.segmentEnd === undefined) existing.openEnded = true;
    else existing.endTimestampExclusive = Math.max(existing.endTimestampExclusive ?? binding.segmentEnd, binding.segmentEnd);
  }
  return Array.from(segments.values())
    .map(({ openEnded, ...segment }) => ({ ...segment, endTimestampExclusive: openEnded ? undefined : segment.endTimestampExclusive }))
    .sort((left, right) => (left.startTimestamp ?? Number.MAX_SAFE_INTEGER) - (right.startTimestamp ?? Number.MAX_SAFE_INTEGER) || left.id.localeCompare(right.id));
}

export function bindingsForSegment(bindings: MediaBinding[], segment: MediaSegmentWindow): MediaBinding[] {
  return bindings.filter((binding) => segment.id === FULL_MEDIA_SEGMENT_ID ? binding.segmentId === undefined : binding.segmentId === segment.id);
}

export function selectionForSegment(selection: MediaExtractionSelection, segment: MediaSegmentWindow): MediaExtractionSelection {
  return {
    ...selection,
    startTimestamp: segment.startTimestamp,
    endTimestampExclusive: segment.endTimestampExclusive,
  };
}
