import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { DefaultVoIPAnalyzer } from '../src/analyzers/DefaultVoIPAnalyzer';
import { FileDataSource } from '../src/analyzers/types';
import type { VoIPAnalyzeResult } from '../src/analyzers/types';
import { readEvidenceBytes } from '../src/evidence/read-evidence';
import { associatedRtcpFlows, standaloneRtcpFlows } from '../src/media/flows';
import {
  formatEndpoint,
  formatNetworkAddress,
  networkAddressWithoutPort,
  normalizeNetworkAddress,
  parseNetworkAddress,
} from '../src/network-address';
import { ipv6Client, ipv6FragmentedPacket, ipv6Server, ipv6SipUdpPackets } from './ip-fixture-builder';
import { pcap } from './fixture-builder';

const fixtureRoot = path.resolve('tests/fixtures');
const analyzer = new DefaultVoIPAnalyzer();

async function sourceFor(name: string): Promise<FileDataSource> {
  const bytes = await readFile(path.join(fixtureRoot, name));
  return new FileDataSource(`source-${name}`, name, bytes.byteLength, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], name, { lastModified: 0 }));
}

async function analyze(...names: string[]): Promise<VoIPAnalyzeResult> {
  return analyzer.analyze(await Promise.all(names.map(sourceFor)));
}

test('shared address handling canonicalizes IPv6 text and brackets only IPv6 endpoints', () => {
  const full = '2001:0db8:0147:0000:0000:0000:0000:0001';
  assert.equal(normalizeNetworkAddress(full), ipv6Client);
  assert.equal(normalizeNetworkAddress('2001:DB8:0:0:1:0:0:1'), '2001:db8::1:0:0:1');
  assert.equal(normalizeNetworkAddress('::ffff:192.0.2.1'), '::ffff:192.0.2.1');
  assert.equal(formatEndpoint(full, 5060), `[${ipv6Client}]:5060`);
  assert.equal(formatEndpoint('192.168.1.147', 5060), '192.168.1.147:5060');
  assert.equal(networkAddressWithoutPort(`[${ipv6Client}]:5060`), ipv6Client);
  assert.equal(networkAddressWithoutPort('2001:0db8:0147:0000:0000:0000:0000:0001:5060'), ipv6Client);
  assert.equal(networkAddressWithoutPort(ipv6Client), ipv6Client);
  assert.equal(formatNetworkAddress(parseNetworkAddress('::ffff:c000:0201')!.bytes), '::ffff:192.0.2.1');
});

test('pure IPv6 SIP, RTP and RTCP analysis includes extension headers and automatic media binding', async () => {
  const [pcapResult, pcapngResult] = await Promise.all([analyze('ipv6-sip-rtp.pcap'), analyze('ipv6-sip-rtp.pcapng')]);
  for (const result of [pcapResult, pcapngResult]) {
    assert.equal(result.signalling.sip.calls.length, 1);
    const message = result.signalling.sip.calls[0].messages[0];
    assert.equal(message.transport.sourceAddress, ipv6Client);
    assert.equal(message.transport.destinationAddress, ipv6Server);
    assert.match(message.body ?? '', /IN IP6/);
    assert.equal(result.media.rtpFlows.length, 1);
    assert.equal(result.media.rtpFlows[0].packetCount, 3);
    assert.equal(result.media.rtcpFlows.length, 2);
    assert.equal(associatedRtcpFlows(result.media.rtpFlows[0], result.media.rtcpFlows).length, 1);
    assert.equal(standaloneRtcpFlows(result.media.rtpFlows, result.media.rtcpFlows).length, 1);
    assert.equal(result.media.packetEvents.filter((event) => event.protocol === 'RTP').length, 3);
    assert.equal(result.media.packetEvents.filter((event) => event.protocol === 'RTCP').length, 4);
    assert.ok(result.media.bindings.some((binding) => binding.protocol === 'sip' && binding.status === 'automatic' && binding.codec === 'PCMA'));
    assert.ok(!result.diagnostics.some((diagnostic) => diagnostic.code === 'packet.unsupportedNetwork'));
  }

  const source = await sourceFor('ipv6-sip-rtp.pcap');
  const message = pcapResult.signalling.sip.calls[0].messages[0];
  const sipEvidence = await readEvidenceBytes([source], message.transport, message.evidence!);
  assert.ok(new TextDecoder().decode(sipEvidence.payload).startsWith('INVITE '));
  const rtp = pcapResult.media.packetEvents.find((event) => event.protocol === 'RTP')!;
  const rtpEvidence = await readEvidenceBytes([source], rtp.transport, rtp.evidence);
  assert.equal(rtpEvidence.mode, 'udp');
  assert.deepEqual(Array.from(rtpEvidence.frame!.subarray(12, 14)), [0x86, 0xdd]);
});

test('pure IPv6 TCP reassembly and evidence reading preserve complete SIP messages', async () => {
  const source = await sourceFor('ipv6-sip-tcp.pcap');
  const result = await analyzer.analyze([source]);
  const call = result.signalling.sip.calls[0];
  assert.equal(call.transport, 'TCP');
  assert.deepEqual(call.messages.map((message) => message.method), ['INVITE', '200 OK', 'ACK']);
  assert.ok(call.messages.every((message) => message.transport.sourceAddress === ipv6Client || message.transport.sourceAddress === ipv6Server));
  const invite = call.messages[0];
  assert.equal(invite.evidence?.packetReferences.length, 3);
  const evidence = await readEvidenceBytes([source], invite.transport, invite.evidence!);
  assert.equal(evidence.mode, 'tcp');
  assert.equal(evidence.frame, undefined);
  const text = new TextDecoder().decode(evidence.payload);
  assert.ok(text.startsWith('INVITE '));
  assert.ok(text.includes('IN IP6'));
});

