import { compareProtocolEvents, fiveTupleKey } from '../analyzers/types';
import type {
  DecodeStatus,
  EvidenceRef,
  H323SignallingEvent,
  JsonValue,
  PacketReference,
  ProtocolEventOrder,
} from '../analyzers/types';
import type { DiagnosticCollector } from './diagnostics';
import { decodePerMessage, isPerOctets, perOctetsToBytes } from './per';
import type { PerChoice, PerValue } from './per';
import { decodeQ931 } from './q931';
import { isH225Candidate, extractTpktFrames } from './tpkt';
import type { TpktFrame } from './tpkt';
import { packetTimestamp } from './types';
import type { ReassembledTcpStream } from './tcp-reassembly';
import type { UdpDatagram } from './types';

const MAX_H323_EVENTS = 100_000;
const RAS_PORTS = new Set([1718, 1719]);

interface H323Extraction {
  events: H323SignallingEvent[];
  complete: boolean;
}

function object(value: PerValue | undefined): Record<string, PerValue> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isPerOctets(value)
    ? value as Record<string, PerValue> : null;
}

function choice(value: PerValue | undefined): PerChoice | null {
  return Array.isArray(value) && value.length === 2 && (typeof value[0] === 'string' || value[0] === null)
    ? value as PerChoice : null;
}

function json(value: PerValue): JsonValue {
  if (Array.isArray(value)) return value.map(json);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, json(item)]));
  }
  return value;
}

function datagramReference(datagram: UdpDatagram): PacketReference {
  return {
    sourceId: datagram.sourceId,
    packetIndex: datagram.packetIndex,
    byteOffset: datagram.byteOffset,
    timestamp: packetTimestamp(datagram.timestamp),
  };
}

function order(timestamp: number, sourceOrder: number, packetIndex: number, byteOffset: number, streamOffset = 0, nestedIndex = 0): ProtocolEventOrder {
  return { timestamp, sourceOrder, packetIndex, byteOffset, streamOffset, nestedIndex };
}

function ip(bytes: Uint8Array): string {
  if (bytes.length === 4) return Array.from(bytes).join('.');
  if (bytes.length === 16) {
    const words: number[] = [];
    for (let index = 0; index < 16; index += 2) words.push((bytes[index] << 8) | bytes[index + 1]);
    return words.map((word) => word.toString(16)).join(':');
  }
  return '';
}

export function h323TransportAddress(value: PerValue | undefined): string | null {
  const selected = choice(value);
  if (!selected) return null;
  const [kind, bodyValue] = selected;
  if (kind === 'unicastAddress' || kind === 'multicastAddress') return h323TransportAddress(bodyValue);
  const body = object(bodyValue);
  if (!body) return null;
  if ((kind === 'ipAddress' || kind === 'ip6Address' || kind === 'ipSourceRoute') && isPerOctets(body.ip) && typeof body.port === 'number') {
    const address = ip(perOctetsToBytes(body.ip));
    return address ? `${address}:${body.port}` : null;
  }
  if (kind === 'iPAddress' && isPerOctets(body.network) && typeof body.tsapIdentifier === 'number') {
    const address = ip(perOctetsToBytes(body.network));
    return address ? `${address}:${body.tsapIdentifier}` : null;
  }
  return null;
}

function aliasText(value: PerValue): string | null {
  const selected = choice(value);
  if (!selected) return null;
  const [kind, body] = selected;
  if (kind === 'transportID') return h323TransportAddress(body);
  return typeof body === 'string' ? `${kind}:${body}` : null;
}

function choiceName(value: PerValue | undefined): string | null {
  return choice(value)?.[0] ?? null;
}

function guid(value: PerValue | undefined): string | null {
  const body = object(value);
  if (body && isPerOctets(body.guid)) return `0x${body.guid.$octets.toUpperCase()}`;
  return isPerOctets(value) ? `0x${value.$octets.toUpperCase()}` : null;
}

function aliases(value: PerValue | undefined): string[] {
  return Array.isArray(value) ? value.map(aliasText).filter((item): item is string => item !== null) : [];
}

