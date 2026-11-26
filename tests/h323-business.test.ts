import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { DefaultVoIPAnalyzer } from '../src/analyzers/DefaultVoIPAnalyzer';
import { buildH323Business, restoreManualBindings } from '../src/analyzers/h323-business';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import type { H323SignallingEvent, MediaBinding, VoIPAnalyzeResult } from '../src/analyzers/types';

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
