'use strict';

const {
  IDENTITY, executeTool, loadRegistry, permissionsService, requestContextFor, servicesFrom,
} = require('./helpers/agent-capabilities.cjs');

const registry = loadRegistry();
const find = id => registry.CAPABILITY_CATALOGUE.find(capability => capability.id === id);
const yt = {id: 'yt', providerIdentifier: 'youtube', name: 'SYNTHETIC_PROTECTED_CHANNEL', profile: '@synthetic-private'};
const tg = {id: 'tg', providerIdentifier: 'telegram', name: 'Synthetic other channel', profile: 'synthetic-public'};
const before = process.env.CF_YOUTUBE_RESTRICT_API_DATA;

afterEach(() => {
  if (before === undefined) delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  else process.env.CF_YOUTUBE_RESTRICT_API_DATA = before;
});

const prismaMock = () => ({
  integration: {findFirst: jest.fn(async ({where}) => where.id === yt.id || where.providerIdentifier === 'youtube' ? yt : where.id === tg.id ? tg : null)},
  audienceCommentThread: {
    findFirst: jest.fn(async ({where}) => where.id === 'secret-thread' ? {platform: 'youtube', integrationId: 'yt'} : null),
    findMany: jest.fn(async ({where}) => where.id.in.includes('secret-thread') ? [{platform: 'youtube', integrationId: 'yt'}] : [{platform: 'telegram', integrationId: 'tg'}]),
  },
  audienceCommentDraft: {findFirst: jest.fn(async ({where}) => where.id === 'secret-draft' ? {threadId: 'secret-thread', integrationId: 'yt'} : null)},
  analyticsTrackedPost: {findFirst: jest.fn(async () => null)},
  contentDerivation: {findFirst: jest.fn(async () => null)},
  socialFactoryRecord: {findFirst: jest.fn(async () => null), findMany: jest.fn(async () => [])},
  contentLead: {findFirst: jest.fn(async () => null)},
  contentPiece: {findFirst: jest.fn(async () => null)},
});

const call = async (id, entrance, input, services) => {
  const tool = registry.buildCapabilityTool(find(id), {
    services: servicesFrom({PrismaService: prismaMock(), ...services}),
    language: 'en', entrance,
    ...(entrance === 'mcp' ? {gate: new registry.DoorPolicyGate(permissionsService())} : {}),
  });
  return (await executeTool(tool, input, {requestContext: requestContextFor(registry, {...IDENTITY, role: 'ADMIN'})})).output;
};

test.each(['chat', 'mcp'])('%s hides connected YouTube channel and preserves Telegram', async entrance => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  const integration = {getIntegrationsForChannelList: async () => [yt, tg]};
  const output = await call('channels.list', entrance, {}, {IntegrationService: integration});
  expect(output.ok).toBe(true);
  expect(JSON.stringify(output)).not.toContain('SYNTHETIC_PROTECTED_CHANNEL');
  expect(JSON.stringify(output)).toContain('Synthetic other channel');
  const denied = await call('analytics.channel', entrance, {channelId: 'yt'}, {IntegrationService: integration});
  expect(denied).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
});

test.each(['chat', 'mcp'])('%s refuses both guessed comment thread and draft before reading approval text', async entrance => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  const repo = {findThreadById: jest.fn(), findDraftById: jest.fn()};
  const byThread = await call('comments.get', entrance, {threadId: 'secret-thread'}, {AudienceCommentsRepository: repo});
  const byDraft = await call('comments.send', entrance, {draftId: 'secret-draft'}, {AudienceCommentsRepository: repo});
  expect(byThread).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
  expect(byDraft).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
  expect(repo.findThreadById).not.toHaveBeenCalled();
  expect(repo.findDraftById).not.toHaveBeenCalled();
});

test.each(['chat', 'mcp'])('%s requests a source-filtered list before determining total and pagination', async entrance => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  const listThreads = jest.fn(async (_org, filter) => filter.excludeRestricted
    ? {items: [{id: 'safe-thread', platform: 'telegram'}], total: 1}
    : {items: [{id: 'secret-thread'}, {id: 'safe-thread'}], total: 2});
  const output = await call('comments.list', entrance, {limit: 1}, {AudienceCommentsRepository: {listThreads}});
  expect(output.ok).toBe(true);
  expect(listThreads.mock.calls[0][1]).toMatchObject({excludeRestricted: true, limit: 1});
  expect(JSON.stringify(output)).not.toContain('secret-thread');
  expect(JSON.stringify(output)).toContain('safe-thread');
});

test('a missing or disabled deployment flag cannot expose YouTube', async () => {
  const services = {IntegrationService: {getIntegrationsForChannelList: async () => [yt, tg]}};
  delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  expect(JSON.stringify(await call('channels.list', 'chat', {}, services))).not.toContain('SYNTHETIC_PROTECTED_CHANNEL');
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'false';
  expect(JSON.stringify(await call('channels.list', 'chat', {}, services))).not.toContain('SYNTHETIC_PROTECTED_CHANNEL');
});

