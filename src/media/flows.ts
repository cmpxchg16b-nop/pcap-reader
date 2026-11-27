import { fiveTupleKey } from '../analyzers/types';
import type { RtcpFlow, RtpFlow } from '../analyzers/types';

/** RFC 5761-style muxing is attached only when the complete directional five-tuple matches. */
export function associatedRtcpFlows(flow: RtpFlow, rtcpFlows: RtcpFlow[]): RtcpFlow[] {
  const key = fiveTupleKey(flow.fiveTuple);
  return rtcpFlows.filter((candidate) => fiveTupleKey(candidate.fiveTuple) === key);
}

export function standaloneRtcpFlows(rtpFlows: RtpFlow[], rtcpFlows: RtcpFlow[]): RtcpFlow[] {
  const rtpKeys = new Set(rtpFlows.map((flow) => fiveTupleKey(flow.fiveTuple)));
  return rtcpFlows.filter((flow) => !rtpKeys.has(fiveTupleKey(flow.fiveTuple)));
}

export function rtcpSelectionId(flow: RtcpFlow): string {
  return `rtcp:${fiveTupleKey(flow.fiveTuple)}`;
}

export function isRtcpSelectionId(id: string | null): boolean {
  return id?.startsWith('rtcp:') ?? false;
}
