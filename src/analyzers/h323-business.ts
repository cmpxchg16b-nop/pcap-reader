import type {
  H323SignallingEvent,
  JsonValue,
  MediaBinding,
  RtpFlow,
} from './types';
import { fiveTupleKey } from './types';
import { normalizeSignallingCodec, staticPayloadTypeForSignallingCodec } from '../media/mapping';
import {
  acknowledgedCapabilitiesForSession, buildH323CapabilitySets, capabilitiesMatchCodec, describeH245DataType, rtpPayloadTypeFromParameters,
} from './h245-capabilities';
import type { H323CapabilitySet } from './h245-capabilities';

export type BusinessConfidence = 'observed' | 'inferred' | 'partial' | 'unknown';
export type RegistrationStatus = 'discovered' | 'registering' | 'registered' | 'rejected' | 'unregistered' | 'partial' | 'unknown';
export type H323CallStatus = 'observed' | 'setup' | 'alerting' | 'connected' | 'released' | 'failed' | 'rejected' | 'partial' | 'unknown';

export interface H323EndpointObservation {
  id: string;
  addresses: string[];
  aliases: string[];
  identifiers: string[];
  roles: Array<'terminal' | 'gateway' | 'mcu' | 'unknown'>;
  confidence: BusinessConfidence;
  evidenceRefs: string[];
}

export interface H323GatekeeperObservation {
  id: string;
  addresses: string[];
  identifiers: string[];
  confidence: BusinessConfidence;
  evidenceRefs: string[];
}

export interface H323Registration {
  id: string;
  endpointId: string;
  gatekeeperId: string;
  endpointLabel: string;
  gatekeeperLabel: string;
  aliases: string[];
  status: RegistrationStatus;
  result: 'confirmed' | 'rejected' | 'unregistered' | 'partial' | 'unknown';
  discoveredAt?: string;
  registeredAt?: string;
  lastRefreshedAt?: string;
  unregisteredAt?: string;
  reason?: string;
  requestSeqNums: number[];
  evidenceRefs: string[];
  refreshEvidenceRefs: string[];
}

export interface H323CallSegment {
  id: string;
  streamKeys: string[];
  callReferenceValues: number[];
  callIdentifier?: string;
  startedAt: string;
  endedAt?: string;
  evidenceRefs: string[];
}

export interface H323CallStateTransition {
  status: H323CallStatus;
  timestamp: string;
  evidenceRef: string;
}

export interface H323Call {
  id: string;
  segmentIds: string[];
  segments: H323CallSegment[];
  callReferenceValues: number[];
  callIdentifier?: string;
  caller: string;
  callee: string;
  callerAddress?: string;
  calleeAddress?: string;
  startedAt: string;
  alertingAt?: string;
  connectedAt?: string;
  endedAt?: string;
  status: H323CallStatus;
  result: 'connected' | 'released' | 'failed' | 'rejected' | 'partial' | 'unknown';
  reason?: string;
  cause?: number;
  releasedBy: 'caller' | 'callee' | 'other' | 'unknown';
  routeMode: 'direct' | 'gatekeeper-routed' | 'unknown';
  fastStart: 'not-observed' | 'attempted' | 'accepted' | 'unknown';
  h245Tunneling: 'yes' | 'no' | 'unknown';
  h245Mode: 'independent' | 'tunnelled' | 'fast-start' | 'mixed' | 'unknown';
  mediaSessionIds: string[];
  confidence: BusinessConfidence;
  timeline: H323CallStateTransition[];
  evidenceRefs: string[];
}

export interface H323MediaSession {
  id: string;
  callId?: string;
  logicalChannelNumber?: number;
  reverseLogicalChannelNumber?: number;
  mediaKind: 'audio' | 'video' | 'data' | 'unknown';
  codec: string;
  codecParameters?: string[];
  declaredPayloadType?: number;
  mediaChannel?: string;
  mediaControlChannel?: string;
  direction: { sourceAddress: string; destinationAddress: string };
  acknowledgement: 'pending' | 'acknowledged' | 'rejected' | 'closed' | 'unknown';
  /** False for closed or superseded channels; historical sessions are not deleted. */
  current?: boolean;
  segmentStart?: number;
  segmentEnd?: number;
  acknowledgementEvidenceRef?: string;
  closeReason?: string;
  flowKeys: string[];
  confidence: BusinessConfidence;
  evidenceRefs: string[];
}

export interface H323BusinessEvent {
  id: string;
  kind: 'discovery' | 'registration' | 'registration-refresh' | 'unregistration' | 'call' | 'media' | 'association-issue';
  timestamp: string;
  summary: string;
  status: string;
  objectId?: string;
  evidenceRefs: string[];
}

export interface H323BusinessIssue {
  code: 'ras-pairing-conflict' | 'call-identifier-conflict' | 'media-association-incomplete';
  message: string;
  evidenceRefs: string[];
}

export interface H323BusinessResult {
  endpoints: H323EndpointObservation[];
  gatekeepers: H323GatekeeperObservation[];
  registrations: H323Registration[];
  calls: H323Call[];
  /** TCS deltas and their Ack/Reject state; these are capabilities, not open media channels. */
  capabilitySets: H323CapabilitySet[];
  mediaSessions: H323MediaSession[];
  events: H323BusinessEvent[];
  issues: H323BusinessIssue[];
}

export function emptyH323BusinessResult(): H323BusinessResult {
  return { endpoints: [], gatekeepers: [], registrations: [], calls: [], capabilitySets: [], mediaSessions: [], events: [], issues: [] };
}

const RAS_PAIRS: Record<string, { group: string; confirms: string[]; rejects: string[] }> = {
  gatekeeperRequest: { group: 'discovery', confirms: ['gatekeeperConfirm'], rejects: ['gatekeeperReject'] },
  registrationRequest: { group: 'registration', confirms: ['registrationConfirm'], rejects: ['registrationReject'] },
  admissionRequest: { group: 'admission', confirms: ['admissionConfirm'], rejects: ['admissionReject'] },
  unregistrationRequest: { group: 'unregistration', confirms: ['unregistrationConfirm'], rejects: ['unregistrationReject'] },
  disengageRequest: { group: 'disengage', confirms: ['disengageConfirm'], rejects: ['disengageReject'] },
  locationRequest: { group: 'location', confirms: ['locationConfirm'], rejects: ['locationReject'] },
};
const RESPONSE_GROUPS = new Map<string, { group: string; outcome: 'confirm' | 'reject' }>();
for (const descriptor of Object.values(RAS_PAIRS)) {
  for (const name of descriptor.confirms) RESPONSE_GROUPS.set(name, { group: descriptor.group, outcome: 'confirm' });
  for (const name of descriptor.rejects) RESPONSE_GROUPS.set(name, { group: descriptor.group, outcome: 'reject' });
}
const REQUEST_BY_GROUP = new Map(Object.entries(RAS_PAIRS).map(([name, value]) => [value.group, name]));
const PAIR_WINDOW_MS = 30_000;

