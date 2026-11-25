import schemaJson from './h323-schema.json';

/**
 * Bounded aligned-PER decoder for the ITU-T H.225.0 (2009 v7) and H.245
 * (2009 v15) modules. Schema descriptors are generated from the ITU modules;
 * no sample-specific byte offsets are used here.
 */

export type PerOctets = { $octets: string };
export type PerBits = { $bits: number; $octets: string };
export type PerChoice = [string | null, PerValue];
export type PerValue = null | boolean | number | string | PerOctets | PerBits | PerChoice | PerValue[] | { [key: string]: PerValue };

type RangeEntry = number | [number, number] | null | string;
type TypeDescriptor = {
  type: string;
  name?: string;
  members?: Array<TypeDescriptor | null>;
  element?: TypeDescriptor;
  values?: Array<[string, number] | null>;
  optional?: boolean;
  default?: PerValue;
  size?: RangeEntry[];
  'restricted-to'?: RangeEntry[];
  parameters?: unknown;
  'actual-parameters'?: unknown;
  from?: unknown;
};
type ModuleDescriptor = { types: Record<string, TypeDescriptor>; imports?: Record<string, string[]> };
type Schema = Record<string, ModuleDescriptor>;

const schema = schemaJson as unknown as Schema;
const MAX_DEPTH = 64;
const MAX_NODES = 250_000;
const MAX_COLLECTION_ITEMS = 16_384;
const MAX_STRING_BYTES = 16 * 1024 * 1024;

export class PerDecodeError extends Error {
  public constructor(message: string, public readonly bitOffset?: number) {
    super(bitOffset === undefined ? message : `${message} (bit ${bitOffset})`);
    this.name = 'PerDecodeError';
  }
}

interface DecodeState { nodes: number }

class BitReader {
  public offset = 0;

  public constructor(public readonly bytes: Uint8Array, private readonly state: DecodeState) {}

  public get remaining(): number { return this.bytes.length * 8 - this.offset; }

  public align(): void { this.offset += (8 - this.offset % 8) % 8; this.require(0); }

  public require(bits: number): void {
    if (!Number.isSafeInteger(bits) || bits < 0 || bits > this.remaining) {
      throw new PerDecodeError('PER value exceeds the available message bytes.', this.offset);
    }
  }

  public bit(): number {
    this.require(1);
    const value = (this.bytes[this.offset >> 3] >> (7 - this.offset % 8)) & 1;
    this.offset += 1;
    return value;
  }

  public unsigned(bits: number): number {
    if (!Number.isSafeInteger(bits) || bits < 0 || bits > 53) {
      throw new PerDecodeError(`Unsupported or unsafe integer width ${bits}.`, this.offset);
    }
    this.require(bits);
    let value = 0;
    while (bits > 0) {
      const available = 8 - this.offset % 8;
      const take = Math.min(available, bits);
      const shift = available - take;
      const mask = (1 << take) - 1;
      const part = (this.bytes[this.offset >> 3] >> shift) & mask;
      value = value * 2 ** take + part;
      this.offset += take;
      bits -= take;
    }
    return value;
  }

  public octets(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_STRING_BYTES) {
      throw new PerDecodeError(`Invalid octet-string length ${length}.`, this.offset);
    }
    this.require(length * 8);
    if (this.offset % 8 !== 0) throw new PerDecodeError('Octet access is not byte-aligned.', this.offset);
    const start = this.offset >> 3;
    this.offset += length * 8;
    return this.bytes.subarray(start, start + length);
  }

  public constrained(minimum: number, maximum: number, bits: number): number {
    const range = maximum - minimum + 1;
    if (!Number.isSafeInteger(range) || range <= 0) throw new PerDecodeError('Invalid constrained-integer range.', this.offset);
    if (range <= 255) return minimum + this.unsigned(bits);
    this.align();
    if (range === 256) return minimum + this.unsigned(8);
    if (range <= 65_536) return minimum + this.unsigned(16);
    return minimum + this.unsigned(bits);
  }

  public length(): number {
    const first = this.unsigned(8);
    if ((first & 0x80) === 0) return first;
    if ((first & 0xc0) === 0x80) return ((first & 0x7f) << 8) | this.unsigned(8);
    const fragments: Record<number, number> = { 0xc1: 16_384, 0xc2: 32_768, 0xc3: 49_152, 0xc4: 65_536 };
    const value = fragments[first];
    if (!value) throw new PerDecodeError(`Invalid PER length determinant 0x${first.toString(16)}.`, this.offset - 8);
    return value;
  }

  public normallySmallNumber(): number {
    if (this.bit() === 0) return this.unsigned(6);
    const length = this.length();
    if (length < 1 || length > 4) throw new PerDecodeError('Normally-small integer is outside the supported 32-bit range.', this.offset);
    return this.unsigned(length * 8);
  }

  public normallySmallLength(): number {
    if (this.bit() === 0) return this.unsigned(6) + 1;
    if (this.bit() === 0) return this.unsigned(7);
    throw new PerDecodeError('Normally-small lengths above 64 with the reserved encoding are unsupported.', this.offset);
  }
}

