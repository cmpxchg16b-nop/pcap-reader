import { Buffer } from 'node:buffer';
import { parseNetworkAddress } from '../src/network-address';

export interface FixturePacket {
  timestamp: number;
  frame: Buffer;
}

export interface UdpOptions {
  timestamp: number;
  sourceAddress: string;
  sourcePort: number;
  destinationAddress: string;
  destinationPort: number;
  payload: Uint8Array | string;
  /** Complete IPv6 extension-header chain whose final Next Header value is UDP or TCP. */
  ipv6Extensions?: Uint8Array;
  /** Next Header value in the base IPv6 header; defaults to Hop-by-Hop Options (0). */
  ipv6FirstNextHeader?: number;
}

function ipChecksum(header: Buffer): number {
  let sum = 0;
  for (let offset = 0; offset < 20; offset += 2) sum += header.readUInt16BE(offset);
  while (sum > 0xffff) sum = (sum & 0xffff) + (sum >>> 16);
  return (~sum) & 0xffff;
}

function transportFrame(options: UdpOptions, protocol: 6 | 17, transport: Buffer): FixturePacket {
  const source = parseNetworkAddress(options.sourceAddress);
  const destination = parseNetworkAddress(options.destinationAddress);
  if (!source || !destination || source.family !== destination.family) throw new Error('Fixture endpoints must be valid addresses from the same IP family.');
  const ethernet = Buffer.alloc(14);
  Buffer.from([0x02, 0x00, 0x00, 0x00, 0x00, 0x02]).copy(ethernet, 0);
  Buffer.from([0x02, 0x00, 0x00, 0x00, 0x00, 0x01]).copy(ethernet, 6);
  ethernet.writeUInt16BE(source.family === 4 ? 0x0800 : 0x86dd, 12);

  if (source.family === 6) {
    const extensions = Buffer.from(options.ipv6Extensions ?? []);
    const ip = Buffer.alloc(40);
    ip[0] = 0x60;
    ip.writeUInt16BE(extensions.length + transport.length, 4);
    ip[6] = extensions.length > 0 ? options.ipv6FirstNextHeader ?? 0 : protocol;
    ip[7] = 64;
    Buffer.from(source.bytes).copy(ip, 8);
    Buffer.from(destination.bytes).copy(ip, 24);
    return { timestamp: options.timestamp, frame: Buffer.concat([ethernet, ip, extensions, transport]) };
  }
  if (options.ipv6Extensions?.length) throw new Error('IPv6 extension headers require IPv6 fixture endpoints.');
  const ip = Buffer.alloc(20);
  ip[0] = 0x45;
  ip.writeUInt16BE(20 + transport.length, 2);
  ip.writeUInt16BE((options.sourcePort ^ options.destinationPort) & 0xffff, 4);
  ip[8] = 64;
  ip[9] = protocol;
  Buffer.from(source.bytes).copy(ip, 12);
  Buffer.from(destination.bytes).copy(ip, 16);
  ip.writeUInt16BE(ipChecksum(ip), 10);
  return { timestamp: options.timestamp, frame: Buffer.concat([ethernet, ip, transport]) };
}

export function udpFrame(options: UdpOptions): FixturePacket {
  const payload = typeof options.payload === 'string' ? Buffer.from(options.payload, 'utf8') : Buffer.from(options.payload);
  const udp = Buffer.alloc(8 + payload.length);
  udp.writeUInt16BE(options.sourcePort, 0);
  udp.writeUInt16BE(options.destinationPort, 2);
  udp.writeUInt16BE(udp.length, 4);
  payload.copy(udp, 8);
  return transportFrame(options, 17, udp);
}

export interface TcpOptions extends UdpOptions {
  sequenceNumber: number;
  acknowledgementNumber?: number;
  flags?: number;
  options?: number[];
}

