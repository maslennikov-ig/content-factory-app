'use strict';

require('reflect-metadata');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');
const { fixture: webhookFixture } = require('./helpers/webhook-identity.module.cjs');
const { loadPostsService } = require('./helpers/posts-service.module.cjs');

const youtube = { id: 'yt', providerIdentifier: 'youtube', name: 'Private channel', picture: 'yt-picture', profile: 'yt-profile' };
const telegram = { id: 'tg', providerIdentifier: 'telegram', name: 'Telegram' };
const youtubePost = { id: 'yt-post', group: 'mixed', integration: youtube, releaseId: 'private-video', releaseURL: 'private-url' };
const telegramPost = { id: 'tg-post', group: 'mixed', integration: telegram };
const org = { id: 'org' };
const originalFlag = process.env.CF_YOUTUBE_RESTRICT_API_DATA;
const originalFetch = global.fetch;

const mocks = {
  '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service': { IntegrationService: class {} },
  '@contentfactory/nestjs-libraries/database/prisma/posts/posts.service': { PostsService: class {} },
  '@contentfactory/nestjs-libraries/database/prisma/media/media.service': { MediaService: class {} },
  '@contentfactory/nestjs-libraries/database/prisma/notifications/notification.service': { NotificationService: class {} },
  '@contentfactory/nestjs-libraries/integrations/integration.manager': { IntegrationManager: class {}, socialIntegrationList: [] },
  '@contentfactory/nestjs-libraries/integrations/refresh.integration.service': { RefreshIntegrationService: class {} },
  '@contentfactory/nestjs-libraries/upload/upload.factory': { UploadFactory: { createStorage: () => ({}) } },
  '@contentfactory/nestjs-libraries/upload/custom.upload.validation': { CustomFileValidationPipe: class { transform(value) { return value; } } },
  '@contentfactory/nestjs-libraries/chat/validation.schemas.helper': {},
  '@contentfactory/nestjs-libraries/redis/redis.service': { ioRedis: {} },
};
const { PublicIntegrationsController } = loadWithMocks('apps/backend/src/public-api/routes/v1/public.integrations.controller.ts', mocks);
const { PostsRepository } = loadWithMocks('libraries/nestjs-libraries/src/database/prisma/posts/posts.repository.ts', {
  '@contentfactory/nestjs-libraries/database/prisma/prisma.service': { PrismaRepository: class {}, PrismaTransaction: class {} },
});
const { NotificationsRepository } = loadWithMocks('libraries/nestjs-libraries/src/database/prisma/notifications/notifications.repository.ts', {
  '@contentfactory/nestjs-libraries/database/prisma/prisma.service': { PrismaRepository: class {} },
});

function fixture() {
  const integrations = {
    getIntegrationsForChannelList: jest.fn(async () => [youtube, telegram]),
    getIntegrationById: jest.fn(async (orgId, id) => orgId === org.id ? [youtube, telegram].find(row => row.id === id) || null : null),
    checkAnalytics: jest.fn(async () => ['analytics']),
    deleteChannel: jest.fn(async () => telegram),
    deleteYoutubeChannel: jest.fn(async () => ({ channel: youtube, posts: 1 })),
  };
  const posts = {
    getPosts: jest.fn(async () => [youtubePost, telegramPost]),
    getPostById: jest.fn(async (id, orgId) => orgId === org.id ? [youtubePost, telegramPost].find(row => row.id === id) || null : null),
    getPostGroupProviderIdentifiers: jest.fn(async (orgId, group) => orgId === org.id ? group === 'mixed' ? ['telegram', 'youtube'] : group === 'tg-only' ? ['telegram'] : [] : []),
    getPost: jest.fn(async (_orgId, id) => ({ group: id === 'tg-post' ? 'mixed' : 'yt-only' })),
    deletePost: jest.fn(async () => ({ id: 'deleted' })),
    deleteChannelPosts: jest.fn(async () => []),
    mapTypeToPost: jest.fn(async raw => ({ ...raw })),
    validatePosts: jest.fn(async () => []),
    createPost: jest.fn(async () => ['created']),
    findFreeDateTime: jest.fn(async () => 'date'),
    getMissingContent: jest.fn(async () => ['missing']),
    changePostStatus: jest.fn(async () => 'changed'),
    updateReleaseId: jest.fn(async () => 'updated'),
    checkPostAnalytics: jest.fn(async () => ['post-analytics']),
  };
  const manager = { getAllowedSocialsIntegrations: jest.fn(() => ['youtube', 'telegram']) };
  const notifications = { getNotificationsPaginated: jest.fn(async () => ({ notifications: [] })) };
  const controller = new PublicIntegrationsController(integrations, posts, {}, notifications, manager, {});
  return { controller, integrations, posts, manager, notifications };
}

