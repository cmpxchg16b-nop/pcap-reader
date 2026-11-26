import type {
  H264TrackConfig,
  MediaDiagnostic,
  MediaSample,
  MediaTrackSamples,
  MediaTrackSelection,
  RtpPayloadPacket,
} from './types';
import { MediaProcessingError } from './types';

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}
export function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}
export function write32(value: number): Uint8Array {
  const result = new Uint8Array(4);
  new DataView(result.buffer).setUint32(0, value >>> 0, false);
  return result;
}
export function lengthPrefixedNals(nals: Uint8Array[]): Uint8Array {
  return concatBytes(...nals.flatMap((nal) => [write32(nal.length), nal]));
}
export function nalsFromLengthPrefixed(bytes: Uint8Array): Uint8Array[] {
  const result: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 4 > bytes.length) throw new MediaProcessingError('h264.invalid-sample', 'An AVCC sample ends inside a NAL length.');
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
    offset += 4;
    if (length === 0 || offset + length > bytes.length) throw new MediaProcessingError('h264.invalid-sample', 'An AVCC NAL length exceeds the sample boundary.');
    result.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  return result;
}

interface AccessUnit {
  rtpTimestamp: number;
  captureTimestamp: number;
  nals: Uint8Array[];
  markerSeen: boolean;
}

function reconstructAccessUnit(packets: RtpPayloadPacket[], diagnostics: MediaDiagnostic[], trackId: string): AccessUnit {
  const nals: Uint8Array[] = [];
  let fragmentation: { expectedSequence: number; bytes: Uint8Array[] } | null = null;
  const fail = (code: string, message: string, packet: RtpPayloadPacket): never => {
    diagnostics.push({ severity: 'error', code, message, trackId, sourceId: packet.sourceId, packetIndex: packet.packetIndex });
    throw new MediaProcessingError(code, message, trackId);
  };
  for (const packet of packets) {
    const payload = packet.payload ?? new Uint8Array();
    if (payload.length === 0) fail('h264.empty-payload', 'An H.264 RTP packet has an empty payload.', packet);
    const indicator = payload[0];
    const type = indicator & 0x1f;
    if (type >= 1 && type <= 23) {
      if (fragmentation) fail('h264.incomplete-fu', 'A single NAL arrived before the open fragmented NAL ended.', packet);
      nals.push(payload.slice());
      continue;
    }
    if (type === 24) {
      if (fragmentation) fail('h264.incomplete-fu', 'STAP-A arrived before the open fragmented NAL ended.', packet);
      let offset = 1;
      while (offset < payload.length) {
        if (offset + 2 > payload.length) fail('h264.invalid-stap', 'STAP-A ends inside a sub-NAL length.', packet);
        const length = (payload[offset] << 8) | payload[offset + 1];
        offset += 2;
        if (length === 0 || offset + length > payload.length) fail('h264.invalid-stap', 'STAP-A sub-NAL length is zero or exceeds the packet.', packet);
        nals.push(payload.slice(offset, offset + length));
        offset += length;
      }
      continue;
    }
    if (type !== 28 && type !== 29) fail('h264.unsupported-packetization', `H.264 RTP NAL packetization type ${type} is not supported.`, packet);
    const headerLength = type === 28 ? 2 : 4;
    if (payload.length <= headerLength) fail('h264.invalid-fu', 'An H.264 FU packet has no fragment payload.', packet);
    const fuHeader = payload[1];
    const start = (fuHeader & 0x80) !== 0;
    const end = (fuHeader & 0x40) !== 0;
    if (start && end) fail('h264.invalid-fu', 'An H.264 FU packet cannot set both start and end.', packet);
    if (start) {
      if (fragmentation) fail('h264.incomplete-fu', 'A new FU start arrived before the previous fragmented NAL ended.', packet);
      const reconstructed = (indicator & 0xe0) | (fuHeader & 0x1f);
      fragmentation = { expectedSequence: packet.extendedSequence + 1, bytes: [Uint8Array.from([reconstructed]), payload.slice(headerLength)] };
    } else if (fragmentation) {
      if (packet.extendedSequence !== fragmentation.expectedSequence) fail('h264.fu-sequence-gap', 'FU fragments are not continuous in RTP sequence order.', packet);
      fragmentation.bytes.push(payload.slice(headerLength));
      fragmentation.expectedSequence += 1;
    } else {
      fail('h264.unexpected-fu', 'A non-start FU fragment has no matching start in the same access unit.', packet);
    }
    if (end && fragmentation) {
      nals.push(concatBytes(...fragmentation.bytes));
      fragmentation = null;
    } else if (end) {
      fail('h264.invalid-fu', 'FU end has no open fragmentation state.', packet);
    }
  }
  if (fragmentation) {
    const packet = packets[packets.length - 1];
    fail('h264.incomplete-fu', 'The access unit ended before its fragmented NAL was complete.', packet);
  }
  return { rtpTimestamp: packets[0].rtpTimestamp, captureTimestamp: Math.min(...packets.map((packet) => packet.timestamp)), nals, markerSeen: packets.some((packet) => packet.marker) };
}

