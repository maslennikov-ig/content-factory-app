const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const dir = 'libraries/nestjs-libraries/src/integrations/social/';
const { instagramUnifiedLogin: flow } = loadTypeScriptModule(
  dir + 'instagram.unified.ts'
);
const original = { env: process.env, fetch: global.fetch };
const values = new Map();
const redis = {
  get: async (key) => values.get(key),
  del: async (key) => Number(values.delete(key)),
  set: jest.fn(async (key, value) => {
    values.set(key, value);
    return 'OK';
  }),
};
const dec = () => () => undefined;
class Failure extends Error {}
const { NoAuthIntegrationsController } = loadTypeScriptModule(
  'apps/backend/src/api/routes/no.auth.integrations.controller.ts',
  {
    '@nestjs/common': {
      Body: dec,
      Controller: dec,
      Get: dec,
      HttpException: Failure,
      Inject: dec,
      Logger: class {},
      Optional: dec,
      Param: dec,
      Post: dec,
      UseFilters: dec,
    },
    '@nestjs/swagger': { ApiTags: dec },
  },
  {
    resolve(request) {
      if (request.endsWith('redis.service')) return { ioRedis: redis };
      if (request.endsWith('social.abstract'))
        return { NotEnoughScopes: Failure };
      if (request.endsWith('integration.missing.scopes'))
        return { NotEnoughScopesFilter: class {} };
      if (request.endsWith('auth.service'))
        return {
          AuthService: {
            fixedEncryption: (data) => Buffer.from(data).toString('base64'),
            fixedDecryption: (data) => Buffer.from(data, 'base64').toString(),
          },
        };
      if (request.endsWith('permissions.ability'))
        return { CheckPolicies: dec };
      if (request.endsWith('permission.exception.class'))
        return { AuthorizationActions: {}, Sections: {} };
      if (request.startsWith('@contentfactory/')) return {};
    },
  }
);
const save = jest.fn(async (...args) => ({
  id: 'channel',
  internalId: args[6],
  token: args[8],
  customInstanceDetails: args[15],
  inBetweenSteps: args[12],
}));
const legacy = jest.fn(async () => {
  throw Error('unexpected legacy exchange');
});
const controller = new NoAuthIntegrationsController(
  {
    getAllowedSocialsIntegrations: () => ['instagram', 'facebook'],
    getSocialIntegration: (id) => ({
      identifier: id,
      accountLogin: id === 'instagram' ? flow : undefined,
      authenticate: legacy,
      isBetweenSteps: true,
    }),
  },
  { createOrUpdateIntegration: save },
  { startRefreshWorkflow: async () => {} },
  { getOrgById: async (id) => ({ id }) },
  {},
  {}
);
let start;
const body = () => ({ state: start.state, code: 'once', timezone: '180' });
const post = (data = body(), provider = 'instagram') =>
  controller.connectSocialMedia(provider, data);
const reply = (data) =>
  global.fetch.mockResolvedValueOnce(new Response(JSON.stringify(data)));
const first = { id: '678', username: 'first' };
const second = { id: '876', username: 'second' };
function assigned(data) {
  reply({ access_token: 'secret-bearer' });
  reply({ id: 'ignored-subject', client_business_id: '789' });
  reply({ data });
}
beforeEach(() => {
  process.env = {
    ...original.env,
    INSTAGRAM_UNIFIED_APP_ID: '123',
    INSTAGRAM_UNIFIED_APP_SECRET: 'test',
    INSTAGRAM_UNIFIED_CONFIG_ID: '567',
    FRONTEND_URL: 'https://frontend.test',
    INSTAGRAM_UNIFIED_REDIRECT_URI: '',
  };
  global.fetch = jest.fn();
  values.clear();
  jest.clearAllMocks();
  start = flow.start();
  values.set('login:' + start.state, start.codeVerifier);
  values.set('organization:' + start.state, 'workspace');
  values.set('redirect:' + start.state, '/channels');
});
afterEach(() => {
  process.env = original.env;
  global.fetch = original.fetch;
});
test('single-account grant saves the IG channel once and keeps credentials private', async () => {
  assigned([first]);
  const result = await post({ ...body(), refresh: 'forged' });
  expect(result).toMatchObject({
    internalId: first.id,
    inBetweenSteps: false,
    returnURL: '/channels',
  });
  expect(JSON.stringify(result)).not.toContain('secret-bearer');
  expect(save.mock.calls[0].slice(6, 15)).toEqual([
    '678',
    'instagram',
    'secret-bearer',
    undefined,
    0,
    'first',
    false,
    undefined,
    180,
  ]);
  expect(
    JSON.parse(Buffer.from(save.mock.calls[0][15], 'base64').toString())
  ).toMatchObject({ clientBusinessId: '789', configId: '567' });
  await expect(post()).rejects.toBeDefined();
  expect(save).toHaveBeenCalledTimes(1);
  expect(legacy).not.toHaveBeenCalled();
});
test('multi-account grants stay server-side until one assigned account is chosen', async () => {
  assigned([first, second]);
  const result = await post();
  expect(save).not.toHaveBeenCalled();
  expect(result.inBetweenSteps).toBe(true);
  expect(result.pages.map((x) => x.id)).toEqual(['678', '876']);
  expect(JSON.stringify(result)).not.toContain('secret-bearer');
  expect(JSON.stringify([...values])).not.toContain('secret-bearer');
  const choice = {
    code: second.id,
    state: result.selectionState,
    timezone: '0',
  };
  const saved = await post(choice);
  expect(saved).toMatchObject({
    internalId: second.id,
    returnURL: '/channels',
    inBetweenSteps: false,
  });
  expect(save.mock.calls[0][2]).toBe('workspace');
  expect(global.fetch).toHaveBeenCalledTimes(3);
  await expect(post(choice)).rejects.toBeDefined();
  expect(save).toHaveBeenCalledTimes(1);
});
test('rejects mismatched providers, forged selection and wrong reconnect account without writing', async () => {
  await expect(post(body(), 'facebook')).rejects.toBeDefined();
  expect(legacy).not.toHaveBeenCalled();
  assigned([first, second]);
  const result = await post();
  await expect(
    post({ ...body(), state: result.selectionState, code: '888' })
  ).rejects.toBeDefined();
  expect(save).not.toHaveBeenCalled();
});
test('concurrent callback attempts can only claim the login once', async () => {
  assigned([first]);
  const outcomes = await Promise.allSettled([post(), post()]);
  expect(outcomes.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  expect(save).toHaveBeenCalledTimes(1);
});
test('server-side reconnect context wins over a client-provided refresh ID', async () => {
  values.set('refresh:' + start.state, '456');
  assigned([first, second]);
  await expect(post({ ...body(), refresh: first.id })).rejects.toBeDefined();
  expect(save).not.toHaveBeenCalled();
});
