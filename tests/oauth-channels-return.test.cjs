'use strict';

const React = require('react');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost/channels',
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
global.IS_REACT_ACT_ENVIRONMENT = true;

const { act, cleanup, fireEvent, render, waitFor } = require('@testing-library/react');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const h = React.createElement;

const ruTranslations = require('../libraries/react-shared-libraries/src/translation/locales/ru/translation.json');

const oauthReturn = loadTypeScriptModule(
  'apps/frontend/src/components/launches/oauth-return.ts'
);

afterEach(() => {
  cleanup();
  dom.window.history.replaceState({}, '', 'http://localhost/channels');
});

describe('oauth-return helpers', () => {
  test('sanitizeReturnTo allows safe relative paths and mobile deep links, rejects open redirects', () => {
    expect(oauthReturn.sanitizeReturnTo('/channels')).toBe('/channels');
    expect(oauthReturn.sanitizeReturnTo(' /channels/ch-1?tab=connection ')).toBe(
      '/channels/ch-1?tab=connection'
    );
    expect(oauthReturn.sanitizeReturnTo('contentfactory://integrations')).toBe(
      'contentfactory://integrations'
    );
    expect(oauthReturn.sanitizeReturnTo('//evil.example/channels')).toBeUndefined();
    expect(oauthReturn.sanitizeReturnTo('https://evil.example/channels')).toBeUndefined();
    expect(oauthReturn.sanitizeReturnTo('javascript:alert(1)')).toBeUndefined();
    expect(oauthReturn.sanitizeReturnTo('')).toBeUndefined();
  });

  test('mergePathQueryParams safely appends callback params even when returnTo already has a query string', () => {
    expect(
      oauthReturn.mergePathQueryParams(
        '/channels?filter=attention',
        '/launches?added=youtube&msg=Channel%20Updated'
      )
    ).toBe('/channels?filter=attention&added=youtube&msg=Channel+Updated');
    expect(
      oauthReturn.mergePathQueryParams(
        '/channels',
        '/launches?added=telegram&msg=Channel%20Added'
      )
    ).toBe('/channels?added=telegram&msg=Channel+Added');
  });

  test('resolveConnectErrorDisplay maps YouTube brand-channel mismatch to clear Russian copy', () => {
    const t = (key, fallback) => ruTranslations[key] || fallback;
    const display = oauthReturn.resolveConnectErrorDisplay(
      'youtube',
      {
        code: 'youtube_channel_mismatch',
        msg: 'Channel not found',
        returnURL: '/channels',
      },
      t
    );
    expect(display.isYoutubeMismatch).toBe(true);
    expect(display.title).toBe(
      'Выбран другой YouTube-канал, выберите нужный бренд-канал на экране Google'
    );
    expect(display.description).toContain('бренд-аккаунт');
  });
});

