import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import type { H323BusinessResult } from '../src/analyzers/h323-business';
import H323BusinessView from '../src/components/H323BusinessView';
import i18n from '../src/i18n';

test('media association incompleteness stays out of the UI while actionable issues remain visible', async () => {
  await i18n.changeLanguage('en');
  const business: H323BusinessResult = {
    endpoints: [], gatekeepers: [], registrations: [], calls: [], capabilitySets: [], mediaSessions: [], events: [],
    issues: [
      { code: 'media-association-incomplete', message: 'Incomplete media association.', evidenceRefs: ['media-event'] },
      { code: 'ras-pairing-conflict', message: 'RAS conflict.', evidenceRefs: ['ras-event'] },
    ],
  };
  const html = renderToStaticMarkup(createElement(
    I18nextProvider,
    { i18n },
    createElement(H323BusinessView, { business, onEvidence: () => undefined }),
  ));
  assert.doesNotMatch(html, /The logical channel lacks acknowledgement/);
  assert.doesNotMatch(html, /media-event/);
  assert.match(html, /Multiple plausible RAS responses/);
  assert.match(html, /ras-event/);
});