function channelMatches(stream: ReassembledTcpStream, channels: Set<string>): boolean {
  const tuple = stream.fiveTuple;
  return channels.has(`${tuple.sourceAddress}:${tuple.sourcePort}`) || channels.has(`${tuple.destinationAddress}:${tuple.destinationPort}`);
}

function h245Correlation(value: PerValue): Record<string, JsonValue> {
  const hints: Record<string, JsonValue> = {};
  const outer = choice(value);
  const inner = choice(outer?.[1]);
  const body = object(inner?.[1]);
  if (body) {
    for (const key of ['forwardLogicalChannelNumber', 'reverseLogicalChannelNumber'] as const) {
      if (typeof body[key] === 'number') hints[key] = body[key];
    }
    const forward = object(body.forwardLogicalChannelParameters);
    const reverse = object(body.reverseLogicalChannelParameters);
    const data = choice(forward?.dataType ?? reverse?.dataType);
    if (data?.[0]) {
      hints.mediaKind = data[0] === 'audioData' ? 'audio' : data[0] === 'videoData' ? 'video' : data[0] === 'data' ? 'data' : 'unknown';
      const codec = choice(data[1]);
      hints.codec = codec?.[0] ?? data[0];
    }
    const multiplex = choice(forward?.multiplexParameters ?? reverse?.multiplexParameters);
    const channel = multiplex?.[0] === 'h2250LogicalChannelParameters' ? object(multiplex[1]) : undefined;
    const forwardAck = choice(body.forwardMultiplexAckParameters);
    const ack = forwardAck?.[0] === 'h2250LogicalChannelAckParameters' ? object(forwardAck[1]) : undefined;
    for (const parameters of [channel, ack]) {
      if (!parameters) continue;
      if (typeof parameters.sessionID === 'number') hints.sessionId = parameters.sessionID;
      if (typeof parameters.dynamicRTPPayloadType === 'number') hints.dynamicRTPPayloadType = parameters.dynamicRTPPayloadType;
      for (const key of ['mediaChannel', 'mediaControlChannel'] as const) {
        const address = h323TransportAddress(parameters[key]);
        if (address) hints[key] = address;
      }
    }
    const rejectReason = choiceName(body.reason);
    if (rejectReason) hints.reason = rejectReason;
  }
  const logicalChannels = new Set<number>();
  const mediaChannels = new Set<string>();
  const visited = new Set<PerValue>();
  function visit(current: PerValue, depth: number): void {
    if (depth > 32 || visited.has(current)) return;
    if (typeof current === 'object' && current !== null) visited.add(current);
    const selected = choice(current);
    if (selected) {
      const address = h323TransportAddress(current);
      if (address) mediaChannels.add(address);
      else visit(selected[1], depth + 1);
      return;
    }
    if (Array.isArray(current)) { for (const item of current) visit(item, depth + 1); return; }
    const record = object(current);
    if (!record) return;
    for (const [key, item] of Object.entries(record)) {
      if ((key === 'forwardLogicalChannelNumber' || key === 'reverseLogicalChannelNumber' || key === 'sequenceNumber' || key === 'terminalType' || key === 'statusDeterminationNumber') && typeof item === 'number') {
        if (key === 'sequenceNumber' || key === 'terminalType' || key === 'statusDeterminationNumber') hints[key] = item;
        else logicalChannels.add(item);
      }
      if (key === 'protocolIdentifier' && typeof item === 'string') hints.protocolIdentifier = item;
      if ((key === 'mediaChannel' || key === 'mediaControlChannel' || key === 'h245Address') && !hints[key]) {
        const address = h323TransportAddress(item);
        if (address) hints[key] = address;
      }
      visit(item, depth + 1);
    }
  }
  visit(value, 0);
  if (logicalChannels.size > 0) hints.logicalChannelNumbers = Array.from(logicalChannels).sort((left, right) => left - right);
  if (mediaChannels.size > 0) hints.observedChannelAddresses = Array.from(mediaChannels).sort();
  return hints;
}

