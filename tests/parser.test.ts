import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { DefaultVoIPAnalyzer } from '../src/analyzers/DefaultVoIPAnalyzer';
import type { AnalysisProgress } from '../src/analyzers/progress';
import { FileContentUnavailableError, FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import type { FiveTuple, VoIPAnalyzeResult } from '../src/analyzers/types';
import { loadWorkspace, serializeWorkspaceForStorage, STORAGE_KEY } from '../src/workspace-data';
import type { PersistedWorkspace } from '../src/workspace-data';
import {
  allCallPackets,
  baseTime,
  callId,
  client,
  pcap,
  pcapng,
  primaryCsrcs,
  primarySsrc,
  server,
  sipTcpPackets,
  tcpCallId,
} from './fixture-builder';

const fixtureRoot = path.resolve('tests/fixtures');
const analyzer = new DefaultVoIPAnalyzer();
const hex = (value: number) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;

async function sourceFor(name: string): Promise<FileDataSource> {
  const bytes = await readFile(path.join(fixtureRoot, name));
  const id = `source-${name}`;
  return new FileDataSource(
    id,
    name,
    bytes.byteLength,
    new Date(0).toISOString(),
    new Date(0).toISOString(),
    new File([new Uint8Array(bytes)], name, { lastModified: 0 }),
  );
}

async function analyze(...names: string[]): Promise<VoIPAnalyzeResult> {
  return analyzer.analyze(await Promise.all(names.map(sourceFor)));
}

function coreResult(result: VoIPAnalyzeResult): unknown {
  return {
    synthetic: result.synthetic,
    calls: result.signalling.sip.calls.map((call) => ({
      callId: call.callId,
      from: call.from,
      to: call.to,
      startedAt: call.startedAt,
      messages: call.messages.map((message) => ({
        method: message.method,
        startLine: message.startLine,
        timestamp: message.timestamp,
        headers: message.headers,
        body: message.body,
        transport: message.transport,
      })),
    })),
    flows: result.media.rtpFlows.map((flow) => ({
      id: flow.id,
      packetCount: flow.packetCount,
      totalBytes: flow.totalBytes,
      payloadTypes: flow.payloadTypes,
      ssrcs: flow.ssrcs,
      csrcs: flow.csrcs,
      firstTimestamp: flow.firstPacket?.timestamp,
      lastTimestamp: flow.lastPacket?.timestamp,
    })),
  };
}

test('pcap bytes produce a real SIP call and RTP metadata including SSRC/CSRC separation', async () => {
  const result = await analyze('sip-rtp.pcap');
  assert.equal(result.synthetic, false);
  assert.deepEqual(result.sourceIds, ['source-sip-rtp.pcap']);
  assert.equal(result.signalling.sip.calls.length, 1);
  const call = result.signalling.sip.calls[0];
  assert.equal(call.callId, callId);
  assert.deepEqual(call.messages.map((message) => message.method), ['INVITE', '200 OK', 'ACK', 'BYE', '200 OK']);
  assert.deepEqual(call.messages.map((message) => message.sequence), [1, 2, 3, 4, 5]);
  assert.equal(call.messages[0].headers.Via, 'SIP/2.0/UDP 192.168.1.147:5060; branch=z9hG4bK-fixture-001');
  assert.equal(call.messages[0].headers.Contact, '<sip:alice@192.168.1.147:5060>');
  assert.equal(call.messages[0].headers['Content-Length'], String(Buffer.byteLength(call.messages[0].body ?? '')));
  assert.match(call.messages[0].body ?? '', /m=audio 4000 RTP\/AVP 8/);
  assert.equal(call.messages[0].transport.sourceAddress, client);
  assert.equal(call.messages[0].transport.destinationAddress, server);
  assert.equal(call.messages[0].packetIndex, 0);
  assert.ok((call.messages[0].byteOffset ?? 0) > 24);
  assert.equal(call.messages[0].timestamp, '2026-11-25T02:20:31.024Z');

  assert.equal(result.media.rtpFlows.length, 2);
  const tuple: FiveTuple = { protocol: 'UDP', sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6000 };
  const flow = result.media.rtpFlows.find((item) => item.id === fiveTupleKey(tuple));
  assert.ok(flow);
  assert.equal(flow.packetCount, 3);
  assert.equal(flow.totalBytes, 64);
  assert.deepEqual(flow.payloadTypes, [8]);
  assert.deepEqual(flow.ssrcs, [hex(primarySsrc)]);
  assert.deepEqual(flow.csrcs, primaryCsrcs.map(hex));
  assert.equal(flow.recognition?.confidence, 'heuristic');
  assert.deepEqual(flow.sourceIds, ['source-sip-rtp.pcap']);
  assert.equal(flow.firstPacket?.packetIndex, 3);
  assert.equal(flow.lastPacket?.packetIndex, 5);
});

test('pcapng has the same core result as pcap', async () => {
  const [legacy, modern] = await Promise.all([analyze('sip-rtp.pcap'), analyze('sip-rtp.pcapng')]);
  assert.deepEqual(coreResult(modern), coreResult(legacy));
});

test('big-endian/nanosecond pcap and big-endian/nanosecond-resolution pcapng preserve results', async () => {
  const packets = allCallPackets();
  const variants = [
    pcap(packets, { littleEndian: false, nanoseconds: true }),
    pcapng(packets, { littleEndian: false, resolution: 9 }),
  ];
  const results = await Promise.all(variants.map(async (bytes, index) => {
    const name = `variant-${index}`;
    const source = new FileDataSource(name, name, bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], name));
    return analyzer.analyze([source]);
  }));
  const expected = coreResult(await analyze('sip-rtp.pcap'));
  for (const result of results) assert.deepEqual(coreResult(result), expected);
});

