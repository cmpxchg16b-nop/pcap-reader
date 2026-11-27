import { formatNetworkAddress } from '../network-address';
import type { DiagnosticCollector } from './diagnostics';
import { isUdpDatagram } from './types';
import type { PacketRecord, TcpSegment, TransportPacket, UdpDatagram } from './types';

const ETHERNET_LINK_TYPE = 1;
const ETHERTYPE_IPV4 = 0x0800;
const ETHERTYPE_IPV6 = 0x86dd;
const IP_PROTOCOL_TCP = 6;
const IP_PROTOCOL_UDP = 17;
const IPV6_FRAGMENT = 44;
const IPV6_AUTHENTICATION = 51;
const IPV6_ESP = 50;
const IPV6_EXTENSION_WITH_LENGTH = new Set([0, 43, 60]);
const MAX_IPV6_EXTENSION_HEADERS = 16;

interface NetworkPacket {
  packet: PacketRecord;
  family: 4 | 6;
  protocol: number;
  sourceAddress: string;
  destinationAddress: string;
  transportOffset: number;
  ipEnd: number;
}

function u16(bytes: Uint8Array, offset: number): number { return (bytes[offset] << 8) | bytes[offset + 1]; }
function u32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function decodeIpv4(packet: PacketRecord, ipOffset: number, diagnostics: DiagnosticCollector): NetworkPacket | null {
  const { sourceId, packetIndex, byteOffset, data } = packet;
  if (data.length < ipOffset + 20) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Truncated IPv4 header.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  const version = data[ipOffset] >> 4;
  const headerLength = (data[ipOffset] & 0x0f) * 4;
  if (version !== 4 || headerLength < 20) {
    diagnostics.warning(sourceId, 'packet.invalid', 'Invalid IPv4 version or header length.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  if (headerLength > data.length - ipOffset) {
    diagnostics.warning(sourceId, 'packet.truncated', 'IPv4 options exceed the captured frame.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  const totalLength = u16(data, ipOffset + 2);
  if (totalLength < headerLength) {
    diagnostics.warning(sourceId, 'packet.invalid', 'IPv4 total length is smaller than its header.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  if (totalLength > data.length - ipOffset) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Captured frame is shorter than the IPv4 total length.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  const fragment = u16(data, ipOffset + 6) & 0x3fff;
  if ((fragment & 0x1fff) !== 0 || (fragment & 0x2000) !== 0) {
    diagnostics.info(sourceId, 'packet.fragmented', 'Fragmented IPv4 packet skipped; reassembly is not implemented.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  return {
    packet,
    family: 4,
    protocol: data[ipOffset + 9],
    sourceAddress: formatNetworkAddress(data.subarray(ipOffset + 12, ipOffset + 16))!,
    destinationAddress: formatNetworkAddress(data.subarray(ipOffset + 16, ipOffset + 20))!,
    transportOffset: ipOffset + headerLength,
    ipEnd: ipOffset + totalLength,
  };
}

function decodeIpv6(packet: PacketRecord, ipOffset: number, diagnostics: DiagnosticCollector): NetworkPacket | null {
  const { sourceId, packetIndex, byteOffset, data } = packet;
  if (data.length < ipOffset + 40) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Truncated IPv6 header.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  if (data[ipOffset] >> 4 !== 6) {
    diagnostics.warning(sourceId, 'packet.invalid', 'Invalid IPv6 version.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  const payloadLength = u16(data, ipOffset + 4);
  const ipEnd = ipOffset + 40 + payloadLength;
  if (ipEnd > data.length) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Captured frame is shorter than the IPv6 payload length.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  let protocol = data[ipOffset + 6];
  let transportOffset = ipOffset + 40;
  let extensionCount = 0;

  while (IPV6_EXTENSION_WITH_LENGTH.has(protocol) || protocol === IPV6_FRAGMENT || protocol === IPV6_AUTHENTICATION) {
    extensionCount += 1;
    if (extensionCount > MAX_IPV6_EXTENSION_HEADERS) {
      diagnostics.warning(sourceId, 'packet.invalid', `IPv6 extension chain exceeds the ${MAX_IPV6_EXTENSION_HEADERS}-header safety limit.`, packetIndex, byteOffset + transportOffset);
      return null;
    }
    if (transportOffset + 2 > ipEnd) {
      diagnostics.warning(sourceId, 'packet.truncated', 'Truncated IPv6 extension header.', packetIndex, byteOffset + transportOffset);
      return null;
    }
    const nextHeader = data[transportOffset];
    if (protocol === IPV6_FRAGMENT) {
      if (transportOffset + 8 > ipEnd) {
        diagnostics.warning(sourceId, 'packet.truncated', 'Truncated IPv6 Fragment header.', packetIndex, byteOffset + transportOffset);
        return null;
      }
      const fragment = u16(data, transportOffset + 2);
      if ((fragment & 0xfff8) !== 0 || (fragment & 1) !== 0) {
        diagnostics.info(sourceId, 'packet.fragmented', 'Fragmented IPv6 packet skipped; reassembly is not implemented.', packetIndex, byteOffset + transportOffset);
        return null;
      }
      transportOffset += 8;
    } else {
      const length = protocol === IPV6_AUTHENTICATION
        ? (data[transportOffset + 1] + 2) * 4
        : (data[transportOffset + 1] + 1) * 8;
      if (length < 8 || transportOffset + length > ipEnd) {
        diagnostics.warning(sourceId, 'packet.truncated', 'IPv6 extension header exceeds the declared payload boundary.', packetIndex, byteOffset + transportOffset);
        return null;
      }
      transportOffset += length;
    }
    protocol = nextHeader;
  }

  if (protocol === IPV6_ESP) {
    diagnostics.info(sourceId, 'packet.unsupportedTransport', 'IPv6 ESP payload is encrypted and cannot be decoded as UDP or TCP.', packetIndex, byteOffset + transportOffset);
    return null;
  }
  return {
    packet,
    family: 6,
    protocol,
    sourceAddress: formatNetworkAddress(data.subarray(ipOffset + 8, ipOffset + 24))!,
    destinationAddress: formatNetworkAddress(data.subarray(ipOffset + 24, ipOffset + 40))!,
    transportOffset,
    ipEnd,
  };
}

/** Decodes Ethernet (DLT_EN10MB) plus IPv4 or IPv6. VLAN and non-atomic IP fragments remain unsupported. */
function decodeNetworkPacket(packet: PacketRecord, diagnostics: DiagnosticCollector): NetworkPacket | null {
  const { sourceId, packetIndex, byteOffset, data } = packet;
  if (packet.linkType !== ETHERNET_LINK_TYPE) {
    diagnostics.info(sourceId, 'packet.unsupportedLink', `Link type ${packet.linkType} is not supported.`, packetIndex, byteOffset);
    return null;
  }
  if (data.length < 14) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Truncated Ethernet header.', packetIndex, byteOffset);
    return null;
  }
  const etherType = u16(data, 12);
  if (etherType === ETHERTYPE_IPV4) return decodeIpv4(packet, 14, diagnostics);
  if (etherType === ETHERTYPE_IPV6) return decodeIpv6(packet, 14, diagnostics);
  diagnostics.info(sourceId, 'packet.unsupportedNetwork', `Ethernet type 0x${etherType.toString(16).padStart(4, '0')} is neither IPv4 nor IPv6.`, packetIndex, byteOffset);
  return null;
}

/** Decodes UDP datagrams and TCP segments; transport checksum offloading is left to the capture source. */
export function decodeTransportPacket(packet: PacketRecord, diagnostics: DiagnosticCollector): TransportPacket | null {
  const ip = decodeNetworkPacket(packet, diagnostics);
  if (!ip) return null;
  const { data, sourceId, packetIndex, byteOffset } = packet;
  const { transportOffset, ipEnd, sourceAddress, destinationAddress } = ip;
  const sourcePortOffset = transportOffset;
  if (ip.protocol !== IP_PROTOCOL_UDP && ip.protocol !== IP_PROTOCOL_TCP) {
    diagnostics.info(sourceId, 'packet.unsupportedTransport', `IPv${ip.family} next-header/protocol ${ip.protocol} is neither UDP nor TCP.`, packetIndex, byteOffset + transportOffset);
    return null;
  }
  if (ipEnd - transportOffset < 4) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Truncated transport source/destination ports.', packetIndex, byteOffset + transportOffset);
    return null;
  }
  const sourcePort = u16(data, sourcePortOffset);
  const destinationPort = u16(data, sourcePortOffset + 2);

  if (ip.protocol === IP_PROTOCOL_UDP) {
    if (ipEnd - transportOffset < 8) {
      diagnostics.warning(sourceId, 'packet.truncated', 'Truncated UDP header.', packetIndex, byteOffset + transportOffset);
      return null;
    }
    const udpLength = u16(data, transportOffset + 4);
    if (udpLength < 8 || transportOffset + udpLength > ipEnd) {
      diagnostics.warning(sourceId, 'packet.invalid', `UDP length is invalid or exceeds the IPv${ip.family} payload.`, packetIndex, byteOffset + transportOffset);
      return null;
    }
    return {
      ...packet,
      fiveTuple: { protocol: 'UDP', sourceAddress, sourcePort, destinationAddress, destinationPort },
      payload: data.subarray(transportOffset + 8, transportOffset + udpLength),
    } satisfies UdpDatagram;
  }

  if (ipEnd - transportOffset < 20) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Truncated TCP header.', packetIndex, byteOffset + transportOffset);
    return null;
  }
  const headerLength = (data[transportOffset + 12] >> 4) * 4;
  if (headerLength < 20) {
    diagnostics.warning(sourceId, 'packet.invalid', 'TCP data offset is smaller than the fixed header.', packetIndex, byteOffset + transportOffset);
    return null;
  }
  if (transportOffset + headerLength > ipEnd) {
    diagnostics.warning(sourceId, 'packet.truncated', `TCP options exceed the IPv${ip.family} payload.`, packetIndex, byteOffset + transportOffset);
    return null;
  }
  return {
    ...packet,
    fiveTuple: { protocol: 'TCP', sourceAddress, sourcePort, destinationAddress, destinationPort },
    sequenceNumber: u32(data, transportOffset + 4),
    acknowledgementNumber: u32(data, transportOffset + 8),
    flags: data[transportOffset + 13],
    payload: data.subarray(transportOffset + headerLength, ipEnd),
  } satisfies TcpSegment;
}

export function decodeUdpDatagram(packet: PacketRecord, diagnostics: DiagnosticCollector): UdpDatagram | null {
  const decoded = decodeTransportPacket(packet, diagnostics);
  return decoded && isUdpDatagram(decoded) ? decoded : null;
}
