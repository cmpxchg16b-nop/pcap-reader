import { avcC, createFragmentedMp4 } from './mp4';
import { concatBytes } from './samples';
import type { MediaContainer, MediaExtractionResult, MediaTrackSamples } from './types';
import { MediaProcessingError } from './types';
import type { MediaExportRequestOptions } from '../workers/media-worker-protocol';

export interface MediaExportArtifact {
  fileName: string;
  mimeType: string;
  chunks: Uint8Array[];
  byteLength: number;
  trackList: string[];
  omittedAudioReason?: string;
}
export interface MediaContainerOption {
  container: Exclude<MediaContainer, 'fmp4'>;
  available: boolean;
  reason?: string;
  plannedTracks: string[];
}
function codecLabel(track: Pick<MediaTrackSamples, 'selection'>): string { return track.selection.codec === 'H264' ? 'H.264' : track.selection.codec; }
function safeStem(value: string): string {
  const result = value.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, '-').replace(/^-+|-+$/g, '');
  return result.slice(0, 160) || 'rtp-media';
}
function artifact(stem: string, extension: string, mimeType: string, chunks: Uint8Array[], tracks: MediaTrackSamples[], omittedAudioReason?: string): MediaExportArtifact {
  return { fileName: `${safeStem(stem)}.${extension}`, mimeType, chunks, byteLength: chunks.reduce((sum, chunk) => sum + chunk.length, 0), trackList: tracks.map(codecLabel), omittedAudioReason };
}
function u8(value: number): Uint8Array { return Uint8Array.from([value & 0xff]); }
function little16(value: number): Uint8Array { return Uint8Array.from([value & 0xff, (value >> 8) & 0xff]); }
function little32(value: number): Uint8Array { return Uint8Array.from([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]); }

function wav(track: MediaTrackSamples, options: MediaExportRequestOptions): MediaExportArtifact {
  if (track.selection.codec !== 'PCMA' && track.selection.codec !== 'PCMU') throw new MediaProcessingError('wav.unsupported-codec', 'WAV export without conversion is available only for PCMA or PCMU.', track.selection.id);
  const dataLength = track.samples.reduce((sum, sample) => sum + sample.data.length, 0);
  const sampleCount = track.samples.reduce((sum, sample) => sum + sample.sourceSampleCount, 0);
  const padding = dataLength % 2;
  const riffLength = 4 + 24 + 12 + 8 + dataLength + padding;
  const format = concatBytes(
    little16(track.selection.codec === 'PCMA' ? 6 : 7), little16(1), little32(8000), little32(8000), little16(1), little16(8),
  );
  const header = concatBytes(
    Uint8Array.from([0x52, 0x49, 0x46, 0x46]), little32(riffLength), Uint8Array.from([0x57, 0x41, 0x56, 0x45]),
    Uint8Array.from([0x66, 0x6d, 0x74, 0x20]), little32(16), format,
    Uint8Array.from([0x66, 0x61, 0x63, 0x74]), little32(4), little32(sampleCount),
    Uint8Array.from([0x64, 0x61, 0x74, 0x61]), little32(dataLength),
  );
  const chunks = [header, ...track.samples.map((sample) => sample.data)];
  if (padding) chunks.push(new Uint8Array(1));
  return artifact(options.fileStem, 'wav', 'audio/wav', chunks, [track]);
}

