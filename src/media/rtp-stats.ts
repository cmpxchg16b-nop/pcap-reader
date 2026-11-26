import type { RtpFlow, RtpTrackObservation } from '../analyzers/types';

export interface RtpSsrcTrackStats {
  ssrc: string;
  packetCount: number;
  totalBytes: number;
  payloadTypes: RtpTrackObservation[];
}

/** Groups complete RTP observations without inferring unavailable per-track byte counts. */
export function groupRtpTrackStats(flow: RtpFlow): RtpSsrcTrackStats[] {
  const groups = new Map<string, RtpSsrcTrackStats>();
  for (const track of flow.tracks ?? []) {
    const group = groups.get(track.ssrc) ?? { ssrc: track.ssrc, packetCount: 0, totalBytes: 0, payloadTypes: [] };
    group.packetCount += track.packetCount;
    group.totalBytes += track.totalBytes;
    group.payloadTypes.push(track);
    groups.set(track.ssrc, group);
  }
  return Array.from(groups.values())
    .map((group) => ({ ...group, payloadTypes: [...group.payloadTypes].sort((left, right) => left.payloadType - right.payloadType) }))
    .sort((left, right) => left.ssrc.localeCompare(right.ssrc));
}
