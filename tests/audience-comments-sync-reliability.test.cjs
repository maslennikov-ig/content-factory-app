'use strict';

const { ConflictException } = require('@nestjs/common');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const ROOT = 'libraries/nestjs-libraries/src/audience-comments';
const providerTypes = loadTypeScriptModule(`${ROOT}/providers/comment-provider.types.ts`);
const { AudienceCommentsSyncService } = loadTypeScriptModule(`${ROOT}/audience-comments-sync.service.ts`, {
  './providers/comment-provider.types': providerTypes,
  './audience-comments-policy.service': {
    AudienceCommentsPolicyService: class {},
    isWithinOperatingHours: (rules) => !rules.outsideHours,
  },
});

const NOW = new Date('2026-12-19T13:00:00Z');

function syncEnv(listComments, initialState = null) {
  let state = initialState;
  const repo = {
    findSyncState: async () => state,
    upsertSyncState: jest.fn(async (data) => {
      state = { ...state, ...data };
      return state;
    }),
  };
  const integration = { id: 'channel', organizationId: 'org-a', providerIdentifier: 'youtube', token: 'test-token', internalId: 'owner' };
  const prisma = { integration: { findFirst: async ({ where }) => where.organizationId === 'org-a' ? integration : null } };
  const adapter = { listComments };
  const registry = { resolveChannelCapabilities: () => ({ connected: true, matrix: { applicable: true, supportsRead: true } }), getAdapter: () => adapter };
  const sync = new AudienceCommentsSyncService(prisma, repo, { getIntake: async () => ({ enabled: true }) }, {}, {}, {}, registry, {
    tokenFor: async (channel) => channel.token,
  });
  const ingest = jest.spyOn(sync, 'ingestRemoteComment').mockImplementation(async (_org, _id, _platform, _post, item, options) => ({
    threadId: item.externalThreadId, needsProcessing: !options.isHistoricalBackfill, invalidatedDrafts: 0, externallyAnswered: false,
  }));
  const triage = jest.spyOn(sync, 'processIncomingThreadPolicy').mockResolvedValue({ draftCreated: true });
  const run = (posts = [{ externalPostId: 'post-a' }], options = {}) => sync.syncChannel('org-a', 'channel', { posts, ...options });
  return { run, ingest, triage, repo, state: () => state };
}

function page(id, hasMore, nextCursor) {
  return { comments: [{ externalCommentId: id, externalThreadId: id }], hasMore, nextCursor };
}

