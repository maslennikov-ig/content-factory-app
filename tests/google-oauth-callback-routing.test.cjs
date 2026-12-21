'use strict';

require('reflect-metadata');
const { HttpException, RequestMethod } = require('@nestjs/common');
const { PATH_METADATA, METHOD_METADATA } = require('@nestjs/common/constants');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const PROXY = 'apps/frontend/src/proxy.ts';

function loadProxy() {
  const response = (type, url) => {
    const cookieWrites = [];
    return {
      type,
      ...(url ? { url: String(url) } : {}),
      cookieWrites,
      cookies: { set: (...args) => cookieWrites.push(args) },
    };
  };
  return loadTypeScriptModule(PROXY, {
    'next/server': {
      NextResponse: {
        next: () => response('next'),
        redirect: (url) => response('redirect', url),
      },
    },
    '@contentfactory/helpers/subdomain/subdomain.management': {
      getCookieUrlFromDomain: () => 'localhost',
    },
    '@contentfactory/react/translation/i18n.config': {
      cookieName: 'i18next',
      headerName: 'x-i18next-current-language',
      languageFromBcp47: () => 'ru',
      languageTags: ['ru', 'en'],
      languages: ['ru', 'en'],
    },
  });
}

const requestFor = (pathnameAndQuery, cookies = {}) => ({
  nextUrl: new URL(`http://localhost:4200${pathnameAndQuery}`),
  cookies: {
    get: (name) =>
      cookies[name] !== undefined ? { value: cookies[name] } : undefined,
  },
  headers: new Headers(),
});

describe('Google OAuth callback routing through /integrations/social/youtube', () => {
  const {
    proxy,
    OAUTH_STATE_COOKIE,
    AWAITING_APPROVAL_COOKIE,
  } = loadProxy();

  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://factory.example';
  });

  afterAll(() => {
    delete process.env.FRONTEND_URL;
  });

  test('routes unauthenticated Google sign-in callback with matching oauth_state cookie to /auth?provider=GOOGLE', async () => {
    const state = 'Aa58lViKJhBjrBDXG3Eqa5tbXuKwThzGgnf9y6BfBtQ';
    const result = await proxy(
      requestFor(
        `/integrations/social/youtube?state=${state}&iss=https://accounts.google.com&code=one-time-code&scope=email+profile+https://www.googleapis.com/auth/userinfo.profile+https://www.googleapis.com/auth/userinfo.email+openid`,
        { [OAUTH_STATE_COOKIE]: state }
      )
    );

    expect(result.type).toBe('redirect');
    const redirected = new URL(result.url);
    expect(redirected.origin).toBe('https://factory.example');
    expect(redirected.pathname).toBe('/auth');
    expect(redirected.searchParams.get('provider')).toBe('GOOGLE');
    expect(redirected.searchParams.get('code')).toBe('one-time-code');
    expect(redirected.searchParams.get('state')).toBe(state);
  });

  test('routes authenticated Settings Google link callback with matching oauth_state cookie to /auth?provider=GOOGLE', async () => {
    const state = 'link-state-token-43-characters-long-1234567';
    const result = await proxy(
      requestFor(
        `/integrations/social/youtube?state=${state}&code=link-code&scope=email+profile+openid`,
        {
          auth: 'active-session-jwt',
          [OAUTH_STATE_COOKIE]: state,
        }
      )
    );

    expect(result.type).toBe('redirect');
    const redirected = new URL(result.url);
    expect(redirected.pathname).toBe('/auth');
    expect(redirected.searchParams.get('provider')).toBe('GOOGLE');
    expect(redirected.searchParams.get('code')).toBe('link-code');
    expect(redirected.searchParams.get('state')).toBe(state);
  });

  test('preserves Google sign-in callback even when awaiting-approval marker cookie is set', async () => {
    const state = 'approved-user-google-state-1234567890123456';
    const result = await proxy(
      requestFor(
        `/integrations/social/youtube?state=${state}&code=approved-code&scope=email+profile+openid`,
        {
          [OAUTH_STATE_COOKIE]: state,
          [AWAITING_APPROVAL_COOKIE]: '1',
        }
      )
    );

    expect(result.type).toBe('redirect');
    expect(new URL(result.url).pathname).toBe('/auth');
    expect(new URL(result.url).searchParams.get('provider')).toBe('GOOGLE');
  });

  test('routes expired-cookie unauthenticated Google profile-only callback to /auth recovery instead of YouTube channel adder', async () => {
    const result = await proxy(
      requestFor(
        '/integrations/social/youtube?state=expired-state&code=stale-code&scope=email+profile+https://www.googleapis.com/auth/userinfo.profile+https://www.googleapis.com/auth/userinfo.email+openid'
      )
    );

    expect(result.type).toBe('redirect');
    expect(new URL(result.url).pathname).toBe('/auth');
    expect(new URL(result.url).searchParams.get('provider')).toBe('GOOGLE');
  });

  test.each([
    'https://www.googleapis.com/auth/userinfo.profile+https://www.googleapis.com/auth/youtube.force-ssl+https://www.googleapis.com/auth/youtube.readonly+https://www.googleapis.com/auth/yt-analytics.readonly',
    'https://www.googleapis.com/auth/userinfo.profile+https://www.googleapis.com/auth/youtube+https://www.googleapis.com/auth/youtube.upload',
  ])('lets authenticated and public YouTube channel connection callbacks pass straight to ContinueIntegration (%s)', async (youtubeScope) => {
    const authenticated = await proxy(
      requestFor(
        `/integrations/social/youtube?state=yt-channel-state&code=yt-code&scope=${youtubeScope}`,
        { auth: 'active-session-jwt' }
      )
    );
    expect(authenticated.type).toBe('next');

    const publicCustomerLink = await proxy(
      requestFor(
        `/integrations/social/youtube?state=public-yt-state&code=yt-code&scope=${youtubeScope}`
      )
    );
    expect(publicCustomerLink.type).toBe('next');
  });
});