export function tcpFrame(options: TcpOptions): FixturePacket {
  const payload = typeof options.payload === 'string' ? Buffer.from(options.payload, 'utf8') : Buffer.from(options.payload);
  const tcpOptions = Buffer.from(options.options ?? []);
  if (tcpOptions.length % 4 !== 0) throw new Error('Fixture TCP options must be 32-bit aligned.');
  const tcpLength = 20 + tcpOptions.length + payload.length;
  const tcp = Buffer.alloc(tcpLength);
  tcp.writeUInt16BE(options.sourcePort, 0);
  tcp.writeUInt16BE(options.destinationPort, 2);
  tcp.writeUInt32BE(options.sequenceNumber >>> 0, 4);
  tcp.writeUInt32BE((options.acknowledgementNumber ?? 0) >>> 0, 8);
  tcp[12] = (5 + tcpOptions.length / 4) << 4;
  tcp[13] = options.flags ?? 0x18;
  tcp.writeUInt16BE(65_535, 14);
  tcpOptions.copy(tcp, 20);
  payload.copy(tcp, 20 + tcpOptions.length);
  return transportFrame(options, 6, tcp);
}

export function sip(startLine: string, headers: Array<[string, string]>, body = ''): Buffer {
  const allHeaders = [...headers];
  if (!allHeaders.some(([name]) => name.toLowerCase() === 'content-length')) {
    allHeaders.push(['Content-Length', String(Buffer.byteLength(body))]);
  }
  return Buffer.from(`${startLine}\r\n${allHeaders.map(([name, value]) => `${name}: ${value}`).join('\r\n')}\r\n\r\n${body}`, 'utf8');
}

export interface RtpOptions {
  sequence: number;
  timestamp: number;
  ssrc: number;
  payloadType?: number;
  marker?: boolean;
  csrcs?: number[];
  extension?: Uint8Array | number[];
  padding?: number;
  payloadLength?: number;
  payload?: Uint8Array | number[];
}

export function rtp(options: RtpOptions): Buffer {
  const csrcs = options.csrcs ?? [];
  const extension = options.extension ? Buffer.from(options.extension) : null;
  if (extension && extension.length % 4 !== 0) throw new Error('Fixture RTP extension must be 32-bit aligned.');
  const padding = options.padding ?? 0;
  const sourcePayload = options.payload ? Buffer.from(options.payload) : null;
  const payloadLength = sourcePayload?.length ?? options.payloadLength ?? 4;
  const length = 12 + csrcs.length * 4 + (extension ? 4 + extension.length : 0) + payloadLength + padding;
  const packet = Buffer.alloc(length);
  packet[0] = 0x80 | (csrcs.length & 0x0f) | (extension ? 0x10 : 0) | (padding ? 0x20 : 0);
  packet[1] = (options.payloadType ?? 8) | (options.marker ? 0x80 : 0);
  packet.writeUInt16BE(options.sequence & 0xffff, 2);
  packet.writeUInt32BE(options.timestamp >>> 0, 4);
  packet.writeUInt32BE(options.ssrc >>> 0, 8);
  csrcs.forEach((csrc, index) => packet.writeUInt32BE(csrc >>> 0, 12 + index * 4));
  let offset = 12 + csrcs.length * 4;
  if (extension) {
    packet.writeUInt16BE(0xbede, offset);
    packet.writeUInt16BE(extension.length / 4, offset + 2);
    extension.copy(packet, offset + 4);
    offset += 4 + extension.length;
  }
  if (sourcePayload) sourcePayload.copy(packet, offset);
  else for (let index = 0; index < payloadLength; index += 1) packet[offset + index] = index & 0xff;
  if (padding) packet[packet.length - 1] = padding;
  return packet;
}

export const baseTime = Date.UTC(2026, 10, 25, 2, 20, 31, 24);
export const callId = 'call-fixture-001@192.168.1.147';
export const primarySsrc = 0x31a9c240;
export const primaryCsrcs = [0x11223344, 0xaabbccdd];
export const client = '192.168.1.147';
export const server = '192.168.1.224';

const inviteSdp = 'v=0\r\no=alice 1 1 IN IP4 192.168.1.147\r\ns=fixture\r\nm=audio 4000 RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\n';
const answerSdp = 'v=0\r\no=bob 2 2 IN IP4 192.168.1.224\r\ns=fixture\r\nm=audio 6000 RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\n';

