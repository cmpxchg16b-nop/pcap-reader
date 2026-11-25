import type { DiagnosticCollector } from './diagnostics';
import { CaptureParseError } from './errors';
import type { PacketRecord } from './types';

const SECTION_HEADER = 0x0a0d0d0a;
const INTERFACE_DESCRIPTION = 0x00000001;
const ENHANCED_PACKET = 0x00000006;
const OBSOLETE_PACKET = 0x00000002;
const SIMPLE_PACKET = 0x00000003;

interface InterfaceDescription {
  linkType: number;
  snaplen: number;
  resolutionBase: 2 | 10;
  resolutionExponent: number;
  offsetMilliseconds: number;
}

export function isPcapng(bytes: Uint8Array): boolean {
  return bytes.length >= 4
    && bytes[0] === 0x0a && bytes[1] === 0x0d && bytes[2] === 0x0d && bytes[3] === 0x0a;
}

function sectionEndian(bytes: Uint8Array, offset: number): boolean | null {
  if (bytes.length - offset < 12) return null;
  const bigEndian = bytes[offset + 8] === 0x1a && bytes[offset + 9] === 0x2b
    && bytes[offset + 10] === 0x3c && bytes[offset + 11] === 0x4d;
  const littleEndian = bytes[offset + 8] === 0x4d && bytes[offset + 9] === 0x3c
    && bytes[offset + 10] === 0x2b && bytes[offset + 11] === 0x1a;
  if (littleEndian) return true;
  if (bigEndian) return false;
  return null;
}

function paddedLength(length: number): number {
  return Math.ceil(length / 4) * 4;
}

function parseInterfaceOptions(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  little: boolean,
  sourceId: string,
  diagnostics: DiagnosticCollector,
): Pick<InterfaceDescription, 'resolutionBase' | 'resolutionExponent' | 'offsetMilliseconds'> {
  let resolutionBase: 2 | 10 = 10;
  let resolutionExponent = 6;
  let offsetMilliseconds = 0;
  let offset = start;
  while (offset < end) {
    if (end - offset < 4) {
      diagnostics.warning(sourceId, 'capture.invalid', 'Truncated pcapng interface option header.', undefined, offset);
      break;
    }
    const code = view.getUint16(offset, little);
    const length = view.getUint16(offset + 2, little);
    const valueOffset = offset + 4;
    if (valueOffset + paddedLength(length) > end) {
      diagnostics.warning(sourceId, 'capture.invalid', `pcapng option ${code} exceeds its block boundary.`, undefined, offset);
      break;
    }
    if (code === 0) break;
    if (code === 9) {
      if (length !== 1) {
        diagnostics.warning(sourceId, 'capture.invalid', 'if_tsresol must contain exactly one byte; the default microsecond resolution was retained.', undefined, valueOffset);
      } else {
        const resolution = bytes[valueOffset];
        resolutionBase = (resolution & 0x80) !== 0 ? 2 : 10;
        resolutionExponent = resolution & 0x7f;
      }
    } else if (code === 14) {
      if (length === 8) offsetMilliseconds = Number(view.getBigInt64(valueOffset, little)) * 1000;
      else diagnostics.warning(sourceId, 'capture.invalid', 'if_tsoffset must contain an eight-byte signed integer.', undefined, valueOffset);
    }
    offset = valueOffset + paddedLength(length);
  }
  return { resolutionBase, resolutionExponent, offsetMilliseconds };
}

function interfaceTimestamp(raw: bigint, description: InterfaceDescription): number {
  // Avoid BigInt exponentiation: browser downlevel transforms can rewrite ** to Math.pow,
  // which rejects BigInt operands. The pcapng option limits the exponent to 0..127.
  let denominator = 1n;
  const base = BigInt(description.resolutionBase);
  for (let index = 0; index < description.resolutionExponent; index += 1) denominator *= base;
  const numerator = raw * 1000n;
  const wholeMilliseconds = numerator / denominator;
  const remainder = numerator % denominator;
  return Number(wholeMilliseconds) + Number(remainder) / Number(denominator) + description.offsetMilliseconds;
}

