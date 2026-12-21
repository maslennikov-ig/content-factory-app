const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const purgeAuthorizedData = jest.fn(async () => {});
const youtubeChannelTombstone = (id, deletedAt) => ({
  internalId: `removed:${id}`, deletedAt, disabled: true, token: '', refreshToken: null,
});
const {
  exportRemovalReceipts, parseRemovalReceipts, sanitizeRestoredYoutube, assertRestoreTarget,
} = loadTypeScriptModule('scripts/operations/youtube-restore-quarantine.ts', {
  '../../libraries/nestjs-libraries/src/database/prisma/integrations/youtube-purge': {
    purgeAuthorizedData, youtubeChannelTombstone,
  },
});

const requestedAt = new Date('2026-12-01T10:00:00.000Z');
const completedAt = new Date('2026-12-01T11:00:00.000Z');
const completed = { integrationId: 'yt-1', organizationId: 'org-1', state: 'COMPLETE', reason: 'EXPLICIT', requestedAt, completedAt };
const pending = { integrationId: 'yt-2', organizationId: 'org-2', state: 'REVOKE', reason: 'EXPLICIT', requestedAt, completedAt: null };
const receipt = rows => ({ version: 1, removals: rows });
const row = (id, org) => ({ id, organizationId: org, providerIdentifier: 'youtube', deletedAt: null });

function fixture(ledger = [], rows = []) {
  const db = {
    youTubeRemoval: {
      findMany: jest.fn(async () => ledger),
      upsert: jest.fn(async () => {}),
    },
    integration: {
      findMany: jest.fn(async () => rows.filter(r => r.providerIdentifier === 'youtube')),
      findUnique: jest.fn(async ({ where }) => rows.find(r => r.id === where.id) ?? null),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    post: { updateMany: jest.fn(async () => ({ count: 1 })) },
    youTubeGrantBarrier: { upsert: jest.fn(async () => {}) },
  };
  db.$transaction = jest.fn(async callback => callback(db));
  return db;
}

test('exports all removal states using no provider identifiers or credentials', async () => {
  const db = fixture([{ ...completed, token: 'secret' }, pending]);
  const exported = await exportRemovalReceipts(db);
  expect(db.youTubeRemoval.findMany).toHaveBeenCalledWith({ select: {
    integrationId: true, organizationId: true, requestedAt: true, completedAt: true, state: true, reason: true,
  }, orderBy: { integrationId: 'asc' } });
  expect(exported).toEqual({ version: 1, removals: [
    { ...completed, requestedAt: requestedAt.toISOString(), completedAt: completedAt.toISOString() },
    { ...pending, requestedAt: requestedAt.toISOString() },
  ] });
});

test('rejects invalid receipts rather than silently discarding rows', () => {
  const entry = { ...completed, requestedAt: requestedAt.toISOString(), completedAt: completedAt.toISOString() };
  expect(parseRemovalReceipts(receipt([entry]))).toEqual([completed]);
  for (const invalid of [receipt([entry, entry]), receipt([{ ...entry, token: 'secret' }]),
    receipt([{ ...entry, organizationId: '' }]), receipt([{ ...entry, requestedAt: 'bad' }]),
    receipt([{ ...entry, completedAt: null }]), { version: 2, removals: [] }, null]) {
    expect(() => parseRemovalReceipts(invalid)).toThrow('Invalid YouTube removal receipt');
  }
});

test('restores pending/completed receipts, tombstones only matched YouTube rows and purges them atomically', async () => {
  const db = fixture([pending], [row('yt-1', 'org-1'), row('yt-2', 'org-2'), row('yt-3', 'org-3')]);
  await expect(sanitizeRestoredYoutube(db, [completed], false)).resolves.toEqual({ receipts: 2, quarantined: 2, absent: 0 });
  expect(db.$transaction).toHaveBeenCalledTimes(1);
  expect(purgeAuthorizedData.mock.calls).toEqual([[db, 'org-1', 'yt-1'], [db, 'org-2', 'yt-2']]);
  expect(db.integration.updateMany).toHaveBeenCalledWith({
    where: { id: 'yt-1', organizationId: 'org-1', providerIdentifier: 'youtube' },
    data: youtubeChannelTombstone('yt-1', completedAt),
  });
  expect(db.youTubeRemoval.upsert).toHaveBeenCalledTimes(2);
  expect(db.youTubeRemoval.upsert.mock.calls[1][0].create).toMatchObject({ state: 'QUARANTINED_RESTORE', completedAt: null });
  expect(db.post.updateMany).toHaveBeenCalledWith({ where: { organizationId: 'org-1', integrationId: 'yt-1', deletedAt: null }, data: { deletedAt: completedAt } });
  expect(db.youTubeGrantBarrier.upsert).toHaveBeenCalledTimes(1);
});

test('fails closed on cross-tenant or other-provider receipt collision before changing rows', async () => {
  const db = fixture([], [row('yt-1', 'other-org')]);
  await expect(sanitizeRestoredYoutube(db, [completed], false)).rejects.toThrow('YouTube receipt identity mismatch');
  expect(db.integration.updateMany).not.toHaveBeenCalled();
  expect(db.youTubeRemoval.upsert).not.toHaveBeenCalled();
});

test('retains a receipt for a channel absent from an older backup', async () => {
  const db = fixture();
  await expect(sanitizeRestoredYoutube(db, [completed], false)).resolves.toEqual({ receipts: 1, quarantined: 0, absent: 1 });
  expect(db.youTubeRemoval.upsert).toHaveBeenCalledTimes(1);
  expect(purgeAuthorizedData.mock.calls).toEqual([[db, 'org-1', 'yt-1']]);
});

test('without a trustworthy removal history can explicitly quarantine all restored YouTube channels', async () => {
  const db = fixture([], [row('yt-1', 'org-1'), { ...row('fb-1', 'org-1'), providerIdentifier: 'facebook' }]);
  await expect(sanitizeRestoredYoutube(db, [], true, requestedAt)).resolves.toEqual({ receipts: 1, quarantined: 1, absent: 0 });
  expect(db.youTubeRemoval.upsert.mock.calls[0][0].create).toMatchObject({
    integrationId: 'yt-1', organizationId: 'org-1', state: 'QUARANTINED_RESTORE', reason: 'RESTORE', requestedAt, completedAt: null,
  });
  expect(purgeAuthorizedData.mock.calls).toEqual([[db, 'org-1', 'yt-1']]);
});

test('refuses to mutate a remote, unconfirmed, ambiguous or mismatched database target', () => {
  const valid = { DATABASE_URL: 'postgresql://test:secret@127.0.0.1:5432/product?schema=public',
    CF_YOUTUBE_RESTORE_TARGET: '127.0.0.1:5432/product', CF_CONFIRM_YOUTUBE_RESTORE: 'sanitize-disposable-restore' };
  expect(assertRestoreTarget(valid)).toBe('127.0.0.1:5432/product');
  for (const env of [{ ...valid, CF_CONFIRM_YOUTUBE_RESTORE: undefined },
    { ...valid, CF_YOUTUBE_RESTORE_TARGET: '127.0.0.1:5432/other' },
    { ...valid, DATABASE_URL: valid.DATABASE_URL.replace('127.0.0.1', 'prod.example') },
    { ...valid, DATABASE_URL: valid.DATABASE_URL + '&host=prod.example' },
    { ...valid, DATABASE_URL: valid.DATABASE_URL + '&schema=other' },
  ]) expect(() => assertRestoreTarget(env)).toThrow();
});
