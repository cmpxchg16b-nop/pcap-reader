import type {
  MediaExtractionResult,
  MediaExtractionSelection,
  MediaPlaybackContainer,
  MediaPlaybackMode,
  MediaTrackSelection,
} from './types';
import { createFragmentedMp4 } from './mp4';
import { createMediaExport, createOpusWebm } from './exporters';
import { concatBytes } from './samples';

export interface MediaPlaybackFragment {
  trackId: number;
  sequence: number;
  data: Uint8Array;
}

export interface MediaPlaybackPackage {
  container: MediaPlaybackContainer;
  mimeType: string;
  durationMs: number;
  initialization?: Uint8Array;
  fragments: MediaPlaybackFragment[];
}

function videoTracks(selection: MediaExtractionSelection): MediaTrackSelection[] {
  return selection.tracks.filter((track) => track.kind === 'video' && track.codec === 'H264');
}

function audioTracks(selection: MediaExtractionSelection): MediaTrackSelection[] {
  return selection.tracks.filter((track) => track.kind === 'audio');
}

/** Three independent user-facing choices; ambiguous multi-video/multi-audio selections are not guessed. */
export function tracksForPlaybackMode(selection: MediaExtractionSelection, mode: MediaPlaybackMode): MediaTrackSelection[] {
  const video = videoTracks(selection);
  const audio = audioTracks(selection);
  if (mode === 'video-audio') return video.length === 1 && audio.length === 1 ? [video[0], audio[0]] : [];
  if (mode === 'video') return video.length === 1 ? video : [];
  return audio.length === 1 ? audio : [];
}

export function preferredPlaybackMode(selection: MediaExtractionSelection): MediaPlaybackMode {
  for (const mode of ['video-audio', 'video', 'audio'] as const) {
    if (tracksForPlaybackMode(selection, mode).length > 0) return mode;
  }
  return selection.tracks.some((track) => track.kind === 'video') ? 'video' : 'audio';
}

function fragmentedCandidate(extraction: MediaExtractionResult): MediaPlaybackPackage {
  const fmp4 = createFragmentedMp4(extraction);
  return {
    container: 'fmp4',
    mimeType: fmp4.mimeType,
    durationMs: fmp4.durationMs,
    initialization: fmp4.initialization,
    fragments: fmp4.fragments,
  };
}

function fileCandidate(
  extraction: MediaExtractionResult,
  container: 'wav' | 'ogg',
  mimeType: string,
): MediaPlaybackPackage {
  const output = createMediaExport(extraction, { container, mode: 'audio', fileStem: 'playback' });
  return {
    container,
    mimeType,
    durationMs: extraction.tracks[0]?.durationMs ?? 0,
    fragments: [{ trackId: 1, sequence: 1, data: concatBytes(...output.chunks) }],
  };
}

function webmCandidate(extraction: MediaExtractionResult): MediaPlaybackPackage {
  const output = createOpusWebm(extraction.tracks[0], { container: 'mkv', mode: 'audio', fileStem: 'playback' });
  return {
    container: 'webm',
    mimeType: 'audio/webm; codecs="opus"',
    durationMs: extraction.tracks[0].durationMs,
    initialization: output.chunks[0],
    fragments: output.chunks.slice(1).map((data, index) => ({ trackId: 1, sequence: index + 1, data })),
  };
}

/**
 * Builds actual container/MIME alternatives. The main thread later applies
 * MediaSource.isTypeSupported() and still verifies addSourceBuffer/appendBuffer.
 */
export function createMediaPlaybackCandidates(
  extraction: MediaExtractionResult,
  mode: MediaPlaybackMode,
): MediaPlaybackPackage[] {
  if (mode !== 'audio' || extraction.tracks.some((track) => track.selection.kind === 'video')) {
    return [fragmentedCandidate(extraction)];
  }
  if (extraction.tracks.length !== 1) return [];
  const codec = extraction.tracks[0].selection.codec;
  const candidates = codec === 'OPUS' ? [webmCandidate(extraction), fragmentedCandidate(extraction)] : [fragmentedCandidate(extraction)];
  if (codec === 'OPUS') candidates.push(fileCandidate(extraction, 'ogg', 'audio/ogg; codecs="opus"'));
  else if (codec === 'PCMA' || codec === 'PCMU') {
    candidates.push(fileCandidate(extraction, 'wav', `audio/wav; codecs="${codec === 'PCMA' ? 'pcma' : 'pcmu'}"`));
  }
  return candidates;
}
