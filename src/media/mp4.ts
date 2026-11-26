import { concatBytes, write32 } from './samples';
import type { MediaExtractionResult, MediaSample, MediaTrackSamples } from './types';
import { MediaProcessingError } from './types';

const ZERO = new Uint8Array();
const u8 = (value: number) => Uint8Array.from([value & 0xff]);
const u16 = (value: number) => Uint8Array.from([(value >> 8) & 0xff, value & 0xff]);
const u32 = (value: number) => write32(value);
const i32 = (value: number) => write32(value >>> 0);
function u64(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) throw new MediaProcessingError('mp4.timestamp-overflow', 'An MP4 timestamp is outside the safe unsigned range.');
  const result = new Uint8Array(8);
  new DataView(result.buffer).setBigUint64(0, BigInt(value), false);
  return result;
}
function ascii(value: string): Uint8Array { return Uint8Array.from(Array.from(value).map((character) => character.charCodeAt(0) & 0xff)); }
function cstring(value: string): Uint8Array { return concatBytes(ascii(value), u8(0)); }
export function box(type: string, ...body: Uint8Array[]): Uint8Array {
  if (type.length !== 4) throw new TypeError(`Invalid MP4 box type ${type}.`);
  return concatBytes(u32(8 + body.reduce((sum, item) => sum + item.length, 0)), ascii(type), ...body);
}
function fullBox(type: string, version: number, flags: number, ...body: Uint8Array[]): Uint8Array {
  return box(type, u8(version), Uint8Array.from([(flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]), ...body);
}
function timescale(track: MediaTrackSamples): number { return track.selection.kind === 'video' ? 1_000_000 : track.clockRate; }
function duration(sample: MediaSample, track: MediaTrackSamples): number {
  return track.selection.kind === 'video' ? Math.max(0, Math.round(sample.durationMs * 1000)) : sample.sourceSampleCount;
}
function timestamp(sample: MediaSample, track: MediaTrackSamples): number {
  return Math.max(0, Math.round(sample.presentationTimeMs * timescale(track) / 1000));
}
export function avcC(track: MediaTrackSamples): Uint8Array {
  const config = track.config;
  if (!config) throw new MediaProcessingError('mp4.missing-h264-config', 'H.264 track has no SPS/PPS configuration.', track.selection.id);
  return box('avcC', u8(1), u8(config.profileIdc), u8(config.constraintFlags), u8(config.levelIdc), u8(0xff), u8(0xe1), u16(config.sps.length), config.sps, u8(1), u16(config.pps.length), config.pps);
}
function videoSampleEntry(track: MediaTrackSamples): Uint8Array {
  const config = track.config;
  if (!config) throw new MediaProcessingError('mp4.missing-h264-config', 'H.264 track has no SPS/PPS configuration.', track.selection.id);
  const compressor = new Uint8Array(32);
  compressor[0] = 11;
  compressor.set(ascii('RTP no re-encode'), 1);
  return box('avc1', ZERO, new Uint8Array(6), u16(1), u16(0), u16(0), new Uint8Array(12), u16(config.width), u16(config.height), u32(0x00480000), u32(0x00480000), u32(0), u16(1), compressor, u16(0x0018), u16(0xffff), avcC(track));
}
function audioSampleEntry(track: MediaTrackSamples): Uint8Array {
  const codec = track.selection.codec;
  if (codec === 'H264') throw new MediaProcessingError('mp4.invalid-track', 'H.264 is not an audio sample entry.', track.selection.id);
  const name = codec === 'PCMA' ? 'alaw' : codec === 'PCMU' ? 'ulaw' : 'Opus';
  const base = box(name, new Uint8Array(6), u16(1), u16(0), u16(0), u32(0), u16(1), u16(codec === 'OPUS' ? 16 : 8), u16(0), u16(0), u32((track.clockRate & 0xffff) << 16));
  if (codec !== 'OPUS') return base;
  // dOps uses zero pre-skip because RTP does not carry the original encoder lookahead.
  const opusSpecific = box('dOps', u8(0), u8(1), u16(0), u32(0), u16(0), u8(0));
  return box(name, new Uint8Array(6), u16(1), u16(0), u16(0), u32(0), u16(1), u16(16), u16(0), u16(0), u32(track.clockRate << 16), opusSpecific);
}
function sampleEntry(track: MediaTrackSamples): Uint8Array { return track.selection.kind === 'video' ? videoSampleEntry(track) : audioSampleEntry(track); }

function sampleTable(track: MediaTrackSamples, fragmented: boolean): Uint8Array {
  return box('stbl',
    fullBox('stsd', 0, 0, u32(1), sampleEntry(track)),
    fullBox('stts', 0, 0, u32(0)),
    fullBox('stsc', 0, 0, u32(0)),
    fullBox('stsz', 0, 0, u32(0), u32(0)),
    fullBox('stco', 0, 0, u32(0)),
    fragmented ? ZERO : fullBox('stss', 0, 0, u32(0)),
  );
}
function trackBox(track: MediaTrackSamples, trackId: number, movieDurationMs: number, fragmented = true): Uint8Array {
  const video = track.selection.kind === 'video';
  const scale = timescale(track);
  const mediaDuration = Math.max(0, Math.round(track.durationMs * scale / 1000));
  const matrix = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32);
  const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(trackId), u32(0), u32(Math.round(movieDurationMs)), new Uint8Array(8), u16(0), u16(0), u16(video ? 0 : 0x0100), u16(0), ...matrix, u32((track.config?.width ?? 0) << 16), u32((track.config?.height ?? 0) << 16));
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(scale), u32(mediaDuration), u16(0x55c4), u16(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), ascii(video ? 'vide' : 'soun'), new Uint8Array(12), cstring(video ? 'RTP H.264 video' : 'RTP original audio'));
  const mediaHeader = video ? fullBox('vmhd', 0, 1, u16(0), new Uint8Array(6)) : fullBox('smhd', 0, 0, u16(0), u16(0));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', mediaHeader, dinf, sampleTable(track, fragmented))));
}
function initialization(tracks: MediaTrackSamples[]): Uint8Array {
  const durationMs = Math.max(0, ...tracks.map((track) => track.durationMs));
  const matrix = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32);
  const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(Math.round(durationMs)), u32(0x00010000), u16(0x0100), new Uint8Array(10), ...matrix, new Uint8Array(24), u32(tracks.length + 1));
  const mvex = box('mvex', ...tracks.map((_, index) => fullBox('trex', 0, 0, u32(index + 1), u32(1), u32(0), u32(0), u32(0))));
  const ftyp = box('ftyp', ascii('isom'), u32(0x200), ascii('isom'), ascii('iso6'), ascii('avc1'), ascii('mp41'));
  return concatBytes(ftyp, box('moov', mvhd, ...tracks.map((track, index) => trackBox(track, index + 1, durationMs)), mvex));
}