function ebmlId(hex: string): Uint8Array {
  const bytes = hex.match(/.{2}/g)?.map((value) => Number.parseInt(value, 16));
  if (!bytes) throw new TypeError(`Invalid EBML ID ${hex}.`);
  return Uint8Array.from(bytes);
}
function ebmlVint(value: number): Uint8Array {
  for (let length = 1; length <= 8; length += 1) {
    const maximum = 2 ** (7 * length) - 2;
    if (value <= maximum) {
      const result = new Uint8Array(length);
      let remaining = value;
      for (let index = length - 1; index >= 0; index -= 1) { result[index] = remaining & 0xff; remaining = Math.floor(remaining / 256); }
      result[0] |= 1 << (8 - length);
      return result;
    }
  }
  throw new MediaProcessingError('mkv.size-overflow', 'EBML element size exceeds the supported range.');
}
function ebml(id: string, ...content: Uint8Array[]): Uint8Array { return concatBytes(ebmlId(id), ebmlVint(content.reduce((sum, item) => sum + item.length, 0)), ...content); }
function ebmlUint(id: string, value: number): Uint8Array {
  if (value === 0) return ebml(id, new Uint8Array(1));
  const bytes: number[] = [];
  let remaining = value;
  while (remaining > 0) { bytes.unshift(remaining & 0xff); remaining = Math.floor(remaining / 256); }
  return ebml(id, Uint8Array.from(bytes));
}
function ebmlString(id: string, value: string): Uint8Array { return ebml(id, new TextEncoder().encode(value)); }
function ebmlFloat(id: string, value: number): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value, false);
  return ebml(id, bytes);
}
function opusHead(track: MediaTrackSamples): Uint8Array {
  return concatBytes(new TextEncoder().encode('OpusHead'), u8(1), u8(1), little16(0), little32(track.clockRate), little16(0), u8(0));
}
function waveFormatEx(track: MediaTrackSamples): Uint8Array {
  const tag = track.selection.codec === 'PCMA' ? 6 : 7;
  return concatBytes(little16(tag), little16(1), little32(8000), little32(8000), little16(1), little16(8), little16(0));
}
function mkvTrack(track: MediaTrackSamples, index: number): Uint8Array {
  const video = track.selection.kind === 'video';
  const codecId = video ? 'V_MPEG4/ISO/AVC' : track.selection.codec === 'OPUS' ? 'A_OPUS' : 'A_MS/ACM';
  const fields: Uint8Array[] = [
    ebmlUint('D7', index + 1), ebmlUint('73C5', index + 1), ebmlUint('83', video ? 1 : 2), ebmlUint('9C', 0), ebmlString('86', codecId),
  ];
  if (video) fields.push(ebml('63A2', avcC(track).slice(8)), ebml('E0', ebmlUint('B0', track.config?.width ?? 0), ebmlUint('BA', track.config?.height ?? 0)));
  else {
    fields.push(ebml('E1', ebmlFloat('B5', track.clockRate), ebmlUint('9F', 1)));
    if (track.selection.codec === 'OPUS') fields.push(ebml('63A2', opusHead(track)), ebmlUint('56AA', 0), ebmlUint('56BB', 80_000_000));
    else fields.push(ebml('63A2', waveFormatEx(track)), ebmlUint('9A', 8));
  }
  return ebml('AE', ...fields);
}
function matroskaArtifact(tracks: MediaTrackSamples[], options: MediaExportRequestOptions, webm: boolean): MediaExportArtifact {
  const durationMs = Math.max(0, ...tracks.map((track) => track.durationMs));
  const header = ebml('1A45DFA3', ebmlUint('4286', 1), ebmlUint('42F7', 1), ebmlUint('42F2', 4), ebmlUint('42F3', 8), ebmlString('4282', webm ? 'webm' : 'matroska'), ebmlUint('4287', webm ? 2 : 4), ebmlUint('4285', 2));
  const info = ebml('1549A966', ebmlUint('2AD7B1', 1_000_000), ebmlFloat('4489', durationMs), ebmlString('4D80', 'pcap-reader no-reencode'), ebmlString('5741', 'pcap-reader'));
  const trackElement = ebml('1654AE6B', ...tracks.map(mkvTrack));
  // Unknown Segment size is legal EBML streaming and avoids buffering a second complete output solely to patch its size.
  const segmentPrefix = concatBytes(ebmlId('18538067'), Uint8Array.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), info, trackElement);
  const samples = tracks.flatMap((track, trackIndex) => track.samples.map((sample) => ({ track, trackIndex, sample })))
    .sort((a, b) => a.sample.presentationTimeMs - b.sample.presentationTimeMs || a.trackIndex - b.trackIndex);
  const chunks: Uint8Array[] = [concatBytes(header, segmentPrefix)];
  let cluster: typeof samples = [];
  const flush = () => {
    if (cluster.length === 0) return;
    const start = cluster[0].sample.presentationTimeMs;
    const blocks = cluster.map(({ trackIndex, sample }) => {
      const relative = Math.round(sample.presentationTimeMs - start);
      if (relative < -32768 || relative > 32767) throw new MediaProcessingError('mkv.timestamp-overflow', 'A Matroska SimpleBlock timestamp exceeds the signed 16-bit cluster range.');
      return ebml('A3', concatBytes(ebmlVint(trackIndex + 1), Uint8Array.from([(relative >> 8) & 0xff, relative & 0xff, sample.keyframe ? 0x80 : 0]), sample.data));
    });
    chunks.push(ebml('1F43B675', ebmlUint('E7', Math.max(0, Math.round(start))), ...blocks));
    cluster = [];
  };
  for (const sample of samples) {
    if (cluster.length && sample.sample.presentationTimeMs - cluster[0].sample.presentationTimeMs > 1000) flush();
    cluster.push(sample);
  }
  flush();
  return artifact(options.fileStem, webm ? 'webm' : 'mkv', webm ? 'audio/webm' : tracks.some((track) => track.selection.kind === 'video') ? 'video/x-matroska' : 'audio/x-matroska', chunks, tracks);
}
function mkv(tracks: MediaTrackSamples[], options: MediaExportRequestOptions): MediaExportArtifact {
  return matroskaArtifact(tracks, options, false);
}

