import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { ArchiveThreadsDto } from '../dtos/audience-comments/audience-comments.dto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { isYouTubeDataRestricted } from '../integrations/youtube-data-policy';
import { consentView, decideYouTubeConsent, readYouTubeConsent, type YouTubePurpose } from '../integrations/youtube-data-consent';
import { assertYouTubeWriteFence, withYouTubeWriteFence } from '../database/prisma/integrations/youtube-write-fence';
import { youtubeAudienceExpiry } from './youtube-audience-retention';
import type {
  CommentActionSource,
  CommentDeliveryStatus,
  CommentDraftSource,
  CommentDraftStatus,
  CommentMessageDirection,
  CommentOperatingMode,
  CommentPolicyScopeType,
  CommentPriority,
  CommentRemoteState,
  CommentThreadStatus,
} from './audience-comments.types';

export interface ListThreadsFilter {
  platform?: string;
  excludeRestricted?: boolean;
  integrationId?: string;
  externalPostId?: string;
  trackedPostId?: string;
  campaignId?: string;
  status?: CommentThreadStatus;
  category?: string;
  priority?: CommentPriority;
  unread?: boolean;
  unanswered?: boolean;
  isPotentialLead?: boolean;
  dateFrom?: Date;
  dateTo?: Date;
  archiveBefore?: Date;
  search?: string;
  sort?: 'newest' | 'oldest' | 'priority' | 'unanswered';
  limit?: number;
  offset?: number;
}

