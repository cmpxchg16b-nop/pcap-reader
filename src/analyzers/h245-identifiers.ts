export const H264_GENERIC_CAPABILITY_OID = '0.0.8.241.0.0.1';

/** ITU H.245 annexes and codec-specific recommendations; unknown identifiers remain opaque evidence. */
const GENERIC_CAPABILITY_CODECS: Record<string, string> = {
  [H264_GENERIC_CAPABILITY_OID]: 'H264',
  '0.0.8.245.1.0.0': 'MPEG4', // H.245 Annex E: ISO/IEC 14496-2 (MPEG-4 Part 2)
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

const H264_PARAMETER_NAMES: Record<number, string> = {
  3: 'customMaxMBPS', 4: 'customMaxFS', 5: 'customMaxDPB', 6: 'customMaxBRandCPB', 41: 'profile', 42: 'level',
};

export function codecForGenericCapabilityIdentifier(oid: string): string | undefined {
  return GENERIC_CAPABILITY_CODECS[oid];
}

export function h264PacketizationMode(oid: string): number | undefined {
  return H264_PACKETIZATION_MODES[oid];
}

export function h264ParameterName(identifier: number): string | undefined {
  return H264_PARAMETER_NAMES[identifier];
}

export function formatH264Profile(value: number): string {
  const profiles: Array<[number, string]> = [
    [64, 'Baseline'], [32, 'Main'], [16, 'Extended'], [8, 'High'],
    [4, 'High10'], [2, 'High4:2:2'], [1, 'High4:4:4'],
  ];
  const names = profiles.filter(([bit]) => (value & bit) !== 0).map(([, name]) => name);
  return names.length > 0 ? `${names.join('|')} (${value})` : String(value);
}