beforeEach(() => {
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, body: { cancel: async () => {} } }));
});

afterEach(() => {
  if (originalFlag === undefined) delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  else process.env.CF_YOUTUBE_RESTRICT_API_DATA = originalFlag;
  global.fetch = originalFetch;
});

test('public listings remove YouTube metadata and post IDs regardless of legacy flag', async () => {
  const { controller } = fixture();
  expect((await controller.listIntegration(org)).map(row => row.id)).toEqual(['tg']);
  expect((await controller.getPosts(org, {})).posts).toEqual([telegramPost]);
  delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  expect((await controller.listIntegration(org)).map(row => row.id)).toEqual(['tg']);
  expect((await controller.getPosts(org, {})).posts).toEqual([telegramPost]);
});

test.each([
  ['findSlotIntegration', ['yt'], 'findFreeDateTime'],
  ['getIntegrationSettings', ['yt'], undefined],
  ['triggerIntegrationTool', ['yt', { methodName: 'anything' }], undefined],
  ['getAnalytics', ['yt', '7'], 'checkAnalytics'],
  ['getMissingContent', ['yt-post'], 'getMissingContent'],
  ['changePostStatus', ['yt-post', { status: 'schedule' }], 'changePostStatus'],
  ['updateReleaseId', ['yt-post', { releaseId: 'spoof' }], 'updateReleaseId'],
  ['getPostAnalytics', ['yt-post', '7'], 'checkPostAnalytics'],
  ['deleteChannel', ['yt'], 'deleteYoutubeChannel'],
  ['deletePost', ['yt-post'], 'deletePost'],
  ['deletePost', ['tg-post'], 'deletePost'],
  ['deletePostByGroup', ['mixed'], 'deletePost'],
])('restricted guessed ID is refused at %s before the downstream operation', async (method, args, effect) => {
  const { controller, integrations, posts } = fixture();
  await expect(controller[method](org, ...args)).rejects.toMatchObject({ status: 404 });
  if (effect) expect(posts[effect] || integrations[effect]).not.toHaveBeenCalled();
});

test('restricted provider OAuth connection is refused before generation', async () => {
  const { controller, manager } = fixture();
  await expect(controller.getIntegrationUrl('youtube', '', org)).rejects.toMatchObject({ status: 400 });
  expect(manager.getAllowedSocialsIntegrations).not.toHaveBeenCalled();
});

test.each([
  [{ integration: { id: 'yt' }, settings: { __type: 'telegram' }, value: [{ content: 'new' }] }],
  [{ integration: { id: 'tg' }, value: [{ id: 'yt-post' }] }],
  [{ integration: { id: 'tg' }, group: 'mixed', value: [{ content: 'new' }] }],
  [{ integration: { id: 'tg' }, duplicateOfPostId: 'yt-post', value: [{ content: 'new' }] }],
])('mixed create batch cannot write before all existing/provider references pass', async restricted => {
  const { controller, posts } = fixture();
  await expect(controller.createPost(org, {
    type: 'draft', posts: [{ integration: { id: 'tg' }, value: [{ content: 'ok' }] }, restricted],
  })).rejects.toMatchObject({ status: 404 });
  expect(posts.validatePosts).not.toHaveBeenCalled();
  expect(posts.createPost).not.toHaveBeenCalled();
});