test('SIP over TCP reassembles out-of-order/retransmitted segments and splits coalesced messages', async () => {
  const result = await analyze('sip-tcp.pcap');
  assert.equal(result.synthetic, false);
  assert.equal(result.signalling.sip.calls.length, 1);
  assert.equal(result.media.rtpFlows.length, 0);
  const call = result.signalling.sip.calls[0];
  assert.equal(call.callId, tcpCallId);
  assert.equal(call.transport, 'TCP');
  assert.deepEqual(call.messages.map((message) => message.method), ['INVITE', '200 OK', 'ACK', 'BYE', '200 OK']);
  assert.ok(call.messages.every((message) => message.transport.protocol === 'TCP'));
  assert.match(call.messages[0].body ?? '', /m=audio 4000 RTP\/AVP 8/);
  assert.equal(call.messages[0].headers.Via.includes('SIP/2.0/TCP'), true);
  assert.equal(call.messages[0].packetReferences?.length, 3);
  const ack = call.messages[2];
  const bye = call.messages[3];
  assert.equal(ack.packetIndex, bye.packetIndex);
  assert.notEqual(ack.id, bye.id);
  assert.equal(ack.packetReferences?.length, 1);
  assert.deepEqual(result.diagnostics, []);
});

test('TCP SIP has equivalent pcap/pcapng results and deterministic output', async () => {
  const [legacy, modern, repeated] = await Promise.all([
    analyze('sip-tcp.pcap'), analyze('sip-tcp.pcapng'), analyze('sip-tcp.pcap'),
  ]);
  assert.deepEqual(coreResult(modern), coreResult(legacy));
  assert.deepEqual(repeated, legacy);
});

