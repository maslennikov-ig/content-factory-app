const React = require('react');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/comments',
});
for (const key of ['window', 'document', 'navigator']) {
  Object.defineProperty(global, key, {
    configurable: true,
    value: dom.window[key],
  });
}
global.IS_REACT_ACT_ENVIRONMENT = true;
const { render, screen, cleanup, fireEvent, waitFor } = require('@testing-library/react');
const { SWRConfig } = require('swr');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');
const words = require('../libraries/react-shared-libraries/src/translation/locales/ru/translation.json');
const h = React.createElement;
const translation = { useT: () => (key, fallback) => words[key] || fallback || key };
let channel;
const mutations = jest.fn();
const fetchHelp = async (path, init) => {
  if (init) {
    mutations(path, init.method, JSON.parse(init.body));
    const body = JSON.parse(init.body);
    channel = {
      ...channel,
      intakeEnabled: body.enabled,
      syncHealth: { status: body.enabled ? 'IDLE' : 'DISABLED' },
    };
    return { ok: true, json: async () => body };
  }
  const data = path === '/audience-comments/capabilities'
    ? { matrix: [] }
    : {
        globalPaused: false,
        workspaceDefaults: { mode: 'MANUAL', rules: {} },
        channels: [channel],
      };
  return { ok: true, json: async () => data };
};
const mocks = {
    '@contentfactory/helpers/utils/custom.fetch': { useFetch: () => fetchHelp },
    '@contentfactory/react/translation/get.transation.service.client': translation,
    './get.transation.service.client': translation,
    '../translation/get.transation.service.client': translation,
    '@contentfactory/react/helpers/variable.context': { useVariables: () => ({ language: 'ru' }) },
    '@contentfactory/react/platform/platform.badge': { PlatformBadge: () => null },
    '../layout/user.context': { useUser: () => ({ id: 'actor', orgId: 'org' }) },
    '../ui/surface': {
      EmptyState: () => null,
      ErrorState: () => h('p', null, 'Ошибка'),
      SkeletonRows: () => h('p', null, 'Загрузка'),
    },
    '../ui/layers': {
      Dialog: ({ open, title, children, footer }) =>
        open ? h('div', { role: 'dialog', 'aria-label': title }, children, footer) : null,
    },
    'next/link': { __esModule: true, default: ({ children, ...props }) => h('a', props, children) },
};
const { CommentsSettings } = loadWithMocks(
  'apps/frontend/src/components/audience-comments/settings.tsx',
  mocks
);
const { InboxSyncWarning } = loadWithMocks(
  'apps/frontend/src/components/audience-comments/sync-warning.tsx',
  mocks
);
const draw = (canAdmin = true) => render(
  h(SWRConfig, { value: { provider: () => new Map(), dedupingInterval: 0 } },
    h(CommentsSettings, { canAdmin, canEdit: canAdmin, onChange: () => {} }))
);
const source = () => screen.getByRole('checkbox', { name: 'Тестовый канал · Получать комментарии' });
beforeEach(() => {
  mutations.mockClear();
  channel = {
    integrationId: 'owned-channel',
    name: 'Тестовый канал',
    provider: 'youtube',
    intakeEnabled: false,
    mode: 'AUTOMATIC',
    paused: false,
    channelPaused: false,
    policyRevision: 1,
    rules: {},
    capabilities: {
      displayName: 'YouTube',
      connected: true,
      readiness: 'supported',
      matrix: { applicable: true, supportsRead: true },
      availableModes: {
        MANUAL: { available: true },
        SEMI_AUTOMATIC: { available: true },
        AUTOMATIC: { available: true },
      },
    },
    syncHealth: { status: 'DISABLED' },
  };
});
afterEach(cleanup);
afterAll(() => dom.window.close());

test('the source checkbox is visible collapsed and re-enabling a configured automatic source requires confirmation', async () => {
  draw();
  await waitFor(() => expect(source().checked).toBe(false));
  expect(screen.getByText('Приём выключен')).toBeTruthy();
  expect(screen.queryByRole('button', { name: words.audience_comments_settings_sync })).toBeNull();
  fireEvent.click(source());
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(mutations).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: words.audience_comments_settings_confirm }));
  await waitFor(() => {
    expect(source().checked).toBe(true);
    expect(source().disabled).toBe(false);
  });
  expect(mutations).toHaveBeenLastCalledWith('/audience-comments/sources', 'PATCH', {
    integrationId: 'owned-channel', enabled: true,
  });
  fireEvent.click(source());
  await waitFor(() => expect(source().checked).toBe(false));
  expect(mutations).toHaveBeenLastCalledWith('/audience-comments/sources', 'PATCH', {
    integrationId: 'owned-channel', enabled: false,
  });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('viewers see the source state and cannot change it', async () => {
  draw(false);
  await waitFor(() => expect(source().disabled).toBe(true));
  fireEvent.click(source());
  expect(mutations).not.toHaveBeenCalled();
});

test('one inbox warning covers multiple issues and a filtered channel has its own recovery link', () => {
  const youtube = {
    ...channel,
    integrationId: 'youtube-id',
    name: 'YouTube',
    intakeEnabled: true,
    capabilities: { ...channel.capabilities, readiness: 'token_expired' },
    syncHealth: { status: 'OK' },
  };
  const telegram = {
    ...channel,
    integrationId: 'telegram-id',
    name: 'Telegram',
    provider: 'telegram',
    intakeEnabled: true,
    syncHealth: { status: 'ERROR', lastErrorCode: 'telegram_bot_missing' },
  };
  const channels = [youtube, telegram];
  const onSettings = jest.fn();
  const view = render(h(InboxSyncWarning, { channels, onSettings }));
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.getByText(words.audience_comments_sync_multiple)).toBeTruthy();
  view.rerender(h(InboxSyncWarning, { channels, integrationId: 'youtube-id', onSettings }));
  expect(screen.getAllByRole('status')).toHaveLength(1);
  const reconnect = screen.getByRole('link');
  expect(reconnect.getAttribute('href')).toBe('/channels/youtube-id');
  expect(reconnect.target).toBe('_blank');
  view.rerender(h(InboxSyncWarning, { channels, integrationId: 'telegram-id', onSettings }));
  fireEvent.click(screen.getByRole('button', { name: words.audience_comments_sync_open_settings }));
  expect(onSettings).toHaveBeenCalledWith('telegram-id');
});
