import type { JsonValue } from '../analyzers/types';
import {
  codecForGenericCapabilityIdentifier,
  formatH264Profile,
  h264PacketizationMode,
  h264ParameterName,
} from '../analyzers/h245-identifiers';
import { h323TransportAddress } from '../parsers/h323';
import type { PerValue } from '../parsers/per';
import { Q931_MESSAGE_TYPES } from '../parsers/q931';
import {
  any,
  anyDepth,
  valueAtJsonPath,
} from './json-display';
import type { DisplayFormatOverride, DisplayValueContext, DisplayValueFormatter, ScalarFormatOverride } from './json-display';

const CODEC_LABELS: Record<string, string> = {
  H264: 'H.264', MPEG4: 'MPEG-4 Part 2', G7221: 'G.722.1', 'AMR-WB': 'AMR-WB', AAC: 'AAC', AMR: 'AMR', L16: 'L16', ILBC: 'iLBC', CN: 'Comfort noise',
};

const STANDARD_OID_LABELS: Record<string, string> = {
  '1.2.840.113549.1.1.1': 'RSA encryption',
  '1.2.840.113549.1.1.5': 'SHA-1 with RSA encryption',
  '1.2.840.113549.1.1.11': 'SHA-256 with RSA encryption',
  '1.2.840.113549.1.3.1': 'Diffie-Hellman key agreement',
  '1.2.840.113549.2.5': 'MD5',
  '1.2.840.113549.3.7': 'Triple DES-CBC',
  '1.2.840.10046.2.1': 'Diffie-Hellman public key',
  '1.3.14.3.2.26': 'SHA-1',
  '2.16.840.1.101.3.4.1.2': 'AES-128-CBC',
  '2.16.840.1.101.3.4.1.22': 'AES-192-CBC',
  '2.16.840.1.101.3.4.1.42': 'AES-256-CBC',
  '2.16.840.1.101.3.4.2.1': 'SHA-256',
};

const TRANSPORT_ADDRESS_FIELDS = [
  'alternativeAddress', 'callSignalAddress', 'callSignalingAddress', 'destCallSignalAddress', 'h245Address',
  'localAreaAddress', 'mediaChannel', 'mediaControlChannel', 'multicastAddress', 'rasAddress', 'recvAddress',
  'replyAddress', 'sendAddress', 'signalAddress', 'sourceCallSignalAddress', 'srcCallSignalAddress', 'transport',
  'transportID', 'unicastAddress',
] as const;

const Q931_CAUSES: Record<number, string> = {
  1: 'Unallocated number', 2: 'No route to specified transit network', 3: 'No route to destination',
  6: 'Channel unacceptable', 7: 'Call awarded and being delivered in an established channel', 8: 'Preemption',
  9: 'Preemption — circuit reserved for reuse', 16: 'Normal call clearing', 17: 'User busy', 18: 'No user responding',
  19: 'No answer from user (user alerted)', 20: 'Subscriber absent', 21: 'Call rejected', 22: 'Number changed',
  23: 'Redirection to new destination', 26: 'Non-selected user clearing', 27: 'Destination out of order',
  28: 'Invalid number format (address incomplete)', 29: 'Facility rejected', 30: 'Response to STATUS ENQUIRY',
  31: 'Normal, unspecified', 34: 'No circuit/channel available', 38: 'Network out of order', 41: 'Temporary failure',
  42: 'Switching equipment congestion', 43: 'Access information discarded', 44: 'Requested circuit/channel not available',
  47: 'Resources unavailable, unspecified', 49: 'Quality of service unavailable', 50: 'Requested facility not subscribed',
  57: 'Bearer capability not authorized', 58: 'Bearer capability not presently available',
  63: 'Service or option not available, unspecified', 65: 'Bearer capability not implemented', 66: 'Channel type not implemented',
  69: 'Requested facility not implemented', 70: 'Only restricted digital information bearer capability is available',
  79: 'Service or option not implemented, unspecified', 81: 'Invalid call reference value', 82: 'Identified channel does not exist',
  83: 'A suspended call exists, but this call identity does not', 84: 'Call identity in use', 85: 'No call suspended',
  86: 'Call having the requested call identity has been cleared', 88: 'Incompatible destination',
  91: 'Invalid transit network selection', 95: 'Invalid message, unspecified', 96: 'Mandatory information element is missing',
  97: 'Message type non-existent or not implemented', 98: 'Message not compatible with call state',
  99: 'Information element non-existent or not implemented', 100: 'Invalid information element contents',
  101: 'Message not compatible with call state', 102: 'Recovery on timer expiry', 111: 'Protocol error, unspecified',
  127: 'Interworking, unspecified',
};

