import type { H323SignallingEvent, JsonValue } from './types';
import { normalizeSignallingCodec, staticPayloadTypeForSignallingCodec } from '../media/mapping';

export const H264_GENERIC_CAPABILITY_OID = '0.0.8.241.0.0.1';
/** ITU H.245 annexes and codec-specific recommendations; unknown identifiers remain opaque evidence. */
const GENERIC_CAPABILITY_CODECS: Record<string, string> = {
  [H264_GENERIC_CAPABILITY_OID]: 'H264',
  '0.0.7.7221.1.1.0': 'G7221',
  '0.0.8.245.1.1.0': 'AAC',
  '0.0.8.245.1.1.1': 'AMR',
  '0.0.8.245.1.1.5': 'AAC',
  '0.0.8.245.1.1.7': 'L16',
  '0.0.8.245.1.1.9': 'AMR',
  '0.0.8.245.1.1.10': 'AMR-WB',
  '0.0.8.245.1.1.11': 'ILBC',
  '0.0.8.245.1.1.13': 'CN',
};
const H264_PACKETIZATION_MODES: Record<string, number> = {
  '0.0.8.241.0.0.0.0': 0, // H.241 Annex A / single NAL unit mode
  '0.0.8.241.0.0.0.1': 1, // RFC 3984 non-interleaved mode
  '0.0.8.241.0.0.0.2': 2, // RFC 3984 interleaved mode
};

export type H323CapabilityMediaKind = 'audio' | 'video' | 'data' | 'telephone-event' | 'unknown';

export interface H323MediaCapabilityDescription {
  mediaKind: H323CapabilityMediaKind;
  codec: string;
  codecParameters: string[];
  capabilityIdentifier?: string;
  capabilityIdentifierKind?: string;
}

export interface H323CapabilityObservation extends H323MediaCapabilityDescription {
  capabilityTableEntryNumber: number;
  capabilityType: string;
  direction: 'receive' | 'transmit' | 'receiveAndTransmit' | 'unknown';
  declaredPayloadType?: number;
  audioTelephoneEvent?: string;
}

export interface H323CapabilityDescriptorObservation {
  capabilityDescriptorNumber: number;
  /** Each inner array is an AlternativeCapabilitySet: alternatives, not simultaneously selected codecs. */
  simultaneousCapabilities: number[][];
}

export interface H323RtpPacketizationCapability {
  descriptorType: string;
  descriptor: string;
  /** Dynamic PT is forbidden here during capability exchange; only static assignments are meaningful. */
  payloadType?: number;
}

export interface H323CapabilitySet {
  id: string;
  callId?: string;
  sequenceNumber: number;
  protocolIdentifier?: string;
  transport: H323SignallingEvent['transport'];
  direction: { sourceAddress: string; destinationAddress: string };
  capabilities: H323CapabilityObservation[];
  removedCapabilityTableEntryNumbers: number[];
  capabilityDescriptors: H323CapabilityDescriptorObservation[];
  rtpPacketizationCapabilities: H323RtpPacketizationCapability[];
  acknowledgement: 'pending' | 'acknowledged' | 'rejected';
  acknowledgementEvidenceRef?: string;
  acknowledgedAt?: number;
  rejectReason?: string;
  evidenceRefs: string[];
}

