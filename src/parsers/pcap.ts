import type { DiagnosticCollector } from './diagnostics';
import { CaptureParseError } from './errors';
import type { PacketRecord } from './types';

interface PcapMagic {
  littleEndian: boolean;
  fractionsPerSecond: number;
}

function readMagic(bytes: Uint8Array): PcapMagic | null {
  if (bytes.length < 4) return null;
  const signature = [bytes[0], bytes[1], bytes[2], bytes[3]].join(',');
  switch (signature) {
    case '212,195,178,161': return { littleEndian: true, fractionsPerSecond: 1_000_000 };
    case '161,178,195,212': return { littleEndian: false, fractionsPerSecond: 1_000_000 };
    case '77,60,178,161': return { littleEndian: true, fractionsPerSecond: 1_000_000_000 };
    case '161,178,60,77': return { littleEndian: false, fractionsPerSecond: 1_000_000_000 };
    default: return null;
  }
}

export function isPcap(bytes: Uint8Array): boolean {
  return readMagic(bytes) !== null;
}

export function readPcap(
  bytes: Uint8Array,
  sourceId: string,
  sourceName: string,
  sourceOrder: number,
  diagnostics: DiagnosticCollector,
): PacketRecord[] {
  const magic = readMagic(bytes);
  if (!magic || bytes.length < 24) {
    throw new CaptureParseError('invalid-capture-header', sourceId, sourceName, 'The pcap global header is truncated or invalid.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = magic.littleEndian;
  const major = view.getUint16(4, little);
  const minor = view.getUint16(6, little);
  if (major !== 2 || minor !== 4) {
    throw new CaptureParseError('invalid-capture-header', sourceId, sourceName, `Unsupported pcap version ${major}.${minor}; expected 2.4.`);
  }
  const snaplen = view.getUint32(16, little);
  if (snaplen === 0) {
    throw new CaptureParseError('invalid-capture-header', sourceId, sourceName, 'The pcap snaplen must be greater than zero.');
  }
  const linkType = view.getUint32(20, little) & 0x0000ffff;
  const packets: PacketRecord[] = [];
  let offset = 24;
  let packetIndex = 0;

  while (offset < bytes.length) {
    if (bytes.length - offset < 16) {
      diagnostics.warning(sourceId, 'capture.truncated', 'Truncated pcap packet header; remaining bytes were ignored.', packetIndex, offset);
      break;
    }
    const seconds = view.getUint32(offset, little);
    const fraction = view.getUint32(offset + 4, little);
    const capturedLength = view.getUint32(offset + 8, little);
    const originalLength = view.getUint32(offset + 12, little);
    const dataOffset = offset + 16;
    if (capturedLength > snaplen) {
      diagnostics.error(sourceId, 'capture.invalid', `Captured length ${capturedLength} exceeds snaplen ${snaplen}; file reading stopped.`, packetIndex, offset);
      break;
    }
    if (capturedLength > bytes.length - dataOffset) {
      diagnostics.warning(sourceId, 'capture.truncated', 'Truncated pcap packet data; the incomplete packet was ignored.', packetIndex, dataOffset);
      break;
    }
    if (originalLength < capturedLength) {
      diagnostics.warning(sourceId, 'capture.invalid', 'Original packet length is smaller than captured length.', packetIndex, offset);
    }
    if (fraction >= magic.fractionsPerSecond) {
      diagnostics.warning(sourceId, 'capture.invalid', 'Timestamp fraction is outside the precision declared by the file magic.', packetIndex, offset);
    }
    packets.push({
      sourceId,
      packetIndex,
      timestamp: seconds * 1000 + fraction * 1000 / magic.fractionsPerSecond,
      linkType,
      byteOffset: dataOffset,
      data: bytes.subarray(dataOffset, dataOffset + capturedLength),
      sourceOrder,
    });
    packetIndex += 1;
    offset = dataOffset + capturedLength;
  }
  return packets;
}
