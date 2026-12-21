import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Integration, PrismaClient, Prisma, YouTubeRemoval } from '@prisma/client';
import { revokeYouTubeToken } from '../../../integrations/social/youtube-revoke';
import { purgeAuthorizedData, youtubeChannelTombstone } from './youtube-purge';
import { lockGoogleChanges } from './youtube-grant-barrier';

type Store = Pick<PrismaClient, '$transaction'>;
type Reason = 'EXPLICIT' | 'EXTERNAL' | 'LEGACY' | 'EXPIRED';
export type YouTubeCleanup = {
  revoke?: (token: string) => Promise<void>;
  clearCache: (org: string, id: string) => Promise<void>;
  removePosts: (org: string, id: string) => Promise<unknown>;
  /** Only a definitive invalid_grant response can resolve an uncertain revoke. */
  invalidGrant: (refresh: string) => Promise<boolean>;
};
const retry = () => new ServiceUnavailableException({
  code: 'YOUTUBE_REMOVAL_PENDING', message: 'YouTube removal could not be confirmed. Check again later.',
});
const scope = (row: YouTubeRemoval) => ({
  id: row.integrationId, organizationId: row.organizationId, providerIdentifier: 'youtube',
});
const reschedule = () => new Date(Date.now() + 5 * 60_000);

async function sharedGrant(tx: Prisma.TransactionClient, row: Integration) {
  if (!row.rootInternalId || (row.rootInternalId === row.internalId && !row.inBetweenSteps)) return true;
  return (await tx.integration.count({
    where: {
      id: { not: row.id }, deletedAt: null, providerIdentifier: { in: ['youtube', 'gmb'] },
      OR: [
        { rootInternalId: row.rootInternalId }, { rootInternalId: null },
        ...(row.token ? [{ token: row.token }] : []),
        ...(row.refreshToken ? [{ refreshToken: row.refreshToken }] : []),
      ],
    },
  })) > 0;
}

export async function requestYouTubeRemoval(
  db: Store, org: string, id: string, reason: Reason = 'EXPLICIT',
  observed?: Pick<Integration, 'token' | 'refreshToken' | 'internalId' | 'inBetweenSteps'>
) {
  if (!org || !id) throw new NotFoundException('Channel not found');
  return db.$transaction(async tx => {
    await lockGoogleChanges(tx);
    const where = { id, organizationId: org, providerIdentifier: 'youtube' };
    const row = await tx.integration.findFirst({ where: { ...where, organizationId: org } });
    if (!row) throw new NotFoundException('Channel not found');
    const prior = await tx.youTubeRemoval.findUnique({ where: { integrationId: id, organizationId: org } });
    if (prior) {
      if (prior.organizationId !== org) throw new NotFoundException('Channel not found');
      return prior;
    }
    const explicit = reason === 'EXPLICIT';
    if (!explicit && (!observed || observed.internalId !== row.internalId || observed.inBetweenSteps !== row.inBetweenSteps || observed.token !== row.token || observed.refreshToken !== row.refreshToken)) throw retry();
    if (reason === 'LEGACY' ? !row.deletedAt : row.deletedAt) throw new NotFoundException('Channel not found');
    if (explicit && (!(row.refreshToken || row.token) || await sharedGrant(tx, row))) {
      throw new ConflictException({
        code: 'YOUTUBE_SHARED_GRANT',
        message: 'Google access may be shared. Remove access from Google Account permissions.',
      });
    }
    const now = new Date();
    const claim = await tx.integration.updateMany({
      where: { ...where, organizationId: org, deletedAt: row.deletedAt, token: row.token, refreshToken: row.refreshToken },
      data: { disabled: true, refreshNeeded: true, deletedAt: row.deletedAt ?? now, inBetweenSteps: false },
    });
    if (claim.count !== 1) throw retry();
    await tx.youTubeGrantBarrier.update({ where: { id: 'google' }, data: { lastRemovalAt: now } });
    return tx.youTubeRemoval.create({
      data: { integrationId: id, organizationId: org, state: explicit ? 'REVOKE' : 'PURGE', reason, requestedAt: now, nextAttemptAt: now },
    });
  });
}

/** Persist the remote result separately so that a later failed cleanup never
 * resends a successful revoke. A lost acknowledgement is checked via refresh. */