export function sipPackets(): FixturePacket[] {
  const common: Array<[string, string]> = [
    ['From', '<sip:alice@192.168.1.147>;tag=alice-001'],
    ['To', '<sip:bob@192.168.1.224>;tag=bob-001'],
    ['cAlL-iD', callId],
  ];
  return [
    udpFrame({
      timestamp: baseTime, sourceAddress: client, sourcePort: 5060, destinationAddress: server, destinationPort: 5060,
      payload: sip('INVITE sip:bob@192.168.1.224 SIP/2.0', [
        ['Via', 'SIP/2.0/UDP 192.168.1.147:5060;\r\n branch=z9hG4bK-fixture-001'],
        ['f', '<sip:alice@192.168.1.147>;tag=alice-001'],
        ['t', '<sip:bob@192.168.1.224>'],
        ['i', callId],
        ['CSeq', '1 INVITE'],
        ['Contact', '<sip:alice@192.168.1.147:5060>'],
        ['c', 'application/sdp'],
      ], inviteSdp),
    }),
    udpFrame({
      timestamp: baseTime + 94, sourceAddress: server, sourcePort: 5060, destinationAddress: client, destinationPort: 5060,
      payload: sip('SIP/2.0 200 OK', [
        ...common,
        ['CSeq', '1 INVITE'],
        ['Contact', '<sip:bob@192.168.1.224:5060>'],
        ['Content-Type', 'application/sdp'],
      ], answerSdp),
    }),
    udpFrame({
      timestamp: baseTime + 107, sourceAddress: client, sourcePort: 5060, destinationAddress: server, destinationPort: 5060,
      payload: sip('ACK sip:bob@192.168.1.224 SIP/2.0', [...common, ['CSeq', '1 ACK']]),
    }),
    udpFrame({
      timestamp: baseTime + 47_000, sourceAddress: client, sourcePort: 5060, destinationAddress: server, destinationPort: 5060,
      payload: sip('BYE sip:bob@192.168.1.224 SIP/2.0', [...common, ['CSeq', '2 BYE']]),
    }),
    udpFrame({
      timestamp: baseTime + 47_010, sourceAddress: server, sourcePort: 5060, destinationAddress: client, destinationPort: 5060,
      payload: sip('SIP/2.0 200 OK', [...common, ['CSeq', '2 BYE']]),
    }),
  ];
}

export function primaryRtpPackets(): FixturePacket[] {
  return [
    udpFrame({
      timestamp: baseTime + 200, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6000,
      payload: rtp({ sequence: 1000, timestamp: 8000, ssrc: primarySsrc, csrcs: primaryCsrcs }),
    }),
    udpFrame({
      timestamp: baseTime + 220, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6000,
      payload: rtp({ sequence: 1001, timestamp: 8160, ssrc: primarySsrc, extension: [1, 2, 3, 4] }),
    }),
    udpFrame({
      timestamp: baseTime + 240, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6000,
      payload: rtp({ sequence: 1002, timestamp: 8320, ssrc: primarySsrc }),
    }),
  ];
}

export function secondaryRtpPackets(): FixturePacket[] {
  return [
    udpFrame({
      timestamp: baseTime + 260, sourceAddress: client, sourcePort: 4002, destinationAddress: server, destinationPort: 6000,
      payload: rtp({ sequence: 20, timestamp: 1000, ssrc: 0x78b21d0f, payloadType: 0 }),
    }),
    udpFrame({
      timestamp: baseTime + 280, sourceAddress: client, sourcePort: 4002, destinationAddress: server, destinationPort: 6000,
      payload: rtp({ sequence: 21, timestamp: 1160, ssrc: 0x78b21d0f, payloadType: 0 }),
    }),
  ];
}

export function allCallPackets(): FixturePacket[] {
  const rtcp = Buffer.alloc(28);
  rtcp[0] = 0x80;
  rtcp[1] = 200;
  rtcp.writeUInt16BE(6, 2);
  rtcp.writeUInt32BE(primarySsrc, 4);
  rtcp.writeUInt32BE(3, 20);
  rtcp.writeUInt32BE(64, 24);
  return [
    ...sipPackets(),
    ...primaryRtpPackets(),
    ...secondaryRtpPackets(),
    udpFrame({ timestamp: baseTime + 300, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6001, payload: rtcp }),
    udpFrame({ timestamp: baseTime + 320, sourceAddress: client, sourcePort: 9000, destinationAddress: server, destinationPort: 9001, payload: 'ordinary UDP, not RTP' }),
  ].sort((left, right) => left.timestamp - right.timestamp);
}

