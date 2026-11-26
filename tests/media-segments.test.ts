import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import type { MediaBinding } from '../src/analyzers/types';
import { extractMediaSamples } from '../src/media/extract';
import { createMediaPlaybackCandidates } from '../src/media/playback';
import { collectMediaSegments, selectionForSegment } from '../src/media/segments';
import type { MediaTrackSelection } from '../src/media/types';
import { audioFlow, audioSsrc } from './media-fixture-builder';
import { baseTime } from './fixture-builder';

const pcma: MediaTrackSelection = {
  id: 'segment-pcma',
  flowKey: fiveTupleKey({ protocol: 'UDP', ...audioFlow }),
  ssrc: `0x${audioSsrc.toString(16).toUpperCase().padStart(8, '0')}`,
  payloadType: 8,
  kind: 'audio',
  codec: 'PCMA',
};

test('segment collection exposes analyzer-ready IDs, current state and binding membership', () => {
  const base = { source: 'automatic', status: 'automatic', protocol: 'sip', negotiation: 'accepted', flowKey: 'flow', ssrc: 'ssrc', mediaKind: 'audio', codec: 'PCMA', actualPayloadTypes: [8] as number[], evidenceRefs: [] as string[] } as const;
  const bindings: MediaBinding[] = [
    { ...base, id: 'old', segmentId: 'segment-a', segmentStart: 100, segmentEnd: 200, current: false },
    { ...base, id: 'current-audio', segmentId: 'segment-b', segmentStart: 200, current: true },
    { ...base, id: 'current-video', segmentId: 'segment-b', segmentStart: 200, current: true, mediaKind: 'video', codec: 'H264' },
  ];
  const segments = collectMediaSegments(bindings);
  assert.deepEqual(segments.map((segment) => segment.id), ['segment-a', 'segment-b']);
  assert.deepEqual(segments[1].bindingIds, ['current-audio', 'current-video']);
  assert.equal(segments[0].current, false);
  assert.equal(segments[1].current, true);
  assert.equal(segments[0].endTimestampExclusive, 200);
  assert.equal(segments[1].endTimestampExclusive, undefined);
});

test('raw RTP is independently re-read for half-open segment windows and each gets its own playback candidates', async () => {
  const bytes = await readFile(path.resolve('tests/fixtures/rtp-remux-h264-pcma.pcap'));
  const source = new FileDataSource('segments', 'segments.pcap', bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], 'segments.pcap'));
  const windows = [
    { id: 'first', current: false, bindingIds: [], startTimestamp: baseTime, endTimestampExclusive: baseTime + 1000 },
    { id: 'second', current: true, bindingIds: [], startTimestamp: baseTime + 1000, endTimestampExclusive: baseTime + 2000 },
  ];
  const results = [];
  for (const segment of windows) {
    const selection = selectionForSegment({ tracks: [pcma], telephoneEvents: [], sourceIds: [source.id] }, segment);
    const extracted = await extractMediaSamples([source], selection);
    results.push(extracted);
    const candidates = createMediaPlaybackCandidates(extracted, 'audio');
    assert.deepEqual(candidates.map((candidate) => candidate.container), ['fmp4', 'wav']);
    assert.equal(candidates[0].durationMs, 1000);
    assert.equal(candidates[1].durationMs, 1000);
  }
  assert.deepEqual(results.map((result) => result.tracks[0].samples.length), [50, 50]);
  assert.equal(results[0].tracks[0].lastCaptureTimestamp! < baseTime + 1000, true);
  assert.equal(results[1].tracks[0].firstCaptureTimestamp! >= baseTime + 1000, true);
  assert.equal(results[0].tracks[0].samples[49].rtpTimestamp + 160, results[1].tracks[0].samples[0].rtpTimestamp);
});