describe('comment sync reliability', () => {
  test('follows each advancing cursor, imports the entire first backfill and stops at hasMore=false', async () => {
    const list = jest.fn()
      .mockResolvedValueOnce(page('a', true, 'next'))
      .mockResolvedValueOnce(page('b', false, 'unused-terminal-cursor'));
    const env = syncEnv(list);
    expect(await env.run()).toMatchObject({ ok: true, ingestedCount: 2, incompletePostsCount: 0, isHistoricalBackfill: true });
    expect(list.mock.calls.map((call) => call[2])).toEqual([{ limit: 50 }, { limit: 50, cursor: 'next' }]);
    expect(env.ingest.mock.calls.every((call) => call[5].isHistoricalBackfill)).toBe(true);
    expect(env.triage).not.toHaveBeenCalled();
    expect(env.state()).toMatchObject({ lastSyncStatus: 'OK', backfillCompletedAt: expect.any(Date), lastSyncSucceededAt: expect.any(Date) });
  });

  test('bounded initial backfill resumes its saved cursor, with no false success or automation on earlier pages', async () => {
    const list = jest.fn(async (_auth, _post, params) => {
      const number = Number(params.cursor ?? 0);
      return page(`comment-${number}`, number < 10, String(number + 1));
    });
    const env = syncEnv(list);
    expect(await env.run()).toMatchObject({ ok: false, ingestedCount: 10, incompletePostsCount: 1 });
    expect(env.state()).toMatchObject({ lastSyncStatus: 'PARTIAL', lastErrorCode: 'pagination_incomplete', syncCursorJson: { posts: { 'post-a': { cursor: '10', historical: true } } } });
    expect(env.state().backfillCompletedAt).toBeUndefined();
    expect(env.state().lastSyncSucceededAt).toBeUndefined();
    expect(await env.run()).toMatchObject({ ok: true, ingestedCount: 1 });
    expect(list.mock.calls[10][2]).toEqual({ limit: 50, cursor: '10' });
    expect(env.ingest.mock.calls.every((call) => call[5].isHistoricalBackfill)).toBe(true);
    expect(env.state()).toMatchObject({ lastSyncStatus: 'OK', backfillCompletedAt: expect.any(Date), syncCursorJson: { posts: {} } });
    expect(env.triage).not.toHaveBeenCalled();
  });

  test('fresh paginated threads wait for the complete post scan before any automatic drafting', async () => {
    const list = jest.fn(async (_auth, _post, params) => {
      const number = Number(params.cursor ?? 0);
      return page(`comment-${number}`, number < 10, String(number + 1));
    });
    const env = syncEnv(list, { backfillCompletedAt: NOW });
    expect(await env.run()).toMatchObject({ incompletePostsCount: 1, generatedDraftsCount: 0 });
    expect(env.triage).not.toHaveBeenCalled();
    expect(env.state().syncCursorJson.posts['post-a'].touchedThreadIds).toHaveLength(10);
    expect(await env.run()).toMatchObject({ ok: true, generatedDraftsCount: 11 });
    expect(env.triage.mock.calls.map((call) => call[1])).toEqual(Array.from({ length: 11 }, (_, i) => `comment-${i}`));
    expect(list.mock.calls.at(-1)[2]).toEqual({ limit: 50 });
    expect(env.triage.mock.calls.every((call) => call[2].requireReview)).toBe(true);
  });

  test('a direct owner reply between two passes is ingested before any delayed draft', async () => {
    const list = jest.fn()
      .mockResolvedValueOnce({ comments: [], hasMore: false })
      .mockResolvedValueOnce(page('answered', true, 'more'));
    const env = syncEnv(list, { backfillCompletedAt: NOW, syncCursorJson: { version: 1, posts: {
      'post-a': { cursor: 'resume', historical: false, touchedThreadIds: ['answered', 'other'] },
    } } });
    env.ingest.mockResolvedValueOnce({ threadId: 'answered', externallyAnswered: true, needsProcessing: false, invalidatedDrafts: 1 });
    expect(await env.run()).toMatchObject({ externallyAnsweredCount: 1, generatedDraftsCount: 1 });
    expect(list.mock.calls.map((c) => c[2].cursor)).toEqual(['resume', undefined]);
    expect(env.triage).toHaveBeenCalledWith('org-a', 'other', expect.objectContaining({ requireReview: true }));
    expect(env.triage).toHaveBeenCalledTimes(1);
  });

  test('a resumed scan cannot auto-approve unseen owner replies even in automatic mode', async () => {
    const repo = { findThreadById: async () => ({ integrationId: 'channel', platform: 'instagram', unanswered: true }) };
    const policy = { resolveEffectivePolicy: async () => ({ mode: 'AUTOMATIC' }) };
    const service = new AudienceCommentsSyncService({}, repo, policy, {}, {}, {}, {});
    const generate = jest.spyOn(service, 'generateDraftForThread').mockResolvedValue(null);
    await service.processIncomingThreadPolicy('org-a', 't', { requireReview: true });
    expect(generate).toHaveBeenCalledWith('org-a', 't', expect.objectContaining({ source: 'AI_SEMI_AUTO' }));
  });

  test.each([null, 'repeat'])('never marks initial history complete if the provider cannot advance a cursor (%s)', async (cursor) => {
    const list = jest.fn().mockResolvedValue(page('one', true, cursor));
    const env = syncEnv(list);
    expect(await env.run()).toMatchObject({ ok: false, incompletePostsCount: 1 });
    expect(list).toHaveBeenCalledTimes(cursor ? 2 : 1);
    expect(env.state()).toMatchObject({ lastSyncStatus: 'PARTIAL', lastErrorCode: 'pagination_incomplete', syncCursorJson: { posts: { 'post-a': { cursor: null } } } });
    expect(env.state().backfillCompletedAt).toBeUndefined();
  });

  test('unavailable publication does not abort other posts, while unknown provider errors still fail the sync', async () => {
    const unavailable = new providerTypes.CommentProviderError('temporary_failure', 'youtube', 'Unavailable publication', { providerErrorCode: 'POST_UNAVAILABLE' });
    const list = jest.fn().mockRejectedValueOnce(unavailable).mockResolvedValueOnce(page('second', false));
    const env = syncEnv(list);
    const posts = [{ externalPostId: 'missing' }, { externalPostId: 'reachable' }];
    expect(await env.run(posts)).toMatchObject({ ok: true, skippedPostsCount: 1, ingestedCount: 1, incompletePostsCount: 0 });
    expect(list.mock.calls[1][1].externalPostId).toBe('reachable');
    expect(env.state()).toMatchObject({ lastSyncStatus: 'PARTIAL', lastErrorCode: 'post_unavailable', lastSyncSucceededAt: expect.any(Date), backfillCompletedAt: expect.any(Date) });

    const limited = syncEnv(jest.fn().mockRejectedValueOnce(new providerTypes.CommentProviderError('rate_limited', 'youtube', 'Quota', { retryAfterSeconds: 30 })));
    expect(await limited.run(posts)).toMatchObject({ ok: false, errorCode: 'rate_limited' });
    expect(limited.state()).toMatchObject({ lastSyncStatus: 'ERROR', lastErrorCode: 'rate_limited', backoffUntil: expect.any(Date) });
    expect(limited.state().backfillCompletedAt).toBeUndefined();
  });
});

