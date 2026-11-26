import { FileContentUnavailableError, FileDataSource, fiveTupleKey } from '../analyzers/types';
import type { DataSource } from '../analyzers/types';
import { DiagnosticCollector } from '../parsers/diagnostics';
import { decodeUdpDatagram } from '../parsers/packets';
import { readCapture } from '../parsers/pipeline';
import { parseRtpHeader } from '../parsers/rtp';
import { comparePackets } from '../parsers/types';
import type { PacketOrder } from '../parsers/types';
import { buildMediaSamples } from './samples';
import { MediaProcessingError } from './types';
import type {
  DtmfEventObservation,
  MediaDiagnostic,
  MediaExtractionResult,
  MediaExtractionSelection,
  MediaTrackSamples,
} from './types';

export const RTP_REORDER_WINDOW_PACKETS = 64;

interface CapturedRecord extends PacketOrder {
  sourceId: string;
  sequence: number;
  extendedSequence: number;
  rtpTimestamp: number;
  payloadType: number;
  marker: boolean;
  payload?: Uint8Array;
}
interface StreamCapture {
  flowKey: string;
  ssrc: string;
  records: CapturedRecord[];
  duplicates: CapturedRecord[];
  discarded: CapturedRecord[];
  gaps: number;
  missing: number;
}
interface MutableCapture extends CapturedRecord { extendedSequence: number }

function sameBytes(left: Uint8Array | undefined, right: Uint8Array | undefined): boolean {
  if (!left || !right) return left === right;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}
function streamKey(flowKey: string, ssrc: string): string { return `${flowKey}|${ssrc}`; }

function deduplicate(records: CapturedRecord[], diagnostics: MediaDiagnostic[]): { records: CapturedRecord[]; duplicates: CapturedRecord[] } {
  const sorted = [...records].sort(comparePackets);
  const bySequence = new Map<number, CapturedRecord>();
  const duplicates: CapturedRecord[] = [];
  for (const record of sorted) {
    const existing = bySequence.get(record.sequence);
    if (!existing) {
      bySequence.set(record.sequence, record);
      continue;
    }
    if (existing.payloadType === record.payloadType && existing.rtpTimestamp === record.rtpTimestamp && sameBytes(existing.payload, record.payload)) {
      duplicates.push(record);
      continue;
    }
    diagnostics.push({ severity: 'warning', code: 'rtp.sequenceConflict', message: 'A reused RTP sequence number has conflicting payload type, timestamp, or bytes; the later packet was discarded.', sourceId: record.sourceId, packetIndex: record.packetIndex });
    duplicates.push(record);
  }
  return { records: Array.from(bySequence.values()).sort(comparePackets), duplicates };
}

function extendSequences(records: CapturedRecord[]): MutableCapture[] {
  if (records.length === 0) return [];
  let previousRaw = records[0].sequence;
  let previousExtended = previousRaw;
  const result: MutableCapture[] = [{ ...records[0], extendedSequence: previousExtended }];
  for (const record of records.slice(1)) {
    let delta = (record.sequence - previousRaw) & 0xffff;
    if (delta >= 0x8000) delta -= 0x10000;
    previousExtended += delta;
    previousRaw = record.sequence;
    result.push({ ...record, extendedSequence: previousExtended });
  }
  return result;
}

function reorder(records: CapturedRecord[], diagnostics: MediaDiagnostic[]): { records: CapturedRecord[]; discarded: CapturedRecord[] } {
  const extended = extendSequences(records);
  const pending: MutableCapture[] = [];
  const output: MutableCapture[] = [];
  const discarded: CapturedRecord[] = [];
  let lastEmitted = Number.NEGATIVE_INFINITY;
  const emitMinimum = () => {
    pending.sort((a, b) => a.extendedSequence - b.extendedSequence || comparePackets(a, b));
    const next = pending.shift();
    if (!next) return;
    if (next.extendedSequence < lastEmitted) {
      discarded.push(next);
      diagnostics.push({ severity: 'warning', code: 'rtp.reorderWindowExceeded', message: `The ${RTP_REORDER_WINDOW_PACKETS}-packet reorder window could not place a late RTP packet; it was not written to media.`, sourceId: next.sourceId, packetIndex: next.packetIndex });
      return;
    }
    output.push(next);
    lastEmitted = next.extendedSequence;
  };
  for (const record of extended) {
    pending.push(record);
    if (pending.length > RTP_REORDER_WINDOW_PACKETS) emitMinimum();
  }
  while (pending.length > 0) emitMinimum();
  return { records: output, discarded };
}