@Injectable()
export class AudienceCommentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  youtubeConsentView(org: string, id: string, userId: string) {
    return consentView(this.prisma, org, id, userId);
  }

  updateYouTubeConsent(org: string, id: string, userId: string,
    decision: { purpose: YouTubePurpose; granted: boolean; revision: string }) {
    return decideYouTubeConsent(this.prisma, org, id, userId, decision);
  }

  getYouTubeConsent(organizationId: string, integrationId: string) {
    return readYouTubeConsent(this.prisma, organizationId, integrationId);
  }

  private async unrestrictedChannelIds(organizationId: string, integrationId?: string) {
    const channels = await this.prisma.integration.findMany({
      where: { organizationId, providerIdentifier: { not: 'youtube' }, ...(integrationId ? { id: integrationId } : {}) },
      select: { id: true },
    });
    return channels.map(channel => channel.id);
  }

  private async unrestrictedThreads(organizationId: string, integrationId?: string): Promise<Prisma.AudienceCommentThreadWhereInput> {
    return {
      platform: { not: 'youtube' },
      integrationId: { in: await this.unrestrictedChannelIds(organizationId, integrationId) },
    };
  }

  private async reviewableThreads(organizationId: string, integrationId?: string): Promise<Prisma.AudienceCommentThreadWhereInput> {
    const youtubeChannels = await this.prisma.integration.findMany({
      where: { organizationId, providerIdentifier: 'youtube', ...(integrationId ? { id: integrationId } : {}) },
      select: { id: true },
    });
    const grants = await Promise.all(youtubeChannels.map(async channel => ({ id: channel.id, consent: await this.getYouTubeConsent(organizationId, channel.id) })));
    const clauses = [await this.unrestrictedThreads(organizationId, integrationId)];
    for (const { id, consent } of grants) {
      if (consent.ai && consent.aiGrantedAt) clauses.push({
        platform: 'youtube', integrationId: id,
        drafts: { some: { source: { in: ['AI_ON_DEMAND', 'AI_SEMI_AUTO'] }, status: { in: ['PROPOSED', 'EDITED', 'APPROVED'] }, createdAt: { gte: consent.aiGrantedAt } } },
      });
    }
    return clauses.length === 1 ? clauses[0] : { OR: clauses };
  }

  private async channelWrite<T>(
    organizationId: string,
    integrationId: string | null | undefined,
    operation: (tx: Prisma.TransactionClient, youtube: boolean) => Promise<T>,
    platform?: string
  ): Promise<T> {
    if (!integrationId) return operation(this.prisma, false);
    const provider = platform ?? (await this.prisma.integration.findFirst({
      where: { id: integrationId, organizationId },
      select: { providerIdentifier: true },
    }))?.providerIdentifier;
    if (!provider) throw new ConflictException('Comment channel has been removed.');
    if (provider === 'youtube') {
      return withYouTubeWriteFence(this.prisma, organizationId, integrationId, tx => operation(tx, true));
    }
    return operation(this.prisma, false);
  }

  private async assertThread(
    tx: Prisma.TransactionClient,
    organizationId: string,
    integrationId: string,
    threadId: string,
    draftId?: string | null
  ) {
    const thread = await tx.audienceCommentThread.findFirst({
      where: { id: threadId, organizationId, integrationId },
      select: { id: true },
    });
    if (!thread) throw new ConflictException('Comment data has expired or been removed.');
    if (draftId && !await tx.audienceCommentDraft.findFirst({
      where: { id: draftId, organizationId, integrationId, threadId },
      select: { id: true },
    })) throw new ConflictException('Comment draft has expired or been removed.');
  }

  // ---------------------------------------------------------------------------
  // Policies
  // ---------------------------------------------------------------------------

  async findPolicies(organizationId: string, integrationId?: string) {
    return this.prisma.audienceCommentPolicy.findMany({
      where: {
        organizationId,
        ...(integrationId ? { integrationId } : {}),
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async findPolicyByScope(organizationId: string, scopeKey: string) {
    return this.prisma.audienceCommentPolicy.findUnique({
      where: {
        organizationId_scopeKey: { organizationId, scopeKey },
      },
    });
  }

  async upsertPolicy(params: {
    organizationId: string;
    scopeType: CommentPolicyScopeType | 'SOURCE';
    scopeKey: string;
    integrationId?: string | null;
    trackedPostId?: string | null;
    mode: CommentOperatingMode;
    paused?: boolean;
    pausedAt?: Date | null;
    pausedByUserId?: string | null;
    pauseReason?: string | null;
    enabledForAutoReply?: boolean;
    activatedAt?: Date | null;
    rulesJson: Prisma.InputJsonValue;
    updatedByUserId?: string | null;
  }) {
    return this.channelWrite(params.organizationId, params.integrationId, async (tx) => {
      const existing = await tx.audienceCommentPolicy.findUnique({
        where: { organizationId_scopeKey: { organizationId: params.organizationId, scopeKey: params.scopeKey } },
      });
      if (existing) {
        return tx.audienceCommentPolicy.update({
          where: {
            organizationId_scopeKey: {
              organizationId: params.organizationId,
              scopeKey: params.scopeKey,
            },
          },
          data: {
            mode: params.mode,
            policyRevision: existing.policyRevision + 1,
            ...(params.paused !== undefined ? { paused: params.paused } : {}),
            ...(params.pausedAt !== undefined
              ? { pausedAt: params.pausedAt }
              : {}),
            ...(params.pausedByUserId !== undefined
              ? { pausedByUserId: params.pausedByUserId }
              : {}),
            ...(params.pauseReason !== undefined
              ? { pauseReason: params.pauseReason }
              : {}),
            ...(params.enabledForAutoReply !== undefined
              ? { enabledForAutoReply: params.enabledForAutoReply }
              : {}),
            ...(params.activatedAt !== undefined
              ? { activatedAt: params.activatedAt }
              : {}),
            rulesJson: params.rulesJson,
            updatedByUserId: params.updatedByUserId ?? null,
          },
        });
      }

      return tx.audienceCommentPolicy.create({
        data: {
          organizationId: params.organizationId,
          scopeType: params.scopeType,
          scopeKey: params.scopeKey,
          integrationId: params.integrationId ?? null,
          trackedPostId: params.trackedPostId ?? null,
          mode: params.mode,
          policyRevision: 1,
          paused: params.paused ?? false,
          pausedAt: params.pausedAt ?? null,
          pausedByUserId: params.pausedByUserId ?? null,
          pauseReason: params.pauseReason ?? null,
          enabledForAutoReply: params.enabledForAutoReply ?? false,
          activatedAt: params.activatedAt ?? null,
          rulesJson: params.rulesJson,
          updatedByUserId: params.updatedByUserId ?? null,
        },
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Sync state
  // ---------------------------------------------------------------------------

  async findSyncStates(organizationId: string) {
    return this.prisma.audienceCommentSyncState.findMany({
      where: { organizationId },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async findSyncState(organizationId: string, integrationId: string) {
    return this.prisma.audienceCommentSyncState.findUnique({
      where: {
        organizationId_integrationId: { organizationId, integrationId },
      },
    });
  }

  async upsertSyncState(params: {
    organizationId: string;
    integrationId: string;
    platform: string;
    syncCursorJson?: Prisma.InputJsonValue;
    lastSyncStartedAt?: Date | null;
    lastSyncSucceededAt?: Date | null;
    lastSyncFailedAt?: Date | null;
    lastSyncStatus?: string;
    lastErrorCode?: string | null;
    lastErrorMessage?: string | null;
    backoffUntil?: Date | null;
    backfillCompletedAt?: Date | null;
    initialSyncCommentCutoffAt?: Date | null;
    knownCommentCountByPostJson?: Prisma.InputJsonValue;
    capabilitiesJson?: Prisma.InputJsonValue;
  }) {
    return this.channelWrite(params.organizationId, params.integrationId, (tx) => tx.audienceCommentSyncState.upsert({
      where: {
        organizationId_integrationId: {
          organizationId: params.organizationId,
          integrationId: params.integrationId,
        },
      },
      create: {
        organizationId: params.organizationId,
        integrationId: params.integrationId,
        platform: params.platform,
        syncCursorJson: params.syncCursorJson,
        lastSyncStartedAt: params.lastSyncStartedAt ?? null,
        lastSyncSucceededAt: params.lastSyncSucceededAt ?? null,
        lastSyncFailedAt: params.lastSyncFailedAt ?? null,
        lastSyncStatus: params.lastSyncStatus ?? 'IDLE',
        lastErrorCode: params.lastErrorCode ?? null,
        lastErrorMessage: params.lastErrorMessage ?? null,
        backoffUntil: params.backoffUntil ?? null,
        backfillCompletedAt: params.backfillCompletedAt ?? null,
        initialSyncCommentCutoffAt: params.initialSyncCommentCutoffAt ?? null,
        knownCommentCountByPostJson: params.knownCommentCountByPostJson,
        capabilitiesJson: params.capabilitiesJson,
      },
      update: {
        platform: params.platform,
        ...(params.syncCursorJson !== undefined
          ? { syncCursorJson: params.syncCursorJson }
          : {}),
        ...(params.lastSyncStartedAt !== undefined
          ? { lastSyncStartedAt: params.lastSyncStartedAt }
          : {}),
        ...(params.lastSyncSucceededAt !== undefined
          ? { lastSyncSucceededAt: params.lastSyncSucceededAt }
          : {}),
        ...(params.lastSyncFailedAt !== undefined
          ? { lastSyncFailedAt: params.lastSyncFailedAt }
          : {}),
        ...(params.lastSyncStatus !== undefined
          ? { lastSyncStatus: params.lastSyncStatus }
          : {}),
        ...(params.lastErrorCode !== undefined
          ? { lastErrorCode: params.lastErrorCode }
          : {}),
        ...(params.lastErrorMessage !== undefined
          ? { lastErrorMessage: params.lastErrorMessage }
          : {}),
        ...(params.backoffUntil !== undefined
          ? { backoffUntil: params.backoffUntil }
          : {}),
        ...(params.backfillCompletedAt !== undefined
          ? { backfillCompletedAt: params.backfillCompletedAt }
          : {}),
        ...(params.initialSyncCommentCutoffAt !== undefined
          ? { initialSyncCommentCutoffAt: params.initialSyncCommentCutoffAt }
          : {}),
        ...(params.knownCommentCountByPostJson !== undefined
          ? { knownCommentCountByPostJson: params.knownCommentCountByPostJson }
          : {}),
        ...(params.capabilitiesJson !== undefined
          ? { capabilitiesJson: params.capabilitiesJson }
          : {}),
      },
    }), params.platform);
  }

  // ---------------------------------------------------------------------------
  // Threads & Messages
  // ---------------------------------------------------------------------------

  async findThreadByExternalId(
    organizationId: string,
    integrationId: string,
    externalThreadId: string
  ) {
    return this.prisma.audienceCommentThread.findUnique({
      where: {
        organizationId_integrationId_externalThreadId: {
          organizationId,
          integrationId,
          externalThreadId,
        },
      },
    });
  }

  async findThreadById(
    organizationId: string,
    threadId: string,
    transaction?: Prisma.TransactionClient
  ) {
    const db = transaction ?? this.prisma;
    const thread = await db.audienceCommentThread.findFirst({
      where: { organizationId, id: threadId },
      include: {
        messages: {
          where: { organizationId },
          orderBy: [{ publishedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        },
        drafts: {
          where: { organizationId },
          orderBy: { createdAt: 'desc' },
        },
        deliveries: {
          where: { organizationId },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!thread || isYouTubeDataRestricted(thread.platform)) return thread;
    // A legacy platform label must never override the connected channel's restrictions.
    const channel = await db.integration.findFirst({
      where: { organizationId, id: thread.integrationId },
      select: { providerIdentifier: true },
    });
    if (isYouTubeDataRestricted(channel?.providerIdentifier)) thread.platform = 'youtube';
    return thread;
  }

  async upsertThread(params: {
    organizationId: string;
    integrationId: string;
    platform: string;
    trackedPostId?: string | null;
    postId?: string | null;
    campaignId?: string | null;
    contentPieceId?: string | null;
    externalPostId: string;
    externalThreadId: string;
    externalPostUrl?: string | null;
    externalThreadUrl?: string | null;
    postTitle?: string | null;
    postCaptionExcerpt?: string | null;
    postThumbnailUrl?: string | null;
    postFormat?: string | null;
    postPublishedAt?: Date | null;
    status?: CommentThreadStatus;
    priority?: CommentPriority;
    unread?: boolean;
    unanswered?: boolean;
    isHistoricalBackfill?: boolean;
    externalAuthorId?: string | null;
    externalAuthorHandle?: string | null;
    externalAuthorName?: string | null;
    externalAuthorAvatarUrl?: string | null;
    latestCommentText?: string | null;
    latestCommentAt: Date;
    latestCommentHash?: string | null;
    preserveLatest?: boolean;
    lastSyncedAt?: Date;
  }) {
    return this.channelWrite(params.organizationId, params.integrationId, (tx, youtube) => tx.audienceCommentThread.upsert({
      where: {
        organizationId_integrationId_externalThreadId: {
          organizationId: params.organizationId,
          integrationId: params.integrationId,
          externalThreadId: params.externalThreadId,
        },
      },
      create: {
        organizationId: params.organizationId,
        integrationId: params.integrationId,
        platform: params.platform,
        trackedPostId: params.trackedPostId ?? null,
        postId: params.postId ?? null,
        campaignId: params.campaignId ?? null,
        contentPieceId: params.contentPieceId ?? null,
        externalPostId: params.externalPostId,
        externalThreadId: params.externalThreadId,
        externalPostUrl: params.externalPostUrl ?? null,
        externalThreadUrl: params.externalThreadUrl ?? null,
        postTitle: params.postTitle ?? null,
        postCaptionExcerpt: params.postCaptionExcerpt ?? null,
        postThumbnailUrl: params.postThumbnailUrl ?? null,
        postFormat: params.postFormat ?? null,
        postPublishedAt: params.postPublishedAt ?? null,
        status: params.status ?? 'NEW',
        priority: params.priority ?? 'NORMAL',
        unread: params.unread ?? true,
        unanswered: params.unanswered ?? true,
        isHistoricalBackfill: params.isHistoricalBackfill ?? false,
        externalAuthorId: params.externalAuthorId ?? null,
        externalAuthorHandle: params.externalAuthorHandle ?? null,
        externalAuthorName: params.externalAuthorName ?? null,
        externalAuthorAvatarUrl: params.externalAuthorAvatarUrl ?? null,
        latestCommentText: params.latestCommentText ?? null,
        latestCommentAt: params.latestCommentAt,
        latestCommentHash: params.latestCommentHash ?? null,
        lastSyncedAt: params.lastSyncedAt ?? new Date(),
        ...(youtube ? { retentionExpiresAt: youtubeAudienceExpiry(params.lastSyncedAt ?? new Date()) } : {}),
      },
      update: {
        ...(params.trackedPostId !== undefined
          ? { trackedPostId: params.trackedPostId }
          : {}),
        ...(params.postId !== undefined ? { postId: params.postId } : {}),
        ...(params.campaignId !== undefined
          ? { campaignId: params.campaignId }
          : {}),
        ...(params.contentPieceId !== undefined
          ? { contentPieceId: params.contentPieceId }
          : {}),
        ...(params.externalPostUrl !== undefined
          ? { externalPostUrl: params.externalPostUrl }
          : {}),
        ...(params.postTitle !== undefined
          ? { postTitle: params.postTitle }
          : {}),
        ...(params.postCaptionExcerpt !== undefined
          ? { postCaptionExcerpt: params.postCaptionExcerpt }
          : {}),
        ...(params.postThumbnailUrl !== undefined
          ? { postThumbnailUrl: params.postThumbnailUrl }
          : {}),
        ...(params.postFormat !== undefined
          ? { postFormat: params.postFormat }
          : {}),
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(params.unread !== undefined ? { unread: params.unread } : {}),
        ...(params.unanswered !== undefined
          ? { unanswered: params.unanswered }
          : {}),
        ...(params.preserveLatest
          ? {}
          : {
              externalThreadUrl: params.externalThreadUrl,
              externalAuthorName: params.externalAuthorName,
              externalAuthorId: params.externalAuthorId,
              externalAuthorAvatarUrl: params.externalAuthorAvatarUrl,
              externalAuthorHandle: params.externalAuthorHandle,
              latestCommentText: params.latestCommentText,
              latestCommentHash: params.latestCommentHash,
              latestCommentAt: params.latestCommentAt,
              isHistoricalBackfill: params.isHistoricalBackfill,
            }),
        lastSyncedAt: params.lastSyncedAt ?? new Date(),
        ...(youtube ? { retentionExpiresAt: youtubeAudienceExpiry(params.lastSyncedAt ?? new Date()) } : {}),
      },
    }), params.platform);
  }

  async updateThread(
    organizationId: string,
    threadId: string,
    data: Prisma.AudienceCommentThreadUpdateManyMutationInput,
    expectedStatus?: CommentThreadStatus
  ) {
    const row = await this.prisma.audienceCommentThread.findFirst({
      where: { organizationId, id: threadId },
      select: { integrationId: true },
    });
    return this.channelWrite(organizationId, row?.integrationId, async (tx) => {
      return tx.audienceCommentThread.updateMany({
        where: {
          organizationId,
          id: threadId,
          ...(expectedStatus ? { status: expectedStatus } : {}),
        },
        data,
      });
    });
  }

  private archiveCriteria(
    integrationId: string | undefined, before: Date
  ): Prisma.AudienceCommentThreadWhereInput {
    if (!integrationId || !Number.isFinite(before.getTime()) || before.getTime() > Date.now()) {
      throw new BadRequestException('Выберите канал и дату не позднее сегодняшней.');
    }
    return {
      status: 'NEW', unanswered: true,
      deletedRemoteAt: null, latestCommentAt: { lt: before }, latestCommentHash: { not: null },
      isPotentialLead: false, priority: { in: ['LOW', 'NORMAL'] },
      drafts: { none: {} }, deliveries: { none: {} },
    };
  }

  async archiveThreads(organizationId: string, userId: string, input: ArchiveThreadsDto) {
    const { integrationId, threads } = input;
    const criteria = this.archiveCriteria(integrationId, new Date(input.before));
    if (!threads.length || threads.length > 100 || new Set(threads.map(t => t.id)).size !== threads.length) {
      throw new BadRequestException('Выберите от 1 до 100 разных обсуждений.');
    }
    // Both the preview and the commit must still refer to the same viewer messages.
    return withYouTubeWriteFence(this.prisma, organizationId, integrationId, async tx => {
      const { count } = await tx.audienceCommentThread.updateMany({
        where: {
          ...criteria,
          organizationId,
          integrationId,
          OR: threads.map(t => ({
            id: t.id, latestCommentAt: new Date(t.latestCommentAt), latestCommentHash: t.latestCommentHash,
          })),
        },
        data: { status: 'SKIPPED', unread: false },
      });
      if (count !== threads.length) throw new ConflictException('Список обсуждений изменился.');
      await tx.audienceCommentAuditLog.createMany({
        data: threads.map(t => ({
          organizationId, integrationId, threadId: t.id, actorType: 'USER' as const,
          actorUserId: userId, action: 'THREAD_SKIPPED', detailsJson: { reason: 'INACTIVE' },
        })),
      });
      return { count };
    });
  }

  async restoreThread(organizationId: string, userId: string, integrationId: string, id: string) {
    return withYouTubeWriteFence(this.prisma, organizationId, integrationId, async tx => {
      const { count } = await tx.audienceCommentThread.updateMany({
        where: { organizationId, integrationId, id, status: 'SKIPPED', unanswered: true, deletedRemoteAt: null },
        data: { status: 'NEW' },
      });
      if (!count) throw new ConflictException('Обсуждение изменилось.');
      await tx.audienceCommentAuditLog.create({
        data: { organizationId, integrationId, threadId: id, actorType: 'USER', actorUserId: userId, action: 'THREAD_RESTORED' },
      });
      return { count };
    });
  }

  async listThreads(organizationId: string, filter: ListThreadsFilter) {
    const excludeRestricted = isYouTubeDataRestricted('youtube') && (
      filter.excludeRestricted || filter.isPotentialLead === true ||
      !!filter.category
    );
    const reviewFilter = !excludeRestricted && isYouTubeDataRestricted('youtube') && filter.status === 'WAITING_APPROVAL'
      ? await this.reviewableThreads(organizationId, filter.integrationId) : null;
    const where: Prisma.AudienceCommentThreadWhereInput = {
      organizationId,
      ...(filter.platform ? { platform: filter.platform } : {}),
      ...(excludeRestricted ? { AND: [await this.unrestrictedThreads(organizationId, filter.integrationId)] } : {}),
      ...(reviewFilter ? { AND: [reviewFilter] } : {}),
      ...(filter.integrationId ? { integrationId: filter.integrationId } : {}),
      ...(filter.externalPostId
        ? { externalPostId: filter.externalPostId }
        : {}),
      ...(filter.trackedPostId ? { trackedPostId: filter.trackedPostId } : {}),
      ...(filter.campaignId ? { campaignId: filter.campaignId } : {}),
      ...(filter.status
        ? { status: filter.status }
        : filter.unanswered === true
        ? { status: { not: 'SKIPPED' } }
        : filter.unanswered === false
        ? { status: { in: ['ANSWERED', 'EXTERNALLY_ANSWERED'] } }
        : {}),
      ...(filter.category ? { category: filter.category } : {}),
      ...(filter.priority ? { priority: filter.priority } : {}),
      ...(filter.unread !== undefined ? { unread: filter.unread } : {}),
      ...(filter.unanswered !== undefined
        ? { unanswered: filter.unanswered }
        : {}),
      ...(filter.isPotentialLead !== undefined
        ? { isPotentialLead: filter.isPotentialLead }
        : {}),
      ...(filter.dateFrom || filter.dateTo
        ? {
            latestCommentAt: {
              ...(filter.dateFrom ? { gte: filter.dateFrom } : {}),
              ...(filter.dateTo ? { lte: filter.dateTo } : {}),
            },
          }
        : {}),
      ...(filter.search?.trim()
        ? {
            OR: [
              {
                latestCommentText: {
                  contains: filter.search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                externalAuthorName: {
                  contains: filter.search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                externalAuthorHandle: {
                  contains: filter.search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                postTitle: {
                  contains: filter.search.trim(),
                  mode: 'insensitive',
                },
              },
            ],
          }
        : {}),
    };

    if (filter.archiveBefore) {
      Object.assign(where, this.archiveCriteria(filter.integrationId, filter.archiveBefore));
    }

    const orderBy: Prisma.AudienceCommentThreadOrderByWithRelationInput[] =
      filter.sort === 'oldest'
        ? [{ latestCommentAt: 'asc' }]
        : filter.sort === 'priority'
        ? [{ priority: 'desc' }, { latestCommentAt: 'desc' }]
        : filter.sort === 'unanswered'
        ? [{ unanswered: 'desc' }, { latestCommentAt: 'desc' }]
        : [{ latestCommentAt: 'desc' }];
    orderBy.push({ id: 'asc' });

    const limit = Math.max(1, Math.min(100, filter.limit ?? 30));
    const offset = Math.max(0, filter.offset ?? 0);

    const [items, total] = await Promise.all([
      this.prisma.audienceCommentThread.findMany({
        where,
        orderBy,
        take: limit,
        skip: offset,
        include: {
          drafts: {
            where: { organizationId },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          deliveries: {
            where: { organizationId },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      }),
      this.prisma.audienceCommentThread.count({ where }),
    ]);

    return { items, total, limit, offset };
  }

  async getInboxSummary(organizationId: string, filter: { excludeRestricted?: boolean; integrationId?: string } = {}) {
    const excludeYouTube = isYouTubeDataRestricted('youtube');
    const allThreads = { organizationId, ...(filter.integrationId ? { integrationId: filter.integrationId } : {}) };
    const derivedWhere: Prisma.AudienceCommentThreadWhereInput = excludeYouTube
      ? { organizationId, ...(await this.unrestrictedThreads(organizationId, filter.integrationId)) }
      : allThreads;
    const where = filter.excludeRestricted ? derivedWhere : allThreads;
    const reviewWhere: Prisma.AudienceCommentThreadWhereInput = excludeYouTube && !filter.excludeRestricted
      ? { ...where, AND: [await this.reviewableThreads(organizationId, filter.integrationId)] }
      : where;
    const [
      total,
      unread,
      unanswered,
      waitingApproval,
      escalated,
      leads,
      errors,
      skipped,
      answered,
    ] = await Promise.all([
      this.prisma.audienceCommentThread.count({ where }),
      this.prisma.audienceCommentThread.count({
        where: { ...where, unread: true },
      }),
      this.prisma.audienceCommentThread.count({
        where: { ...where, unanswered: true, status: { not: 'SKIPPED' } },
      }),
      this.prisma.audienceCommentThread.count({
        where: { ...reviewWhere, status: 'WAITING_APPROVAL' },
      }),
      this.prisma.audienceCommentThread.count({
        where: { ...where, status: 'ESCALATED' },
      }),
      this.prisma.audienceCommentThread.count({
        where: { ...derivedWhere, isPotentialLead: true },
      }),
      this.prisma.audienceCommentThread.count({
        where: { ...where, status: 'ERROR' },
      }),
      this.prisma.audienceCommentThread.count({
        where: { ...where, status: 'SKIPPED' },
      }),
      this.prisma.audienceCommentThread.count({
        where: {
          ...where,
          status: { in: ['ANSWERED', 'EXTERNALLY_ANSWERED'] },
        },
      }),
    ]);

    return {
      total,
      unread,
      unanswered,
      waitingApproval,
      escalated,
      leads,
      errors,
      skipped,
      answered,
    };
  }

  async findMessageByExternalId(
    organizationId: string,
    integrationId: string,
    externalCommentId: string
  ) {
    return this.prisma.audienceCommentMessage.findUnique({
      where: {
        organizationId_integrationId_externalCommentId: {
          organizationId,
          integrationId,
          externalCommentId,
        },
      },
    });
  }

  async upsertMessage(params: {
    organizationId: string;
    threadId: string;
    integrationId: string;
    platform: string;
    externalCommentId: string;
    parentExternalCommentId?: string | null;
    direction: CommentMessageDirection;
    authorExternalId?: string | null;
    authorHandle?: string | null;
    authorName?: string | null;
    authorAvatarUrl?: string | null;
    isChannelOwner?: boolean;
    isBotOrAutomatedAccount?: boolean;
    bodyText: string;
    bodyHash: string;
    language?: string | null;
    remoteState?: CommentRemoteState;
    likeCount?: number | null;
    replyCount?: number | null;
    externalUrl?: string | null;
    attachmentsJson?: Prisma.InputJsonValue;
    rawMetadataJson?: Prisma.InputJsonValue;
    publishedAt: Date;
    editedAt?: Date | null;
    deletedAt?: Date | null;
  }) {
    return this.channelWrite(params.organizationId, params.integrationId, (tx) => tx.audienceCommentMessage.upsert({
      where: {
        organizationId_integrationId_externalCommentId: {
          organizationId: params.organizationId,
          integrationId: params.integrationId,
          externalCommentId: params.externalCommentId,
        },
      },
      create: {
        organizationId: params.organizationId,
        threadId: params.threadId,
        integrationId: params.integrationId,
        platform: params.platform,
        externalCommentId: params.externalCommentId,
        parentExternalCommentId: params.parentExternalCommentId ?? null,
        direction: params.direction,
        authorExternalId: params.authorExternalId ?? null,
        authorHandle: params.authorHandle ?? null,
        authorName: params.authorName ?? null,
        authorAvatarUrl: params.authorAvatarUrl ?? null,
        isChannelOwner: params.isChannelOwner ?? false,
        isBotOrAutomatedAccount: params.isBotOrAutomatedAccount ?? false,
        bodyText: params.bodyText,
        bodyHash: params.bodyHash,
        language: params.language ?? null,
        remoteState: params.remoteState ?? 'VISIBLE',
        likeCount: params.likeCount ?? null,
        replyCount: params.replyCount ?? null,
        externalUrl: params.externalUrl ?? null,
        attachmentsJson: params.attachmentsJson,
        rawMetadataJson: params.rawMetadataJson,
        publishedAt: params.publishedAt,
        editedAt: params.editedAt ?? null,
        deletedAt: params.deletedAt ?? null,
      },
      update: {
        ...(params.platform === 'bluesky' ? { threadId: params.threadId } : {}),
        bodyText: params.bodyText,
        bodyHash: params.bodyHash,
        ...(params.remoteState !== undefined
          ? { remoteState: params.remoteState }
          : {}),
        ...(params.likeCount !== undefined
          ? { likeCount: params.likeCount }
          : {}),
        ...(params.replyCount !== undefined
          ? { replyCount: params.replyCount }
          : {}),
        ...(params.editedAt !== undefined ? { editedAt: params.editedAt } : {}),
        ...(params.deletedAt !== undefined
          ? { deletedAt: params.deletedAt }
          : {}),
        ...(params.authorName !== undefined
          ? { authorName: params.authorName }
          : {}),
        ...(params.authorAvatarUrl !== undefined
          ? { authorAvatarUrl: params.authorAvatarUrl }
          : {}),
      },
    }), params.platform);
  }

  // ---------------------------------------------------------------------------
  // Drafts
  // ---------------------------------------------------------------------------

  async findDraftById(organizationId: string, draftId: string) {
    return this.prisma.audienceCommentDraft.findFirst({
      where: { organizationId, id: draftId },
    });
  }

  async findActiveDraftsForThread(organizationId: string, threadId: string) {
    return this.prisma.audienceCommentDraft.findMany({
      where: {
        organizationId,
        threadId,
        status: { in: ['PROPOSED', 'EDITED', 'APPROVED'] },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findDueAutoDrafts(organizationId: string, now: Date, limit = 25) {
    return this.prisma.audienceCommentDraft.findMany({
      where: {
        organizationId,
        source: 'AI_AUTO',
        status: 'APPROVED',
        scheduledSendAt: { lte: now },
      },
      orderBy: { scheduledSendAt: 'asc' },
      include: {
        thread: { select: { trackedPostId: true, latestCommentAt: true, platform: true } },
      },
      take: limit,
    });
  }

  async createDraft(params: {
    organizationId: string;
    threadId: string;
    integrationId: string;
    targetExternalCommentId: string;
    targetCommentHash: string;
    source: CommentDraftSource;
    status: CommentDraftStatus;
    suggestedText: string;
    currentText: string;
    approvedText?: string | null;
    approvedDigest?: string | null;
    language?: string | null;
    triageCategory?: string | null;
    confidence?: number | null;
    rationale?: string | null;
    sourcesUsedJson?: Prisma.InputJsonValue;
    warningsJson?: Prisma.InputJsonValue;
    modelProvider?: string | null;
    modelId?: string | null;
    promptTokens?: number | null;
    completionTokens?: number | null;
    estimatedCostUsd?: number | null;
    scheduledSendAt?: Date | null;
    approvedByUserId?: string | null;
    approvedVia?: CommentActionSource | null;
    approvedAt?: Date | null;
  }) {
    return this.channelWrite(params.organizationId, params.integrationId, async (tx, youtube) => {
      if (youtube) await this.assertThread(tx, params.organizationId, params.integrationId, params.threadId);
      return tx.audienceCommentDraft.create({
        data: {
          organizationId: params.organizationId,
          threadId: params.threadId,
          integrationId: params.integrationId,
          targetExternalCommentId: params.targetExternalCommentId,
          targetCommentHash: params.targetCommentHash,
          revision: 1,
          source: params.source,
          status: params.status,
          suggestedText: params.suggestedText,
          currentText: params.currentText,
          approvedText: params.approvedText ?? null,
          approvedDigest: params.approvedDigest ?? null,
          language: params.language ?? null,
          triageCategory: params.triageCategory ?? null,
          confidence: params.confidence ?? null,
          rationale: params.rationale ?? null,
          sourcesUsedJson: params.sourcesUsedJson,
          warningsJson: params.warningsJson,
          modelProvider: params.modelProvider ?? null,
          modelId: params.modelId ?? null,
          promptTokens: params.promptTokens ?? null,
          completionTokens: params.completionTokens ?? null,
          estimatedCostUsd: params.estimatedCostUsd ?? null,
          scheduledSendAt: params.scheduledSendAt ?? null,
          approvedByUserId: params.approvedByUserId ?? null,
          approvedVia: params.approvedVia ?? null,
          approvedAt: params.approvedAt ?? null,
        },
      });
    });
  }

  async updateDraft(
    organizationId: string,
    draftId: string,
    data: Prisma.AudienceCommentDraftUpdateManyMutationInput,
    expected?: {
      revision: number;
      status: string;
      approvedVia?: string | null;
      scheduledSendAt?: Date | null;
    }
  ) {
    const row = await this.prisma.audienceCommentDraft.findFirst({
      where: { organizationId, id: draftId },
      select: { integrationId: true },
    });
    return this.channelWrite(organizationId, row?.integrationId, async (tx) => {
      return tx.audienceCommentDraft.updateMany({
        where: { organizationId, id: draftId, ...expected },
        data,
      });
    });
  }

  async invalidatePendingDrafts(
    organizationId: string,
    threadId: string,
    reason: string
  ) {
    const row = await this.prisma.audienceCommentThread.findFirst({
      where: { organizationId, id: threadId },
      select: { integrationId: true },
    });
    return this.channelWrite(organizationId, row?.integrationId, async (tx) => {
      return tx.audienceCommentDraft.updateMany({
        where: {
          organizationId,
          threadId,
          status: { in: ['PROPOSED', 'EDITED', 'APPROVED'] },
        },
        data: {
          status: 'INVALIDATED_STALE',
          invalidatedReason: reason,
          scheduledSendAt: null,
        },
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Deliveries (atomic idempotent claims)
  // ---------------------------------------------------------------------------

  async findDeliveryById(organizationId: string, deliveryId: string) {
    return this.prisma.audienceCommentDelivery.findFirst({
      where: { organizationId, id: deliveryId },
    });
  }

  async findDeliveryByDraftAction(
    organizationId: string,
    draftId: string,
    actionType = 'REPLY'
  ) {
    return this.prisma.audienceCommentDelivery.findUnique({
      where: {
        organizationId_draftId_actionType: {
          organizationId,
          draftId,
          actionType,
        },
      },
    });
  }

  async findDeliveryByIdempotencyKey(organizationId: string, key: string) {
    return this.prisma.audienceCommentDelivery.findUnique({
      where: {
        organizationId_idempotencyKey: { organizationId, idempotencyKey: key },
      },
    });
  }

  async claimDelivery(params: {
    organizationId: string;
    threadId: string;
    draftId: string;
    integrationId: string;
    platform: string;
    idempotencyKey: string;
    actionType?: string;
    sentText: string;
    sentDigest: string;
    draftRevision: number;
    initiatedVia: CommentActionSource;
    initiatedByUserId?: string | null;
    policyRevision?: number | null;
  }) {
    const { organizationId, draftId, threadId, idempotencyKey } = params;
    const actionType = params.actionType ?? 'REPLY';
    // Both the conversation and the existing claims are read in this transaction.
    // PostgreSQL serializable isolation rejects competing claims even when the
    // two drafts and their caller-supplied idempotency keys are different.
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (transaction) => {
          if (params.platform === 'youtube') {
            await assertYouTubeWriteFence(transaction, organizationId, params.integrationId);
          }
          const existing = await transaction.audienceCommentDelivery.findUnique({
            where: {
              organizationId_draftId_actionType: { organizationId, draftId, actionType },
            },
          });
          if (existing) return { outcome: 'duplicate', delivery: existing } as const;

          const thread = await this.findThreadById(
            organizationId,
            threadId,
            transaction
          );
          const draft = thread?.drafts.find((row) => row.id === draftId);
          if (!thread || !draft) return { outcome: 'draft_changed' } as const;

          const sameKey = await transaction.audienceCommentDelivery.findUnique({
            where: {
              organizationId_idempotencyKey: { organizationId, idempotencyKey },
            },
          });
          if (sameKey) {
            const previousDraft = thread.drafts.find((row) => row.id === sameKey.draftId);
            if (
              previousDraft?.source === 'MANUAL_OWNER' &&
              draft.source === 'MANUAL_OWNER' &&
              sameKey.threadId === threadId &&
              sameKey.sentText === params.sentText &&
              previousDraft.targetExternalCommentId === draft.targetExternalCommentId &&
              previousDraft.targetCommentHash === draft.targetCommentHash
            ) {
              return { outcome: 'duplicate', delivery: sameKey } as const;
            }
            return { outcome: 'key_conflict' } as const;
          }

          if (
            draft.revision !== params.draftRevision ||
            draft.status !== 'APPROVED' ||
            draft.approvedDigest !== params.sentDigest ||
            (params.initiatedVia === 'AUTO_WORKER' &&
              (draft.approvedVia !== 'AUTO_WORKER' || !draft.scheduledSendAt))
          ) {
            return { outcome: 'draft_changed' } as const;
          }
          const latest = [...thread.messages].reverse().find(
            (message) => message.direction === 'INBOUND_VIEWER' && message.remoteState !== 'DELETED'
          );
          if (
            !latest ||
            // Legacy Bluesky root buckets mix several independent conversations.
            // Block delivery even before their first sync with the new grouping.
            (thread.platform === 'bluesky' &&
              (thread.externalThreadId === thread.externalPostId ||
                thread.externalThreadId === (latest.rawMetadataJson as { rootUri?: string } | null)?.rootUri)) ||
            thread.deletedRemoteAt ||
            latest.externalCommentId !== draft.targetExternalCommentId ||
            latest.bodyHash !== draft.targetCommentHash ||
            (thread.latestCommentHash && thread.latestCommentHash !== latest.bodyHash) ||
            thread.latestCommentAt > latest.publishedAt
          ) {
            return { outcome: 'target_changed' } as const;
          }
          if (thread.deliveries.some((delivery) =>
            !['SENT', 'RECONCILED_SENT', 'FAILED', 'RECONCILED_ABSENT'].includes(delivery.status)
          )) {
            return { outcome: 'pending' } as const;
          }
          const sameTarget = new Set(
            thread.drafts
              .filter((row) => row.targetExternalCommentId === draft.targetExternalCommentId)
              .map((row) => row.id)
          );
          if (
            !thread.unanswered ||
            thread.deliveries.some((delivery) =>
              ['SENT', 'RECONCILED_SENT'].includes(delivery.status) && sameTarget.has(delivery.draftId)
            )
          ) {
            return { outcome: 'answered' } as const;
          }

          const locked = await transaction.audienceCommentDraft.updateMany({
            where: {
              organizationId,
              id: draftId,
              revision: params.draftRevision,
              status: 'APPROVED',
              approvedDigest: params.sentDigest,
            },
            data: { status: 'SENDING' },
          });
          if (!locked.count) return { outcome: 'draft_changed' } as const;

          const delivery = await transaction.audienceCommentDelivery.create({
            data: {
              organizationId,
              threadId,
              draftId,
              integrationId: params.integrationId,
              platform: params.platform,
              idempotencyKey,
              actionType,
              sentText: params.sentText,
              sentDigest: params.sentDigest,
              status: 'CLAIMED',
              initiatedVia: params.initiatedVia,
              initiatedByUserId: params.initiatedByUserId ?? null,
              policyRevision: params.policyRevision ?? null,
            },
          });
          return {
            outcome: 'claimed',
            delivery,
            latestCommentAt: thread.latestCommentAt,
            latestCommentHash: thread.latestCommentHash,
          } as const;
        }, { isolationLevel: 'Serializable' });
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (attempt === 2 || !['P2034', 'P2002'].includes(code ?? '')) throw error;
      }
    }
  }

  async recordAnsweredThread(
    organizationId: string,
    threadId: string,
    target: { latestCommentAt: Date; latestCommentHash: string | null },
    counters: {
      ownerReplyCount?: { increment: number };
      autoReplyCount?: { increment: number };
    } = {}
  ) {
    const row = await this.prisma.audienceCommentThread.findFirst({
      where: { organizationId, id: threadId },
      select: { integrationId: true },
    });
    return this.channelWrite(organizationId, row?.integrationId, async (tx) => {
      // A newer viewer reply may arrive while the provider request is in flight.
      // Keep that comment open, while recording the successful older reply.
      const updated = await tx.audienceCommentThread.updateMany({
        where: { organizationId, id: threadId, ...target, deletedRemoteAt: null },
        data: { status: 'ANSWERED', unanswered: false, unread: false, ...counters },
      });
      if (!updated.count && Object.keys(counters).length) {
        await tx.audienceCommentThread.updateMany({
          where: { organizationId, id: threadId },
          data: counters,
        });
      }
    });
  }

  async updateDelivery(
    organizationId: string,
    deliveryId: string,
    data: {
      status?: CommentDeliveryStatus;
      externalReplyId?: string | null;
      externalReplyUrl?: string | null;
      providerErrorCode?: string | null;
      providerErrorMessage?: string | null;
      completedAt?: Date | null;
      reconciledAt?: Date | null;
      attemptCount?: number;
    }
  ) {
    const row = await this.prisma.audienceCommentDelivery.findFirst({
      where: { organizationId, id: deliveryId },
      select: { integrationId: true },
    });
    return this.channelWrite(organizationId, row?.integrationId, async (tx) => {
      return tx.audienceCommentDelivery.updateMany({
        where: { organizationId, id: deliveryId },
        data,
      });
    });
  }

  async countRecentAutoDeliveries(
    organizationId: string,
    integrationId: string,
    since: Date
  ) {
    return this.prisma.audienceCommentDelivery.count({
      where: {
        organizationId,
        integrationId,
        initiatedVia: 'AUTO_WORKER',
        status: { in: ['CLAIMED', 'SENT', 'UNCERTAIN', 'RECONCILED_SENT'] },
        createdAt: { gte: since },
      },
    });
  }

  async sumEstimatedAiSpend(organizationId: string, since: Date) {
    const [legacyEstimates, usageEvents] = await Promise.all([
      this.prisma.audienceCommentDraft.aggregate({
        where: {
          organizationId,
          createdAt: { gte: since },
          estimatedCostUsd: { not: null },
        },
        _sum: { estimatedCostUsd: true },
      }),
      this.prisma.audienceCommentAuditLog.findMany({
        where: {
          organizationId,
          createdAt: { gte: since },
          action: 'AI_GENERATION_USAGE',
        },
        select: { detailsJson: true },
      }),
    ]);
    let spent = Number(legacyEstimates._sum.estimatedCostUsd ?? 0);
    let unknownCost = false;
    for (const event of usageEvents) {
      const details = event.detailsJson as {
        costUsd?: number | null;
        unknownCost?: boolean;
      } | null;
      if (
        typeof details?.costUsd === 'number' &&
        Number.isFinite(details.costUsd)
      ) {
        spent += details.costUsd;
      }
      if (details?.unknownCost === true) unknownCost = true;
    }
    return { spent, unknownCost };
  }

  // ---------------------------------------------------------------------------
  // Feedback & Learning
  // ---------------------------------------------------------------------------

  async createFeedbackEvent(params: {
    organizationId: string;
    integrationId: string;
    threadId: string;
    draftId?: string | null;
    eventType: string;
    suggestedText?: string | null;
    finalText?: string | null;
    editDiffSummary?: string | null;
    editShare?: number | null;
    reason?: string | null;
    appliedToLearning?: boolean;
    learningRuleJson?: Prisma.InputJsonValue;
    actorUserId?: string | null;
  }) {
    return this.channelWrite(params.organizationId, params.integrationId, async (tx, youtube) => {
      if (youtube && params.threadId !== 'manual-rule') {
        // Explicit learning rules can refer to an existing feedback event rather than a thread.
        const ruleSource = params.appliedToLearning && await tx.audienceCommentFeedbackEvent.findFirst({
          where: { id: params.threadId, organizationId: params.organizationId, integrationId: params.integrationId },
          select: { id: true },
        });
        if (!ruleSource) await this.assertThread(tx, params.organizationId, params.integrationId, params.threadId, params.draftId);
      }
      return tx.audienceCommentFeedbackEvent.create({
        data: {
          organizationId: params.organizationId,
          integrationId: params.integrationId,
          threadId: params.threadId,
          draftId: params.draftId ?? null,
          eventType: params.eventType,
          suggestedText: params.suggestedText ?? null,
          finalText: params.finalText ?? null,
          editDiffSummary: params.editDiffSummary ?? null,
          editShare: params.editShare ?? null,
          reason: params.reason ?? null,
          appliedToLearning: params.appliedToLearning ?? false,
          learningRuleJson: params.learningRuleJson,
          actorUserId: params.actorUserId ?? null,
        },
      });
    });
  }

  async listFeedbackEvents(
    organizationId: string,
    params: { integrationId?: string; limit?: number; excludeRestricted?: boolean } = {}
  ) {
    const channels = params.excludeRestricted && isYouTubeDataRestricted('youtube')
      ? await this.unrestrictedChannelIds(organizationId, params.integrationId)
      : null;
    return this.prisma.audienceCommentFeedbackEvent.findMany({
      where: {
        organizationId,
        ...(channels ? { integrationId: { in: channels } } : params.integrationId
          ? { integrationId: params.integrationId }
          : {}),
        revertedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      take: Math.max(1, Math.min(200, params.limit ?? 50)),
    });
  }

  async revertFeedbackEvent(organizationId: string, eventId: string) {
    const row = await this.prisma.audienceCommentFeedbackEvent.findFirst({
      where: { organizationId, id: eventId },
      select: { integrationId: true },
    });
    return this.channelWrite(organizationId, row?.integrationId, async (tx) => {
      return tx.audienceCommentFeedbackEvent.updateMany({
        where: { organizationId, id: eventId },
        data: {
          appliedToLearning: false,
          revertedAt: new Date(),
        },
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Audit Logs
  // ---------------------------------------------------------------------------

  async writeAuditLog(params: {
    organizationId: string;
    integrationId?: string | null;
    threadId?: string | null;
    draftId?: string | null;
    deliveryId?: string | null;
    action: string;
    actorType:
      | 'USER'
      | 'MCP_AGENT'
      | 'TELEGRAM_USER'
      | 'AUTO_WORKER'
      | 'SYSTEM';
    actorUserId?: string | null;
    detailsJson?: Prisma.InputJsonValue;
  }) {
    return this.channelWrite(params.organizationId, params.integrationId, async (tx, youtube) => {
      if (youtube && params.integrationId && params.threadId) {
        await this.assertThread(tx, params.organizationId, params.integrationId, params.threadId, params.draftId);
      }
      return tx.audienceCommentAuditLog.create({
        data: {
          organizationId: params.organizationId,
          integrationId: params.integrationId ?? null,
          threadId: params.threadId ?? null,
          draftId: params.draftId ?? null,
          deliveryId: params.deliveryId ?? null,
          action: params.action,
          actorType: params.actorType,
          actorUserId: params.actorUserId ?? null,
          detailsJson: params.detailsJson,
        },
      });
    });
  }

  async listAuditLogs(
    organizationId: string,
    params: {
      threadId?: string;
      integrationId?: string;
      limit?: number;
      offset?: number;
    } = {}
  ) {
    return this.prisma.audienceCommentAuditLog.findMany({
      where: {
        organizationId,
        ...(params.threadId ? { threadId: params.threadId } : {}),
        ...(params.integrationId
          ? { integrationId: params.integrationId }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.max(1, Math.min(200, params.limit ?? 50)),
      skip: Math.max(0, params.offset ?? 0),
    });
  }
}
