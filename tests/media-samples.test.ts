import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import { extractMediaSamples } from '../src/media/extract';
import { buildMediaSamples, nalsFromLengthPrefixed, opusPacketSampleCount, parseH264Sps } from '../src/media/samples';
import type { MediaTrackSelection, RtpPayloadPacket } from '../src/media/types';
import data from './media-fixture-data.json';
import { audioFlow, audioSsrc, h264PcmaPackets, opusFlow, opusSsrc, pcmuFlow, pcmuSsrc, videoFlow, videoSsrc } from './media-fixture-builder';
import { baseTime, pcap, rtp, udpFrame } from './fixture-builder';

async function sourceFor(name: string) {
  const bytes = await readFile(path.resolve('tests/fixtures', name));
  return new FileDataSource(`source-${name}`, name, bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], name));
}
function ssrc(value: number): string { return `0x${value.toString(16).toUpperCase().padStart(8, '0')}`; }
function flowKey(flow: { sourceAddress: string; sourcePort: number; destinationAddress: string; destinationPort: number }): string {
  return fiveTupleKey({ protocol: 'UDP', ...flow });
}
function track(codec: 'H264' | 'PCMA' | 'PCMU' | 'OPUS', id = codec.toLowerCase()): MediaTrackSelection {
  const video = codec === 'H264';
  const opus = codec === 'OPUS';
  const pcmu = codec === 'PCMU';
  const flow = video ? videoFlow : opus ? opusFlow : pcmu ? pcmuFlow : audioFlow;
  return { id, flowKey: flowKey(flow), ssrc: ssrc(video ? videoSsrc : opus ? opusSsrc : pcmu ? pcmuSsrc : audioSsrc), payloadType: codec === 'PCMA' ? 8 : codec === 'PCMU' ? 0 : 111, kind: video ? 'video' : 'audio', codec };
}
async function extract(name: string, tracks: MediaTrackSelection[], withEvents = false) {
  const source = await sourceFor(name);
  return extractMediaSamples([source], {
    tracks,
    telephoneEvents: withEvents ? [{ flowKey: flowKey(audioFlow), ssrc: ssrc(audioSsrc), payloadType: 101 }] : [],
    sourceIds: [source.id],
  });
}
function joined(bytes: Uint8Array[]): Buffer { return Buffer.concat(bytes.map((item) => Buffer.from(item))); }

test('real H.264 and PCMA RTP become samples without re-encoding or a fixed frame rate', async () => {
  const result = await extract('rtp-remux-h264-pcma.pcap', [track('H264'), track('PCMA')]);
  const video = result.tracks.find((item) => item.selection.codec === 'H264');
  const audio = result.tracks.find((item) => item.selection.codec === 'PCMA');
  assert.ok(video && audio);
  assert.equal(video.samples.length, 10);
  assert.equal(video.config?.width, 64);
  assert.equal(video.config?.height, 64);
  assert.match(video.config?.codec ?? '', /^avc1\.[0-9A-F]{6}$/);
  assert.equal(video.durationMs, 2000);
  assert.equal(audio.samples.length, 100);
  assert.equal(audio.durationMs, 2000);
  assert.equal(joined(audio.samples.map((sample) => sample.data)).toString('base64'), data.pcma);
  const originalNonParameters = data.h264Nals.filter((encoded) => ![7, 8].includes(Buffer.from(encoded, 'base64')[0] & 0x1f));
  const rebuiltNonParameters = video.samples.flatMap((sample) => nalsFromLengthPrefixed(sample.data)).filter((nal) => ![7, 8].includes(nal[0] & 0x1f));
  assert.equal(rebuiltNonParameters.length, originalNonParameters.length);
  rebuiltNonParameters.forEach((nal, index) => assert.equal(Buffer.from(nal).toString('base64'), originalNonParameters[index]));
  assert.ok(video.samples.some((sample) => sample.keyframe));
  assert.equal(video.missingPacketCount, 0);
});

test('pcap and pcapng extraction preserve compressed samples and timing', async () => {
  const legacy = await extract('rtp-remux-h264-pcma.pcap', [track('H264'), track('PCMA')]);
  const modern = await extract('rtp-remux-h264-pcma.pcapng', [track('H264'), track('PCMA')]);
  const normalize = (value: typeof legacy) => value.tracks.map((item) => ({ codec: item.selection.codec, config: item.config ? { ...item.config, sps: Buffer.from(item.config.sps).toString('base64'), pps: Buffer.from(item.config.pps).toString('base64') } : undefined, samples: item.samples.map((sample) => ({ ...sample, data: Buffer.from(sample.data).toString('base64') })) }));
  assert.deepEqual(normalize(modern), normalize(legacy));
});

