import type { DiagnosticCollector } from './diagnostics';
import { isUdpDatagram } from './types';
import type { PacketRecord, TcpSegment, TransportPacket, UdpDatagram } from './types';

const ETHERNET_LINK_TYPE = 1;
const ETHERTYPE_IPV4 = 0x0800;
const IP_PROTOCOL_TCP = 6;
const IP_PROTOCOL_UDP = 17;

interface Ipv4Packet {
  packet: PacketRecord;
  protocol: number;
  sourceAddress: string;
  destinationAddress: string;
  transportOffset: number;
  ipEnd: number;
}

function ipv4Address(bytes: Uint8Array, offset: number): string {
  return `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
}

function u32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

/** Decodes Ethernet (DLT_EN10MB) + IPv4. VLAN, IPv6 and fragment reassembly remain unsupported. */
function decodeIpv4(packet: PacketRecord, diagnostics: DiagnosticCollector): Ipv4Packet | null {
  const { sourceId, packetIndex, byteOffset, data } = packet;
  if (packet.linkType !== ETHERNET_LINK_TYPE) {
    diagnostics.info(sourceId, 'packet.unsupportedLink', `Link type ${packet.linkType} is not supported.`, packetIndex, byteOffset);
    return null;
  }
  if (data.length < 14) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Truncated Ethernet header.', packetIndex, byteOffset);
    return null;
  }
  const etherType = (data[12] << 8) | data[13];
  if (etherType !== ETHERTYPE_IPV4) {
    diagnostics.info(sourceId, 'packet.unsupportedNetwork', `Ethernet type 0x${etherType.toString(16).padStart(4, '0')} is not IPv4.`, packetIndex, byteOffset);
    return null;
  }
  const ipOffset = 14;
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
  const totalLength = (data[ipOffset + 2] << 8) | data[ipOffset + 3];
  if (totalLength < headerLength) {
    diagnostics.warning(sourceId, 'packet.invalid', 'IPv4 total length is smaller than its header.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  if (totalLength > data.length - ipOffset) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Captured frame is shorter than the IPv4 total length.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  const fragment = ((data[ipOffset + 6] << 8) | data[ipOffset + 7]) & 0x3fff;
  if ((fragment & 0x1fff) !== 0 || (fragment & 0x2000) !== 0) {
    diagnostics.info(sourceId, 'packet.fragmented', 'Fragmented IPv4 packet skipped; reassembly is not implemented.', packetIndex, byteOffset + ipOffset);
    return null;
  }
  return {
    packet,
    protocol: data[ipOffset + 9],
    sourceAddress: ipv4Address(data, ipOffset + 12),
    destinationAddress: ipv4Address(data, ipOffset + 16),
    transportOffset: ipOffset + headerLength,
    ipEnd: ipOffset + totalLength,
  };
}

/** Decodes UDP datagrams and TCP segments; transport checksum offloading is left to the capture source. */
export function decodeTransportPacket(packet: PacketRecord, diagnostics: DiagnosticCollector): TransportPacket | null {
  const ip = decodeIpv4(packet, diagnostics);
  if (!ip) return null;
  const { data, sourceId, packetIndex, byteOffset } = packet;
  const { transportOffset, ipEnd, sourceAddress, destinationAddress } = ip;
  const sourcePortOffset = transportOffset;
  if (ip.protocol !== IP_PROTOCOL_UDP && ip.protocol !== IP_PROTOCOL_TCP) {
    diagnostics.info(sourceId, 'packet.unsupportedTransport', `IPv4 protocol ${ip.protocol} is neither UDP nor TCP.`, packetIndex, byteOffset + transportOffset);
    return null;
  }
  if (ipEnd - transportOffset < 4) {
    diagnostics.warning(sourceId, 'packet.truncated', 'Truncated transport source/destination ports.', packetIndex, byteOffset + transportOffset);
    return null;
  }
  const sourcePort = (data[sourcePortOffset] << 8) | data[sourcePortOffset + 1];
  const destinationPort = (data[sourcePortOffset + 2] << 8) | data[sourcePortOffset + 3];

  if (ip.protocol === IP_PROTOCOL_UDP) {
    if (ipEnd - transportOffset < 8) {
      diagnostics.warning(sourceId, 'packet.truncated', 'Truncated UDP header.', packetIndex, byteOffset + transportOffset);
      return null;
    }
    const udpLength = (data[transportOffset + 4] << 8) | data[transportOffset + 5];
    if (udpLength < 8 || transportOffset + udpLength > ipEnd) {
      diagnostics.warning(sourceId, 'packet.invalid', 'UDP length is invalid or exceeds the IPv4 payload.', packetIndex, byteOffset + transportOffset);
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
    diagnostics.warning(sourceId, 'packet.truncated', 'TCP options exceed the IPv4 payload.', packetIndex, byteOffset + transportOffset);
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