describe('Google single-redirect purpose isolation and Settings link return', () => {
  const { identityLinkReturnUrl } = loadTypeScriptModule(
    'apps/frontend/src/components/auth/identity-link-return.ts'
  );

  const store = new Map();
  const fakeRedis = {
    get: jest.fn(async (key) => store.get(key) || null),
    set: jest.fn(async (key, value) => {
      store.set(key, value);
      return 'OK';
    }),
    getdel: jest.fn(async (key) => {
      const val = store.get(key) || null;
      store.delete(key);
      return val;
    }),
  };

  const oauthState = loadTypeScriptModule(
    'apps/backend/src/services/auth/providers/oauth.state.ts',
    {
      '@contentfactory/backend/services/auth/providers.interface': {},
      '@contentfactory/nestjs-libraries/redis/redis.service': {
        ioRedis: fakeRedis,
      },
    }
  );

  const tokenExchanges = [];
  class FakeOAuth2 {
    constructor(cfg) {
      this.cfg = cfg;
    }
    generateAuthUrl(opts) {
      const u = new URL('https://accounts.google.test/o/oauth2/v2/auth');
      u.searchParams.set('redirect_uri', opts.redirect_uri);
      u.searchParams.set('state', opts.state);
      return u.toString();
    }
    async getToken(code) {
      tokenExchanges.push({ code, redirectUri: this.cfg.redirectUri });
      return { tokens: { access_token: 'google-token' } };
    }
    setCredentials() {}
  }

  const { GoogleProvider } = loadTypeScriptModule(
    'apps/backend/src/services/auth/providers/google.provider.ts',
    {
      '@contentfactory/backend/services/auth/providers.interface': {
        AuthProviderAbstract: class {},
        AuthProvider: () => (target) => target,
      },
      '@contentfactory/backend/services/auth/providers/oauth.state': oauthState,
      '@contentfactory/nestjs-libraries/integrations/social/google.sdk': {
        loadGoogleApis: async () => ({
          google: { auth: { OAuth2: FakeOAuth2 } },
        }),
      },
    }
  );

  const { AuthController } = loadTypeScriptModule(
    'apps/backend/src/api/routes/auth.controller.ts',
    {
      '../redis/redis.service': {
        ioRedis: { status: 'ready', duplicate: () => ({}) },
      },
      '@contentfactory/backend/services/auth/auth.service': {
        AuthService: class {},
      },
      '@contentfactory/nestjs-libraries/services/email.service': {
        EmailService: class {},
      },
      '@contentfactory/nestjs-libraries/auth/team-invitation': {
        inspectTeamInvitation: async () => null,
        TeamInvitationError: class extends Error {},
      },
    }
  );

  beforeEach(() => {
    store.clear();
    tokenExchanges.length = 0;
    process.env.FRONTEND_URL = 'https://factory.example';
    process.env.YOUTUBE_CLIENT_ID = 'yt-client';
    process.env.YOUTUBE_CLIENT_SECRET = 'yt-secret';
  });

  afterAll(() => {
    delete process.env.FRONTEND_URL;
    delete process.env.YOUTUBE_CLIENT_ID;
    delete process.env.YOUTUBE_CLIENT_SECRET;
  });

  test('Google link flow sends Google the single registered YouTube callback and binds purpose against cross-flow misuse', async () => {
    const provider = new GoogleProvider();
    const linkUrl = new URL(
      await provider.generateLink({
        redirect_uri: 'https://factory.example/settings',
      })
    );
    const linkState = linkUrl.searchParams.get('state');
    expect(linkUrl.searchParams.get('redirect_uri')).toBe(
      'https://factory.example/integrations/social/youtube'
    );

    await expect(
      provider.getStatePurpose({ state: linkState, browserState: linkState })
    ).resolves.toBe('link');

    // A code/state issued for Settings account-linking cannot be spent on login.
    await expect(
      provider.getToken('code-for-link', undefined, {
        state: linkState,
        browserState: linkState,
      })
    ).rejects.toThrow(/different purpose/i);

    // Re-issue a fresh link state and spend it through the Settings link path.
    const secondLinkUrl = new URL(
      await provider.generateLink({
        redirect_uri: 'https://factory.example/settings',
      })
    );
    const secondState = secondLinkUrl.searchParams.get('state');
    await expect(
      provider.getToken(
        'code-for-link-2',
        'https://factory.example/settings',
        { state: secondState, browserState: secondState }
      )
    ).resolves.toBe('google-token');
    expect(tokenExchanges).toEqual([
      {
        code: 'code-for-link-2',
        redirectUri: 'https://factory.example/integrations/social/youtube',
      },
    ]);

    // Conversely, a login state cannot be spent on Settings account-linking.
    const loginUrl = new URL(await provider.generateLink());
    const loginState = loginUrl.searchParams.get('state');
    await expect(
      provider.getStatePurpose({ state: loginState, browserState: loginState })
    ).resolves.toBe('login');
    await expect(
      provider.getToken('code-for-login', 'https://factory.example/settings', {
        state: loginState,
        browserState: loginState,
      })
    ).rejects.toThrow(/different purpose/i);
  });

  test('identityLinkReturnUrl forwards GOOGLE link callbacks to /settings and rejects provider mismatch', () => {
    const googleIntent = JSON.stringify({
      provider: 'GOOGLE',
      redirectUri: 'https://factory.example/settings',
      state: 'g-state',
      expiresAt: 5_000,
    });
    expect(
      identityLinkReturnUrl({
        search: '?provider=GOOGLE&code=g-code&state=g-state',
        rawIntent: googleIntent,
        now: 1_000,
      })
    ).toBe('/settings?code=g-code&state=g-state');

    expect(
      identityLinkReturnUrl({
        search: '?provider=TELEGRAM&code=g-code&state=g-state',
        rawIntent: googleIntent,
        now: 1_000,
      })
    ).toBeNull();
  });

  test('exposes GET /auth/google/state with no-store and 400 refusal on invalid state', async () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AuthController.prototype.googleState)
    ).toBe('/google/state');
    expect(
      Reflect.getMetadata(METHOD_METADATA, AuthController.prototype.googleState)
    ).toBe(RequestMethod.GET);

    const response = { header: jest.fn() };
    const okController = new AuthController(
      { googleStatePurpose: jest.fn(async () => 'login') },
      {}
    );
    await expect(
      okController.googleState(
        'st',
        { cookies: { oauth_state: 'st' } },
        response
      )
    ).resolves.toEqual({ purpose: 'login' });
    expect(response.header).toHaveBeenCalledWith('Cache-Control', 'no-store');

    const failController = new AuthController(
      {
        googleStatePurpose: jest.fn(async () => {
          throw new Error('expired');
        }),
      },
      {}
    );
    await expect(
      failController.googleState('st', {}, response)
    ).rejects.toBeInstanceOf(HttpException);
  });
});