function depacketizeH264(packets: RtpPayloadPacket[], diagnostics: MediaDiagnostic[], trackId: string): AccessUnit[] {
  const groups: RtpPayloadPacket[][] = [];
  for (const packet of packets) {
    const current = groups[groups.length - 1];
    if (!current || current[0].rtpTimestamp !== packet.rtpTimestamp) groups.push([packet]);
    else current.push(packet);
  }
  const units: AccessUnit[] = [];
  for (const group of groups) {
    try {
      const unit = reconstructAccessUnit(group, diagnostics, trackId);
      if (!unit.markerSeen && group !== groups[groups.length - 1]) diagnostics.push({ severity: 'info', code: 'h264.marker-missing', message: 'An access-unit boundary was recovered from an RTP timestamp change without a Marker bit.', trackId, sourceId: group[0].sourceId, packetIndex: group[0].packetIndex });
      units.push(unit);
    } catch (error) {
      if (!(error instanceof MediaProcessingError)) throw error;
      // The complete AU is discarded. Its payload is never appended as random compressed bytes.
    }
  }
  return units;
}

class BitReader {
  private offset = 0;
  public constructor(private readonly bytes: Uint8Array) {}
  public u1(): number {
    if (this.offset >= this.bytes.length * 8) throw new MediaProcessingError('h264.invalid-sps', 'SPS ends inside a required bit field.');
    const value = (this.bytes[this.offset >> 3] >> (7 - this.offset % 8)) & 1;
    this.offset += 1;
    return value;
  }
  public u(length: number): number {
    let value = 0;
    for (let index = 0; index < length; index += 1) value = value * 2 + this.u1();
    return value;
  }
  public ue(): number {
    let zeros = 0;
    while (this.u1() === 0) {
      zeros += 1;
      if (zeros > 31) throw new MediaProcessingError('h264.invalid-sps', 'SPS Exp-Golomb value exceeds the supported range.');
    }
    return (2 ** zeros - 1) + this.u(zeros);
  }
  public se(): number {
    const value = this.ue();
    return (value & 1) === 0 ? -(value / 2) : (value + 1) / 2;
  }
}
function rbsp(nal: Uint8Array): Uint8Array {
  const result: number[] = [];
  let zeros = 0;
  for (const byte of nal.slice(1)) {
    if (zeros >= 2 && byte === 3) { zeros = 0; continue; }
    result.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(result);
}
function skipScalingList(reader: BitReader, size: number): void {
  let lastScale = 8;
  let nextScale = 8;
  for (let index = 0; index < size; index += 1) {
    if (nextScale !== 0) nextScale = (lastScale + reader.se()) & 255;
    lastScale = nextScale === 0 ? lastScale : nextScale;
  }
}

export function parseH264Sps(nal: Uint8Array): Omit<H264TrackConfig, 'sps' | 'pps' | 'codec'> {
  if ((nal[0] & 0x1f) !== 7) throw new MediaProcessingError('h264.invalid-sps', 'The supplied NAL is not SPS.');
  const reader = new BitReader(rbsp(nal));
  const profileIdc = reader.u(8);
  const constraintFlags = reader.u(8);
  const levelIdc = reader.u(8);
  reader.ue();
  let chromaFormat = 1;
  let separateColourPlane = 0;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profileIdc)) {
    chromaFormat = reader.ue();
    if (chromaFormat > 3) throw new MediaProcessingError('h264.invalid-sps', 'SPS chroma_format_idc is invalid.');
    if (chromaFormat === 3) separateColourPlane = reader.u1();
    reader.ue(); reader.ue(); reader.u1();
    if (reader.u1()) for (let index = 0; index < (chromaFormat === 3 ? 12 : 8); index += 1) if (reader.u1()) skipScalingList(reader, index < 6 ? 16 : 64);
  }
  reader.ue();
  const pictureOrderType = reader.ue();
  if (pictureOrderType === 0) reader.ue();
  else if (pictureOrderType === 1) {
    reader.u1(); reader.se(); reader.se();
    const count = reader.ue();
    if (count > 255) throw new MediaProcessingError('h264.invalid-sps', 'SPS picture-order cycle is unreasonably large.');
    for (let index = 0; index < count; index += 1) reader.se();
  }
  reader.ue(); reader.u1();
  const widthInMbs = reader.ue() + 1;
  const heightInMapUnits = reader.ue() + 1;
  const frameMbsOnly = reader.u1();
  if (!frameMbsOnly) reader.u1();
  reader.u1();
  let cropLeft = 0, cropRight = 0, cropTop = 0, cropBottom = 0;
  if (reader.u1()) { cropLeft = reader.ue(); cropRight = reader.ue(); cropTop = reader.ue(); cropBottom = reader.ue(); }
  const subWidth = chromaFormat === 1 || chromaFormat === 2 ? 2 : 1;
  const subHeight = chromaFormat === 1 ? 2 : 1;
  const cropUnitX = chromaFormat === 0 || separateColourPlane ? 1 : subWidth;
  const cropUnitY = (chromaFormat === 0 || separateColourPlane ? 1 : subHeight) * (2 - frameMbsOnly);
  const width = widthInMbs * 16 - (cropLeft + cropRight) * cropUnitX;
  const height = (2 - frameMbsOnly) * heightInMapUnits * 16 - (cropTop + cropBottom) * cropUnitY;
  if (width <= 0 || height <= 0) throw new MediaProcessingError('h264.invalid-sps', 'SPS dimensions or cropping are invalid.');
  return { profileIdc, constraintFlags, levelIdc, width, height };
}