test('unrestricted channels retain analytics, scheduling, deletion and fresh post creation', async () => {
  const { controller, posts } = fixture();
  expect(await controller.getAnalytics(org, 'tg', '7')).toEqual(['analytics']);
  expect(await controller.getPostAnalytics(org, 'tg-post', '7')).toEqual(['post-analytics']);
  expect(await controller.changePostStatus(org, 'tg-post', { status: 'draft' })).toBe('changed');
  expect(await controller.deletePostByGroup(org, 'tg-only')).toEqual({ id: 'deleted' });
  expect(await controller.createPost(org, { type: 'draft', posts: [{ integration: { id: 'tg' }, group: 'new-group', value: [{ id: 'new-post', image: [] }] }] })).toEqual(['created']);
  expect(posts.createPost).toHaveBeenCalledTimes(1);
});

test.each([undefined, 'false', 'true'])('legacy flag %s cannot expose a YouTube integration or mutate its group', async flag => {
  if (flag === undefined) delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  else process.env.CF_YOUTUBE_RESTRICT_API_DATA = flag;
  const { controller, posts, integrations } = fixture();
  await expect(controller.getAnalytics(org, 'yt', '7')).rejects.toMatchObject({ status: 404 });
  await expect(controller.getPostAnalytics(org, 'yt-post', '7')).rejects.toMatchObject({ status: 404 });
  await expect(controller.deletePostByGroup(org, 'mixed')).rejects.toMatchObject({ status: 404 });
  expect(posts.deletePost).not.toHaveBeenCalled();
  expect(integrations.checkAnalytics).not.toHaveBeenCalled();
});

test('public notification query asks for the conservative egress filter even without the legacy flag', async () => {
  const { controller, notifications } = fixture();
  await controller.getNotifications(org, { page: 1 });
  expect(notifications.getNotificationsPaginated).toHaveBeenLastCalledWith(org.id, 1, true);
  delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  await controller.getNotifications(org, { page: 1 });
  expect(notifications.getNotificationsPaginated).toHaveBeenLastCalledWith(org.id, 1, true);
});

test('current webhook resolves trusted provider and skips YouTube for all eligible hooks', async () => {
  const f = webhookFixture();
  f.integration.providerIdentifier = 'youtube';
  f.hooks.push({ ...f.hooks[0], url: 'https://synthetic.invalid/second' });
  const input = { localPostId: f.post.id, organizationId: 'org', integrationId: 'channel' };
  await expect(f.current().sendWebhooksV108(input)).rejects.toMatchObject({
    type: 'webhook_post_unavailable', nonRetryable: true,
    details: [{ delivered: 0, failed: 0, skipped: 2 }],
  });
  expect(global.fetch).not.toHaveBeenCalled();
  delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  await expect(f.current().sendWebhooksV108(input)).rejects.toMatchObject({type: 'webhook_post_unavailable'});
  expect(global.fetch).not.toHaveBeenCalled();
});

test('legacy webhook payload contains no restricted row even with its actual local ID', async () => {
  const f = webhookFixture();
  f.integration.providerIdentifier = 'youtube';
  await f.old().sendWebhooks(f.post.id, 'org', 'channel');
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual([]);
  delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  await f.old().sendWebhooks(f.post.id, 'org', 'channel');
  expect(JSON.parse(global.fetch.mock.calls[1][1].body)).toEqual([]);
});