export function negativePackets(): FixturePacket[] {
  const truncatedBody = sip('INVITE sip:bob@example.com SIP/2.0', [
    ['Call-ID', 'broken-fixture'], ['From', '<sip:alice@example.com>'], ['To', '<sip:bob@example.com>'],
    ['CSeq', '1 INVITE'], ['Content-Length', '100'],
  ], 'short');
  const invalidExtension = Buffer.alloc(16);
  invalidExtension[0] = 0x90;
  invalidExtension[1] = 8;
  invalidExtension.writeUInt16BE(1, 14);
  return [
    udpFrame({ timestamp: baseTime, sourceAddress: client, sourcePort: 9000, destinationAddress: server, destinationPort: 9001, payload: 'ordinary UDP' }),
    udpFrame({ timestamp: baseTime + 1, sourceAddress: client, sourcePort: 5060, destinationAddress: server, destinationPort: 5060, payload: 'INVITE sip:bob@example.com SIP/2.0\r\nCall-ID: no-terminator' }),
    udpFrame({ timestamp: baseTime + 2, sourceAddress: client, sourcePort: 5060, destinationAddress: server, destinationPort: 5060, payload: truncatedBody }),
    udpFrame({ timestamp: baseTime + 3, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6000, payload: rtp({ sequence: 500, timestamp: 8000, ssrc: 7 }) }),
    udpFrame({ timestamp: baseTime + 4, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6000, payload: rtp({ sequence: 900, timestamp: 16000, ssrc: 7 }) }),
    udpFrame({ timestamp: baseTime + 5, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6000, payload: invalidExtension }),
    udpFrame({ timestamp: baseTime + 6, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 6000, payload: Uint8Array.from([0x80, 8, 0, 1]) }),
  ];
}

export const tcpCallId = 'call-tcp-fixture-001@192.168.1.147';

export function sipTcpPackets(): FixturePacket[] {
  const common: Array<[string, string]> = [
    ['Via', 'SIP/2.0/TCP 192.168.1.147:5070;branch=z9hG4bK-tcp-fixture'],
    ['From', '<sip:alice@192.168.1.147>;tag=tcp-alice'],
    ['To', '<sip:bob@192.168.1.224>;tag=tcp-bob'],
    ['Call-ID', tcpCallId],
  ];
  const invite = sip('INVITE sip:bob@192.168.1.224 SIP/2.0', [
    ...common, ['CSeq', '1 INVITE'], ['Contact', '<sip:alice@192.168.1.147:5070>'], ['Content-Type', 'application/sdp'],
  ], inviteSdp);
  const answer = sip('SIP/2.0 200 OK', [
    ...common, ['CSeq', '1 INVITE'], ['Contact', '<sip:bob@192.168.1.224:5060>'], ['Content-Type', 'application/sdp'],
  ], answerSdp);
  const ack = sip('ACK sip:bob@192.168.1.224 SIP/2.0', [...common, ['CSeq', '1 ACK']]);
  const bye = sip('BYE sip:bob@192.168.1.224 SIP/2.0', [...common, ['CSeq', '2 BYE']]);
  const byeAnswer = sip('SIP/2.0 200 OK', [...common, ['CSeq', '2 BYE']]);
  const split = invite.indexOf('\r\n\r\n') + 12;
  const secondHalf = invite.subarray(split);
  const packets = [
    tcpFrame({ timestamp: baseTime - 2, sourceAddress: client, sourcePort: 5070, destinationAddress: server, destinationPort: 5060, sequenceNumber: 999, flags: 0x02, payload: '' }),
    tcpFrame({ timestamp: baseTime - 1, sourceAddress: server, sourcePort: 5060, destinationAddress: client, destinationPort: 5070, sequenceNumber: 4999, acknowledgementNumber: 1000, flags: 0x12, payload: '' }),
    // The second half is captured before the first; one identical retransmission is also included.
    tcpFrame({ timestamp: baseTime, sourceAddress: client, sourcePort: 5070, destinationAddress: server, destinationPort: 5060, sequenceNumber: 1000 + split, acknowledgementNumber: 5000, payload: secondHalf }),
    tcpFrame({ timestamp: baseTime + 1, sourceAddress: client, sourcePort: 5070, destinationAddress: server, destinationPort: 5060, sequenceNumber: 1000, acknowledgementNumber: 5000, payload: invite.subarray(0, split) }),
    tcpFrame({ timestamp: baseTime + 2, sourceAddress: client, sourcePort: 5070, destinationAddress: server, destinationPort: 5060, sequenceNumber: 1000 + split, acknowledgementNumber: 5000, payload: secondHalf }),
    tcpFrame({ timestamp: baseTime + 3, sourceAddress: server, sourcePort: 5060, destinationAddress: client, destinationPort: 5070, sequenceNumber: 5000, acknowledgementNumber: 1000 + invite.length, payload: answer }),
    // Two complete SIP messages share one TCP segment.
    tcpFrame({ timestamp: baseTime + 4, sourceAddress: client, sourcePort: 5070, destinationAddress: server, destinationPort: 5060, sequenceNumber: 1000 + invite.length, acknowledgementNumber: 5000 + answer.length, payload: Buffer.concat([ack, bye]) }),
    tcpFrame({ timestamp: baseTime + 5, sourceAddress: server, sourcePort: 5060, destinationAddress: client, destinationPort: 5070, sequenceNumber: 5000 + answer.length, acknowledgementNumber: 1000 + invite.length + ack.length + bye.length, payload: byeAnswer }),
  ];
  return packets.sort((left, right) => left.timestamp - right.timestamp);
}

