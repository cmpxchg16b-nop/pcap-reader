import assert from 'node:assert/strict';
import test from 'node:test';
import type { JsonValue } from '../src/analyzers/types';
import { H264_GENERIC_CAPABILITY_OID } from '../src/analyzers/h245-identifiers';
import {
  H323_DISPLAY_FORMAT_OVERRIDES,
  formatNetworkAddress,
} from '../src/components/h323-display';
import { resolveDisplayValue, valueAtJsonPath } from '../src/components/json-display';
import { decodePerMessage } from '../src/parsers/per';
import data from './h323-fixture-data.json';

interface LocatedValue {
  path: string[];
  value: JsonValue;
}

function locate(root: JsonValue, predicate: (path: readonly string[], value: JsonValue) => boolean): LocatedValue {
  function visit(value: JsonValue, path: string[]): LocatedValue | undefined {
    if (predicate(path, value)) return { path, value };
    const entries = Array.isArray(value)
      ? value.map((item, index): [string, JsonValue] => [String(index), item])
      : value !== null && typeof value === 'object' ? Object.entries(value) : [];
    for (const [key, child] of entries) {
      const result = visit(child, [...path, key]);
      if (result) return result;
    }
    return undefined;
  }
  const result = visit(root, []);
  assert.ok(result, 'Expected value was not found in the decoded message.');
  return result;
}

function display(root: JsonValue, path: readonly string[]): string {
  const value = valueAtJsonPath(root, path);
  assert.ok(value !== undefined, `No value at ${path.join('.')}`);
  return resolveDisplayValue(value, path, root, H323_DISPLAY_FORMAT_OVERRIDES);
}

test('network address display handles IPv4 and canonical IPv6 text', () => {
  assert.equal(formatNetworkAddress({ $octets: 'c0a801e0' }, { path: [], root: null, rawValue: '{1}' }), '192.168.1.224');
  assert.equal(formatNetworkAddress({ $octets: '20010db8000000000000000000000001' }, { path: [], root: null, rawValue: '{1}' }), '2001:db8::1');
  assert.equal(formatNetworkAddress({ $octets: '00000000000000000000000000000000' }, { path: [], root: null, rawValue: '{1}' }), '::');
  assert.equal(formatNetworkAddress({ $octets: '0102' }, { path: [], root: null, rawValue: '{1}' }), undefined);
  assert.equal(formatNetworkAddress({ $octets: 'not-hex' }, { path: [], root: null, rawValue: '{1}' }), undefined);
});

test('real H245 TCS fields resolve protocol, capability and context-sensitive H264 parameters', () => {
  const decoded = decodePerMessage(
    'MULTIMEDIA-SYSTEM-CONTROL',
    'MultimediaSystemControlMessage',
    Uint8Array.from(Buffer.from(data.h245.capabilityTcs, 'hex')),
  ) as JsonValue;
  const root: JsonValue = { message: decoded };

  const protocol = locate(root, (path, value) => path.at(-1) === 'protocolIdentifier' && value === '0.0.8.245.0.15');
  assert.equal(display(root, protocol.path), 'H.245 version 15');

  const capability = locate(root, (path, value) => path.at(-2) === 'capabilityIdentifier' && value === H264_GENERIC_CAPABILITY_OID);
  assert.equal(display(root, capability.path), 'H.264 generic capability');

  const profileIdentifier = locate(root, (path, value) => path.at(-2) === 'parameterIdentifier' && value === 41);
  assert.equal(display(root, profileIdentifier.path), 'profile');
  const profileValuePath = [...profileIdentifier.path.slice(0, -2), 'parameterValue', '1'];
  assert.equal(valueAtJsonPath(root, profileValuePath), 64);
  assert.equal(display(root, profileValuePath), 'Baseline (64)');

  const maxFrameSize = locate(root, (path, value) => path.at(-2) === 'parameterIdentifier' && value === 4);
  assert.equal(display(root, maxFrameSize.path), 'customMaxFS');
});

test('OID and parameter fallbacks do not guess for unknown capabilities', () => {
  const root: JsonValue = {
    message: ['request', ['terminalCapabilitySet', { protocolIdentifier: '1.2.3.4' }]],
    capability: ['genericVideoCapability', {
      capabilityIdentifier: ['standard', '1.2.3.4'],
      collapsing: [{ parameterIdentifier: ['standard', 41], parameterValue: ['unsignedMin', 64] }],
    }],
    payload: ['oid', '1.2.3.4'],
  };
  assert.equal(display(root, ['message', '1', '1', 'protocolIdentifier']), '"1.2.3.4"');
  assert.equal(display(root, ['capability', '1', 'capabilityIdentifier', '1']), '"1.2.3.4"');
  assert.equal(display(root, ['capability', '1', 'collapsing', '0', 'parameterIdentifier', '1']), '41');
  assert.equal(display(root, ['capability', '1', 'collapsing', '0', 'parameterValue', '1']), '64');
  assert.equal(display(root, ['payload', '1']), '"1.2.3.4"');
});