function h245MessageType(value: PerValue): { name: string; body: PerValue; status: DecodeStatus } {
  const outer = choice(value);
  if (!outer || !outer[0]) return { name: 'unknownChoice', body: value, status: 'unsupported' };
  const inner = choice(outer[1]);
  if (!inner || !inner[0]) return { name: `${outer[0]}.unknownChoice`, body: outer[1], status: 'unsupported' };
  return { name: `${outer[0]}.${inner[0]}`, body: inner[1], status: 'decoded' };
}

function makeH245Event(
  frame: TpktFrame,
  value: PerValue,
  id: string,
  evidence: EvidenceRef,
  nestedIndex = 0,
  parentEventId?: string,
): H323SignallingEvent {
  const decoded = h245MessageType(value);
  const hints = h245Correlation(value);
  if (parentEventId) hints.parentEventId = parentEventId;
  const channel = hints.logicalChannelNumbers as number[] | undefined;
  return {
    id,
    layer: 'h245',
    protocol: 'H.245',
    messageType: decoded.name,
    timestamp: packetTimestamp(frame.timestamp),
    transport: frame.transport,
    summary: `${decoded.name}${channel?.length ? ` · LC ${channel.join(', ')}` : ''}`,
    decodeStatus: decoded.status,
    evidence,
    attributes: { message: json(value), carrier: evidence.encapsulation },
    correlationHints: hints,
    order: order(frame.timestamp, frame.sourceOrder, frame.packetIndex, frame.byteOffset, frame.streamOffset, nestedIndex),
  };
}