test.each([
  ['group', { group: 'mixed' }],
  ['existing post', { value: [{ id: 'yt-post' }] }],
  ['duplicate source', { duplicateOfPostId: 'yt-post' }],
  ['target integration', { integration: { id: 'yt' } }],
])('repository rechecks the restricted %s within the post write transaction', async (_label, fields) => {
  const post = {
    findMany: jest.fn(async () => [{ id: youtubePost.id, organizationId: org.id, integration: youtube }]),
    findFirst: jest.fn(async () => ({ id: youtubePost.id, integration: youtube })),
    upsert: jest.fn(),
    updateMany: jest.fn(),
  };
  const client = {
    integration: { findFirst: jest.fn(async ({ where }) => where.id === 'yt' ? youtube : telegram) },
    post,
  };
  const repository = new PostsRepository({ model: { post } });
  const body = { integration: { id: 'tg' }, value: [{ content: 'draft' }], ...fields };
  await expect(repository.createOrUpdatePost('draft', org.id, '2000-01-01', body, [], 'API', undefined, client, { publicApi: true })).rejects.toMatchObject({ status: 404 });
  expect(client.integration.findFirst).toHaveBeenCalledWith({ where: { id: body.integration.id, organizationId: org.id }, select: { providerIdentifier: true } });
  expect(post.upsert).not.toHaveBeenCalled();
  expect(post.updateMany).not.toHaveBeenCalled();
});

test('group mutation rejects before writing and keeps tenant and provider predicates for permitted groups', async () => {
  const post = {
    findMany: jest.fn(async () => [{ integration: youtube }, { integration: telegram }]),
    updateMany: jest.fn(async () => ({ count: 1 })),
    findFirst: jest.fn(async () => ({ id: 'tg-post' })),
  };
  const repository = new PostsRepository({ model: { post } });
  await expect(repository.deletePost(org.id, 'mixed', true)).rejects.toMatchObject({ status: 404 });
  expect(post.updateMany).not.toHaveBeenCalled();
  expect(post.findMany.mock.calls[0][0].where).toEqual({ organizationId: org.id, group: 'mixed' });
  post.findMany.mockResolvedValue([{ integration: telegram }]);
  await expect(repository.deletePost(org.id, 'tg-only', true)).resolves.toEqual({ id: 'tg-post' });
  expect(post.updateMany.mock.calls[0][0].where).toEqual({ organizationId: org.id, group: 'tg-only', integration: { providerIdentifier: { not: 'youtube', mode: 'insensitive' } } });
});

test('public queue failure cannot re-sync a post that became restricted after the initial lookup', async () => {
  const service = Object.create(loadPostsService().PostsService.prototype);
  const failure = new Error('transaction rejected');
  service._postRepository = {
    withCfQueueGate: async () => { throw failure; },
    getPostById: async () => youtubePost,
  };
  service.syncPostWorkflow = jest.fn(async () => 'started');
  await expect(service.gatedQueueWrite(org.id, [youtubePost.id], async () => {}, true)).rejects.toBe(failure);
  expect(service.syncPostWorkflow).not.toHaveBeenCalled();
  await expect(service.gatedQueueWrite(org.id, [youtubePost.id], async () => {})).rejects.toBe(failure);
  expect(service.syncPostWorkflow).toHaveBeenCalledTimes(1);
});

test('unclassified notification rows and count share the conservative tenant/provider filter', async () => {
  const notifications = {
    findMany: jest.fn(async () => []),
    count: jest.fn(async () => 0),
  };
  const repository = new NotificationsRepository({ model: { notifications } }, {});
  await expect(repository.getNotificationsPaginated(org.id, 0, true)).resolves.toMatchObject({ total: 0, hasMore: false });
  const where = notifications.findMany.mock.calls[0][0].where;
  expect(where.organizationId).toBe(org.id);
  expect(where.organization.Integration.none).toEqual({ providerIdentifier: { equals: 'youtube', mode: 'insensitive' } });
  expect(notifications.count.mock.calls[0][0].where).toEqual(where);
  delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  await repository.getNotificationsPaginated(org.id, 0, true);
  expect(notifications.findMany.mock.calls[1][0].where).toEqual(where);
});
