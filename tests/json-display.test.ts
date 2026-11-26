import assert from 'node:assert/strict';
import test from 'node:test';
import type { JsonValue } from '../src/analyzers/types';
import {
  any,
  anyDepth,
  matchesJsonPath,
  rawValueText,
  resolveDisplayValue,
  valueAtJsonPath,
} from '../src/components/json-display';
import type { DisplayFormatOverride } from '../src/components/json-display';

test('JSON display path patterns support fixed segments, array wildcards and arbitrary depth', () => {
  assert.equal(matchesJsonPath(['path', 'to', any, 'ip'], ['path', 'to', '17', 'ip']), true);
  assert.equal(matchesJsonPath(['path', 'to', any, 'ip'], ['path', 'to', 'item', 'ip']), true);
  assert.equal(matchesJsonPath(['path', 'to', any, 'ip'], ['path', 'to', '17', 'network']), false);
  assert.equal(matchesJsonPath([anyDepth, 'ip'], ['ip']), true);
  assert.equal(matchesJsonPath([anyDepth, 'ip'], ['message', '1', 'media', '0', 'ip']), true);
  assert.equal(matchesJsonPath([anyDepth, 'ip'], ['message', 'ip', '$octets']), false);
  assert.equal(matchesJsonPath([], []), true);
});

test('display overrides use the first match and retain raw formatting when no rule applies', () => {
  const root: JsonValue = { nested: [{ value: 7 }], untouched: 'text' };
  const rules: readonly DisplayFormatOverride[] = [
    [['nested', any, 'value'], () => undefined],
    [[anyDepth, 'value'], () => 'must not win'],
  ];
  assert.equal(resolveDisplayValue(7, ['nested', '0', 'value'], root, rules), '7');
  assert.equal(resolveDisplayValue('text', ['untouched'], root, rules), '"text"');
  assert.equal(rawValueText({ $octets: 'c0a80101' }), '{1}');
  assert.equal(rawValueText([]), '[]');
});

test('JSON path lookup crosses arrays and objects without string-path parsing', () => {
  const root: JsonValue = { message: ['request', [{ value: 42 }]] };
  assert.equal(valueAtJsonPath(root, ['message', '1', '0', 'value']), 42);
  assert.equal(valueAtJsonPath(root, ['message', 'x', '0', 'value']), undefined);
  assert.equal(valueAtJsonPath(root, ['message', '1', '1']), undefined);
});
