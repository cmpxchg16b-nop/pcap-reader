import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import { extractMediaSamples } from '../src/media/extract';
import { createMediaPlaybackCandidates, preferredPlaybackMode, tracksForPlaybackMode } from '../src/media/playback';
import type { MediaTrackSelection } from '../src/media/types';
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

test('playback mode choices independently select video+audio, video-only and audio-only tracks', () => {
  const selection = { tracks: [video, pcma], telephoneEvents: [], sourceIds: ['source'] };
  assert.deepEqual(tracksForPlaybackMode(selection, 'video-audio').map((track) => track.id), ['video', 'pcma']);
  assert.deepEqual(tracksForPlaybackMode(selection, 'video').map((track) => track.id), ['video']);
  assert.deepEqual(tracksForPlaybackMode(selection, 'audio').map((track) => track.id), ['pcma']);
  assert.equal(preferredPlaybackMode(selection), 'video-audio');
  assert.equal(preferredPlaybackMode({ ...selection, tracks: [pcma] }), 'audio');
  assert.deepEqual(tracksForPlaybackMode({ ...selection, tracks: [video, pcma, opus] }, 'audio'), []);
});

test('H264+PCMA, H264-only and PCMA-only produce actual containers and complete MIME candidates', async () => {
  const input = await source('rtp-remux-h264-pcma.pcap');
  const extraction = await extractMediaSamples([input], { tracks: [video, pcma], telephoneEvents: [], sourceIds: [input.id] });
  const both = createMediaPlaybackCandidates(extraction, 'video-audio');
  assert.equal(both.length, 1);
  assert.equal(both[0].container, 'fmp4');
  assert.match(both[0].mimeType, /^video\/mp4; codecs="avc1\.[0-9A-F]{6}, alaw"$/);
  assert.deepEqual(Array.from(new Set(both[0].fragments.map((fragment) => fragment.trackId))).sort(), [1, 2]);

  const onlyVideo = createMediaPlaybackCandidates({ ...extraction, tracks: extraction.tracks.filter((track) => track.selection.kind === 'video') }, 'video');
  assert.equal(onlyVideo.length, 1);
  assert.match(onlyVideo[0].mimeType, /^video\/mp4; codecs="avc1\.[0-9A-F]{6}"$/);
  assert.ok(!onlyVideo[0].mimeType.includes('alaw'));
  assert.ok(onlyVideo[0].initialization);

  const onlyAudio = createMediaPlaybackCandidates({ ...extraction, tracks: extraction.tracks.filter((track) => track.selection.kind === 'audio') }, 'audio');
  assert.deepEqual(onlyAudio.map((candidate) => candidate.container), ['fmp4', 'wav']);
  assert.equal(onlyAudio[0].mimeType, 'audio/mp4; codecs="alaw"');
  assert.equal(onlyAudio[1].mimeType, 'audio/wav; codecs="pcma"');
  assert.equal(onlyAudio[0].fragments.length > 0, true);
  assert.equal(Buffer.from(onlyAudio[1].fragments[0].data).toString('ascii', 0, 4), 'RIFF');
});

test('Opus audio offers case-correct MP4 Opus and Ogg MIME alternatives with matching bytes', async () => {
  const input = await source('rtp-opus.pcap');
  const extraction = await extractMediaSamples([input], { tracks: [opus], telephoneEvents: [], sourceIds: [input.id] });
  const candidates = createMediaPlaybackCandidates(extraction, 'audio');
  assert.deepEqual(candidates.map((candidate) => candidate.container), ['webm', 'fmp4', 'ogg']);
  assert.equal(candidates[0].mimeType, 'audio/webm; codecs="opus"');
  assert.equal(candidates[1].mimeType, 'audio/mp4; codecs="Opus"');
  assert.equal(candidates[2].mimeType, 'audio/ogg; codecs="opus"');
  assert.equal(Buffer.from(candidates[0].initialization!).subarray(0, 4).toString('hex'), '1a45dfa3');
  assert.ok(Buffer.from(candidates[0].initialization!).includes(Buffer.from('webm')));
  assert.equal(Buffer.from(candidates[0].fragments[0].data).subarray(0, 4).toString('hex'), '1f43b675');
  assert.equal(Buffer.from(candidates[2].fragments[0].data).toString('ascii', 0, 4), 'OggS');
});