export function tcpNegativePackets(): FixturePacket[] {
  const incomplete = sip('INVITE sip:bob@example.com SIP/2.0', [
    ['Call-ID', 'tcp-incomplete'], ['From', '<sip:alice@example.com>'], ['To', '<sip:bob@example.com>'],
    ['CSeq', '1 INVITE'], ['Content-Type', 'application/sdp'],
  ], inviteSdp);
  const gapped = sip('OPTIONS sip:bob@example.com SIP/2.0', [
    ['Call-ID', 'tcp-gap'], ['From', '<sip:alice@example.com>'], ['To', '<sip:bob@example.com>'], ['CSeq', '1 OPTIONS'],
  ]);
  const noLength = Buffer.from('OPTIONS sip:bob@example.com SIP/2.0\r\nCall-ID: tcp-no-length\r\nContent-Length: not-a-number\r\n\r\n');
  const conflict = sip('OPTIONS sip:bob@example.com SIP/2.0', [
    ['Call-ID', 'tcp-conflict'], ['From', '<sip:alice@example.com>'], ['To', '<sip:bob@example.com>'], ['CSeq', '1 OPTIONS'],
  ]).subarray(0, 40);
  const conflictingCopy = Buffer.from(conflict);
  conflictingCopy[20] ^= 0x01;
  return [
    tcpFrame({ timestamp: baseTime, sourceAddress: client, sourcePort: 5070, destinationAddress: server, destinationPort: 5060, sequenceNumber: 7000, payload: incomplete.subarray(0, incomplete.length - 10) }),
    tcpFrame({ timestamp: baseTime + 1, sourceAddress: client, sourcePort: 5072, destinationAddress: server, destinationPort: 5060, sequenceNumber: 8000, payload: gapped.subarray(0, 30) }),
    tcpFrame({ timestamp: baseTime + 2, sourceAddress: client, sourcePort: 5072, destinationAddress: server, destinationPort: 5060, sequenceNumber: 8035, payload: gapped.subarray(30) }),
    tcpFrame({ timestamp: baseTime + 3, sourceAddress: client, sourcePort: 5074, destinationAddress: server, destinationPort: 5060, sequenceNumber: 9000, payload: noLength }),
    tcpFrame({ timestamp: baseTime + 4, sourceAddress: client, sourcePort: 5076, destinationAddress: server, destinationPort: 5060, sequenceNumber: 10_000, payload: conflict }),
    tcpFrame({ timestamp: baseTime + 5, sourceAddress: client, sourcePort: 5076, destinationAddress: server, destinationPort: 5060, sequenceNumber: 10_000, payload: conflictingCopy }),
    tcpFrame({ timestamp: baseTime + 6, sourceAddress: client, sourcePort: 9000, destinationAddress: server, destinationPort: 9001, sequenceNumber: 1, payload: 'ordinary TCP, not SIP' }),
  ];
}