export function readPcapng(
  bytes: Uint8Array,
  sourceId: string,
  sourceName: string,
  sourceOrder: number,
  diagnostics: DiagnosticCollector,
): PacketRecord[] {
  if (bytes.length < 28 || !isPcapng(bytes)) {
    throw new CaptureParseError('invalid-capture-header', sourceId, sourceName, 'The pcapng Section Header Block is truncated or invalid.');
  }
  const initialLittle = sectionEndian(bytes, 0);
  if (initialLittle === null) {
    throw new CaptureParseError('invalid-capture-header', sourceId, sourceName, 'The pcapng byte-order magic is invalid.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const packets: PacketRecord[] = [];
  let little = initialLittle;
  let interfaces: InterfaceDescription[] = [];
  let offset = 0;
  let packetIndex = 0;

  while (offset < bytes.length) {
    if (bytes.length - offset < 12) {
      diagnostics.warning(sourceId, 'capture.truncated', 'Truncated pcapng block header; remaining bytes were ignored.', undefined, offset);
      break;
    }

    const rawType = view.getUint32(offset, false);
    const isSection = rawType === SECTION_HEADER;
    if (isSection) {
      const nextLittle = sectionEndian(bytes, offset);
      if (nextLittle === null) {
        diagnostics.error(sourceId, 'capture.invalid', 'Invalid pcapng section byte-order magic; file reading stopped.', undefined, offset);
        break;
      }
      little = nextLittle;
      interfaces = [];
    } else if (offset === 0) {
      throw new CaptureParseError('invalid-capture-header', sourceId, sourceName, 'A pcapng file must start with a Section Header Block.');
    }

    const type = view.getUint32(offset, little);
    const totalLength = view.getUint32(offset + 4, little);
    if (totalLength < 12 || totalLength % 4 !== 0 || totalLength > bytes.length - offset) {
      diagnostics.warning(sourceId, 'capture.truncated', `Invalid or truncated pcapng block length ${totalLength}; file reading stopped.`, undefined, offset);
      break;
    }
    const blockEnd = offset + totalLength;
    if (view.getUint32(blockEnd - 4, little) !== totalLength) {
      diagnostics.error(sourceId, 'capture.invalid', 'Mismatched pcapng block length trailer; file reading stopped.', undefined, offset);
      break;
    }

    if (type === SECTION_HEADER) {
      if (totalLength < 28) {
        diagnostics.error(sourceId, 'capture.invalid', 'The pcapng Section Header Block is too short; file reading stopped.', undefined, offset);
        break;
      }
      const major = view.getUint16(offset + 12, little);
      const minor = view.getUint16(offset + 14, little);
      if (major !== 1) {
        diagnostics.error(sourceId, 'capture.unsupported', `Unsupported pcapng version ${major}.${minor}; file reading stopped.`, undefined, offset);
        break;
      }
    } else if (type === INTERFACE_DESCRIPTION) {
      if (totalLength < 20) {
        diagnostics.warning(sourceId, 'capture.invalid', 'Short Interface Description Block was ignored.', undefined, offset);
      } else {
        const linkType = view.getUint16(offset + 8, little);
        const snaplen = view.getUint32(offset + 12, little);
        const options = parseInterfaceOptions(bytes, view, offset + 16, blockEnd - 4, little, sourceId, diagnostics);
        interfaces.push({ linkType, snaplen, ...options });
      }
    } else if (type === ENHANCED_PACKET) {
      const currentPacketIndex = packetIndex++;
      if (totalLength < 32) {
        diagnostics.warning(sourceId, 'capture.invalid', 'Short Enhanced Packet Block was ignored.', currentPacketIndex, offset);
      } else {
        const interfaceId = view.getUint32(offset + 8, little);
        const timestampHigh = view.getUint32(offset + 12, little);
        const timestampLow = view.getUint32(offset + 16, little);
        const capturedLength = view.getUint32(offset + 20, little);
        const originalLength = view.getUint32(offset + 24, little);
        const dataOffset = offset + 28;
        const description = interfaces[interfaceId];
        if (!description) {
          diagnostics.warning(sourceId, 'capture.invalid', `Enhanced Packet Block refers to unknown interface ${interfaceId}.`, currentPacketIndex, offset);
        } else if (dataOffset + paddedLength(capturedLength) > blockEnd - 4) {
          diagnostics.warning(sourceId, 'capture.truncated', 'Enhanced Packet Block data exceeds its block boundary.', currentPacketIndex, dataOffset);
        } else if (description.snaplen > 0 && capturedLength > description.snaplen) {
          diagnostics.warning(sourceId, 'capture.invalid', 'Captured length exceeds the interface snaplen; packet ignored.', currentPacketIndex, dataOffset);
        } else {
          if (originalLength < capturedLength) {
            diagnostics.warning(sourceId, 'capture.invalid', 'Original packet length is smaller than captured length.', currentPacketIndex, offset);
          }
          const rawTimestamp = (BigInt(timestampHigh) << 32n) | BigInt(timestampLow);
          const timestamp = interfaceTimestamp(rawTimestamp, description);
          if (!Number.isFinite(timestamp) || Math.abs(timestamp) > 8_640_000_000_000_000) {
            diagnostics.warning(sourceId, 'capture.invalid', 'Packet timestamp is outside the JavaScript Date range; packet ignored.', currentPacketIndex, offset);
          } else {
            packets.push({
              sourceId,
              packetIndex: currentPacketIndex,
              timestamp,
              linkType: description.linkType,
              byteOffset: dataOffset,
              data: bytes.subarray(dataOffset, dataOffset + capturedLength),
              sourceOrder,
            });
          }
        }
      }
    } else if (type === OBSOLETE_PACKET || type === SIMPLE_PACKET) {
      diagnostics.info(sourceId, 'capture.unsupported', `pcapng packet block type ${type} is not supported; only Enhanced Packet Blocks are read.`, packetIndex++, offset);
    } else {
      diagnostics.info(sourceId, 'capture.unsupported', `pcapng block type ${type} was skipped.`, undefined, offset);
    }
    offset = blockEnd;
  }
  return packets;
}
