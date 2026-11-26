import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { DefaultVoIPAnalyzer } from '../src/analyzers/DefaultVoIPAnalyzer';
import { buildH323Business, restoreManualBindings } from '../src/analyzers/h323-business';
import { acknowledgedCapabilitiesForSession } from '../src/analyzers/h245-capabilities';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import type { H323SignallingEvent, MediaBinding, VoIPAnalyzeResult } from '../src/analyzers/types';
import { defaultTrackForFlow, signallingMappingCandidatesForFlow } from '../src/media/mapping';
import { collectMediaSegments } from '../src/media/segments';

const analyzer = new DefaultVoIPAnalyzer();
async function analyze(name: string): Promise<VoIPAnalyzeResult> {
  const bytes = await readFile(path.resolve('tests/fixtures', name));
  const source = new FileDataSource(`source-${name}`, name, bytes.byteLength, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], name, { lastModified: 0 }));
  return analyzer.analyze([source]);
}
function cloneAt(event: H323SignallingEvent, id: string, offset: number): H323SignallingEvent {
  const clone = structuredClone(event);
  clone.id = id;
  clone.order.timestamp += offset;
  clone.timestamp = new Date(clone.order.timestamp).toISOString();
  return clone;
}

test('business model completes discovery, registration and unregistration without confusing admission with connection', async () => {
  const result = await analyze('h323-ras.pcap');
  const business = result.signalling.h323.business;
  assert.equal(business.gatekeepers.length, 1);
  assert.equal(business.registrations.length, 1);
  const registration = business.registrations[0];
  assert.equal(registration.status, 'unregistered');
  assert.equal(registration.result, 'unregistered');
  assert.ok(registration.registeredAt);
  assert.ok(registration.unregisteredAt);
  assert.ok(registration.evidenceRefs.includes(result.signalling.h323.events.find((event) => event.messageType === 'registrationConfirm')?.id ?? ''));
  assert.ok(business.events.some((event) => event.kind === 'discovery' && event.status === 'confirm'));
  assert.ok(business.events.filter((event) => event.kind === 'discovery').every((event) => event.status !== 'confirm' || event.evidenceRefs.length === 2));
  assert.equal(business.calls.length, 0);
});

test('single-segment direct observation answers caller, connection, release party and evidence', async () => {
  const result = await analyze('h323-slow-start.pcap');
  const business = result.signalling.h323.business;
  assert.equal(business.calls.length, 1);
  const call = business.calls[0];
  assert.equal(call.status, 'released');
  assert.equal(call.result, 'released');
  assert.equal(call.callerAddress, '192.168.1.147');
  assert.equal(call.calleeAddress, '192.168.1.224');
  assert.equal(call.releasedBy, 'caller');
  assert.ok(call.connectedAt);
  assert.ok(call.endedAt);
  assert.equal(call.routeMode, 'unknown');
  assert.deepEqual(call.timeline.map((item) => item.status), ['setup', 'alerting', 'connected', 'released']);
  for (const transition of call.timeline) assert.ok(result.signalling.h323.events.some((event) => event.id === transition.evidenceRef));
  const olc = result.signalling.h323.events.find((event) => event.messageType === 'request.openLogicalChannel');
  assert.equal(olc?.correlationHints.codec, 'g711Alaw64k');
  assert.equal(olc?.correlationHints.mediaKind, 'audio');
  assert.equal(olc?.correlationHints.parentEventId, result.signalling.h323.events.find((event) => event.messageType === 'SETUP')?.id);
  const session = business.mediaSessions[0];
  assert.equal(session.acknowledgement, 'closed');
  assert.ok(session.acknowledgementEvidenceRef);
  assert.equal(session.codec, 'g711Alaw64k');
  assert.equal(session.mediaKind, 'audio');
});

