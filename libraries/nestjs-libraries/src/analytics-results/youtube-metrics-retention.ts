import type { Prisma, PrismaClient } from '@prisma/client';
import { SocialFactoryRepository } from '../content-intelligence/social-factory/social-factory.repository';

// The scheduled sweep runs ahead of the 30-day policy deadline, even when a
// channel is disabled or no longer eligible for ordinary analytics sync.
export const YOUTUBE_METRICS_RETENTION_MS = 29 * 24 * 60 * 60 * 1000;

function redactFragment(value: string, copied: string | null): string {
  return copied ? value.split(copied).join('') : value;
}

function redactBrief(value: Prisma.JsonValue, title: string | null, body: string | null): Prisma.InputJsonValue | null {
  if (typeof value === 'string') return redactFragment(redactFragment(value, body), title);
  if (Array.isArray(value)) return value.map(entry => redactBrief(entry, title, body));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
      key, key === 'republishedFrom' ? { redacted: true } : redactBrief(entry as Prisma.JsonValue, title, body),
    ]));
  }
  return value;
}

export async function purgeYouTubeMetrics(
  tx: Prisma.TransactionClient,
  organizationId: string,
  integrationId: string,
  cutoff?: Date
): Promise<void> {
  const scope = { organizationId, integrationId };
  const tracked = await tx.analyticsTrackedPost.findMany({
    where: scope,
    select: { id: true, source: true, createdAt: true, releaseGroupId: true, title: true, excerpt: true, externalPostId: true },
  });
  const external = tracked.filter(row => row.source === 'EXTERNAL' && (!cutoff || row.createdAt <= cutoff));
  const removable = cutoff ? external : tracked;
  const ids = removable.map(row => row.id);
  if (external.length) {
    // Republished ContentPieces retain a provenance pointer in the brief.
    // Redact the copied material before removing the source pointer.
    for (const row of external) {
      const pieces = await tx.contentPiece.findMany({
        where: { organizationId, brief: { path: ['republishedFrom', 'trackedPostId'], equals: row.id } },
        select: { id: true, title: true, body: true, brief: true },
      });
      for (const piece of pieces) {
        const brief = piece.brief as Record<string, any>;
        const provenance = brief?.republishedFrom;
        const originalText = typeof provenance?.youtubeCopiedBody === 'string'
          ? provenance.youtubeCopiedBody
          : row.excerpt ?? row.title ?? `youtube (${row.externalPostId})`;
        const originalTitle = typeof provenance?.youtubeCopiedTitle === 'string' || provenance?.youtubeCopiedTitle === null
          ? provenance.youtubeCopiedTitle
          : row.title ?? (row.excerpt === null ? `youtube (${row.externalPostId})` : null);
        const clearedBrief = redactBrief(piece.brief, originalTitle, originalText);
        await tx.contentPiece.updateMany({
          where: { organizationId, id: piece.id },
          data: {
            title: redactFragment(piece.title, originalTitle) || 'Source removed',
            body: redactFragment(piece.body, originalText),
            brief: clearedBrief ?? { redacted: true },
          },
        });
        const derivations = await tx.contentDerivation.findMany({
          where: { organizationId, contentPieceId: piece.id },
          select: { id: true, title: true, body: true, postId: true },
        });
        for (const derivation of derivations) {
          const title = derivation.title === null ? null : redactFragment(derivation.title, originalTitle);
          const body = derivation.body === null ? null : redactFragment(derivation.body, originalText);
          if (title !== derivation.title || body !== derivation.body) {
            await tx.contentDerivation.updateMany({
              where: { organizationId, id: derivation.id, contentPieceId: piece.id }, data: { title, body },
            });
          }
          if (derivation.postId) {
            const post = await tx.post.findFirst({
              where: { organizationId, id: derivation.postId }, select: { id: true, title: true, content: true },
            });
            if (post) {
              const title = post.title === null ? null : redactFragment(post.title, originalTitle);
              const content = redactFragment(post.content, originalText);
              if (title !== post.title || content !== post.content) {
                await tx.post.updateMany({ where: { organizationId, id: post.id }, data: { title, content } });
              }
            }
          }
        }
      }
      // A release can be named automatically from the imported title. A
      // distinct title supplied by the owner and unrelated releases are kept.
      if (row.releaseGroupId) {
        const copiedTitles = [row.title, row.excerpt?.slice(0, 100)].filter((value): value is string => !!value);
        await tx.analyticsReleaseGroup.updateMany({
          where: { organizationId, id: row.releaseGroupId, title: { in: copiedTitles } },
          data: { title: 'Release' },
        });
      }
    }
  }

  await tx.integrationAnalyticsSnapshot.deleteMany({
    where: { integrationId, integration: { organizationId }, ...(cutoff ? { bucket: { lte: cutoff } } : {}) },
  });
  await tx.analyticsPostMetricSnapshot.deleteMany({
    where: {
      organizationId,
      trackedPostId: { in: tracked.map(row => row.id) },
      ...(cutoff ? { OR: [{ observedAt: { lte: cutoff } }, { trackedPostId: { in: ids } }] } : {}),
    },
  });
  // Tracked links and their owner-authored URLs and click totals are independent.
  await tx.analyticsTrackedLink.updateMany({
    where: { organizationId, trackedPostId: { in: ids } },
    data: { trackedPostId: null },
  });
  await tx.analyticsTrackedPost.deleteMany({ where: { organizationId, integrationId, id: { in: ids } } });

  await SocialFactoryRepository.purgeYouTubeMetricLineage(tx, organizationId, integrationId, cutoff);
  if (!cutoff) {
    await tx.socialFactoryRecord.deleteMany({
      where: { organizationId, kind: 'grant', id: `youtube-derived-metrics:${integrationId}` },
    });
  }
}

export async function expireYouTubeMetrics(db: Pick<PrismaClient, '$transaction' | 'integration'>, now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - YOUTUBE_METRICS_RETENTION_MS);
  const channels = await db.integration.findMany({
    where: { providerIdentifier: 'youtube', deletedAt: null },
    select: { id: true, organizationId: true, updatedAt: true },
  });
  for (const channel of channels) {
    await db.$transaction(async tx => {
      // Share the integration row lock with analytics and revocation writers.
      // Disabled channels still expire, while the durable removal job owns tombstones.
      const claimed = await tx.integration.updateMany({
        where: { id: channel.id, organizationId: channel.organizationId, providerIdentifier: 'youtube', deletedAt: null, updatedAt: channel.updatedAt },
        data: { updatedAt: channel.updatedAt },
      });
      if (claimed.count !== 1) return;
      await purgeYouTubeMetrics(tx, channel.organizationId, channel.id, cutoff);
    });
  }
}