function h264Samples(packets: RtpPayloadPacket[], selection: MediaTrackSelection, diagnostics: MediaDiagnostic[]): Pick<MediaTrackSamples, 'samples' | 'config' | 'durationMs'> {
  const units = depacketizeH264(packets, diagnostics, selection.id);
  let sps: Uint8Array | undefined;
  let pps: Uint8Array | undefined;
  let config: H264TrackConfig | undefined;
  let sawIdr = false;
  const accepted: Array<{ unit: AccessUnit; nals: Uint8Array[]; keyframe: boolean }> = [];
  for (const unit of units) {
    for (const nal of unit.nals) {
      const type = nal[0] & 0x1f;
      if (type === 7) {
        if (sps && !bytesEqual(sps, nal)) throw new MediaProcessingError('h264.parameter-set-change', 'SPS changed mid-stream; this version stops instead of reusing an obsolete decoder configuration.', selection.id);
        sps = nal;
      } else if (type === 8) {
        if (pps && !bytesEqual(pps, nal)) throw new MediaProcessingError('h264.parameter-set-change', 'PPS changed mid-stream; this version stops instead of reusing an obsolete decoder configuration.', selection.id);
        pps = nal;
      }
    }
    const keyframe = unit.nals.some((nal) => (nal[0] & 0x1f) === 5);
    const hasVcl = unit.nals.some((nal) => [1, 2, 3, 4, 5].includes(nal[0] & 0x1f));
    if (!hasVcl) continue;
    if (!sawIdr && !keyframe) {
      diagnostics.push({ severity: 'warning', code: 'h264.non-idr-prefix', message: 'A non-IDR access unit before the first captured keyframe was not emitted.', trackId: selection.id });
      continue;
    }
    if (keyframe) {
      if (!sps || !pps) throw new MediaProcessingError('h264.missing-parameter-sets', 'The first IDR lacks captured SPS or PPS; playback cannot start reliably.', selection.id);
      if (!config) {
        const parsed = parseH264Sps(sps);
        config = { ...parsed, sps, pps, codec: `avc1.${[parsed.profileIdc, parsed.constraintFlags, parsed.levelIdc].map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase()}` };
      }
      sawIdr = true;
    }
    if (!config || !sps || !pps) continue;
    const names = new Set(unit.nals.map((nal) => nal[0] & 0x1f));
    const withParameters = keyframe ? [...(!names.has(7) ? [sps] : []), ...(!names.has(8) ? [pps] : []), ...unit.nals] : unit.nals;
    accepted.push({ unit, nals: withParameters, keyframe });
  }
  if (!sawIdr || !config) throw new MediaProcessingError('h264.missing-idr', 'No complete IDR access unit with usable SPS/PPS was found.', selection.id);
  if (accepted.length === 0) throw new MediaProcessingError('h264.no-samples', 'No complete H.264 video access units remain after validation.', selection.id);
  const first = accepted[0].unit.captureTimestamp;
  const samples: MediaSample[] = accepted.map((item, index) => {
    const presentationTimeMs = item.unit.captureTimestamp - first;
    const next = accepted[index + 1]?.unit.captureTimestamp;
    const previous = accepted[index - 1]?.unit.captureTimestamp;
    const durationMs = next !== undefined ? Math.max(0, next - item.unit.captureTimestamp)
      : previous !== undefined ? Math.max(0, item.unit.captureTimestamp - previous) : 0;
    return {
      data: lengthPrefixedNals(item.nals), presentationTimeMs, durationMs, captureTimestamp: item.unit.captureTimestamp,
      rtpTimestamp: item.unit.rtpTimestamp, keyframe: item.keyframe, sourceSampleCount: 1,
    };
  });
  const last = samples[samples.length - 1];
  return { samples, config, durationMs: last.presentationTimeMs + last.durationMs };
}

