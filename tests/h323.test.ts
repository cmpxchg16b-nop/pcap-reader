import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { DefaultVoIPAnalyzer } from '../src/analyzers/DefaultVoIPAnalyzer';
import { h323SignallingEventCount } from '../src/analyzers/h323-summary';
import { FileDataSource, withAnalysisResultDefaults } from '../src/analyzers/types';
import type { ProtocolEvent, VoIPAnalyzeResult } from '../src/analyzers/types';
import { decodePerMessage } from '../src/parsers/per';
import { pcap } from './fixture-builder';
import { h323SlowStartPackets } from './h323-fixture-builder';
import data from './h323-fixture-data.json';

const analyzer = new DefaultVoIPAnalyzer();
const fixtureRoot = path.resolve('tests/fixtures');

async function sourceFor(name: string): Promise<FileDataSource> {
  const bytes = await readFile(path.join(fixtureRoot, name));
  return new FileDataSource(`source-${name}`, name, bytes.byteLength, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], name, { lastModified: 0 }));
}

async function analyze(...names: string[]): Promise<VoIPAnalyzeResult> {
  return analyzer.analyze(await Promise.all(names.map(sourceFor)));
}

function eventTypes(result: VoIPAnalyzeResult, layer: string): string[] {
  const signalling = result.signalling.h323.events.filter((event) => event.layer === layer).map((event) => event.messageType);
  return layer === 'rtp-rtcp' ? result.media.packetEvents.map((event) => event.messageType) : signalling;
}

function coreEvents(events: ProtocolEvent[]): unknown {
  return events.map((event) => ({
    layer: event.layer,
    protocol: event.protocol,
    messageType: event.messageType,
    timestamp: event.timestamp,
    transport: event.transport,
    summary: event.summary,
    decodeStatus: event.decodeStatus,
    attributes: event.attributes,
    correlationHints: {
      ...event.correlationHints,
      parentEventId: event.correlationHints.parentEventId ? 'normalized-parent-event' : undefined,
    },
    order: { ...event.order, byteOffset: 0 },
    evidence: { ...event.evidence, packetReferences: event.evidence.packetReferences.map((reference) => ({ ...reference, sourceId: 'source', byteOffset: 0 })) },
  }));
}

test('H.323 signalling count excludes RTP and RTCP packet events', async () => {
  const result = await analyze('h323-slow-start.pcap');
  const signallingCount = result.signalling.h323.events.length;
  assert.ok(signallingCount > 0);
  assert.ok(result.media.packetEvents.length > 0);
  assert.equal(h323SignallingEventCount(result), signallingCount);
  assert.equal(h323SignallingEventCount(null), 0);
});

test('independently encoded PER fixtures decode to their standard outer choices', () => {
  const expected: Record<string, string> = {
    grq: 'gatekeeperRequest', gcf: 'gatekeeperConfirm', grj: 'gatekeeperReject',
    rrq: 'registrationRequest', rcf: 'registrationConfirm', arq: 'admissionRequest', acf: 'admissionConfirm',
    urq: 'unregistrationRequest', ucf: 'unregistrationConfirm',
  };
  for (const [name, encoded] of Object.entries(data.ras)) {
    const value = decodePerMessage('H323-MESSAGES', 'RasMessage', Uint8Array.from(Buffer.from(encoded, 'hex')));
    assert.equal((value as [string, unknown])[0], expected[name], name);
  }
  for (const encoded of Object.values(data.h245)) {
    const value = decodePerMessage('MULTIMEDIA-SYSTEM-CONTROL', 'MultimediaSystemControlMessage', Uint8Array.from(Buffer.from(encoded, 'hex')));
    assert.equal(typeof (value as [string, unknown])[0], 'string');
  }
});

test('RAS layer covers discovery, registration, admission, rejection and unregistration with evidence', async () => {
  const result = await analyze('h323-ras.pcap');
  assert.deepEqual(eventTypes(result, 'ras'), [
    'gatekeeperRequest', 'gatekeeperConfirm', 'gatekeeperReject',
    'registrationRequest', 'registrationConfirm', 'admissionRequest', 'admissionConfirm',
    'unregistrationRequest', 'unregistrationConfirm',
  ]);
  const events = result.signalling.h323.events;
  assert.equal(events[0].correlationHints.requestSeqNum, 29649);
  assert.equal(events[2].correlationHints.rejectReason, 'terminalExcluded');
  assert.equal(events[1].correlationHints.rasAddress, '192.168.1.224:1719');
  assert.equal(events[3].correlationHints.timeToLive, 60);
  assert.ok(events.every((event) => event.evidence.packetReferences.length === 1));
  assert.equal(events[0].evidence.packetReferences[0].packetIndex, 0);
  assert.ok(events[0].evidence.packetReferences[0].byteOffset > 24);
});

