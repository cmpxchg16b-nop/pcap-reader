import { Buffer } from 'node:buffer';
import { parseNetworkAddress } from '../src/network-address';
import data from './h323-fixture-data.json';
import {
  allCallPackets,
  baseTime,
  client,
  rtp,
  server,
  sip,
  tcpFrame,
  udpFrame,
} from './fixture-builder';
import type { FixturePacket } from './fixture-builder';
import { h323SlowStartPackets } from './h323-fixture-builder';

export const ipv6Client = '2001:db8:147::1';
export const ipv6Server = '2001:db8:224::1';
export const ipv6CallId = 'call-ipv6-fixture@2001-db8-147--1';
export const ipv6TcpCallId = 'call-ipv6-tcp-fixture@2001-db8-147--1';

const ipv6ClientFull = '2001:0db8:0147:0000:0000:0000:0000:0001';
const ipv6ServerFull = '2001:0db8:0224:0000:0000:0000:0000:0001';

function ipv6OptionsChain(finalNextHeader: 6 | 17): Buffer {
  return Buffer.from([
    60, 0, 1, 4, 0, 0, 0, 0,
    finalNextHeader, 0, 1, 4, 0, 0, 0, 0,
  ]);
}

function sdp(port: number, origin: string, connection: string): string {
  return `v=0\r\no=alice 1 1 IN IP6 ${origin}\r\ns=ipv6 fixture\r\nc=IN IP6 ${connection}\r\nm=audio ${port} RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\n`;
}

function sipHeaders(callId: string): Array<[string, string]> {
  return [
    ['Via', `SIP/2.0/UDP [${ipv6Client}]:5060;branch=z9hG4bK-ipv6-fixture`],
    ['From', `<sip:alice@[${ipv6Client}]>;tag=ipv6-alice`],
    ['To', `<sip:bob@[${ipv6Server}]>;tag=ipv6-bob`],
    ['Call-ID', callId],
  ];
}

function rtcpCompound(): Buffer {
  const sr = Buffer.alloc(28);
  sr[0] = 0x80;
  sr[1] = 200;
  sr.writeUInt16BE(6, 2);
  sr.writeUInt32BE(0x31a9c240, 4);
  sr.writeUInt32BE(3, 20);
  sr.writeUInt32BE(12, 24);
  const sdes = Buffer.alloc(20);
  sdes[0] = 0x81;
  sdes[1] = 202;
  sdes.writeUInt16BE(4, 2);
  sdes.writeUInt32BE(0x31a9c240, 4);
  sdes[8] = 1;
  sdes[9] = 7;
  sdes.write('ipv6-ok', 10, 'ascii');
  return Buffer.concat([sr, sdes]);
}

export function ipv6SipUdpPackets(): FixturePacket[] {
  const offer = sdp(14000, ipv6ClientFull, ipv6ClientFull);
  const answer = sdp(16000, ipv6ServerFull, ipv6ServerFull);
  const packets = [
    udpFrame({
      timestamp: baseTime + 1000, sourceAddress: ipv6Client, sourcePort: 5060, destinationAddress: ipv6Server, destinationPort: 5060,
      payload: sip(`INVITE sip:bob@[${ipv6Server}] SIP/2.0`, [...sipHeaders(ipv6CallId), ['CSeq', '1 INVITE'], ['Content-Type', 'application/sdp']], offer),
    }),
    udpFrame({
      timestamp: baseTime + 1094, sourceAddress: ipv6Server, sourcePort: 5060, destinationAddress: ipv6Client, destinationPort: 5060,
      payload: sip('SIP/2.0 200 OK', [...sipHeaders(ipv6CallId), ['CSeq', '1 INVITE'], ['Content-Type', 'application/sdp']], answer),
    }),
    udpFrame({
      timestamp: baseTime + 1107, sourceAddress: ipv6Client, sourcePort: 5060, destinationAddress: ipv6Server, destinationPort: 5060,
      payload: sip(`ACK sip:bob@[${ipv6Server}] SIP/2.0`, [...sipHeaders(ipv6CallId), ['CSeq', '1 ACK']]),
    }),
  ];
  for (let index = 0; index < 3; index += 1) {
    packets.push(udpFrame({
      timestamp: baseTime + 1200 + index * 20,
      sourceAddress: ipv6Client,
      sourcePort: 14000,
      destinationAddress: ipv6Server,
      destinationPort: 16000,
      payload: rtp({ sequence: 4000 + index, timestamp: 16_000 + index * 160, ssrc: 0x31a9c240, payloadType: 8 }),
      ...(index === 1 ? { ipv6Extensions: ipv6OptionsChain(17), ipv6FirstNextHeader: 0 } : {}),
    }));
  }
  packets.push(
    udpFrame({ timestamp: baseTime + 1300, sourceAddress: ipv6Client, sourcePort: 14000, destinationAddress: ipv6Server, destinationPort: 16000, payload: rtcpCompound() }),
    udpFrame({ timestamp: baseTime + 1320, sourceAddress: ipv6Client, sourcePort: 14001, destinationAddress: ipv6Server, destinationPort: 16001, payload: rtcpCompound() }),
  );
  return packets.sort((left, right) => left.timestamp - right.timestamp);
}