test('Fast Start and tunnelling are call attributes and tunnelled H.245 has a structured parent', async () => {
  const fast = await analyze('h323-fast-start.pcap');
  assert.equal(fast.signalling.h323.business.calls[0].status, 'connected');
  assert.equal(fast.signalling.h323.business.calls[0].fastStart, 'accepted');
  assert.equal(fast.signalling.h323.business.calls[0].h245Mode, 'fast-start');
  assert.equal(fast.signalling.h323.business.mediaSessions.length, 1);
  assert.equal(fast.signalling.h323.business.mediaSessions[0].acknowledgement, 'acknowledged');
  assert.ok(fast.signalling.h323.business.mediaSessions[0].evidenceRefs.every((id) => fast.signalling.h323.events.some((event) => event.id === id && event.layer === 'h225')));
  assert.equal(fast.signalling.h323.events.filter((event) => event.layer === 'h245').length, 0);
  const tunnel = await analyze('h323-tunneling.pcap');
  assert.equal(tunnel.signalling.h323.business.calls[0].h245Tunneling, 'yes');
  assert.equal(tunnel.signalling.h323.business.calls[0].h245Mode, 'tunnelled');
  for (const event of tunnel.signalling.h323.events.filter((item) => item.layer === 'h245')) {
    assert.ok(tunnel.signalling.h323.events.some((parent) => parent.layer === 'h225' && parent.id === event.correlationHints.parentEventId));
  }
});

test('overlapping routed segments with the same callIdentifier merge, but sequential identifier reuse does not', async () => {
  const [ras, slow] = await Promise.all([analyze('h323-ras.pcap'), analyze('h323-slow-start.pcap')]);
  const h225 = slow.signalling.h323.events.filter((event) => event.layer === 'h225');
  const leg = (offset: number, port: number) => h225.map((event) => {
    const clone = cloneAt(event, `${event.id}:leg-${port}`, offset);
    const fromClient = event.transport.sourceAddress === '192.168.1.147';
    clone.transport = { ...clone.transport, sourcePort: fromClient ? port : 1720, destinationPort: fromClient ? 1720 : port };
    clone.evidence.streamKey = fiveTupleKey(clone.transport);
    return clone;
  });
  const routedRas = ras.signalling.h323.events.map((event) => {
    if (event.messageType !== 'admissionConfirm') return event;
    const clone = structuredClone(event);
    clone.correlationHints.callModel = 'gatekeeperRouted';
    clone.correlationHints.callSignalingAddress = '192.168.1.224:1720';
    return clone;
  });
  const routed = buildH323Business([...routedRas, ...slow.signalling.h323.events, ...leg(1, 5000)], slow.media.rtpFlows);
  assert.equal(routed.calls.length, 1);
  assert.equal(routed.calls[0].segments.length, 2);
  assert.equal(routed.calls[0].routeMode, 'gatekeeper-routed');
  const direct = buildH323Business([...ras.signalling.h323.events, ...slow.signalling.h323.events], slow.media.rtpFlows);
  assert.equal(direct.calls[0].routeMode, 'direct');
  const separate = buildH323Business([...slow.signalling.h323.events, ...leg(10_000, 6000)], []);
  assert.equal(separate.calls.length, 2);
});

test('missing RAS sides, sequence conflicts and release-only observations remain partial', async () => {
  const result = await analyze('h323-ras.pcap');
  const events = result.signalling.h323.events;
  const requestOnly = buildH323Business(events.filter((event) => !['registrationConfirm', 'unregistrationConfirm'].includes(event.messageType)), []);
  assert.equal(requestOnly.registrations[0].status, 'partial');
  const responseOnly = buildH323Business(events.filter((event) => !['registrationRequest', 'unregistrationRequest'].includes(event.messageType)), []);
  assert.equal(responseOnly.registrations[0].status, 'partial');
  const request = events.find((event) => event.messageType === 'registrationRequest');
  const response = events.find((event) => event.messageType === 'registrationConfirm');
  assert.ok(request && response);
  const conflict = buildH323Business([...events, cloneAt(response, 'conflicting-rcf', 1)], []);
  assert.ok(conflict.issues.some((issue) => issue.code === 'ras-pairing-conflict'));
  assert.notEqual(conflict.registrations[0].status, 'registered');

  const slow = await analyze('h323-slow-start.pcap');
  const releaseOnly = buildH323Business(slow.signalling.h323.events.filter((event) => event.layer !== 'h225' || event.messageType === 'RELEASE COMPLETE'), []);
  assert.equal(releaseOnly.calls[0].status, 'partial');
  assert.equal(releaseOnly.calls[0].releasedBy, 'unknown');
});

