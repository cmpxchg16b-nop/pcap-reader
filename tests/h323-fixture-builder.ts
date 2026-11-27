import { Buffer } from 'node:buffer';
import data from './h323-fixture-data.json';
import { baseTime, client, pcap, rtp, server, tcpFrame, udpFrame } from './fixture-builder';
import type { FixturePacket } from './fixture-builder';

function hex(value: string): Buffer { return Buffer.from(value, 'hex'); }

export function tpkt(payload: Uint8Array): Buffer {
  const body = Buffer.from(payload);
  const header = Buffer.alloc(4);
  header[0] = 3;
  header.writeUInt16BE(body.length + 4, 2);
  return Buffer.concat([header, body]);
}

export function q931(messageType: number, callReference: number, userInformation?: Uint8Array, includeCause = false): Buffer {
  const parts = [Buffer.from([0x08, 0x02, callReference >> 8, callReference & 0xff, messageType])];
  if (includeCause) parts.push(Buffer.from([0x08, 0x02, 0x82, 0x90]));
  if (userInformation) {
    const per = Buffer.from(userInformation);
    if (per.length + 1 > 0xffff) throw new Error('H.323 User-User information is too large.');
    const header = Buffer.alloc(4);
    header[0] = 0x7e;
    header.writeUInt16BE(per.length + 1, 1);
    header[3] = 0x05;
    parts.push(header, per);
  }
  return Buffer.concat(parts);
}

function udpRas(timestamp: number, source: string, destination: string, payload: string): FixturePacket {
  return udpFrame({ timestamp, sourceAddress: source, sourcePort: 1719, destinationAddress: destination, destinationPort: 1719, payload: hex(payload) });
}

export function h323RasPackets(): FixturePacket[] {
  const names = Object.keys(data.ras) as Array<keyof typeof data.ras>;
  const requests = new Set(['grq', 'rrq', 'arq', 'urq']);
  return names.map((name, index) => {
    const request = requests.has(name);
    return udpRas(
      baseTime + index * 10,
      request ? client : server,
      request ? server : client,
      data.ras[name],
    );
  });
}

interface TcpBuilder {
  packets: FixturePacket[];
  timestamp: number;
  sequences: Map<string, number>;
}

function tcpKey(source: string, sourcePort: number, destination: string, destinationPort: number): string {
  return `${source}:${sourcePort}-${destination}:${destinationPort}`;
}

function addTcp(builder: TcpBuilder, source: string, sourcePort: number, destination: string, destinationPort: number, payload: Uint8Array): void {
  const key = tcpKey(source, sourcePort, destination, destinationPort);
  const sequence = builder.sequences.get(key) ?? 1000;
  builder.packets.push(tcpFrame({
    timestamp: builder.timestamp,
    sourceAddress: source,
    sourcePort,
    destinationAddress: destination,
    destinationPort,
    sequenceNumber: sequence,
    payload,
  }));
  builder.sequences.set(key, sequence + payload.length);
  builder.timestamp += 2;
}

function addH225(builder: TcpBuilder, source: string, destination: string, messageType: number, userInfo?: Uint8Array, includeCause = false): void {
  const sourcePort = source === client ? 4000 : 1720;
  const destinationPort = source === client ? 1720 : 4000;
  addTcp(builder, source, sourcePort, destination, destinationPort, tpkt(q931(messageType, 0x4cc2, userInfo, includeCause)));
}

