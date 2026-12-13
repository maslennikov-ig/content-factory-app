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

const {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} = require('@testing-library/react');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const h = React.createElement;

const mocks = {
  'next/link': {
    __esModule: true,
    default: ({ children, href, prefetch, ...rest }) =>
      h('a', { href, ...rest }, children),
  },
};

const { buildCalendarWeekHref } = loadTypeScriptModule(
  'apps/frontend/src/components/platform-analytics/results.model.ts'
);
const { ResultsDashboardView } = loadWithMocks(
  'apps/frontend/src/components/platform-analytics/results.dashboard.view.tsx',
  mocks
);
const { scene } = loadWithMocks(
  'apps/frontend/src/components/interface-review/analytics-billing/production-analytics.scene.tsx',
  mocks
);

afterEach(cleanup);

describe('ResultsDashboardService.getHealth failed posts payload', () => {
  test('returns failedPosts with group, publishDate, channel/platform, stripped excerpt and normalized reason', async () => {
    const { ResultsDashboardService } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/analytics-results/results-dashboard.service.ts',
      {
        '@contentfactory/nestjs-libraries/content-intelligence/materials/material-presentation': {
          materialCode: () => 'M1',
        },
        '@contentfactory/nestjs-libraries/content-intelligence/text-quality/slop-check': {
          slopCheck: () => ({ issues: [] }),
        },
        '@contentfactory/nestjs-libraries/content-intelligence/social-factory/measurement/youtube-analytics-grant': {
          youtubeDerivationPermitted: () => false,
          youtubeGrantId: (id) => id,
        },
        './results.repository': {
          AnalyticsResultsRepository: class {},
          inferNativePostFormat: () => 'post',
        },
        './results-statistics': {},
        './results-sync.service': { ResultsSyncService: class {} },
        './tracked-links.service': { TrackedLinksService: class {} },
      }
    );

    const repo = {
      listOrganizationIntegrationsForHealth: async () => [
        {
          id: 'int-1',
          name: 'Tech Digest',
          displayName: 'Tech Digest TG',
          providerIdentifier: 'telegram',
          disabled: false,
          refreshNeeded: false,
        },
      ],
      listFailedNativePostsInWindow: async () => [
        {
          id: 'post-err-1',
          group: 'grp-err-1',
          publishDate: new Date('2026-12-02T11:30:00.000Z'),
          integrationId: 'int-1',
          content: '<p>Hello <b>world</b>&nbsp;announcement</p>',
          title: null,
          settings: null,
          error: '429 rate limit exceeded',
          integration: {
            id: 'int-1',
            name: 'Tech Digest',
            displayName: 'Tech Digest TG',
            providerIdentifier: 'telegram',
          },
        },
      ],
    };

    const service = new ResultsDashboardService(repo, {});
    const health = await service.getHealth('org-1', { days: 30 }, new Date('2026-12-10T00:00:00.000Z'));

    expect(health.requiresAttention).toBe(true);
    expect(health.failedPostsCount).toBe(1);
    expect(health.failedPosts).toEqual([
      {
        id: 'post-err-1',
        group: 'grp-err-1',
        publishDate: '2026-12-02T11:30:00.000Z',
        integrationId: 'int-1',
        channelName: 'Tech Digest TG',
        platform: 'telegram',
        excerpt: 'Hello world announcement',
        reason: 'rate_limited',
      },
    ]);
    expect(health.failureReasons).toEqual([{ reason: 'rate_limited', count: 1 }]);
  });
});

describe('buildCalendarWeekHref', () => {
  test('computes Monday-Sunday ISO week query params for /launches', () => {
    expect(buildCalendarWeekHref('2026-12-02T14:30:00.000Z')).toBe(
      '/launches?display=week&startDate=2026-11-30&endDate=2026-12-06'
    );
    expect(buildCalendarWeekHref('2026-12-06T20:00:00.000Z')).toBe(
      '/launches?display=week&startDate=2026-11-30&endDate=2026-12-06'
    );
    expect(buildCalendarWeekHref('not-a-date')).toBe('/launches');
  });
});