/** WebM initialization followed by independent Cluster chunks for MSE playback. */
export function createOpusWebm(track: MediaTrackSamples, options: MediaExportRequestOptions): MediaExportArtifact {
  if (track.selection.kind !== 'audio' || track.selection.codec !== 'OPUS') throw new MediaProcessingError('webm.unsupported-track', 'This WebM writer currently accepts exactly one original Opus audio track.', track.selection.id);
  return matroskaArtifact([track], options, true);
}

let crcTable: Uint32Array | undefined;
function oggCrc(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
      let value = index << 24;
      for (let bit = 0; bit < 8; bit += 1) value = ((value << 1) ^ ((value & 0x80000000) ? 0x04c11db7 : 0)) >>> 0;
      crcTable[index] = value >>> 0;
    }
  }
  let crc = 0;
  for (const byte of bytes) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
  return crc >>> 0;
}
function oggPage(packet: Uint8Array, sequence: number, granule: number, flags: number): Uint8Array {
  const lacing: number[] = [];
  let remaining = packet.length;
  while (remaining >= 255) { lacing.push(255); remaining -= 255; }
  lacing.push(remaining);
  if (lacing.length > 255) throw new MediaProcessingError('ogg.packet-too-large', 'A single Opus packet requires continued Ogg pages, which this version does not emit.');
  const header = new Uint8Array(27 + lacing.length);
  header.set(new TextEncoder().encode('OggS'), 0);
  header[4] = 0;
  header[5] = flags;
  new DataView(header.buffer).setBigUint64(6, BigInt(granule), true);
  new DataView(header.buffer).setUint32(14, 0x70636170, true);
  new DataView(header.buffer).setUint32(18, sequence, true);
  header[26] = lacing.length;
  header.set(lacing, 27);
  const page = concatBytes(header, packet);
  const crc = oggCrc(page);
  new DataView(page.buffer).setUint32(22, crc, true);
  return page;
}
function ogg(track: MediaTrackSamples, options: MediaExportRequestOptions): MediaExportArtifact {
  if (track.selection.codec !== 'OPUS') throw new MediaProcessingError('ogg.unsupported-codec', 'Ogg export is available only for native Opus; G.711 is never transcoded to Opus.', track.selection.id);
  const vendor = new TextEncoder().encode('pcap-reader');
  const tags = concatBytes(new TextEncoder().encode('OpusTags'), little32(vendor.length), vendor, little32(0));
  const chunks = [oggPage(opusHead(track), 0, 0, 2), oggPage(tags, 1, 0, 0)];
  let granule = 0;
  track.samples.forEach((sample, index) => {
    granule += sample.sourceSampleCount;
    chunks.push(oggPage(sample.data, index + 2, granule, index === track.samples.length - 1 ? 4 : 0));
  });
  return artifact(options.fileStem, 'ogg', 'audio/ogg', chunks, [track]);
}