test('keep-alive registration refreshes one session and duplicate inputs are deterministic', async () => {
  const result = await analyze('h323-ras.pcap');
  const events = result.signalling.h323.events;
  const request = events.find((event) => event.messageType === 'registrationRequest');
  const response = events.find((event) => event.messageType === 'registrationConfirm');
  assert.ok(request && response);
  const refreshRequest = cloneAt(request, 'keepalive-rrq', 15);
  refreshRequest.correlationHints.keepAlive = true;
  refreshRequest.correlationHints.requestSeqNum = Number(request.correlationHints.requestSeqNum) + 1;
  const refreshResponse = cloneAt(response, 'keepalive-rcf', 17);
  refreshResponse.correlationHints.requestSeqNum = refreshRequest.correlationHints.requestSeqNum;
  const input = [...events, refreshRequest, refreshResponse];
  const business = buildH323Business(input, []);
  assert.equal(business.registrations.length, 1);
  assert.equal(business.registrations[0].status, 'unregistered');
  assert.deepEqual(new Set(business.registrations[0].refreshEvidenceRefs), new Set(['keepalive-rrq', 'keepalive-rcf']));
  assert.deepEqual(buildH323Business([...input, ...input], []), business);
  assert.deepEqual(buildH323Business(input, []), business);
});

test('acknowledged static G711 survives later close and binds standard PT 8 automatically', async () => {
  const result = await analyze('h323-slow-start.pcap');
  const flow = structuredClone(result.media.rtpFlows[0]);
  flow.fiveTuple.destinationAddress = '192.168.1.224';
  flow.fiveTuple.destinationPort = 41053;
  const business = buildH323Business(result.signalling.h323.events, [flow]);
  assert.equal(business.mediaSessions[0].acknowledgement, 'closed');
  assert.equal(business.mediaSessions[0].flowKeys[0], fiveTupleKey(flow.fiveTuple));
  assert.equal(business.bindings.length, 1);
  assert.equal(business.bindings[0].status, 'automatic');
  assert.equal(business.bindings[0].declaredPayloadType, 8);
  assert.equal(business.bindings[0].actualPayloadType, 8);
  assert.ok(business.bindings[0].evidenceRefs.some((id) => id.startsWith('rtp:')));
});

test('H323 actual PT mismatch preserves both values and requires confirmation', async () => {
  const result = await analyze('h323-slow-start.pcap');
  const flow = structuredClone(result.media.rtpFlows[0]);
  flow.fiveTuple.destinationAddress = '192.168.1.224';
  flow.fiveTuple.destinationPort = 41053;
  flow.payloadTypes = [111];
  flow.tracks = flow.tracks?.map((track) => ({ ...track, payloadType: 111 }));
  const business = buildH323Business(result.signalling.h323.events, [flow]);
  assert.equal(business.mediaSessions[0].flowKeys[0], fiveTupleKey(flow.fiveTuple));
  assert.equal(business.bindings.length, 1);
  assert.equal(business.bindings[0].status, 'needs-review');
  assert.equal(business.bindings[0].reviewReason, 'pt-mismatch');
  assert.equal(business.bindings[0].declaredPayloadType, 8);
  assert.equal(business.bindings[0].actualPayloadType, 111);
  assert.deepEqual(business.bindings[0].actualPayloadTypes, [111]);
});

test('accepted Fast Start uses its H225 media address without inventing H245 events', async () => {
  const result = await analyze('h323-fast-start.pcap');
  const flow = structuredClone(result.media.rtpFlows[0]);
  flow.fiveTuple.destinationAddress = '192.168.1.224';
  flow.fiveTuple.destinationPort = 41053;
  const events = structuredClone(result.signalling.h323.events);
  for (const event of events) {
    for (const detail of (event.correlationHints.fastStart ?? []) as any[]) {
      const h2250 = detail.openLogicalChannel.forwardLogicalChannelParameters.multiplexParameters[1];
      h2250.mediaChannel = ['unicastAddress', ['iPAddress', { network: { $octets: 'c0a801e0' }, tsapIdentifier: 41053 }]];
    }
  }
  const business = buildH323Business(events, [flow]);
  assert.equal(business.mediaSessions[0].mediaChannel, '192.168.1.224:41053');
  assert.equal(business.bindings[0].status, 'automatic');
  assert.equal(business.bindings[0].actualPayloadType, 8);
  assert.ok(business.bindings[0].evidenceRefs.every((id) => id.startsWith('rtp:') || events.some((event) => event.id === id && event.layer === 'h225')));
});

