import type { JsonValue } from '../analyzers/types';
import { decodePerMessage } from './per';
import type { PerValue } from './per';

export const Q931_MESSAGE_TYPES: Record<number, string> = {
  0x01: 'ALERTING',
  0x02: 'CALL PROCEEDING',
  0x03: 'PROGRESS',
  0x05: 'SETUP',
  0x07: 'CONNECT',
  0x0f: 'CONNECT ACKNOWLEDGE',
  0x0d: 'SETUP ACKNOWLEDGE',
  0x45: 'DISCONNECT',
  0x4d: 'RELEASE',
  0x5a: 'RELEASE COMPLETE',
  0x62: 'FACILITY',
  0x6e: 'NOTIFY',
  0x7b: 'INFORMATION',
  0x7d: 'STATUS',
  0x75: 'STATUS ENQUIRY',
};

export interface Q931DecodedMessage {
  messageType: string;
  messageTypeCode: number;
  callReferenceValue: number;
  cause?: number;
  informationElements: JsonValue[];
  userInformation?: PerValue;
}

export class Q931DecodeError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'Q931DecodeError';
  }
}

export function decodeQ931(payload: Uint8Array): Q931DecodedMessage {
  if (payload.length < 5 || payload[0] !== 0x08) throw new Q931DecodeError('Invalid Q.931 protocol discriminator or truncated header.');
  const referenceLength = payload[1];
  if (referenceLength < 1 || referenceLength > 4 || payload.length < 3 + referenceLength + 1) {
    throw new Q931DecodeError(`Invalid Q.931 Call Reference length ${referenceLength}.`);
  }
  let callReferenceValue = 0;
  for (let index = 0; index < referenceLength; index += 1) callReferenceValue = callReferenceValue * 256 + payload[2 + index];
  const messageTypeCode = payload[2 + referenceLength];
  const informationElements: JsonValue[] = [];
  let userInformation: PerValue | undefined;
  let cause: number | undefined;
  let offset = 3 + referenceLength;
  while (offset < payload.length) {
    const element = payload[offset];
    offset += 1;
    if ((element & 0x80) !== 0) {
      informationElements.push({ id: element, singleOctet: true });
      continue;
    }
    const lengthBytes = element === 0x7e ? 2 : 1;
    if (offset + lengthBytes > payload.length) throw new Q931DecodeError(`Truncated length for Q.931 information element 0x${element.toString(16)}.`);
    let length = 0;
    for (let index = 0; index < lengthBytes; index += 1) length = length * 256 + payload[offset + index];
    offset += lengthBytes;
    if (offset + length > payload.length) throw new Q931DecodeError(`Q.931 information element 0x${element.toString(16)} exceeds the TPKT payload.`);
    const content = payload.subarray(offset, offset + length);
    offset += length;
    informationElements.push({ id: element, length });
    if (element === 0x08 && content.length >= 2) cause = content[1] & 0x7f;
    if (element === 0x7e) {
      if (content.length < 2 || content[0] !== 0x05) throw new Q931DecodeError('H.323 User-User information has an invalid protocol discriminator.');
      userInformation = decodePerMessage('H323-MESSAGES', 'H323-UserInformation', content.subarray(1));
    }
  }
  return {
    messageType: Q931_MESSAGE_TYPES[messageTypeCode] ?? `UNKNOWN-0x${messageTypeCode.toString(16).padStart(2, '0')}`,
    messageTypeCode,
    callReferenceValue,
    cause,
    informationElements,
    userInformation,
  };
}
