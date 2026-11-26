import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import { extractMediaSamples } from '../src/media/extract';
import { createMediaExport, mediaContainerOptions } from '../src/media/exporters';
import type { MediaTrackSamples, MediaTrackSelection } from '../src/media/types';
import data from './media-fixture-data.json';
import { audioFlow, audioSsrc, opusFlow, opusSsrc, videoFlow, videoSsrc } from './media-fixture-builder';

const key = (flow: typeof videoFlow) => fiveTupleKey({ protocol: 'UDP', ...flow });
const ssrc = (value: number) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;
const video: MediaTrackSelection = { id: 'video', flowKey: key(videoFlow), ssrc: ssrc(videoSsrc), payloadType: 111, kind: 'video', codec: 'H264' };
const pcma: MediaTrackSelection = { id: 'pcma', flowKey: key(audioFlow), ssrc: ssrc(audioSsrc), payloadType: 8, kind: 'audio', codec: 'PCMA' };
const opus: MediaTrackSelection = { id: 'opus', flowKey: key(opusFlow), ssrc: ssrc(opusSsrc), payloadType: 111, kind: 'audio', codec: 'OPUS' };
async function source(name: string) {
  const bytes = await readFile(path.resolve('tests/fixtures', name));
  return new FileDataSource(`source-${name}`, name, bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], name));
}
async function extract(names: string[], tracks: MediaTrackSelection[], events = false) {
  const sources = await Promise.all(names.map(source));
  return extractMediaSamples(sources, { tracks, telephoneEvents: events ? [{ flowKey: key(audioFlow), ssrc: ssrc(audioSsrc), payloadType: 101 }] : [], sourceIds: sources.map((item) => item.id) });
}
function bytes(file: { chunks: Uint8Array[] }): Buffer { return Buffer.concat(file.chunks.map((chunk) => Buffer.from(chunk))); }

test('MP4 video export automatically includes compatible PCMA and is deterministic', async () => {
  const extracted = await extract(['rtp-remux-h264-pcma.pcap'], [video, pcma]);
  const output = createMediaExport(extracted, { container: 'mp4', mode: 'video', fileStem: 'call' });
  assert.deepEqual(output.trackList, ['H.264', 'PCMA']);
  assert.equal(output.omittedAudioReason, undefined);
  assert.equal(output.fileName, 'call.mp4');
  assert.equal(createHash('sha256').update(bytes(output)).digest('hex'), '256b11f8aa840b8cf2277ef6086223581d11b5629fa7bb25d963031f1a464704');
});

test('Matroska uses AVCC CodecPrivate and standard WAVEFORMATEX G.711 mapping', async () => {
  const extracted = await extract(['rtp-remux-h264-pcma.pcap'], [video, pcma]);
  const output = createMediaExport(extracted, { container: 'mkv', mode: 'video', fileStem: 'call' });
  const content = bytes(output);
  assert.ok(content.includes(Buffer.from('V_MPEG4/ISO/AVC')));
  assert.ok(content.includes(Buffer.from('A_MS/ACM')));
  assert.ok(content.includes(Buffer.from([6, 0, 1, 0, 0x40, 0x1f, 0, 0])));
  assert.deepEqual(output.trackList, ['H.264', 'PCMA']);
});

test('WAV retains original A-law bytes, and audio-only output excludes telephone-event payloads', async () => {
  const extracted = await extract(['rtp-telephone-event.pcap'], [pcma], true);
  const output = createMediaExport(extracted, { container: 'wav', mode: 'audio', fileStem: 'dtmf' });
  const content = bytes(output);
  assert.equal(content.toString('ascii', 0, 4), 'RIFF');
  assert.equal(content.readUInt16LE(20), 6);
  const dataOffset = content.indexOf(Buffer.from('data'));
  assert.ok(dataOffset > 0);
  const dataLength = content.readUInt32LE(dataOffset + 4);
  const expected = Buffer.from(data.pcma, 'base64').subarray(0, 30 * 160);
  assert.equal(dataLength, expected.length);
  assert.equal(content.subarray(dataOffset + 8, dataOffset + 8 + dataLength).toString('base64'), expected.toString('base64'));
  assert.deepEqual(output.trackList, ['PCMA']);
  assert.ok(!content.includes(Buffer.from([5, 0, 0, 160])));
});

