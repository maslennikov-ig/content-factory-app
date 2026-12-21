const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const { AnalyticsResultsRepository } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/results.repository.ts'
);
const { AnalyticsSnapshotService } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/analytics.snapshot.service.ts',
  {
    '@contentfactory/nestjs-libraries/integrations/integration.manager': {
      IntegrationManager: class {},
    },
  }
);
const { purgeYouTubeMetrics, expireYouTubeMetrics, YOUTUBE_METRICS_RETENTION_MS } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/youtube-metrics-retention.ts'
);

function writerFixture() {
  let active = true;
  const integration = {
    findFirst: jest.fn(async () => ({ providerIdentifier: 'youtube' })),
    updateMany: jest.fn(async () => ({ count: active ? 1 : 0 })),
  };
  const transaction = {
    integration,
    integrationAnalyticsSnapshot: { upsert: jest.fn() },
    analyticsTrackedPost: { create: jest.fn(), findUnique: jest.fn(async () => null) },
  };
  const db = { ...transaction, $transaction: async work => work(transaction) };
  return { db, transaction, revoke: () => { active = false; } };
}

test('a late follower response cannot be saved after the channel is revoked', async () => {
  const { db, transaction, revoke } = writerFixture();
  let resolveResponse;
  const response = new Promise(resolve => { resolveResponse = resolve; });
  const snapshots = new AnalyticsSnapshotService(db, {
    getSocialIntegration: () => ({ analyticsSnapshot: () => response }),
  });
  const write = snapshots.captureOne({
    id: 'yt', organizationId: 'owner', internalId: 'channel',
    providerIdentifier: 'youtube', token: 'test-token',
  });
  revoke();
  resolveResponse([{ metric: 'Subscribers', value: 10 }]);
  await expect(write).rejects.toThrow();
  expect(transaction.integrationAnalyticsSnapshot.upsert).not.toHaveBeenCalled();
  expect(transaction.integration.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: expect.objectContaining({
      organizationId: 'owner', id: 'yt', deletedAt: null, disabled: false,
    }) })
  );
});

test('late imported videos are refused before any data is written', async () => {
  const { db, transaction, revoke } = writerFixture();
  const repo = new AnalyticsResultsRepository({ model: db });
  revoke();
  await expect(repo.upsertExternalImportedPost('owner', {
    integrationId: 'yt',
    externalPostId: 'late-video', platform: 'youtube', format: 'long_video',
    title: 'Imported title', excerpt: 'Imported excerpt', externalUrl: 'https://example.test/video',
    publishedAt: new Date('2026-01-01'),
  })).rejects.toThrow();
  expect(transaction.analyticsTrackedPost.create).not.toHaveBeenCalled();
});

function purgeFixture() {
  const now = new Date('2026-12-01T10:00:00Z');
  const stale = new Date('2026-10-01T00:00:00Z');
  const fresh = new Date('2026-11-29T00:00:00Z');
  const tracked = [
    { id: 'old-import', createdAt: stale, source: 'EXTERNAL', title: 'YT source', excerpt: 'YT text', releaseGroupId: 'release' },
    { id: 'new-import', createdAt: fresh, source: 'EXTERNAL', title: 'New video' },
    { id: 'native', createdAt: stale, source: 'NATIVE', title: 'Owner-authored' },
  ];
  const tx = {
    integration: { updateMany: jest.fn(async () => ({ count: 1 })) },
    integrationAnalyticsSnapshot: { deleteMany: jest.fn() },
    analyticsTrackedPost: { findMany: jest.fn(async () => tracked), deleteMany: jest.fn() },
    analyticsPostMetricSnapshot: { deleteMany: jest.fn() },
    analyticsTrackedLink: { updateMany: jest.fn() },
    analyticsReleaseGroup: { updateMany: jest.fn() },
    contentPiece: {
      findMany: jest.fn(async ({ where }) => where.brief.equals === 'old-import' ? [
        { id: 'copy', title: 'YT source, with owner edit', body: 'YT text. Owner edit.',
          brief: { brief: { thesis: 'YT source, then owner detail' }, inputText: 'YT text', answers: ['Owner answer'], republishedFrom: { trackedPostId: 'old-import' } } },
      ] : []),
      updateMany: jest.fn(),
    },
    contentDerivation: { findMany: jest.fn(async () => []), updateMany: jest.fn() },
    socialFactoryRecord: { findMany: jest.fn(async () => []), deleteMany: jest.fn() },
  };
  return { tx, now, stale, fresh };
}