interface Range { minimum: number | null; maximum: number | null; extension: boolean }

function rangeOf(entries: RangeEntry[] | undefined, unboundedMinimum: number | null): Range {
  if (!entries || entries.length === 0) return { minimum: unboundedMinimum, maximum: null, extension: false };
  let minimum: number | null = unboundedMinimum;
  let maximum: number | null = null;
  let extension = false;
  for (const entry of entries) {
    if (entry === null) extension = true;
    else if (typeof entry === 'number') minimum = maximum = entry;
    else if (Array.isArray(entry)) [minimum, maximum] = entry;
  }
  return { minimum, maximum, extension };
}

function bitWidth(size: number): number { return size <= 0 ? 0 : 32 - Math.clz32(size); }
function powerOfTwoWidth(size: number): number { let width = 1; while (width < bitWidth(size)) width *= 2; return width; }
function hex(bytes: Uint8Array): string { return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join(''); }

export function octetsValue(bytes: Uint8Array): PerOctets { return { $octets: hex(bytes) }; }
export function isPerOctets(value: unknown): value is PerOctets {
  return typeof value === 'object' && value !== null && typeof (value as PerOctets).$octets === 'string';
}
export function perOctetsToBytes(value: PerOctets): Uint8Array {
  if (value.$octets.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(value.$octets)) throw new PerDecodeError('Invalid decoded octets.');
  const result = new Uint8Array(value.$octets.length / 2);
  for (let index = 0; index < result.length; index += 1) result[index] = Number.parseInt(value.$octets.slice(index * 2, index * 2 + 2), 16);
  return result;
}

function text(bytes: Uint8Array, encoding: string): string {
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new PerDecodeError(`Cannot decode ${encoding} string content.`); }
}

function objectIdentifier(bytes: Uint8Array): string {
  const subidentifiers: number[] = [];
  let value = 0;
  let continued = false;
  for (const octet of bytes) {
    value = value * 128 + (octet & 0x7f);
    if (!Number.isSafeInteger(value)) throw new PerDecodeError('OBJECT IDENTIFIER component exceeds the safe integer range.');
    if ((octet & 0x80) === 0) { subidentifiers.push(value); value = 0; continued = false; }
    else continued = true;
  }
  if (continued || subidentifiers.length === 0) throw new PerDecodeError('Truncated OBJECT IDENTIFIER component.');
  const firstValue = subidentifiers.shift() ?? 0;
  const first = firstValue < 40 ? 0 : firstValue < 80 ? 1 : 2;
  return [first, firstValue - first * 40, ...subidentifiers].join('.');
}

class Decoder {
  public constructor(private readonly moduleName: string) {}

  public decode(typeName: string, bytes: Uint8Array): { value: PerValue; bitsRead: number } {
    const state = { nodes: 0 };
    const reader = new BitReader(bytes, state);
    const value = this.type({ type: typeName }, this.moduleName, reader, state, 0);
    return { value, bitsRead: reader.offset };
  }

