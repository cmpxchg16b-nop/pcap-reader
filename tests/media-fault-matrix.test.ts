import assert from 'node:assert/strict';
import test from 'node:test';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import { extractMediaSamples } from '../src/media/extract';
import { nalsFromLengthPrefixed } from '../src/media/samples';
import type { MediaExtractionResult, MediaTrackSelection } from '../src/media/types';
import { pcap } from './fixture-builder';
import type { FixturePacket } from './fixture-builder';
import { audioFlow, audioSsrc, h264PcmaPackets, videoFlow, videoSsrc } from './media-fixture-builder';
import data from './media-fixture-data.json';

const video: MediaTrackSelection = {
  id: 'fault-video', flowKey: fiveTupleKey({ protocol: 'UDP', ...videoFlow }),
  ssrc: `0x${videoSsrc.toString(16).toUpperCase()}`, payloadType: 111, kind: 'video', codec: 'H264',
};
const audio: MediaTrackSelection = {
  id: 'fault-audio', flowKey: fiveTupleKey({ protocol: 'UDP', ...audioFlow }),
  ssrc: `0x${audioSsrc.toString(16).toUpperCase()}`, payloadType: 8, kind: 'audio', codec: 'PCMA',
};
const baseline = h264PcmaPackets();
const videoIndexes = baseline.flatMap((packet, index) => packet.frame.readUInt32BE(50) === videoSsrc ? [index] : []);
const originalNals = new Set(data.h264Nals);
let sourceGeneration = 0;

function clonePackets(packets: FixturePacket[]): FixturePacket[] {
  return packets.map((packet) => ({ timestamp: packet.timestamp, frame: Buffer.from(packet.frame) }));
}

async function run(packets: FixturePacket[]): Promise<MediaExtractionResult> {
  const bytes = pcap(packets);
  const id = `fault-${sourceGeneration++}`;
  const source = new FileDataSource(id, `${id}.pcap`, bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], `${id}.pcap`));
  const result = await extractMediaSamples([source], { tracks: [video, audio], telephoneEvents: [], sourceIds: [id] });
  const audioTrack = result.tracks.find((track) => track.selection.id === audio.id);
  assert.ok(audioTrack, 'video damage must not remove the independent PCMA track');
  assert.equal(audioTrack.samples.length, 100);
  assert.equal(Buffer.concat(audioTrack.samples.map((sample) => Buffer.from(sample.data))).toString('base64'), data.pcma);
  for (const track of result.tracks) {
    assert.equal(track.segments?.reduce((sum, segment) => sum + segment.usableSamples, 0), track.samples.length);
    assert.ok(track.samples.length > 0);
  }
  return result;
}

function assertOnlyOriginalVideoBytes(result: MediaExtractionResult): void {
  const track = result.tracks.find((item) => item.selection.id === video.id);
  if (!track) return;
  assert.ok(track.samples.length <= 10);
  for (const sample of track.samples) {
    for (const nal of nalsFromLengthPrefixed(sample.data)) {
      assert.ok(originalNals.has(Buffer.from(nal).toString('base64')), 'output contains bytes not present in the source fixture');
    }
  }
}