function opusFrameLength(bytes: Uint8Array, offset: number): { length: number; bytes: number } {
  if (offset >= bytes.length) throw new MediaProcessingError('opus.invalid-packet', 'Opus packet ends inside a frame length.');
  const first = bytes[offset];
  if (first < 252) return { length: first, bytes: 1 };
  if (offset + 1 >= bytes.length) throw new MediaProcessingError('opus.invalid-packet', 'Opus packet ends inside a two-byte frame length.');
  return { length: 4 * bytes[offset + 1] + first, bytes: 2 };
}
export function opusPacketSampleCount(payload: Uint8Array): number {
  if (payload.length < 1) throw new MediaProcessingError('opus.invalid-packet', 'Opus RTP payload is empty.');
  const toc = payload[0];
  const config = toc >> 3;
  const code = toc & 3;
  const frameMs = config < 12 ? [10, 20, 40, 60][config & 3]
    : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3];
  let frames: number;
  if (code === 0) frames = 1;
  else if (code === 1) {
    if ((payload.length - 1) % 2 !== 0 || payload.length === 1) throw new MediaProcessingError('opus.invalid-packet', 'Opus code-1 packet has unequal or missing frames.');
    frames = 2;
  } else if (code === 2) {
    const first = opusFrameLength(payload, 1);
    if (1 + first.bytes + first.length >= payload.length) throw new MediaProcessingError('opus.invalid-packet', 'Opus code-2 packet is missing its second frame.');
    frames = 2;
  } else {
    if (payload.length < 2) throw new MediaProcessingError('opus.invalid-packet', 'Opus code-3 packet lacks a frame count.');
    const frameCount = payload[1] & 0x3f;
    if (frameCount < 1 || frameCount > 48) throw new MediaProcessingError('opus.invalid-packet', 'Opus code-3 frame count is outside 1–48.');
    const padding = (payload[1] & 0x80) !== 0;
    const vbr = (payload[1] & 0x40) !== 0;
    let offset = 2;
    let paddingBytes = 0;
    if (padding) {
      while (true) {
        if (offset >= payload.length) throw new MediaProcessingError('opus.invalid-packet', 'Opus padding length is truncated.');
        const value = payload[offset++];
        paddingBytes += value === 255 ? 254 : value;
        if (value !== 255) break;
      }
    }
    if (payload.length - offset < paddingBytes) throw new MediaProcessingError('opus.invalid-packet', 'Opus padding exceeds the packet.');
    const contentEnd = payload.length - paddingBytes;
    if (vbr) {
      const lengths: number[] = [];
      for (let index = 0; index < frameCount - 1; index += 1) {
        const parsed = opusFrameLength(payload, offset);
        lengths.push(parsed.length);
        offset += parsed.bytes;
      }
      const consumed = lengths.reduce((sum, length) => sum + length, 0);
      if (offset + consumed >= contentEnd) throw new MediaProcessingError('opus.invalid-packet', 'Opus VBR frames leave no bytes for the final frame.');
    } else if (contentEnd > offset && (contentEnd - offset) % frameCount !== 0) throw new MediaProcessingError('opus.invalid-packet', 'Opus CBR packet frames have unequal sizes.');
    frames = frameCount;
  }
  const durationMs = frameMs * frames;
  if (durationMs <= 0 || durationMs > 120) throw new MediaProcessingError('opus.invalid-packet', 'Opus packet duration exceeds 120 ms.');
  return Math.round(durationMs * 48);
}