function object(value: JsonValue | undefined): Record<string, JsonValue> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, JsonValue> : undefined;
}
function choice(value: JsonValue | undefined): [string, JsonValue] | undefined {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' ? [value[0], value[1]] : undefined;
}
function number(value: JsonValue | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function text(value: JsonValue | undefined): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
function eventMessageBody(event: H323SignallingEvent): Record<string, JsonValue> | undefined {
  const outer = choice(event.attributes.message);
  const inner = choice(outer?.[1]);
  return object(inner?.[1]);
}
function unique(values: string[]): string[] { return Array.from(new Set(values)); }

function parameterValue(value: JsonValue | undefined): string {
  const selected = choice(value);
  if (!selected) return 'unknown';
  const body = selected[1];
  if (body === null) return selected[0];
  if (typeof body === 'number' || typeof body === 'string' || typeof body === 'boolean') return String(body);
  const octets = text(object(body)?.$octets);
  if (octets) return `0x${octets.toUpperCase()}`;
  return `${selected[0]}=${JSON.stringify(body)}`;
}

function h264Profile(value: number): string {
  const profiles: Array<[number, string]> = [
    [64, 'Baseline'], [32, 'Main'], [16, 'Extended'], [8, 'High'],
    [4, 'High10'], [2, 'High4:2:2'], [1, 'High4:4:4'],
  ];
  const names = profiles.filter(([bit]) => (value & bit) !== 0).map(([, name]) => name);
  return names.length > 0 ? `${names.join('|')} (${value})` : String(value);
}

function genericCapability(value: JsonValue | undefined, mediaKind: H323CapabilityMediaKind, fallback: string): H323MediaCapabilityDescription {
  const body = object(value);
  const identifierChoice = choice(body?.capabilityIdentifier);
  const identifierKind = identifierChoice?.[0];
  const identifier = text(identifierChoice?.[1]);
  const codec = identifierKind === 'standard' && identifier ? GENERIC_CAPABILITY_CODECS[identifier] ?? fallback : fallback;
  const codecParameters: string[] = [];
  if (number(body?.maxBitRate) !== undefined) codecParameters.push(`maxBitRate=${number(body?.maxBitRate)}`);
  const parameterNames: Record<number, string> = {
    3: 'customMaxMBPS', 4: 'customMaxFS', 5: 'customMaxDPB', 6: 'customMaxBRandCPB', 41: 'profile', 42: 'level',
  };
  for (const group of ['collapsing', 'nonCollapsing'] as const) {
    const parameters = Array.isArray(body?.[group]) ? body[group] as JsonValue[] : [];
    for (const item of parameters) {
      const parameter = object(item);
      const identifierValue = choice(parameter?.parameterIdentifier);
      const standardIdentifier = identifierValue?.[0] === 'standard' ? number(identifierValue[1]) : undefined;
      const rawValue = choice(parameter?.parameterValue);
      const numericValue = typeof rawValue?.[1] === 'number' ? rawValue[1] : undefined;
      const name = standardIdentifier === undefined
        ? `${group}.${identifierValue?.[0] ?? 'unknown'}`
        : parameterNames[standardIdentifier] ?? `standardParameter${standardIdentifier}`;
      let rendered = parameterValue(parameter?.parameterValue);
      if (codec === 'H264' && standardIdentifier === 41 && numericValue !== undefined) rendered = h264Profile(numericValue);
      codecParameters.push(`${name}=${rendered}`);
    }
  }
  const raw = text(object(body?.nonCollapsingRaw)?.$octets);
  if (raw) codecParameters.push(`nonCollapsingRaw=0x${raw.toUpperCase()}`);
  return {
    mediaKind, codec, codecParameters: unique(codecParameters),
    capabilityIdentifier: identifier,
    capabilityIdentifierKind: identifierKind,
  };
}

/** Resolves a VideoCapability/AudioCapability by its actual identifier, not by a generic CHOICE label. */
export function describeH245MediaCapability(value: JsonValue | undefined, mediaKind: H323CapabilityMediaKind): H323MediaCapabilityDescription {
  const selected = choice(value);
  if (!selected) return { mediaKind, codec: 'unknown', codecParameters: [] };
  const [codec, body] = selected;
  if (codec === 'genericVideoCapability' || codec === 'genericAudioCapability') return genericCapability(body, mediaKind, codec);
  if (codec === 'extendedVideoCapability') {
    const extended = object(body);
    const alternatives = Array.isArray(extended?.videoCapability) ? extended.videoCapability as JsonValue[] : [];
    // H.245 requires exactly one concrete video capability here when used in OLC.
    if (alternatives.length === 1) {
      const description = describeH245MediaCapability(alternatives[0], mediaKind);
      const extensions = Array.isArray(extended?.videoCapabilityExtension) ? extended.videoCapabilityExtension as JsonValue[] : [];
      const extensionParameters = extensions.flatMap((item) => genericCapability(item, mediaKind, 'genericExtension').codecParameters);
      return { ...description, codecParameters: unique([...description.codecParameters, ...extensionParameters]) };
    }
  }
  return { mediaKind, codec, codecParameters: [] };
}

export function describeH245DataType(value: JsonValue | undefined): H323MediaCapabilityDescription {
  const outer = choice(value);
  if (!outer) return { mediaKind: 'unknown', codec: 'unknown', codecParameters: [] };
  const mediaKind: H323CapabilityMediaKind = outer[0] === 'audioData' ? 'audio'
    : outer[0] === 'videoData' ? 'video' : outer[0] === 'data' ? 'data' : 'unknown';
  return describeH245MediaCapability(outer[1], mediaKind);
}

function describeCapabilityEntry(entry: JsonValue): { capability?: H323CapabilityObservation; removedEntryNumber?: number } {
  const body = object(entry);
  const entryNumber = number(body?.capabilityTableEntryNumber);
  if (entryNumber === undefined) return {};
  const selected = choice(body?.capability);
  if (!selected) return { removedEntryNumber: entryNumber };
  const [capabilityType, capabilityBody] = selected;
  const direction = capabilityType.startsWith('receiveAndTransmit') ? 'receiveAndTransmit'
    : capabilityType.startsWith('receive') ? 'receive'
      : capabilityType.startsWith('transmit') ? 'transmit' : 'unknown';
  if (capabilityType === 'receiveRTPAudioTelephonyEventCapability') {
    const eventBody = object(capabilityBody);
    return { capability: {
      capabilityTableEntryNumber: entryNumber, capabilityType, direction: 'receive', mediaKind: 'telephone-event', codec: 'telephone-event',
      codecParameters: [], declaredPayloadType: number(eventBody?.dynamicRTPPayloadType), audioTelephoneEvent: text(eventBody?.audioTelephoneEvent),
    } };
  }
  if (capabilityType === 'receiveRTPAudioToneCapability') {
    return { capability: {
      capabilityTableEntryNumber: entryNumber, capabilityType, direction: 'receive', mediaKind: 'audio', codec: 'tone',
      codecParameters: [], declaredPayloadType: number(object(capabilityBody)?.dynamicRTPPayloadType),
    } };
  }
  const mediaKind: H323CapabilityMediaKind = capabilityType.includes('Audio') ? 'audio'
    : capabilityType.includes('Video') ? 'video' : capabilityType.includes('DataApplication') ? 'data' : 'unknown';
  const description = describeH245MediaCapability(capabilityBody, mediaKind);
  return { capability: {
    ...description, capabilityTableEntryNumber: entryNumber, capabilityType, direction,
    declaredPayloadType: staticPayloadTypeForSignallingCodec(description.codec),
  } };
}

function packetizationCapabilities(body: Record<string, JsonValue>): H323RtpPacketizationCapability[] {
  const multiplex = choice(body.multiplexCapability);
  const h2250 = multiplex?.[0] === 'h2250Capability' ? object(multiplex[1]) : undefined;
  const packetization = object(h2250?.mediaPacketizationCapability);
  const payloads = Array.isArray(packetization?.rtpPayloadType) ? packetization.rtpPayloadType as JsonValue[] : [];
  return payloads.flatMap((item) => {
    const payload = object(item);
    const descriptor = choice(payload?.payloadDescriptor);
    const value = typeof descriptor?.[1] === 'number' || typeof descriptor?.[1] === 'string' ? String(descriptor[1]) : undefined;
    return descriptor && value ? [{ descriptorType: descriptor[0], descriptor: value, payloadType: number(payload?.payloadType) }] : [];
  }).sort((left, right) => left.descriptor.localeCompare(right.descriptor) || (left.payloadType ?? -1) - (right.payloadType ?? -1));
}

export function rtpPayloadTypeFromParameters(value: JsonValue | undefined): { payloadType?: number; codecParameters: string[] } {
  const selected = choice(value);
  const body = selected?.[0] === 'rtpPayloadType' ? object(selected[1]) : undefined;
  if (!body) return { codecParameters: [] };
  const descriptor = choice(body.payloadDescriptor);
  const descriptorValue = text(descriptor?.[1]);
  const codecParameters: string[] = [];
  if (descriptor?.[0] === 'oid' && descriptorValue && H264_PACKETIZATION_MODES[descriptorValue] !== undefined) {
    codecParameters.push(`packetization-mode=${H264_PACKETIZATION_MODES[descriptorValue]}`);
  } else if (descriptor) {
    const raw = typeof descriptor[1] === 'number' ? String(descriptor[1]) : text(descriptor[1]);
    if (raw) codecParameters.push(`mediaPacketization=${descriptor[0]}:${raw}`);
  }
  return { payloadType: number(body.payloadType), codecParameters };
}

/** Builds TCS observations and pairs Ack/Reject by sequence number plus the reversed H.245 control channel. */
export function buildH323CapabilitySets(
  events: H323SignallingEvent[],
  associate: (event: H323SignallingEvent) => string | undefined,
): H323CapabilitySet[] {
  const sets: H323CapabilitySet[] = [];
  for (const event of events.filter((item) => item.layer === 'h245')) {
    const body = eventMessageBody(event);
    const sequenceNumber = number(body?.sequenceNumber ?? event.correlationHints.sequenceNumber);
    if (sequenceNumber === undefined) continue;
    if (event.messageType === 'request.terminalCapabilitySet') {
      const capabilities: H323CapabilityObservation[] = [];
      const removedCapabilityTableEntryNumbers: number[] = [];
      const entries = Array.isArray(body?.capabilityTable) ? body.capabilityTable as JsonValue[] : [];
      for (const entry of entries) {
        const described = describeCapabilityEntry(entry);
        if (described.capability) capabilities.push(described.capability);
        if (described.removedEntryNumber !== undefined) removedCapabilityTableEntryNumbers.push(described.removedEntryNumber);
      }
      const descriptors = (Array.isArray(body?.capabilityDescriptors) ? body.capabilityDescriptors as JsonValue[] : []).flatMap((item) => {
        const descriptor = object(item);
        const descriptorNumber = number(descriptor?.capabilityDescriptorNumber);
        if (descriptorNumber === undefined) return [];
        const simultaneousCapabilities = (Array.isArray(descriptor?.simultaneousCapabilities) ? descriptor.simultaneousCapabilities as JsonValue[] : [])
          .map((alternatives) => (Array.isArray(alternatives) ? alternatives : []).map(number).filter((item): item is number => item !== undefined).sort((a, b) => a - b));
        return [{ capabilityDescriptorNumber: descriptorNumber, simultaneousCapabilities }];
      }).sort((left, right) => left.capabilityDescriptorNumber - right.capabilityDescriptorNumber);
      sets.push({
        id: `h323-capability-set:${event.id}`,
        callId: associate(event), sequenceNumber, protocolIdentifier: text(body?.protocolIdentifier),
        transport: { ...event.transport },
        direction: { sourceAddress: event.transport.sourceAddress, destinationAddress: event.transport.destinationAddress },
        capabilities: capabilities.sort((left, right) => left.capabilityTableEntryNumber - right.capabilityTableEntryNumber || left.capabilityType.localeCompare(right.capabilityType)),
        removedCapabilityTableEntryNumbers: Array.from(new Set(removedCapabilityTableEntryNumbers)).sort((left, right) => left - right),
        capabilityDescriptors: descriptors,
        rtpPacketizationCapabilities: packetizationCapabilities(body ?? {}),
        acknowledgement: 'pending', evidenceRefs: [event.id],
      });
      continue;
    }
    if (event.messageType !== 'response.terminalCapabilitySetAck' && event.messageType !== 'response.terminalCapabilitySetReject') continue;
    const callId = associate(event);
    const matching = sets.filter((set) => set.acknowledgement === 'pending' && set.sequenceNumber === sequenceNumber
      && set.transport.sourceAddress === event.transport.destinationAddress && set.transport.sourcePort === event.transport.destinationPort
      && set.transport.destinationAddress === event.transport.sourceAddress && set.transport.destinationPort === event.transport.sourcePort
      && (!set.callId || !callId || set.callId === callId));
    const set = matching[matching.length - 1];
    if (!set) continue;
    set.acknowledgement = event.messageType.endsWith('Ack') ? 'acknowledged' : 'rejected';
    set.acknowledgementEvidenceRef = event.id;
    set.acknowledgedAt = event.order.timestamp;
    if (set.callId === undefined) set.callId = callId;
    if (event.messageType.endsWith('Reject')) set.rejectReason = choice(body?.cause)?.[0] ?? text(event.correlationHints.reason);
    set.evidenceRefs.push(event.id);
  }
  return sets.sort((left, right) => left.id.localeCompare(right.id));
}

/** Applies acknowledged TCS deltas, including entry replacement and removal, at a channel-generation boundary. */
export function acknowledgedCapabilitiesForSession(
  sets: H323CapabilitySet[],
  session: { callId?: string; direction: { sourceAddress: string; destinationAddress: string }; segmentStart?: number },
): H323CapabilityObservation[] {
  const table = new Map<number, H323CapabilityObservation>();
  const relevant = sets.filter((set) => set.acknowledgement === 'acknowledged'
    && (set.acknowledgedAt ?? Number.MAX_SAFE_INTEGER) <= (session.segmentStart ?? Number.MAX_SAFE_INTEGER)
    && set.direction.sourceAddress === session.direction.destinationAddress
    && set.direction.destinationAddress === session.direction.sourceAddress
    && (!set.callId || !session.callId || set.callId === session.callId))
    .sort((left, right) => (left.acknowledgedAt ?? 0) - (right.acknowledgedAt ?? 0) || left.id.localeCompare(right.id));
  for (const set of relevant) {
    for (const capability of set.capabilities) table.set(capability.capabilityTableEntryNumber, capability);
    for (const entryNumber of set.removedCapabilityTableEntryNumbers) table.delete(entryNumber);
  }
  return Array.from(table.values()).sort((left, right) => left.capabilityTableEntryNumber - right.capabilityTableEntryNumber);
}

export function capabilitiesMatchCodec(capability: H323CapabilityObservation, mediaKind: string, codec: string): boolean {
  const normalized = normalizeSignallingCodec(codec);
  return capability.mediaKind === mediaKind && (capability.direction === 'receive' || capability.direction === 'receiveAndTransmit')
    && normalized !== undefined && normalizeSignallingCodec(capability.codec) === normalized;
}
