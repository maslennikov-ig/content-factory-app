'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const ROOT = 'libraries/nestjs-libraries/src/audience-comments';
const { AudienceCommentsRepository } = loadTypeScriptModule(ROOT + '/audience-comments.repository.ts');
const { purgeExpiredYouTubeAudienceData, purgeYouTubeAudienceData, youtubeAudienceExpiry } =
  loadTypeScriptModule(ROOT + '/youtube-audience-retention.ts');

const org = 'org-a';
const channel = 'channel-a';
const now = new Date('2029-03-01T10:00:00Z');
const threadData = {
  organizationId: org, integrationId: channel, platform: 'youtube',
  externalPostId: 'video', externalThreadId: 'thread', latestCommentAt: now,
  latestCommentText: 'viewer comment', lastSyncedAt: now,
};

function fenceFixture() {
  const integration = { providerIdentifier: 'youtube', disabled: false, deletedAt: null };
  const writes = jest.fn(async () => ({}));
  const db = {
    integration: {
      findFirst: async () => ({ ...integration }),
      updateMany: async ({ where }) => ({ count: integration.disabled || integration.deletedAt ? 0 : 1 }),
    },
    audienceCommentThread: { findFirst: async () => ({ id: 'thread' }), upsert: writes },
    audienceCommentSyncState: { upsert: writes },
    audienceCommentMessage: { upsert: writes },
    audienceCommentDraft: { findFirst: async () => ({ id: 'draft' }), create: writes },
    audienceCommentFeedbackEvent: { create: writes },
    audienceCommentAuditLog: { create: writes },
    audienceCommentDelivery: { create: writes },
    $transaction: async work => work(db),
  };
  return { db, integration, writes, repo: new AudienceCommentsRepository(db) };
}

test('fresh provider data uses a bounded retention deadline', async () => {
  const { repo, writes } = fenceFixture();
  await repo.upsertThread(threadData);
  const { create, update } = writes.mock.calls[0][0];
  expect(create.retentionExpiresAt).toEqual(youtubeAudienceExpiry(now));
  expect(update.retentionExpiresAt).toEqual(youtubeAudienceExpiry(now));
  expect(create.retentionExpiresAt - now).toBe(29 * 24 * 60 * 60 * 1000);
});

test.each(['disabled', 'deletedAt'])('late provider and AI writes cannot recreate records after %s', async field => {
  const { repo, integration, writes } = fenceFixture();
  let resolveProvider;
  const provider = new Promise(resolve => { resolveProvider = resolve; });
  const result = provider.then(() => repo.upsertThread(threadData));
  integration[field] = field === 'deletedAt' ? now : true;
  resolveProvider();
  await expect(result).rejects.toMatchObject({ status: 409 });

  const base = { organizationId: org, integrationId: channel, threadId: 'thread', platform: 'youtube' };
  const late = [
    () => repo.upsertSyncState(base),
    () => repo.upsertMessage(base),
    () => repo.createDraft(base),
    () => repo.createFeedbackEvent(base),
    () => repo.writeAuditLog(base),
    () => repo.claimDelivery({ ...base, draftId: 'draft', idempotencyKey: 'key' }),
  ];
  for (const write of late) await expect(write()).rejects.toMatchObject({ status: 409 });
  expect(writes).not.toHaveBeenCalled();
});

test('retention cannot restore independent feedback or audit after a thread has expired', async () => {
  const { repo, db, writes } = fenceFixture();
  db.audienceCommentThread.findFirst = async () => null;
  const base = { organizationId: org, integrationId: channel, threadId: 'expired' };
  await expect(repo.createFeedbackEvent(base)).rejects.toMatchObject({ status: 409 });
  await expect(repo.writeAuditLog(base)).rejects.toMatchObject({ status: 409 });
  expect(writes).not.toHaveBeenCalled();
});

