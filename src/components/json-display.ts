import type { JsonValue } from '../analyzers/types';

/** Matches exactly one path segment, including an array index. */
export const any = Symbol('json-path-any');
/** Matches zero or more path segments. */
export const anyDepth = Symbol('json-path-any-depth');

export type JsonPath = readonly string[];
export type JsonPathPatternSegment = string | typeof any | typeof anyDepth;
export type JsonPathPattern = readonly JsonPathPatternSegment[];

export interface DisplayValueContext {
  path: JsonPath;
  root: JsonValue;
  rawValue: string;
}

/** Return undefined when the value is not applicable; the original rendering is retained. */
export type DisplayValueFormatter = (value: JsonValue, context: DisplayValueContext) => string | undefined;
export type DisplayFormatOverride = readonly [pattern: JsonPathPattern, formatter: DisplayValueFormatter];

/** Structural patterns keep wrapper/scalar policy out of the tree component. */
export type JsonValuePattern =
  | { type: 'any' }
  | { type: 'null' }
  | { type: 'boolean' }
  | { type: 'number' }
  | { type: 'string' }
  | { type: 'array' }
  | {
    type: 'object';
    properties: Readonly<Record<string, JsonValuePattern>>;
    /** When true, properties not declared by the pattern reject the node. */
    exact?: boolean;
  };

export type ScalarValueFormatter = (value: JsonValue, context: DisplayValueContext) => string;
export type ScalarFormatOverride = readonly [pattern: JsonValuePattern, formatter: ScalarValueFormatter];

function isBranch(value: JsonValue): value is JsonValue[] | { [key: string]: JsonValue } {
  return value !== null && typeof value === 'object';
}

/** Preserves the tree's original value representation for comparison and fallback. */
export function rawValueText(value: JsonValue): string {
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${value.length}]`;
  if (isBranch(value)) {
    const size = Object.entries(value).length;
    return size === 0 ? '{}' : `{${size}}`;
  }
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function matchesFrom(pattern: JsonPathPattern, path: JsonPath, patternIndex: number, pathIndex: number): boolean {
  if (patternIndex === pattern.length) return pathIndex === path.length;
  const segment = pattern[patternIndex];
  if (segment === anyDepth) {
    for (let nextPathIndex = pathIndex; nextPathIndex <= path.length; nextPathIndex += 1) {
      if (matchesFrom(pattern, path, patternIndex + 1, nextPathIndex)) return true;
    }
    return false;
  }
  if (pathIndex === path.length) return false;
  if (segment !== any && segment !== path[pathIndex]) return false;
  return matchesFrom(pattern, path, patternIndex + 1, pathIndex + 1);
}

export function matchesJsonPath(pattern: JsonPathPattern, path: JsonPath): boolean {
  return matchesFrom(pattern, path, 0, 0);
}

export function matchesJsonValue(pattern: JsonValuePattern, value: JsonValue): boolean {
  if (pattern.type === 'any') return true;
  if (pattern.type === 'null') return value === null;
  if (pattern.type === 'array') return Array.isArray(value);
  if (pattern.type === 'boolean' || pattern.type === 'number' || pattern.type === 'string') return typeof value === pattern.type;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const properties = Object.entries(pattern.properties);
  if (pattern.exact && Object.keys(value).length !== properties.length) return false;
  return properties.every(([key, propertyPattern]) => {
    const property = value[key];
    return property !== undefined && matchesJsonValue(propertyPattern, property);
  });
}

/** A matched scalar becomes a leaf and supplies the raw column text. */
export function resolveScalarValue(
  value: JsonValue,
  path: JsonPath,
  root: JsonValue,
  overrides: readonly ScalarFormatOverride[],
): string | undefined {
  const rule = overrides.find(([pattern]) => matchesJsonValue(pattern, value));
  return rule?.[1](value, { path, root, rawValue: rawValueText(value) });
}

/** The first matching rule wins, even when it deliberately declines to format the value. */
export function resolveDisplayValue(
  value: JsonValue,
  path: JsonPath,
  root: JsonValue,
  overrides: readonly DisplayFormatOverride[],
  rawValue = rawValueText(value),
): string {
  const rule = overrides.find(([pattern]) => matchesJsonPath(pattern, path));
  return rule?.[1](value, { path, root, rawValue }) ?? rawValue;
}

export function valueAtJsonPath(root: JsonValue, path: JsonPath): JsonValue | undefined {
  let current: JsonValue | undefined = root;
  for (const segment of path) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return undefined;
      current = current[Number(segment)];
    } else if (current !== null && typeof current === 'object') {
      current = current[segment];
    } else return undefined;
    if (current === undefined) return undefined;
  }
  return current;
}
