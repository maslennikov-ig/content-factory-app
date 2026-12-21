import type { Prisma, PrismaClient } from '@prisma/client';
import { sha256Hex } from './audience-comments-security';

const retentionMs = 29 * 24 * 60 * 60 * 1000;

export function youtubeAudienceExpiry(observedAt: Date) {
  return new Date(observedAt.getTime() + retentionMs);
}

function topicLabel(text: string | null, max: number) {
  const cleaned = (text ?? '').replace(/\s+/g, ' ').trim() || 'Без текста';
  return cleaned.length <= max ? cleaned : cleaned.slice(0, max - 1) + '…';
}

/** Includes older idea conversions whose source lineage was only retained in the audit. */
async function scrubIdeas(
  tx: Prisma.TransactionClient,
  organizationId: string,
  integrationId: string,
  threadIds: string[],
  entireChannel = false
) {
  const audits = await tx.audienceCommentAuditLog.findMany({
    where: { organizationId, action: 'CONVERTED_TO_IDEA' },
    select: { id: true, integrationId: true, threadId: true, detailsJson: true },
  });
  const targets = new Set(threadIds);
  for (const audit of audits) {
    const details = audit.detailsJson as {
      leadId?: string;
      threadIds?: string[];
      youtubeIntegrationIds?: string[];
      generatedTitle?: boolean;
      generatedTitleHash?: string;
      generatedExcerpt?: boolean;
      generatedExcerptHash?: string;
      primaryThreadId?: string;
      youtubeUrls?: string[];
      youtubeSourceRefs?: Array<{ threadId: string; integrationId: string; url: string | null }>;
    } | null;
    if (!details?.leadId || !Array.isArray(details.threadIds)) continue;
    if (!details.threadIds.some(id => targets.has(id)) &&
      !(entireChannel && (audit.integrationId === integrationId ||
        details.youtubeIntegrationIds?.includes(integrationId)))) continue;

    const sources = await tx.audienceCommentThread.findMany({
      where: { organizationId, id: { in: details.threadIds } },
      orderBy: [{ latestCommentAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true, platform: true, integrationId: true, latestCommentAt: true,
        latestCommentText: true, externalAuthorName: true, externalThreadUrl: true, externalPostUrl: true,
      },
    });
    const removed = new Set(details.threadIds.filter(id => targets.has(id)));
    if (entireChannel) {
      for (const source of [...sources, ...(details.youtubeSourceRefs ?? [])]) {
        if (source.integrationId === integrationId) removed.add('threadId' in source ? source.threadId : source.id);
      }
      if (audit.integrationId === integrationId && audit.threadId) removed.add(audit.threadId);
    }
    const removedSources = sources.filter(source => removed.has(source.id));
    const remaining = sources.filter(source => !removed.has(source.id));
    const remainingIds = details.threadIds.filter(id => !removed.has(id));
    const remainingYouTubeRefs = details.youtubeSourceRefs?.filter(ref => !removed.has(ref.threadId));
    const urls = new Set([
      ...(details.youtubeSourceRefs ?? []).filter(ref => removed.has(ref.threadId)).flatMap(ref => ref.url ? [ref.url] : []),
      ...removedSources.flatMap(s => [s.externalThreadUrl, s.externalPostUrl].filter((url): url is string => !!url)),
    ]);
    const retainedUrls = new Set([
      ...(remainingYouTubeRefs ?? []).flatMap(ref => ref.url ? [ref.url] : []),
      ...remaining.flatMap(s => [s.externalThreadUrl, s.externalPostUrl].filter((url): url is string => !!url)),
    ]);
    for (const url of retainedUrls) urls.delete(url);
    const isRemovedSource = (url: string) => {
      if (urls.has(url)) return true;
      if (retainedUrls.has(url)) return false;
      try {
        return removed.has(new URL(url).searchParams.get('thread') ?? '');
      } catch { return false; }
    };

    const row = await tx.contentLead.findFirst({
      where: { organizationId, id: details.leadId, subscription: { canonicalUrl: `cf://audience-comments/${organizationId}` } },
    });
    const primary = sources.find(source => source.id === details.primaryThreadId) ?? sources[0];
    const excerptFor = (rows: typeof sources) => rows
      .map(t => `${t.externalAuthorName || t.platform}: ${t.latestCommentText ?? ''}`).join('\n').slice(0, 600);
    const nextPrimary = remaining[0];
    const primaryRemoved = removed.has(details.primaryThreadId ?? primary?.id ?? '');
    let generatedTitle = details.generatedTitle;
    let generatedTitleHash = details.generatedTitleHash;
    let generatedExcerpt = details.generatedExcerpt;
    let generatedExcerptHash = details.generatedExcerptHash;
    if (row) {
      // Only replace generated content that still matches its captured value.
      // Older records lack hashes and use exact current-source matching.
      const unchangedTitle = generatedTitleHash
        ? sha256Hex(row.title) === generatedTitleHash
        : !!primary && row.title === topicLabel(primary.latestCommentText, 120);
      const unchangedExcerpt = generatedExcerptHash
        ? sha256Hex(row.excerpt ?? '') === generatedExcerptHash
        : row.excerpt === excerptFor(sources);
      const replaceTitle = primaryRemoved && generatedTitle !== false && unchangedTitle;
      const replaceExcerpt = generatedExcerpt !== false && unchangedExcerpt;
      const title = nextPrimary ? topicLabel(nextPrimary.latestCommentText, 120) : 'Идея из комментариев';
      const excerpt = remaining.length ? excerptFor(remaining) : null;
      const refs = row.sourceRefsJson as { version?: number; sources?: Array<{ url: string }>; [key: string]: unknown } | null;
      const remainingRefs = refs?.sources?.filter(s => !isRemovedSource(s.url)) ?? [];
      await tx.contentLead.updateMany({
        where: { organizationId, id: row.id },
        data: {
          ...(replaceTitle ? { title } : {}),
          ...(replaceExcerpt ? { excerpt } : {}),
          ...(isRemovedSource(row.sourceUrl) ? { sourceUrl: remainingRefs[0]?.url ?? '' } : {}),
          ...(refs?.sources ? { sourceRefsJson: { ...refs, sources: remainingRefs } as Prisma.InputJsonValue } : {}),
          ...(primaryRemoved ? {
            publishedAt: nextPrimary?.latestCommentAt ?? null,
            reasonRu: 'Идея из комментариев.', reasonEn: 'Idea from comments.',
          } : {}),
        },
      });
      if (replaceTitle) generatedTitleHash = sha256Hex(title);
      if (replaceExcerpt) generatedExcerptHash = sha256Hex(excerpt ?? '');
      if (!unchangedTitle) {
        generatedTitle = false;
        generatedTitleHash = undefined;
      }
      if (!unchangedExcerpt) {
        generatedExcerpt = false;
        generatedExcerptHash = undefined;
      }
    }
    if (!remainingIds.length || !row) {
      await tx.audienceCommentAuditLog.deleteMany({ where: { organizationId, id: audit.id } });
      continue;
    }
    // Move the provenance to a remaining source, so a later purge can erase
    // its contribution too. Keep only the identifiers and hashes still needed.
    const youtubeIntegrationIds = [...new Set([
      ...remaining.filter(source => source.platform === 'youtube').map(source => source.integrationId),
      ...(remainingYouTubeRefs ?? []).map(ref => ref.integrationId),
    ])];
    await tx.audienceCommentAuditLog.updateMany({
      where: { organizationId, id: audit.id },
      data: {
        integrationId: nextPrimary?.integrationId ?? null,
        threadId: nextPrimary?.id ?? null,
        detailsJson: {
          leadId: details.leadId,
          threadIds: remainingIds,
          youtubeIntegrationIds,
          ...(remainingYouTubeRefs ? { youtubeSourceRefs: remainingYouTubeRefs } : {}),
          youtubeUrls: (details.youtubeUrls ?? []).filter(url => !isRemovedSource(url)),
          ...(primaryRemoved ? nextPrimary?.id ? { primaryThreadId: nextPrimary.id } : {} :
            { primaryThreadId: details.primaryThreadId ?? primary?.id ?? null }),
          ...(generatedTitle !== undefined ? { generatedTitle } : {}),
          ...(generatedTitleHash ? { generatedTitleHash } : {}),
          ...(generatedExcerpt !== undefined ? { generatedExcerpt } : {}),
          ...(generatedExcerptHash ? { generatedExcerptHash } : {}),
        } as Prisma.InputJsonValue,
      },
    });
  }
}

async function purgeFeedbackMirrors(
  tx: Prisma.TransactionClient,
  where: Prisma.AudienceCommentFeedbackEventWhereInput,
  organizationId: string
) {
  const feedback = await tx.audienceCommentFeedbackEvent.findMany({
    where,
    select: { draftId: true, finalText: true, eventType: true },
  });
  const pairHashes = feedback.flatMap(event => event.eventType === 'APPROVED_EDITED' &&
    event.draftId && event.finalText ? [sha256Hex(`${organizationId}:${event.draftId}:${event.finalText}`)] : []);
  if (pairHashes.length) await tx.brandVoiceEdit.deleteMany({ where: { organizationId, pairHash: { in: pairHashes } } });
  await tx.audienceCommentFeedbackEvent.deleteMany({ where: { ...where, organizationId } });
}

/** Caller holds the integration row lock, including on tombstoned channels. */
export async function purgeYouTubeAudienceData(
  tx: Prisma.TransactionClient,
  organizationId: string,
  integrationId: string
) {
  const where = { organizationId, integrationId };
  const threads = await tx.audienceCommentThread.findMany({ where, select: { id: true } });
  await scrubIdeas(tx, organizationId, integrationId, threads.map(t => t.id), true);
  await purgeFeedbackMirrors(tx, where, organizationId);
  await tx.audienceCommentAuditLog.deleteMany({ where: { organizationId, integrationId } });
  await tx.audienceCommentDelivery.deleteMany({ where: { organizationId, integrationId } });
  await tx.audienceCommentDraft.deleteMany({ where: { organizationId, integrationId } });
  await tx.audienceCommentMessage.deleteMany({ where: { organizationId, integrationId } });
  await tx.audienceCommentThread.deleteMany({ where: { organizationId, integrationId } });
  await tx.audienceCommentSyncState.deleteMany({ where: { organizationId, integrationId } });
}

/** Daily (or more frequent) retention sweep. Includes inaccessible and removed channels. */
export async function purgeExpiredYouTubeAudienceData(db: PrismaClient, now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - retentionMs);
  const channels = await db.integration.findMany({
    where: { providerIdentifier: 'youtube' },
    select: { id: true, organizationId: true },
  });
  for (const { id, organizationId } of channels) {
    await db.$transaction(async tx => {
      // Serialize against all live writers and explicit deletion, including
      // disabled and tombstoned channels that cannot enter the active fence.
      const locked = await tx.integration.updateMany({
        where: { id, organizationId, providerIdentifier: 'youtube' },
        data: { providerIdentifier: 'youtube' },
      });
      if (!locked.count) return;
      const current = await tx.integration.findFirst({
        where: { id, organizationId, providerIdentifier: 'youtube' },
        select: { disabled: true, deletedAt: true, refreshNeeded: true },
      });
      if (!current || current.deletedAt) {
        await purgeYouTubeAudienceData(tx, organizationId, id);
        return;
      }
      const where = { organizationId, integrationId: id };
      // Thread context may embed earlier comments, draft and feedback text.
      // Evict the conversation together if any component reaches its limit.
      // A conservative creation-date bound prevents local edits and partial
      // provider refreshes from extending the life of copied data indefinitely.
      const expired = await tx.audienceCommentThread.findMany({
        where: {
          ...where,
          OR: [
            { createdAt: { lte: cutoff } },
            { lastSyncedAt: { lte: cutoff } },
            { retentionExpiresAt: { lte: now } },
            { deletedRemoteAt: { not: null } },
            { messages: { some: { updatedAt: { lte: cutoff } } } },
          ],
        },
        select: { id: true },
      });
      const threadIds = expired.map(thread => thread.id);
      if (threadIds.length) {
        await scrubIdeas(tx, organizationId, id, threadIds);
        const threadWhere = { ...where, threadId: { in: threadIds } };
        await purgeFeedbackMirrors(tx, threadWhere, organizationId);
        await tx.audienceCommentAuditLog.deleteMany({ where: { organizationId, integrationId: id, threadId: { in: threadIds } } });
        // Messages, drafts and delivery receipts cascade.
        await tx.audienceCommentThread.deleteMany({ where: { organizationId, integrationId: id, id: { in: threadIds } } });
      }
      await purgeFeedbackMirrors(tx, { ...where, createdAt: { lte: cutoff } }, organizationId);
      await tx.audienceCommentAuditLog.deleteMany({ where: { organizationId, integrationId: id, createdAt: { lte: cutoff }, action: { not: 'CONVERTED_TO_IDEA' } } });
      // Cursor JSON carries provider video IDs. Reset rather than perpetuating
      // old cursor information through routine partial sync updates.
      await tx.audienceCommentSyncState.deleteMany({ where: { organizationId, integrationId: id, createdAt: { lte: cutoff } } });
    });
  }
}