test('manual bindings become stale instead of moving to another flow or input snapshot', () => {
  const resultFlow = { id: 'flow', fiveTuple: { protocol: 'UDP', sourceAddress: 'a', sourcePort: 1, destinationAddress: 'b', destinationPort: 2 }, packetCount: 2, totalBytes: 24, payloadTypes: [8], ssrcs: ['0x00000001'], csrcs: [] };
  const binding: MediaBinding = { id: 'manual', source: 'manual', status: 'manual', inputSnapshot: 'snapshot-a', flowKey: fiveTupleKey(resultFlow.fiveTuple), ssrc: '0x00000001', mediaKind: 'audio', codec: 'PCMA', actualPayloadTypes: [8], evidenceRefs: [] };
  assert.equal(restoreManualBindings([binding], [resultFlow], 'snapshot-a')[0].status, 'manual');
  assert.equal(restoreManualBindings([binding], [resultFlow], 'snapshot-b')[0].status, 'stale');
  assert.equal(restoreManualBindings([binding], [], 'snapshot-a')[0].status, 'stale');
});


test('H323 mapping candidates preserve the declared static PT with and without OLCAck', async () => {
  const result = await analyze('h323-slow-start.pcap');
  const flow = structuredClone(result.media.rtpFlows[0]);
  flow.fiveTuple.destinationAddress = '192.168.1.224';
  flow.fiveTuple.destinationPort = 41053;
  const accepted = buildH323Business(result.signalling.h323.events, [flow]);
  const candidates = signallingMappingCandidatesForFlow(flow, flow.ssrcs[0], accepted.bindings);
  assert.deepEqual(candidates.map((candidate) => [candidate.declaredPayloadType, candidate.codec, candidate.protocol]), [[8, 'PCMA', 'h323']]);

  const proposed = accepted.bindings.map((binding) => ({ ...binding, status: 'needs-review' as const, negotiation: 'proposed' as const, current: false }));
  const proposedCandidates = signallingMappingCandidatesForFlow(flow, flow.ssrcs[0], proposed, false);
  assert.deepEqual(proposedCandidates.map((candidate) => [candidate.declaredPayloadType, candidate.codec, candidate.protocol]), [[8, 'PCMA', 'h323']]);
  assert.ok(proposedCandidates.every((candidate) => candidate.binding?.negotiation === 'proposed' && candidate.binding.status === 'needs-review'));
});

test('Fast Start repeated in a release is not treated as acceptance', async () => {
  const result = await analyze('h323-fast-start.pcap');
  const setup = result.signalling.h323.events.find((event) => event.messageType === 'SETUP')!;
  const release = cloneAt(setup, 'fast-start-release', 1);
  release.messageType = 'RELEASE COMPLETE';
  const flow = structuredClone(result.media.rtpFlows[0]);
  flow.fiveTuple.destinationAddress = '192.168.1.224';
  flow.fiveTuple.destinationPort = 41053;
  for (const event of [setup, release]) {
    for (const detail of (event.correlationHints.fastStart ?? []) as any[]) {
      detail.openLogicalChannel.forwardLogicalChannelParameters.multiplexParameters[1].mediaChannel = ['unicastAddress', ['iPAddress', { network: { $octets: 'c0a801e0' }, tsapIdentifier: 41053 }]];
    }
  }
  const business = buildH323Business([setup, release], [flow]);
  assert.equal(business.mediaSessions[0].acknowledgement, 'pending');
  assert.ok(business.bindings.every((binding) => binding.negotiation === 'proposed' && binding.status === 'needs-review'));
  const candidates = signallingMappingCandidatesForFlow(flow, flow.ssrcs[0], business.bindings, false);
  assert.deepEqual(candidates.map((candidate) => [candidate.declaredPayloadType, candidate.codec]), [[8, 'PCMA']]);
  assert.ok(candidates.every((candidate) => candidate.binding?.negotiation === 'proposed' && candidate.binding.status === 'needs-review'));
});