test('PCMU and native Opus payloads remain byte-identical', async () => {
  const pcmu = await extract('rtp-remux-pcmu.pcap', [track('PCMU')]);
  assert.equal(joined(pcmu.tracks[0].samples.map((sample) => sample.data)).toString('base64'), data.pcmu);
  const opus = await extract('rtp-opus.pcap', [track('OPUS')]);
  assert.deepEqual(opus.tracks[0].samples.map((sample) => Buffer.from(sample.data).toString('base64')), data.opusPackets);
  assert.equal(opus.tracks[0].samples.reduce((sum, sample) => sum + sample.sourceSampleCount, 0), 24960);
});

test('same-SSRC telephone-events are excluded, duplicated retransmission is removed, and event sequence holes are not audio loss', async () => {
  const result = await extract('rtp-telephone-event.pcap', [track('PCMA')], true);
  const audio = result.tracks[0];
  assert.equal(audio.samples.length, 30);
  assert.equal(audio.duplicatePacketCount, 1);
  assert.equal(audio.sequenceGapCount, 0);
  assert.equal(audio.missingPacketCount, 0);
  assert.equal(audio.telephoneEventSequenceCount, 3);
  assert.equal(result.telephoneEvents.length, 3);
  assert.deepEqual(result.telephoneEvents.map((event) => [event.event, event.duration, event.end]), [[5, 160, false], [5, 320, false], [5, 480, true]]);
  const expected = Buffer.from(data.pcma, 'base64').subarray(0, 30 * 160).toString('base64');
  assert.equal(joined(audio.samples.map((sample) => sample.data)).toString('base64'), expected);
  assert.ok(!audio.samples.some((sample) => sample.data.length === 4 && sample.data[0] === 5));
});

test('an unexplained RTP sequence gap is still diagnosed after track classification', async () => {
  const sourceBytes = pcap([0, 1, 2].map((index) => udpFrame({ timestamp: baseTime + index * 20, ...audioFlow, payload: rtp({ sequence: index === 0 ? 100 : index + 101, timestamp: index * 160, ssrc: audioSsrc, payloadType: 8, payload: Buffer.from(data.pcma, 'base64').subarray(index * 160, index * 160 + 160) }) })));
  const source = new FileDataSource('gap', 'gap.pcap', sourceBytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(sourceBytes)], 'gap.pcap'));
  const result = await extractMediaSamples([source], { tracks: [track('PCMA')], telephoneEvents: [], sourceIds: ['gap'] });
  assert.equal(result.tracks[0].sequenceGapCount, 1);
  assert.equal(result.tracks[0].missingPacketCount, 1);
  assert.equal(result.tracks[0].samples.length, 3);
});

test('telephone-event-only capture reports no main audio instead of synthesizing a track', async () => {
  await assert.rejects(extract('rtp-telephone-event-only.pcap', [track('PCMA')], true), (error: unknown) => (error as { code?: string }).code === 'no-main-audio');
});

function packet(payload: Buffer, sequence: number, timestamp: number, marker = true): RtpPayloadPacket {
  return { sourceId: 'unit', timestamp: baseTime + sequence, sourceOrder: 0, packetIndex: sequence, byteOffset: 0, sequence, extendedSequence: sequence, rtpTimestamp: timestamp, payloadType: 111, marker, payload };
}

test('invalid H264 levels are rejected before a track can reach playback or export', () => {
  const nals = data.h264Nals.map((value) => Buffer.from(value, 'base64'));
  const sps = nals.find((value) => (value[0] & 0x1f) === 7)!;
  const pps = nals.find((value) => (value[0] & 0x1f) === 8)!;
  const idr = nals.find((value) => (value[0] & 0x1f) === 5)!;
  assert.equal(parseH264Sps(sps).width, 64);
  const invalid = Buffer.from(sps);
  invalid[3] = 255;
  assert.throws(() => parseH264Sps(invalid), (error: unknown) => (error as { code?: string }).code === 'h264.invalid-sps');
  const diagnostics: import('../src/media/types').MediaDiagnostic[] = [];
  assert.throws(() => buildMediaSamples(track('H264'), [packet(invalid, 1, 90000), packet(pps, 2, 90000), packet(idr, 3, 90000)], stats(), diagnostics), (error: unknown) => (error as { code?: string }).code === 'h264.missing-idr');
  assert.ok(diagnostics.some((item) => item.code === 'h264.invalid-sps' && item.message.includes('level_idc 255')));
});