  private resolve(descriptor: TypeDescriptor, moduleName: string): { descriptor: TypeDescriptor; moduleName: string } {
    const builtin = /^(SEQUENCE|SET|CHOICE|INTEGER|BOOLEAN|NULL|REAL|ENUMERATED|BIT STRING|OCTET STRING|OBJECT IDENTIFIER|SEQUENCE OF|SET OF|UTF8String|IA5String|BMPString|VisibleString|NumericString|PrintableString|GeneralString|GraphicString|TeletexString|UniversalString|ObjectDescriptor|GeneralizedTime|OpenType|ANY|ANY DEFINED BY)$/;
    let current = descriptor;
    let currentModule = moduleName;
    for (let depth = 0; depth < 64; depth += 1) {
      if (builtin.test(current.type)) return { descriptor: current, moduleName: currentModule };
      if (current.parameters || current['actual-parameters']) throw new PerDecodeError(`Parameterized type ${current.type} is unsupported.`);
      const module = schema[currentModule];
      const local = module?.types[current.type];
      if (local) { current = local; continue; }
      let importedDescriptor: TypeDescriptor | undefined;
      let importedModuleName = currentModule;
      for (const [importedModule, names] of Object.entries(module?.imports ?? {})) {
        if (!names.includes(current.type)) continue;
        const imported = schema[importedModule]?.types[current.type];
        if (imported) { importedDescriptor = imported; importedModuleName = importedModule; break; }
      }
      if (!importedDescriptor) throw new PerDecodeError(`Cannot resolve ASN.1 type ${current.type} in module ${currentModule}.`);
      current = importedDescriptor;
      currentModule = importedModuleName;
    }
    throw new PerDecodeError(`ASN.1 alias chain is cyclic or too deep at ${descriptor.type}.`);
  }

  private type(input: TypeDescriptor, moduleName: string, reader: BitReader, state: DecodeState, depth: number): PerValue {
    if (depth > MAX_DEPTH) throw new PerDecodeError(`ASN.1 nesting exceeds ${MAX_DEPTH}.`, reader.offset);
    state.nodes += 1;
    if (state.nodes > MAX_NODES) throw new PerDecodeError(`ASN.1 value exceeds the ${MAX_NODES}-node safety limit.`, reader.offset);
    const { descriptor, moduleName: resolvedModule } = this.resolve(input, moduleName);
    switch (descriptor.type) {
      case 'BOOLEAN': return reader.bit() === 1;
      case 'NULL': return null;
      case 'INTEGER': return this.integer(descriptor, reader);
      case 'REAL': {
        reader.align();
        const length = reader.length();
        return octetsValue(reader.octets(length));
      }
      case 'ENUMERATED': return this.enumerated(descriptor, reader);
      case 'CHOICE': return this.choice(descriptor, resolvedModule, reader, state, depth);
      case 'SEQUENCE':
      case 'SET': return this.sequence(descriptor, resolvedModule, reader, state, depth);
      case 'SEQUENCE OF':
      case 'SET OF': return this.array(descriptor, resolvedModule, reader, state, depth);
      case 'OCTET STRING': return this.octetString(descriptor, reader);
      case 'BIT STRING': return this.bitString(descriptor, reader);
      case 'OBJECT IDENTIFIER': {
        reader.align();
        return objectIdentifier(reader.octets(reader.length()));
      }
      case 'UTF8String': return this.stringType(descriptor, reader, 'utf-8', 1);
      case 'GeneralString':
      case 'GraphicString':
      case 'TeletexString':
      case 'ObjectDescriptor': return this.stringType(descriptor, reader, 'iso-8859-1', 1);
      case 'UniversalString': return this.stringType(descriptor, reader, 'utf-32be', 4);
      case 'GeneralizedTime': return this.stringType(descriptor, reader, 'ascii', 1);
      case 'IA5String':
      case 'VisibleString':
      case 'PrintableString':
      case 'NumericString':
      case 'BMPString': return this.knownMultiplierString(descriptor, reader);
      default: throw new PerDecodeError(`Unsupported ASN.1 type ${descriptor.type}.`, reader.offset);
    }
  }

  private integer(descriptor: TypeDescriptor, reader: BitReader): number {
    const range = rangeOf(descriptor['restricted-to'], null);
    if (range.extension && reader.bit() === 1) { reader.align(); return this.unconstrainedInteger(reader); }
    if (range.minimum === null || range.maximum === null) { reader.align(); return this.unconstrainedInteger(reader); }
    const size = range.maximum - range.minimum;
    if (size < 0 || !Number.isSafeInteger(size)) throw new PerDecodeError('Invalid INTEGER range.', reader.offset);
    let bits = bitWidth(size);
    if (size > 65_535) {
      const lengthBits = bitWidth(Math.ceil(bits / 8) - 1);
      const bytes = reader.constrained(0, 2 ** lengthBits, lengthBits) + 1;
      if (bytes > 6) throw new PerDecodeError('INTEGER exceeds the safe 48-bit decoding limit.', reader.offset);
      bits = bytes * 8;
      reader.align();
    }
    const value = reader.constrained(range.minimum, range.maximum, bits);
    if (value > range.maximum) throw new PerDecodeError('INTEGER exceeds its declared constraint.', reader.offset);
    return value;
  }

