export interface ParsedNetworkAddress {
  family: 4 | 6;
  bytes: Uint8Array;
}

function parseIpv4Text(value: string): Uint8Array | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const bytes = new Uint8Array(4);
  for (let index = 0; index < parts.length; index += 1) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(parts[index])) return null;
    const octet = Number(parts[index]);
    if (octet > 255) return null;
    bytes[index] = octet;
  }
  return bytes;
}

function wordsToBytes(words: number[]): Uint8Array {
  const bytes = new Uint8Array(16);
  words.forEach((word, index) => {
    bytes[index * 2] = word >> 8;
    bytes[index * 2 + 1] = word & 0xff;
  });
  return bytes;
}

function parseIpv6Text(value: string): Uint8Array | null {
  const input = value.trim();
  if (!input || input.includes('%') || (input.match(/::/g)?.length ?? 0) > 1) return null;
  const compressed = input.includes('::');
  const [head, tail = ''] = compressed ? input.split('::') : [input, ''];
  const headParts = head ? head.split(':') : [];
  const tailParts = tail ? tail.split(':') : [];
  if ([...headParts, ...tailParts].some((part) => !part)) return null;

  function parseParts(parts: string[], allowIpv4: boolean): number[] | null {
    const words: number[] = [];
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (part.includes('.')) {
        if (!allowIpv4 || index !== parts.length - 1) return null;
        const ipv4 = parseIpv4Text(part);
        if (!ipv4) return null;
        words.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
        words.push(Number.parseInt(part, 16));
      }
    }
    return words;
  }

  const headWords = parseParts(headParts, !compressed);
  const tailWords = parseParts(tailParts, true);
  if (!headWords || !tailWords) return null;
  const count = headWords.length + tailWords.length;
  if (compressed ? count >= 8 : count !== 8) return null;
  const words = compressed
    ? [...headWords, ...Array.from({ length: 8 - count }, () => 0), ...tailWords]
    : headWords;
  return wordsToBytes(words);
}

export function parseNetworkAddress(value: string): ParsedNetworkAddress | null {
  const input = value.trim();
  const unbracketed = input.startsWith('[') && input.endsWith(']') ? input.slice(1, -1) : input;
  const ipv4 = parseIpv4Text(unbracketed);
  if (ipv4) return { family: 4, bytes: ipv4 };
  const ipv6 = parseIpv6Text(unbracketed);
  return ipv6 ? { family: 6, bytes: ipv6 } : null;
}

export function formatIpv6Address(bytes: Uint8Array): string {
  if (bytes.length !== 16) throw new TypeError('An IPv6 address must contain exactly 16 bytes.');
  const words = Array.from({ length: 8 }, (_, index) => (bytes[index * 2] << 8) | bytes[index * 2 + 1]);
  if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
    return `::ffff:${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
  }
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

export function formatNetworkAddress(bytes: Uint8Array): string | null {
  if (bytes.length === 4) return Array.from(bytes).join('.');
  if (bytes.length === 16) return formatIpv6Address(bytes);
  return null;
}

/** Accepts every RFC 4291 spelling and emits one comparison-safe RFC 5952 spelling. */
export function normalizeNetworkAddress(value: string): string {
  const parsed = parseNetworkAddress(value);
  return parsed ? formatNetworkAddress(parsed.bytes)! : value.trim();
}

export function formatEndpoint(address: string, port: number): string {
  const normalized = normalizeNetworkAddress(address);
  const unbracketed = normalized.startsWith('[') && normalized.endsWith(']') ? normalized.slice(1, -1) : normalized;
  return unbracketed.includes(':') ? `[${unbracketed}]:${port}` : `${unbracketed}:${port}`;
}

/** Removes a decimal port only when the remaining text is a valid IP literal or a bracketed endpoint. */
export function networkAddressWithoutPort(value: string): string {
  const input = value.trim();
  if (input.startsWith('[')) {
    const match = /^\[([^\]]+)]:(\d+)$/.exec(input);
    return match ? normalizeNetworkAddress(match[1]) : input;
  }
  const match = /^(.*):(\d+)$/.exec(input);
  if (!match || !parseNetworkAddress(match[1])) return input;
  return normalizeNetworkAddress(match[1]);
}
