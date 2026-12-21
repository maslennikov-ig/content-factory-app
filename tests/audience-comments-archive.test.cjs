const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const { AudienceCommentsRepository } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/audience-comments/audience-comments.repository.ts'
);
const { archiveQuery, archiveTargets, replyState } = loadTypeScriptModule(
  'apps/frontend/src/components/audience-comments/inbox.ts'
);

const before = '2024-01-01T00:00:00.000Z';
const item = {
  id: 'old',
  integrationId: 'channel',
  latestCommentAt: '2021-08-03T11:00:00.000Z',
  latestCommentHash: 'first',
};
const batch = { integrationId: 'channel', before, threads: [item] };

function fixture() {
  const db = {
    $transaction: jest.fn((fn) => fn(db)),
    integration: {
      findFirst: jest.fn(async () => ({ providerIdentifier: 'youtube' })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    audienceCommentThread: {
      findMany: jest.fn(async () => [item]),
      count: jest.fn(async () => 1),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    audienceCommentAuditLog: {
      createMany: jest.fn(async () => ({ count: 1 })),
      create: jest.fn(),
    },
  };
  return { db, repo: new AudienceCommentsRepository(db) };
}

describe('Mark inactive discussions', () => {
  test('preview includes all pages up to 100 and keeps the selected scope and local midnight', () => {
    const params = new URLSearchParams(
      archiveQuery({ campaignId: 'c' }, 'question', 'channel', '2024-01-01')
    );
    expect(Object.fromEntries(params)).toMatchObject({
      integrationId: 'channel',
      campaignId: 'c',
      search: 'question',
      sort: 'oldest',
      limit: '100',
      offset: '0',
      archiveBefore: new Date(2024, 0, 1).toISOString(),
    });
    expect(archiveQuery({}, '', '', '2024-01-01')).toBeNull();
    expect(archiveQuery({}, '', 'channel', '')).toBeNull();
    expect(archiveQuery({}, '', 'channel', '2024-02-31')).toBeNull();
    const rows = Array.from({ length: 58 }, (_, i) => ({
      ...item,
      id: String(i),
    }));
    const eligible = archiveTargets(rows, { 2: { text: 'typing' } }, [
      '0',
      '1',
      '3',
    ]);
    expect(eligible).toHaveLength(54);
    expect(eligible[0]).toEqual({
      id: '4',
      latestCommentAt: item.latestCommentAt,
      latestCommentHash: 'first',
    });
  });

  test('preview and write protect the same work, selected versions only, with an audit in the transaction', async () => {
    const { db, repo } = fixture();
    const criteria = {
      organizationId: 'org',
      integrationId: 'channel',
      status: 'NEW',
      unanswered: true,
      latestCommentAt: { lt: new Date(before) },
      deletedRemoteAt: null,
      isPotentialLead: false,
      priority: { in: ['LOW', 'NORMAL'] },
      drafts: { none: {} },
      deliveries: { none: {} },
    };
    await repo.listThreads('org', {
      integrationId: 'channel',
      archiveBefore: new Date(before),
    });
    expect(
      db.audienceCommentThread.findMany.mock.calls[0][0].where
    ).toMatchObject(criteria);
    await repo.archiveThreads('org', 'user', batch);
    expect(db.integration.updateMany).toHaveBeenCalled();
    expect(db.audienceCommentThread.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        ...criteria,
        OR: [
          {
            id: 'old',
            latestCommentHash: 'first',
            latestCommentAt: new Date(item.latestCommentAt),
          },
        ],
      }),
      data: { status: 'SKIPPED', unread: false },
    });
    expect(
      db.audienceCommentAuditLog.createMany.mock.calls[0][0].data
    ).toMatchObject([
      {
        organizationId: 'org',
        integrationId: 'channel',
        actorUserId: 'user',
        threadId: 'old',
        action: 'THREAD_SKIPPED',
      },
    ]);
  });

  test('concurrent reply or foreign row aborts the whole write without an audit', async () => {
    const { db, repo } = fixture();
    db.audienceCommentThread.updateMany.mockResolvedValue({ count: 0 });
    await expect(repo.archiveThreads('org', 'user', batch)).rejects.toThrow();
    expect(db.audienceCommentAuditLog.createMany).not.toHaveBeenCalled();
  });

  test('invalid scope, date, duplicate targets and oversized batches never reach a write', async () => {
    const { db, repo } = fixture();
    for (const patch of [
      { integrationId: '' },
      { before: 'invalid' },
      { before: new Date(Date.now() + 86400000).toISOString() },
      { threads: [] },
      { threads: [item, item] },
      { threads: Array.from({ length: 101 }, (_, i) => ({ ...item, id: String(i) })) },
    ]) {
      await expect(repo.archiveThreads('org', 'user', { ...batch, ...patch })).rejects.toThrow();
    }
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  test('a removed YouTube channel stops the transaction before any thread changes', async () => {
    const { db, repo } = fixture();
    db.integration.updateMany.mockResolvedValue({ count: 0 });
    await expect(repo.archiveThreads('org', 'user', batch)).rejects.toThrow();
    expect(db.audienceCommentThread.updateMany).not.toHaveBeenCalled();
  });

  test('inactive threads never hide a missing original or an uncertain send', () => {
    const thread = { status: 'SKIPPED', drafts: [], deliveries: [] };
    expect(replyState(thread)).toBe('skipped');
    expect(replyState({ ...thread, deletedRemoteAt: new Date() })).toBe('deleted');
    expect(replyState({ ...thread, deliveries: [{ status: 'UNCERTAIN' }] })).toBe('uncertain');
  });

  test('restore only applies to skipped, undeleted and still unanswered discussions', async () => {
    const { db, repo } = fixture();
    await repo.restoreThread('org', 'user', 'channel', 'old');
    expect(db.audienceCommentThread.updateMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org',
        integrationId: 'channel',
        id: 'old',
        status: 'SKIPPED',
        unanswered: true,
        deletedRemoteAt: null,
      },
      data: { status: 'NEW' },
    });
  });
});