describe('ResultsDashboardView failed posts list and quick actions', () => {
  const buildOverviewWithFailedPosts = () => ({
    ...scene.fixture.overview,
    health: {
      requiresAttention: true,
      failedPostsCount: 2,
      failedPosts: [
        {
          id: 'fp-1',
          group: 'grp-1',
          publishDate: '2026-12-02T14:30:00.000Z',
          integrationId: 'ch-1',
          channelName: 'Основной Telegram',
          platform: 'telegram',
          excerpt: 'Еженедельный дайджест продуктовых обновлений',
          reason: 'network_timeout',
        },
        {
          id: 'fp-2',
          group: 'grp-2',
          publishDate: '2026-12-04T09:00:00.000Z',
          integrationId: 'ch-2',
          channelName: 'YouTube Shorts',
          platform: 'youtube',
          excerpt: 'Очень длинное видео с ошибкой доступа',
          reason: 'auth_expired',
        },
      ],
      failureReasons: [
        { reason: 'network_timeout', count: 1 },
        { reason: 'auth_expired', count: 1 },
      ],
      reconnectChannels: [],
      disabledChannels: [],
    },
  });

  test('renders failed posts details, week calendar links, and armed single/batch dismiss for editors', () => {
    const onDismissFailedPost = jest.fn();
    const onDismissAllFailedPosts = jest.fn();
    const overview = buildOverviewWithFailedPosts();

    render(
      h(ResultsDashboardView, {
        state: 'default',
        locale: 'ru',
        days: 30,
        overview,
        posts: scene.fixture.posts,
        releases: scene.fixture.releases,
        insights: scene.fixture.insights,
        onDismissFailedPost,
        onDismissAllFailedPosts,
      })
    );

    const healthAside = document.querySelector(
      '[data-results-health="attention-required"]'
    );
    const trigger = within(healthAside).getByRole('button');
    fireEvent.click(trigger);

    expect(healthAside.textContent).toContain('Основной Telegram');
    expect(healthAside.textContent).toContain('Еженедельный дайджест продуктовых обновлений');
    expect(healthAside.textContent).toContain('Сетевой таймаут площадки');
    expect(healthAside.textContent).toContain('Истёк или отозван доступ к каналу');

    const calendarLink1 = healthAside.querySelector(
      '[data-failed-post-calendar="fp-1"]'
    );
    expect(calendarLink1.getAttribute('href')).toBe(
      '/launches?display=week&startDate=2026-11-30&endDate=2026-12-06'
    );

    // Armed confirm for single post dismiss
    const singleDismiss = healthAside.querySelector(
      '[data-failed-post-dismiss="fp-1"]'
    );
    expect(singleDismiss.getAttribute('data-confirm-armed')).toBe('false');
    fireEvent.click(singleDismiss);
    expect(singleDismiss.getAttribute('data-confirm-armed')).toBe('true');
    expect(onDismissFailedPost).not.toHaveBeenCalled();
    fireEvent.click(singleDismiss);
    expect(onDismissFailedPost).toHaveBeenCalledTimes(1);
    expect(onDismissFailedPost).toHaveBeenCalledWith(
      overview.health.failedPosts[0]
    );

    // Armed confirm for batch dismiss all
    const dismissAll = healthAside.querySelector('[data-results-dismiss-all="true"]');
    expect(dismissAll.getAttribute('data-confirm-armed')).toBe('false');
    fireEvent.click(dismissAll);
    expect(dismissAll.getAttribute('data-confirm-armed')).toBe('true');
    expect(onDismissAllFailedPosts).not.toHaveBeenCalled();
    fireEvent.click(dismissAll);
    expect(onDismissAllFailedPosts).toHaveBeenCalledTimes(1);
  });

  test('hides dismiss buttons for read-only roles when dismiss callbacks are omitted', () => {
    render(
      h(ResultsDashboardView, {
        state: 'default',
        locale: 'ru',
        days: 30,
        overview: buildOverviewWithFailedPosts(),
        posts: scene.fixture.posts,
        releases: scene.fixture.releases,
        insights: scene.fixture.insights,
      })
    );

    const healthAside = document.querySelector(
      '[data-results-health="attention-required"]'
    );
    fireEvent.click(within(healthAside).getByRole('button'));

    expect(
      healthAside.querySelector('[data-failed-post-calendar="fp-1"]')
    ).not.toBeNull();
    expect(
      healthAside.querySelector('[data-failed-post-dismiss="fp-1"]')
    ).toBeNull();
    expect(
      healthAside.querySelector('[data-results-dismiss-all="true"]')
    ).toBeNull();
  });
});