test('scheduled retention prunes expired YouTube imports and metrics while retaining fresh records and native content', async () => {
  const { tx, now } = purgeFixture();
  const db = {
    integration: { findMany: jest.fn(async () => [{ id: 'yt', organizationId: 'owner', deletedAt: null, updatedAt: now }]) },
    $transaction: jest.fn(async work => work(tx)),
  };
  await expireYouTubeMetrics(db, now);
  const cutoff = new Date(now.getTime() - YOUTUBE_METRICS_RETENTION_MS);
  expect(db.integration.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { providerIdentifier: 'youtube', deletedAt: null } }));
  expect(tx.integrationAnalyticsSnapshot.deleteMany).toHaveBeenCalledWith({
    where: { integrationId: 'yt', integration: { organizationId: 'owner' }, bucket: { lte: cutoff } },
  });
  expect(tx.analyticsTrackedPost.deleteMany).toHaveBeenCalledWith({
    where: { organizationId: 'owner', integrationId: 'yt', id: { in: ['old-import'] } },
  });
  expect(tx.analyticsPostMetricSnapshot.deleteMany).toHaveBeenCalledWith({
    where: { organizationId: 'owner', trackedPostId: { in: ['old-import', 'new-import', 'native'] }, OR: [
      { observedAt: { lte: cutoff } }, { trackedPostId: { in: ['old-import'] } },
    ] },
  });
  expect(tx.contentPiece.updateMany).toHaveBeenCalledWith({
    where: { organizationId: 'owner', id: 'copy' },
    data: { title: ', with owner edit', body: '. Owner edit.', brief: { brief: { thesis: ', then owner detail' }, inputText: '', answers: ['Owner answer'], republishedFrom: { redacted: true } } },
  });
  expect(tx.socialFactoryRecord.deleteMany).not.toHaveBeenCalled();
});

test('full removal detaches all tracking rows and clears snapshots and the amendment while preserving owner content records', async () => {
  const { tx } = purgeFixture();
  await purgeYouTubeMetrics(tx, 'owner', 'yt');
  expect(tx.analyticsTrackedLink.updateMany).toHaveBeenCalledWith({
    where: { organizationId: 'owner', trackedPostId: { in: ['old-import', 'new-import', 'native'] } },
    data: { trackedPostId: null },
  });
  expect(tx.analyticsTrackedPost.deleteMany).toHaveBeenCalledWith({
    where: { organizationId: 'owner', integrationId: 'yt', id: { in: ['old-import', 'new-import', 'native'] } },
  });
  expect(tx.socialFactoryRecord.deleteMany).toHaveBeenCalledWith({
    where: { organizationId: 'owner', kind: 'grant', id: 'youtube-derived-metrics:yt' },
  });
});
const { SocialFactoryRepository } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/content-intelligence/social-factory/social-factory.repository.ts'
);

test('a late social measurement cannot write an observation after removal', async () => {
  const { db, transaction, revoke } = writerFixture();
  transaction.socialFactoryRecord = { create: jest.fn() };
  const store = new SocialFactoryRepository({ model: db }, { model: db });
  revoke();
  await expect(store.put({
    organizationId: 'owner', kind: 'observation', id: 'late-observation',
    expectedRevision: 0, payload: { value: 100 },
    sourceIds: ['source:integration:yt'],
  })).rejects.toThrow();
  expect(transaction.socialFactoryRecord.create).not.toHaveBeenCalled();
});

test('measurement cleanup reaches copied findings and their discovery caches', async () => {
  const { tx } = purgeFixture();
  const observation = {
    kind: 'observation', id: 'observation', revision: 1,
    sourceIds: ['source:integration:yt'], payload: { value: 42 },
  };
  const finding = {
    kind: 'finding', id: 'finding', revision: 1,
    sourceIds: ['resource:observation:observation'], payload: { comparison: 'metric copy' },
  };
  const cache = {
    kind: 'discovery', id: 'cache', revision: 1,
    sourceIds: ['resource:finding:finding'], payload: { conclusion: 'derived metric' },
  };
  tx.socialFactoryRecord.findMany = jest.fn(async ({ where }) => {
    const source = where.sourceIds?.has;
    if (source === 'source:integration:yt') return [observation];
    if (source === 'resource:observation:observation') return [finding];
    if (source === 'resource:finding:finding') return [cache];
    return [];
  });
  tx.socialFactoryRecord.updateMany = jest.fn(async () => ({ count: 1 }));
  await purgeYouTubeMetrics(tx, 'owner', 'yt');
  expect(tx.socialFactoryRecord.updateMany.mock.calls.map(([call]) => [call.where.id, call.data.payload])).toEqual([
    ['observation', { redacted: true }],
    ['finding', { redacted: true }],
    ['cache', { redacted: true }],
  ]);
  expect(tx.socialFactoryRecord.updateMany.mock.calls.every(([call]) => call.where.organizationId === 'owner')).toBe(true);
});