  private unconstrainedInteger(reader: BitReader): number {
    const length = reader.length();
    if (length < 1 || length > 6) throw new PerDecodeError('Unconstrained INTEGER exceeds the safe 48-bit decoding limit.', reader.offset);
    let unsigned = 0;
    for (let index = 0; index < length; index += 1) unsigned = unsigned * 256 + reader.unsigned(8);
    const sign = (reader.bytes[(reader.offset >> 3) - length] & 0x80) !== 0;
    return sign ? unsigned - 2 ** (length * 8) : unsigned;
  }

  private enumerated(descriptor: TypeDescriptor, reader: BitReader): PerValue {
    const values = descriptor.values ?? [];
    const extensionIndex = values.findIndex((value) => value === null);
    const hasExtension = extensionIndex >= 0;
    const root = values.slice(0, hasExtension ? extensionIndex : values.length)
      .filter((value): value is [string, number] => value !== null)
      .sort((left, right) => left[1] - right[1]);
    const additions = hasExtension ? values.slice(extensionIndex + 1).filter((value): value is [string, number] => value !== null) : [];
    if (hasExtension && reader.bit() === 1) return additions[reader.normallySmallNumber()]?.[0] ?? null;
    const index = reader.unsigned(bitWidth(root.length - 1));
    const selected = root[index];
    if (!selected) throw new PerDecodeError(`Unknown ENUMERATED index ${index}.`, reader.offset);
    return selected[0];
  }

  private choice(descriptor: TypeDescriptor, moduleName: string, reader: BitReader, state: DecodeState, depth: number): PerChoice {
    const members = descriptor.members ?? [];
    const extensionIndex = members.findIndex((member) => member === null);
    const hasExtension = extensionIndex >= 0;
    const root = members.slice(0, hasExtension ? extensionIndex : members.length).filter((member): member is TypeDescriptor => member !== null);
    const additions = hasExtension ? members.slice(extensionIndex + 1).filter((member): member is TypeDescriptor => member !== null) : [];
    if (hasExtension && reader.bit() === 1) {
      const index = reader.normallySmallNumber();
      reader.align();
      const length = reader.length();
      const end = reader.offset + length * 8;
      reader.require(length * 8);
      const addition = additions[index];
      if (!addition) { reader.offset = end; return [null, null]; }
      const value = this.type(addition, moduleName, reader, state, depth + 1);
      if (reader.offset > end) throw new PerDecodeError('CHOICE extension exceeds its open-type boundary.', reader.offset);
      reader.offset = end;
      return [addition.name ?? addition.type, value];
    }
    const index = root.length > 1 ? reader.constrained(0, root.length - 1, bitWidth(root.length - 1)) : 0;
    const selected = root[index];
    if (!selected) throw new PerDecodeError(`Unknown CHOICE index ${index}.`, reader.offset);
    return [selected.name ?? selected.type, this.type(selected, moduleName, reader, state, depth + 1)];
  }

  private sequence(descriptor: TypeDescriptor, moduleName: string, reader: BitReader, state: DecodeState, depth: number): { [key: string]: PerValue } {
    const members = descriptor.members ?? [];
    const extensionIndex = members.findIndex((member) => member === null);
    const hasExtension = extensionIndex >= 0;
    const root = members.slice(0, hasExtension ? extensionIndex : members.length).filter((member): member is TypeDescriptor => member !== null);
    const additions = hasExtension ? members.slice(extensionIndex + 1).filter((member): member is TypeDescriptor => member !== null) : [];
    const extended = hasExtension && reader.bit() === 1;
    const optional = root.filter((member) => member.optional || member.default !== undefined);
    const presence = optional.map(() => reader.bit() === 1);
    const result: { [key: string]: PerValue } = {};
    root.forEach((member, index) => {
      const optionalIndex = optional.indexOf(member);
      const present = optionalIndex < 0 || presence[optionalIndex];
      const name = member.name ?? `field-${index}`;
      if (present) result[name] = this.type(member, moduleName, reader, state, depth + 1);
      else if (member.default !== undefined) result[name] = member.default;
    });
    if (extended) {
      const count = reader.normallySmallLength();
      if (count > 4096) throw new PerDecodeError('SEQUENCE extension bitmap is too large.', reader.offset);
      const bits = Array.from({ length: count }, () => reader.bit());
      reader.align();
      for (let index = 0; index < count; index += 1) {
        if (bits[index] === 0) continue;
        const length = reader.length();
        const end = reader.offset + length * 8;
        reader.require(length * 8);
        const addition = additions[index];
        if (addition) result[addition.name ?? `extension-${index}`] = this.type(addition, moduleName, reader, state, depth + 1);
        if (reader.offset > end) throw new PerDecodeError('SEQUENCE extension exceeds its open-type boundary.', reader.offset);
        reader.offset = end;
      }
    }
    return result;
  }

