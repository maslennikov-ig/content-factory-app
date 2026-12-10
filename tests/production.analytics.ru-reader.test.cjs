'use strict';

/**
 * Results dashboard localization guard (successor to `content-factory-next-fn33.141`):
 * verifies that Russian interface readers see localized Russian KPI titles, verdicts,
 * and health failure classifications with zero English leakage, while unknown provider
 * messages are shown verbatim.
 */

const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadTypeScriptModule } = require('./helpers/load-tsx.cjs');

const view = loadTypeScriptModule(
  'apps/frontend/src/components/platform-analytics/results.dashboard.view.tsx'
);
const copyMod = loadTypeScriptModule(
  'apps/frontend/src/components/platform-analytics/results.copy.ts'
);
const { scene } = loadTypeScriptModule(
  'apps/frontend/src/components/interface-review/analytics-billing/production-analytics.scene.tsx'
);

const overviewWithFailures = {
  ...scene.fixture.overview,
  health: {
    requiresAttention: true,
    failedPostsCount: 3,
    failureReasons: [
      { reason: 'network_timeout', count: 1 },
      { reason: 'auth_expired', count: 1 },
      { reason: 'Rate limit exceeded', count: 1 },
    ],
    reconnectChannels: [],
    disabledChannels: [],
  },
};

const render = (locale, extraProps = {}) =>
  renderToStaticMarkup(
    React.createElement(view.ResultsDashboardView, {
      state: 'default',
      locale,
      days: 30,
      overview: overviewWithFailures,
      posts: scene.fixture.posts,
      releases: scene.fixture.releases,
      insights: scene.fixture.insights,
      ...extraProps,
    })
  );

describe('results dashboard speaks the reader language', () => {
  test('ru: KPIs, verdicts and failure classifications are Russian without English leaks', () => {
    const markup = render('ru', {
      onSyncAll: () => {},
    });
    expect(markup).toContain('Просмотры и охват');
    expect(markup).toContain('Вовлечения');
    expect(markup).toContain('Выше нормы канала');
    expect(markup).toContain('Суперзалёт');
    expect(markup).toContain('Сетевой таймаут площадки');
    expect(markup).toContain('Истёк или отозван доступ к каналу');
    expect(markup).toContain('Обновить всё');
    expect(markup).toContain('data-results-sync-freshness');
    expect(markup).toContain('Обновлено');
    expect(markup).not.toContain('Views and reach');
    expect(markup).not.toContain('Platform network timeout');
    expect(markup).not.toContain('Sync all');
    expect(markup).not.toContain('Updated ');
    // Unmapped provider-verbatim messages remain unchanged.
    expect(markup).toContain('Rate limit exceeded');
  });

  test('en: classifications and copy resolve to English sentences', () => {
    const markup = render('en', {
      onSyncAll: () => {},
    });
    expect(markup).toContain('Views and reach');
    expect(markup).toContain('Platform network timeout');
    expect(markup).toContain('Channel authorization expired or revoked');
    expect(markup).toContain('Sync all');
    expect(markup).toContain('Updated ');
    expect(copyMod.resultsCopyFor('en').health.failureReasonLabels.unknown_error).toBe(
      'Unknown publishing error'
    );
    expect(copyMod.resultsCopyFor('ru').health.failureReasonLabels.unknown_error).toBe(
      'Неизвестная ошибка публикации'
    );
  });

  test('the container hands the view the interface language', () => {
    const screenSource = fs.readFileSync(
      path.join(
        __dirname,
        '..',
        'apps/frontend/src/components/platform-analytics/analytics.screen.tsx'
      ),
      'utf8'
    );
    const copySource = fs.readFileSync(
      path.join(
        __dirname,
        '..',
        'apps/frontend/src/components/platform-analytics/results.copy.ts'
      ),
      'utf8'
    );
    expect(screenSource).toMatch(/locale=\{language\}/u);
    expect(screenSource).toContain('useInterfaceLanguage()');
    expect(copySource).toMatch(/startsWith\('ru'\)/u);
  });
});