async function remoteStep(db: Store, job: YouTubeRemoval, actions: YouTubeCleanup) {
  const row = await db.$transaction(tx => tx.integration.findFirst({
    where: { ...scope(job), organizationId: job.organizationId, disabled: true, deletedAt: { not: null } },
  }));
  if (!row || !(row.refreshToken || row.token)) throw retry();
  let confirmed = false;
  try {
    await (actions.revoke ?? revokeYouTubeToken)(row.refreshToken || row.token);
    confirmed = true;
  } catch {
    if (row.refreshToken) confirmed = await actions.invalidGrant(row.refreshToken).catch(() => false);
  }
  if (!confirmed) return false;
  await db.$transaction(async tx => {
    await lockGoogleChanges(tx);
    await tx.youTubeRemoval.update({
      where: { integrationId: row.id, organizationId: row.organizationId, state: 'REVOKE', nextAttemptAt: job.nextAttemptAt },
      data: { state: 'PURGE', revokedAt: new Date() },
    });
    await tx.youTubeGrantBarrier.update({ where: { id: 'google' }, data: { lastRemovalAt: new Date() } });
  });
  return true;
}

export async function processYouTubeRemoval(db: Store, request: YouTubeRemoval, actions: YouTubeCleanup) {
  const { integrationId: id, organizationId: org } = request;
  const receipt = { id, organizationId: org, providerIdentifier: 'youtube', deletedAt: request.requestedAt };
  if (request.state === 'COMPLETE') return { channel: receipt, posts: 0 };
  if (!['REVOKE', 'PURGE', 'CACHE'].includes(request.state)) throw retry();
  const key = { integrationId: id, organizationId: org };
  // Fenced, expiring claim. Multiple backend replicas can safely retry a crash.
  const job = await db.$transaction(async tx => {
    const claimed = await tx.youTubeRemoval.updateMany({
      where: { ...key, organizationId: org, state: { in: ['REVOKE', 'PURGE', 'CACHE'] }, nextAttemptAt: { lte: new Date() } },
      data: { nextAttemptAt: reschedule() },
    });
    return claimed.count === 1 ? tx.youTubeRemoval.findUniqueOrThrow({ where: { ...key, organizationId: org } }) : null;
  });
  if (!job) throw retry();
  const remoteDone = job.state !== 'REVOKE' || await remoteStep(db, job, actions);
  // Never keep a retry credential past the local erasure window, even
  // through an extended Google incident. Escalate without claiming success.
  const unconfirmed = (job.state === 'CACHE' && job.reason === 'EXPLICIT' && !job.revokedAt) ||
    (!remoteDone && Date.now() - job.requestedAt.getTime() >= 6 * 86_400_000);
  const ownLease = { ...key, nextAttemptAt: job.nextAttemptAt };
  if (job.state !== 'CACHE') {
    await db.$transaction(async tx => {
      const row = await tx.integration.findFirstOrThrow({
        where: { ...scope(job), organizationId: job.organizationId, disabled: true, deletedAt: { not: null } },
      });
      // Even if Google is unreachable, remove local data now. Only retain the
      // minimum credential needed to retry, never allow it back into use.
      await tx.integration.update({
        where: { ...scope(job), organizationId: job.organizationId, disabled: true, deletedAt: row.deletedAt },
        data: {
          ...youtubeChannelTombstone(id, row.deletedAt!),
          ...(!remoteDone && !unconfirmed ? { refreshToken: row.refreshToken, token: row.refreshToken ? '' : row.token, rootInternalId: row.rootInternalId } : {}),
        },
      });
      await purgeAuthorizedData(tx, org, id);
      await tx.youTubeRemoval.update({
        where: { ...ownLease, organizationId: org, state: remoteDone ? 'PURGE' : 'REVOKE' },
        data: { purgedAt: new Date(), state: remoteDone || unconfirmed ? 'CACHE' : 'REVOKE' },
      });
    }, { timeout: 30000 });
  }
  await actions.clearCache(org, id);
  const posts = job.reason === 'EXPLICIT' ? await actions.removePosts(org, id) : [];
  if (!remoteDone && !unconfirmed) throw retry();
  await db.$transaction(tx => tx.youTubeRemoval.update({
    where: { ...ownLease, organizationId: org, state: 'CACHE' },
    data: unconfirmed ? { state: 'UNCONFIRMED' } : { state: 'COMPLETE', completedAt: new Date() },
  }));
  if (unconfirmed) throw retry();
  return { channel: receipt, posts: Array.isArray(posts) ? posts.length : 0 };
}

export async function deleteYoutubeChannel(db: Store, org: string, id: string, actions: YouTubeCleanup) {
  try {
    const job = await requestYouTubeRemoval(db, org, id);
    return await processYouTubeRemoval(db, job, actions);
  } catch (error) {
    if (error instanceof ConflictException || error instanceof NotFoundException) throw error;
    throw retry();
  }
}