describe('backend OAuth returnURL and YouTube reconnect mismatch', () => {
  test('NotEnoughScopesFilter forwards code and returnURL alongside msg', () => {
    const { NotEnoughScopes } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/integrations/social.abstract.ts'
    );
    const { NotEnoughScopesFilter } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/integrations/integration.missing.scopes.ts',
      {
        '@contentfactory/nestjs-libraries/integrations/social.abstract': {
          NotEnoughScopes,
        },
      }
    );
    const filter = new NotEnoughScopesFilter();
    let statusCode = 0;
    let payload = null;
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({
          status(code) {
            statusCode = code;
            return this;
          },
          json(body) {
            payload = body;
            return this;
          },
        }),
      }),
    };
    filter.catch(
      new NotEnoughScopes('Channel not found', '/channels', 'youtube_channel_mismatch'),
      host
    );
    expect(statusCode).toBe(409);
    expect(payload).toEqual({
      msg: 'Channel not found',
      code: 'youtube_channel_mismatch',
      returnURL: '/channels',
    });
  });

  function youtubeConnection() {
    const { NotEnoughScopes } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/integrations/social.abstract.ts'
    );
    const redisStore = new Map([
      ['login:st-1', 'verifier-1'],
      ['organization:st-1', 'org-1'],
      ['refresh:st-1', 'UC_expected_channel'],
      ['redirect:st-1', '/channels'],
    ]);
    const ioRedisMock = {
      get: async (k) => (redisStore.has(k) ? redisStore.get(k) : null),
      set: async (k, v) => {
        redisStore.set(k, v);
      },
      del: async (k) => {
        redisStore.delete(k);
      },
    };
    const { NoAuthIntegrationsController } = loadTypeScriptModule(
      'apps/backend/src/api/routes/no.auth.integrations.controller.ts',
      {
        '@contentfactory/nestjs-libraries/analytics-results/results-sync.service': {
          ResultsSyncService: class {},
        },
        '@contentfactory/nestjs-libraries/redis/redis.service': {
          ioRedis: ioRedisMock,
        },
        '@contentfactory/nestjs-libraries/dtos/integrations/connect.integration.dto': {
          ConnectIntegrationDto: class {},
        },
        '@contentfactory/nestjs-libraries/integrations/integration.manager': {
          IntegrationManager: class {},
        },
        '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service': {
          IntegrationService: class {},
        },
        '@contentfactory/backend/services/auth/permissions/permissions.ability': {
          CheckPolicies: () => () => {},
        },
        '@contentfactory/nestjs-libraries/integrations/integration.missing.scopes': {
          NotEnoughScopesFilter: class {
            catch() {}
          },
        },
        '@contentfactory/helpers/auth/auth.service': {
          AuthService: {},
        },
        '@contentfactory/nestjs-libraries/integrations/social.abstract': {
          NotEnoughScopes,
        },
        '@contentfactory/backend/services/auth/permissions/permission.exception.class': {
          AuthorizationActions: { Create: 'create' },
          Sections: { CHANNEL: 'channel' },
        },
        '@contentfactory/nestjs-libraries/integrations/refresh.integration.service': {
          RefreshIntegrationService: class {},
        },
        '@contentfactory/nestjs-libraries/database/prisma/organizations/organization.service': {
          OrganizationService: class {},
        },
        '@contentfactory/nestjs-libraries/database/prisma/product-events/product-events.service': {
          ProductEventsService: class {},
        },
        '@contentfactory/backend/api/routes/public-growth.token': {
          PUBLIC_GROWTH_SERVICE: 'PUBLIC_GROWTH_SERVICE',
        },
      }
    );

    const saveProviderPage = jest.fn(async (_org, id, _body, source) => {
      if (source !== 'web') throw new Error('Integration not found');
      return {id};
    });
    const controller = new NoAuthIntegrationsController(
      {
        getAllowedSocialsIntegrations: () => ['youtube'],
        getSocialIntegration: () => ({
          customFields: null,
          isBetweenSteps: true,
          externalUrl: null,
          authenticate: async () => ({
            id: 'google-user-1',
            accessToken: 'tok',
            refreshToken: 'ref',
            expiresIn: 3600,
            name: 'User',
            picture: '',
            username: '',
          }),
          reConnect: async () => {
            throw new Error('Channel not found');
          },
        }),
      },
      {createOrUpdateIntegration: async () => ({id: 'web-channel'}), saveProviderPage},
      {startRefreshWorkflow: async () => {}},
      { getOrgById: async () => ({ id: 'org-1', apiKey: 'k' }) },
      {recordTrusted: async () => ({recorded: true})},
      {recordTrusted: async () => ({recorded: true})}
    );
    return {controller, redisStore, NotEnoughScopes, saveProviderPage};
  }

  test('only the pending YouTube channel from this web login can complete page selection', async () => {
    const {controller, redisStore, saveProviderPage} = youtubeConnection();
    redisStore.delete('refresh:st-1');
    redisStore.set('product-event-user:st-1', 'user-1');
    const body = {state: 'st-1', code: 'code-1', timezone: '180'};
    const pending = await controller.connectSocialMedia('youtube', body);
    expect(pending.id).toBe('web-channel');
    await expect(controller.saveProviderPage('other', body)).rejects.toThrow('Integration not found');
    await expect(controller.saveProviderPage(pending.id, body)).resolves.toEqual({id: pending.id});
    await expect(controller.saveProviderPage(pending.id, body)).rejects.toThrow('Integration not found');
    expect(saveProviderPage.mock.calls.map(args => args[3])).toEqual(['external', 'web', 'external']);
  });

  test('NoAuthIntegrationsController.connectSocialMedia attaches returnURL and youtube_channel_mismatch when youtube reConnect fails', async () => {
    const {controller, redisStore, NotEnoughScopes} = youtubeConnection();
    // A public or enterprise login has no initiating web user. It cannot
    // exchange a code, including for a pending authorization issued before the change.
    await expect(controller.connectSocialMedia('youtube', {
      state: 'st-1', code: 'code-1', timezone: '180',
    })).rejects.toThrow('Integration not allowed');
    expect(redisStore.has('login:st-1')).toBe(true);
    redisStore.set('product-event-user:st-1', 'user-1');

    let thrown = null;
    try {
      await controller.connectSocialMedia('youtube', {
        state: 'st-1',
        code: 'code-1',
        timezone: '180',
        refresh: 'UC_expected_channel',
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(NotEnoughScopes);
    expect(thrown.message).toBe('Channel not found');
    expect(thrown.returnURL).toBe('/channels');
    expect(thrown.code).toBe('youtube_channel_mismatch');
    expect(redisStore.has('redirect:st-1')).toBe(false);
  });
});

describe('ContinueIntegration OAuth callback and Channels return flow', () => {
  test('ContinueIntegration redirects back to /channels on reconnect success and shows YouTube mismatch message on error', async () => {
    const push = jest.fn();
    let fetchResponder = async () => ({
      status: 200,
      json: async () => ({
        inBetweenSteps: false,
        id: 'int-yt-1',
        onboarding: false,
        pages: [],
        returnURL: '/channels',
      }),
    });

    const { ContinueIntegration } = loadWithMocks(
      'apps/frontend/src/components/launches/continue.integration.tsx',
      {
        'next/navigation': {
          useRouter: () => ({ push }),
        },
        '@contentfactory/frontend/components/layout/redirect': {
          Redirect: ({ url, delay }) =>
            h('div', { 'data-redirect-url': url, 'data-redirect-delay': String(delay) }),
        },
        '@contentfactory/react/translation/get.transation.service.client': {
          useT: () => (key, fallback) => ruTranslations[key] || fallback,
        },
        '@contentfactory/helpers/utils/custom.fetch': {
          useFetch: () => (...args) => fetchResponder(...args),
        },
        '@contentfactory/frontend/components/new-launch/providers/continue-provider/list': {
          continueProviderList: {},
        },
        '@contentfactory/frontend/components/launches/helpers/use.integration': {
          IntegrationContext: React.createContext({}),
        },
        '@contentfactory/frontend/components/layout/set.timezone': {
          newDayjs: () => ({}),
        },
        dayjs: Object.assign(() => ({}), {
          tz: () => ({ utcOffset: () => 180 }),
        }),
        '@contentfactory/react/helpers/variable.context': {
          useVariables: () => ({ extensionId: '', backendUrl: 'http://localhost:3000' }),
        },
      }
    );

    render(
      h(ContinueIntegration, {
        provider: 'youtube',
        searchParams: { code: 'abc', state: 'st1', refresh: 'UC1' },
        logged: true,
      })
    );

    await waitFor(() => {
      expect(push).toHaveBeenCalledWith(
        '/channels?added=youtube&msg=Channel+Updated'
      );
    });

    cleanup();
    push.mockClear();

    fetchResponder = async () => ({
      status: 409,
      json: async () => ({
        msg: 'Channel not found',
        code: 'youtube_channel_mismatch',
        returnURL: '/channels',
      }),
    });

    const errorView = render(
      h(ContinueIntegration, {
        provider: 'youtube',
        searchParams: { code: 'abc', state: 'st2', refresh: 'UC1' },
        logged: true,
      })
    );

    await waitFor(() => {
      expect(errorView.container.textContent).toContain(
        'Выбран другой YouTube-канал, выберите нужный бренд-канал на экране Google'
      );
    });
    expect(errorView.container.textContent).not.toContain(
      'Не удалось добавить провайдера'
    );
    const redirectEl = errorView.container.querySelector('[data-redirect-url]');
    expect(redirectEl.getAttribute('data-redirect-url')).toBe('/channels');
  });

  test('ChannelsScreen passes returnTo="/channels", shows toast on return, reloads, and cleans query params', async () => {
    const push = jest.fn();
    const replace = jest.fn();
    const mutate = jest.fn();
    const showToast = jest.fn();
    const capturedReturnTos = [];
    const searchParams = new URLSearchParams('added=youtube&msg=Channel%20Updated');
    dom.window.history.replaceState(
      {},
      '',
      'http://localhost/channels?added=youtube&msg=Channel%20Updated'
    );

    const { ChannelsScreen } = loadWithMocks(
      'apps/frontend/src/components/channels/channels-screen.tsx',
      {
        'next/link': {
          __esModule: true,
          default: ({ children, ...props }) => h('a', props, children),
        },
        'next/navigation': {
          useRouter: () => ({ push, replace }),
          useSearchParams: () => searchParams,
        },
        '@contentfactory/react/helpers/variable.context': {
          useVariables: () => ({ language: 'ru' }),
        },
        '@contentfactory/react/toaster/toaster': {
          useToaster: () => ({ show: showToast }),
        },
        '@contentfactory/helpers/utils/custom.fetch': {
          useFetch: () => jest.fn(),
        },
        '@contentfactory/react/form/input': {
          Input: ({ standalone, fieldClassName, ...props }) => h('input', props),
        },
        '../layout/user.context': {
          useUser: () => ({ role: 'ADMIN', totalChannels: 10 }),
        },
        '../launches/helpers/use.integration.list': {
          useIntegrationList: () => ({
            data: [
              {
                id: 'ch-1',
                name: 'YT Channel',
                identifier: 'youtube',
                contentLanguage: 'ru',
                time: [],
                inBetweenSteps: false,
                disabled: false,
                writingProfileStored: false,
              },
            ],
            mutate,
            isLoading: false,
            error: null,
          }),
        },
        '../launches/calendar.context': {
          CalendarContext: React.createContext({}),
          calendarDefaults: {},
        },
        '../launches/add.provider.component': {
          AddProviderButton: ({ label = 'Подключить канал', returnTo }) => {
            capturedReturnTos.push(returnTo);
            return h('button', { 'data-return-to': returnTo }, label);
          },
          AddProviderComponent: () => null,
        },
        './channel-parts': {
          ChannelAvatar: () => null,
          ChannelStatus: () => h('span', null, 'работает'),
          ChannelSlots: () => h('span', null, 'без расписания'),
          channelDate: (v) => v || '—',
        },
        './channel-menu': {
          ChannelMenu: ({ returnTo }) => {
            capturedReturnTos.push(returnTo);
            return h('button', null, 'Меню');
          },
        },
        swr: {
          __esModule: true,
          default: () => ({ data: null }),
        },
      }
    );

    await act(async () => {
      render(h(ChannelsScreen));
    });

    expect(showToast).toHaveBeenCalledWith('Канал переподключён', 'success');
    expect(mutate).toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith('/channels');
    expect(capturedReturnTos).toContain('/channels');
  });
});