test('OLC and OLCAck keep reverse channel codec, address and dynamic PT independent', async () => {
  const result = await analyze('h323-slow-start.pcap');
  const events = structuredClone(result.signalling.h323.events);
  const olc = events.find((event) => event.messageType === 'request.openLogicalChannel')!;
  const olcBody = (olc.attributes.message as any)[1][1];
  olcBody.reverseLogicalChannelNumber = 102;
  olcBody.reverseLogicalChannelParameters = {
    dataType: ['audioData', ['g711Ulaw64k', 20]],
    multiplexParameters: ['h2250LogicalChannelParameters', {
      dynamicRTPPayloadType: 107,
      mediaChannel: ['unicastAddress', ['iPAddress', { network: { $octets: 'c0a80193' }, tsapIdentifier: 42000 }]],
    }],
  };
  const ack = events.find((event) => event.messageType === 'response.openLogicalChannelAck')!;
  const ackBody = (ack.attributes.message as any)[1][1];
  ackBody.reverseMultiplexAckParameters = ['h2250LogicalChannelAckParameters', {
    dynamicRTPPayloadType: 107,
    mediaChannel: ['unicastAddress', ['iPAddress', { network: { $octets: 'c0a80193' }, tsapIdentifier: 42000 }]],
  }];
  ack.correlationHints.reverseLogicalChannelNumber = 102;

  const forward = structuredClone(result.media.rtpFlows[0]);
  forward.fiveTuple.destinationAddress = '192.168.1.224';
  forward.fiveTuple.destinationPort = 41053;
  const reverse = structuredClone(result.media.rtpFlows[0]);
  reverse.id = 'reverse-flow';
  reverse.fiveTuple.destinationAddress = '192.168.1.147';
  reverse.fiveTuple.destinationPort = 42000;
  reverse.payloadTypes = [107];
  reverse.tracks = reverse.tracks?.map((track) => ({ ...track, payloadType: 107 }));
  const business = buildH323Business(events, [forward, reverse]);
  assert.equal(business.mediaSessions.length, 2);
  const reverseSession = business.mediaSessions.find((session) => session.logicalChannelNumber === 102)!;
  assert.equal(reverseSession.acknowledgement, 'closed');
  assert.ok(reverseSession.acknowledgementEvidenceRef);
  assert.equal(reverseSession.mediaChannel, '192.168.1.147:42000');
  assert.equal(reverseSession.declaredPayloadType, 107);
  const reverseBinding = business.bindings.find((binding) => binding.mediaSessionId === reverseSession.id)!;
  assert.equal(reverseBinding.actualPayloadType, 107);
  assert.equal(reverseBinding.codec, 'g711Ulaw64k');
  assert.equal(reverseBinding.negotiation, 'accepted');
  const candidates = signallingMappingCandidatesForFlow(reverse, reverse.ssrcs[0], business.bindings);
  assert.deepEqual(candidates.map((candidate) => [candidate.declaredPayloadType, candidate.codec, candidate.protocol]), [[107, 'PCMU', 'h323']]);
});


test('a later OLC creates a new current media segment without deleting the closed historical segment', async () => {
  const result = await analyze('h323-slow-start.pcap');
  const events = structuredClone(result.signalling.h323.events);
  const originalOlc = events.find((event) => event.messageType === 'request.openLogicalChannel')!;
  const originalAck = events.find((event) => event.messageType === 'response.openLogicalChannelAck')!;
  const newOlc = cloneAt(originalOlc, 'reopen-h264-olc', 100);
  const newAck = cloneAt(originalAck, 'reopen-h264-olc-ack', 120);
  const olcBody = (newOlc.attributes.message as any)[1][1];
  olcBody.forwardLogicalChannelParameters.dataType = ['videoData', ['h264VideoCapability', {}]];
  olcBody.forwardLogicalChannelParameters.multiplexParameters[1].dynamicRTPPayloadType = 111;
  olcBody.forwardLogicalChannelParameters.multiplexParameters[1].mediaChannel = ['unicastAddress', ['iPAddress', { network: { $octets: 'c0a801e0' }, tsapIdentifier: 42001 }]];
  newOlc.correlationHints.codec = 'h264VideoCapability';
  newOlc.correlationHints.dynamicRTPPayloadType = 111;
  newOlc.correlationHints.mediaChannel = '192.168.1.224:42001';
  const ackBody = (newAck.attributes.message as any)[1][1];
  ackBody.forwardMultiplexAckParameters[1].dynamicRTPPayloadType = 111;
  ackBody.forwardMultiplexAckParameters[1].mediaChannel = ['unicastAddress', ['iPAddress', { network: { $octets: 'c0a801e0' }, tsapIdentifier: 42001 }]];
  newAck.correlationHints.dynamicRTPPayloadType = 111;
  newAck.correlationHints.mediaChannel = '192.168.1.224:42001';
  events.push(newOlc, newAck);

  const audio = structuredClone(result.media.rtpFlows[0]);
  audio.fiveTuple.destinationAddress = '192.168.1.224';
  audio.fiveTuple.destinationPort = 41053;
  const video = structuredClone(result.media.rtpFlows[0]);
  video.id = 'h264-reopen-flow';
  video.fiveTuple.destinationAddress = '192.168.1.224';
  video.fiveTuple.destinationPort = 42001;
  video.payloadTypes = [111];
  video.tracks = video.tracks?.map((track) => ({ ...track, payloadType: 111 }));
  const business = buildH323Business(events, [audio, video]);
  assert.equal(business.mediaSessions.length, 2);
  const current = business.mediaSessions.find((session) => session.current === true)!;
  assert.equal(current.codec, 'h264VideoCapability');
  assert.equal(current.acknowledgement, 'acknowledged');
  assert.ok(business.mediaSessions.some((session) => session.current === false && session.acknowledgement === 'closed'));
  assert.equal(defaultTrackForFlow(video, video.ssrcs[0], business.bindings)?.codec, 'H264');
  assert.equal(defaultTrackForFlow(audio, audio.ssrcs[0], business.bindings)?.codec, 'PCMA');
  const segments = collectMediaSegments(business.bindings);
  assert.equal(segments.length, 2);
  assert.ok(segments[0].endTimestampExclusive !== undefined);
  assert.ok((segments[1].startTimestamp ?? 0) > (segments[0].startTimestamp ?? 0));
});


