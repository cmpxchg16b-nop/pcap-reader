import { Buffer } from 'node:buffer';
import data from './media-fixture-data.json';
import { baseTime, client, rtp, server, udpFrame } from './fixture-builder';
import type { FixturePacket } from './fixture-builder';

export const videoSsrc = 0x51a7c001;
export const audioSsrc = 0x51a7a008;
export const pcmuSsrc = 0x51a7a000;
export const opusSsrc = 0x51a7a111;
export const videoFlow = { sourceAddress: client, sourcePort: 41000, destinationAddress: server, destinationPort: 42000 };
export const audioFlow = { sourceAddress: client, sourcePort: 41002, destinationAddress: server, destinationPort: 42002 };
export const opusFlow = { sourceAddress: client, sourcePort: 41004, destinationAddress: server, destinationPort: 42004 };
export const pcmuFlow = { sourceAddress: client, sourcePort: 41006, destinationAddress: server, destinationPort: 42006 };
const nal = (value: string) => Buffer.from(value, 'base64');
const audio = (codec: 'pcma' | 'pcmu') => Buffer.from(data[codec], 'base64');

function stapA(nals: Buffer<ArrayBuffer>[]): Buffer<ArrayBuffer> {
  const parts = [Buffer.from([0x78])];
  for (const item of nals) {
    const length = Buffer.alloc(2);
    length.writeUInt16BE(item.length);
    parts.push(length, item);
  }
  return Buffer.concat(parts);
}
function packetizeNal(item: Buffer<ArrayBuffer>, maximum = 1100): Buffer<ArrayBuffer>[] {
  if (item.length <= maximum) return [item];
  const type = item[0] & 0x1f;
  const indicator = (item[0] & 0xe0) | 28;
  const result: Buffer<ArrayBuffer>[] = [];
  let offset = 1;
  while (offset < item.length) {
    const end = Math.min(item.length, offset + maximum - 2);
    const start = offset === 1;
    const last = end === item.length;
    const header = (start ? 0x80 : 0) | (last ? 0x40 : 0) | type;
    result.push(Buffer.concat([Buffer.from([indicator, header]), item.subarray(offset, end)]));
    offset = end;
  }
  return result;
}
function videoAccessUnits(): Buffer<ArrayBuffer>[][] {
  const units: Buffer<ArrayBuffer>[][] = [];
  let current: Buffer<ArrayBuffer>[] = [];
  for (const encoded of data.h264Nals) {
    const item = nal(encoded);
    const vcl = [1, 2, 3, 4, 5].includes(item[0] & 0x1f);
    if (vcl && current.some((part) => [1, 2, 3, 4, 5].includes(part[0] & 0x1f))) {
      units.push(current);
      current = [];
    }
    current.push(item);
  }
  if (current.length) units.push(current);
  return units.map((unit, index) => {
    if (index !== 0) return unit.flatMap((item) => packetizeNal(item));
    const spsPps = unit.filter((item) => [7, 8].includes(item[0] & 0x1f));
    const rest = unit.filter((item) => ![7, 8].includes(item[0] & 0x1f));
    return [stapA(spsPps), ...rest.flatMap((item) => packetizeNal(item))];
  });
}

export function h264PcmaPackets(): FixturePacket[] {
  const packets: FixturePacket[] = [];
  let videoSequence = 65530;
  videoAccessUnits().forEach((unit, frame) => {
    unit.forEach((payload, index) => {
      packets.push(udpFrame({
        timestamp: baseTime + frame * 200 + index * 0.2,
        ...videoFlow,
        payload: rtp({ sequence: videoSequence++, timestamp: 90000 + frame * 18000, ssrc: videoSsrc, payloadType: 111, marker: index === unit.length - 1, payload }),
      }));
    });
  });
  const source = audio('pcma');
  for (let index = 0; index < source.length / 160; index += 1) {
    packets.push(udpFrame({ timestamp: baseTime + index * 20, ...audioFlow, payload: rtp({ sequence: index, timestamp: index * 160, ssrc: audioSsrc, payloadType: 8, payload: source.subarray(index * 160, index * 160 + 160) }) }));
  }
  return packets.sort((left, right) => left.timestamp - right.timestamp);
}

export function pcmuPackets(): FixturePacket[] {
  const source = audio('pcmu');
  return Array.from({ length: source.length / 160 }, (_, index) => udpFrame({ timestamp: baseTime + index * 20, ...pcmuFlow, payload: rtp({ sequence: index, timestamp: index * 160, ssrc: pcmuSsrc, payloadType: 0, payload: source.subarray(index * 160, index * 160 + 160) }) }));
}

function dtmf(event: number, duration: number, end: boolean): Buffer {
  return Buffer.from([event, (end ? 0x80 : 0) | 10, duration >> 8, duration & 0xff]);
}
export function telephoneEventPackets(onlyEvents = false): FixturePacket[] {
  const packets: FixturePacket[] = [];
  const source = audio('pcma');
  let sequence = 100;
  let capture = baseTime;
  const audioPackets = onlyEvents ? 0 : 20;
  for (let index = 0; index < audioPackets; index += 1) {
    packets.push(udpFrame({ timestamp: capture, ...audioFlow, payload: rtp({ sequence: sequence++, timestamp: index * 160, ssrc: audioSsrc, payloadType: 8, payload: source.subarray(index * 160, index * 160 + 160) }) }));
    capture += 20;
  }
  for (const [index, end] of [0, 1, 2].entries()) {
    packets.push(udpFrame({ timestamp: capture + index * 20, ...audioFlow, payload: rtp({ sequence: sequence++, timestamp: 3200, ssrc: audioSsrc, payloadType: 101, payload: dtmf(5, (index + 1) * 160, end === 2) }) }));
  }
  if (!onlyEvents) {
    for (let index = 20; index < 30; index += 1) {
      const payload = source.subarray(index * 160, index * 160 + 160);
      const packet = udpFrame({ timestamp: capture + 60 + (index - 20) * 20, ...audioFlow, payload: rtp({ sequence: sequence++, timestamp: index * 160, ssrc: audioSsrc, payloadType: 8, payload }) });
      packets.push(packet);
      if (index === 21) packets.push(udpFrame({ timestamp: packet.timestamp + 1, ...audioFlow, payload: rtp({ sequence: sequence - 1, timestamp: index * 160, ssrc: audioSsrc, payloadType: 8, payload }) }));
    }
  }
  return packets.sort((left, right) => left.timestamp - right.timestamp);
}

export function opusPackets(): FixturePacket[] {
  return data.opusPackets.map((payload, index) => udpFrame({ timestamp: baseTime + index * 20, ...opusFlow, payload: rtp({ sequence: index, timestamp: index * 960, ssrc: opusSsrc, payloadType: 111, payload: nal(payload) }) }));
}

export function mediaFixturePackets(name: string): FixturePacket[] {
  if (name === 'rtp-remux-h264-pcma.pcap' || name === 'rtp-remux-h264-pcma.pcapng') return h264PcmaPackets();
  if (name === 'rtp-remux-pcmu.pcap') return pcmuPackets();
  if (name === 'rtp-telephone-event.pcap') return telephoneEventPackets();
  if (name === 'rtp-telephone-event-only.pcap') return telephoneEventPackets(true);
  if (name === 'rtp-opus.pcap') return opusPackets();
  throw new Error(`Unknown media fixture ${name}.`);
}
