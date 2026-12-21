import { readFile } from 'node:fs/promises';
import { PrismaClient } from '@prisma/client';
import {
  purgeAuthorizedData,
  youtubeChannelTombstone,
} from '../../libraries/nestjs-libraries/src/database/prisma/integrations/youtube-purge';

type Removal = {
  integrationId: string;
  organizationId: string;
  state: string;
  reason: string;
  requestedAt: Date;
  completedAt: Date | null;
};

const removalSelect = {
  integrationId: true, organizationId: true, state: true, reason: true, requestedAt: true, completedAt: true,
} as const;
const invalidReceipt = () => new Error('Invalid YouTube removal receipt');
const removalStates = new Set(['REVOKE', 'PURGE', 'CACHE', 'COMPLETE', 'UNCONFIRMED', 'QUARANTINED_RESTORE']);
const removalReasons = new Set(['EXPLICIT', 'EXTERNAL', 'LEGACY', 'EXPIRED', 'RESTORE']);

export async function exportRemovalReceipts(db: Pick<PrismaClient, 'youTubeRemoval'>) {
  const rows = await db.youTubeRemoval.findMany({ select: removalSelect, orderBy: { integrationId: 'asc' } });
  return {
    version: 1,
    removals: rows.map(row => ({
      integrationId: row.integrationId,
      organizationId: row.organizationId,
      state: row.state,
      reason: row.reason,
      requestedAt: row.requestedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    })),
  };
}

function parseDate(value: unknown): Date {
  if (typeof value !== 'string') throw invalidReceipt();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) throw invalidReceipt();
  return date;
}

export function parseRemovalReceipts(value: unknown): Removal[] {
  const receipt = value as { version: unknown; removals: Record<string, unknown>[] };
  if (!receipt || receipt.version !== 1 || Object.keys(receipt).sort().join(',') !== 'removals,version' ||
      !Array.isArray(receipt.removals)) throw invalidReceipt();
  const ids = new Set<string>();
  return receipt.removals.map(entry => {
    if (!entry || Object.keys(entry).sort().join(',') !== 'completedAt,integrationId,organizationId,reason,requestedAt,state') throw invalidReceipt();
    const { integrationId, organizationId, state, reason } = entry;
    if (typeof integrationId !== 'string' || typeof organizationId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,200}$/.test(integrationId) || !/^[A-Za-z0-9_-]{1,200}$/.test(organizationId) ||
        typeof state !== 'string' || !removalStates.has(state) || typeof reason !== 'string' ||
        !removalReasons.has(reason) || ids.has(integrationId)) throw invalidReceipt();
    const requestedAt = parseDate(entry.requestedAt);
    const completedAt = entry.completedAt === null ? null : parseDate(entry.completedAt);
    if ((state === 'COMPLETE') !== !!completedAt || (completedAt && completedAt < requestedAt)) throw invalidReceipt();
    ids.add(integrationId);
    return { integrationId, organizationId, state, reason, requestedAt, completedAt };
  });
}