test('missing parameter sets or IDR and incomplete FU sequences fail explicitly', () => {
  const nals = data.h264Nals.map((value) => Buffer.from(value, 'base64'));
  const sps = nals.find((value) => (value[0] & 0x1f) === 7)!;
  const pps = nals.find((value) => (value[0] & 0x1f) === 8)!;
  const idr = nals.find((value) => (value[0] & 0x1f) === 5)!;
  const nonIdr = nals.find((value) => (value[0] & 0x1f) === 1)!;
  assert.throws(() => buildMediaSamples(track('H264'), [packet(idr, 1, 90000)], stats(), []), (error: unknown) => (error as { code?: string }).code === 'h264.missing-parameter-sets');
  assert.throws(() => buildMediaSamples(track('H264'), [packet(sps, 1, 90000), packet(pps, 2, 90000), packet(nonIdr, 3, 90000)], stats(), []), (error: unknown) => (error as { code?: string }).code === 'h264.missing-idr');
  const diagnostics: import('../src/media/types').MediaDiagnostic[] = [];
  const split = Math.floor(idr.length / 2);
  const indicator = (idr[0] & 0xe0) | 28;
  const type = idr[0] & 0x1f;
  const fragmented = [
    packet(sps, 1, 80000), packet(pps, 2, 80000),
    packet(Buffer.concat([Buffer.from([indicator, 0x80 | type]), idr.subarray(1, split)]), 3, 90000, false),
    packet(Buffer.concat([Buffer.from([indicator, 0x40 | type]), idr.subarray(split)]), 5, 90000, true),
  ];
  assert.throws(() => buildMediaSamples(track('H264'), fragmented, stats(), diagnostics), (error: unknown) => (error as { code?: string }).code === 'h264.missing-idr');
  assert.ok(diagnostics.some((item) => item.code === 'h264.fu-sequence-gap'));
});

function stats() {
  return { inputPacketCount: 1, duplicatePacketCount: 0, discardedPacketCount: 0, sequenceGapCount: 0, missingPacketCount: 0, telephoneEventSequenceCount: 0 };
}

test('Opus packet duration parsing accepts every source packet and rejects malformed input', () => {
  for (const encoded of data.opusPackets) assert.ok(opusPacketSampleCount(Buffer.from(encoded, 'base64')) > 0);
  assert.throws(() => opusPacketSampleCount(new Uint8Array()));
});


test('a damaged FU access unit is isolated and a later IDR restores H264 output', () => {
  const nals = data.h264Nals.map((value) => Buffer.from(value, 'base64'));
  const sps = nals.find((value) => (value[0] & 0x1f) === 7)!;
  const pps = nals.find((value) => (value[0] & 0x1f) === 8)!;
  const idr = nals.find((value) => (value[0] & 0x1f) === 5)!;
  const nonIdr = nals.find((value) => (value[0] & 0x1f) === 1)!;
  const split = Math.floor(idr.length / 2);
  const indicator = (idr[0] & 0xe0) | 28;
  const type = idr[0] & 0x1f;
  const diagnostics: import('../src/media/types').MediaDiagnostic[] = [];
  const result = buildMediaSamples(track('H264'), [
    packet(sps, 1, 80000), packet(pps, 2, 80000),
    packet(Buffer.concat([Buffer.from([indicator, 0x80 | type]), idr.subarray(1, split)]), 3, 90000, false),
    packet(Buffer.concat([Buffer.from([indicator, 0x40 | type]), idr.subarray(split)]), 5, 90000, true),
    packet(idr, 6, 91000), packet(nonIdr, 7, 92000),
  ], stats(), diagnostics);
  assert.equal(result.samples.length, 2);
  assert.equal(result.samples[0].keyframe, true);
  assert.equal(result.status, 'partial');
  assert.ok(diagnostics.some((item) => item.code === 'h264.fu-sequence-gap'));
  assert.ok(result.segments!.some((segment) => segment.droppedSamples > 0));
});