describe('AnalyticsScreen dismiss wiring and role gating', () => {
  test('calls DELETE /posts/:group, revalidates overview, and hides delete controls for USER role', async () => {
    let role = 'EDITOR';
    const fetchCalls = [];
    const showToast = jest.fn();
    let remainingFailed = [
      {
        id: 'fp-1',
        group: 'grp-1',
        publishDate: '2026-12-02T14:30:00.000Z',
        integrationId: 'ch-1',
        channelName: 'TG',
        platform: 'telegram',
        excerpt: 'Failed 1',
        reason: 'network_timeout',
      },
      {
        id: 'fp-2',
        group: 'grp-2',
        publishDate: '2026-12-03T14:30:00.000Z',
        integrationId: 'ch-1',
        channelName: 'TG',
        platform: 'telegram',
        excerpt: 'Failed 2',
        reason: 'rate_limited',
      },
    ];
    let capturedViewProps = null;
    const overviewSubscribers = new Set();

    const { AnalyticsScreen } = loadWithMocks(
      'apps/frontend/src/components/platform-analytics/analytics.screen.tsx',
      {
        'next/navigation': {
          useRouter: () => ({ push: jest.fn() }),
        },
        swr: {
          __esModule: true,
          default: (key) => {
            const [, setTick] = React.useState(0);
            React.useEffect(() => {
              if (typeof key === 'string' && key.startsWith('/analytics/overview')) {
                const cb = () => setTick((t) => t + 1);
                overviewSubscribers.add(cb);
                return () => overviewSubscribers.delete(cb);
              }
              return undefined;
            }, [key]);
            if (typeof key === 'string' && key.startsWith('/analytics/overview')) {
              return {
                data: {
                  ...scene.fixture.overview,
                  health: {
                    requiresAttention: remainingFailed.length > 0,
                    failedPostsCount: remainingFailed.length,
                    failedPosts: remainingFailed,
                    failureReasons: [],
                    reconnectChannels: [],
                    disabledChannels: [],
                  },
                },
                isLoading: false,
                error: null,
                mutate: jest.fn(async () => {
                  for (const cb of overviewSubscribers) cb();
                }),
              };
            }
            return {
              data: undefined,
              isLoading: false,
              error: null,
              mutate: jest.fn(async () => undefined),
            };
          },
        },
        '@contentfactory/helpers/utils/custom.fetch': {
          useFetch: () => async (url, init) => {
            fetchCalls.push({ url, method: init?.method || 'GET' });
            if (init?.method === 'DELETE' && url.startsWith('/posts/')) {
              const group = decodeURIComponent(url.replace('/posts/', ''));
              remainingFailed = remainingFailed.filter((f) => f.group !== group);
              return { ok: true, status: 200, json: async () => ({ error: true }) };
            }
            return { ok: true, status: 200, json: async () => ({}) };
          },
        },
        '@contentfactory/frontend/components/layout/user.context': {
          useUser: () => ({ role }),
        },
        '@contentfactory/react/toaster/toaster': {
          useToaster: () => ({ show: showToast }),
        },
        '@contentfactory/react/translation/use-interface-language': {
          useInterfaceLanguage: () => 'ru',
        },
        './results.dashboard.view': {
          ResultsDashboardView: (props) => {
            capturedViewProps = props;
            return h('div', { 'data-mock-results-view': 'true' });
          },
          resolveResultsSurfaceState: () => 'default',
        },
      }
    );

    const view = render(h(AnalyticsScreen));
    expect(typeof capturedViewProps.onDismissFailedPost).toBe('function');
    expect(typeof capturedViewProps.onDismissAllFailedPosts).toBe('function');

    await act(async () => {
      await capturedViewProps.onDismissFailedPost(remainingFailed[0]);
    });
    expect(fetchCalls).toContainEqual({ url: '/posts/grp-1', method: 'DELETE' });
    expect(showToast).toHaveBeenCalledWith('Сбойный пост сброшен', 'success');

    await act(async () => {
      await capturedViewProps.onDismissAllFailedPosts();
    });
    expect(fetchCalls).toContainEqual({ url: '/posts/grp-2', method: 'DELETE' });
    expect(showToast).toHaveBeenCalledWith('Сброшено сбойных постов: 1', 'success');

    view.unmount();
    role = 'USER';
    render(h(AnalyticsScreen));
    await waitFor(() => {
      expect(capturedViewProps.onDismissFailedPost).toBeUndefined();
      expect(capturedViewProps.onDismissAllFailedPosts).toBeUndefined();
    });
  });
});
