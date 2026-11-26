import type { VoIPAnalyzeResult } from './types';

/** H.323 signalling excludes RTP/RTCP media packet events. */
export function h323SignallingEventCount(result: VoIPAnalyzeResult | null): number {
  return result?.signalling.h323.events.length ?? 0;
}
