const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const dir = 'libraries/nestjs-libraries/src/integrations/social/';
const env = process.env;
const originalFetch = global.fetch;
const config = {
  INSTAGRAM_UNIFIED_APP_ID: '12345',
  INSTAGRAM_UNIFIED_APP_SECRET: 'private-test-value',
  INSTAGRAM_UNIFIED_CONFIG_ID: '56789',
  FRONTEND_URL: 'https://app.example.test',
};
const load = () => loadTypeScriptModule(dir + 'instagram.unified.ts');
beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 9, 10));
  process.env = { ...env, ...config, INSTAGRAM_UNIFIED_REDIRECT_URI: '' };
  global.fetch = jest.fn();
});
afterEach(() => {
  jest.restoreAllMocks();
  process.env = env;
  global.fetch = originalFetch;
});

const reply = (value, status = 200) =>
  global.fetch.mockResolvedValueOnce(
    new Response(JSON.stringify(value), { status })
  );
const token = { access_token: 'private-test-token', expires_in: 3600 };
const client = { id: '7654', client_business_id: '98' };
const page = { id: '123', username: 'test_ig' };
const second = { id: '456', username: 'second_ig' };
const login = () => load().instagramUnifiedLogin;
test('builds the Meta dialog with a fresh bound state, matching callback and no secret or legacy scopes', () => {
  const flow = login();
  const a = flow.start();
  const b = flow.start();
  expect(a.state).toMatch(/^igul_[a-zA-Z0-9_-]{32,}$/);
  expect(a.state).not.toBe(b.state);
  const url = new URL(a.url);
  expect(url.origin + url.pathname).toBe(
    'https://www.facebook.com/dialog/oauth'
  );
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: '12345',
    config_id: '56789',
    state: a.state,
    response_type: 'code',
    prompt: 'login',
    redirect_uri:
      config.FRONTEND_URL + '/integrations/social/instagram-standalone',
  });
  expect(url.searchParams.has('scope')).toBe(false);
  expect(a.url).not.toContain(config.INSTAGRAM_UNIFIED_APP_SECRET);
  expect(a.codeVerifier).toMatch(/^account:instagram:/);
  expect(flow.enabled()).toBe(true);
  delete process.env.INSTAGRAM_UNIFIED_APP_SECRET;
  expect(flow.enabled()).toBe(false);
  expect(() => flow.start()).toThrow();
});
test('rejects external callback overrides, accepts a loopback-only development receiver', () => {
  process.env.INSTAGRAM_UNIFIED_REDIRECT_URI = 'https://evil.example/redirect';
  expect(login().enabled()).toBe(false);
  process.env.NODE_ENV = 'development';
  process.env.FRONTEND_URL = 'http://127.0.0.1:4200';
  process.env.INSTAGRAM_UNIFIED_REDIRECT_URI =
    'https://localhost:4443/integrations/social/instagram-standalone';
  expect(login().enabled()).toBe(true);
  process.env.NODE_ENV = 'production';
  expect(login().enabled()).toBe(false);
});
test('a temporary callback needs a separately pinned host and the isolated local preview', () => {
  const host = 'temporary-example.trycloudflare.com';
  const path = '/integrations/social/instagram-standalone';
  const env = process.env;
  env.NODE_ENV = 'development';
  env.FRONTEND_URL = 'http://127.0.0.1:4457';
  delete env.INSTAGRAM_UNIFIED_LOCAL_TUNNEL_HOST;
  env.INSTAGRAM_UNIFIED_REDIRECT_URI = 'https://' + host + path;
  expect(login().enabled()).toBe(false);
  env.INSTAGRAM_UNIFIED_LOCAL_TUNNEL_HOST = host;
  expect(new URL(login().start().url).searchParams.get('redirect_uri')).toBe(
    env.INSTAGRAM_UNIFIED_REDIRECT_URI
  );
  for (const other of [
    'https://other.trycloudflare.com',
    'https://temporary-example.trycloudflare.com.evil.test',
    'http://' + host,
    'https://' + host + ':4443',
  ]) {
    env.INSTAGRAM_UNIFIED_REDIRECT_URI = other + path;
    expect(login().enabled()).toBe(false);
  }
  env.INSTAGRAM_UNIFIED_REDIRECT_URI = 'https://' + host + path;
  env.FRONTEND_URL = 'https://app.example.test';
  expect(login().enabled()).toBe(false);
  env.FRONTEND_URL = 'http://127.0.0.1:4457';
  env.NODE_ENV = 'production';
  expect(login().enabled()).toBe(false);
});
test('exchanges once, discovers assigned accounts without a Page, never treats /me as the profile', async () => {
  const flow = login(),
    start = flow.start();
  reply(token);
  reply(client);
  reply({ data: [page] });
  const result = await flow.exchange('one-use-code', start.codeVerifier);
  expect(result).toMatchObject({
    id: page.id,
    username: page.username,
    accessToken: token.access_token,
    expiresIn: 3600,
    connectionContext: { clientBusinessId: '98', configId: '56789' },
  });
  expect(result.refreshToken).toBeUndefined();
  const calls = global.fetch.mock.calls;
  expect(calls).toHaveLength(3);
  const [endpoint, init] = calls[0];
  expect(String(endpoint)).toMatch(
    /^https:\/\/graph\.facebook\.com\/v\d+\.0\/oauth\/access_token$/
  );
  expect(init.method).toBe('POST');
  expect(Object.fromEntries(new URLSearchParams(init.body))).toMatchObject({
    code: 'one-use-code',
    client_id: '12345',
    client_secret: config.INSTAGRAM_UNIFIED_APP_SECRET,
    redirect_uri:
      config.FRONTEND_URL + '/integrations/social/instagram-standalone',
  });
  for (const [url, options] of calls.slice(1)) {
    expect(options.headers.Authorization).toBe('Bearer ' + token.access_token);
    expect(String(url)).not.toContain(token.access_token);
    expect(options.redirect).toBe('error');
  }
  expect(String(calls[2][0])).toContain('/me/assigned_instagram_accounts?');
});
test('uses fixed-host pagination, deduplicates results and binds selection and reconnect to assigned IDs', async () => {
  const flow = login(),
    start = flow.start();
  reply({ access_token: token.access_token });
  reply(client);
  reply({
    data: [page],
    paging: { next: 'https://elsewhere.test/', cursors: { after: 'a+/=' } },
  });
  reply({ data: [page, second] });
  const result = await flow.exchange('one-use-code', start.codeVerifier);
  expect(result.pages.map((p) => p.id)).toEqual(['123', '456']);
  expect(JSON.stringify(result.pages)).not.toContain(token.access_token);
  const next = new URL(global.fetch.mock.calls[3][0]);
  expect(next.hostname).toBe('graph.facebook.com');
  expect(next.searchParams.get('after')).toBe('a+/=');
  expect(flow.select(result.pending, '456')).toMatchObject({
    id: '456',
    expiresIn: 0,
  });
  expect(() => flow.select(result.pending, '000')).toThrow();
  reply(token);
  reply(client);
  reply({ data: [page, second] });
  expect(
    (await flow.exchange('second-code', start.codeVerifier, '123')).id
  ).toBe('123');
  reply(token);
  reply(client);
  reply({ data: [page] });
  await expect(
    flow.exchange('third-code', start.codeVerifier, '456')
  ).rejects.toThrow();
});
test('fails closed on changed configuration, empty grants and provider errors without reflecting response bodies', async () => {
  const flow = login(),
    start = flow.start();
  process.env.INSTAGRAM_UNIFIED_CONFIG_ID = '123';
  await expect(flow.exchange('code', start.codeVerifier)).rejects.toThrow();
  expect(global.fetch).not.toHaveBeenCalled();
  Object.assign(process.env, config);
  reply(token);
  reply(client);
  reply({ data: [] });
  await expect(flow.exchange('code', start.codeVerifier)).rejects.toThrow(
    /Instagram/
  );
  reply({ error: { message: 'do not echo private-test-token' } }, 400);
  await expect(flow.exchange('code', start.codeVerifier)).rejects.toThrow(
    /^(?!.*private-test-token).*Meta/
  );
});