test('slow start produces H.225, independent H.245, RTP and compound RTCP events', async () => {
  const result = await analyze('h323-slow-start.pcap');
  assert.deepEqual(eventTypes(result, 'h225'), ['SETUP', 'CALL PROCEEDING', 'ALERTING', 'CONNECT', 'DISCONNECT', 'RELEASE', 'RELEASE COMPLETE']);
  const setup = result.signalling.h323.events.find((event) => event.messageType === 'SETUP');
  assert.ok(setup);
  assert.equal(setup.correlationHints.h245Address, '192.168.1.224:11000');
  assert.equal(setup.correlationHints.callIdentifier, '0x00112233445566778899AABBCCDDEEFF');
  assert.equal(setup.evidence.packetReferences.length, 4);
  assert.equal(setup.evidence.encapsulation, 'tpkt-tcp');
  const coalesced = result.signalling.h323.events.filter((event) => event.messageType === 'CALL PROCEEDING' || event.messageType === 'ALERTING');
  assert.equal(coalesced[0].evidence.packetReferences[0].packetIndex, coalesced[1].evidence.packetReferences[0].packetIndex);
  assert.notEqual(coalesced[0].id, coalesced[1].id);

  assert.deepEqual(eventTypes(result, 'h245'), [
    'request.terminalCapabilitySet', 'request.masterSlaveDetermination',
    'response.terminalCapabilitySetAck', 'response.masterSlaveDeterminationAck',
    'request.openLogicalChannel', 'response.openLogicalChannelAck',
    'request.closeLogicalChannel', 'response.closeLogicalChannelAck', 'command.endSessionCommand',
  ]);
  assert.ok(result.signalling.h323.events.filter((event) => event.layer === 'h245').every((event) => event.evidence.encapsulation === 'tpkt-tcp'));
  assert.equal(result.media.rtpFlows.length, 2);
  assert.deepEqual(eventTypes(result, 'rtp-rtcp'), ['RTP', 'RTP', 'RTP', 'RTP', 'SR', 'SDES']);
  const compound = result.media.packetEvents.filter((event) => event.protocol === 'RTCP');
  assert.equal(compound[0].evidence.packetReferences[0].packetIndex, compound[1].evidence.packetReferences[0].packetIndex);
  assert.deepEqual(compound.map((event) => event.evidence.nestedIndex), [0, 1]);
  assert.equal(compound[1].attributes.cname, 'fixture');
});

test('pcap and pcapng preserve the same H.323 protocol events and ordering', async () => {
  const [legacy, modern] = await Promise.all([analyze('h323-slow-start.pcap'), analyze('h323-slow-start.pcapng')]);
  assert.deepEqual(coreEvents(modern.signalling.h323.events), coreEvents(legacy.signalling.h323.events));
  assert.deepEqual(coreEvents(modern.media.packetEvents), coreEvents(legacy.media.packetEvents));
});

test('Fast Start stays on H.225 evidence and never creates fake H.245 packets', async () => {
  const result = await analyze('h323-fast-start.pcap');
  assert.equal(result.signalling.h323.events.filter((event) => event.layer === 'h245').length, 0);
  const events = result.signalling.h323.events.filter((event) => event.layer === 'h225');
  assert.equal(events.length, 2);
  for (const event of events) {
    const fastStart = event.correlationHints.fastStart;
    assert.ok(Array.isArray(fastStart) && fastStart.length === 1);
    assert.ok(fastStart[0] && typeof fastStart[0] === 'object' && 'openLogicalChannel' in fastStart[0]);
    assert.equal(event.evidence.encapsulation, 'tpkt-tcp');
  }
});

test('h245Control creates tunnelled H.245 events with nested H.225 evidence paths', async () => {
  const result = await analyze('h323-tunneling.pcap');
  const events = result.signalling.h323.events.filter((event) => event.layer === 'h245');
  assert.equal(events.length, 5);
  assert.deepEqual(events.map((event) => event.messageType), [
    'response.terminalCapabilitySetAck', 'request.masterSlaveDetermination', 'command.endSessionCommand',
    'response.terminalCapabilitySetAck', 'request.masterSlaveDetermination',
  ]);
  assert.ok(events.every((event) => event.evidence.encapsulation === 'h225-h245Control'));
  assert.match(events[0].evidence.fieldPath ?? '', /h245Control\[0\]/);
  assert.equal(events[0].correlationHints.sequenceNumber, 1);
  assert.ok(events.every((event) => event.evidence.packetReferences.length === 1));
});

test('invalid TPKT, PER and RTCP stay local diagnostics without fake events', async () => {
  const result = await analyze('h323-negative.pcap');
  const codes = new Set(result.diagnostics.map((item) => item.code));
  assert.ok(codes.has('h323.h225.tpktInvalid'));
  assert.ok(codes.has('h323.h225.invalid'));
  assert.ok(codes.has('rtcp.invalidLength'));
  assert.equal(result.signalling.h323.events.length, 0);
  assert.equal(result.media.packetEvents.length, 0);
});

test('H.323 TCP reassembly works across files and repeated analysis is deterministic', async () => {
  const packets = h323SlowStartPackets();
  const sources = [0, 1].map((part) => {
    const bytes = pcap(packets.filter((_, index) => index % 2 === part));
    const name = `h323-multi-${part}`;
    return new FileDataSource(name, name, bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], name));
  });
  const first = await analyzer.analyze(sources);
  const second = await analyzer.analyze(sources);
  assert.deepEqual(second, first);
  const setup = first.signalling.h323.events.find((event) => event.messageType === 'SETUP');
  assert.deepEqual(new Set(setup?.evidence.packetReferences.map((reference) => reference.sourceId)), new Set(['h323-multi-0', 'h323-multi-1']));
  assert.equal(first.coverage.h323EventsComplete, true);
  assert.equal(first.coverage.mediaPacketEventsComplete, true);
});

test('old persisted results receive empty H.323, media-event and coverage defaults', () => {
  const legacy = {
    sourceIds: [], synthetic: false,
    signalling: { sip: { calls: [] } },
    media: { rtpFlows: [] },
  } as unknown as VoIPAnalyzeResult;
  const restored = withAnalysisResultDefaults(legacy);
  assert.deepEqual(restored.signalling.h323.events, []);
  assert.deepEqual(restored.media.packetEvents, []);
  assert.deepEqual(restored.media.bindings, []);
  assert.deepEqual(restored.signalling.h323.business, { endpoints: [], gatekeepers: [], registrations: [], calls: [], capabilitySets: [], mediaSessions: [], events: [], issues: [] });
  assert.deepEqual(restored.diagnostics, []);
  assert.deepEqual(restored.coverage, { h323EventsComplete: true, mediaPacketEventsComplete: true });
});