test('video export remains video-only with an explicit reason when audio is absent or unverified for MP4', async () => {
  const noAudio = createMediaExport(await extract(['rtp-remux-h264-pcma.pcap'], [video]), { container: 'mp4', mode: 'video', fileStem: 'video-only' });
  assert.deepEqual(noAudio.trackList, ['H.264']);
  assert.match(noAudio.omittedAudioReason ?? '', /No main audio/);
  const withOpus = createMediaExport(await extract(['rtp-remux-h264-pcma.pcap', 'rtp-opus.pcap'], [video, opus]), { container: 'mp4', mode: 'video', fileStem: 'video-opus' });
  assert.deepEqual(withOpus.trackList, ['H.264']);
  assert.match(withOpus.omittedAudioReason ?? '', /Opus in MP4/);
  const mkv = createMediaExport(await extract(['rtp-remux-h264-pcma.pcap', 'rtp-opus.pcap'], [video, opus]), { container: 'mkv', mode: 'video', fileStem: 'video-opus' });
  assert.deepEqual(mkv.trackList, ['H.264', 'OPUS']);
});

test('audio-only WAV, MP4 and MKV exports ignore a malformed H264 track byte-for-byte', async () => {
  const extracted = await extract(['rtp-remux-h264-pcma.pcap'], [video, pcma]);
  const audio = extracted.tracks.find((track) => track.selection.kind === 'audio')!;
  const videoTrack = extracted.tracks.find((track) => track.selection.kind === 'video')!;
  const malformedVideo: MediaTrackSamples = {
    ...videoTrack,
    config: { ...videoTrack.config!, levelIdc: 255, codec: 'avc1.42C0FF', sps: Uint8Array.from([0x67, 0x42, 0xc0, 0xff]) },
  };
  const withMalformedVideo = { ...extracted, tracks: [malformedVideo, audio] };
  const audioOnly = { ...extracted, tracks: [audio] };
  for (const container of ['wav', 'mp4', 'mkv'] as const) {
    const expected = createMediaExport(audioOnly, { container, mode: 'audio', fileStem: 'audio-only' });
    const actual = createMediaExport(withMalformedVideo, { container, mode: 'audio', fileStem: 'audio-only' });
    assert.deepEqual(bytes(actual), bytes(expected), container);
    assert.deepEqual(actual.trackList, ['PCMA'], container);
  }
});

test('capability matrix offers native Opus Ogg but never G.711 to Ogg conversion', async () => {
  const g711 = await extract(['rtp-remux-h264-pcma.pcap'], [pcma]);
  const g711Options = mediaContainerOptions(g711, 'audio');
  assert.equal(g711Options.find((option) => option.container === 'wav')?.available, true);
  assert.equal(g711Options.find((option) => option.container === 'ogg')?.available, false);
  const nativeOpus = await extract(['rtp-opus.pcap'], [opus]);
  const opusOptions = mediaContainerOptions(nativeOpus, 'audio');
  assert.equal(opusOptions.find((option) => option.container === 'ogg')?.available, true);
  const output = createMediaExport(nativeOpus, { container: 'ogg', mode: 'audio', fileStem: 'native-opus' });
  const content = bytes(output);
  assert.equal(content.toString('ascii', 0, 4), 'OggS');
  assert.ok(content.includes(Buffer.from('OpusHead')));
  assert.equal(output.byteLength, 2915);
  for (const packet of data.opusPackets) assert.ok(content.includes(Buffer.from(packet, 'base64')));
});