export function mediaContainerOptions(extraction: { tracks: Array<Pick<MediaTrackSamples, 'selection'> | MediaTrackSamples['selection']> }, mode: 'video' | 'audio'): MediaContainerOption[] {
  const availableTracks = extraction.tracks.map((track) => 'selection' in track ? track : { selection: track });
  const videoTracks = availableTracks.filter((track) => track.selection.kind === 'video');
  const audioTracks = availableTracks.filter((track) => track.selection.kind === 'audio');
  if (mode === 'video') {
    const tracks = videoTracks.length === 1 ? [...videoTracks, ...audioTracks] : videoTracks;
    return [
      { container: 'mp4', available: videoTracks.length === 1 && videoTracks[0].selection.codec === 'H264', reason: videoTracks.length !== 1 ? 'Exactly one H.264 video track is required.' : undefined, plannedTracks: tracks.filter((track) => track.selection.kind === 'video' || track.selection.codec !== 'OPUS').map(codecLabel) },
      { container: 'mkv', available: videoTracks.length === 1 && videoTracks[0].selection.codec === 'H264', reason: videoTracks.length !== 1 ? 'Exactly one H.264 video track is required.' : undefined, plannedTracks: tracks.map(codecLabel) },
    ];
  }
  const audio = audioTracks.length === 1 ? audioTracks[0] : undefined;
  return (['wav', 'mp4', 'mkv', 'ogg'] as const).map((container) => {
    const available = audio !== undefined && (container === 'wav' ? ['PCMA', 'PCMU'].includes(audio.selection.codec)
      : container === 'mp4' ? ['PCMA', 'PCMU'].includes(audio.selection.codec)
        : container === 'ogg' ? audio.selection.codec === 'OPUS' : true);
    return { container, available, reason: available || audio ? undefined : 'Select exactly one main audio track.', plannedTracks: audio && available ? [codecLabel(audio)] : [] };
  });
}

export function createMediaExport(extraction: MediaExtractionResult, options: MediaExportRequestOptions): MediaExportArtifact {
  const videoTracks = extraction.tracks.filter((track) => track.selection.kind === 'video');
  const audioTracks = extraction.tracks.filter((track) => track.selection.kind === 'audio');
  let omittedAudioReason: string | undefined;
  let tracks: MediaTrackSamples[];
  if (options.mode === 'audio') {
    if (audioTracks.length !== 1) throw new MediaProcessingError('export.audio-track-count', 'Audio-only export requires exactly one selected main audio track.');
    tracks = audioTracks;
  } else {
    if (videoTracks.length !== 1 || videoTracks[0].selection.codec !== 'H264') throw new MediaProcessingError('export.video-track-count', 'Video export requires exactly one H.264 video track.');
    tracks = [videoTracks[0], ...audioTracks];
    if (audioTracks.length === 0) omittedAudioReason = 'No main audio track was selected or found in this direction.';
    else if (audioTracks.length > 1) {
      tracks = [videoTracks[0]];
      omittedAudioReason = 'Multiple audio tracks are ambiguous; this version does not choose by packet count.';
    } else if (options.container === 'mp4' && audioTracks[0].selection.codec === 'OPUS') {
      tracks = [videoTracks[0]];
      omittedAudioReason = 'Opus in MP4 has not passed this product\'s independent compatibility validation; video remains exportable.';
    }
  }
  let result: MediaExportArtifact;
  if (options.container === 'mp4') {
    const fmp4 = createFragmentedMp4({ ...extraction, tracks });
    result = artifact(options.fileStem, 'mp4', tracks.some((track) => track.selection.kind === 'video') ? 'video/mp4' : 'audio/mp4', [fmp4.initialization, ...fmp4.fragments.map((item) => item.data)], tracks, omittedAudioReason);
  } else if (options.container === 'mkv') result = mkv(tracks, options);
  else if (options.container === 'wav') result = wav(tracks[0], options);
  else result = ogg(tracks[0], options);
  result.omittedAudioReason = omittedAudioReason;
  return result;
}