test('TCS/Ack plus generic H264 OLC/Ack produces an accepted PT candidate and DTMF mapping', async () => {
  const result = await analyze('h323-generic-h264.pcap');
  const business = result.signalling.h323.business;
  assert.equal(business.capabilitySets.length, 1);
  const capabilitySet = business.capabilitySets[0];
  assert.equal(capabilitySet.sequenceNumber, 7);
  assert.equal(capabilitySet.protocolIdentifier, '0.0.8.245.0.15');
  assert.equal(capabilitySet.acknowledgement, 'acknowledged');
  assert.equal(capabilitySet.evidenceRefs.length, 2);
  assert.ok(capabilitySet.evidenceRefs.includes(capabilitySet.acknowledgementEvidenceRef ?? ''));
  assert.deepEqual(capabilitySet.capabilityDescriptors, [{
    capabilityDescriptorNumber: 0,
    simultaneousCapabilities: [[1, 4, 5], [2, 6, 7], [3]],
  }]);

  const byEntry = new Map(capabilitySet.capabilities.map((capability) => [capability.capabilityTableEntryNumber, capability]));
  assert.deepEqual(Array.from(byEntry.values()).map((capability) => [capability.codec, capability.declaredPayloadType]), [
    ['g711Alaw64k', 8], ['H264', undefined], ['telephone-event', 101], ['g722-64k', 9],
    ['g729', 18], ['h261VideoCapability', 31], ['h263VideoCapability', 34],
  ]);
  assert.equal(byEntry.get(2)?.capabilityIdentifier, '0.0.8.241.0.0.1');
  assert.deepEqual(byEntry.get(2)?.codecParameters, ['maxBitRate=3360', 'profile=Baseline (64)', 'level=71', 'customMaxFS=7']);
  assert.equal(byEntry.get(3)?.audioTelephoneEvent, '0-16');
  // Ack confirms receipt of the capability set; it does not open the other advertised codecs.
  assert.equal(business.mediaSessions.length, 2);

  const video = result.media.rtpFlows.find((flow) => flow.fiveTuple.destinationPort === 42001)!;
  const videoCandidates = signallingMappingCandidatesForFlow(video, video.ssrcs[0], result.media.bindings);
  assert.deepEqual(videoCandidates.map((candidate) => ({
    pt: candidate.declaredPayloadType, codec: candidate.codec, protocol: candidate.protocol, playable: candidate.playable,
  })), [{ pt: 111, codec: 'H264', protocol: 'h323', playable: true }]);
  assert.ok(videoCandidates[0].codecParameters.includes('packetization-mode=1'));
  assert.equal(defaultTrackForFlow(video, video.ssrcs[0], result.media.bindings)?.codec, 'H264');
  const videoSession = business.mediaSessions.find((session) => session.mediaKind === 'video')!;
  assert.equal(videoSession.codec, 'H264');
  assert.ok(capabilitySet.evidenceRefs.every((id) => videoSession.evidenceRefs.includes(id)));

  const audio = result.media.rtpFlows.find((flow) => flow.fiveTuple.destinationPort === 41053)!;
  assert.equal(defaultTrackForFlow(audio, audio.ssrcs[0], result.media.bindings)?.codec, 'PCMA');
  const event = result.media.bindings.find((binding) => binding.mediaKind === 'telephone-event')!;
  assert.equal(event.status, 'automatic');
  assert.equal(event.negotiation, 'accepted');
  assert.equal(event.declaredPayloadType, 101);
  assert.equal(event.actualPayloadType, 101);
  assert.deepEqual(event.codecParameters, ['events=0-16']);
  assert.ok(capabilitySet.evidenceRefs.every((id) => event.evidenceRefs.includes(id)));
});