function packetizedAudioSamples(packets: RtpPayloadPacket[], selection: MediaTrackSelection): Pick<MediaTrackSamples, 'samples' | 'durationMs' | 'clockRate'> {
  const first = packets[0].timestamp;
  const samples: MediaSample[] = [];
  for (const packet of packets) {
    const payload = packet.payload ?? new Uint8Array();
    if (payload.length === 0) continue;
    const sourceSampleCount = selection.codec === 'OPUS' ? opusPacketSampleCount(payload) : payload.length;
    const durationMs = sourceSampleCount * 1000 / (selection.codec === 'OPUS' ? 48000 : 8000);
    samples.push({ data: payload.slice(), presentationTimeMs: packet.timestamp - first, durationMs, captureTimestamp: packet.timestamp, rtpTimestamp: packet.rtpTimestamp, keyframe: true, sourceSampleCount });
  }
  const last = samples[samples.length - 1];
  return { samples, durationMs: last ? last.presentationTimeMs + last.durationMs : 0, clockRate: selection.codec === 'OPUS' ? 48000 : 8000 };
}

interface TrackStats {
  inputPacketCount: number;
  duplicatePacketCount: number;
  discardedPacketCount: number;
  sequenceGapCount: number;
  missingPacketCount: number;
  telephoneEventSequenceCount: number;
}

export function buildMediaSamples(selection: MediaTrackSelection, packets: RtpPayloadPacket[], stats: TrackStats, diagnostics: MediaDiagnostic[]): MediaTrackSamples {
  if (selection.kind === 'video' && selection.codec !== 'H264') throw new MediaProcessingError('codec-kind-mismatch', 'Only H.264 is a supported video selection.', selection.id);
  if (selection.kind === 'audio' && selection.codec === 'H264') throw new MediaProcessingError('codec-kind-mismatch', 'H.264 cannot be selected as audio.', selection.id);
  const built = selection.codec === 'H264' ? { ...h264Samples(packets, selection, diagnostics), clockRate: 1000000 as const }
    : packetizedAudioSamples(packets, selection);
  return {
    selection,
    ...built,
    samples: built.samples,
    firstCaptureTimestamp: packets[0].timestamp,
    lastCaptureTimestamp: packets[packets.length - 1].timestamp,
    inputPacketCount: stats.inputPacketCount,
    duplicatePacketCount: stats.duplicatePacketCount,
    discardedPacketCount: stats.discardedPacketCount,
    sequenceGapCount: stats.sequenceGapCount,
    missingPacketCount: stats.missingPacketCount,
    telephoneEventSequenceCount: stats.telephoneEventSequenceCount,
    payloadByteCount: packets.reduce((sum, packet) => sum + (packet.payload?.length ?? 0), 0),
  };
}