export function extractH323Events(
  datagrams: UdpDatagram[],
  streams: ReassembledTcpStream[],
  diagnostics: DiagnosticCollector,
): H323Extraction {
  const events: H323SignallingEvent[] = [];
  const h245Channels = new Set<string>();
  const tunneled: Array<{ frame: TpktFrame; bytes: Uint8Array; index: number; parentId: string }> = [];
  let complete = true;
  let limitDiagnosed = false;
  const push = (event: H323SignallingEvent): void => {
    if (events.length < MAX_H323_EVENTS) { events.push(event); return; }
    complete = false;
    if (!limitDiagnosed) {
      const reference = event.evidence.packetReferences[0];
      diagnostics.warning(reference.sourceId, 'h323.eventsTooLarge', `H.323 event output reached the ${MAX_H323_EVENTS}-event safety limit; later events were omitted.`, reference.packetIndex, reference.byteOffset);
      limitDiagnosed = true;
    }
  };

  for (const datagram of datagrams) {
    const commonPort = RAS_PORTS.has(datagram.fiveTuple.sourcePort) || RAS_PORTS.has(datagram.fiveTuple.destinationPort);
    const payload = datagram.payload;
    const rootCandidate = payload.length >= 2 && (payload[0] & 0x80) === 0 && ((payload[0] >> 1) & 0x1f) < 26;
    if (!commonPort && !rootCandidate) continue;
    let value: PerValue;
    try { value = decodePerMessage('H323-MESSAGES', 'RasMessage', payload); }
    catch (error) {
      if (commonPort) diagnostics.warning(datagram.sourceId, 'h323.ras.invalid', error instanceof Error ? error.message : 'Invalid RAS PER message.', datagram.packetIndex, datagram.byteOffset);
      continue;
    }
    const selected = choice(value);
    if (!selected) continue;
    const [kind, bodyValue] = selected;
    const body = object(bodyValue);
    const reference = datagramReference(datagram);
    const hints: Record<string, JsonValue> = {};
    if (body) {
      for (const key of ['requestSeqNum', 'protocolIdentifier', 'endpointIdentifier', 'gatekeeperIdentifier', 'callReferenceValue', 'bandWidth', 'keepAlive', 'timeToLive'] as const) {
        const item = body[key];
        if (typeof item === 'number' || typeof item === 'string' || typeof item === 'boolean') hints[key] = item;
      }
      for (const key of ['rasAddress', 'callSignalingAddress', 'destCallSignalAddress', 'srcCallSignalAddress'] as const) {
        const address = h323TransportAddress(body[key]);
        if (address) hints[key] = address;
      }
      for (const key of ['endpointAlias', 'terminalAlias', 'destinationInfo', 'srcInfo'] as const) {
        const values = aliases(body[key]);
        if (values.length > 0) hints[key] = values;
      }
      for (const key of ['rejectReason', 'reason', 'callType', 'callModel'] as const) {
        const name = choiceName(body[key]);
        if (name) hints[key] = name;
      }
      const callIdentifier = guid(body.callIdentifier);
      if (callIdentifier) hints.callIdentifier = callIdentifier;
      const conferenceIdentifier = guid(body.conferenceID);
      if (conferenceIdentifier) hints.conferenceID = conferenceIdentifier;
    }
    const messageType = kind ?? 'unknownChoice';
    const suffix = typeof hints.requestSeqNum === 'number' ? ` · Seq ${hints.requestSeqNum}` : '';
    push({
      id: `h323:ras:${datagram.sourceId}:${datagram.packetIndex}:${datagram.byteOffset}`,
      layer: 'ras',
      protocol: 'H.225.0 RAS',
      messageType,
      timestamp: reference.timestamp,
      transport: datagram.fiveTuple,
      summary: `${messageType}${suffix}`,
      decodeStatus: kind ? 'decoded' : 'unsupported',
      evidence: { packetReferences: [reference], encapsulation: 'udp' },
      attributes: { message: json(value) },
      correlationHints: hints,
      order: order(datagram.timestamp, datagram.sourceOrder, datagram.packetIndex, datagram.byteOffset),
    });
  }

  const h225Frames = streams.filter(isH225Candidate).flatMap((stream) => extractTpktFrames(stream, diagnostics, 'h323.h225'));
  for (const frame of h225Frames) {
    const baseId = `h323:h225:${frame.sourceId}:${frame.packetIndex}:${frame.streamOffset}`;
    try {
      const decoded = decodeQ931(frame.payload);
      const user = object(decoded.userInformation);
      const pdu = object(user?.['h323-uu-pdu']);
      const bodyChoice = choice(pdu?.['h323-message-body']);
      const body = object(bodyChoice?.[1]);
      const hints: Record<string, JsonValue> = { callReferenceValue: decoded.callReferenceValue };
      if (bodyChoice?.[0]) hints.h323MessageBody = bodyChoice[0];
      if (decoded.cause !== undefined) hints.cause = decoded.cause;
      if (body) {
        for (const key of ['callIdentifier', 'conferenceID'] as const) {
          const identifier = guid(body[key]);
          if (identifier) hints[key] = identifier;
        }
        for (const key of ['sourceAddress', 'destinationAddress', 'connectedAddress'] as const) {
          const values = aliases(body[key]);
          if (values.length > 0) hints[key] = values;
        }
        for (const key of ['h245Address', 'destCallSignalAddress', 'sourceCallSignalAddress'] as const) {
          const address = h323TransportAddress(body[key]);
          if (address) {
            hints[key] = address;
            if (key === 'h245Address') h245Channels.add(address);
          }
        }
        const reason = choiceName(body.reason);
        if (reason) hints.reason = reason;
      }
      if (typeof pdu?.h245Tunnelling === 'boolean') hints.h245Tunneling = pdu.h245Tunnelling;
      let decodeStatus: DecodeStatus = decoded.messageType.startsWith('UNKNOWN-') ? 'partial' : 'decoded';
      const fastStart = body?.fastStart;
      if (Array.isArray(fastStart)) {
        const fastStartDetails: JsonValue[] = [];
        for (const item of fastStart) {
          if (!isPerOctets(item)) continue;
          try {
            const channel = decodePerMessage('MULTIMEDIA-SYSTEM-CONTROL', 'OpenLogicalChannel', perOctetsToBytes(item));
            fastStartDetails.push({ encoded: json(item), openLogicalChannel: json(channel) });
          } catch (error) {
            decodeStatus = 'partial';
            fastStartDetails.push({ encoded: json(item), decodeError: error instanceof Error ? error.message : 'Unsupported Fast Start channel.' });
          }
        }
        hints.fastStart = fastStartDetails;
      }
      const control = Array.isArray(pdu?.h245Control) ? pdu.h245Control : [];
      hints.h245ControlCount = control.length;
      control.forEach((item, index) => {
        if (isPerOctets(item)) tunneled.push({ frame, bytes: perOctetsToBytes(item), index, parentId: baseId });
      });
      const reference = frame.packetReferences[0];
      push({
        id: baseId,
        layer: 'h225',
        protocol: 'H.225.0',
        messageType: decoded.messageType,
        timestamp: packetTimestamp(frame.timestamp),
        transport: frame.transport,
        summary: `${decoded.messageType}${bodyChoice?.[0] ? ` · ${bodyChoice[0]}` : ''} · CRV ${decoded.callReferenceValue}`,
        decodeStatus,
        evidence: {
          packetReferences: frame.packetReferences,
          encapsulation: 'tpkt-tcp',
          streamKey: frame.streamKey,
          streamOffset: frame.streamOffset,
          streamLength: frame.streamLength,
        },
        attributes: {
          q931: {
            messageTypeCode: decoded.messageTypeCode,
            callReferenceValue: decoded.callReferenceValue,
            informationElements: decoded.informationElements,
          },
          h323: decoded.userInformation === undefined ? null : json(decoded.userInformation),
        },
        correlationHints: hints,
        order: order(frame.timestamp, frame.sourceOrder, frame.packetIndex, frame.byteOffset, frame.streamOffset, -1),
      });
      if (!reference) throw new Error('H.225 frame has no packet evidence.');
    } catch (error) {
      diagnostics.warning(frame.sourceId, 'h323.h225.invalid', error instanceof Error ? error.message : 'Invalid H.225 message.', frame.packetIndex, frame.byteOffset);
    }
  }

  for (const item of tunneled) {
    const evidence: EvidenceRef = {
      packetReferences: item.frame.packetReferences,
      encapsulation: 'h225-h245Control',
      streamKey: item.frame.streamKey,
      streamOffset: item.frame.streamOffset,
      streamLength: item.frame.streamLength,
      fieldPath: `h323-uu-pdu.h245Control[${item.index}]`,
      nestedIndex: item.index,
    };
    try {
      const value = decodePerMessage('MULTIMEDIA-SYSTEM-CONTROL', 'MultimediaSystemControlMessage', item.bytes);
      push(makeH245Event(item.frame, value, `${item.parentId}:h245Control:${item.index}`, evidence, item.index, item.parentId));
    } catch (error) {
      diagnostics.warning(item.frame.sourceId, 'h323.h245.tunnelInvalid', error instanceof Error ? error.message : 'Invalid tunnelled H.245 PDU.', item.frame.packetIndex, item.frame.byteOffset);
    }
  }

  for (const stream of streams) {
    if (!channelMatches(stream, h245Channels)) continue;
    const addresses = [`${stream.fiveTuple.sourceAddress}:${stream.fiveTuple.sourcePort}`, `${stream.fiveTuple.destinationAddress}:${stream.fiveTuple.destinationPort}`];
    const parents = Array.from(new Set(events.filter((event) => event.layer === 'h225' && addresses.includes(String(event.correlationHints.h245Address))).map((event) => event.id)));
    const parentEventId = parents.length === 1 ? parents[0] : undefined;
    for (const frame of extractTpktFrames(stream, diagnostics, 'h323.h245')) {
      const evidence: EvidenceRef = {
        packetReferences: frame.packetReferences,
        encapsulation: 'tpkt-tcp',
        streamKey: frame.streamKey,
        streamOffset: frame.streamOffset,
        streamLength: frame.streamLength,
      };
      try {
        const value = decodePerMessage('MULTIMEDIA-SYSTEM-CONTROL', 'MultimediaSystemControlMessage', frame.payload);
        push(makeH245Event(frame, value, `h323:h245:${frame.sourceId}:${frame.packetIndex}:${frame.streamOffset}`, evidence, 0, parentEventId));
      } catch (error) {
        diagnostics.warning(frame.sourceId, 'h323.h245.invalid', error instanceof Error ? error.message : 'Invalid H.245 PER message.', frame.packetIndex, frame.byteOffset);
      }
    }
  }

  events.sort(compareProtocolEvents);
  return { events, complete };
}

export function h323StreamIdentity(stream: ReassembledTcpStream): string {
  return fiveTupleKey(stream.fiveTuple);
}