test('TCS acknowledgement neither replaces OLC acknowledgement nor enables unacknowledged DTMF', async () => {
  const result = await analyze('h323-generic-h264.pcap');
  const video = result.media.rtpFlows.find((flow) => flow.fiveTuple.destinationPort === 42001)!;
  const h264Ack = result.signalling.h323.events.find((event) => event.messageType === 'response.openLogicalChannelAck'
    && event.correlationHints.forwardLogicalChannelNumber === 102)!;

  const withoutOlcAck = buildH323Business(result.signalling.h323.events.filter((event) => event.id !== h264Ack.id), result.media.rtpFlows);
  assert.equal(withoutOlcAck.capabilitySets[0].acknowledgement, 'acknowledged');
  const proposed = signallingMappingCandidatesForFlow(video, video.ssrcs[0], withoutOlcAck.bindings, false);
  assert.deepEqual(proposed.map((candidate) => [candidate.declaredPayloadType, candidate.codec]), [[111, 'H264']]);
  assert.ok(proposed.every((candidate) => candidate.binding?.negotiation === 'proposed'));

  const withoutTcsAck = buildH323Business(result.signalling.h323.events.filter((event) => event.messageType !== 'response.terminalCapabilitySetAck'), result.media.rtpFlows);
  assert.equal(withoutTcsAck.capabilitySets[0].acknowledgement, 'pending');
  // The OLC itself still proves H264/111, but the unacknowledged TCS cannot add event PT 101.
  assert.deepEqual(signallingMappingCandidatesForFlow(video, video.ssrcs[0], withoutTcsAck.bindings, false).map((candidate) => candidate.codec), ['H264']);
  assert.ok(withoutTcsAck.bindings.every((binding) => binding.mediaKind !== 'telephone-event'));
});

test('common H245 static codecs retain signalling candidates without becoming playable by assumption', async () => {
  const result = await analyze('h323-generic-h264.pcap');
  const originalOlc = result.signalling.h323.events.find((event) => event.messageType === 'request.openLogicalChannel'
    && event.correlationHints.forwardLogicalChannelNumber === 102)!;
  const originalAck = result.signalling.h323.events.find((event) => event.messageType === 'response.openLogicalChannelAck'
    && event.correlationHints.forwardLogicalChannelNumber === 102)!;
  const originalFlow = result.media.rtpFlows.find((flow) => flow.fiveTuple.destinationPort === 42001)!;
  const scenarios = [
    ['audioData', 'g711Ulaw64k', 0, 0, 'PCMU', true],
    ['audioData', 'g722-64k', 20, 9, 'G722', false],
    ['audioData', 'g729', 2, 18, 'G729', false],
    ['videoData', 'h261VideoCapability', {}, 31, 'H261', false],
    ['videoData', 'h263VideoCapability', {}, 34, 'H263', false],
  ] as const;

  for (const [kind, codec, codecBody, payloadType, normalized, playable] of scenarios) {
    const events = structuredClone(result.signalling.h323.events.filter((event) => !['request.openLogicalChannel', 'response.openLogicalChannelAck'].includes(event.messageType)
      || event.id === originalOlc.id || event.id === originalAck.id));
    const olc = events.find((event) => event.id === originalOlc.id)!;
    const ack = events.find((event) => event.id === originalAck.id)!;
    const olcBody = (olc.attributes.message as any)[1][1];
    const h2250 = olcBody.forwardLogicalChannelParameters.multiplexParameters[1];
    olcBody.forwardLogicalChannelParameters.dataType = [kind, [codec, codecBody]];
    delete h2250.dynamicRTPPayloadType;
    delete h2250.mediaPacketization;
    delete olc.correlationHints.dynamicRTPPayloadType;
    const ackBody = (ack.attributes.message as any)[1][1];
    delete ackBody.forwardMultiplexAckParameters[1].dynamicRTPPayloadType;
    delete ack.correlationHints.dynamicRTPPayloadType;
    const flow = structuredClone(originalFlow);
    flow.payloadTypes = [payloadType];
    flow.tracks = flow.tracks?.map((track) => ({ ...track, payloadType }));
    const business = buildH323Business(events, [flow]);
    const candidates = signallingMappingCandidatesForFlow(flow, flow.ssrcs[0], business.bindings, false);
    assert.deepEqual(candidates.map((candidate) => [candidate.declaredPayloadType, candidate.codec, candidate.playable]), [[payloadType, normalized, playable]], codec);
    assert.equal(defaultTrackForFlow(flow, flow.ssrcs[0], business.bindings)?.codec, playable ? normalized : undefined, codec);
  }
});