function purgeFixture(deleted = false) {
  const deleteMany = jest.fn(async () => ({ count: 1 }));
  const deleteDelegate = () => ({ deleteMany: jest.fn(async () => ({ count: 1 })) });
  const idea = {
    id: 'lead', title: 'Owner-authored title', excerpt: 'Owner-authored note', sourceUrl: 'https://youtu.be/a',
    sourceRefsJson: { version: 1, sources: [{ url: 'https://youtu.be/a' }, { url: 'https://else.test/b' }] },
  };
  const db = {
    $transaction: async work => work(db),
    integration: {
      findMany: jest.fn(async () => [{ id: channel, organizationId: org }]),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findFirst: jest.fn(async () => ({ deletedAt: deleted ? now : null, disabled: true })),
    },
    audienceCommentThread: {
      findMany: jest.fn(async ({ where }) => where.id?.in ? [
        { id: 'thread-old', integrationId: channel, platform: 'youtube', externalThreadUrl: 'https://youtu.be/a', latestCommentText: 'comment' },
        { id: 'thread-other', integrationId: 'other', platform: 'instagram', externalThreadUrl: 'https://else.test/b' },
      ] : [{ id: 'thread-old' }]),
      deleteMany,
    },
    audienceCommentMessage: deleteDelegate(),
    audienceCommentDraft: deleteDelegate(),
    audienceCommentDelivery: deleteDelegate(),
    audienceCommentSyncState: deleteDelegate(),
    audienceCommentFeedbackEvent: { ...deleteDelegate(), findMany: jest.fn(async () => [{ eventType: 'APPROVED_EDITED', draftId: 'draft', finalText: 'final' }]) },
    audienceCommentAuditLog: { ...deleteDelegate(), updateMany: jest.fn(async () => ({ count: 1 })), findMany: async () => [{ id: 'audit', organizationId: org, integrationId: 'other', detailsJson: {
      leadId: idea.id, threadIds: ['thread-old', 'thread-other'], youtubeIntegrationIds: [channel],
      generatedTitle: false, generatedExcerpt: false, youtubeUrls: ['https://youtu.be/a'],
    } }] },
    brandVoiceEdit: deleteDelegate(),
    contentLead: { findFirst: async () => idea, updateMany: jest.fn(async () => ({ count: 1 })) },
    post: { deleteMany: jest.fn() },
  };
  return { db, idea };
}

test('retention of a temporarily disabled channel is scoped to stale conversations, preserves authored ideas and scrubs remote source copies', async () => {
  const { db } = purgeFixture();
  await purgeExpiredYouTubeAudienceData(db, now);
  const cutoff = new Date(now - 29 * 24 * 60 * 60 * 1000);
  expect(db.audienceCommentThread.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ organizationId: org, integrationId: channel, OR: expect.arrayContaining([
      { lastSyncedAt: { lte: cutoff } }, { retentionExpiresAt: { lte: now } },
      { messages: { some: { updatedAt: { lte: cutoff } } } },
    ]) }),
  }));
  expect(db.audienceCommentThread.deleteMany).toHaveBeenCalledWith({
    where: { organizationId: org, integrationId: channel, id: { in: ['thread-old'] } },
  });
  const change = db.contentLead.updateMany.mock.calls[0][0];
  expect(change.where).toEqual({ organizationId: org, id: 'lead' });
  expect(change.data).not.toHaveProperty('title');
  expect(change.data).not.toHaveProperty('excerpt');
  expect(change.data.sourceUrl).toBe('https://else.test/b');
  expect(change.data.sourceRefsJson.sources).toEqual([{ url: 'https://else.test/b' }]);
  expect(db.audienceCommentAuditLog.updateMany).toHaveBeenCalledWith({ where: { organizationId: org, id: 'audit' }, data: expect.objectContaining({ integrationId: 'other', threadId: 'thread-other', detailsJson: expect.objectContaining({ threadIds: ['thread-other'] }) }) });
  expect(db.brandVoiceEdit.deleteMany).toHaveBeenCalledWith({ where: { organizationId: org, pairHash: { in: [expect.stringMatching(/^[0-9a-f]{64}$/)] } } });
  expect(db.post.deleteMany).not.toHaveBeenCalled();
});

