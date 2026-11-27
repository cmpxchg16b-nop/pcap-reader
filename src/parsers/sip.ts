import { fiveTupleKey } from '../analyzers/types';
import type { MessageKind, SignallingMessage, SipCall } from '../analyzers/types';
import type { DiagnosticCollector } from './diagnostics';
import { comparePackets, packetTime, packetTimestamp } from './types';
import type { SipInput } from './types';

interface HeaderEntry {
  name: string;
  value: string;
}

interface ParsedStartLine {
  startLine: string;
  method: string;
  kind: MessageKind;
  statusCode?: number;
}

interface ParsedSip extends ParsedStartLine {
  headers: Record<string, string>;
  callId: string;
  body?: string;
}

type SipOutcome =
  | { status: 'not-sip' }
  | { status: 'invalid'; code: string; message: string }
  | { status: 'parsed'; message: ParsedSip; warnings: Array<{ code: string; message: string }> };

export type SipFrameOutcome =
  | { status: 'complete'; length: number }
  | { status: 'incomplete' }
  | { status: 'not-sip' }
  | { status: 'invalid'; code: string; message: string };

const canonicalHeaders: Record<string, string> = {
  'call-id': 'Call-ID', i: 'Call-ID',
  from: 'From', f: 'From',
  to: 'To', t: 'To',
  cseq: 'CSeq',
  via: 'Via', v: 'Via',
  contact: 'Contact', m: 'Contact',
  'content-type': 'Content-Type', c: 'Content-Type',
  'content-length': 'Content-Length', l: 'Content-Length',
};

function ascii(bytes: Uint8Array): string {
  let result = '';
  for (const byte of bytes) result += String.fromCharCode(byte);
  return result;
}

function headerBoundary(payload: Uint8Array): { headerEnd: number; bodyStart: number } | null {
  for (let index = 0; index < payload.length - 1; index += 1) {
    if (index + 3 < payload.length && payload[index] === 13 && payload[index + 1] === 10
      && payload[index + 2] === 13 && payload[index + 3] === 10) {
      return { headerEnd: index, bodyStart: index + 4 };
    }
    if (payload[index] === 10 && payload[index + 1] === 10) {
      return { headerEnd: index, bodyStart: index + 2 };
    }
  }
  return null;
}

function canonicalHeaderName(name: string): string {
  const lower = name.toLowerCase();
  return canonicalHeaders[lower] ?? lower.split('-').map((part) => part ? part[0].toUpperCase() + part.slice(1) : part).join('-');
}

function parseHeaders(lines: string[]): HeaderEntry[] | null {
  const entries: HeaderEntry[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line)) {
      const previous = entries[entries.length - 1];
      if (!previous) return null;
      previous.value = `${previous.value} ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) return null;
    const name = line.slice(0, colon).trim();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) return null;
    entries.push({ name: canonicalHeaderName(name), value: line.slice(colon + 1).trim() });
  }
  return entries;
}

function contentLength(entries: HeaderEntry[]): { value?: number; error?: string; missing: boolean } {
  const values = entries.filter((entry) => entry.name === 'Content-Length').map((entry) => entry.value.trim());
  if (values.length === 0) return { missing: true };
  if (values.some((value) => !/^\d+$/.test(value)) || new Set(values).size !== 1) {
    return { missing: false, error: 'Content-Length is not one consistent non-negative decimal integer.' };
  }
  const value = Number(values[0]);
  if (!Number.isSafeInteger(value)) return { missing: false, error: 'Content-Length exceeds the safe integer range.' };
  return { value, missing: false };
}

function isSipPort(input: SipInput): boolean {
  return input.fiveTuple.sourcePort === 5060 || input.fiveTuple.sourcePort === 5061
    || input.fiveTuple.destinationPort === 5060 || input.fiveTuple.destinationPort === 5061;
}

function firstLine(payload: Uint8Array): string {
  const firstLineEnd = payload.indexOf(10);
  return ascii(payload.subarray(0, firstLineEnd < 0 ? Math.min(payload.length, 256) : firstLineEnd)).trim();
}

function looksLikeSip(line: string): boolean {
  return /^SIP\/2\.0(?:[ \t]|$)/.test(line)
    || /^[A-Za-z][A-Za-z0-9.!%*_+`'~-]*[ \t]+(?:sips?:|\*)/.test(line);
}

