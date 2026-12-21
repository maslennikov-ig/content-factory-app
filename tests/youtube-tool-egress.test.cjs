'use strict';

const {
  IDENTITY, executeTool, loadRegistry, permissionsService, requestContextFor, servicesFrom,
} = require('./helpers/agent-capabilities.cjs');

const consent = jest.fn(async () => ({ai: false, telegram: false, agents: false}));
const registry = loadRegistry({mocks: {'../../integrations/youtube-data-consent': {readYouTubeConsent: consent}}});
const find = id => registry.CAPABILITY_CATALOGUE.find(capability => capability.id === id);
const yt = {id: 'yt', providerIdentifier: 'youtube', name: 'SYNTHETIC_PROTECTED_CHANNEL', profile: '@synthetic-private'};
const tg = {id: 'tg', providerIdentifier: 'telegram', name: 'Synthetic other channel', profile: 'synthetic-public'};
const before = process.env.CF_YOUTUBE_RESTRICT_API_DATA;

afterEach(() => {
  consent.mockImplementation(async () => ({ai: false, telegram: false, agents: false}));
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

test('flag may be turned on or off without rebuilding adapters', async () => {
  const services = {IntegrationService: {getIntegrationsForChannelList: async () => [yt, tg]}};
  delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  expect(JSON.stringify(await call('channels.list', 'chat', {}, services))).toContain('SYNTHETIC_PROTECTED_CHANNEL');
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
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

test('active scoped consent enables a direct MCP read, never chat or a workspace aggregate', async () => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  consent.mockImplementation(async (_db, organizationId, integrationId) => ({agents: organizationId === IDENTITY.organizationId && integrationId === 'yt'}));
  const protectedThread = {id: 'secret-thread', integrationId: 'yt', platform: 'youtube', messages: [{text: 'SYNTHETIC_PROTECTED_TEXT'}], drafts: [], externalPostUrl: 'https://youtu.be/SYNTHETIC_SECRET_ID'};
  const findThreadById = jest.fn(async () => protectedThread);
  const listThreads = jest.fn(async (_org, filter) => filter.excludeRestricted
    ? {items: [{id: 'safe-thread', platform: 'telegram'}], total: 1}
    : {items: [protectedThread], total: 1});
  const repo = {findThreadById, listThreads};
  expect(JSON.stringify(await call('comments.thread', 'mcp', {threadId: 'secret-thread'}, {AudienceCommentsRepository: repo}))).toContain('SYNTHETIC_PROTECTED_TEXT');
  expect(await call('comments.thread', 'chat', {threadId: 'secret-thread'}, {AudienceCommentsRepository: repo})).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
  expect(JSON.stringify(await call('comments.list', 'mcp', {integrationId: 'yt'}, {AudienceCommentsRepository: repo}))).toContain('SYNTHETIC_PROTECTED_TEXT');
  expect(JSON.stringify(await call('comments.list', 'mcp', {}, {AudienceCommentsRepository: repo}))).not.toContain('SYNTHETIC_PROTECTED_TEXT');
  expect(listThreads.mock.calls.at(-1)[1]).toMatchObject({excludeRestricted: true});
  consent.mockImplementation(async () => ({agents: false}));
  expect(await call('comments.thread', 'mcp', {threadId: 'secret-thread'}, {AudienceCommentsRepository: repo})).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
});

test('revocation while a scoped MCP read is in flight blocks its output', async () => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  consent.mockImplementation(async () => ({agents: true}));
  const listThreads = async () => {
    consent.mockImplementation(async () => ({agents: false}));
    return {items: [{id: 'secret-thread', integrationId: 'yt', platform: 'youtube', latestCommentText: 'SYNTHETIC_PROTECTED_TEXT'}], total: 1};
  };
  const output = await call('comments.list', 'mcp', {integrationId: 'yt'}, {AudienceCommentsRepository: {listThreads}});
  expect(output).toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
  expect(JSON.stringify(output)).not.toContain('SYNTHETIC_PROTECTED_TEXT');
});

test('consented MCP get returns only current selected publication and thread context', async () => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  consent.mockImplementation(async () => ({agents: true}));
  const thread = {id: 'secret-thread', integrationId: 'yt', platform: 'youtube', contextSnapshotJson: {mixed: 'SYNTHETIC_OLD_CONTEXT'}};
  const output = await call('comments.get', 'mcp', {threadId: 'secret-thread'}, {
    AudienceCommentsRepository: {findThreadById: async () => thread},
    AudienceCommentsPolicyService: {resolveEffectivePolicy: async () => ({mode: 'MANUAL'})},
    AudienceCommentsContextService: {buildThreadContext: async () => ({snapshot: {
      publication: {title: 'SELECTED_PUBLICATION'}, threadHistory: [], previousOwnerReplies: [],
      voice: {styleSummary: 'SYNTHETIC_MIXED_CONTEXT'}, verifiedFacts: [{statement: 'SYNTHETIC_MIXED_FACT'}],
    }})},
  });
  expect(output.ok).toBe(true);
  expect(JSON.stringify(output)).toContain('SELECTED_PUBLICATION');
  expect(JSON.stringify(output)).not.toMatch(/SYNTHETIC_(OLD|MIXED)/);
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