test('removed channels erase all normalized audience records regardless of dates', async () => {
  const { db } = purgeFixture(true);
  await purgeExpiredYouTubeAudienceData(db, now);
  const where = { organizationId: org, integrationId: channel };
  for (const model of ['audienceCommentThread', 'audienceCommentMessage', 'audienceCommentDraft',
    'audienceCommentDelivery', 'audienceCommentSyncState', 'audienceCommentFeedbackEvent', 'audienceCommentAuditLog']) {
    expect(db[model].deleteMany).toHaveBeenCalledWith({ where });
    db[model].deleteMany.mockClear();
  }
  await purgeYouTubeAudienceData(db, org, channel);
  expect(db.audienceCommentThread.deleteMany).toHaveBeenCalledWith({ where });
  expect(db.post.deleteMany).not.toHaveBeenCalled();
});
const crypto = require('node:crypto');

test('purging one YouTube source retains a second YouTube source and user-edited generated fields', async () => {
  const { db, idea } = purgeFixture(true);
  const oldAudit = {
    id: 'audit-mixed', integrationId: channel, threadId: 'thread-old',
    detailsJson: {
      leadId: idea.id, threadIds: ['thread-old', 'thread-other'], youtubeIntegrationIds: [channel, 'other'],
      youtubeSourceRefs: [
        { threadId: 'thread-old', integrationId: channel, url: 'https://youtu.be/a' },
        { threadId: 'thread-other', integrationId: 'other', url: 'https://youtu.be/b' },
      ],
      youtubeUrls: ['https://youtu.be/a', 'https://youtu.be/b'],
      primaryThreadId: 'thread-old',
      generatedTitle: true, generatedTitleHash: crypto.createHash('sha256').update('Original title').digest('hex'),
      generatedExcerpt: true, generatedExcerptHash: crypto.createHash('sha256').update('Original excerpt').digest('hex'),
    },
  };
  idea.sourceRefsJson.sources[1].url = 'https://youtu.be/b';
  db.audienceCommentAuditLog.findMany = jest.fn(async () => [oldAudit]);
  db.audienceCommentThread.findMany = jest.fn(async ({ where }) => where.id?.in ? [
    { id: 'thread-old', integrationId: channel, platform: 'youtube', externalThreadUrl: 'https://youtu.be/a', latestCommentText: 'old' },
    { id: 'thread-other', integrationId: 'other', platform: 'youtube', externalThreadUrl: 'https://youtu.be/b', latestCommentText: 'other' },
  ] : [{ id: 'thread-old' }]);
  await purgeYouTubeAudienceData(db, org, channel);
  const change = db.contentLead.updateMany.mock.calls[0][0].data;
  expect(change).not.toHaveProperty('title');
  expect(change).not.toHaveProperty('excerpt');
  expect(change.sourceUrl).toBe('https://youtu.be/b');
  expect(change.sourceRefsJson.sources).toEqual([{ url: 'https://youtu.be/b' }]);
  const audit = db.audienceCommentAuditLog.updateMany.mock.calls[0][0].data;
  expect(audit).toMatchObject({
    integrationId: 'other', threadId: 'thread-other',
    detailsJson: {
      threadIds: ['thread-other'], youtubeIntegrationIds: ['other'],
      youtubeSourceRefs: [{ threadId: 'thread-other', integrationId: 'other', url: 'https://youtu.be/b' }],
      generatedTitle: false, generatedExcerpt: false,
    },
  });
  expect(audit.detailsJson).not.toHaveProperty('generatedTitleHash');
  expect(audit.detailsJson).not.toHaveProperty('generatedExcerptHash');
});