const Q931_INFORMATION_ELEMENTS: Record<number, string> = {
  0x04: 'Bearer capability', 0x08: 'Cause', 0x14: 'Call state', 0x18: 'Channel identification', 0x1c: 'Facility',
  0x20: 'Progress indicator', 0x27: 'Network-specific facilities', 0x28: 'Display', 0x29: 'Date/time',
  0x2c: 'Keypad facility', 0x32: 'Signal', 0x4c: 'Connected number', 0x6c: 'Calling party number',
  0x6d: 'Calling party subaddress', 0x70: 'Called party number', 0x71: 'Called party subaddress',
  0x74: 'Redirecting number', 0x76: 'Redirection number', 0x78: 'Transit network selection',
  0x79: 'Restart indicator', 0x7c: 'Low layer compatibility', 0x7d: 'High layer compatibility',
  0x7e: 'User-user', 0x7f: 'Escape for extension',
};

function object(value: JsonValue | undefined): Record<string, JsonValue> | undefined {
  return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, JsonValue> : undefined;
}

function choice(value: JsonValue | undefined): [string, JsonValue] | undefined {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string'
    ? [value[0], value[1]] : undefined;
}

function octets(value: JsonValue): Uint8Array | undefined {
  const hex = object(value)?.$octets;
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return undefined;
  return Uint8Array.from(hex.match(/.{2}/g) ?? [], (pair) => Number.parseInt(pair, 16));
}

const PER_OCTETS_PATTERN = {
  type: 'object', exact: true, properties: { $octets: { type: 'string' } },
} as const;

/** PER octet strings are raw leaf bytes, not expandable objects with implementation-specific keys. */
export const H323_SCALAR_FORMAT_OVERRIDES: readonly ScalarFormatOverride[] = [
  [PER_OCTETS_PATTERN, (value, context) => {
    const hex = object(value)?.$octets;
    return typeof hex === 'string' && hex.length % 2 === 0 && /^[0-9a-f]*$/i.test(hex)
      ? `0x${hex.toUpperCase()}` : context.rawValue;
  }],
];

function ipv6Text(bytes: Uint8Array): string {
  const words: number[] = [];
  for (let index = 0; index < 16; index += 2) words.push((bytes[index] << 8) | bytes[index + 1]);
  let bestStart = -1;
  let bestLength = 0;
  for (let index = 0; index < words.length;) {
    if (words[index] !== 0) { index += 1; continue; }
    let end = index;
    while (end < words.length && words[end] === 0) end += 1;
    if (end - index > bestLength) { bestStart = index; bestLength = end - index; }
    index = end;
  }
  if (bestLength < 2) return words.map((word) => word.toString(16)).join(':');
  const left = words.slice(0, bestStart).map((word) => word.toString(16)).join(':');
  const right = words.slice(bestStart + bestLength).map((word) => word.toString(16)).join(':');
  return `${left}::${right}`;
}

export const formatNetworkAddress: DisplayValueFormatter = (value) => {
  const bytes = octets(value);
  if (bytes?.length === 4) return Array.from(bytes).join('.');
  if (bytes?.length === 16) return ipv6Text(bytes);
  return undefined;
};

function canonicalTransportAddress(value: string): string {
  const separator = value.lastIndexOf(':');
  if (separator <= 0 || value.indexOf(':') === separator) return value;
  const address = value.slice(0, separator);
  const words = address.split(':');
  if (words.length !== 8 || !words.every((word) => /^[0-9a-f]{1,4}$/i.test(word))) return value;
  const bytes = new Uint8Array(16);
  words.forEach((word, index) => {
    const parsed = Number.parseInt(word, 16);
    bytes[index * 2] = parsed >> 8;
    bytes[index * 2 + 1] = parsed & 0xff;
  });
  return `[${ipv6Text(bytes)}]${value.slice(separator)}`;
}

/** Applies to TransportAddress in RAS, H.225 and H.245, including arrays of addresses. */
export const formatTransportAddress: DisplayValueFormatter = (value) => {
  if (Array.isArray(value) && !choice(value)) {
    const addresses = value.map((item) => h323TransportAddress(item as PerValue));
    if (addresses.length > 0 && addresses.every((address): address is string => address !== null)) {
      return addresses.map(canonicalTransportAddress).join(', ');
    }
  }
  const address = h323TransportAddress(value as PerValue);
  return address === null ? undefined : canonicalTransportAddress(address);
};

function uuidFromHex(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toLowerCase();
}

