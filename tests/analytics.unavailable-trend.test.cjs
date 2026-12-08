'use strict';

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadTypeScriptModule } = require('./helpers/load-tsx.cjs');

const {
  formatMetricNumber,
  formatPercentValue,
  formatRatioMultiplier,
  formatSignedDelta,
} = loadTypeScriptModule(
  'apps/frontend/src/components/platform-analytics/results.model.ts'
);
const { ResultsDashboardView } = loadTypeScriptModule(
  'apps/frontend/src/components/platform-analytics/results.dashboard.view.tsx'
);
const { scene } = loadTypeScriptModule(
  'apps/frontend/src/components/interface-review/analytics-billing/production-analytics.scene.tsx'
);

function renderResultsWithShare(aboveNormShare, followersDelta) {
  return renderToStaticMarkup(
    React.createElement(ResultsDashboardView, {
      state: 'default',
      locale: 'en',
      days: 30,
      overview: {
        ...scene.fixture.overview,
        totals: {
          ...scene.fixture.overview.totals,
          aboveNormShare,
          followersDelta,
        },
      },
      posts: [],
      releases: [],
      insights: null,
    })
  );
}

test.each([null, undefined, NaN, Infinity])(
  'unavailable trend or ratio %p never renders NaN or a fake numeric percentage',
  (value) => {
    expect(formatMetricNumber(value, 'en')).toBe('—');
    expect(formatPercentValue(value)).toBe('—');
    expect(formatRatioMultiplier(value)).toBeNull();
    expect(formatSignedDelta(value, 'en')).toBeNull();

    const html = renderResultsWithShare(value, value);
    expect(html).toContain('Views and reach');
    expect(html).toContain('Above channel norm');
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('Infinity');
    expect(html).not.toMatch(/\d+\.\d+%/);
  }
);

test('an observed finite share and delta are still displayed cleanly', () => {
  expect(formatPercentValue(0.2)).toBe('20.0%');
  expect(formatSignedDelta(20, 'en')).toBe('+20');
  const html = renderResultsWithShare(0.2, 20);
  expect(html).toContain('20.0%');
  expect(html).toContain('(+20)');
});
