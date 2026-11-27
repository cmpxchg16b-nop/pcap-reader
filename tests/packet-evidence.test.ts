import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { DefaultVoIPAnalyzer } from '../src/analyzers/DefaultVoIPAnalyzer';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import type { FiveTuple, RtcpFlow, RtpFlow } from '../src/analyzers/types';
import { readEvidenceBytes } from '../src/evidence/read-evidence';
import { associatedRtcpFlows, standaloneRtcpFlows } from '../src/media/flows';

const fixtureRoot = path.resolve('tests/fixtures');

async function sourceFor(name: string): Promise<FileDataSource> {
  const bytes = await readFile(path.join(fixtureRoot, name));
  return new FileDataSource(`source-${name}`, name, bytes.byteLength, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], name, { lastModified: 0 }));
}

test('SIP over TCP evidence returns one complete reassembled message instead of raw segments', async () => {
  const source = await sourceFor('sip-tcp.pcap');
  const result = await new DefaultVoIPAnalyzer().analyze([source]);
  const message = result.signalling.sip.calls[0].messages[0];
  assert.ok(message.evidence);
  assert.equal(message.evidence.encapsulation, 'sip-tcp');
  assert.equal(message.evidence.packetReferences.length, 3);
  assert.ok((message.evidence.streamLength ?? 0) > 0);

  const evidence = await readEvidenceBytes([source], message.transport, message.evidence);
  assert.equal(evidence.mode, 'tcp');
  assert.equal(evidence.frame, undefined);
  assert.equal(evidence.payload.length, message.evidence.streamLength);
  const text = new TextDecoder().decode(evidence.payload);
  assert.ok(text.startsWith('INVITE '));
  assert.ok(text.includes('\r\n\r\n'));
  assert.ok(text.includes('m=audio 4000 RTP/AVP 8'));
});

test('UDP evidence provides both protocol payload and the captured link-layer frame', async () => {
  const source = await sourceFor('sip-rtp.pcap');
  const result = await new DefaultVoIPAnalyzer().analyze([source]);
  const message = result.signalling.sip.calls[0].messages[0];
  assert.ok(message.evidence);
  const evidence = await readEvidenceBytes([source], message.transport, message.evidence);
  assert.equal(evidence.mode, 'udp');
  assert.ok(new TextDecoder().decode(evidence.payload).startsWith('INVITE '));
  assert.ok(evidence.frame);
  assert.ok(evidence.frame.length > evidence.payload.length);
  assert.notDeepEqual(evidence.frame.subarray(0, 6), evidence.payload.subarray(0, 6));
});

test('H.225 TCP evidence includes the complete TPKT frame declared by the analyzer', async () => {
  const source = await sourceFor('h323-slow-start.pcap');
  const result = await new DefaultVoIPAnalyzer().analyze([source]);
  const setup = result.signalling.h323.events.find((event) => event.messageType === 'SETUP');
  assert.ok(setup);
  const evidence = await readEvidenceBytes([source], setup.transport, setup.evidence);
  assert.equal(evidence.mode, 'tcp');
  assert.equal(evidence.payload[0], 3);
  assert.equal(evidence.payload[1], 0);
  assert.equal((evidence.payload[2] << 8) | evidence.payload[3], evidence.payload.length);
  assert.equal(evidence.payload.length, setup.evidence.streamLength);
});

test('RTCP flow totals include compound submessages and evidence highlights the exact child range', async () => {
  const source = await sourceFor('h323-slow-start.pcap');
  const result = await new DefaultVoIPAnalyzer().analyze([source]);
  assert.equal(result.media.rtcpFlows.length, 1);
  const flow = result.media.rtcpFlows[0];
  assert.equal(flow.packetCount, 1);
  assert.equal(flow.messageCount, 2);
  assert.deepEqual(flow.packetTypes, ['SDES', 'SR']);
  const events = result.media.packetEvents.filter((event) => event.protocol === 'RTCP');
  assert.equal(flow.totalBytes, events.reduce((sum, event) => sum + Number(event.attributes.length), 0));

  const sdes = events.find((event) => event.messageType === 'SDES');
  assert.ok(sdes);
  const evidence = await readEvidenceBytes([source], sdes.transport, sdes.evidence);
  assert.deepEqual(evidence.selectedRange, { offset: sdes.evidence.streamOffset, length: sdes.evidence.streamLength });
  assert.ok(evidence.selectedRange);
  const child = evidence.payload.subarray(evidence.selectedRange.offset, evidence.selectedRange.offset + evidence.selectedRange.length);
  assert.equal(child[1], 202);
  assert.equal(child.length, sdes.evidence.streamLength);
  assert.ok(evidence.frame);
});

test('only an exact five-tuple match embeds RTCP in RTP; every other RTCP flow stays standalone', () => {
  const tuple: FiveTuple = { protocol: 'UDP', sourceAddress: '192.0.2.1', sourcePort: 4000, destinationAddress: '192.0.2.2', destinationPort: 5000 };
  const rtp = { id: fiveTupleKey(tuple), fiveTuple: tuple } as RtpFlow;
  const same = { id: fiveTupleKey(tuple), fiveTuple: tuple } as RtcpFlow;
  const otherTuple = { ...tuple, destinationPort: 5001 };
  const other = { id: fiveTupleKey(otherTuple), fiveTuple: otherTuple } as RtcpFlow;
  assert.deepEqual(associatedRtcpFlows(rtp, [same, other]), [same]);
  assert.deepEqual(standaloneRtcpFlows([rtp], [same, other]), [other]);
});