export interface PcapOptions {
  littleEndian?: boolean;
  nanoseconds?: boolean;
}

export function pcap(packets: FixturePacket[], options: PcapOptions = {}): Buffer {
  const little = options.littleEndian ?? true;
  const nano = options.nanoseconds ?? false;
  const header = Buffer.alloc(24);
  header.writeUInt32LE(nano ? 0xa1b23c4d : 0xa1b2c3d4, 0);
  if (!little) {
    header.writeUInt32BE(nano ? 0xa1b23c4d : 0xa1b2c3d4, 0);
  }
  const write16 = (target: Buffer, value: number, offset: number) => little ? target.writeUInt16LE(value, offset) : target.writeUInt16BE(value, offset);
  const write32 = (target: Buffer, value: number, offset: number) => little ? target.writeUInt32LE(value, offset) : target.writeUInt32BE(value, offset);
  write16(header, 2, 4);
  write16(header, 4, 6);
  write32(header, 65_535, 16);
  write32(header, 1, 20);
  const records = packets.map((packet) => {
    const record = Buffer.alloc(16);
    const seconds = Math.floor(packet.timestamp / 1000);
    const fraction = Math.round((packet.timestamp - seconds * 1000) * (nano ? 1_000_000 : 1000));
    write32(record, seconds, 0);
    write32(record, fraction, 4);
    write32(record, packet.frame.length, 8);
    write32(record, packet.frame.length, 12);
    return Buffer.concat([record, packet.frame]);
  });
  return Buffer.concat([header, ...records]);
}

export interface PcapngOptions {
  littleEndian?: boolean;
  resolution?: number;
}

export function pcapng(packets: FixturePacket[], options: PcapngOptions = {}): Buffer {
  const little = options.littleEndian ?? true;
  const resolution = options.resolution ?? 6;
  const write16 = (target: Buffer, value: number, offset: number) => little ? target.writeUInt16LE(value, offset) : target.writeUInt16BE(value, offset);
  const write32 = (target: Buffer, value: number, offset: number) => little ? target.writeUInt32LE(value >>> 0, offset) : target.writeUInt32BE(value >>> 0, offset);
  const block = (type: number, content: Buffer): Buffer => {
    const padding = Buffer.alloc((4 - content.length % 4) % 4);
    const body = Buffer.concat([content, padding]);
    const result = Buffer.alloc(body.length + 12);
    write32(result, type, 0);
    write32(result, result.length, 4);
    body.copy(result, 8);
    write32(result, result.length, result.length - 4);
    return result;
  };
  const sectionBody = Buffer.alloc(16);
  write32(sectionBody, 0x1a2b3c4d, 0);
  write16(sectionBody, 1, 4);
  write16(sectionBody, 0, 6);
  sectionBody.fill(0xff, 8, 16);
  const interfaceBody = Buffer.alloc(20);
  write16(interfaceBody, 1, 0);
  write32(interfaceBody, 65_535, 4);
  write16(interfaceBody, 9, 8);
  write16(interfaceBody, 1, 10);
  interfaceBody[12] = resolution;
  const packetBlocks = packets.map((packet) => {
    const body = Buffer.alloc(20);
    const milliseconds = Math.floor(packet.timestamp);
    const seconds = Math.floor(milliseconds / 1000);
    const rawTimestamp = BigInt(seconds) * 10n ** BigInt(resolution)
      + BigInt(milliseconds - seconds * 1000) * 10n ** BigInt(resolution - 3);
    write32(body, 0, 0);
    write32(body, Number(rawTimestamp >> 32n), 4);
    write32(body, Number(rawTimestamp & 0xffffffffn), 8);
    write32(body, packet.frame.length, 12);
    write32(body, packet.frame.length, 16);
    return block(6, Buffer.concat([body, packet.frame]));
  });
  return Buffer.concat([block(0x0a0d0d0a, sectionBody), block(1, interfaceBody), ...packetBlocks]);
}

export function truncatedRecordPcap(): Buffer {
  const complete = pcap([]);
  const record = Buffer.alloc(16);
  record.writeUInt32LE(100, 8);
  record.writeUInt32LE(100, 12);
  return Buffer.concat([complete, record, Buffer.alloc(5)]);
}
