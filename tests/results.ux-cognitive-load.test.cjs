'use strict';

const React = require('react');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost/analytics',
});
for (const key of [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'Element',
  'Node',
]) {
  Object.defineProperty(global, key, {
    configurable: true,
    value: key === 'window' ? dom.window : dom.window[key],
  });
}
global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};
dom.window.ResizeObserver = global.ResizeObserver;
global.IS_REACT_ACT_ENVIRONMENT = true;

const { cleanup, fireEvent, render, within } = require('@testing-library/react');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');

const h = React.createElement;
const mocks = {
  'next/link': {
    __esModule: true,
    default: ({ children, href, prefetch, ...rest }) =>
      h('a', { href, ...rest }, children),
  },
  '@contentfactory/react/translation/get.transation.service.client': {
    useT: () => (key, fallback) => key === 'audience_comments_title' ? 'Комментарии' : fallback,
  },
};
const { ResultsDashboardView } = loadWithMocks(
  'apps/frontend/src/components/platform-analytics/results.dashboard.view.tsx',
  mocks
);
const { scene } = loadWithMocks(
  'apps/frontend/src/components/interface-review/analytics-billing/production-analytics.scene.tsx',
  mocks
);

afterEach(cleanup);

const UNCONFIRMED_RU =
  'Результат публикации не подтверждён. Проверьте публикацию в канале; автоматическая повторная отправка заблокирована.';

test('health banner renders failure descriptions in wrapping rows (never inside whitespace-nowrap Status pills) and links directly to Calendar', () => {
  const overview = {
    ...scene.fixture.overview,
    health: {
      requiresAttention: true,
      failedPostsCount: 4,
      failureReasons: [
        { reason: UNCONFIRMED_RU, count: 4 },
        {
          reason:
            'Very long provider API refusal message that must wrap cleanly inside narrow mobile containers without clipping',
          count: 1,
        },
      ],
      reconnectChannels: [],
      disabledChannels: [],
    },
  };

  render(
    h(ResultsDashboardView, {
      state: 'default',
      locale: 'ru',
      days: 30,
      overview,
      posts: scene.fixture.posts,
      releases: scene.fixture.releases,
      insights: scene.fixture.insights,
    })
  );

  const healthAside = document.querySelector(
    '[data-results-health="attention-required"]'
  );
  expect(healthAside).not.toBeNull();
  expect(healthAside.textContent).toContain('Не вышли по расписанию: 4');
  expect(healthAside.textContent).toContain('Проверьте эти посты в Календаре');

  // Open the disclosure to inspect the failure rows and action buttons.
  const trigger = within(healthAside).getByRole('button');
  fireEvent.click(trigger);

  const calendarLink = within(healthAside).getByRole('link', {
    name: 'Открыть календарь',
  });
  expect(calendarLink.getAttribute('href')).toBe('/launches');

  // Every failure reason sits in a break-words span, never inside a whitespace-nowrap Status pill.
  const nowrapPills = [...healthAside.querySelectorAll('.whitespace-nowrap')];
  for (const pill of nowrapPills) {
    expect(pill.textContent).not.toContain('проверьте канал');
    expect(pill.textContent).not.toContain('Very long provider API refusal');
  }
  expect(healthAside.textContent).toContain(
    'Площадка не подтвердила выход поста — проверьте канал вручную'
  );
});

test('all four KPI cards and major dashboard sections expose ? Hint buttons instead of permanent explanatory prose walls', () => {
  const view = render(
    h(ResultsDashboardView, {
      state: 'default',
      locale: 'ru',
      days: 30,
      overview: scene.fixture.overview,
      posts: scene.fixture.posts,
      releases: scene.fixture.releases,
      insights: scene.fixture.insights,
    })
  );

  for (const hintName of [
    'Подсказка: Результаты',
    'Подсказка: Просмотры и охват',
    'Подсказка: Вовлечения',
    'Подсказка: Переходы по ссылкам',
    'Подсказка: Выше нормы канала',
    'Подсказка: Динамика по дням',
    'Подсказка: Каналы',
    'Подсказка: Публикации',
    'Подсказка: Форматы и теги',
    'Подсказка: Теги',
    'Подсказка: Кандидаты на повтор',
    'Подсказка: Проверенные хиты',
    'Подсказка: Сильный отклик при малом охвате',
  ]) {
    expect(view.getByRole('button', { name: hintName })).toBeTruthy();
  }

  // Redundant explanatory sentences stay tucked inside Hint popovers (closed at rest) and developer jargon is gone.
  expect(document.body.textContent).not.toContain(
    'Реакции, сохранения, репосты и комментарии'
  );
  expect(document.body.textContent).not.toContain(
    'Короткие и UTM-ссылки пространства'
  );
  expect(document.body.textContent).not.toContain('захардкоженных рубрик');
});

test('a selected publication points to its own comments using channel and provider identifiers', () => {
  const post = { ...scene.fixture.posts[0], integrationId: 'channel/1', externalPostId: 'external+1' };
  const view = render(h(ResultsDashboardView, {
    state: 'selected',
    locale: 'ru',
    days: 30,
    overview: scene.fixture.overview,
    posts: [post],
    releases: [],
    insights: scene.fixture.insights,
    selection: { kind: 'post', post },
  }));
  expect(view.getByRole('link', { name: 'Комментарии' }).getAttribute('href')).toBe('/comments?integrationId=channel%2F1&externalPostId=external%2B1');
});