test('H241 packetization OIDs and Q931 numeric codes have readable display values', () => {
  const root: JsonValue = {
    mediaPacketization: { rtpPayloadType: [{ payloadDescriptor: ['oid', '0.0.8.241.0.0.0.1'], payloadType: 109 }] },
    q931: { messageTypeCode: 5, informationElements: [{ id: 0x7e }, { id: 0x08 }] },
    cause: 16,
    ordinary: 5,
  };
  assert.equal(display(root, ['mediaPacketization', 'rtpPayloadType', '0', 'payloadDescriptor', '1']), 'H.264 non-interleaved packetization (mode 1)');
  assert.equal(display(root, ['q931', 'messageTypeCode']), 'SETUP (0x05)');
  assert.equal(display(root, ['q931', 'informationElements', '0', 'id']), 'User-user (0x7E)');
  assert.equal(display(root, ['q931', 'informationElements', '1', 'id']), 'Cause (0x08)');
  assert.equal(display(root, ['cause']), 'Normal call clearing (16)');
  assert.equal(display(root, ['ordinary']), '5');
});


test('RAS ARQ and RRQ reuse protocol, transport address and GUID formatting', () => {
  const arq: JsonValue = { message: decodePerMessage(
    'H323-MESSAGES', 'RasMessage', Uint8Array.from(Buffer.from(data.ras.arq, 'hex')),
  ) as JsonValue };
  const destination = locate(arq, (path) => path.at(-1) === 'destCallSignalAddress');
  assert.equal(display(arq, destination.path), '192.168.1.147:1720');
  const source = locate(arq, (path) => path.at(-1) === 'srcCallSignalAddress');
  assert.equal(display(arq, source.path), '192.168.1.224:44402');
  const callIdentifier = locate(arq, (path) => path.at(-1) === 'callIdentifier');
  assert.equal(display(arq, callIdentifier.path), '00112233-4455-6677-8899-aabbccddeeff');

  const rrq: JsonValue = { message: decodePerMessage(
    'H323-MESSAGES', 'RasMessage', Uint8Array.from(Buffer.from(data.ras.rrq, 'hex')),
  ) as JsonValue };
  const protocol = locate(rrq, (path, value) => path.at(-1) === 'protocolIdentifier' && value === '0.0.8.2250.0.7');
  assert.equal(display(rrq, protocol.path), 'H.225.0 version 7');
  const addresses = locate(rrq, (path) => path.at(-1) === 'callSignalAddress');
  assert.equal(display(rrq, addresses.path), '192.168.1.147:1720');
});

test('H225 SETUP and other H245 messages use the same semantic rules', () => {
  const setup: JsonValue = { h323: decodePerMessage(
    'H323-MESSAGES', 'H323-UserInformation', Uint8Array.from(Buffer.from(data.h225.setup, 'hex')),
  ) as JsonValue };
  const h245Address = locate(setup, (path) => path.at(-1) === 'h245Address');
  assert.equal(display(setup, h245Address.path), '192.168.1.224:11000');
  const callIdentifier = locate(setup, (path) => path.at(-1) === 'callIdentifier');
  assert.equal(display(setup, callIdentifier.path), '00112233-4455-6677-8899-aabbccddeeff');

  const msd: JsonValue = { message: decodePerMessage(
    'MULTIMEDIA-SYSTEM-CONTROL', 'MultimediaSystemControlMessage', Uint8Array.from(Buffer.from(data.h245.msd, 'hex')),
  ) as JsonValue };
  const terminalType = locate(msd, (path) => path.at(-1) === 'terminalType');
  assert.equal(display(msd, terminalType.path), String(terminalType.value));

  const msdAck: JsonValue = { message: decodePerMessage(
    'MULTIMEDIA-SYSTEM-CONTROL', 'MultimediaSystemControlMessage', Uint8Array.from(Buffer.from(data.h245.msdAck, 'hex')),
  ) as JsonValue };
  const decision = locate(msdAck, (path) => path.at(-2) === 'decision' && path.at(-1) === '0');
  assert.ok(decision.value === 'master' || decision.value === 'slave');
  assert.equal(display(msdAck, decision.path), JSON.stringify(decision.value));
});

test('transport and OID formatting covers IPv6 and nested security fields', () => {
  const root: JsonValue = {
    h245Address: ['ip6Address', { ip: { $octets: '20010db8000000000000000000000001' }, port: 1720 }],
    security: { algorithmOID: '1.3.14.3.2.26', unknownOID: '1.2.3.4.5' },
  };
  assert.equal(display(root, ['h245Address']), '[2001:db8::1]:1720');
  assert.equal(display(root, ['h245Address', '1', 'ip']), '2001:db8::1');
  assert.equal(display(root, ['security', 'algorithmOID']), 'SHA-1');
  assert.equal(display(root, ['security', 'unknownOID']), '"1.2.3.4.5"');
});


test('H245 Annex E OID maps to MPEG-4 Part 2, not H265', () => {
  const root: JsonValue = { capability: ['genericVideoCapability', { capabilityIdentifier: ['standard', '0.0.8.245.1.0.0'] }] };
  assert.equal(display(root, ['capability', '1', 'capabilityIdentifier', '1']), 'MPEG-4 Part 2 generic capability');
});
