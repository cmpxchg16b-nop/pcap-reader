import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import JsonTree from '../src/components/JsonTree';
import { H323_DISPLAY_FORMAT_OVERRIDES, H323_SCALAR_FORMAT_OVERRIDES } from '../src/components/h323-display';
import { matchesJsonValue, resolveScalarValue } from '../src/components/json-display';
import type { JsonValuePattern } from '../src/components/json-display';
import i18n from '../src/i18n';

const octetsPattern: JsonValuePattern = {
  type: 'object', exact: true, properties: { $octets: { type: 'string' } },
};

test('structural scalar rules match an exact object shape and format raw bytes', () => {
  const value = { $octets: 'c0a80101' };
  assert.equal(matchesJsonValue(octetsPattern, value), true);
  assert.equal(matchesJsonValue(octetsPattern, { $octets: 'c0a80101', extra: 1 }), false);
  assert.equal(matchesJsonValue(octetsPattern, { $octets: 1 }), false);
  assert.equal(matchesJsonValue(octetsPattern, { octets: 'c0a80101' }), false);
  assert.equal(resolveScalarValue(value, ['ip'], { ip: value }, H323_SCALAR_FORMAT_OVERRIDES), '0xC0A80101');
});

test('JsonTree renders display and raw values side by side without exposing $octets nodes', async () => {
  await i18n.changeLanguage('en');
  const html = renderToStaticMarkup(createElement(
    I18nextProvider,
    { i18n },
    createElement(JsonTree, {
      value: { ip: { $octets: 'c0a80101' }, encoded: { $octets: '00ff' } },
      displayFormatOverrides: H323_DISPLAY_FORMAT_OVERRIDES,
      scalarFormatOverrides: H323_SCALAR_FORMAT_OVERRIDES,
    }),
  ));
  assert.match(html, /192\.168\.1\.1/);
  assert.match(html, /0xC0A80101/);
  assert.match(html, /0x00FF/);
  assert.doesNotMatch(html, /\$octets/);
  assert.doesNotMatch(html, /data-path="ip\.\$octets"/);
});
