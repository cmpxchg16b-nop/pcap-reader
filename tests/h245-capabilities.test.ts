import assert from 'node:assert/strict';
import test from 'node:test';
import { describeH245MediaCapability, H264_GENERIC_CAPABILITY_OID, rtpPayloadTypeFromParameters } from '../src/analyzers/h245-capabilities';

test('standard GenericCapability OIDs identify common RTC/VoIP codecs without name guessing', () => {
  const scenarios = [
    [H264_GENERIC_CAPABILITY_OID, 'genericVideoCapability', 'video', 'H264'],
    ['0.0.8.245.1.0.0', 'genericVideoCapability', 'video', 'MPEG4'],
    ['0.0.7.7221.1.1.0', 'genericAudioCapability', 'audio', 'G7221'],
    ['0.0.8.245.1.1.0', 'genericAudioCapability', 'audio', 'AAC'],
    ['0.0.8.245.1.1.1', 'genericAudioCapability', 'audio', 'AMR'],
    ['0.0.8.245.1.1.5', 'genericAudioCapability', 'audio', 'AAC'],
    ['0.0.8.245.1.1.7', 'genericAudioCapability', 'audio', 'L16'],
    ['0.0.8.245.1.1.9', 'genericAudioCapability', 'audio', 'AMR'],
    ['0.0.8.245.1.1.10', 'genericAudioCapability', 'audio', 'AMR-WB'],
    ['0.0.8.245.1.1.11', 'genericAudioCapability', 'audio', 'ILBC'],
    ['0.0.8.245.1.1.13', 'genericAudioCapability', 'audio', 'CN'],
  ] as const;
  for (const [oid, capability, kind, expected] of scenarios) {
    const description = describeH245MediaCapability([capability, { capabilityIdentifier: ['standard', oid] }], kind);
    assert.equal(description.codec, expected, oid);
    assert.equal(description.capabilityIdentifier, oid);
    assert.equal(description.capabilityIdentifierKind, 'standard');
  }
});

test('unknown generic OIDs stay opaque and never fall back to H264', () => {
  const description = describeH245MediaCapability(['genericVideoCapability', {
    capabilityIdentifier: ['standard', '1.2.3.4.5'],
  }], 'video');
  assert.equal(description.codec, 'genericVideoCapability');
  assert.equal(description.capabilityIdentifier, '1.2.3.4.5');
});

test('H241 packetization OIDs retain their RTP payload type and mode', () => {
  for (const [suffix, mode] of [[0, 0], [1, 1], [2, 2]] as const) {
    const result = rtpPayloadTypeFromParameters(['rtpPayloadType', {
      payloadDescriptor: ['oid', `0.0.8.241.0.0.0.${suffix}`], payloadType: 109,
    }]);
    assert.equal(result.payloadType, 109);
    assert.deepEqual(result.codecParameters, [`packetization-mode=${mode}`]);
  }
});
