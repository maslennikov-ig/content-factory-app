'use strict';

const { createHmac } = require('node:crypto');
const { WorkflowExecutionAlreadyStartedError } = require('@temporalio/client');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const { AudienceCommentsWebhookController } = loadTypeScriptModule(
  'apps/backend/src/api/routes/audience-comments-webhook.controller.ts',
  {
    'nestjs-temporal-core': { TemporalService: class {} },
    '@contentfactory/nestjs-libraries/database/prisma/prisma.service': { PrismaService: class {} },
  }
);

const mockSecrets = {
  FACEBOOK_APP_SECRET: 'test-facebook-secret',
  INSTAGRAM_APP_SECRET: 'test-instagram-secret',
  INSTAGRAM_UNIFIED_APP_SECRET: 'test-unified-secret',
  VK_CALLBACK_SECRET: 'test-vk-secret',
  VK_CALLBACK_CONFIRMATION_CODE: 'test-confirmation',
  META_WEBHOOK_VERIFY_TOKEN: 'test-token',
};

const channel = (id, providerIdentifier, internalId, overrides = {}) => ({
  id, providerIdentifier, internalId, organizationId: 'org-a',
  disabled: false, deletedAt: null, refreshNeeded: false, inBetweenSteps: false, token: 'mock-token',
  ...overrides,
});

function makeEnv(rows) {
  const findMany = jest.fn(async ({ where, select }) => {
    expect(select).toEqual({ id: true, organizationId: true });
    return rows.filter((row) =>
      where.providerIdentifier.in.includes(row.providerIdentifier) &&
      where.internalId.in.includes(row.internalId) &&
      row.disabled === where.disabled && row.deletedAt === where.deletedAt &&
      row.refreshNeeded === where.refreshNeeded && row.inBetweenSteps === where.inBetweenSteps &&
      row.token !== where.token.not
    ).map(({ id, organizationId }) => ({ id, organizationId }));
  });
  const acceptedStarts = new Map();
  const start = jest.fn(async (workflow, options) => {
    // The test observes the actual native start policies, while no SDK client
    // is connected. Match Temporal's rejection of reusing a closed execution.
    expect(workflow).toBe('audienceCommentsChannelSyncWorkflowV1');
    expect(options).toMatchObject({ taskQueue: 'main', workflowIdConflictPolicy: 'USE_EXISTING', workflowIdReusePolicy: 'REJECT_DUPLICATE' });
    if (acceptedStarts.has(options.workflowId)) {
      throw new WorkflowExecutionAlreadyStartedError('Already started', options.workflowId, workflow);
    }
    acceptedStarts.set(options.workflowId, options.args);
  });
  const withDeadline = jest.fn(async (_deadline, work) => work());
  const prisma = { integration: { findMany } };
  const temporal = { client: { getRawClient: jest.fn(() => ({ workflow: { start }, withDeadline })) } };
  return { prisma, temporal, findMany, start, withDeadline, acceptedStarts, controller: new AudienceCommentsWebhookController(prisma, temporal) };
}

function signedMeta(secret, payload) {
  const rawBody = Buffer.from(JSON.stringify(payload, null, 2));
  return [{ rawBody }, `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`];
}

const fbEntry = (id, changes = [{ field: 'feed', value: { item: 'comment' } }]) => ({ id, changes });
const igEntry = (id) => ({ id, changes: [{ field: 'comments', value: { id: 'test-comment' } }] });
const vkEvent = (overrides = {}) => ({ secret: mockSecrets.VK_CALLBACK_SECRET, group_id: 100, type: 'wall_reply_new', ...overrides });