export const formatGuid: DisplayValueFormatter = (value) => {
  if (typeof value === 'string') {
    const match = /^(?:0x)?([0-9a-f]{32})$/i.exec(value);
    return match ? uuidFromHex(match[1]) : undefined;
  }
  const bytes = octets(object(value)?.guid ?? value);
  return bytes?.length === 16 ? uuidFromHex(Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')) : undefined;
};

export const formatProtocolIdentifier: DisplayValueFormatter = (value) => {
  if (typeof value !== 'string') return undefined;
  const match = /^0\.0\.8\.(2250|245)\.0\.(\d+)$/.exec(value);
  if (!match) return undefined;
  return `${match[1] === '2250' ? 'H.225.0' : 'H.245'} version ${match[2]}`;
};

export const formatGenericCapabilityOid: DisplayValueFormatter = (value) => {
  if (typeof value !== 'string') return undefined;
  const codec = codecForGenericCapabilityIdentifier(value);
  return codec ? `${CODEC_LABELS[codec] ?? codec} generic capability` : undefined;
};

export const formatPacketizationOid: DisplayValueFormatter = (value) => {
  if (typeof value !== 'string') return undefined;
  const mode = h264PacketizationMode(value);
  if (mode === undefined) return undefined;
  const modeName = ['single NAL unit', 'non-interleaved', 'interleaved'][mode];
  return `H.264 ${modeName} packetization (mode ${mode})`;
};

/** Recognizes known OIDs at any field path; unknown identifiers remain opaque evidence. */
export const formatKnownOid: DisplayValueFormatter = (value, context) => {
  if (typeof value !== 'string') return undefined;
  return STANDARD_OID_LABELS[value]
    ?? formatProtocolIdentifier(value, context)
    ?? formatGenericCapabilityOid(value, context)
    ?? formatPacketizationOid(value, context);
};

function enclosingGenericCodec(context: DisplayValueContext): string | undefined {
  for (let length = context.path.length - 2; length >= 0; length -= 1) {
    const ancestor = object(valueAtJsonPath(context.root, context.path.slice(0, length)));
    const identifier = choice(ancestor?.capabilityIdentifier);
    if (identifier?.[0] !== 'standard' || typeof identifier[1] !== 'string') continue;
    return codecForGenericCapabilityIdentifier(identifier[1]);
  }
  return undefined;
}

function genericParameter(context: DisplayValueContext): { codec?: string; identifier?: number } {
  const parameter = object(valueAtJsonPath(context.root, context.path.slice(0, -2)));
  const identifier = choice(parameter?.parameterIdentifier);
  return {
    codec: enclosingGenericCodec(context),
    identifier: identifier?.[0] === 'standard' && typeof identifier[1] === 'number' ? identifier[1] : undefined,
  };
}

export const formatStandardParameterIdentifier: DisplayValueFormatter = (value, context) => {
  if (typeof value !== 'number' || enclosingGenericCodec(context) !== 'H264') return undefined;
  return h264ParameterName(value);
};

export const formatStandardParameterValue: DisplayValueFormatter = (value, context) => {
  if (typeof value !== 'number') return undefined;
  const parameter = genericParameter(context);
  if (parameter.codec === 'H264' && parameter.identifier === 41) return formatH264Profile(value);
  return undefined;
};

export const formatQ931MessageType: DisplayValueFormatter = (value) => {
  if (typeof value !== 'number') return undefined;
  const name = Q931_MESSAGE_TYPES[value];
  return name ? `${name} (0x${value.toString(16).padStart(2, '0').toUpperCase()})` : undefined;
};

export const formatQ931Cause: DisplayValueFormatter = (value) => {
  if (typeof value !== 'number') return undefined;
  const cause = Q931_CAUSES[value];
  return cause ? `${cause} (${value})` : undefined;
};

export const formatQ931InformationElement: DisplayValueFormatter = (value) => {
  if (typeof value !== 'number') return undefined;
  const name = Q931_INFORMATION_ELEMENTS[value];
  return name ? `${name} (0x${value.toString(16).padStart(2, '0').toUpperCase()})` : undefined;
};

const TRANSPORT_ADDRESS_RULES: readonly DisplayFormatOverride[] = TRANSPORT_ADDRESS_FIELDS.map(
  (field): DisplayFormatOverride => [[anyDepth, field], formatTransportAddress],
);

/** Message-type agnostic. The final rule only recognizes known OIDs and otherwise falls back to raw text. */
export const H323_DISPLAY_FORMAT_OVERRIDES: readonly DisplayFormatOverride[] = [
  ...TRANSPORT_ADDRESS_RULES,
  [[anyDepth, 'ip'], formatNetworkAddress],
  [[anyDepth, 'network'], formatNetworkAddress],
  [[anyDepth, 'route', any], formatNetworkAddress],
  [[anyDepth, 'callIdentifier'], formatGuid],
  [[anyDepth, 'conferenceID'], formatGuid],
  [[anyDepth, 'guid'], formatGuid],
  [[anyDepth, 'protocolIdentifier'], formatKnownOid],
  [[anyDepth, 'capabilityIdentifier', '1'], formatKnownOid],
  [[anyDepth, 'payloadDescriptor', '1'], formatKnownOid],
  [[anyDepth, 'parameterIdentifier', '1'], formatStandardParameterIdentifier],
  [[anyDepth, 'parameterValue', '1'], formatStandardParameterValue],
  [['q931', 'messageTypeCode'], formatQ931MessageType],
  [['q931', 'informationElements', any, 'id'], formatQ931InformationElement],
  [['cause'], formatQ931Cause],
  [[anyDepth], formatKnownOid],
];
