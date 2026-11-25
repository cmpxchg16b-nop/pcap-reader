import { initialAnalysisProgress } from '../analyzers/progress';
import type { AnalysisProgress, AnalysisProgressListener } from '../analyzers/progress';
import { FileContentUnavailableError, FileDataSource } from '../analyzers/types';
import type { DataSource, VoIPAnalyzeResult } from '../analyzers/types';
import { DiagnosticCollector } from './diagnostics';
import { CaptureParseError } from './errors';
import { decodeTransportPacket } from './packets';
import { isPcap, readPcap } from './pcap';
import { isPcapng, readPcapng } from './pcapng';
import { extractRtpFlows } from './rtp';
import { extractSipCalls } from './sip';
import { extractTcpSipInputs } from './tcp';
import { comparePackets, isTcpSegment, isUdpDatagram } from './types';
import type { PacketRecord, SipInput, TcpSegment, UdpDatagram } from './types';

export function readCapture(
  bytes: Uint8Array,
  source: FileDataSource,
  sourceOrder: number,
  diagnostics: DiagnosticCollector,
): PacketRecord[] {
  if (isPcap(bytes)) return readPcap(bytes, source.id, source.name, sourceOrder, diagnostics);
  if (isPcapng(bytes)) return readPcapng(bytes, source.id, source.name, sourceOrder, diagnostics);
  throw new CaptureParseError('unsupported-capture-format', source.id, source.name, 'The file magic is neither pcap nor pcapng.');
}

export async function analyzeCaptureSources(
  dataSources: DataSource[],
  onProgress: AnalysisProgressListener = () => undefined,
): Promise<VoIPAnalyzeResult> {
  const diagnostics = new DiagnosticCollector();
  const packets: PacketRecord[] = [];
  const progress: AnalysisProgress = initialAnalysisProgress(dataSources.length);
  const emit = () => onProgress({ ...progress });
  emit();

  for (let index = 0; index < dataSources.length; index += 1) {
    const source = dataSources[index];
    if (!(source instanceof FileDataSource)) {
      throw new TypeError('DefaultVoIPAnalyzer accepts FileDataSource instances only.');
    }
    progress.currentSourceName = source.name;
    emit();
    let buffer: ArrayBuffer;
    try {
      buffer = await source.read();
    } catch (error) {
      if (error instanceof FileContentUnavailableError) throw error;
      throw new CaptureParseError(
        'capture-read-failed',
        source.id,
        source.name,
        error instanceof Error ? error.message : 'The browser could not read this file.',
      );
    }
    const filePackets = readCapture(new Uint8Array(buffer), source, index, diagnostics);
    packets.push(...filePackets);
    progress.packetsRead += filePackets.length;
    progress.filesCompleted += 1;
    emit();
  }

  packets.sort(comparePackets);
  progress.currentSourceName = null;
  progress.phase = 'decoding';
  progress.packetsTotal = packets.length;
  emit();
  const datagrams: UdpDatagram[] = [];
  const tcpSegments: TcpSegment[] = [];
  for (const packet of packets) {
    const decoded = decodeTransportPacket(packet, diagnostics);
    if (decoded && isUdpDatagram(decoded)) datagrams.push(decoded);
    else if (decoded && isTcpSegment(decoded)) tcpSegments.push(decoded);
    progress.packetsProcessed += 1;
    if (progress.packetsProcessed % 250 === 0 || progress.packetsProcessed === packets.length) emit();
  }

  progress.phase = 'signalling';
  emit();
  const tcpSipInputs = extractTcpSipInputs(tcpSegments, diagnostics);
  const sipInputs: SipInput[] = [...datagrams, ...tcpSipInputs];
  const calls = extractSipCalls(sipInputs, diagnostics);
  progress.calls = calls.length;
  emit();

  progress.phase = 'media';
  emit();
  const rtpFlows = extractRtpFlows(datagrams, diagnostics);
  progress.flows = rtpFlows.length;
  progress.phase = 'complete';
  emit();
  return {
    sourceIds: dataSources.map((source) => source.id),
    synthetic: false,
    signalling: { sip: { calls } },
    media: { rtpFlows },
    diagnostics: diagnostics.finish(),
  };
}