function fingerprint(result: MediaExtractionResult): unknown {
  return {
    tracks: result.tracks.map((track) => ({
      id: track.selection.id,
      status: track.status,
      stats: [track.inputPacketCount, track.duplicatePacketCount, track.discardedPacketCount, track.sequenceGapCount, track.missingPacketCount],
      segments: track.segments?.map((segment) => [segment.status, segment.usableSamples, segment.droppedSamples]),
      samples: track.samples.map((sample) => [Buffer.from(sample.data).toString('base64'), sample.presentationTimeMs, sample.keyframe]),
    })),
    diagnostics: result.diagnostics.map((item) => [item.code, item.packetIndex, item.trackId]),
  };
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

test('fault matrix drops every video packet independently without damaging audio or inventing H264 bytes', async () => {
  assert.ok(videoIndexes.length > 1);
  for (const dropped of videoIndexes) {
    const packets = baseline.filter((_, index) => index !== dropped);
    const result = await run(packets);
    assertOnlyOriginalVideoBytes(result);
    const videoTrack = result.tracks.find((track) => track.selection.id === video.id);
    if (videoTrack) assert.ok(videoTrack.samples.length <= 10);
  }
});

test('fault matrix covers head, tail, burst, periodic and seeded random loss deterministically', async () => {
  const random = seededRandom(0x52415047);
  const variants = new Map<string, FixturePacket[]>([
    ['head', baseline.filter((_, index) => !videoIndexes.slice(0, 2).includes(index))],
    ['tail', baseline.filter((_, index) => !videoIndexes.slice(-2).includes(index))],
    ['burst', baseline.filter((_, index) => !videoIndexes.slice(4, 8).includes(index))],
    ['periodic', baseline.filter((_, index) => !videoIndexes.filter((_, position) => position % 3 === 0).includes(index))],
    ['random', baseline.filter((_, index) => !videoIndexes.includes(index) || random() >= 0.3)],
  ]);
  for (const [name, packets] of variants) {
    const first = await run(packets);
    assertOnlyOriginalVideoBytes(first);
    if (name === 'random') {
      const second = await run(packets);
      assert.deepEqual(fingerprint(second), fingerprint(first));
    }
  }
});

test('fault matrix removes exact retransmissions without duplicating compressed samples', async () => {
  const packets = clonePackets(baseline);
  const duplicates = videoIndexes.map((index) => ({ timestamp: baseline[index].timestamp + 0.05, frame: Buffer.from(baseline[index].frame) }));
  const result = await run([...packets, ...duplicates].sort((left, right) => left.timestamp - right.timestamp));
  const track = result.tracks.find((item) => item.selection.id === video.id);
  assert.equal(track?.samples.length, 10);
  assert.equal(track?.duplicatePacketCount, videoIndexes.length);
  assertOnlyOriginalVideoBytes(result);
});

test('fault matrix restores every adjacent out-of-order video packet pair within the bounded window', async () => {
  for (let position = 0; position < videoIndexes.length - 1; position += 1) {
    const packets = clonePackets(baseline);
    const left = videoIndexes[position];
    const right = videoIndexes[position + 1];
    packets[left].frame = Buffer.from(baseline[right].frame);
    packets[right].frame = Buffer.from(baseline[left].frame);
    const result = await run(packets);
    assert.equal(result.tracks.find((track) => track.selection.id === video.id)?.samples.length, 10);
    assertOnlyOriginalVideoBytes(result);
  }
});

test('fault matrix isolates conflicting retransmission and a truncated STAP-A', async () => {
  const conflict = clonePackets(baseline);
  const index = videoIndexes[1];
  const changed = Buffer.from(conflict[index].frame);
  changed[changed.length - 1] ^= 0x5a;
  conflict.push({ timestamp: conflict[index].timestamp + 0.1, frame: changed });
  conflict.sort((left, right) => left.timestamp - right.timestamp);
  const conflictResult = await run(conflict);
  assert.ok(conflictResult.diagnostics.some((item) => item.code === 'rtp.sequenceConflict'));
  assertOnlyOriginalVideoBytes(conflictResult);

  const truncated = clonePackets(baseline);
  const stap = videoIndexes.find((index) => (baseline[index].frame[54] & 0x1f) === 24);
  assert.ok(stap !== undefined);
  truncated[stap].frame = truncated[stap].frame.subarray(0, truncated[stap].frame.length - 1);
  const truncatedResult = await run(truncated);
  assert.ok(truncatedResult.diagnostics.some((item) => ['packet.truncated', 'rtp.invalid', 'h264.invalid-stap'].includes(item.code)));
  assertOnlyOriginalVideoBytes(truncatedResult);
});

test('fault matrix changes PT, SSRC, Marker, sequence, RTP timestamp and destination port locally', async () => {
  const mutations: Array<(frame: Buffer) => void> = [
    (frame) => { frame[43] = (frame[43] & 0x80) | 112; },
    (frame) => { frame.writeUInt32BE(videoSsrc + 1, 50); },
    (frame) => { frame[43] ^= 0x80; },
    (frame) => { frame.writeUInt16BE((frame.readUInt16BE(44) + 17) & 0xffff, 44); },
    (frame) => { frame.writeUInt32BE((frame.readUInt32BE(46) - 18_000) >>> 0, 46); },
    (frame) => { frame.writeUInt16BE(42998, 36); },
  ];
  for (const mutate of mutations) {
    const packets = clonePackets(baseline);
    const target = videoIndexes[Math.floor(videoIndexes.length / 2)];
    mutate(packets[target].frame);
    const result = await run(packets);
    for (const track of result.tracks) {
      assert.ok(track.status !== 'unplayable');
      assert.equal(track.samples.length > 0, true);
    }
  }
});