test('acknowledged TCS deltas replace and remove table entries while pending or rejected deltas do not', async () => {
  const result = await analyze('h323-generic-h264.pcap');
  const originalTcs = result.signalling.h323.events.find((event) => event.messageType === 'request.terminalCapabilitySet')!;
  const originalAck = result.signalling.h323.events.find((event) => event.messageType === 'response.terminalCapabilitySetAck')!;
  const base = [originalTcs, originalAck];
  const secondTcs = cloneAt(originalTcs, 'tcs-2', 100);
  const secondAck = cloneAt(originalAck, 'tcs-ack-2', 102);
  (secondTcs.attributes.message as any)[1][1] = {
    sequenceNumber: 8, protocolIdentifier: '0.0.8.245.0.15', capabilityTable: [
      { capabilityTableEntryNumber: 1, capability: ['receiveAudioCapability', ['g722-64k', 20]] },
      { capabilityTableEntryNumber: 2 },
    ],
  };
  (secondAck.attributes.message as any)[1][1].sequenceNumber = 8;
  secondTcs.correlationHints.sequenceNumber = 8;
  secondAck.correlationHints.sequenceNumber = 8;
  const second = buildH323Business([...base, secondTcs, secondAck], []);
  assert.deepEqual(second.capabilitySets.map((set) => set.acknowledgement), ['acknowledged', 'acknowledged']);
  const session = { direction: { sourceAddress: '192.168.1.147', destinationAddress: '192.168.1.224' }, segmentStart: Number.MAX_SAFE_INTEGER };
  const active = acknowledgedCapabilitiesForSession(second.capabilitySets, session);
  assert.equal(active.find((capability) => capability.capabilityTableEntryNumber === 1)?.codec, 'g722-64k');
  assert.ok(!active.some((capability) => capability.capabilityTableEntryNumber === 2));
  assert.ok(active.some((capability) => capability.capabilityTableEntryNumber === 3));

  const thirdTcs = cloneAt(originalTcs, 'tcs-3', 200);
  (thirdTcs.attributes.message as any)[1][1] = {
    sequenceNumber: 9, protocolIdentifier: '0.0.8.245.0.15', capabilityTable: [{ capabilityTableEntryNumber: 3 }],
  };
  thirdTcs.correlationHints.sequenceNumber = 9;
  const pending = buildH323Business([...base, secondTcs, secondAck, thirdTcs], []);
  assert.equal(pending.capabilitySets.find((set) => set.sequenceNumber === 9)?.acknowledgement, 'pending');
  assert.ok(acknowledgedCapabilitiesForSession(pending.capabilitySets, session).some((capability) => capability.capabilityTableEntryNumber === 3));

  const thirdReject = cloneAt(originalAck, 'tcs-reject-3', 202);
  thirdReject.messageType = 'response.terminalCapabilitySetReject';
  thirdReject.attributes.message = ['response', ['terminalCapabilitySetReject', { sequenceNumber: 9, cause: ['undefinedTableEntryUsed', null] }]];
  thirdReject.correlationHints.sequenceNumber = 9;
  const rejected = buildH323Business([...base, secondTcs, secondAck, thirdTcs, thirdReject], []);
  const rejectedSet = rejected.capabilitySets.find((set) => set.sequenceNumber === 9)!;
  assert.equal(rejectedSet.acknowledgement, 'rejected');
  assert.equal(rejectedSet.rejectReason, 'undefinedTableEntryUsed');
  assert.ok(acknowledgedCapabilitiesForSession(rejected.capabilitySets, session).some((capability) => capability.capabilityTableEntryNumber === 3));
});