test('an RTP gap inside a multi-NAL IDR discards the incomplete AU and its dependents until recovery', () => {
  const nals = data.h264Nals.map((value) => Buffer.from(value, 'base64'));
  const sps = nals.find((value) => (value[0] & 0x1f) === 7)!;
  const pps = nals.find((value) => (value[0] & 0x1f) === 8)!;
  const idr = nals.find((value) => (value[0] & 0x1f) === 5)!;
  const nonIdr = nals.find((value) => (value[0] & 0x1f) === 1)!;
  const diagnostics: import('../src/media/types').MediaDiagnostic[] = [];
  const result = buildMediaSamples(track('H264'), [
    packet(sps, 1, 90000), packet(pps, 2, 90000), packet(idr, 3, 90000),
    packet(sps, 4, 91000), packet(pps, 5, 91000), packet(idr, 6, 91000), packet(idr, 8, 91000),
    packet(nonIdr, 9, 92000),
    packet(idr, 10, 93000), packet(nonIdr, 11, 94000),
  ], stats(), diagnostics);
  assert.deepEqual(result.samples.map((sample) => sample.rtpTimestamp), [90000, 93000, 94000]);
  assert.equal(result.samples[0].durationMs, 9);
  assert.equal(result.samples[1].keyframe, true);
  assert.equal(result.status, 'partial');
  assert.ok(diagnostics.some((item) => item.code === 'h264.au-sequence-gap'));
  assert.ok(diagnostics.some((item) => item.code === 'h264.awaiting-recovery-idr'));
});

test('an IDR missing parameters does not prevent a later configured IDR from starting playback', () => {
  const nals = data.h264Nals.map((value) => Buffer.from(value, 'base64'));
  const sps = nals.find((value) => (value[0] & 0x1f) === 7)!;
  const pps = nals.find((value) => (value[0] & 0x1f) === 8)!;
  const idr = nals.find((value) => (value[0] & 0x1f) === 5)!;
  const nonIdr = nals.find((value) => (value[0] & 0x1f) === 1)!;
  const diagnostics: import('../src/media/types').MediaDiagnostic[] = [];
  const result = buildMediaSamples(track('H264'), [
    packet(idr, 1, 90000), packet(sps, 2, 91000), packet(pps, 3, 91000), packet(idr, 4, 91000), packet(nonIdr, 5, 92000),
  ], stats(), diagnostics);
  assert.equal(result.samples.length, 2);
  assert.equal(result.samples[0].rtpTimestamp, 91000);
  assert.ok(diagnostics.some((item) => item.code === 'h264.missing-parameter-sets'));
});

test('SPS changes create a new configuration generation instead of stopping the track', () => {
  const nals = data.h264Nals.map((value) => Buffer.from(value, 'base64'));
  const sps = nals.find((value) => (value[0] & 0x1f) === 7)!;
  const changedSps = Buffer.from(sps);
  changedSps[3] = changedSps[3] === 42 ? 40 : 42;
  const pps = nals.find((value) => (value[0] & 0x1f) === 8)!;
  const idr = nals.find((value) => (value[0] & 0x1f) === 5)!;
  const nonIdr = nals.find((value) => (value[0] & 0x1f) === 1)!;
  const diagnostics: import('../src/media/types').MediaDiagnostic[] = [];
  const result = buildMediaSamples(track('H264'), [
    packet(sps, 1, 90000), packet(pps, 2, 90000), packet(idr, 3, 90000), packet(nonIdr, 4, 91000),
    packet(changedSps, 5, 92000), packet(pps, 6, 92000), packet(idr, 7, 92000), packet(nonIdr, 8, 93000),
  ], stats(), diagnostics);
  assert.equal(result.samples.length, 4);
  assert.equal(result.configurations?.length, 2);
  assert.equal(result.segments?.length, 2);
  assert.notEqual(result.samples[0].configurationId, result.samples[2].configurationId);
  assert.equal(result.status, 'degraded');
  assert.ok(diagnostics.some((item) => item.code === 'h264.parameter-set-change'));
});

test('invalid Opus packets are isolated without discarding later valid audio', () => {
  const valid = Buffer.from(data.opusPackets[0], 'base64');
  const diagnostics: import('../src/media/types').MediaDiagnostic[] = [];
  const result = buildMediaSamples(track('OPUS'), [
    packet(Buffer.from([0xff, 0x3f]), 1, 0), packet(valid, 2, 960),
  ], stats(), diagnostics);
  assert.equal(result.samples.length, 1);
  assert.equal(Buffer.from(result.samples[0].data).toString('base64'), data.opusPackets[0]);
  assert.equal(result.status, 'partial');
  assert.ok(diagnostics.some((item) => item.code === 'opus.invalid-packet'));
});

test('one failed selected track does not block another track or DTMF extraction', async () => {
  const missingVideo = { ...track('H264'), payloadType: 96 };
  const result = await extract('rtp-remux-h264-pcma.pcap', [missingVideo, track('PCMA')]);
  assert.deepEqual(result.tracks.map((item) => item.selection.codec), ['PCMA']);
  assert.equal(result.tracks[0].samples.length, 100);
  assert.ok(result.diagnostics.some((item) => item.code === 'no-target-stream' && item.trackId === missingVideo.id));
});