test('pure IPv6 H.323 decodes H.225, independent H.245, media and TPKT evidence', async () => {
  const source = await sourceFor('ipv6-h323.pcap');
  const result = await analyzer.analyze([source]);
  assert.equal(result.signalling.h323.events.filter((event) => event.layer === 'h225').length, 7);
  assert.equal(result.signalling.h323.events.filter((event) => event.layer === 'h245').length, 9);
  assert.equal(result.signalling.h323.business.calls.length, 1);
  assert.equal(result.media.rtpFlows.length, 2);
  assert.equal(result.media.rtcpFlows.length, 1);
  const acknowledgement = result.signalling.h323.events.find((event) => event.messageType === 'response.openLogicalChannelAck')!;
  assert.equal(acknowledgement.correlationHints.mediaChannel, `[${ipv6Server}]:41053`);
  assert.ok(acknowledgement.correlationHints.parentEventId);
  assert.ok(result.signalling.h323.business.mediaSessions.some((session) => session.mediaChannel === `[${ipv6Server}]:41053` && session.flowKeys.length > 0));
  assert.ok(result.media.bindings.some((binding) => binding.protocol === 'h323' && binding.status === 'automatic'));
  const setup = result.signalling.h323.events.find((event) => event.messageType === 'SETUP')!;
  assert.equal(setup.transport.sourceAddress, ipv6Client);
  assert.equal(setup.transport.destinationAddress, ipv6Server);
  const evidence = await readEvidenceBytes([source], setup.transport, setup.evidence);
  assert.equal(evidence.mode, 'tcp');
  assert.deepEqual(Array.from(evidence.payload.subarray(0, 2)), [3, 0]);
  assert.equal((evidence.payload[2] << 8) | evidence.payload[3], evidence.payload.length);
});

test('one mixed capture and multi-source projects analyze IPv4 and IPv6 through the same result model', async () => {
  for (const result of [await analyze('mixed-ip.pcap'), await analyze('mixed-ip.pcapng'), await analyze('sip-rtp.pcap', 'ipv6-sip-rtp.pcap', 'ipv6-sip-tcp.pcap', 'ipv6-h323.pcap')]) {
    assert.equal(result.signalling.sip.calls.length, 3);
    assert.equal(result.signalling.h323.events.length, 16);
    assert.equal(result.media.rtpFlows.length, 5);
    assert.equal(result.media.rtcpFlows.length, 4);
    const addresses = new Set(result.media.rtpFlows.flatMap((flow) => [flow.fiveTuple.sourceAddress, flow.fiveTuple.destinationAddress]));
    assert.ok(addresses.has('192.168.1.147'));
    assert.ok(addresses.has(ipv6Client));
    assert.ok(result.signalling.sip.calls.some((call) => call.transport === 'UDP'));
    assert.ok(result.signalling.sip.calls.some((call) => call.transport === 'TCP'));
    assert.ok(result.media.bindings.some((binding) => binding.protocol === 'sip' && binding.status === 'automatic' && binding.flowKey.includes(ipv6Server)));
    assert.ok(!result.diagnostics.some((diagnostic) => diagnostic.code === 'packet.unsupportedNetwork'));
  }
});

test('non-atomic IPv6 fragments and malformed extension chains stay local diagnostics', async () => {
  const fragmentedBytes = pcap([ipv6FragmentedPacket()]);
  const fragmentedSource = new FileDataSource('ipv6-fragment', 'ipv6-fragment.pcap', fragmentedBytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(fragmentedBytes)], 'ipv6-fragment.pcap'));
  const fragmented = await analyzer.analyze([fragmentedSource]);
  assert.equal(fragmented.signalling.sip.calls.length, 0);
  assert.ok(fragmented.diagnostics.some((diagnostic) => diagnostic.code === 'packet.fragmented'));

  const malformed = ipv6SipUdpPackets()[4];
  malformed.frame[14 + 40 + 1] = 0xff;
  const malformedBytes = pcap([malformed]);
  const malformedSource = new FileDataSource('ipv6-malformed', 'ipv6-malformed.pcap', malformedBytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(malformedBytes)], 'ipv6-malformed.pcap'));
  const invalid = await analyzer.analyze([malformedSource]);
  assert.equal(invalid.signalling.sip.calls.length, 0);
  assert.ok(invalid.diagnostics.some((diagnostic) => diagnostic.code === 'packet.truncated'));
});

test('pure IPv4 behavior remains unchanged with the unified network decoder', async () => {
  const result = await analyze('sip-rtp.pcap');
  assert.equal(result.signalling.sip.calls.length, 1);
  assert.equal(result.media.rtpFlows.length, 2);
  assert.equal(result.media.rtpFlows[0].fiveTuple.sourceAddress.includes(':'), false);
  assert.equal(result.media.rtpFlows[0].packetCount, 3);
  assert.ok(!result.diagnostics.some((diagnostic) => diagnostic.code === 'packet.unsupportedNetwork'));
});