function sequenceGaps(records: CapturedRecord[]): { gaps: number; missing: number } {
  let gaps = 0;
  let missing = 0;
  for (let index = 1; index < records.length; index += 1) {
    const difference = records[index].extendedSequence - records[index - 1].extendedSequence;
    if (difference > 1) {
      gaps += 1;
      missing += difference - 1;
    }
  }
  return { gaps, missing };
}

function decodeTelephoneEvent(record: CapturedRecord, capture: StreamCapture, diagnostics: MediaDiagnostic[]): DtmfEventObservation | null {
  const payload = record.payload;
  if (!payload || payload.length < 4) {
    diagnostics.push({ severity: 'warning', code: 'dtmf.invalid', message: 'An RFC 4733 telephone-event payload is shorter than four bytes.', sourceId: record.sourceId, packetIndex: record.packetIndex });
    return null;
  }
  return {
    flowKey: capture.flowKey,
    ssrc: capture.ssrc,
    payloadType: record.payloadType,
    event: payload[0],
    end: (payload[1] & 0x80) !== 0,
    volume: payload[1] & 0x3f,
    duration: (payload[2] << 8) | payload[3],
    rtpTimestamp: record.rtpTimestamp,
    captureTimestamp: record.timestamp,
  };
}

/** Reads original Files again and never consumes the capped media.packetEvents presentation list. */
export async function extractMediaSamples(
  dataSources: DataSource[],
  selection: MediaExtractionSelection,
  onProgress?: (packets: number) => void,
): Promise<MediaExtractionResult> {
  const diagnostics: MediaDiagnostic[] = [];
  const selectedSources = dataSources.filter((source) => selection.sourceIds.includes(source.id));
  if (selectedSources.length !== selection.sourceIds.length) throw new MediaProcessingError('source-missing', 'A required input data source is missing.');
  const streams = new Map<string, StreamCapture>();
  const trackByStream = new Map<string, typeof selection.tracks>();
  const eventByStream = new Map<string, typeof selection.telephoneEvents>();
  for (const track of selection.tracks) {
    const key = streamKey(track.flowKey, track.ssrc);
    const list = trackByStream.get(key) ?? [];
    list.push(track);
    trackByStream.set(key, list);
  }
  for (const event of selection.telephoneEvents) {
    const key = streamKey(event.flowKey, event.ssrc);
    const list = eventByStream.get(key) ?? [];
    list.push(event);
    eventByStream.set(key, list);
  }
  const wantedStreams = new Set([...trackByStream.keys(), ...eventByStream.keys()]);
  let packetsExamined = 0;
  let matchedPacketCount = 0;
  let filesRead = 0;

  for (let sourceIndex = 0; sourceIndex < selectedSources.length; sourceIndex += 1) {
    const source = selectedSources[sourceIndex];
    if (!(source instanceof FileDataSource)) throw new TypeError('Media extraction accepts FileDataSource instances only.');
    if (!source.hasContent) throw new FileContentUnavailableError(source.id, source.name);
    const captureDiagnostics = new DiagnosticCollector();
    const records = readCapture(new Uint8Array(await source.read()), source, sourceIndex, captureDiagnostics);
    for (const packet of records) {
      packetsExamined += 1;
      const datagram = decodeUdpDatagram(packet, captureDiagnostics);
      if (!datagram) continue;
      const flowKey = fiveTupleKey(datagram.fiveTuple);
      const parsed = parseRtpHeader(datagram.payload);
      if (parsed.error) {
        if (selection.tracks.some((track) => track.flowKey === flowKey)) diagnostics.push({ severity: 'warning', code: 'rtp.invalid', message: parsed.error, sourceId: source.id, packetIndex: packet.packetIndex });
        continue;
      }
      if (!parsed.header) continue;
      const ssrc = `0x${parsed.header.ssrc.toString(16).toUpperCase().padStart(8, '0')}`;
      const key = streamKey(flowKey, ssrc);
      if (!wantedStreams.has(key)) continue;
      if (selection.startTimestamp !== undefined && packet.timestamp < selection.startTimestamp) continue;
      if (selection.endTimestamp !== undefined && packet.timestamp > selection.endTimestamp) continue;
      if (selection.endTimestampExclusive !== undefined && packet.timestamp >= selection.endTimestampExclusive) continue;
      matchedPacketCount += 1;
      const isTrack = trackByStream.get(key)?.some((track) => track.payloadType === parsed.header!.payloadType) ?? false;
      const isEvent = eventByStream.get(key)?.some((event) => event.payloadType === parsed.header!.payloadType) ?? false;
      const capture = streams.get(key) ?? { flowKey, ssrc, records: [], duplicates: [], discarded: [], gaps: 0, missing: 0 };
      capture.records.push({
        sourceId: packet.sourceId,
        timestamp: packet.timestamp,
        sourceOrder: packet.sourceOrder,
        packetIndex: packet.packetIndex,
        byteOffset: packet.byteOffset,
        sequence: parsed.header.sequence,
        extendedSequence: parsed.header.sequence,
        rtpTimestamp: parsed.header.timestamp,
        payloadType: parsed.header.payloadType,
        marker: parsed.header.marker,
        payload: isTrack || isEvent ? datagram.payload.slice(parsed.header.payloadOffset, parsed.header.payloadEnd) : undefined,
      });
      streams.set(key, capture);
    }
    for (const diagnostic of captureDiagnostics.finish()) {
      if (!['capture.truncated', 'capture.invalid', 'packet.truncated', 'packet.invalid', 'packet.fragmented'].includes(diagnostic.code)) continue;
      diagnostics.push({
        severity: diagnostic.severity,
        code: diagnostic.code,
        message: diagnostic.message,
        sourceId: diagnostic.sourceId,
        packetIndex: diagnostic.packetIndex,
      });
    }
    filesRead += 1;
    onProgress?.(packetsExamined);
  }

  const telephoneEvents: DtmfEventObservation[] = [];
  for (const [key, capture] of streams) {
    const unique = deduplicate(capture.records, diagnostics);
    capture.duplicates = unique.duplicates;
    const ordered = reorder(unique.records, diagnostics);
    capture.discarded = ordered.discarded;
    capture.records = ordered.records;
    Object.assign(capture, sequenceGaps(ordered.records));
    const eventTypes = new Set((eventByStream.get(key) ?? []).map((event) => event.payloadType));
    for (const record of ordered.records) {
      if (!eventTypes.has(record.payloadType)) continue;
      const decoded = decodeTelephoneEvent(record, capture, diagnostics);
      if (decoded) telephoneEvents.push(decoded);
    }
  }

  const tracks: MediaTrackSamples[] = [];
  const failures: MediaProcessingError[] = [];
  for (const [key, trackSelections] of trackByStream) {
    const capture = streams.get(key);
    for (const trackSelection of trackSelections) {
      const selected = capture?.records.filter((record) => record.payloadType === trackSelection.payloadType && record.payload) ?? [];
      if (selected.length === 0) {
        const hasEvents = (capture?.records.some((record) => (eventByStream.get(key) ?? []).some((event) => event.payloadType === record.payloadType)) ?? false);
        const failure = new MediaProcessingError(trackSelection.kind === 'audio' && hasEvents ? 'no-main-audio' : 'no-target-stream', trackSelection.kind === 'audio' && hasEvents ? 'Only telephone-event packets were found; there is no playable main audio.' : 'No packets matched the selected flow, SSRC, and payload type.', trackSelection.id);
        failures.push(failure);
        diagnostics.push({ severity: 'error', code: failure.code, message: failure.message, trackId: trackSelection.id });
        continue;
      }
      const inputPacketCount = capture?.records.filter((record) => record.payloadType === trackSelection.payloadType).length ?? selected.length;
      const duplicatePacketCount = capture?.duplicates.filter((record) => record.payloadType === trackSelection.payloadType).length ?? 0;
      const discardedPacketCount = capture?.discarded.filter((record) => record.payloadType === trackSelection.payloadType).length ?? 0;
      const eventTypes = new Set((eventByStream.get(key) ?? []).map((event) => event.payloadType));
      try {
        const track = buildMediaSamples(trackSelection, selected, {
          inputPacketCount,
          duplicatePacketCount,
          discardedPacketCount,
          sequenceGapCount: capture?.gaps ?? 0,
          missingPacketCount: capture?.missing ?? 0,
          telephoneEventSequenceCount: capture?.records.filter((record) => eventTypes.has(record.payloadType)).length ?? 0,
        }, diagnostics);
        tracks.push(track);
      } catch (error) {
        if (!(error instanceof MediaProcessingError)) throw error;
        failures.push(error);
        diagnostics.push({ severity: 'error', code: error.code, message: `${error.message} Other selected tracks remain eligible for playback or export.`, trackId: trackSelection.id });
      }
    }
  }
  if (tracks.length === 0 && failures.length > 0) throw failures[0];
  telephoneEvents.sort((a, b) => a.captureTimestamp - b.captureTimestamp || a.flowKey.localeCompare(b.flowKey));
  return { tracks, telephoneEvents, diagnostics, filesRead, packetsExamined, matchedPacketCount };
}