function text(value: JsonValue | undefined): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
function number(value: JsonValue | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function strings(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
}
function object(value: JsonValue | undefined): Record<string, JsonValue> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, JsonValue> : undefined;
}
function unique(values: string[]): string[] { return Array.from(new Set(values)).sort(); }
function uniqueNumbers(values: number[]): number[] { return Array.from(new Set(values)).sort((a, b) => a - b); }
function pushEvidence(target: string[], ...ids: Array<string | undefined>): void {
  for (const id of ids) if (id && !target.includes(id)) target.push(id);
}
function stableId(prefix: string, value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${prefix}:${hash.toString(16).padStart(8, '0')}:${value.length.toString(16)}`;
}
function eventMilliseconds(event: H323SignallingEvent): number { return event.order.timestamp; }
function reverseAddressMatch(request: H323SignallingEvent, response: H323SignallingEvent): boolean {
  return request.transport.sourceAddress === response.transport.destinationAddress
    && request.transport.destinationAddress === response.transport.sourceAddress;
}
function aliasesOf(event: H323SignallingEvent): string[] {
  return unique([
    ...strings(event.correlationHints.endpointAlias),
    ...strings(event.correlationHints.terminalAlias),
    ...strings(event.correlationHints.sourceAddress),
    ...strings(event.correlationHints.destinationInfo),
    ...strings(event.correlationHints.srcInfo),
  ]);
}
function withoutPort(value: string): string {
  const match = /^(.*):(\d+)$/.exec(value);
  return match ? match[1] : value;
}
function endpointName(endpoint: H323EndpointObservation | undefined, fallback: string): string {
  return endpoint?.aliases[0] ?? endpoint?.identifiers[0] ?? endpoint?.addresses[0] ?? fallback;
}

interface RasPair {
  request?: H323SignallingEvent;
  response?: H323SignallingEvent;
  outcome: 'confirm' | 'reject' | 'missing' | 'conflict';
  evidenceRefs: string[];
}

function pairRasEvents(events: H323SignallingEvent[], issues: H323BusinessIssue[]): RasPair[] {
  const requests = events.filter((event) => RAS_PAIRS[event.messageType]);
  const responses = events.filter((event) => RESPONSE_GROUPS.has(event.messageType));
  const usedResponses = new Set<string>();
  const pairs: RasPair[] = [];
  for (const request of requests) {
    const descriptor = RAS_PAIRS[request.messageType];
    const sequence = number(request.correlationHints.requestSeqNum);
    const candidates = responses.filter((response) => {
      if (usedResponses.has(response.id)) return false;
      const responseGroup = RESPONSE_GROUPS.get(response.messageType)?.group;
      return responseGroup === descriptor.group
        && sequence !== undefined
        && number(response.correlationHints.requestSeqNum) === sequence
        && reverseAddressMatch(request, response)
        && Math.abs(eventMilliseconds(response) - eventMilliseconds(request)) <= PAIR_WINDOW_MS;
    }).sort((a, b) => Math.abs(eventMilliseconds(a) - eventMilliseconds(request)) - Math.abs(eventMilliseconds(b) - eventMilliseconds(request)) || a.id.localeCompare(b.id));
    if (candidates.length > 1) {
      const evidenceRefs = [request.id, ...candidates.map((event) => event.id)];
      for (const candidate of candidates) usedResponses.add(candidate.id);
      issues.push({ code: 'ras-pairing-conflict', message: `Multiple plausible ${descriptor.group} responses share a request sequence and addresses.`, evidenceRefs });
      pairs.push({ request, outcome: 'conflict', evidenceRefs });
      continue;
    }
    const response = candidates[0];
    if (response) usedResponses.add(response.id);
    pairs.push({
      request,
      response,
      outcome: response ? RESPONSE_GROUPS.get(response.messageType)?.outcome ?? 'missing' : 'missing',
      evidenceRefs: response ? [request.id, response.id] : [request.id],
    });
  }
  for (const response of responses) {
    if (!usedResponses.has(response.id)) pairs.push({ response, outcome: 'missing', evidenceRefs: [response.id] });
  }
  return pairs.sort((a, b) => {
    const left = a.request ?? a.response;
    const right = b.request ?? b.response;
    return (left?.order.timestamp ?? 0) - (right?.order.timestamp ?? 0) || (left?.id ?? '').localeCompare(right?.id ?? '');
  });
}

function connectionKey(event: H323SignallingEvent): string {
  const left = `${event.transport.sourceAddress}:${event.transport.sourcePort}`;
  const right = `${event.transport.destinationAddress}:${event.transport.destinationPort}`;
  return [left, right].sort().join('|');
}

function buildCallSegments(events: H323SignallingEvent[]): H323CallSegment[] {
  const groups = new Map<string, H323SignallingEvent[]>();
  for (const event of events.filter((item) => item.layer === 'h225')) {
    const crv = number(event.correlationHints.callReferenceValue);
    const stream = event.evidence.streamKey ?? connectionKey(event);
    const key = JSON.stringify([connectionKey(event), crv ?? null, stream.replace(/"sourceAddress"/g, '"sourceAddress"')]);
    // Directions of one TCP connection have different reassembly keys. The normalized connection
    // plus CRV is the primary key; stream keys are retained as evidence, not as split boundaries.
    const normalized = JSON.stringify([connectionKey(event), crv ?? null]);
    const group = groups.get(normalized) ?? groups.get(key) ?? [];
    group.push(event);
    groups.set(normalized, group);
  }
  return Array.from(groups.entries()).map(([key, group]) => {
    group.sort((a, b) => a.order.timestamp - b.order.timestamp || a.id.localeCompare(b.id));
    const callIdentifier = unique(group.map((event) => text(event.correlationHints.callIdentifier) ?? '')).filter(Boolean);
    return {
      id: stableId('h323-segment', key),
      streamKeys: unique(group.map((event) => event.evidence.streamKey ?? connectionKey(event))),
      callReferenceValues: uniqueNumbers(group.map((event) => number(event.correlationHints.callReferenceValue)).filter((value): value is number => value !== undefined)),
      callIdentifier: callIdentifier.length === 1 ? callIdentifier[0] : undefined,
      startedAt: group[0].timestamp,
      endedAt: group[group.length - 1].timestamp,
      evidenceRefs: group.map((event) => event.id),
    };
  }).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
}

function callEventsForSegment(segment: H323CallSegment, events: H323SignallingEvent[]): H323SignallingEvent[] {
  const ids = new Set(segment.evidenceRefs);
  return events.filter((event) => ids.has(event.id));
}

function mergeSegments(segments: H323CallSegment[], issues: H323BusinessIssue[]): H323CallSegment[][] {
  const groups: H323CallSegment[][] = [];
  for (const segment of segments) {
    const candidates = groups.filter((group) => {
      if (!segment.callIdentifier || !group[0].callIdentifier || segment.callIdentifier !== group[0].callIdentifier) return false;
      // A callIdentifier is strong evidence, but sequential identifier reuse is not merged.
      // Overlap is only a secondary guard; no group is ever formed from time similarity alone.
      return segment.startedAt <= (group[group.length - 1].endedAt ?? group[group.length - 1].startedAt)
        && group[0].startedAt <= (segment.endedAt ?? segment.startedAt);
    });
    if (candidates.length > 1) {
      issues.push({ code: 'call-identifier-conflict', message: 'A callIdentifier matches multiple existing call groups; the segment was left separate.', evidenceRefs: segment.evidenceRefs });
      groups.push([segment]);
    } else if (candidates.length === 1) candidates[0].push(segment);
    else groups.push([segment]);
  }
  return groups;
}

function makeCall(group: H323CallSegment[], allEvents: H323SignallingEvent[], rasPairs: RasPair[]): H323Call {
  const segments = [...group].sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
  const events = segments.flatMap((segment) => callEventsForSegment(segment, allEvents)).sort((a, b) => a.order.timestamp - b.order.timestamp || a.id.localeCompare(b.id));
  const setup = events.find((event) => event.messageType === 'SETUP');
  const connect = events.find((event) => event.messageType === 'CONNECT');
  const alerting = events.find((event) => event.messageType === 'ALERTING');
  const releaseEvents = events.filter((event) => ['DISCONNECT', 'RELEASE', 'RELEASE COMPLETE'].includes(event.messageType));
  const firstRelease = releaseEvents[0];
  const callIdentifier = unique(segments.map((segment) => segment.callIdentifier ?? '')).filter(Boolean)[0];
  const id = stableId('h323-call', callIdentifier ?? segments.map((segment) => segment.id).join(','));
  const callerAliases = setup ? strings(setup.correlationHints.sourceAddress) : [];
  const calleeAliases = setup ? strings(setup.correlationHints.destinationAddress) : [];
  const callerAddress = setup?.transport.sourceAddress;
  const calleeAddress = setup?.transport.destinationAddress;
  const caller = callerAliases[0] ?? callerAddress ?? 'unknown';
  const callee = calleeAliases[0] ?? calleeAddress ?? 'unknown';
  const timeline: H323CallStateTransition[] = [];
  for (const event of events) {
    let status: H323CallStatus | undefined;
    if (event.messageType === 'SETUP') status = 'setup';
    else if (event.messageType === 'ALERTING') status = 'alerting';
    else if (event.messageType === 'CONNECT') status = 'connected';
    else if (releaseEvents.some((item) => item.id === event.id)) status = connect ? 'released' : setup ? 'rejected' : 'partial';
    if (status && timeline[timeline.length - 1]?.status !== status) timeline.push({ status, timestamp: event.timestamp, evidenceRef: event.id });
  }
  let status: H323CallStatus = 'unknown';
  if (connect) status = firstRelease ? 'released' : 'connected';
  else if (firstRelease) status = setup ? 'rejected' : 'partial';
  else if (alerting) status = 'alerting';
  else if (setup) status = 'setup';
  else if (events.length > 0) status = 'partial';
  if (events.some((event) => event.decodeStatus !== 'decoded') && !connect && !firstRelease) status = 'partial';
  const reasonEvent = [...releaseEvents].reverse().find((event) => text(event.correlationHints.reason) || number(event.correlationHints.cause) !== undefined);
  const reason = reasonEvent ? text(reasonEvent.correlationHints.reason) : undefined;
  const cause = reasonEvent ? number(reasonEvent.correlationHints.cause) : undefined;
  let releasedBy: H323Call['releasedBy'] = 'unknown';
  if (firstRelease && setup) {
    if (firstRelease.transport.sourceAddress === setup.transport.sourceAddress) releasedBy = 'caller';
    else if (firstRelease.transport.sourceAddress === setup.transport.destinationAddress) releasedBy = 'callee';
    else releasedBy = 'other';
  }
  const hasFastStart = events.some((event) => Array.isArray(event.correlationHints.fastStart));
  const acceptedFastStart = events.some((event) => event !== setup && Array.isArray(event.correlationHints.fastStart));
  const tunnelObserved = events.some((event) => event.correlationHints.h245Tunneling === true || (number(event.correlationHints.h245ControlCount) ?? 0) > 0);
  const tunnelDisabled = events.some((event) => event.correlationHints.h245Tunneling === false);
  const parentIds = new Set(events.map((event) => event.id));
  const associatedControl = allEvents.filter((event) => event.layer === 'h245' && parentIds.has(text(event.correlationHints.parentEventId) ?? ''));
  const independent = associatedControl.some((event) => event.evidence.encapsulation === 'tpkt-tcp');
  const actualTunnel = associatedControl.some((event) => event.evidence.encapsulation === 'h225-h245Control');
  const h245Mode: H323Call['h245Mode'] = hasFastStart && (actualTunnel || independent) ? 'mixed'
    : hasFastStart ? 'fast-start' : actualTunnel ? 'tunnelled' : independent ? 'independent' : 'unknown';
  let routeMode: H323Call['routeMode'] = 'unknown';
  const admission = rasPairs.find((pair) => {
    const values = [pair.request, pair.response];
    return values.some((event) => event && text(event.correlationHints.callIdentifier) === callIdentifier)
      && pair.response?.messageType === 'admissionConfirm';
  });
  const callModel = text(admission?.response?.correlationHints.callModel);
  const signaled = text(admission?.response?.correlationHints.callSignalingAddress)
    ?? text(admission?.response?.correlationHints.destCallSignalAddress);
  if (callModel === 'direct') routeMode = 'direct';
  else if (callModel === 'gatekeeperRouted') routeMode = 'gatekeeper-routed';
  else if (signaled && setup) {
    const signaledAddress = withoutPort(signaled);
    const gkAddresses = rasPairs.filter((pair) => pair.request?.messageType === 'gatekeeperRequest' && pair.response?.messageType === 'gatekeeperConfirm')
      .map((pair) => pair.response?.transport.sourceAddress);
    if (gkAddresses.includes(signaledAddress) && signaledAddress === setup.transport.destinationAddress) routeMode = 'gatekeeper-routed';
    else if (signaledAddress === setup.transport.destinationAddress && !gkAddresses.includes(signaledAddress)) routeMode = 'direct';
  }
  const result: H323Call['result'] = status === 'released' ? 'released'
    : status === 'connected' ? 'connected' : status === 'rejected' ? 'rejected'
      : status === 'unknown' ? 'unknown' : 'partial';
  return {
    id,
    segmentIds: segments.map((segment) => segment.id),
    segments,
    callReferenceValues: uniqueNumbers(segments.flatMap((segment) => segment.callReferenceValues)),
    callIdentifier,
    caller,
    callee,
    callerAddress,
    calleeAddress,
    startedAt: setup?.timestamp ?? events[0]?.timestamp ?? segments[0].startedAt,
    alertingAt: alerting?.timestamp,
    connectedAt: connect?.timestamp,
    endedAt: firstRelease?.timestamp,
    status,
    result,
    reason,
    cause,
    releasedBy,
    routeMode,
    fastStart: hasFastStart ? (acceptedFastStart ? 'accepted' : 'attempted') : 'not-observed',
    h245Tunneling: tunnelObserved ? 'yes' : tunnelDisabled ? 'no' : 'unknown',
    h245Mode,
    mediaSessionIds: [],
    confidence: status === 'unknown' || status === 'partial' ? 'partial' : segments.length > 1 ? 'inferred' : 'observed',
    timeline,
    evidenceRefs: events.map((event) => event.id),
  };
}

function selectedChoice(value: JsonValue | undefined): [string, JsonValue] | undefined {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' ? [value[0], value[1]] : undefined;
}
function dataType(value: JsonValue | undefined): { kind: H323MediaSession['mediaKind']; codec: string; codecParameters: string[] } {
  const described = describeH245DataType(value);
  const kind = described.mediaKind === 'audio' || described.mediaKind === 'video' || described.mediaKind === 'data' ? described.mediaKind : 'unknown';
  return { kind, codec: described.codec, codecParameters: described.codecParameters };
}
function payloadTypeDetails(parameters: Record<string, JsonValue> | undefined): { payloadType?: number; codecParameters: string[] } {
  const packetization = rtpPayloadTypeFromParameters(parameters?.mediaPacketization);
  return { payloadType: number(parameters?.dynamicRTPPayloadType) ?? packetization.payloadType, codecParameters: packetization.codecParameters };
}
function channelParameters(body: Record<string, JsonValue> | undefined, key: 'forwardLogicalChannelParameters' | 'reverseLogicalChannelParameters'): Record<string, JsonValue> | undefined {
  return object(body?.[key]);
}
function multiplex(parameters: Record<string, JsonValue> | undefined): Record<string, JsonValue> | undefined {
  const selected = selectedChoice(parameters?.multiplexParameters);
  return selected?.[0] === 'h2250LogicalChannelParameters' ? object(selected[1]) : undefined;
}
function ackParameters(body: Record<string, JsonValue> | undefined): Record<string, JsonValue> | undefined {
  const selected = selectedChoice(body?.forwardMultiplexAckParameters);
  return selected?.[0] === 'h2250LogicalChannelAckParameters' ? object(selected[1]) : undefined;
}
function reverseAckParameters(body: Record<string, JsonValue> | undefined): Record<string, JsonValue> | undefined {
  const selected = selectedChoice(body?.reverseMultiplexAckParameters);
  return selected?.[0] === 'h2250LogicalChannelAckParameters' ? object(selected[1]) : undefined;
}
function eventMessageBody(event: H323SignallingEvent): Record<string, JsonValue> | undefined {
  const outer = selectedChoice(event.attributes.message);
  const inner = selectedChoice(outer?.[1]);
  return object(inner?.[1]);
}

function transportAddress(value: JsonValue | undefined): string | undefined {
  const direct = text(value);
  if (direct) return direct;
  const unicast = selectedChoice(value);
  const ip = selectedChoice(unicast?.[1]);
  const body = object(ip?.[1]);
  const octets = text(object(body?.network)?.$octets);
  const port = number(body?.tsapIdentifier);
  if (!octets || port === undefined || !/^[0-9a-f]+$/i.test(octets) || octets.length % 2 !== 0) return undefined;
  const bytes = octets.match(/.{2}/g)?.map((pair) => Number.parseInt(pair, 16)) ?? [];
  if (bytes.length === 4) return `${bytes.join('.')}:${port}`;
  if (bytes.length === 16) {
    const words = Array.from({ length: 8 }, (_, index) => ((bytes[index * 2] << 8) | bytes[index * 2 + 1]).toString(16));
    return `[${words.join(':')}]:${port}`;
  }
  return undefined;
}

function associateH245ToCall(event: H323SignallingEvent, calls: H323Call[]): H323Call | undefined {
  const parent = text(event.correlationHints.parentEventId);
  // Tunnelled messages carry the exact parent H.225 event. Independent channels receive
  // the same structured reference only when one advertised h245Address matches the TCP stream.
  // Address/time similarity alone is deliberately insufficient for a business-call claim.
  return parent ? calls.find((call) => call.evidenceRefs.includes(parent)) : undefined;
}

function buildMediaSessions(events: H323SignallingEvent[], calls: H323Call[], flows: RtpFlow[], issues: H323BusinessIssue[]): H323MediaSession[] {
  const sessions = new Map<string, H323MediaSession>();
  const pending = new Map<string, H323MediaSession>();
  // Fast Start remains H.225 evidence. It creates channel observations, never fake H.245 packets.
  for (const event of events.filter((item) => item.layer === 'h225' && Array.isArray(item.correlationHints.fastStart))) {
    const call = calls.find((item) => item.evidenceRefs.includes(event.id));
    for (const detail of event.correlationHints.fastStart as JsonValue[]) {
      const olc = object(object(detail)?.openLogicalChannel);
      const parameters = channelParameters(olc, 'forwardLogicalChannelParameters');
      const h2250 = multiplex(parameters);
      const channelNumber = number(olc?.forwardLogicalChannelNumber);
      if (!olc || channelNumber === undefined) continue;
      const key = `${call?.id ?? 'unassociated'}:${channelNumber}`;
      const id = stableId('h323-media', `fast-start:${key}`);
      const selected = dataType(parameters?.dataType);
      const payload = payloadTypeDetails(h2250);
      const session = sessions.get(id) ?? {
        id, callId: call?.id, logicalChannelNumber: channelNumber, mediaKind: selected.kind, codec: selected.codec,
        codecParameters: [...selected.codecParameters, ...payload.codecParameters],
        declaredPayloadType: payload.payloadType, mediaChannel: transportAddress(h2250?.mediaChannel), mediaControlChannel: transportAddress(h2250?.mediaControlChannel),
        direction: { sourceAddress: event.transport.sourceAddress, destinationAddress: event.transport.destinationAddress },
        acknowledgement: 'pending', flowKeys: [], confidence: call ? 'observed' : 'partial', evidenceRefs: [],
      } satisfies H323MediaSession;
      pushEvidence(session.evidenceRefs, event.id);
      const accepted = ['CALL PROCEEDING', 'ALERTING', 'PROGRESS', 'CONNECT'].includes(event.messageType);
      if (accepted) {
        session.codec = selected.codec;
        session.codecParameters = [...selected.codecParameters, ...payload.codecParameters];
        session.mediaChannel = transportAddress(h2250?.mediaChannel) ?? session.mediaChannel;
        session.mediaControlChannel = transportAddress(h2250?.mediaControlChannel) ?? session.mediaControlChannel;
        session.declaredPayloadType = payload.payloadType ?? session.declaredPayloadType;
        session.acknowledgement = 'acknowledged';
        session.acknowledgementEvidenceRef = event.id;
      }
      sessions.set(id, session);
      pending.set(key, session);
      if (call && !call.mediaSessionIds.includes(id)) call.mediaSessionIds.push(id);

      const reverseParameters = channelParameters(olc, 'reverseLogicalChannelParameters');
      const reverseChannelNumber = number(olc?.reverseLogicalChannelNumber);
      if (reverseParameters && reverseChannelNumber !== undefined) {
        const reverseH2250 = multiplex(reverseParameters);
        const reverseSelected = dataType(reverseParameters.dataType);
        const reversePayload = payloadTypeDetails(reverseH2250);
        const reverseKey = `${call?.id ?? 'unassociated'}:${reverseChannelNumber}:reverse`;
        const reverseId = stableId('h323-media', `fast-start:${reverseKey}`);
        const reverseSession = sessions.get(reverseId) ?? {
          id: reverseId, callId: call?.id, logicalChannelNumber: reverseChannelNumber, mediaKind: reverseSelected.kind, codec: reverseSelected.codec,
          codecParameters: [...reverseSelected.codecParameters, ...reversePayload.codecParameters],
          declaredPayloadType: reversePayload.payloadType, mediaChannel: transportAddress(reverseH2250?.mediaChannel), mediaControlChannel: transportAddress(reverseH2250?.mediaControlChannel),
          direction: { sourceAddress: event.transport.destinationAddress, destinationAddress: event.transport.sourceAddress },
          acknowledgement: 'pending', flowKeys: [], confidence: call ? 'observed' : 'partial', evidenceRefs: [],
        } satisfies H323MediaSession;
        session.reverseLogicalChannelNumber = reverseChannelNumber;
        pushEvidence(reverseSession.evidenceRefs, event.id);
        if (accepted) {
          reverseSession.mediaChannel = transportAddress(reverseH2250?.mediaChannel) ?? reverseSession.mediaChannel;
          reverseSession.mediaControlChannel = transportAddress(reverseH2250?.mediaControlChannel) ?? reverseSession.mediaControlChannel;
          reverseSession.declaredPayloadType = reversePayload.payloadType ?? reverseSession.declaredPayloadType;
          reverseSession.acknowledgement = 'acknowledged';
          reverseSession.acknowledgementEvidenceRef = event.id;
        }
        sessions.set(reverseId, reverseSession);
        pending.set(reverseKey, reverseSession);
        if (call && !call.mediaSessionIds.includes(reverseId)) call.mediaSessionIds.push(reverseId);
      }
    }
  }
  for (const event of events.filter((item) => item.layer === 'h245')) {
    const hints = event.correlationHints;
    const channelNumber = number(hints.forwardLogicalChannelNumber) ?? (Array.isArray(hints.logicalChannelNumbers) ? number(hints.logicalChannelNumbers[0]) : undefined);
    if (channelNumber === undefined && !event.messageType.includes('LogicalChannel')) continue;
    const call = associateH245ToCall(event, calls);
    const key = `${call?.id ?? 'unassociated'}:${channelNumber ?? 'unknown'}`;
    if (event.messageType === 'request.openLogicalChannel') {
      const body = eventMessageBody(event);
      const parameters = channelParameters(body, 'forwardLogicalChannelParameters');
      const h2250 = multiplex(parameters);
      const selected = dataType(parameters?.dataType);
      const payload = payloadTypeDetails(h2250);
      const session: H323MediaSession = {
        id: stableId('h323-media', `${key}:${event.id}`),
        callId: call?.id,
        logicalChannelNumber: channelNumber,
        mediaKind: selected.kind,
        // The structured dataType wins over the generic CHOICE label collected as a correlation hint.
        codec: selected.codec !== 'unknown' ? selected.codec : text(hints.codec) ?? 'unknown',
        codecParameters: [...selected.codecParameters, ...payload.codecParameters],
        declaredPayloadType: number(hints.dynamicRTPPayloadType) ?? payload.payloadType,
        mediaChannel: text(hints.mediaChannel) ?? transportAddress(h2250?.mediaChannel),
        mediaControlChannel: text(hints.mediaControlChannel) ?? transportAddress(h2250?.mediaControlChannel),
        direction: { sourceAddress: event.transport.sourceAddress, destinationAddress: event.transport.destinationAddress },
        acknowledgement: 'pending',
        flowKeys: [],
        confidence: call ? 'observed' : 'partial',
        evidenceRefs: [event.id],
      };
      sessions.set(session.id, session);
      pending.set(key, session);
      if (call) call.mediaSessionIds.push(session.id);

      const reverseParameters = channelParameters(body, 'reverseLogicalChannelParameters');
      const reverseChannelNumber = number(body?.reverseLogicalChannelNumber);
      if (reverseParameters && reverseChannelNumber !== undefined) {
        const reverseH2250 = multiplex(reverseParameters);
        const reverseSelected = dataType(reverseParameters.dataType);
        const reversePayload = payloadTypeDetails(reverseH2250);
        const reverseKey = `${call?.id ?? 'unassociated'}:${reverseChannelNumber}:reverse`;
        const reverseSession: H323MediaSession = {
          id: stableId('h323-media', `${key}:reverse:${reverseChannelNumber}:${event.id}`),
          callId: call?.id,
          logicalChannelNumber: reverseChannelNumber,
          mediaKind: reverseSelected.kind,
          codec: reverseSelected.codec,
          codecParameters: [...reverseSelected.codecParameters, ...reversePayload.codecParameters],
          declaredPayloadType: reversePayload.payloadType,
          mediaChannel: transportAddress(reverseH2250?.mediaChannel),
          mediaControlChannel: transportAddress(reverseH2250?.mediaControlChannel),
          direction: { sourceAddress: event.transport.destinationAddress, destinationAddress: event.transport.sourceAddress },
          acknowledgement: 'pending',
          flowKeys: [],
          confidence: call ? 'observed' : 'partial',
          evidenceRefs: [event.id],
        };
        session.reverseLogicalChannelNumber = reverseChannelNumber;
        sessions.set(reverseSession.id, reverseSession);
        pending.set(reverseKey, reverseSession);
        if (call) call.mediaSessionIds.push(reverseSession.id);
      }
      continue;
    }
    const session = pending.get(key) ?? Array.from(sessions.values()).find((item) => item.logicalChannelNumber === channelNumber && (!call || item.callId === call.id));
    if (!session) continue;
    pushEvidence(session.evidenceRefs, event.id);
    const reverseChannelNumber = number(hints.reverseLogicalChannelNumber) ?? session.reverseLogicalChannelNumber;
    const reverseSession = reverseChannelNumber !== undefined
      ? pending.get(`${call?.id ?? 'unassociated'}:${reverseChannelNumber}:reverse`) : undefined;
    if (reverseSession) pushEvidence(reverseSession.evidenceRefs, event.id);
    if (event.messageType === 'response.openLogicalChannelAck') {
      const body = eventMessageBody(event);
      const ack = ackParameters(body);
      const reverseAck = reverseAckParameters(body);
      session.acknowledgement = 'acknowledged';
      session.acknowledgementEvidenceRef = event.id;
      session.reverseLogicalChannelNumber = reverseChannelNumber;
      session.mediaChannel = text(hints.mediaChannel) ?? transportAddress(ack?.mediaChannel) ?? session.mediaChannel;
      session.mediaControlChannel = text(hints.mediaControlChannel) ?? transportAddress(ack?.mediaControlChannel) ?? session.mediaControlChannel;
      session.declaredPayloadType = number(hints.dynamicRTPPayloadType) ?? number(ack?.dynamicRTPPayloadType) ?? session.declaredPayloadType;
      if (reverseSession && reverseAck) {
        reverseSession.acknowledgement = 'acknowledged';
        reverseSession.acknowledgementEvidenceRef = event.id;
        reverseSession.mediaChannel = transportAddress(reverseAck.mediaChannel) ?? reverseSession.mediaChannel;
        reverseSession.mediaControlChannel = transportAddress(reverseAck.mediaControlChannel) ?? reverseSession.mediaControlChannel;
        reverseSession.declaredPayloadType = number(reverseAck.dynamicRTPPayloadType) ?? reverseSession.declaredPayloadType;
      }
    } else if (event.messageType === 'response.openLogicalChannelReject') {
      session.acknowledgement = 'rejected';
      session.closeReason = text(hints.reason);
      if (reverseSession) reverseSession.acknowledgement = 'rejected';
    } else if (event.messageType.includes('closeLogicalChannel')) {
      session.acknowledgement = 'closed';
      session.closeReason = text(hints.reason) ?? session.closeReason;
      if (reverseSession) reverseSession.acknowledgement = 'closed';
    }
  }
  const result = Array.from(sessions.values());
  for (const session of result) {
    if (session.declaredPayloadType === undefined) {
      session.declaredPayloadType = staticPayloadTypeForSignallingCodec(session.codec);
    }
    const wasAcknowledged = session.acknowledgement === 'acknowledged'
      || (session.acknowledgement === 'closed' && session.acknowledgementEvidenceRef !== undefined);
    if (!wasAcknowledged || !session.mediaChannel) {
      if (session.mediaKind !== 'unknown') issues.push({ code: 'media-association-incomplete', message: 'The logical channel lacks an acknowledged RTP media address.', evidenceRefs: session.evidenceRefs });
    }
    if (session.mediaChannel) {
      const destination = session.mediaChannel;
      const matches = flows.filter((flow) => `${flow.fiveTuple.destinationAddress}:${flow.fiveTuple.destinationPort}` === destination);
      for (const flow of matches) session.flowKeys.push(fiveTupleKey(flow.fiveTuple));
      session.flowKeys = unique(session.flowKeys);
    }
    if (session.mediaChannel && session.flowKeys.length === 0) {
      session.confidence = 'partial';
      issues.push({ code: 'media-association-incomplete', message: 'No RTP flow matches the observed media address.', evidenceRefs: session.evidenceRefs });
    } else session.confidence = wasAcknowledged && session.callId ? 'inferred' : 'partial';
  }
  const eventOrder = new Map(events.map((event, index) => [event.id, index]));
  const eventTime = new Map(events.map((event) => [event.id, event.order.timestamp]));
  const latestAccepted = new Map<string, { session: H323MediaSession; order: number }>();
  const channelKey = (session: H323MediaSession) => [
    session.callId ?? 'unassociated', session.direction.sourceAddress, session.direction.destinationAddress, session.logicalChannelNumber ?? 'unknown',
  ].join(':');
  for (const session of result) {
    const acknowledgementEvidence = session.acknowledgementEvidenceRef ?? session.evidenceRefs[session.evidenceRefs.length - 1];
    session.segmentStart = eventTime.get(acknowledgementEvidence) ?? eventTime.get(session.evidenceRefs[0]) ?? 0;
    const closeTimes = session.evidenceRefs.filter((id) => {
      const event = events.find((candidate) => candidate.id === id);
      return event?.messageType.includes('closeLogicalChannel');
    }).map((id) => eventTime.get(id) ?? Number.MAX_SAFE_INTEGER);
    if (closeTimes.length > 0) session.segmentEnd = Math.min(...closeTimes);
    const acknowledged = session.acknowledgement === 'acknowledged'
      || (session.acknowledgement === 'closed' && session.acknowledgementEvidenceRef !== undefined);
    if (!acknowledged) continue;
    const order = eventOrder.get(acknowledgementEvidence) ?? -1;
    const key = channelKey(session);
    if ((latestAccepted.get(key)?.order ?? -1) <= order) latestAccepted.set(key, { session, order });
  }
  for (const session of result) {
    const laterStarts = result.filter((candidate) => channelKey(candidate) === channelKey(session)
      && (candidate.segmentStart ?? 0) > (session.segmentStart ?? 0))
      .map((candidate) => candidate.segmentStart!)
      .filter((start) => Number.isFinite(start));
    if (laterStarts.length > 0) session.segmentEnd = Math.min(session.segmentEnd ?? Math.min(...laterStarts), ...laterStarts);
  }
  for (const session of result) {
    session.current = session.acknowledgement !== 'closed' && session.acknowledgement !== 'rejected'
      && latestAccepted.get(channelKey(session))?.session === session;
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

function rtpObservations(flow: RtpFlow) {
  if (flow.tracks) return flow.tracks;
  return flow.ssrcs.flatMap((ssrc) => flow.payloadTypes.map((payloadType) => ({
    ssrc, payloadType, packetCount: flow.packetCount, totalBytes: flow.totalBytes,
    firstPacket: flow.firstPacket, lastPacket: flow.lastPacket,
  })));
}

function mediaBindings(sessions: H323MediaSession[], flows: RtpFlow[], capabilitySets: H323CapabilitySet[]): MediaBinding[] {
  const bindings: MediaBinding[] = [];
  for (const session of sessions) {
    const matchedFlows = session.flowKeys.map((flowKey) => flows.find((flow) => fiveTupleKey(flow.fiveTuple) === flowKey))
      .filter((flow): flow is RtpFlow => Boolean(flow));
    let candidates = matchedFlows.flatMap((flow) => rtpObservations(flow).map((observation) => ({ flow, observation })));
    const hasExact = session.declaredPayloadType !== undefined
      && candidates.some((candidate) => candidate.observation.payloadType === session.declaredPayloadType);
    if (hasExact) candidates = candidates.filter((candidate) => candidate.observation.payloadType === session.declaredPayloadType);
    const wasAcknowledged = session.acknowledgement === 'acknowledged'
      || (session.acknowledgement === 'closed' && session.acknowledgementEvidenceRef !== undefined);
    const normalized = normalizeSignallingCodec(session.codec);
    const distinctPayloadTypes = new Set(candidates.map((candidate) => candidate.observation.payloadType));

    for (const { flow, observation } of candidates) {
      const flowKey = fiveTupleKey(flow.fiveTuple);
      let status: MediaBinding['status'] = 'automatic';
      let reviewReason: MediaBinding['reviewReason'];
      if (session.acknowledgement === 'rejected') { status = 'needs-review'; reviewReason = 'inactive-or-rejected'; }
      else if (!wasAcknowledged) { status = 'needs-review'; reviewReason = 'missing-acknowledgement'; }
      else if (!session.mediaChannel) { status = 'needs-review'; reviewReason = 'missing-media-address'; }
      else if (!normalized || !['audio', 'video'].includes(session.mediaKind)) { status = 'needs-review'; reviewReason = 'unsupported-codec'; }
      else if (matchedFlows.length > 1) { status = 'needs-review'; reviewReason = 'multiple-flow-candidates'; }
      else if (!hasExact && session.declaredPayloadType !== undefined) { status = 'needs-review'; reviewReason = 'pt-mismatch'; }
      else if (distinctPayloadTypes.size > 1) { status = 'needs-review'; reviewReason = 'multiple-track-candidates'; }
      else if (candidates.filter((candidate) => candidate.flow.id === flow.id).length > 1) { status = 'needs-review'; reviewReason = 'multiple-ssrc-candidates'; }
      const telephoneEvent = normalized === 'telephone-event';
      const mediaKind = telephoneEvent ? 'telephone-event' : session.mediaKind === 'audio' || session.mediaKind === 'video' ? session.mediaKind : 'unknown';
      const packet = observation.firstPacket;
      bindings.push({
        id: stableId('media-binding', ['h323', session.id, flowKey, observation.ssrc, session.declaredPayloadType ?? '', observation.payloadType].join(':')),
        source: 'automatic',
        status,
        protocol: 'h323',
        negotiation: session.acknowledgement === 'rejected' ? 'rejected' : wasAcknowledged ? 'accepted' : 'proposed',
        current: session.current,
        segmentId: session.id,
        segmentStart: session.segmentStart,
        segmentEnd: session.segmentEnd,
        reviewReason,
        callId: session.callId,
        mediaSessionId: session.id,
        flowKey,
        ssrc: observation.ssrc,
        mediaKind,
        codec: session.codec,
        codecParameters: session.codecParameters,
        declaredPayloadType: session.declaredPayloadType,
        actualPayloadType: observation.payloadType,
        actualPayloadTypes: flow.payloadTypes,
        evidenceRefs: Array.from(new Set([...session.evidenceRefs, ...(packet ? [`rtp:${packet.sourceId}:${packet.packetIndex}`] : [])])).sort(),
      });
    }
  }

  // A receive telephony-event capability belongs to the peer-to-TCS-sender direction.
  // Use an acknowledged audio OLC to supply the RTP session/address; TCS alone has none.
  for (const session of sessions.filter((item) => item.mediaKind === 'audio')) {
    const wasAcknowledged = session.acknowledgement === 'acknowledged'
      || (session.acknowledgement === 'closed' && session.acknowledgementEvidenceRef !== undefined);
    if (!wasAcknowledged) continue;
    const eventCapabilities = acknowledgedCapabilitiesForSession(capabilitySets, session)
      .filter((capability) => capability.mediaKind === 'telephone-event' && capability.declaredPayloadType !== undefined);
    const matchedFlows = session.flowKeys.map((flowKey) => flows.find((flow) => fiveTupleKey(flow.fiveTuple) === flowKey))
      .filter((flow): flow is RtpFlow => Boolean(flow));
    for (const capability of eventCapabilities) {
      const declaredPayloadType = capability.declaredPayloadType!;
      const capabilityEvidence = capabilitySets.filter((set) => set.capabilities.includes(capability)).flatMap((set) => set.evidenceRefs);
      for (const flow of matchedFlows) {
        const observations = rtpObservations(flow).filter((observation) => observation.payloadType === declaredPayloadType);
        for (const observation of observations) {
          const packet = observation.firstPacket;
          const multipleFlows = matchedFlows.length > 1;
          const multipleSsrc = matchedFlows.length === 1 && observations.length > 1;
          bindings.push({
            id: stableId('media-binding', ['h323-event', session.id, capability.capabilityTableEntryNumber, flow.id, observation.ssrc, declaredPayloadType].join(':')),
            source: 'automatic', status: multipleFlows || multipleSsrc ? 'needs-review' : 'automatic',
            protocol: 'h323', negotiation: 'accepted', current: session.current,
            segmentId: session.id, segmentStart: session.segmentStart, segmentEnd: session.segmentEnd,
            reviewReason: multipleFlows ? 'multiple-flow-candidates' : multipleSsrc ? 'multiple-ssrc-candidates' : undefined,
            callId: session.callId, mediaSessionId: session.id,
            flowKey: fiveTupleKey(flow.fiveTuple), ssrc: observation.ssrc,
            mediaKind: 'telephone-event', codec: 'telephone-event',
            codecParameters: capability.audioTelephoneEvent ? [`events=${capability.audioTelephoneEvent}`] : [],
            declaredPayloadType, actualPayloadType: observation.payloadType, actualPayloadTypes: flow.payloadTypes,
            evidenceRefs: Array.from(new Set([...session.evidenceRefs, ...capabilityEvidence, ...(packet ? [`rtp:${packet.sourceId}:${packet.packetIndex}`] : [])])).sort(),
          });
        }
      }
    }
  }
  return bindings.sort((left, right) => left.id.localeCompare(right.id));
}

/** Pure deterministic projection of protocol observations; it never reads UI rows or rewrites events. */
export function buildH323Business(eventsInput: H323SignallingEvent[], flows: RtpFlow[]): H323BusinessResult & { bindings: MediaBinding[] } {
  const events = Array.from(new Map(eventsInput.map((event) => [event.id, event])).values())
    .sort((a, b) => a.order.timestamp - b.order.timestamp || a.order.sourceOrder - b.order.sourceOrder || a.id.localeCompare(b.id));
  const result = emptyH323BusinessResult() as H323BusinessResult & { bindings: MediaBinding[] };
  const rasEvents = events.filter((event) => event.layer === 'ras');
  const pairs = pairRasEvents(rasEvents, result.issues);
  const endpointByKey = new Map<string, H323EndpointObservation>();
  const gatekeeperByKey = new Map<string, H323GatekeeperObservation>();

  function endpointFor(event: H323SignallingEvent, requestSide: boolean): H323EndpointObservation {
    const aliases = aliasesOf(event);
    const identifier = text(event.correlationHints.endpointIdentifier);
    const address = requestSide ? event.transport.sourceAddress : event.transport.destinationAddress;
    const existing = Array.from(endpointByKey.values()).find((item) =>
      (identifier && item.identifiers.includes(identifier)) || aliases.some((alias) => item.aliases.includes(alias)) || item.addresses.includes(address));
    const key = identifier ?? aliases[0] ?? address;
    const endpoint = existing ?? {
      id: stableId('h323-endpoint', key), addresses: [], aliases: [], identifiers: [], roles: ['terminal'], confidence: identifier || aliases.length ? 'observed' : 'inferred', evidenceRefs: [],
    } satisfies H323EndpointObservation;
    endpoint.addresses = unique([...endpoint.addresses, address]);
    endpoint.aliases = unique([...endpoint.aliases, ...aliases]);
    endpoint.identifiers = unique([...endpoint.identifiers, ...(identifier ? [identifier] : [])]);
    pushEvidence(endpoint.evidenceRefs, event.id);
    endpointByKey.set(key, endpoint);
    return endpoint;
  }
  function gatekeeperFor(event: H323SignallingEvent, requestSide: boolean): H323GatekeeperObservation {
    const identifier = text(event.correlationHints.gatekeeperIdentifier);
    const address = requestSide ? event.transport.destinationAddress : event.transport.sourceAddress;
    const key = identifier ?? address;
    const existing = gatekeeperByKey.get(key) ?? Array.from(gatekeeperByKey.values()).find((item) => item.addresses.includes(address) || (identifier && item.identifiers.includes(identifier)));
    const gatekeeper = existing ?? { id: stableId('h323-gatekeeper', key), addresses: [], identifiers: [], confidence: identifier ? 'observed' : 'inferred', evidenceRefs: [] };
    gatekeeper.addresses = unique([...gatekeeper.addresses, address, ...strings(event.correlationHints.rasAddress).map(withoutPort)]);
    gatekeeper.identifiers = unique([...gatekeeper.identifiers, ...(identifier ? [identifier] : [])]);
    pushEvidence(gatekeeper.evidenceRefs, event.id);
    gatekeeperByKey.set(key, gatekeeper);
    return gatekeeper;
  }

  for (const pair of pairs) {
    const first = pair.request ?? pair.response;
    if (!first) continue;
    const descriptor = pair.request ? RAS_PAIRS[pair.request.messageType] : undefined;
    const group = descriptor?.group ?? RESPONSE_GROUPS.get(pair.response?.messageType ?? '')?.group;
    if (!group) continue;
    const requestSide = Boolean(pair.request);
    const endpoint = endpointFor(pair.request ?? pair.response!, pair.request ? true : false);
    const gatekeeper = gatekeeperFor(pair.request ?? pair.response!, requestSide);
    const aliases = aliasesOf(pair.request ?? pair.response!);
    if (group === 'discovery') {
      result.events.push({ id: stableId('h323-business-event', `discovery:${pair.evidenceRefs.join(',')}`), kind: 'discovery', timestamp: pair.response?.timestamp ?? first.timestamp, summary: pair.outcome === 'confirm' ? 'Gatekeeper discovery confirmed' : pair.outcome === 'reject' ? 'Gatekeeper discovery rejected' : 'Gatekeeper discovery partially observed', status: pair.outcome, objectId: gatekeeper.id, evidenceRefs: pair.evidenceRefs });
      continue;
    }
    if (group !== 'registration' && group !== 'unregistration') continue;
    const existing = result.registrations.find((registration) => registration.status !== 'unregistered'
      && (registration.endpointId === endpoint.id || registration.aliases.some((alias) => aliases.includes(alias)))
      && registration.gatekeeperId === gatekeeper.id);
    const requestSeq = number(first.correlationHints.requestSeqNum);
    if (group === 'unregistration') {
      const target = existing ?? {
        id: stableId('h323-registration', `${endpoint.id}:${gatekeeper.id}:${first.id}`), endpointId: endpoint.id, gatekeeperId: gatekeeper.id,
        endpointLabel: endpointName(endpoint, first.transport.sourceAddress), gatekeeperLabel: gatekeeper.identifiers[0] ?? gatekeeper.addresses[0] ?? 'unknown', aliases,
        status: 'unknown', result: 'unknown', requestSeqNums: [], evidenceRefs: [], refreshEvidenceRefs: [],
      } satisfies H323Registration;
      if (!result.registrations.includes(target)) result.registrations.push(target);
      target.unregisteredAt = pair.response?.timestamp ?? first.timestamp;
      target.status = pair.outcome === 'confirm' ? 'unregistered' : 'partial';
      target.result = pair.outcome === 'confirm' ? 'unregistered' : pair.outcome === 'reject' ? 'rejected' : 'partial';
      target.reason = text(pair.response?.correlationHints.rejectReason) ?? text(pair.response?.correlationHints.reason);
      pushEvidence(target.evidenceRefs, ...pair.evidenceRefs);
      result.events.push({ id: stableId('h323-business-event', `unregistration:${pair.evidenceRefs.join(',')}`), kind: 'unregistration', timestamp: target.unregisteredAt, summary: 'Endpoint unregistration observed', status: target.status, objectId: target.id, evidenceRefs: pair.evidenceRefs });
      continue;
    }
    const keepAlive = pair.request?.correlationHints.keepAlive === true;
    const registration = existing ?? {
      id: stableId('h323-registration', `${endpoint.id}:${gatekeeper.id}:${first.id}`), endpointId: endpoint.id, gatekeeperId: gatekeeper.id,
      endpointLabel: endpointName(endpoint, first.transport.sourceAddress), gatekeeperLabel: gatekeeper.identifiers[0] ?? gatekeeper.addresses[0] ?? 'unknown', aliases,
      status: 'registering', result: 'partial', requestSeqNums: [], evidenceRefs: [], refreshEvidenceRefs: [],
    } satisfies H323Registration;
    if (!result.registrations.includes(registration)) result.registrations.push(registration);
    if (requestSeq !== undefined) registration.requestSeqNums = uniqueNumbers([...registration.requestSeqNums, requestSeq]);
    if (existing || keepAlive) {
      registration.lastRefreshedAt = first.timestamp;
      pushEvidence(registration.refreshEvidenceRefs, ...pair.evidenceRefs);
      result.events.push({ id: stableId('h323-business-event', `refresh:${pair.evidenceRefs.join(',')}`), kind: 'registration-refresh', timestamp: first.timestamp, summary: 'Registration refresh observed', status: pair.outcome, objectId: registration.id, evidenceRefs: pair.evidenceRefs });
    }
    if (pair.outcome === 'confirm') {
      registration.status = 'registered';
      registration.result = 'confirmed';
      registration.registeredAt ??= pair.response?.timestamp ?? first.timestamp;
    } else if (pair.outcome === 'reject') {
      registration.status = 'rejected';
      registration.result = 'rejected';
      registration.reason = text(pair.response?.correlationHints.rejectReason) ?? text(pair.response?.correlationHints.reason);
    } else if (registration.result !== 'confirmed') {
      registration.status = 'partial';
      registration.result = 'partial';
    }
    pushEvidence(registration.evidenceRefs, ...pair.evidenceRefs);
    if (!existing && !keepAlive) result.events.push({ id: stableId('h323-business-event', `registration:${pair.evidenceRefs.join(',')}`), kind: 'registration', timestamp: registration.registeredAt ?? first.timestamp, summary: 'Endpoint registration observed', status: registration.status, objectId: registration.id, evidenceRefs: pair.evidenceRefs });
  }

  const segments = buildCallSegments(events);
  const groups = mergeSegments(segments, result.issues);
  result.calls = groups.map((group) => makeCall(group, events, pairs)).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
  result.capabilitySets = buildH323CapabilitySets(events, (event) => associateH245ToCall(event, result.calls)?.id);
  result.mediaSessions = buildMediaSessions(events, result.calls, flows, result.issues);
  for (const session of result.mediaSessions) {
    const matchingCapabilities = acknowledgedCapabilitiesForSession(result.capabilitySets, session)
      .filter((capability) => capabilitiesMatchCodec(capability, session.mediaKind, session.codec));
    for (const capability of matchingCapabilities) {
      for (const set of result.capabilitySets.filter((candidate) => candidate.capabilities.includes(capability))) {
        pushEvidence(session.evidenceRefs, ...set.evidenceRefs);
      }
    }
  }
  result.bindings = mediaBindings(result.mediaSessions, flows, result.capabilitySets);
  result.endpoints = Array.from(new Set(endpointByKey.values())).sort((a, b) => a.id.localeCompare(b.id));
  result.gatekeepers = Array.from(new Set(gatekeeperByKey.values())).sort((a, b) => a.id.localeCompare(b.id));
  for (const call of result.calls) {
    result.events.push({ id: stableId('h323-business-event', `call:${call.id}`), kind: 'call', timestamp: call.startedAt, summary: `${call.caller} → ${call.callee}`, status: call.status, objectId: call.id, evidenceRefs: call.evidenceRefs });
  }
  for (const session of result.mediaSessions) {
    result.events.push({ id: stableId('h323-business-event', `media:${session.id}`), kind: 'media', timestamp: events.find((event) => event.id === session.evidenceRefs[0])?.timestamp ?? '', summary: `${session.mediaKind}:${session.codec}`, status: session.acknowledgement, objectId: session.id, evidenceRefs: session.evidenceRefs });
  }
  result.events.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
  return result;
}

export function restoreManualBindings(bindings: MediaBinding[], flows: RtpFlow[], inputSnapshot: string, observedBindings: MediaBinding[] = []): MediaBinding[] {
  const flowKeys = new Set(flows.map((flow) => fiveTupleKey(flow.fiveTuple)));
  return bindings.map((binding) => {
    if (binding.source !== 'manual') return binding;
    const callContextValid = !binding.callId || observedBindings.some((observed) => observed.flowKey === binding.flowKey
      && observed.ssrc === binding.ssrc && observed.callId === binding.callId && observed.status !== 'unknown' && observed.status !== 'stale'
      && (binding.segmentId === undefined || observed.segmentId === binding.segmentId));
    const valid = binding.inputSnapshot === inputSnapshot && flowKeys.has(binding.flowKey) && callContextValid;
    return { ...binding, status: valid ? 'manual' : 'stale', reviewReason: valid ? undefined : 'stale-input' };
  });
}