function mediaPackets(start: number): FixturePacket[] {
  const packets: FixturePacket[] = [];
  for (const [direction, source, destination, sourcePort, destinationPort, ssrc] of [
    ['up', client, server, 4000, 6000, 0x31a9c240],
    ['down', server, client, 6000, 4000, 0x78b21d0f],
  ] as const) {
    for (let index = 0; index < 2; index += 1) {
      packets.push(udpFrame({
        timestamp: start + (direction === 'up' ? 0 : 4) + index * 20,
        sourceAddress: source,
        sourcePort,
        destinationAddress: destination,
        destinationPort,
        payload: rtp({ sequence: 1000 + index, timestamp: 8000 + index * 160, ssrc, payloadType: direction === 'up' ? 8 : 111, marker: index === 0 }),
      }));
    }
  }
  const sr = Buffer.alloc(28);
  sr[0] = 0x80;
  sr[1] = 200;
  sr.writeUInt16BE(6, 2);
  sr.writeUInt32BE(0x31a9c240, 4);
  sr.writeUInt32BE(1, 20);
  sr.writeUInt32BE(160, 24);
  const sdes = Buffer.alloc(20);
  sdes[0] = 0x81;
  sdes[1] = 202;
  sdes.writeUInt16BE(4, 2);
  sdes.writeUInt32BE(0x31a9c240, 4);
  sdes[8] = 1;
  sdes[9] = 7;
  sdes.write('fixture', 10, 'ascii');
  packets.push(udpFrame({ timestamp: start + 45, sourceAddress: client, sourcePort: 4001, destinationAddress: server, destinationPort: 6001, payload: Buffer.concat([sr, sdes]) }));
  return packets;
}

export function h323SlowStartPackets(payloads: { h225: typeof data.h225; h245: typeof data.h245 } = data): FixturePacket[] {
  const builder: TcpBuilder = { packets: [], timestamp: baseTime, sequences: new Map() };
  const setup = tpkt(q931(0x05, 0x4cc2, hex(payloads.h225.setup)));
  const first = Math.floor(setup.length / 3);
  const second = Math.floor(setup.length * 2 / 3);
  const parts = [setup.subarray(0, first), setup.subarray(first, second), setup.subarray(second)];
  // Capture the head, then the tail before the middle, plus one identical retransmission.
  builder.packets.push(
    tcpFrame({ timestamp: builder.timestamp, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 1720, sequenceNumber: 1000, payload: parts[0] }),
    tcpFrame({ timestamp: builder.timestamp + 1, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 1720, sequenceNumber: 1000 + second, payload: parts[2] }),
    tcpFrame({ timestamp: builder.timestamp + 2, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 1720, sequenceNumber: 1000 + first, payload: parts[1] }),
    tcpFrame({ timestamp: builder.timestamp + 3, sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 1720, sequenceNumber: 1000 + first, payload: parts[1] }),
  );
  builder.timestamp += 5;
  builder.sequences.set(tcpKey(client, 4000, server, 1720), 1000 + setup.length);
  // Two complete H.225 messages share one TCP segment on the response channel.
  const proceeding = tpkt(q931(0x02, 0x4cc2, hex(payloads.h225.callProceeding)));
  const alerting = tpkt(q931(0x01, 0x4cc2, hex(payloads.h225.alerting)));
  addTcp(builder, server, 1720, client, 4000, Buffer.concat([proceeding, alerting]));
  addH225(builder, server, client, 0x07, hex(payloads.h225.connect));
  addH225(builder, client, server, 0x45, undefined, true);
  addH225(builder, server, client, 0x4d, undefined, true);
  addH225(builder, client, server, 0x5a, hex(payloads.h225.releaseComplete));

  const h245Messages: Array<[string, string]> = [
    ['tcs', server], ['msd', client], ['tcsAck', client], ['msdAck', server],
    ['olc', client], ['olcAck', server], ['close', client], ['closeAck', server], ['endSession', server],
  ];
  for (const [name, source] of h245Messages) {
    const destination = source === client ? server : client;
    const sourcePort = source === client ? 5000 : 11000;
    const destinationPort = source === client ? 11000 : 5000;
    addTcp(builder, source, sourcePort, destination, destinationPort, tpkt(hex(payloads.h245[name as keyof typeof payloads.h245])));
  }
  return [...builder.packets, ...mediaPackets(baseTime + 100)].sort((left, right) => left.timestamp - right.timestamp);
}