export function ipv6SipTcpPackets(): FixturePacket[] {
  const common: Array<[string, string]> = [
    ['Via', `SIP/2.0/TCP [${ipv6Client}]:5070;branch=z9hG4bK-ipv6-tcp`],
    ['From', `<sip:alice@[${ipv6Client}]>;tag=ipv6-tcp-alice`],
    ['To', `<sip:bob@[${ipv6Server}]>;tag=ipv6-tcp-bob`],
    ['Call-ID', ipv6TcpCallId],
  ];
  const invite = sip(`INVITE sip:bob@[${ipv6Server}] SIP/2.0`, [...common, ['CSeq', '1 INVITE'], ['Content-Type', 'application/sdp']], sdp(24000, ipv6ClientFull, ipv6ClientFull));
  const answer = sip('SIP/2.0 200 OK', [...common, ['CSeq', '1 INVITE'], ['Content-Type', 'application/sdp']], sdp(26000, ipv6ServerFull, ipv6ServerFull));
  const ack = sip(`ACK sip:bob@[${ipv6Server}] SIP/2.0`, [...common, ['CSeq', '1 ACK']]);
  const split = Math.floor(invite.length / 2);
  const tail = invite.subarray(split);
  return [
    tcpFrame({ timestamp: baseTime + 2998, sourceAddress: ipv6Client, sourcePort: 5070, destinationAddress: ipv6Server, destinationPort: 5060, sequenceNumber: 999, flags: 0x02, payload: '' }),
    tcpFrame({ timestamp: baseTime + 2999, sourceAddress: ipv6Server, sourcePort: 5060, destinationAddress: ipv6Client, destinationPort: 5070, sequenceNumber: 4999, acknowledgementNumber: 1000, flags: 0x12, payload: '' }),
    tcpFrame({ timestamp: baseTime + 3000, sourceAddress: ipv6Client, sourcePort: 5070, destinationAddress: ipv6Server, destinationPort: 5060, sequenceNumber: 1000 + split, acknowledgementNumber: 5000, payload: tail }),
    tcpFrame({ timestamp: baseTime + 3001, sourceAddress: ipv6Client, sourcePort: 5070, destinationAddress: ipv6Server, destinationPort: 5060, sequenceNumber: 1000, acknowledgementNumber: 5000, payload: invite.subarray(0, split) }),
    tcpFrame({ timestamp: baseTime + 3002, sourceAddress: ipv6Client, sourcePort: 5070, destinationAddress: ipv6Server, destinationPort: 5060, sequenceNumber: 1000 + split, acknowledgementNumber: 5000, payload: tail }),
    tcpFrame({ timestamp: baseTime + 3003, sourceAddress: ipv6Server, sourcePort: 5060, destinationAddress: ipv6Client, destinationPort: 5070, sequenceNumber: 5000, acknowledgementNumber: 1000 + invite.length, payload: answer }),
    tcpFrame({ timestamp: baseTime + 3004, sourceAddress: ipv6Client, sourcePort: 5070, destinationAddress: ipv6Server, destinationPort: 5060, sequenceNumber: 1000 + invite.length, acknowledgementNumber: 5000 + answer.length, payload: ack }),
  ];
}

interface TransportReplacement {
  ipv4: string;
  ipv6: string;
  port: number;
  choice: number;
  openType?: boolean;
}

/** Replaces aligned-PER ipAddress/iPAddress values with their aligned ip6Address/iP6Address equivalents. */
function replaceTransportAddresses(payload: string, replacements: TransportReplacement[]): string {
  let bytes = Buffer.from(payload, 'hex');
  for (const replacement of replacements) {
    const ipv4 = Buffer.from(parseNetworkAddress(replacement.ipv4)!.bytes);
    const ipv6 = Buffer.from(parseNetworkAddress(replacement.ipv6)!.bytes);
    const port = Buffer.alloc(2);
    port.writeUInt16BE(replacement.port);
    const oldLength = replacement.openType ? Buffer.from([7]) : Buffer.alloc(0);
    const newLength = replacement.openType ? Buffer.from([19]) : Buffer.alloc(0);
    const before = Buffer.concat([oldLength, Buffer.from([0]), ipv4, port]);
    const after = Buffer.concat([newLength, Buffer.from([replacement.choice]), ipv6, port]);
    const offset = bytes.indexOf(before);
    if (offset < 0) throw new Error(`TransportAddress ${replacement.ipv4}:${replacement.port} was not found in the PER payload.`);
    bytes = Buffer.concat([bytes.subarray(0, offset), after, bytes.subarray(offset + before.length)]);
  }
  return bytes.toString('hex');
}