test('TCP SIP streams can be reassembled across project files', async () => {
  const packets = sipTcpPackets();
  const parts = [packets.filter((_, index) => index % 2 === 0), packets.filter((_, index) => index % 2 === 1)];
  const sources = parts.map((part, index) => {
    const bytes = pcap(part);
    const name = `tcp-multi-${index}`;
    return new FileDataSource(name, name, bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], name));
  });
  const result = await analyzer.analyze(sources);
  assert.equal(result.signalling.sip.calls.length, 1);
  assert.equal(result.signalling.sip.calls[0].messages.length, 5);
  const evidenceSources = new Set(result.signalling.sip.calls[0].messages.flatMap((message) => (message.packetReferences ?? []).map((item) => item.sourceId)));
  assert.deepEqual(evidenceSources, new Set(['tcp-multi-0', 'tcp-multi-1']));
});

test('TCP gaps, incomplete messages, invalid Content-Length and conflicting overlaps are diagnosed', async () => {
  const result = await analyze('tcp-negative.pcap');
  assert.equal(result.signalling.sip.calls.length, 0);
  assert.equal(result.media.rtpFlows.length, 0);
  const codes = new Set(result.diagnostics.map((item) => item.code));
  assert.ok(codes.has('tcp.incompleteMessage'));
  assert.ok(codes.has('tcp.gap'));
  assert.ok(codes.has('tcp.overlapConflict'));
  assert.ok(codes.has('sip.invalidContentLength'));
});

test('SIP and RTP continuity aggregate across multiple files in one project', async () => {
  const result = await analyze('multi-a.pcap', 'multi-b.pcap');
  const call = result.signalling.sip.calls.find((item) => item.callId === callId);
  assert.ok(call);
  assert.equal(call.messages.length, 5);
  assert.deepEqual(new Set(call.messages.map((message) => message.sourceId)), new Set(['source-multi-a.pcap', 'source-multi-b.pcap']));
  assert.equal(result.media.rtpFlows.length, 1);
  assert.equal(result.media.rtpFlows[0].packetCount, 3);
  assert.deepEqual(result.media.rtpFlows[0].sourceIds, ['source-multi-a.pcap', 'source-multi-b.pcap']);
});

test('ordinary UDP, malformed SIP, non-continuous RTP, invalid RTP headers and truncation stay negative', async () => {
  const negative = await analyze('negative.pcap');
  assert.equal(negative.synthetic, false);
  assert.equal(negative.signalling.sip.calls.length, 0);
  assert.equal(negative.media.rtpFlows.length, 0);
  const codes = new Set(negative.diagnostics.map((item) => item.code));
  assert.ok(codes.has('sip.invalid'));
  assert.ok(codes.has('sip.truncatedBody'));
  assert.ok(codes.has('rtp.lowConfidence'));
  assert.ok(codes.has('rtp.invalid'));

  const truncated = await analyze('truncated-record.pcap');
  assert.equal(truncated.signalling.sip.calls.length, 0);
  assert.ok(truncated.diagnostics.some((item) => item.code === 'capture.truncated'));
});

test('real flows never use display text as identity, including a protocol-only key difference', async () => {
  const result = await analyze('sip-rtp.pcap');
  assert.equal(new Set(result.media.rtpFlows.map((flow) => flow.id)).size, 2);
  const udp: FiveTuple = { protocol: 'UDP', sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6000 };
  const tcp: FiveTuple = { ...udp, protocol: 'TCP' };
  const display = (tuple: FiveTuple) => `${tuple.sourceAddress}:${tuple.sourcePort} → ${tuple.destinationAddress}:${tuple.destinationPort}`;
  assert.equal(display(udp), display(tcp));
  assert.notEqual(fiveTupleKey(udp), fiveTupleKey(tcp));
});

test('repeated analysis has deterministic keys, order, summaries and diagnostics', async () => {
  const first = await analyze('sip-rtp.pcap', 'negative.pcap');
  const second = await analyze('sip-rtp.pcap', 'negative.pcap');
  assert.deepEqual(second, first);
});

test('missing runtime file content fails clearly instead of returning static data', async () => {
  const source = new FileDataSource('missing', 'missing.pcap', 100, new Date(0).toISOString(), new Date(0).toISOString());
  await assert.rejects(analyzer.analyze([source]), FileContentUnavailableError);
});

