'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const types = loadTypeScriptModule('libraries/nestjs-libraries/src/audience-comments/audience-comments.types.ts');
const { AudienceCommentsPolicyService } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/audience-comments/audience-comments-policy.service.ts',
  {
    '@contentfactory/nestjs-libraries/database/prisma/prisma.service': { PrismaService: class {} },
    './audience-comments.repository': { AudienceCommentsRepository: class {} },
    './providers/comment-provider.registry': { CommentProviderRegistry: class {} },
    './audience-comments.types': types,
  }
);

function fixture() {
  const rows = new Map();
  const repo = {
    findPolicyByScope: async (organizationId, scopeKey) =>
      rows.get(`${organizationId}:${scopeKey}`) ?? null,
    upsertPolicy: async (input) => {
      const key = `${input.organizationId}:${input.scopeKey}`;
      const row = { ...input, policyRevision: (rows.get(key)?.policyRevision ?? 0) + 1 };
      rows.set(key, row);
      return row;
    },
    findPolicies: async (organizationId) => Array.from(rows.values()).filter((row) => row.organizationId === organizationId),
    findSyncStates: async () => [],
    writeAuditLog: async () => undefined,
  };
  const integration = { id: 'channel', organizationId: 'org', providerIdentifier: 'instagram', name: 'Channel' };
  const prisma = {
    integration: {
      findFirst: async ({ where }) => where.id === integration.id && where.organizationId === integration.organizationId ? integration : null,
      findMany: async ({ where }) => where.organizationId === 'org' ? [integration] : [],
    },
    analyticsTrackedPost: {
      findFirst: async ({ where }) => where.id === 'post' && where.integrationId === 'channel' && where.organizationId === 'org'
        ? { integrationId: 'channel' } : null,
    },
  };
  const registry = {
    resolveChannelCapabilities: () => ({ availableModes: {
      MANUAL: { available: true },
      SEMI_AUTOMATIC: { available: true },
      AUTOMATIC: { available: true },
    } }),
  };
  const service = new AudienceCommentsPolicyService(repo, prisma, registry);
  const update = (scopeType, values = {}) => service.updatePolicy('org', 'actor', 'USER', {
    scopeType,
    ...(scopeType !== 'WORKSPACE_DEFAULT' ? { integrationId: 'channel' } : {}),
    ...(scopeType === 'PUBLICATION' ? { trackedPostId: 'post' } : {}),
    ...values,
  });
  const resolve = (trackedPostId) => service.resolveEffectivePolicy('org', { integrationId: 'channel', trackedPostId });
  return { service, repo, update, resolve };
}