function extendOpenTypeLength(payload: string, offset: number, expectedLength: number, addedBytes: number): string {
  const bytes = Buffer.from(payload, 'hex');
  if (bytes[offset] !== expectedLength) throw new Error(`Unexpected open-type length ${bytes[offset]} at offset ${offset}; expected ${expectedLength}.`);
  bytes[offset] += addedBytes;
  return bytes.toString('hex');
}

function ipv6H323Payloads(): { h225: typeof data.h225; h245: typeof data.h245 } {
  return {
    ...data,
    h225: {
      ...data.h225,
      setup: replaceTransportAddresses(data.h225.setup, [
        { ipv4: server, ipv6: ipv6Server, port: 11000, choice: 0x30 },
        { ipv4: client, ipv6: ipv6Client, port: 1720, choice: 0x30 },
        { ipv4: server, ipv6: ipv6Server, port: 44402, choice: 0x30, openType: true },
      ]),
      connect: replaceTransportAddresses(data.h225.connect, [
        { ipv4: client, ipv6: ipv6Client, port: 30001, choice: 0x30 },
      ]),
    },
    h245: {
      ...data.h245,
      olc: extendOpenTypeLength(replaceTransportAddresses(data.h245.olc, [
        { ipv4: server, ipv6: ipv6Server, port: 41054, choice: 0x04 },
      ]), 8, 11, 12),
      olcAck: extendOpenTypeLength(replaceTransportAddresses(data.h245.olcAck, [
        { ipv4: server, ipv6: ipv6Server, port: 41053, choice: 0x10 },
        { ipv4: server, ipv6: ipv6Server, port: 41054, choice: 0x08 },
      ]), 6, 20, 24),
    },
  };
}

/** Writes the H.323 fixture onto IPv6 with matching IPv6 TransportAddress fields in its signalling. */
export function ipv6H323Packets(): FixturePacket[] {
  return h323SlowStartPackets(ipv6H323Payloads()).map((packet, index) => {
    const frame = packet.frame;
    const headerLength = (frame[14] & 0x0f) * 4;
    const protocol = frame[23];
    const totalLength = frame.readUInt16BE(16);
    const source = Array.from(frame.subarray(26, 30)).join('.');
    const destination = Array.from(frame.subarray(30, 34)).join('.');
    if (source !== client && source !== server || destination !== client && destination !== server) throw new Error('Unexpected H.323 fixture endpoint.');
    const mappedSource = parseNetworkAddress(source === client ? ipv6Client : ipv6Server)!;
    const mappedDestination = parseNetworkAddress(destination === client ? ipv6Client : ipv6Server)!;
    const transport = Buffer.from(frame.subarray(14 + headerLength, 14 + totalLength));
    if (protocol === 17 && source === client && destination === server) {
      const sourcePort = transport.readUInt16BE(0);
      const destinationPort = transport.readUInt16BE(2);
      if (sourcePort === 4000 && destinationPort === 6000) transport.writeUInt16BE(41053, 2);
      if (sourcePort === 4001 && destinationPort === 6001) transport.writeUInt16BE(41054, 2);
    }
    const extensions = index === 0 ? ipv6OptionsChain(protocol === 6 ? 6 : 17) : Buffer.alloc(0);
    const ethernet = Buffer.from(frame.subarray(0, 14));
    ethernet.writeUInt16BE(0x86dd, 12);
    const ip = Buffer.alloc(40);
    ip[0] = 0x60;
    ip.writeUInt16BE(extensions.length + transport.length, 4);
    ip[6] = extensions.length > 0 ? 0 : protocol;
    ip[7] = 64;
    Buffer.from(mappedSource.bytes).copy(ip, 8);
    Buffer.from(mappedDestination.bytes).copy(ip, 24);
    return { timestamp: packet.timestamp, frame: Buffer.concat([ethernet, ip, extensions, transport]) };
  });
}

export function ipv6FragmentedPacket(): FixturePacket {
  const fragment = Buffer.alloc(8);
  fragment[0] = 17;
  fragment.writeUInt16BE(1, 2);
  return udpFrame({
    timestamp: baseTime,
    sourceAddress: ipv6Client,
    sourcePort: 5060,
    destinationAddress: ipv6Server,
    destinationPort: 5060,
    payload: sip(`OPTIONS sip:bob@[${ipv6Server}] SIP/2.0`, [...sipHeaders('ipv6-fragment'), ['CSeq', '1 OPTIONS']]),
    ipv6Extensions: fragment,
    ipv6FirstNextHeader: 44,
  });
}

export function mixedIpPackets(): FixturePacket[] {
  return [
    ...allCallPackets(),
    ...ipv6SipUdpPackets(),
    ...ipv6SipTcpPackets(),
    ...ipv6H323Packets(),
  ].sort((left, right) => left.timestamp - right.timestamp);
}