/** Independent H.245 v15 bytes: TCS/Ack, audio/DTMF and generic H.264 OLC/Ack with matching RTP. */
export function h323GenericH264Packets(): FixturePacket[] {
  const builder: TcpBuilder = { packets: [], timestamp: baseTime, sequences: new Map() };
  addH225(builder, client, server, 0x05, hex(data.h225.setup));
  addH225(builder, server, client, 0x07, hex(data.h225.connect));
  const h245Messages: Array<[string, string]> = [
    ['capabilityTcs', server], ['capabilityTcsAck', client],
    ['olc', client], ['olcAck', server], ['h264Olc', client], ['h264OlcAck', server],
  ];
  for (const [name, source] of h245Messages) {
    const destination = source === client ? server : client;
    const sourcePort = source === client ? 5000 : 11000;
    const destinationPort = source === client ? 11000 : 5000;
    addTcp(builder, source, sourcePort, destination, destinationPort, tpkt(hex(data.h245[name as keyof typeof data.h245])));
  }
  for (let index = 0; index < 2; index += 1) {
    builder.packets.push(udpFrame({
      timestamp: baseTime + 100 + index * 20,
      sourceAddress: client, sourcePort: 4000, destinationAddress: server, destinationPort: 42001,
      payload: rtp({ sequence: 2000 + index, timestamp: 90_000 + index * 3000, ssrc: 0x31a9c240, payloadType: 111, marker: index === 0 }),
    }));
  }
  for (const [index, payloadType] of [8, 8, 101].entries()) {
    builder.packets.push(udpFrame({
      timestamp: baseTime + 104 + index * 20,
      sourceAddress: client, sourcePort: 4002, destinationAddress: server, destinationPort: 41053,
      payload: rtp({ sequence: 3000 + index, timestamp: 8_000 + index * 160, ssrc: 0x78b21d0f, payloadType }),
    }));
  }
  return builder.packets.sort((left, right) => left.timestamp - right.timestamp);
}

export function h323FastStartPackets(): FixturePacket[] {
  const builder: TcpBuilder = { packets: [], timestamp: baseTime, sequences: new Map() };
  addH225(builder, client, server, 0x05, hex(data.h225.fastStartSetup));
  addH225(builder, server, client, 0x07, hex(data.h225.fastStartConnect));
  return [...builder.packets, ...mediaPackets(baseTime + 20)].sort((left, right) => left.timestamp - right.timestamp);
}

export function h323TunnelingPackets(): FixturePacket[] {
  const builder: TcpBuilder = { packets: [], timestamp: baseTime, sequences: new Map() };
  addH225(builder, client, server, 0x05, hex(data.h225.tunnelingSetup));
  addH225(builder, server, client, 0x07, hex(data.h225.tunnelingConnect));
  return builder.packets;
}

export function h323NegativePackets(): FixturePacket[] {
  const invalidTpkt = Buffer.from([3, 1, 0xff, 0xff, 8, 2, 0, 1, 5]);
  const incompleteTpkt = Buffer.from([3, 0, 0xff, 0xff, 8, 2, 0, 1, 5]);
  const invalidPer = tpkt(q931(0x05, 1, Uint8Array.from([0xff, 0xff, 0xff, 0xff])));
  const invalidRtcp = Buffer.alloc(12);
  invalidRtcp[0] = 0x80;
  invalidRtcp[1] = 200;
  invalidRtcp.writeUInt16BE(20, 2);
  return [
    tcpFrame({ timestamp: baseTime, sourceAddress: client, sourcePort: 4100, destinationAddress: server, destinationPort: 1720, sequenceNumber: 100, payload: invalidTpkt }),
    tcpFrame({ timestamp: baseTime + 1, sourceAddress: client, sourcePort: 4102, destinationAddress: server, destinationPort: 1720, sequenceNumber: 200, payload: invalidPer }),
    tcpFrame({ timestamp: baseTime + 2, sourceAddress: client, sourcePort: 4104, destinationAddress: server, destinationPort: 1720, sequenceNumber: 300, payload: incompleteTpkt }),
    udpFrame({ timestamp: baseTime + 3, sourceAddress: client, sourcePort: 4001, destinationAddress: server, destinationPort: 6001, payload: invalidRtcp }),
    udpFrame({ timestamp: baseTime + 4, sourceAddress: client, sourcePort: 9000, destinationAddress: server, destinationPort: 9001, payload: 'ordinary UDP' }),
  ];
}

export const h323Pcap = pcap;