describe('Audience comment policy inheritance', () => {
  test('saving channel and publication modes leaves current and future parent limits inherited', async () => {
    const { update, resolve, repo, service } = fixture();
    await update('WORKSPACE_DEFAULT', {
      mode: 'MANUAL',
      rules: { dailyAiBudgetUsd: 1, maxAutoRepliesPerDay: 3, telegramNotifications: { mode: 'OFF' } },
    });
    await update('CHANNEL', { mode: 'SEMI_AUTOMATIC' });
    await update('PUBLICATION', { mode: 'AUTOMATIC' });
    expect((await repo.findPolicyByScope('org', 'channel:channel')).rulesJson).toEqual({});
    expect((await repo.findPolicyByScope('org', 'publication:post')).rulesJson).toEqual({});
    expect(await resolve()).toMatchObject({ mode: 'SEMI_AUTOMATIC', rules: {
      dailyAiBudgetUsd: 1, maxAutoRepliesPerDay: 3, telegramNotifications: { mode: 'OFF' },
    } });
    expect(await resolve('post')).toMatchObject({ mode: 'AUTOMATIC', rules: {
      dailyAiBudgetUsd: 1, maxAutoRepliesPerDay: 3, telegramNotifications: { mode: 'OFF' },
    } });
    await update('WORKSPACE_DEFAULT', { rules: { dailyAiBudgetUsd: 0.5, maxAutoRepliesPerDay: 1 } });
    expect((await resolve()).rules).toMatchObject({ dailyAiBudgetUsd: 0.5, maxAutoRepliesPerDay: 1 });
    expect((await resolve('post')).rules).toMatchObject({ dailyAiBudgetUsd: 0.5, maxAutoRepliesPerDay: 1 });
    expect((await service.listSettingsOverview('org')).channels[0].rules).toMatchObject({
      dailyAiBudgetUsd: 0.5, maxAutoRepliesPerDay: 1, telegramNotifications: { mode: 'OFF' },
    });
  });

  test('nested scoped patches preserve explicit fields and leave other parent fields live', async () => {
    const { update, resolve, repo } = fixture();
    await update('WORKSPACE_DEFAULT', { rules: {
      dailyAiBudgetUsd: 2,
      monthlyAiBudgetUsd: 10,
      telegramNotifications: { mode: 'OFF', digestHourUtc: 16 },
      operatingHours: { enabled: true, endHour: 18 },
      learning: { captureOwnerEdits: false, stylePreferences: ['parent style'] },
    } });
    await update('CHANNEL', { mode: 'SEMI_AUTOMATIC', rules: {
      dailyAiBudgetUsd: 1,
      telegramNotifications: { quietHoursEnabled: true },
      operatingHours: { startHour: 10 },
    } });
    await update('CHANNEL', { rules: { telegramNotifications: { quietHoursEndHour: 7 } } });
    await update('PUBLICATION', { rules: { learning: { stylePreferences: ['publication style'] } } });
    expect((await repo.findPolicyByScope('org', 'channel:channel')).rulesJson).toEqual({
      dailyAiBudgetUsd: 1,
      telegramNotifications: { quietHoursEnabled: true, quietHoursEndHour: 7 },
      operatingHours: { startHour: 10 },
    });
    expect((await repo.findPolicyByScope('org', 'publication:post')).rulesJson).toEqual({
      learning: { stylePreferences: ['publication style'] },
    });
    await update('WORKSPACE_DEFAULT', { rules: {
      dailyAiBudgetUsd: 3,
      monthlyAiBudgetUsd: 20,
      telegramNotifications: { digestHourUtc: 20, quietHoursStartHour: 22 },
      operatingHours: { endHour: 19 },
      learning: { captureOwnerEdits: true },
    } });
    expect(await resolve('post')).toMatchObject({ mode: 'SEMI_AUTOMATIC', rules: {
      dailyAiBudgetUsd: 1,
      monthlyAiBudgetUsd: 20,
      telegramNotifications: { mode: 'OFF', digestHourUtc: 20, quietHoursEnabled: true, quietHoursStartHour: 22, quietHoursEndHour: 7 },
      operatingHours: { enabled: true, startHour: 10, endHour: 19 },
      learning: { captureOwnerEdits: true, stylePreferences: ['publication style'] },
    } });
  });

  test('mode changes and pause/resume preserve existing sparse scoped overrides', async () => {
    const { update, resolve, repo, service } = fixture();
    await update('WORKSPACE_DEFAULT', { rules: { maxAutoRepliesPerDay: 2 } });
    await update('CHANNEL', { mode: 'SEMI_AUTOMATIC', rules: { maxReplyLength: 300 } });
    await update('CHANNEL', { mode: 'AUTOMATIC' });
    await service.pauseAutomation('org', 'actor', 'USER', { integrationId: 'channel' });
    await service.resumeAutomation('org', 'actor', 'USER', { integrationId: 'channel' });
    await update('WORKSPACE_DEFAULT', { rules: { maxAutoRepliesPerDay: 1 } });
    expect((await repo.findPolicyByScope('org', 'channel:channel')).rulesJson).toEqual({ maxReplyLength: 300 });
    expect(await resolve()).toMatchObject({ mode: 'AUTOMATIC', paused: false, rules: { maxReplyLength: 300, maxAutoRepliesPerDay: 1 } });
  });

  test('malformed nested patches cannot remove an existing explicit recipient allowlist', async () => {
    const { update, resolve, repo } = fixture();
    await update('WORKSPACE_DEFAULT', { rules: {
      telegramNotifications: { mode: 'OFF', allowedTelegramUserIds: ['parent'] },
    } });
    await update('CHANNEL', { rules: { telegramNotifications: { allowedTelegramUserIds: ['child'] } } });
    await update('CHANNEL', { rules: { telegramNotifications: { allowedTelegramUserIds: null, quietHoursEnabled: true } } });
    expect((await repo.findPolicyByScope('org', 'channel:channel')).rulesJson).toEqual({
      telegramNotifications: { allowedTelegramUserIds: ['child'], quietHoursEnabled: true },
    });
    expect((await resolve()).rules.telegramNotifications).toMatchObject({
      allowedTelegramUserIds: ['child'], mode: 'OFF', quietHoursEnabled: true,
    });
  });
});