function parseStartLine(startLine: string): ParsedStartLine | null {
  const request = /^([A-Z][A-Z0-9.!%*_+`'~-]{0,63})[ \t]+(?:sips?:[^ \t]+|\*)[ \t]+SIP\/2\.0$/.exec(startLine);
  const response = /^SIP\/2\.0[ \t]+(\d{3})(?:[ \t]+(.*))?$/.exec(startLine);
  if (request) return { startLine, method: request[1], kind: 'request' };
  if (!response) return null;
  const statusCode = Number(response[1]);
  return {
    startLine,
    method: `${statusCode}${response[2] ? ` ${response[2]}` : ''}`,
    statusCode,
    kind: statusCode < 200 ? 'provisional' : statusCode < 300 ? 'success' : 'error',
  };
}

function parseSip(input: SipInput): SipOutcome {
  const { payload } = input;
  if (payload.length === 0) return { status: 'not-sip' };
  const boundary = headerBoundary(payload);
  const candidate = looksLikeSip(firstLine(payload)) || isSipPort(input);
  if (!boundary) {
    return candidate
      ? { status: 'invalid', code: 'sip.invalid', message: 'SIP candidate has no complete header terminator.' }
      : { status: 'not-sip' };
  }

  const lines = ascii(payload.subarray(0, boundary.headerEnd)).split(/\r?\n/);
  const start = parseStartLine(lines.shift()?.trim() ?? '');
  if (start?.statusCode !== undefined && (start.statusCode < 100 || start.statusCode > 699)) {
    return { status: 'invalid', code: 'sip.invalid', message: `Invalid SIP response status ${start.statusCode}.` };
  }
  if (!start) {
    return candidate
      ? { status: 'invalid', code: 'sip.invalid', message: 'SIP candidate has an invalid request or status line.' }
      : { status: 'not-sip' };
  }

  const entries = lines.length > 0 ? parseHeaders(lines) : [];
  if (!entries) return { status: 'invalid', code: 'sip.invalid', message: 'SIP candidate contains a malformed or orphaned folded header.' };
  const headers: Record<string, string> = {};
  for (const entry of entries) headers[entry.name] = headers[entry.name] ? `${headers[entry.name]}, ${entry.value}` : entry.value;
  const callId = entries.find((entry) => entry.name === 'Call-ID')?.value.trim();
  if (!callId) return { status: 'invalid', code: 'sip.missingCallId', message: 'A SIP message without Call-ID cannot be grouped into a call.' };

  const remaining = payload.length - boundary.bodyStart;
  const length = contentLength(entries);
  const warnings: Array<{ code: string; message: string }> = [];
  if (length.error) return { status: 'invalid', code: 'sip.invalidContentLength', message: length.error };
  if (length.missing) {
    warnings.push({ code: 'sip.invalidContentLength', message: 'Content-Length is missing; the remaining datagram bytes were treated as the body.' });
  }
  const bodyLength = length.value ?? remaining;
  if (bodyLength > remaining) {
    return { status: 'invalid', code: 'sip.truncatedBody', message: `Content-Length declares ${bodyLength} bytes but only ${remaining} remain.` };
  }
  if (bodyLength < remaining) {
    warnings.push({ code: 'sip.trailingData', message: `${remaining - bodyLength} datagram bytes follow the declared SIP body.` });
  }
  const body = bodyLength > 0
    ? new TextDecoder('utf-8').decode(payload.subarray(boundary.bodyStart, boundary.bodyStart + bodyLength))
    : undefined;
  return {
    status: 'parsed',
    message: { ...start, headers, callId, body },
    warnings,
  };
}

/** Determines one TCP SIP frame without treating a partially received body as malformed. */
export function sipMessageFrameLength(input: SipInput): SipFrameOutcome {
  const { payload } = input;
  const boundary = headerBoundary(payload);
  const candidate = looksLikeSip(firstLine(payload)) || isSipPort(input);
  if (!boundary) return candidate ? { status: 'incomplete' } : { status: 'not-sip' };
  const lines = ascii(payload.subarray(0, boundary.headerEnd)).split(/\r?\n/);
  const start = parseStartLine(lines.shift()?.trim() ?? '');
  if (!start || (start.statusCode !== undefined && (start.statusCode < 100 || start.statusCode > 699))) {
    return candidate
      ? { status: 'invalid', code: 'sip.invalid', message: 'TCP SIP candidate has an invalid request or status line.' }
      : { status: 'not-sip' };
  }
  const entries = lines.length > 0 ? parseHeaders(lines) : [];
  if (!entries) return { status: 'invalid', code: 'sip.invalid', message: 'TCP SIP candidate contains malformed headers.' };
  const length = contentLength(entries);
  if (length.error || length.missing) {
    return {
      status: 'invalid',
      code: 'sip.invalidContentLength',
      message: length.error ?? 'SIP over TCP requires Content-Length to determine the stream message boundary.',
    };
  }
  const messageLength = boundary.bodyStart + (length.value ?? 0);
  return messageLength > payload.length ? { status: 'incomplete' } : { status: 'complete', length: messageLength };
}

function compareSipInputs(left: SipInput, right: SipInput): number {
  if (left.messageOffset !== undefined && right.messageOffset !== undefined
    && fiveTupleKey(left.fiveTuple) === fiveTupleKey(right.fiveTuple)) {
    return left.messageOffset - right.messageOffset || comparePackets(left, right);
  }
  return comparePackets(left, right) || (left.messageOffset ?? 0) - (right.messageOffset ?? 0);
}

export function extractSipCalls(inputs: SipInput[], diagnostics: DiagnosticCollector): SipCall[] {
  const occurrences: Array<{ input: SipInput; parsed: ParsedSip }> = [];
  for (const input of inputs) {
    const outcome = parseSip(input);
    if (outcome.status === 'invalid') {
      diagnostics.warning(input.sourceId, outcome.code, outcome.message, input.packetIndex, input.byteOffset);
    } else if (outcome.status === 'parsed') {
      occurrences.push({ input, parsed: outcome.message });
      for (const warning of outcome.warnings) {
        diagnostics.warning(input.sourceId, warning.code, warning.message, input.packetIndex, input.byteOffset);
      }
    }
  }
  occurrences.sort((left, right) => compareSipInputs(left.input, right.input));
  const byCallId = new Map<string, Array<{ input: SipInput; parsed: ParsedSip }>>();
  for (const occurrence of occurrences) {
    const group = byCallId.get(occurrence.parsed.callId) ?? [];
    group.push(occurrence);
    byCallId.set(occurrence.parsed.callId, group);
  }

  return Array.from(byCallId.entries()).map(([callId, messages]) => {
    const anchor = messages.find((item) => item.parsed.method === 'INVITE') ?? messages[0];
    const structured: SignallingMessage[] = messages.map(({ input, parsed }, index) => {
      const firstReference = input.packetReferences?.[0] ?? {
        sourceId: input.sourceId,
        packetIndex: input.packetIndex,
        byteOffset: input.byteOffset,
        timestamp: packetTimestamp(input.timestamp),
      };
      return {
        id: input.messageOffset === undefined
          ? `sip-message-${input.sourceId}-${input.packetIndex}`
          : `sip-message-${input.sourceId}-${input.packetIndex}-${input.messageOffset}`,
        sequence: index + 1,
        timestamp: packetTimestamp(input.timestamp),
        time: packetTime(input.timestamp),
        startLine: parsed.startLine,
        method: parsed.method,
        kind: parsed.kind,
        statusCode: parsed.statusCode,
        sourceId: input.sourceId,
        packetIndex: input.packetIndex,
        byteOffset: input.byteOffset,
        packetReferences: input.packetReferences,
        transport: input.fiveTuple,
        headers: parsed.headers,
        body: parsed.body,
        evidence: {
          packetReferences: input.packetReferences ?? [firstReference],
          encapsulation: input.messageOffset === undefined ? 'udp' : 'sip-tcp',
          ...(input.messageOffset === undefined ? {} : {
            streamKey: fiveTupleKey(input.fiveTuple),
            streamOffset: input.messageOffset,
            streamLength: input.payload.length,
          }),
        },
      };
    });
    const protocols = Array.from(new Set(messages.map((item) => item.input.fiveTuple.protocol))).sort();
    return {
      id: `sip-call-${callId}`,
      callId,
      from: anchor.parsed.headers.From ?? '—',
      to: anchor.parsed.headers.To ?? '—',
      startedAt: packetTimestamp(messages[0].input.timestamp),
      transport: protocols.join(' / '),
      messages: structured,
    };
  });
}