export interface FragmentedTrackInfo {
  trackId: number;
  selectionId: string;
  codec: string;
  kind: 'audio' | 'video';
  timescale: number;
  sampleCount: number;
  durationMs: number;
}
export interface FragmentedMp4 {
  mimeType: string;
  initialization: Uint8Array;
  fragments: Array<{ trackId: number; sequence: number; data: Uint8Array }>;
  tracks: FragmentedTrackInfo[];
  durationMs: number;
}

function codecName(track: MediaTrackSamples): string {
  if (track.selection.codec === 'H264') return track.config?.codec ?? '';
  if (track.selection.codec === 'PCMA') return 'alaw';
  if (track.selection.codec === 'PCMU') return 'ulaw';
  return 'opus';
}
function sampleFlags(track: MediaTrackSamples, sample: MediaSample): number {
  if (track.selection.kind === 'audio') return 0x02000000;
  return sample.keyframe ? 0x02000000 : 0x01010000;
}
function fragment(track: MediaTrackSamples, trackId: number, sequence: number, samples: MediaSample[]): Uint8Array {
  const data = concatBytes(...samples.map((sample) => sample.data));
  const makeMoof = (dataOffset: number) => {
    const trunRows = samples.flatMap((sample) => [u32(duration(sample, track)), u32(sample.data.length), u32(sampleFlags(track, sample))]);
    const trun = fullBox('trun', 0, 0x000001 | 0x000100 | 0x000200 | 0x000400, u32(samples.length), i32(dataOffset), ...trunRows);
    const tfhd = fullBox('tfhd', 0, 0x020000, u32(trackId));
    const tfdt = fullBox('tfdt', 1, 0, u64(timestamp(samples[0], track)));
    return box('moof', fullBox('mfhd', 0, 0, u32(sequence)), box('traf', tfhd, tfdt, trun));
  };
  const placeholder = makeMoof(0);
  const moof = makeMoof(placeholder.length + 8);
  return concatBytes(moof, box('mdat', data));
}
function fragmentGroups(track: MediaTrackSamples): MediaSample[][] {
  const groups: MediaSample[][] = [];
  let current: MediaSample[] = [];
  let bytes = 0;
  for (const sample of track.samples) {
    const previous = current[current.length - 1];
    const duration = previous ? sample.presentationTimeMs - current[0].presentationTimeMs : 0;
    if (current.length > 0 && (duration >= 1000 || current.length >= 64 || bytes + sample.data.length > 1024 * 1024)) {
      groups.push(current);
      current = [];
      bytes = 0;
    }
    current.push(sample);
    bytes += sample.data.length;
  }
  if (current.length) groups.push(current);
  return groups;
}

/** Pure binary remux: no H.264/G.711/Opus encode or decode step is present. */
export function createFragmentedMp4(extraction: MediaExtractionResult): FragmentedMp4 {
  if (extraction.tracks.length === 0) throw new MediaProcessingError('mp4.no-tracks', 'No validated media tracks are available for fMP4.');
  const tracks = [...extraction.tracks].sort((a, b) => (a.selection.kind === 'video' ? -1 : 1) - (b.selection.kind === 'video' ? -1 : 1) || a.selection.id.localeCompare(b.selection.id));
  const fragments: FragmentedMp4['fragments'] = [];
  let sequence = 1;
  const grouped = tracks.map((track) => fragmentGroups(track));
  const remaining = grouped.map(() => 0);
  while (remaining.some((value, index) => value < grouped[index].length)) {
    const candidates = tracks.map((track, index) => ({ track, index, group: grouped[index][remaining[index]] })).filter((item) => item.group);
    candidates.sort((a, b) => a.group[0].presentationTimeMs - b.group[0].presentationTimeMs || a.index - b.index);
    const next = candidates[0];
    const trackIndex = next.index;
    fragments.push({ trackId: trackIndex + 1, sequence, data: fragment(next.track, trackIndex + 1, sequence, next.group) });
    remaining[trackIndex] += 1;
    sequence += 1;
  }
  const codecs = tracks.map(codecName);
  const hasVideo = tracks.some((track) => track.selection.kind === 'video');
  const durationMs = Math.max(0, ...tracks.map((track) => track.durationMs));
  return {
    mimeType: `${hasVideo ? 'video' : 'audio'}/mp4; codecs="${codecs.join(', ')}"`,
    initialization: initialization(tracks),
    fragments,
    tracks: tracks.map((track, index) => ({ trackId: index + 1, selectionId: track.selection.id, codec: codecName(track), kind: track.selection.kind, timescale: timescale(track), sampleCount: track.samples.length, durationMs: track.durationMs })),
    durationMs,
  };
}