test('mixed workspace aggregate uses safe analytics query and rejects unsafe release linkage', async () => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  const getOverview = jest.fn(async () => ({total: 1, channels: [tg]}));
  const linkPostToRelease = jest.fn();
  const ResultsDashboardService = {getOverview, linkPostToRelease};
  expect((await call('analytics.overview', 'mcp', {}, {ResultsDashboardService})).ok).toBe(true);
  expect(getOverview.mock.calls[0][1]).toMatchObject({excludeRestricted: true});
  expect(await call('analytics.release_link', 'mcp', {trackedPostId: 'normal-post', releaseKey: 'release-1'}, {ResultsDashboardService})).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
  expect(linkPostToRelease).not.toHaveBeenCalled();
});

test('last-mile refusal prevents a raw provider link leaking through a result', async () => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  const getOverview = async () => ({unlabelledUrl: 'https://youtu.be/SYNTHETIC_SECRET_ID'});
  const output = await call('analytics.overview', 'chat', {}, {ResultsDashboardService: {getOverview}});
  expect(output).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
  expect(JSON.stringify(output)).not.toContain('SYNTHETIC_SECRET_ID');
});

test.each(['chat', 'mcp'])('%s refuses scoped reads and bulk actions even with legacy consent', async entrance => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  const repo = {listThreads: jest.fn(), findThreadById: jest.fn()};
  const services = {AudienceCommentsRepository: repo};
  for (const [id, input] of [
    ['comments.list', {integrationId: 'yt'}],
    ['comments.get', {threadId: 'secret-thread'}],
    ['comments.thread', {threadId: 'secret-thread'}],
    ['comments.ideas', {threadIds: ['safe-thread', 'secret-thread']}],
    ['comments.sync', {}],
    ['comments.settings_update', {scopeType: 'WORKSPACE_DEFAULT', mode: 'AUTOMATIC'}],
    ['channel.connect', {provider: 'youtube'}],
    ['ideas.feed.add', {url: 'https://www.youtube.com/feeds/videos.xml?channel_id=private'}],
  ]) {
    expect(await call(id, entrance, input, services)).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
  }
  expect(repo.findThreadById).not.toHaveBeenCalled();
  expect(repo.listThreads).not.toHaveBeenCalled();
});

test('raw tool calls refuse YouTube before reading data or acting', async () => {
  const repo = {listThreads: jest.fn(), findThreadById: jest.fn()};
  const ctx = {...IDENTITY, entrance: 'mcp', service: servicesFrom({
    PrismaService: prismaMock(), AudienceCommentsRepository: repo,
  })};
  const refusal = {code: 'YOUTUBE_DATA_RESTRICTED'};
  await expect(find('comments.list').run(ctx, {integrationId: 'yt'})).rejects.toMatchObject(refusal);
  await expect(find('ideas.feed.add').run(ctx, {url: 'https://youtube.com/feeds/videos.xml'})).rejects.toMatchObject(refusal);
  await expect(find('comments.send').run(ctx, {draftId: 'secret-draft'})).rejects.toMatchObject(refusal);
  await expect(find('comments.ideas').run(ctx, {threadIds: ['safe-thread', 'secret-thread']})).rejects.toMatchObject(refusal);
  await expect(find('comments.history').run(ctx, {})).rejects.toMatchObject(refusal);
  expect(repo.listThreads).not.toHaveBeenCalled();
});

test('a stale platform label cannot expose a thread belonging to a YouTube integration', async () => {
  const prisma = prismaMock();
  prisma.audienceCommentThread.findMany.mockResolvedValue([{platform: 'telegram', integrationId: 'yt'}]);
  const repo = {findThreadById: jest.fn()};
  const output = await call('comments.get', 'mcp', {threadId: 'secret-thread'}, {
    PrismaService: prisma, AudienceCommentsRepository: repo,
  });
  expect(output).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
  expect(repo.findThreadById).not.toHaveBeenCalled();
});

test('the automatic workspace context omits mixed totals and restricted channel rows', async () => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  const output = await call('workspace.snapshot', 'chat', {}, {
    IntegrationService: {getIntegrationsForChannelList: async () => [yt, tg], getPlanMode: async () => ({planMode: 'reserve', chosen: true})},
    OnboardingRepository: {progress: async () => ({channels: 2, pieces: 11, drafts: 42, adaptations: 99, scheduled: 30, planModes: 2, avatars: 7})},
    PieceService: {list: async () => ({pieces: []})},
  });
  expect(output.ok).toBe(true);
  const serialized = JSON.stringify(output);
  expect(serialized).toContain('Synthetic other channel');
  expect(serialized).not.toContain('SYNTHETIC_PROTECTED_CHANNEL');
  expect(serialized).not.toMatch(/"(?:drafts|adaptations|scheduled|planModes)"/);
});

test('idea subscriptions hide unfiltered monthly totals in mixed workspaces', async () => {
  const result = await find('ideas.list').run({...IDENTITY, service: servicesFrom({
    PrismaService: prismaMock(),
    ContentLeadService: {listSubscriptions: async () => ({
      capabilities: {feedCheck: true, topicCheck: false},
      subscriptions: [{id: 'feed', kind: 'RSS', displayName: 'Safe', canonicalUrl: 'https://example.org/rss',
        state: 'ACTIVE', leadsThisMonth: 13, acceptedThisMonth: 4}],
    })},
  })}, {});
  expect(result.subscriptions).toEqual([expect.objectContaining({id: 'feed'})]);
  expect(result.subscriptions[0]).not.toHaveProperty('leadsThisMonth');
  expect(result.subscriptions[0]).not.toHaveProperty('takenThisMonth');
});
