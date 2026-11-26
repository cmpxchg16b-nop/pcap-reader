import assert from 'node:assert/strict';
import test from 'node:test';
import { DefaultVoIPAnalyzer } from '../src/analyzers/DefaultVoIPAnalyzer';
import { FileDataSource } from '../src/analyzers/types';
import type { RtpFlow } from '../src/analyzers/types';
import { groupRtpTrackStats } from '../src/media/rtp-stats';
import { pcap } from './fixture-builder';
import { telephoneEventPackets } from './media-fixture-builder';

test('full RTP analysis retains exact SSRC and PT packet/byte totals independently of event display limits', async () => {
  const bytes = pcap(telephoneEventPackets());
  const source = new FileDataSource('rtp-tree', 'rtp-tree.pcap', bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], 'rtp-tree.pcap'));
  const result = await new DefaultVoIPAnalyzer().analyze([source]);
  const flow = result.media.rtpFlows[0];
  assert.deepEqual(flow.tracks?.map((track) => [track.ssrc, track.payloadType, track.packetCount]), [
    [flow.ssrcs[0], 8, 31], [flow.ssrcs[0], 101, 3],
  ]);
  const groups = groupRtpTrackStats(flow);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].packetCount, flow.packetCount);
  assert.equal(groups[0].totalBytes, flow.totalBytes);
  assert.equal(groups[0].payloadTypes.reduce((sum, track) => sum + track.totalBytes, 0), flow.totalBytes);
  assert.ok(flow.tracks?.every((track) => track.firstPacket && track.lastPacket));
});

test('multiple SSRC branches and PT leaves stay sorted with independent aggregates', () => {
  const flow: RtpFlow = {
    id: 'flow', fiveTuple: { protocol: 'UDP', sourceAddress: 'a', sourcePort: 1, destinationAddress: 'b', destinationPort: 2 },
    packetCount: 6, totalBytes: 116, payloadTypes: [8, 101, 111], ssrcs: ['0x00000001', '0x00000002'], csrcs: [],
    tracks: [
      { ssrc: '0x00000002', payloadType: 111, packetCount: 2, totalBytes: 40 },
      { ssrc: '0x00000001', payloadType: 101, packetCount: 1, totalBytes: 16 },
      { ssrc: '0x00000001', payloadType: 8, packetCount: 3, totalBytes: 60 },
    ],
  };
  const groups = groupRtpTrackStats(flow);
  assert.deepEqual(groups.map((group) => [group.ssrc, group.packetCount, group.totalBytes]), [
    ['0x00000001', 4, 76], ['0x00000002', 2, 40],
  ]);
  assert.deepEqual(groups[0].payloadTypes.map((track) => track.payloadType), [8, 101]);
});
