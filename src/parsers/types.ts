import type { FiveTuple, PacketReference } from '../analyzers/types';

export interface PacketOrder {
  /** Milliseconds since the Unix epoch; fractional milliseconds are retained when available. */
  timestamp: number;
  /** Zero-based packet index or the first contributing packet for a reassembled message. */
  packetIndex: number;
  /** Absolute frame offset, or the first contributing frame for a reassembled message. */
  byteOffset: number;
  /** Stable input position used to break cross-file timestamp ties. */
  sourceOrder: number;
}

export interface PacketRecord extends PacketOrder {
  sourceId: string;
  linkType: number;
  data: Uint8Array;
}

export interface SipInput extends PacketOrder {
  sourceId: string;
  fiveTuple: FiveTuple;
  payload: Uint8Array;
  /** Byte offset within a reassembled TCP stream; undefined for UDP datagrams. */
  messageOffset?: number;
  /** All captured segments contributing bytes to a reassembled message. */
  packetReferences?: PacketReference[];
}

export interface UdpDatagram extends PacketRecord, SipInput {
  fiveTuple: FiveTuple & { protocol: 'UDP' };
}

export interface TcpSegment extends PacketRecord {
  fiveTuple: FiveTuple & { protocol: 'TCP' };
  sequenceNumber: number;
  acknowledgementNumber: number;
  flags: number;
  payload: Uint8Array;
}

export type TransportPacket = UdpDatagram | TcpSegment;

export function isUdpDatagram(packet: TransportPacket): packet is UdpDatagram {
  return packet.fiveTuple.protocol === 'UDP';
}

export function isTcpSegment(packet: TransportPacket): packet is TcpSegment {
  return packet.fiveTuple.protocol === 'TCP';
}

export function packetTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return new Date(0).toISOString();
  const milliseconds = Math.trunc(timestamp);
  const fraction = Math.abs(timestamp - milliseconds);
  const iso = new Date(milliseconds).toISOString();
  if (fraction < 0.000001) return iso;
  const extraPrecision = fraction.toFixed(6).slice(2).replace(/0+$/, '');
  return extraPrecision ? `${iso.slice(0, -1)}${extraPrecision}Z` : iso;
}

export function packetTime(timestamp: number): string {
  return new Date(Math.trunc(timestamp)).toISOString().slice(11, 23);
}

export function comparePackets(left: PacketOrder, right: PacketOrder): number {
  return left.timestamp - right.timestamp
    || left.sourceOrder - right.sourceOrder
    || left.packetIndex - right.packetIndex
    || left.byteOffset - right.byteOffset;
}