test('workspace persistence restores FileDataSource instances without serializing File bytes', async () => {
  const file = new File([Uint8Array.from([1, 2, 3, 4])], 'runtime.pcap');
  const source = new FileDataSource('runtime-source', 'runtime.pcap', 4, new Date(0).toISOString(), new Date(0).toISOString(), file);
  assert.deepEqual(JSON.parse(JSON.stringify(source)), {
    id: 'runtime-source', kind: 'file', name: 'runtime.pcap', size: 4,
    lastModified: new Date(0).toISOString(), addedAt: new Date(0).toISOString(),
  });

  const persisted = {
    version: 1,
    activeProjectId: 'project',
    projects: [{
      id: 'project', name: 'restored', isDemo: false,
      createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
      sources: [JSON.parse(JSON.stringify(source))],
      analysis: { status: 'idle', lastAnalyzedAt: null, isStale: false, error: null, result: null },
    }],
    selectionByProject: {},
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: { getItem: (key: string) => key === STORAGE_KEY ? JSON.stringify(persisted) : null } },
  });
  try {
    const restored = loadWorkspace().projects[0].sources[0];
    assert.ok(restored instanceof FileDataSource);
    assert.equal(restored.hasContent, false);
    await assert.rejects(restored.read(), FileContentUnavailableError);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('fixture base timestamp is stable', () => {
  assert.equal(new Date(baseTime).toISOString(), '2026-11-25T02:20:31.024Z');
});


test('analysis callback reports real file, packet and result progress with deterministic totals', async () => {
  const source = await sourceFor('sip-tcp.pcap');
  const events: AnalysisProgress[] = [];
  const result = await analyzer.analyze([source], (progress) => events.push(progress));
  assert.equal(events[0].phase, 'reading');
  assert.equal(events[0].filesTotal, 1);
  assert.ok(events.some((event) => event.phase === 'decoding' && event.packetsTotal === 8));
  const complete = events[events.length - 1];
  assert.equal(complete.phase, 'complete');
  assert.equal(complete.filesCompleted, 1);
  assert.equal(complete.packetsRead, 8);
  assert.equal(complete.packetsProcessed, 8);
  assert.equal(complete.packetsTotal, 8);
  assert.equal(complete.calls, 1);
  assert.equal(complete.flows, 0);
  assert.equal(result.signalling.sip.calls.length, 1);
  for (let index = 1; index < events.length; index += 1) {
    assert.ok(events[index].filesCompleted >= events[index - 1].filesCompleted);
    assert.ok(events[index].packetsRead >= events[index - 1].packetsRead);
    assert.ok(events[index].packetsProcessed >= events[index - 1].packetsProcessed);
  }
});

test('localStorage serialization keeps metadata but externalizes real results', async () => {
  const source = await sourceFor('sip-tcp.pcap');
  const result = await analyzer.analyze([source]);
  const workspace: PersistedWorkspace = {
    version: 1,
    activeProjectId: 'indexed-project',
    projects: [{
      id: 'indexed-project', name: 'Indexed result', isDemo: false,
      createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), sources: [source], mediaBindings: [],
      analysis: {
        status: 'succeeded', lastAnalyzedAt: new Date(0).toISOString(), isStale: false,
        error: null, result, resultRef: 'indexeddb',
      },
    }],
    selectionByProject: { 'indexed-project': { section: 'sip', itemId: `sip-call-${tcpCallId}` } },
  };
  const serialized = serializeWorkspaceForStorage(workspace);
  assert.equal(serialized.projects[0].analysis.result, null);
  assert.equal(serialized.projects[0].analysis.resultRef, 'indexeddb');
  assert.equal(JSON.stringify(serialized.projects[0]).includes(tcpCallId), false);
  assert.equal(serialized.selectionByProject['indexed-project'].itemId, `sip-call-${tcpCallId}`);
  assert.equal(workspace.projects[0].analysis.result, result);
});