  private array(descriptor: TypeDescriptor, moduleName: string, reader: BitReader, state: DecodeState, depth: number): PerValue[] {
    if (!descriptor.element) throw new PerDecodeError('Array type has no element descriptor.', reader.offset);
    const range = rangeOf(descriptor.size, 0);
    let lengths: number[] = [];
    if (range.extension && reader.bit() === 1) { reader.align(); lengths = [reader.length()]; }
    else if (range.minimum === null || range.maximum === null) { reader.align(); lengths = this.fragments(reader); }
    else if (range.minimum !== range.maximum) lengths = [reader.constrained(range.minimum, range.maximum, bitWidth(range.maximum - range.minimum))];
    else lengths = [range.minimum];
    const result: PerValue[] = [];
    for (const length of lengths) {
      if (result.length + length > MAX_COLLECTION_ITEMS) throw new PerDecodeError(`Array exceeds ${MAX_COLLECTION_ITEMS} elements.`, reader.offset);
      for (let index = 0; index < length; index += 1) result.push(this.type(descriptor.element, moduleName, reader, state, depth + 1));
    }
    return result;
  }

  private fragments(reader: BitReader): number[] {
    const lengths: number[] = [];
    let total = 0;
    do {
      const length = reader.length();
      total += length;
      if (total > MAX_STRING_BYTES) throw new PerDecodeError('Fragmented value exceeds the safety limit.', reader.offset);
      lengths.push(length);
    } while (lengths[lengths.length - 1] >= 16_384);
    return lengths;
  }

  private octetString(descriptor: TypeDescriptor, reader: BitReader): PerOctets {
    const range = rangeOf(descriptor.size, 0);
    if (range.extension && reader.bit() === 1) { reader.align(); return octetsValue(reader.octets(reader.length())); }
    if (range.minimum === null || range.maximum === null || (range.minimum === range.maximum && (range.maximum ?? 0) >= 65_536)) {
      reader.align();
      const chunks = this.fragments(reader).map((length) => { reader.align(); return reader.octets(length); });
      const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const joined = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
      return octetsValue(joined);
    }
    const length = range.minimum === range.maximum ? range.minimum : reader.constrained(range.minimum, range.maximum, bitWidth(range.maximum - range.minimum));
    if (range.minimum !== range.maximum || range.maximum > 2) reader.align();
    return octetsValue(reader.octets(length));
  }

  private bitString(descriptor: TypeDescriptor, reader: BitReader): PerBits {
    const range = rangeOf(descriptor.size, 0);
    if (range.extension && reader.bit() === 1) throw new PerDecodeError('BIT STRING size extensions are unsupported.', reader.offset);
    let length: number;
    if (range.minimum === null || range.maximum === null) { reader.align(); length = this.fragments(reader)[0]; }
    else if (range.minimum !== range.maximum) { length = reader.constrained(range.minimum, range.maximum, bitWidth(range.maximum - range.minimum)); reader.align(); }
    else { length = range.minimum; if (length > 16) reader.align(); }
    if (length > MAX_STRING_BYTES * 8) throw new PerDecodeError('BIT STRING exceeds the safety limit.', reader.offset);
    const bits: number[] = [];
    for (let index = 0; index < length; index += 1) bits.push(reader.bit());
    const bytes = new Uint8Array(Math.ceil(length / 8));
    bits.forEach((bit, index) => { bytes[index >> 3] |= bit << (7 - index % 8); });
    return { $bits: length, $octets: hex(bytes) };
  }