function draft(id, overrides = {}) {
  return {
    id, revision: 1, integrationId: id, threadId: `thread-${id}`,
    status: 'APPROVED', source: 'AI_AUTO', scheduledSendAt: NOW,
    approvedVia: 'AUTO_WORKER', approvedText: 'reply', approvedDigest: 'digest',
    createdAt: new Date(NOW.getTime() - 3_600_000),
    thread: { latestCommentAt: new Date(NOW.getTime() - 3_600_000) },
    ...overrides,
  };
}

function queueEnv(drafts, send, receipts = new Map(), policies = {}) {
  const stored = new Map(drafts.map((item) => [item.id, { ...item }]));
  const repo = {
    findDueAutoDrafts: async (_org, now, limit) => [...stored.values()]
      .filter((d) => d.status === 'APPROVED' && d.scheduledSendAt && d.scheduledSendAt <= now)
      .sort((a, b) => a.scheduledSendAt - b.scheduledSendAt).slice(0, limit).map((d) => ({ ...d })),
    updateDraft: jest.fn(async (_org, id, data, expected) => {
      const current = stored.get(id);
      if (!current || Object.entries(expected).some(([key, value]) => current[key] !== value)) return { count: 0 };
      Object.assign(current, data);
      return { count: 1 };
    }),
    findDeliveryByDraftAction: jest.fn(async (_org, id) => {
      const receipt = receipts.get(id);
      if (receipt instanceof Error) throw receipt;
      return receipt ?? null;
    }),
  };
  const policy = { resolveEffectivePolicy: async (_org, { integrationId }) => ({ mode: 'AUTOMATIC', enabledForAutoReply: true, rules: {}, ...policies[integrationId] }) };
  const delivery = { sendApprovedDraft: jest.fn(send) };
  const sync = new AudienceCommentsSyncService({}, repo, policy, {}, {}, delivery, {});
  return { run: (now = NOW) => sync.processDueAutoReplies('org-a', now), stored, delivery, repo };
}