/** Use only on a detached, writer-free recovery database. No provider calls. */
export async function sanitizeRestoredYoutube(
  db: Pick<PrismaClient, '$transaction'>,
  externalReceipts: Removal[],
  quarantineAll: boolean,
  now = new Date()
) {
  return db.$transaction(async tx => {
    const removals = new Map<string, Removal>();
    const addReceipt = (receipt: Removal) => {
      const current = removals.get(receipt.integrationId);
      if (current && current.organizationId !== receipt.organizationId) throw new Error('YouTube receipt identity mismatch');
      // Completed remote removals cannot regress to a pending state on restore.
      if (!current || current.state !== 'COMPLETE') removals.set(receipt.integrationId, receipt);
    };
    for (const receipt of externalReceipts) addReceipt(receipt);
    for (const receipt of await tx.youTubeRemoval.findMany({ select: removalSelect })) {
      if (!removals.has(receipt.integrationId) || receipt.state === 'COMPLETE') addReceipt(receipt);
      else if (removals.get(receipt.integrationId)?.organizationId !== receipt.organizationId) {
        throw new Error('YouTube receipt identity mismatch');
      }
    }
    if (quarantineAll) {
      const channels = await tx.integration.findMany({
        where: { providerIdentifier: 'youtube' }, select: { id: true, organizationId: true },
      });
      for (const channel of channels) if (!removals.has(channel.id)) addReceipt({
        integrationId: channel.id, organizationId: channel.organizationId,
        state: 'QUARANTINED_RESTORE', reason: 'RESTORE', requestedAt: now, completedAt: null,
      });
    }

    // Validate identities before mutation, including receipts for channels absent
    // in the selected backup. Never transfer a receipt across workspace/provider.
    const matched = new Map<string, boolean>();
    for (const receipt of removals.values()) {
      const channel = await tx.integration.findUnique({
        where: { id: receipt.integrationId }, select: { organizationId: true, providerIdentifier: true },
      });
      if (channel && (channel.organizationId !== receipt.organizationId || channel.providerIdentifier !== 'youtube')) {
        throw new Error('YouTube receipt identity mismatch');
      }
      matched.set(receipt.integrationId, !!channel);
    }

    let quarantined = 0;
    for (const receipt of removals.values()) {
      const { organizationId, integrationId, requestedAt, completedAt } = receipt;
      if (matched.get(integrationId)) {
        const updated = await tx.integration.updateMany({
          where: { id: integrationId, organizationId, providerIdentifier: 'youtube' },
          data: youtubeChannelTombstone(integrationId, completedAt ?? requestedAt),
        });
        if (updated.count !== 1) throw new Error('YouTube restore target changed');
        quarantined++;
      }
      // Some independent derived tables can outlive a channel. Purge them even
      // if the receipt predates the corresponding connection in this backup.
      await purgeAuthorizedData(tx, organizationId, integrationId);
      if (receipt.reason === 'EXPLICIT') await tx.post.updateMany({
        where: { organizationId, integrationId, deletedAt: null },
        data: { deletedAt: completedAt ?? requestedAt },
      });
      // A pending revoke has no reliable current provider outcome, and a
      // detached recovery must never use a restored credential to discover it.
      const state = receipt.state === 'COMPLETE' ? 'COMPLETE' : 'QUARANTINED_RESTORE';
      await tx.youTubeRemoval.upsert({
        where: { integrationId }, create: { ...receipt, state, purgedAt: now },
        update: { state, reason: receipt.reason, requestedAt, completedAt, purgedAt: now },
      });
    }
    if (removals.size) await tx.youTubeGrantBarrier.upsert({
      where: { id: 'google' }, create: { id: 'google', lastRemovalAt: now },
      update: { revision: { increment: 1 }, lastRemovalAt: now },
    });
    return { receipts: removals.size, quarantined, absent: removals.size - quarantined };
  }, { isolationLevel: 'Serializable', timeout: 300_000 });
}

export function assertRestoreTarget(environment: NodeJS.ProcessEnv) {
  if (environment.CF_CONFIRM_YOUTUBE_RESTORE !== 'sanitize-disposable-restore') {
    throw new Error('YouTube sanitation requires a confirmed disposable restore');
  }
  let url: URL;
  try { url = new URL(environment.DATABASE_URL || ''); }
  catch { throw new Error('Invalid restore database URL'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
      !/^\/[A-Za-z_][A-Za-z0-9_]*$/.test(url.pathname) || url.hash ||
      Array.from(url.searchParams.keys()).some(key => key !== 'schema') ||
      url.searchParams.getAll('schema').length > 1 ||
      (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public')) {
    throw new Error('Restore database must be on the disposable container loopback and use the public schema');
  }
  const target = `${url.hostname}:${url.port || '5432'}${url.pathname}`;
  if (target !== environment.CF_YOUTUBE_RESTORE_TARGET) throw new Error('YouTube restore target mismatch');
  return target;
}

async function main(args: string[]) {
  const mode = args[0];
  if (mode === '--export' && args.length === 1) {
    const db = new PrismaClient();
    try { process.stdout.write(JSON.stringify(await exportRemovalReceipts(db)) + '\n'); }
    finally { await db.$disconnect(); }
    return;
  }
  const all = mode === '--quarantine-all' && args.length === 1;
  if (!all && !(mode === '--sanitize' && args.length === 2)) {
    throw new Error('Choose --export, --sanitize RECEIPTS.json or --quarantine-all');
  }
  assertRestoreTarget(process.env);
  const receipts = all ? [] : parseRemovalReceipts(JSON.parse(await readFile(args[1], 'utf8')));
  const db = new PrismaClient();
  try { process.stdout.write(JSON.stringify(await sanitizeRestoredYoutube(db, receipts, all)) + '\n'); }
  finally { await db.$disconnect(); }
}

if (require.main === module) main(process.argv.slice(2)).catch(() => {
  // Prisma errors can contain identifiers and field values; emit no data on failure.
  process.stderr.write('YouTube recovery sanitation failed. Keep the restore isolated.\n');
  process.exitCode = 1;
});