describe('audience comments verified webhook dispatch', () => {
  let restoreEnv;
  beforeEach(() => {
    restoreEnv = jest.replaceProperty(process, 'env', mockSecrets);
  });
  afterEach(() => {
    restoreEnv.restore();
    jest.restoreAllMocks();
  });

  test('Meta rejects bad signatures and missing raw bytes, VK refuses bad or malformed secrets before lookup', async () => {
    const env = makeEnv([]);
    const [request] = signedMeta(mockSecrets.FACEBOOK_APP_SECRET, { object: 'page', entry: [fbEntry('100')] });
    await expect(env.controller.handleMetaEvent(request, 'sha256=invalid')).rejects.toMatchObject({ status: 403 });
    await expect(env.controller.handleMetaEvent({}, 'sha256=invalid')).rejects.toMatchObject({ status: 403 });
    await expect(env.controller.handleVkEvent(vkEvent({ secret: 'wrong' }))).rejects.toMatchObject({ status: 403 });
    await expect(env.controller.handleVkEvent(vkEvent({ secret: { forged: true } }))).rejects.toMatchObject({ status: 403 });
    expect(env.findMany).not.toHaveBeenCalled();
    expect(env.start).not.toHaveBeenCalled();
  });

  test('Meta page callbacks wake only the connected Facebook integrations with the signed account ID, deriving each tenant from Prisma', async () => {
    const env = makeEnv([
      channel('fb-a', 'facebook', '100'),
      channel('fb-b', 'facebook', '100', { organizationId: 'org-b' }),
      channel('other-account', 'facebook', '200', { organizationId: 'org-b' }),
      channel('same-id-ig', 'instagram', '100'),
      channel('same-id-vk', 'vk', '100'),
      channel('disabled', 'facebook', '100', { disabled: true }),
      channel('deleted', 'facebook', '100', { deletedAt: new Date('2026-01-01') }),
      channel('expired', 'facebook', '100', { refreshNeeded: true }),
      channel('incomplete', 'facebook', '100', { inBetweenSteps: true }),
      channel('empty-token', 'facebook', '100', { token: '' }),
    ]);
    const args = signedMeta(mockSecrets.FACEBOOK_APP_SECRET, {
      object: 'page', organizationId: 'forged-org', integrationId: 'forged-channel',
      entry: [
        fbEntry('100'), fbEntry('100'), fbEntry('999'), fbEntry('not-an-account'),
        fbEntry('200', [{ field: 'feed', value: { item: 'reaction' } }]),
        fbEntry('200', [{ field: 'messages' }]),
      ],
    });
    // The parsed request copy is untrusted relative to the signed bytes.
    args[0].body = { object: 'page', entry: [fbEntry('200')] };
    expect(await env.controller.handleMetaEvent(...args)).toEqual({ accepted: true, entries: 6 });
    expect(env.findMany).toHaveBeenCalledWith({
      where: {
        providerIdentifier: { in: ['facebook'] }, internalId: { in: ['100', '999'] },
        disabled: false, deletedAt: null, refreshNeeded: false, inBetweenSteps: false, token: { not: '' },
      },
      select: { id: true, organizationId: true },
    });
    expect(env.start.mock.calls.map(([, options]) => options.args)).toEqual([
      [{ organizationId: 'org-a', integrationId: 'fb-a' }],
      [{ organizationId: 'org-b', integrationId: 'fb-b' }],
    ]);
  });

  test('the Unified Login app signature is limited to Instagram Graph comment events', async () => {
    const env = makeEnv([channel('ig','instagram','100')]);
    const secret = mockSecrets.INSTAGRAM_UNIFIED_APP_SECRET;
    await env.controller.handleMetaEvent(...signedMeta(secret, {object:'instagram', entry:[igEntry('100')]}));
    expect(env.findMany.mock.calls[0][0].where.providerIdentifier.in).toEqual(['instagram']);
    await expect(env.controller.handleMetaEvent(...signedMeta(secret, {object:'page',entry:[fbEntry('100')]}))).rejects.toMatchObject({status:403});
  });

  test('Meta signature scopes Facebook-login Instagram and standalone Instagram to the app that signed the event', async () => {
    const env = makeEnv([
      channel('fb', 'facebook', '100'),
      channel('business-ig', 'instagram', '100'),
      channel('standalone-ig', 'instagram-standalone', '100', { organizationId: 'org-b' }),
    ]);
    const post = { object: 'instagram', entry: [igEntry('100')] };
    expect(await env.controller.handleMetaEvent(...signedMeta(mockSecrets.FACEBOOK_APP_SECRET, post))).toEqual({ accepted: true, entries: 1 });
    expect(await env.controller.handleMetaEvent(...signedMeta(mockSecrets.INSTAGRAM_APP_SECRET, post))).toEqual({ accepted: true, entries: 1 });
    expect(env.findMany.mock.calls.map(([{ where }]) => where.providerIdentifier.in)).toEqual([['instagram'], ['instagram-standalone']]);
    expect(env.start.mock.calls.map(([, options]) => options.args)).toEqual([
      [{ organizationId: 'org-a', integrationId: 'business-ig' }],
      [{ organizationId: 'org-b', integrationId: 'standalone-ig' }],
    ]);
    await expect(env.controller.handleMetaEvent(...signedMeta(mockSecrets.INSTAGRAM_APP_SECRET, { object: 'page', entry: [fbEntry('100')] }))).rejects.toMatchObject({ status: 403 });
    await env.controller.handleMetaEvent(...signedMeta(mockSecrets.FACEBOOK_APP_SECRET, { object: 'other', entry: [fbEntry('100')] }));
    expect(env.findMany).toHaveBeenCalledTimes(2);
    expect(env.start).toHaveBeenCalledTimes(2);
  });

  test('VK verifies comment event and group membership, ignores unrelated notifications, preserves confirmation response', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-12-19T12:30:15Z').getTime());
    const env = makeEnv([
      channel('vk-group', 'vk', '-100'),
      channel('vk-user', 'vk', '100', { organizationId: 'org-b' }),
      channel('another-group', 'vk', '-200'),
      channel('disabled-group', 'vk', '-100', { disabled: true }),
      channel('fb', 'facebook', '-100'),
    ]);
    expect(await env.controller.handleVkEvent(vkEvent({ type: 'confirmation' }))).toBe(mockSecrets.VK_CALLBACK_CONFIRMATION_CODE);
    expect(await env.controller.handleVkEvent(vkEvent({ type: 'wall_post_new' }))).toBe('ok');
    expect(await env.controller.handleVkEvent(vkEvent({ group_id: '100/200' }))).toBe('ok');
    expect(env.findMany).not.toHaveBeenCalled();
    expect(await env.controller.handleVkEvent(vkEvent({ organizationId: 'org-b', integrationId: 'vk-user', object: { owner_id: 100, text: 'do not persist' } }))).toBe('ok');
    expect(await env.controller.handleVkEvent(vkEvent({ type: 'video_comment_edit' }))).toBe('ok');
    expect(env.start.mock.calls.map(([, options]) => options.args)).toEqual([
      [{ organizationId: 'org-a', integrationId: 'vk-group' }],
      [{ organizationId: 'org-a', integrationId: 'vk-group' }],
    ]);
    expect(env.acceptedStarts.size).toBe(1);
    expect(env.findMany.mock.calls[0][0].where).toMatchObject({ providerIdentifier: { in: ['vk'] }, internalId: { in: ['-100'] } });
  });

  test('Temporal workflow IDs deduplicate same-channel bursts across controller instances, and permit a later minute', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-12-19T12:30:15Z').getTime());
    const env = makeEnv([channel('fb', 'facebook', '100')]);
    const second = new AudienceCommentsWebhookController(env.prisma, env.temporal);
    const args = signedMeta(mockSecrets.FACEBOOK_APP_SECRET, { object: 'page', entry: [fbEntry('100')] });
    await Promise.all([env.controller.handleMetaEvent(...args), second.handleMetaEvent(...args)]);
    expect(env.start).toHaveBeenCalledTimes(2);
    expect(env.acceptedStarts.size).toBe(1);
    expect(env.start.mock.calls[0][1].workflowId).toBe(env.start.mock.calls[1][1].workflowId);
    expect(env.withDeadline).toHaveBeenCalledWith(Date.now() + 3000, expect.any(Function));
    now.mockReturnValue(new Date('2026-12-19T12:31:15Z').getTime());
    await env.controller.handleMetaEvent(...args);
    expect(env.acceptedStarts.size).toBe(2);
  });

  test('verified callbacks acknowledge unavailable Temporal or storage and leave recovery to existing polling', async () => {
    const env = makeEnv([channel('fb', 'facebook', '100')]);
    const args = signedMeta(mockSecrets.FACEBOOK_APP_SECRET, { object: 'page', entry: [fbEntry('100')] });
    env.temporal.client.getRawClient.mockReturnValueOnce(null);
    expect(await env.controller.handleMetaEvent(...args)).toEqual({ accepted: true, entries: 1 });
    expect(env.findMany).not.toHaveBeenCalled();
    env.findMany.mockRejectedValueOnce(new Error('database unavailable'));
    expect(await env.controller.handleMetaEvent(...args)).toEqual({ accepted: true, entries: 1 });
    expect(env.start).not.toHaveBeenCalled();
    env.start.mockRejectedValueOnce(new Error('workflow unavailable'));
    expect(await env.controller.handleMetaEvent(...args)).toEqual({ accepted: true, entries: 1 });
    expect(env.start).toHaveBeenCalledTimes(1);
    expect(env.acceptedStarts.size).toBe(0);
    expect(await new AudienceCommentsWebhookController(env.prisma).handleVkEvent(vkEvent())).toBe('ok');
  });
});