describe('automatic reply queue reliability', () => {
  test('permanently blocked drafts leave the first 25 slots so later eligible work can run', async () => {
    const invalid = Array.from({ length: 25 }, (_, i) => draft(`blocked-${i}`));
    const env = queueEnv([...invalid, draft('eligible')], async (_org, _actor, _via, { draftId }) => {
      if (draftId.startsWith('blocked')) throw new ConflictException({ code: 'COMMENT_TARGET_ANSWERED', message: 'Already answered' });
      return { duplicatePrevented: false, delivery: { status: 'SENT' } };
    });
    expect(await env.run()).toMatchObject({ processed: 25 });
    expect(invalid.every(({ id }) => env.stored.get(id).status === 'PROPOSED' && env.stored.get(id).scheduledSendAt === null)).toBe(true);
    expect(await env.run()).toMatchObject({ processed: 1, results: [{ draftId: 'eligible', ok: true }] });
  });

  test('temporary hourly, daily and operating-hour gates defer rather than discard the draft', async () => {
    const env = queueEnv(['hourly', 'daily', 'closed', 'temporary'].map((id) => draft(id)), async (_org, _actor, _via, { draftId }) => {
      if (draftId === 'temporary') throw new Error('Temporary database issue before claim');
      throw new ConflictException({ code: draftId === 'hourly' ? 'AUTO_REPLY_HOURLY_LIMIT' : 'AUTO_REPLY_DAILY_LIMIT', message: 'Limit' });
    }, new Map(), { closed: { rules: { outsideHours: true } } });
    expect(await env.run()).toMatchObject({ processed: 4 });
    expect(env.stored.get('hourly').scheduledSendAt).toEqual(new Date(NOW.getTime() + 3600_000));
    expect(env.stored.get('daily').scheduledSendAt).toEqual(new Date(NOW.getTime() + 24 * 3600_000));
    expect(env.stored.get('closed').scheduledSendAt).toEqual(new Date(NOW.getTime() + 15 * 60_000));
    expect(env.stored.get('temporary').scheduledSendAt).toEqual(new Date(NOW.getTime() + 15 * 60_000));
    expect([...env.stored.values()].every((item) => item.status === 'APPROVED' && item.approvedDigest === 'digest')).toBe(true);
    expect(await env.run()).toMatchObject({ processed: 0 });
  });

  test('ambiguous and already claimed deliveries are not automatically rescheduled', async () => {
    const receipts = new Map([
      ['claimed', { status: 'CLAIMED' }], ['unknown', new Error('Receipt lookup unavailable')],
    ]);
    const env = queueEnv(['claimed', 'unknown', 'duplicate', 'uncertain'].map((id) => draft(id)), async (_org, _actor, _via, { draftId }) => {
      if (draftId === 'duplicate') return { duplicatePrevented: true, delivery: { status: 'UNCERTAIN' } };
      if (draftId === 'uncertain') throw new providerTypes.CommentProviderError('temporary_failure', 'youtube', 'Timeout', { uncertain: true });
      throw new Error('Delivery outcome unknown');
    }, receipts);
    expect(await env.run()).toMatchObject({ processed: 4 });
    expect([...env.stored.values()].every((item) => item.scheduledSendAt === null)).toBe(true);
    expect(await env.run()).toMatchObject({ processed: 0 });
    expect(env.delivery.sendApprovedDraft).toHaveBeenCalledTimes(4);
  });

  test('a concurrent human approval at the same revision is not reverted by the auto worker', async () => {
    const env = queueEnv([draft('race')], async () => {
      Object.assign(env.stored.get('race'), { approvedVia: 'WEB_UI', scheduledSendAt: null, approvedByUserId: 'owner' });
      throw new ConflictException('Automatic send no longer eligible');
    });
    await env.run();
    expect(env.stored.get('race')).toMatchObject({ status: 'APPROVED', approvedVia: 'WEB_UI', approvedByUserId: 'owner', scheduledSendAt: null });
  });
});
