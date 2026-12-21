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
const translation = { useT: () => (key, fallback) => {
  const text = words[key] || fallback || key;
  return typeof fallback === 'object'
    ? text.replace('{{recipient}}', fallback.recipient)
    : text;
} };
let channel;
let otherChannel;
let consent;
let consentConflict;
const mutations = jest.fn();
const fetchHelp = async (path, init) => {
  if (path === '/audience-comments/channels/owned-channel/data-consent') {
    if (init) {
      const body = JSON.parse(init.body);
      mutations(path, init.method, body);
      if (consentConflict) {
        consentConflict = false;
        consent = { ...consent, revision: 'new-revision' };
        return { ok: false, status: 409 };
      }
      consent = {
        ...consent,
        [body.purpose]: body.granted,
        pendingWithdrawal: consent.pendingWithdrawal.filter((purpose) => purpose !== body.purpose),
        revision: 'updated-revision',
      };
      channel = {
        ...channel,
        aiAllowed: consent.ai,
        capabilities: {
          ...channel.capabilities,
          availableModes: {
            ...channel.capabilities.availableModes,
            SEMI_AUTOMATIC: { available: consent.ai },
            AUTOMATIC: { available: false },
          },
        },
      };
    }
    return { ok: true, json: async () => consent };
  }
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
        channels: [channel, otherChannel].filter(Boolean),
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
const { ThreadRow } = loadWithMocks(
  'apps/frontend/src/components/audience-comments/comment-thread.tsx',
  mocks
);
const draw = (canAdmin = true, integrationId) => render(
  h(SWRConfig, { value: { provider: () => new Map(), dedupingInterval: 0, loadingTimeout: 0 } },
    h(CommentsSettings, { canAdmin, canEdit: canAdmin, integrationId, onChange: () => {} }))
);
const source = () => screen.getByRole('checkbox', { name: 'Тестовый канал · Получать комментарии' });
beforeEach(() => {
  mutations.mockClear();
  otherChannel = undefined;
  consentConflict = false;
  consent = {
    enabled: true, canGrant: true, canRevoke: true, needsReconnect: false,
    revision: 'initial-revision', ai: false, telegram: false, agents: false,
    aiRecipient: 'OpenRouter → OpenAI', telegramReady: true, agentsReady: true,
    pendingWithdrawal: [],
  };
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

test('restricted YouTube retains receipt and sync without presenting automation', async () => {
  channel = {
    ...channel,
    dataRestricted: true,
    intakeEnabled: true,
    syncHealth: { status: 'OK' },
  };
  draw(true, channel.integrationId);
  await waitFor(() => expect(source().checked).toBe(true));
  expect(screen.getByText(words.audience_comments_settings_data_restricted)).toBeTruthy();
  expect(screen.queryByText(words.audience_comments_settings_emergency)).toBeNull();
  expect(screen.queryByText(words.audience_comments_settings_workspace)).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByText(words.audience_comments_settings_limits)).toBeNull();
  expect(screen.getByRole('button', { name: words.audience_comments_settings_sync })).toBeTruthy();
});

test('workspace automation stays available for other channels without a restricted YouTube inheriting blocker', async () => {
  channel = {
    ...channel,
    intakeEnabled: true,
    policyRevision: 0,
    capabilities: {
      ...channel.capabilities,
      dataRestricted: true,
      availableModes: {
        ...channel.capabilities.availableModes,
        SEMI_AUTOMATIC: { available: false },
        AUTOMATIC: { available: false },
      },
    },
    syncHealth: { status: 'OK' },
  };
  otherChannel = {
    ...channel,
    integrationId: 'other-channel',
    name: 'Другой канал',
    provider: 'telegram',
    capabilities: {
      ...channel.capabilities,
      dataRestricted: false,
      availableModes: {
        MANUAL: { available: true },
        SEMI_AUTOMATIC: { available: true },
        AUTOMATIC: { available: true },
      },
    },
  };
  draw(true, channel.integrationId);
  await waitFor(() => expect(source().checked).toBe(true));
  expect(screen.getByText(words.audience_comments_settings_data_restricted)).toBeTruthy();
  expect(screen.getAllByRole('combobox')).toHaveLength(1);
  expect(screen.getByRole('option', { name: words.audience_comments_settings_auto }).disabled).toBe(false);
  expect(screen.getByText(words.audience_comments_settings_workspace)).toBeTruthy();
});

test('consent is separate for each purpose and grants only on deliberate action with the current revision', async () => {
  channel = {
    ...channel, mode: 'MANUAL', dataRestricted: true, intakeEnabled: true,
    syncHealth: { status: 'OK' },
  };
  draw(true, channel.integrationId);
  const ai = () => screen.getByRole('checkbox', { name: words.audience_comments_consent_ai });
  const telegram = () => screen.getByRole('checkbox', { name: words.audience_comments_consent_telegram });
  const agents = () => screen.getByRole('checkbox', { name: words.audience_comments_consent_agents });
  await waitFor(() => expect(ai().checked).toBe(false));
  expect(telegram().checked).toBe(false);
  expect(agents().checked).toBe(false);
  expect(mutations).not.toHaveBeenCalled();
  expect(screen.getByText(/OpenRouter → OpenAI/)).toBeTruthy();
  expect(screen.getByRole('link', { name: words.privacy_policy }).getAttribute('href')).toBe('/privacy');
  fireEvent.click(ai());
  await waitFor(() => expect(ai().checked && !ai().disabled).toBe(true));
  expect(mutations).toHaveBeenLastCalledWith('/audience-comments/channels/owned-channel/data-consent', 'PUT', {
    purpose: 'ai', granted: true, revision: 'initial-revision',
  });
  expect(telegram().checked).toBe(false);
  expect(agents().checked).toBe(false);
  expect(screen.getByRole('option', { name: words.audience_comments_settings_semi })).toBeTruthy();
  expect(screen.queryByRole('option', { name: words.audience_comments_settings_auto })).toBeNull();
  fireEvent.click(ai());
  await waitFor(() => expect(!ai().checked && !ai().disabled).toBe(true));
  expect(mutations).toHaveBeenLastCalledWith('/audience-comments/channels/owned-channel/data-consent', 'PUT', {
    purpose: 'ai', granted: false, revision: 'updated-revision',
  });
});

test('a stale consent revision refreshes the form and does not enable the requested grant', async () => {
  channel = { ...channel, dataRestricted: true };
  consentConflict = true;
  draw(true, channel.integrationId);
  const agents = () => screen.getByRole('checkbox', { name: words.audience_comments_consent_agents });
  await waitFor(() => expect(agents().checked).toBe(false));
  fireEvent.click(agents());
  await waitFor(() => expect(screen.getByText(words.audience_comments_consent_changed)).toBeTruthy());
  await waitFor(() => expect(agents().disabled).toBe(false));
  expect(agents().checked).toBe(false);
  fireEvent.click(agents());
  await waitFor(() => expect(agents().checked).toBe(true));
  expect(mutations).toHaveBeenLastCalledWith('/audience-comments/channels/owned-channel/data-consent', 'PUT', {
    purpose: 'agents', granted: true, revision: 'new-revision',
  });
});

test('an inactive old grant can be withdrawn without a usable destination or connected account', async () => {
  channel = {
    ...channel, dataRestricted: true,
    capabilities: { ...channel.capabilities, connected: false },
  };
  consent = {
    ...consent, canGrant: false, needsReconnect: true,
    aiRecipient: '', pendingWithdrawal: ['ai'],
  };
  draw(true, channel.integrationId);
  const ai = () => screen.getByRole('checkbox', { name: words.audience_comments_consent_ai });
  await waitFor(() => expect(ai().disabled).toBe(true));
  expect(ai().checked).toBe(false);
  expect(screen.getByText(words.audience_comments_consent_inactive)).toBeTruthy();
  expect(screen.getByText(words.audience_comments_consent_reconnect)).toBeTruthy();
  const withdraw = screen.getByRole('button', { name: words.audience_comments_consent_withdraw_previous + ' · ' + words.audience_comments_consent_ai });
  expect(withdraw.disabled).toBe(false);
  fireEvent.click(withdraw);
  await waitFor(() => expect(screen.queryByText(words.audience_comments_consent_inactive)).toBeNull());
  expect(mutations).toHaveBeenLastCalledWith('/audience-comments/channels/owned-channel/data-consent', 'PUT', {
    purpose: 'ai', granted: false, revision: 'initial-revision',
  });
});

test('restricted thread hides old AI content and actions while allowing a fresh manual reply', () => {
  const restricted = {
    ...channel,
    capabilities: { ...channel.capabilities, dataRestricted: true, matrix: { supportsReply: true } },
  };
  const thread = {
    id: 'thread', integrationId: channel.integrationId, platform: 'youtube',
    status: 'WAITING_APPROVAL', unread: true, latestCommentHash: 'hash',
    latestCommentText: 'A new comment', externalAuthorName: 'Viewer',
    isPotentialLead: true, leadReason: 'Old lead score',
    drafts: [{ id: 'old', revision: 1, status: 'APPROVED', currentText: 'Old AI reply' }],
    deliveries: [],
  };
  const onAction = jest.fn();
  function Row() {
    const [edit, change] = React.useState({ text: 'Old AI edit', draftId: 'old', revision: 1, hash: 'hash' });
    return h(ThreadRow, {
      thread, channel: restricted, focused: true, canEdit: true, canAdmin: true,
      busy: false, edit, change, onAction, details: () => {}, settings: () => {}, open: () => {},
    });
  }
  render(h(Row));
  const input = screen.getByRole('textbox');
  expect(input.value).toBe('');
  expect(screen.queryByText('Old lead score')).toBeNull();
  expect(screen.queryByRole('button', { name: words.audience_comments_generate })).toBeNull();
  expect(screen.queryByRole('button', { name: words.approve })).toBeNull();
  expect(screen.queryByRole('button', { name: words.audience_comments_dismiss })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: words.more_actions }));
  expect(screen.queryByRole('button', { name: words.audience_comments_idea })).toBeNull();
  expect(screen.queryByRole('button', { name: words.audience_comments_escalate })).toBeNull();
  expect(screen.getByRole('button', { name: words.audience_comments_read })).toBeTruthy();
  fireEvent.change(input, { target: { value: 'Свежий ответ' } });
  fireEvent.click(screen.getByRole('button', { name: words.audience_comments_send + ' · Viewer' }));
  expect(onAction).toHaveBeenCalledWith('send', 'Свежий ответ');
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