  private stringType(descriptor: TypeDescriptor, reader: BitReader, encoding: string, multiplier: number): string {
    const range = rangeOf(descriptor.size, 0);
    reader.align();
    const lengths = range.minimum === null || range.maximum === null
      ? this.fragments(reader)
      : [range.minimum === range.maximum ? range.minimum : reader.constrained(range.minimum, range.maximum, bitWidth(range.maximum - range.minimum))];
    const chunks = lengths.map((length) => reader.octets(length * multiplier));
    const joined = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
    if (encoding === 'utf-32be') {
      if (joined.length % 4 !== 0) throw new PerDecodeError('Truncated UniversalString.');
      let value = '';
      for (let index = 0; index < joined.length; index += 4) value += String.fromCodePoint(new DataView(joined.buffer, joined.byteOffset + index, 4).getUint32(0));
      return value;
    }
    return text(joined, encoding);
  }

  private knownMultiplierString(descriptor: TypeDescriptor, reader: BitReader): string {
    let alphabet: number[] | null = null;
    if (Array.isArray(descriptor.from)) {
      const codePoints = new Set<number>();
      for (const entry of descriptor.from as RangeEntry[]) {
        if (entry === null) continue;
        const bounds = typeof entry === 'string' ? [entry, entry] : entry;
        if (!Array.isArray(bounds) || typeof bounds[0] !== 'string' || typeof bounds[1] !== 'string') continue;
        const first = bounds[0].codePointAt(0);
        const last = bounds[1].codePointAt(0);
        if (first === undefined || last === undefined || last < first || last - first > 65_535) {
          throw new PerDecodeError('Invalid permitted-alphabet range.', reader.offset);
        }
        for (let code = first; code <= last; code += 1) codePoints.add(code);
      }
      alphabet = Array.from(codePoints).sort((left, right) => left - right);
      if (alphabet.length === 0) throw new PerDecodeError('Empty permitted alphabet.', reader.offset);
    }
    const bits = alphabet ? powerOfTwoWidth(alphabet.length - 1) : descriptor.type === 'BMPString' ? 16 : descriptor.type === 'NumericString' ? 4 : 8;
    const range = rangeOf(descriptor.size, 0);
    if (range.extension && reader.bit() === 1) throw new PerDecodeError('String size extensions are unsupported.', reader.offset);
    const lengths = range.minimum === null || range.maximum === null
      ? (reader.align(), this.fragments(reader))
      : [range.minimum === range.maximum ? range.minimum : reader.constrained(range.minimum, range.maximum, bitWidth(range.maximum - range.minimum))];
    if (range.minimum !== null && range.maximum !== null && range.minimum !== range.maximum && range.maximum > 1 && lengths[0] > 0) reader.align();
    else if (range.minimum !== null && range.minimum === range.maximum && range.maximum !== null && range.maximum * bits > 16) reader.align();
    let value = '';
    for (const length of lengths) {
      if (length > MAX_STRING_BYTES) throw new PerDecodeError('String exceeds the safety limit.', reader.offset);
      const codes: number[] = [];
      for (let index = 0; index < length; index += 1) {
        const encoded = reader.unsigned(bits);
        if (alphabet) {
          const code = alphabet[encoded];
          if (code === undefined) throw new PerDecodeError(`Permitted-alphabet index ${encoded} is invalid.`, reader.offset);
          codes.push(code);
        } else codes.push(encoded);
      }
      if (alphabet || bits === 16) for (const code of codes) value += String.fromCodePoint(code);
      else if (bits === 8) value += text(Uint8Array.from(codes), 'iso-8859-1');
      else value += codes.map((code) => ' 0123456789'[code] ?? '').join('');
    }
    return value;
  }
}

export function decodePer(moduleName: 'H323-MESSAGES' | 'MULTIMEDIA-SYSTEM-CONTROL', typeName: string, bytes: Uint8Array): { value: PerValue; bitsRead: number } {
  if (!schema[moduleName]) throw new PerDecodeError(`Unknown ASN.1 module ${moduleName}.`);
  return new Decoder(moduleName).decode(typeName, bytes);
}

export function decodePerMessage(moduleName: 'H323-MESSAGES' | 'MULTIMEDIA-SYSTEM-CONTROL', typeName: string, bytes: Uint8Array): PerValue {
  const reader = new BitReader(bytes, { nodes: 0 });
  const value = new Decoder(moduleName).decode(typeName, bytes);
  const remaining = bytes.length * 8 - value.bitsRead;
  if (remaining < 0 || remaining >= 8) throw new PerDecodeError(`PER message has ${remaining} unexpected trailing bits.`);
  reader.offset = value.bitsRead;
  if (remaining > 0 && reader.unsigned(remaining) !== 0) throw new PerDecodeError('PER message has non-zero trailing padding.');
  return value.value;
}
