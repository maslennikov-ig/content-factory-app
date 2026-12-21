import { ConflictException, HttpException, Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { isYouTubeDataRestricted } from '../integrations/youtube-data-policy';
import { youtubeAiRecipient } from '../integrations/youtube-draft-provider';
import { AudienceCommentsRepository } from './audience-comments.repository';
import { AudienceCommentsAccess } from './audience-comments-access';
import { skippedPost, syncDetails, type SkippedPost } from './audience-comments-sync-details';
import {
  AudienceCommentsPolicyService,
  computeAutoReplyDelayDate,
  isWithinOperatingHours,
} from './audience-comments-policy.service';
import { AudienceCommentsContextService } from './audience-comments-context.service';
import {
  AudienceCommentsAiService,
  type CommentModelRunnerPort,
} from './audience-comments-ai.service';
import { AudienceCommentsDeliveryService } from './audience-comments-delivery.service';
import { getCommentCapabilityMatrixEntry, YOUTUBE_COMMENT_RESTRICTION_REASON } from './providers/comment-provider.matrix';
import { CommentProviderRegistry } from './providers/comment-provider.registry';
import {
  CommentProviderError,
  type CommentProviderAdapter,
  type RemoteCommentItem,
  type RemotePostRef,
} from './providers/comment-provider.types';
import {
  computeApprovalDigest,
  computeCommentHash,
  isBotOrAutomatedAuthor,
} from './audience-comments-security';

export interface SyncChannelOptions {
  isBackfill?: boolean;
  limitPosts?: number;
  posts?: RemotePostRef[];
  modelRunner?: CommentModelRunnerPort;
  adapterOverride?: CommentProviderAdapter;
  onDraftReady?: (payload: {
    organizationId: string;
    threadId: string;
    draftId: string;
  }) => Promise<void>;
}

const MAX_COMMENT_PAGES_PER_POST = 10;
const MAX_CHANNEL_PAGES = 3;

type PostSyncContinuation = {
  cursor: string | null;
  headCursor?: string;
  archiveComplete?: boolean;
  historical: boolean;
  touchedThreadIds: string[];
};

function readPostSyncContinuations(value: unknown): Map<string, PostSyncContinuation> {
  const saved = value as { version?: unknown; posts?: unknown } | null;
  const continuations = new Map<string, PostSyncContinuation>();
  if (saved?.version !== 1 || !saved.posts || typeof saved.posts !== 'object') {
    return continuations;
  }
  for (const [postId, entry] of Object.entries(saved.posts)) {
    const state = entry as Partial<PostSyncContinuation> | null;
    if (
      state &&
      (typeof state.cursor === 'string' || state.cursor === null) &&
      typeof state.historical === 'boolean' &&
      Array.isArray(state.touchedThreadIds)
    ) {
      continuations.set(postId, {
        cursor: state.cursor,
        ...(typeof state.headCursor === 'string' && state.headCursor
          ? { headCursor: state.headCursor, archiveComplete: state.archiveComplete === true } : {}),
        historical: state.historical,
        touchedThreadIds: state.touchedThreadIds.filter((id) => typeof id === 'string'),
      });
    }
  }
  return continuations;
}

@Injectable()
export class AudienceCommentsSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: AudienceCommentsRepository,
    private readonly policy: AudienceCommentsPolicyService,
    private readonly context: AudienceCommentsContextService,
    private readonly ai: AudienceCommentsAiService,
    private readonly delivery: AudienceCommentsDeliveryService,
    private readonly registry: CommentProviderRegistry,
    private readonly access: AudienceCommentsAccess,
    @Optional()
    private readonly customAdapterResolver?: (
      provider: string
    ) => CommentProviderAdapter
  ) {}

  private adapterFor(
    provider: string,
    override?: CommentProviderAdapter
  ): CommentProviderAdapter {
    if (override) return override;
    return this.customAdapterResolver
      ? this.customAdapterResolver(provider)
      : this.registry.getAdapter(provider);
  }

  async syncWorkspaceChannels(
    organizationId: string,
    options: SyncChannelOptions = {}
  ) {
    const integrations = await this.prisma.integration.findMany({
      where: { organizationId, deletedAt: null, disabled: false },
    });
    const results = [];
    for (const integration of integrations) {
      results.push(
        await this.syncChannel(organizationId, integration.id, options)
      );
    }
    return { syncedChannels: results.filter(row => row.reason !== 'INTAKE_DISABLED').length, results };
  }

  async syncChannel(
    organizationId: string,
    integrationId: string,
    options: SyncChannelOptions = {}
  ) {
    const integration = await this.prisma.integration.findFirst({
      where: { id: integrationId, organizationId },
    });
    if (!integration) {
      return { integrationId, ok: false, error: 'CHANNEL_NOT_FOUND' };
    }

    const intake = await this.policy.getIntake(organizationId, integrationId, integration.providerIdentifier);
    if (!intake.enabled) {
      return { integrationId, ok: true, skipped: true, reason: 'INTAKE_DISABLED' };
    }
    const capabilities = this.registry.resolveChannelCapabilities(integration);
    if (integration.deletedAt || !capabilities.connected) {
      return {
        integrationId,
        ok: false,
        skipped: true,
        reason: 'CHANNEL_DISCONNECTED',
      };
    }
    const existingSync = await this.repo.findSyncState(
      organizationId,
      integrationId
    );

    if (
      existingSync?.backoffUntil &&
      existingSync.backoffUntil.getTime() > Date.now()
    ) {
      return {
        integrationId,
        platform: integration.providerIdentifier,
        ok: false,
        skipped: true,
        reason: 'RATE_LIMIT_BACKOFF',
        backoffUntil: existingSync.backoffUntil.toISOString(),
      };
    }

    if (!capabilities.matrix.applicable) {
      await this.repo.upsertSyncState({
        organizationId,
        integrationId,
        platform: integration.providerIdentifier,
        lastSyncStatus: 'NOT_APPLICABLE',
        capabilitiesJson: capabilities as any,
      });
      return {
        integrationId,
        platform: integration.providerIdentifier,
        ok: true,
        skipped: true,
        reason: 'not_applicable_channel_type',
      };
    }

    const adapter = this.adapterFor(
      integration.providerIdentifier,
      options.adapterOverride
    );
    const startedAt = new Date();
    await this.repo.upsertSyncState({
      organizationId,
      integrationId,
      platform: integration.providerIdentifier,
      lastSyncStartedAt: startedAt,
      lastSyncStatus: 'SYNCING',
      capabilitiesJson: capabilities as any,
    });

    const auth = {
      organizationId,
      integrationId,
      platform: integration.providerIdentifier,
      internalId: integration.internalId,
      accessToken: integration.token,
      refreshToken: integration.refreshToken,
      profile: integration.profile,
      name: integration.name,
      customInstanceDetails: integration.customInstanceDetails,
      additionalSettings: integration.additionalSettings,
    };
    if (capabilities.matrix.supportsRead && adapter.checkDiscussionAccess) {
      const health = await adapter.checkDiscussionAccess(auth);
      const failed = health.status === 'ERROR';
      await this.repo.upsertSyncState({
        organizationId, integrationId, platform: auth.platform,
        lastSyncStatus: health.status, lastErrorCode: health.code,
        lastErrorMessage: health.message ?? null, backoffUntil: null,
        syncCursorJson: syncDetails(health),
        ...(failed ? { lastSyncFailedAt: new Date() } :
          health.status === 'OK' ? { lastSyncSucceededAt: new Date() } : {}),
      });
      return { integrationId, platform: auth.platform, ok: !failed,
        skipped: health.status === 'NOT_APPLICABLE', errorCode: health.code };
    }

    // Explicit publication requests stay scoped. A channel feed must work
    // even if analytics has never discovered a single publication.
    const feed = capabilities.matrix.supportsRead && !options.posts && options.limitPosts === undefined
      ? adapter.listChannelComments?.bind(adapter) : undefined;
    const tracked = async (ids?: string[]): Promise<RemotePostRef[]> => {
      const rows = await this.prisma.analyticsTrackedPost.findMany({
          where: { organizationId, integrationId, ...(ids ? { externalPostId: { in: ids } } : {}) },
          include: {
            releaseGroup: {
              select: {
                organizationId: true,
                campaignId: true,
                contentPieceId: true,
              },
            },
            snapshots: {
              where: { organizationId, comments: { not: null } },
              orderBy: { observedAt: 'desc' },
              take: 1,
              select: { comments: true },
            },
          },
          orderBy: { publishedAt: 'desc' },
          take: ids?.length ?? options.limitPosts ?? (feed ? 50 : 25),
        });
      return rows.map((p) => ({
        externalPostId: p.externalPostId,
        trackedPostId: p.id,
        postId: p.postId,
        campaignId:
          p.releaseGroup?.organizationId === organizationId
            ? p.releaseGroup.campaignId
            : null,
        contentPieceId:
          p.releaseGroup?.organizationId === organizationId
            ? p.releaseGroup.contentPieceId
            : null,
        commentCount: p.snapshots[0]?.comments ?? undefined,
        title: p.title,
        captionExcerpt: p.excerpt,
        thumbnailUrl: null,
        format: p.format,
        url: p.externalUrl,
        publishedAt: p.publishedAt,
      }));
    };
    const posts = options.posts ?? await tracked();

    // Handle read-unsupported platforms (e.g. TikTok comment_count delta alerts).
    if (!capabilities.matrix.supportsRead) {
      const alertsCreated = await this.detectCommentCountDeltas(
        organizationId,
        integration.id,
        integration.providerIdentifier,
        posts,
        (existingSync?.knownCommentCountByPostJson as Record<
          string,
          number
        > | null) ?? {}
      );
      await this.repo.upsertSyncState({
        organizationId,
        integrationId,
        platform: integration.providerIdentifier,
        lastSyncSucceededAt: new Date(),
        lastSyncStatus: 'MANUAL_ASSIST',
        lastErrorCode: capabilities.readiness,
        lastErrorMessage: capabilities.readinessReasonRu,
        knownCommentCountByPostJson: {
          ...((existingSync?.knownCommentCountByPostJson as Record<
            string,
            number
          > | null) ?? {}),
          ...Object.fromEntries(
            posts
              .filter((p) => typeof p.commentCount === 'number')
              .map((p) => [p.externalPostId, p.commentCount!])
          ),
        },
        capabilitiesJson: capabilities as any,
      });
      return {
        integrationId,
        platform: integration.providerIdentifier,
        ok: true,
        manualAssistOnly: true,
        readiness: capabilities.readiness,
        alertsCreated,
      };
    }

    const saved = existingSync?.syncCursorJson as { channelSince?: unknown } | null;
    const channelSince = typeof saved?.channelSince === 'number' ? saved.channelSince : null;
    const isInitialSync = !existingSync?.backfillCompletedAt || (!!feed && !channelSince);
    const isHistorical = Boolean(options.isBackfill || isInitialSync);
    let ingestedCount = 0;
    let invalidatedDraftsCount = 0;
    let generatedDraftsCount = 0;
    let externallyAnsweredCount = 0;
    let skippedPostsCount = 0;
    let incompletePostsCount = 0;
    const processedThreadIds = new Set<string>();
    const continuations = readPostSyncContinuations(existingSync?.syncCursorJson);
    const sources = feed ? [{ externalPostId: '$channel' }] : posts;
    const selectedPostIds = new Set(sources.map((post) => post.externalPostId));
    for (const postId of continuations.keys()) {
      if (!selectedPostIds.has(postId) && postId !== '$channel') continuations.delete(postId);
    }
    const postIndex = new Map(posts.map(post => [post.externalPostId, post]));
    const inspected = new Set<string>();
    const skipped = new Map<string, SkippedPost>();
    const priorDetails = syncDetails(saved);
    const syncCursor = () => ({
      version: 1, posts: Object.fromEntries(continuations),
      ...(feed || channelSince ? { channelSince: channelSince ?? startedAt.getTime() } : {}),
      ...(continuations.has('$channel') ? { historyPending: true } : {}),
      skippedPosts: [...skipped.values()].slice(0, 100),
    });

    const resolvePosts = async (items: RemoteCommentItem[]) => {
      const ids = [...new Set(items.map(item => item.externalPostId).filter((id): id is string => !!id))];
      const missing = ids.filter(id => !postIndex.has(id));
      if (missing.length) {
        for (const post of await tracked(missing)) postIndex.set(post.externalPostId, post);
      }
      const batch = [...new Set([...postIndex.keys(), ...ids])].filter(id => !inspected.has(id));
      if (!adapter.inspectVideos || !batch.length) return;
      for (const video of await adapter.inspectVideos(auth, batch)) {
        const { externalPostId, availability, title, url, publishedAt } = video;
        const ref = postIndex.get(externalPostId) ?? { externalPostId };
        inspected.add(externalPostId);
        if (availability !== 'available') {
          skipped.set(externalPostId, skippedPost(ref, availability));
        } else {
          postIndex.set(externalPostId, { ...ref, title: ref.title ?? title,
            url: ref.url ?? url, publishedAt: ref.publishedAt ?? publishedAt });
        }
      }
      skippedPostsCount = skipped.size;
    };

    try {
      if (sources.length) {
        const token = await this.access.tokenFor(integration);
        if (!token) {
          throw new CommentProviderError(
            'token_expired', integration.providerIdentifier,
            'Не удалось продлить доступ к каналу. Проверьте подключение.'
          );
        }
        auth.accessToken = token;
      }
      for (const post of sources) {
        const previous = continuations.get(post.externalPostId);
        const postHistorical = isHistorical || previous?.historical === true;
        const postThreadIds = new Set(previous?.touchedThreadIds ?? []);
        let cursor = previous?.cursor ?? null;
        let headCursor = previous?.headCursor ?? null;
        let archiveComplete = previous?.archiveComplete === true;
        const seenCursors = new Set(cursor ? [cursor] : []);
        let complete = false;
        const rememberProgress = () => continuations.set(post.externalPostId, {
          cursor,
          ...(headCursor ? { headCursor, archiveComplete } : {}),
          historical: postHistorical,
          touchedThreadIds: [...postThreadIds],
        });

        try {
          const readPage = async (after: string | null) => {
            const res = feed ? await feed(auth, { limit: 100, cursor: after })
              : await adapter.listComments(auth, post, {
              limit: 50,
              ...(after ? { cursor: after } : {}),
            });
            if (res.unavailableReason && res.unavailableReason !== 'supported') {
              throw new CommentProviderError(
                res.unavailableReason,
                integration.providerIdentifier,
                res.message ?? 'Чтение комментариев недоступно.'
              );
            }
            if (feed) await resolvePosts(res.comments);
            const now = await this.policy.getIntake(organizationId, integrationId, auth.platform);
            if (!now.enabled || now.revision !== intake.revision) {
              throw new CommentProviderError('temporary_failure', auth.platform, 'Настройки приёма изменились.');
            }
            for (const externalId of res.unavailableThreadIds ?? []) {
              const stale = await this.repo.findThreadByExternalId(organizationId, integrationId, externalId);
              if (!stale) continue;
              postThreadIds.delete(stale.id);
              invalidatedDraftsCount += (await this.repo.invalidatePendingDrafts(
                organizationId, stale.id, 'Исходный комментарий больше недоступен.'
              )).count;
              await this.repo.updateThread(organizationId, stale.id, {
                status: 'SKIPPED', unread: false, unanswered: false, deletedRemoteAt: new Date(),
              });
            }
            for (const item of res.comments) {
              const id = item.externalPostId;
              if (feed && (!id || skipped.has(id))) continue;
              // The archive may take several runs. New questions on its
              // refreshed head belong to the live inbox from the first cutoff.
              const historical = (feed
                ? !!options.isBackfill || !channelSince || item.publishedAt.getTime() <= channelSince
                : postHistorical) ||
                (!!intake.activatedAt && item.publishedAt < intake.activatedAt);
              const outcome = await this.ingestRemoteComment(
                organizationId,
                integration.id,
                integration.providerIdentifier,
                feed && id ? postIndex.get(id) ?? { externalPostId: id } : post,
                item,
                { isHistoricalBackfill: historical }
              );
              ingestedCount += 1;
              invalidatedDraftsCount += outcome.invalidatedDrafts;
              if (outcome.externallyAnswered) {
                externallyAnsweredCount += 1;
                postThreadIds.delete(outcome.threadId);
              } else if (outcome.needsProcessing) postThreadIds.add(outcome.threadId);
            }
            return res;
          };

          // A refreshed head may itself require multiple pages of replies.
          // Finish that independent chain without following it into the archive.
          if (feed && (previous?.cursor || headCursor)) {
            const head = await readPage(headCursor);
            if (head.incompleteThreadIds?.length) {
              if (!head.nextCursor || head.nextCursor === headCursor) {
                throw new CommentProviderError('temporary_failure', auth.platform,
                  'Не удалось дочитать ответы в ветке.', { providerErrorCode: 'INVALID_CURSOR' });
              }
              headCursor = head.nextCursor;
            } else {
              headCursor = null;
            }
          }
          complete = archiveComplete;
          const pageLimit = feed ? MAX_CHANNEL_PAGES : MAX_COMMENT_PAGES_PER_POST;
          for (let page = 0; !complete && page < pageLimit; page += 1) {
            rememberProgress();
            const res = await readPage(cursor);
            if (!res.hasMore) {
              complete = true;
              break;
            }
            if (!res.nextCursor || seenCursors.has(res.nextCursor)) {
              // An adapter that cannot advance has not completed this post.
              // Start from the first page next time instead of a stuck cursor.
              cursor = null;
              break;
            }
            cursor = res.nextCursor;
            seenCursors.add(cursor);
          }
          if (complete && headCursor) {
            archiveComplete = true;
            cursor = null;
            complete = false;
          }
          // A resumed cursor omits newer replies on the platform. Refresh the
          // head before triage. Older pages can still be stale, so drafts from
          // a split scan always require a person to approve them.
          if (!feed && complete && previous?.cursor && !postHistorical && postThreadIds.size) {
            await readPage(null);
          }
        } catch (error) {
          if (error instanceof CommentProviderError && error.options?.providerErrorCode === 'INVALID_CURSOR') {
            cursor = null;
            headCursor = null;
            archiveComplete = false;
          }
          if (!feed && error instanceof CommentProviderError && error.options?.providerErrorCode === 'POST_UNAVAILABLE') {
            const reason = error.options.postUnavailableReason;
            if (reason) skipped.set(post.externalPostId, skippedPost(post, reason));
            skippedPostsCount += 1;
            continuations.delete(post.externalPostId);
            continue;
          }
          rememberProgress();
          throw error;
        }

        if (complete) {
          continuations.delete(post.externalPostId);
          // Only complete post scans may trigger drafting. A failure on a
          // later publication cannot strand the already collected fresh threads.
          for (const threadId of postThreadIds) {
            if (processedThreadIds.has(threadId)) continue;
            processedThreadIds.add(threadId);
            const draftOutcome = await this.processIncomingThreadPolicy(
              organizationId,
              threadId,
              previous ? { ...options, requireReview: true } : options
            );
            if (draftOutcome?.draftCreated) generatedDraftsCount += 1;
          }
        } else {
          incompletePostsCount += 1;
          rememberProgress();
        }
      }

      await this.repo.upsertSyncState({
        organizationId,
        integrationId,
        platform: integration.providerIdentifier,
        syncCursorJson: syncCursor(),
        lastSyncStatus: incompletePostsCount || skippedPostsCount ? 'PARTIAL' : 'OK',
        lastErrorCode: incompletePostsCount ? 'pagination_incomplete' : skippedPostsCount ? 'post_unavailable' : null,
        lastErrorMessage: incompletePostsCount
          ? 'Синхронизация части публикаций ещё не завершена.'
          : skippedPostsCount ? 'Некоторые публикации недоступны на площадке.' : null,
        backoffUntil: null,
        ...(!incompletePostsCount ? {
          lastSyncSucceededAt: new Date(),
          backfillCompletedAt: existingSync?.backfillCompletedAt ?? new Date(),
          initialSyncCommentCutoffAt: existingSync?.initialSyncCommentCutoffAt ?? new Date(),
        } : {}),
        capabilitiesJson: capabilities as any,
      });

      return {
        integrationId,
        platform: integration.providerIdentifier,
        ok: !incompletePostsCount,
        ingestedCount,
        invalidatedDraftsCount,
        externallyAnsweredCount,
        generatedDraftsCount,
        skippedPostsCount,
        incompletePostsCount,
        isHistoricalBackfill: isHistorical,
      };
    } catch (err) {
      const providerErr = err instanceof CommentProviderError ? err : null;
      const backoffUntil =
        providerErr?.code === 'rate_limited'
          ? new Date(
              Date.now() +
                (providerErr.options?.retryAfterSeconds ?? 120) * 1000
            )
          : null;

      await this.repo.upsertSyncState({
        organizationId,
        integrationId,
        platform: integration.providerIdentifier,
        syncCursorJson: { ...syncCursor(), ...(!skipped.size ? priorDetails : {}) },
        lastSyncFailedAt: new Date(),
        lastSyncStatus: 'ERROR',
        lastErrorCode: providerErr?.code ?? 'temporary_failure',
        lastErrorMessage: (err as Error)?.message ?? String(err),
        backoffUntil,
        capabilitiesJson: capabilities as any,
      });

      return {
        integrationId,
        platform: integration.providerIdentifier,
        ok: false,
        errorCode: providerErr?.code ?? 'temporary_failure',
        error: (err as Error)?.message ?? String(err),
      };
    }
  }

  private async detectCommentCountDeltas(
    organizationId: string,
    integrationId: string,
    platform: string,
    posts: RemotePostRef[],
    knownCounts: Record<string, number>
  ): Promise<number> {
    let created = 0;
    for (const post of posts) {
      if (typeof post.commentCount !== 'number') continue;
      const prev = knownCounts[post.externalPostId] ?? 0;
      if (post.commentCount > prev) {
        const delta = post.commentCount - prev;
        const thread = await this.repo.upsertThread({
          organizationId,
          integrationId,
          platform,
          trackedPostId: post.trackedPostId,
          postId: post.postId,
          campaignId: post.campaignId,
          contentPieceId: post.contentPieceId,
          externalPostId: post.externalPostId,
          externalThreadId: `count-delta:${post.externalPostId}`,
          externalPostUrl: post.url,
          externalThreadUrl: post.url,
          postTitle: post.title,
          postCaptionExcerpt: post.captionExcerpt,
          postFormat: post.format,
          latestCommentText: `Новых комментариев на площадке: +${delta} (всего ${post.commentCount}). Прямое чтение закрыто API — откройте публикацию для ответа.`,
          latestCommentAt: new Date(),
          latestCommentHash: computeCommentHash(
            `delta:${post.externalPostId}:${post.commentCount}`
          ),
          status: 'NEW',
          unread: true,
          unanswered: true,
        });
        await this.repo.writeAuditLog({
          organizationId,
          integrationId,
          threadId: thread.id,
          action: 'MANUAL_ASSIST_DELTA_DETECTED',
          actorType: 'SYSTEM',
          detailsJson: {
            previousCount: prev,
            currentCount: post.commentCount,
            delta,
          },
        });
        created += 1;
      }
    }
    return created;
  }

  async ingestRemoteComment(
    organizationId: string,
    integrationId: string,
    platform: string,
    post: RemotePostRef,
    item: RemoteCommentItem,
    options: { isHistoricalBackfill: boolean }
  ): Promise<{
    threadId: string;
    invalidatedDrafts: number;
    externallyAnswered: boolean;
    needsProcessing: boolean;
  }> {
    const bodyHash = computeCommentHash(item.bodyText);
    const [existingMsg, previous] = await Promise.all([
      this.repo.findMessageByExternalId(
        organizationId,
        integrationId,
        item.externalCommentId
      ),
      this.repo.findThreadByExternalId(
        organizationId,
        integrationId,
        item.externalThreadId
      ),
    ]);
    const isBot = isBotOrAutomatedAuthor({
      authorHandle: item.authorHandle,
      authorName: item.authorName,
      isBot: item.isBotOrAutomated,
    });

    // Providers can return newest-first pages, and repeat them on each poll.
    // Keep the latest viewer question in the inbox even after an owner reply.
    const older = previous && item.publishedAt < previous.latestCommentAt;
    const inbound =
      !existingMsg &&
      !item.isChannelOwner &&
      !isBot &&
      !older &&
      (item.remoteState === 'VISIBLE' || item.remoteState === 'EDITED');
    // An older page may arrive after an owner reply. The latest viewer
    // timestamp alone cannot tell which participant spoke last.
    const alreadyAnswered = inbound && previous && !previous.unanswered &&
      (await this.repo.findThreadById(organizationId, previous.id))?.messages.some(
        message => message.direction !== 'INBOUND_VIEWER' && message.publishedAt >= item.publishedAt
      );
    const fresh = inbound && !alreadyAnswered && !options.isHistoricalBackfill && item.remoteState === 'VISIBLE';
    const reopen =
      inbound && !alreadyAnswered &&
      !!previous &&
      !previous.deletedRemoteAt &&
      !['ESCALATED', 'ERROR'].includes(previous.status);
    const thread = await this.repo.upsertThread({
      organizationId,
      integrationId,
      platform,
      trackedPostId: post.trackedPostId,
      postId: post.postId,
      campaignId: post.campaignId,
      contentPieceId: post.contentPieceId,
      externalPostId: post.externalPostId,
      externalThreadId: item.externalThreadId,
      externalPostUrl: post.url,
      externalThreadUrl: item.externalUrl ?? post.url,
      postTitle: post.title,
      postCaptionExcerpt: post.captionExcerpt,
      postThumbnailUrl: post.thumbnailUrl,
      postFormat: post.format,
      postPublishedAt: post.publishedAt,
      externalAuthorId: item.isChannelOwner ? undefined : item.authorExternalId,
      externalAuthorHandle: item.isChannelOwner ? undefined : item.authorHandle,
      externalAuthorName: item.isChannelOwner ? undefined : item.authorName,
      externalAuthorAvatarUrl: item.isChannelOwner
        ? undefined
        : item.authorAvatarUrl,
      latestCommentText: item.bodyText,
      latestCommentAt: item.publishedAt,
      latestCommentHash: bodyHash,
      isHistoricalBackfill: options.isHistoricalBackfill,
      preserveLatest:
        !!previous &&
        (item.isChannelOwner ||
          !!older ||
          (!!existingMsg && existingMsg.threadId === previous.id && existingMsg.bodyHash === bodyHash)),
      ...(reopen
        ? { status: 'NEW' as const, unread: true, unanswered: true }
        : {}),
    });

    const direction = item.isChannelOwner
      ? 'OUTBOUND_EXTERNAL_OWNER'
      : 'INBOUND_VIEWER';

    let invalidatedDrafts = 0;
    const regrouped = platform === 'bluesky' && existingMsg && existingMsg.threadId !== thread.id;
    if (regrouped) {
      // Retire the mixed root bucket before moving its messages. Repeated polls
      // can safely finish an interrupted migration without re-queuing replies.
      invalidatedDrafts += (await this.repo.invalidatePendingDrafts(
        organizationId, existingMsg.threadId, 'Структура обсуждения изменилась.'
      )).count;
      await this.repo.updateThread(organizationId, existingMsg.threadId, {
        status: 'SKIPPED', unread: false, unanswered: false,
      });
    }
    await this.repo.upsertMessage({
      organizationId,
      threadId: thread.id,
      integrationId,
      platform,
      externalCommentId: item.externalCommentId,
      parentExternalCommentId: item.parentExternalCommentId,
      direction,
      authorExternalId: item.authorExternalId,
      authorHandle: item.authorHandle,
      authorName: item.authorName,
      authorAvatarUrl: item.authorAvatarUrl,
      isChannelOwner: item.isChannelOwner,
      isBotOrAutomatedAccount: isBot,
      bodyText: item.bodyText,
      bodyHash,
      remoteState: item.remoteState,
      likeCount: item.likeCount,
      replyCount: item.replyCount,
      externalUrl: item.externalUrl ?? post.url,
      rawMetadataJson: item.rawMetadata as any,
      publishedAt: item.publishedAt,
      editedAt: item.editedAt,
      deletedAt: item.remoteState === 'DELETED' ? new Date() : null,
    });

    let externallyAnswered = false;
    let needsProcessing = false;

    // Detect remote edit or deletion -> invalidate pending drafts immediately.
    if (reopen) {
      invalidatedDrafts += (
        await this.repo.invalidatePendingDrafts(
          organizationId,
          thread.id,
          'В ветке появился новый комментарий.'
        )
      ).count;
    }
    if (
      existingMsg &&
      !item.isChannelOwner &&
      !older &&
      (existingMsg.bodyHash !== bodyHash || item.remoteState === 'DELETED')
    ) {
      const reason =
        item.remoteState === 'DELETED'
          ? 'Комментарий удалён зрителем на платформе.'
          : 'Комментарий отредактирован зрителем после подготовки ответа.';
      const inv = await this.repo.invalidatePendingDrafts(
        organizationId,
        thread.id,
        reason
      );
      invalidatedDrafts += inv.count;
      if (item.remoteState === 'DELETED') {
        await this.repo.updateThread(organizationId, thread.id, {
          deletedRemoteAt: new Date(),
          unanswered: false,
          status: 'SKIPPED',
        });
      }
      await this.repo.writeAuditLog({
        organizationId,
        integrationId,
        threadId: thread.id,
        action:
          item.remoteState === 'DELETED'
            ? 'REMOTE_COMMENT_DELETED'
            : 'REMOTE_COMMENT_EDITED',
        actorType: 'SYSTEM',
        detailsJson: {
          externalCommentId: item.externalCommentId,
          invalidatedDrafts,
        },
      });
    }

    // Detect replies posted directly on the platform by the channel owner.
    if (item.isChannelOwner && (!existingMsg || regrouped) && !older) {
      // Only mark EXTERNALLY_ANSWERED if there is no existing CF delivery for this externalReplyId.
      const existingDelivery =
        await this.prisma.audienceCommentDelivery.findFirst({
          where: {
            organizationId,
            externalReplyId: item.externalCommentId,
          },
        });
      if (!existingDelivery) {
        externallyAnswered = true;
        const inv = await this.repo.invalidatePendingDrafts(
          organizationId,
          thread.id,
          'Владелец уже ответил напрямую на платформе.'
        );
        invalidatedDrafts += inv.count;
        await this.repo.updateThread(organizationId, thread.id, {
          status: 'EXTERNALLY_ANSWERED',
          unanswered: false,
          unread: false,
          ownerReplyCount: { increment: 1 },
        });
      }
    }

    // Trigger policy processing only for brand-new inbound non-bot, non-backfill comments.
    if (fresh) {
      needsProcessing = true;
    }

    return {
      threadId: thread.id,
      invalidatedDrafts,
      externallyAnswered,
      needsProcessing,
    };
  }

  async processIncomingThreadPolicy(
    organizationId: string,
    threadId: string,
    options: Pick<SyncChannelOptions, 'modelRunner' | 'onDraftReady'> & {
      requireReview?: boolean;
    } = {}
  ) {
    const thread = await this.repo.findThreadById(organizationId, threadId);
    if (
      !thread ||
      thread.isHistoricalBackfill ||
      !thread.unanswered ||
      thread.deletedRemoteAt ||
      ['SKIPPED', 'ESCALATED', 'ERROR'].includes(thread.status)
    )
      return null;

    const effective = await this.policy.resolveEffectivePolicy(organizationId, {
      integrationId: thread.integrationId,
      trackedPostId: thread.trackedPostId,
      platform: thread.platform,
    });
    const restricted = isYouTubeDataRestricted(thread.platform);
    if (restricted && !effective.aiAllowed) {
      return { mode: 'MANUAL', draftCreated: false, skippedReason: 'DATA_RESTRICTED' };
    }

    // Manual mode: collect only, NO unsolicited AI generation or auto-publishing.
    if (effective.mode === 'MANUAL') {
      return { mode: 'MANUAL', draftCreated: false };
    }

    // Guard against mode switches retroactively firing on older comments.
    if (
      effective.activatedAt &&
      thread.latestCommentAt.getTime() < effective.activatedAt.getTime()
    ) {
      return {
        mode: effective.mode,
        draftCreated: false,
        skippedReason: 'BEFORE_ACTIVATION',
      };
    }

    if (effective.paused) {
      return {
        mode: effective.mode,
        draftCreated: false,
        skippedReason: 'PAUSED',
      };
    }

    // Workspace defaults may be inherited by a newly connected restricted channel.
    const matrix = getCommentCapabilityMatrixEntry(thread.platform);
    if (
      (!matrix.supportsSemiAutoMode && !(restricted && effective.aiAllowed)) ||
      (effective.mode === 'AUTOMATIC' && !matrix.supportsAutoMode)
    ) {
      return {
        mode: effective.mode,
        draftCreated: false,
        skippedReason: 'UNSUPPORTED_MODE',
      };
    }

    return this.generateDraftForThread(organizationId, threadId, {
      source: effective.mode === 'AUTOMATIC' && !options.requireReview ? 'AI_AUTO' : 'AI_SEMI_AUTO',
      modelRunner: options.modelRunner,
      onDraftReady: options.onDraftReady,
    });
  }

  async generateDraftForThread(
    organizationId: string,
    threadId: string,
    options: {
      source: 'AI_ON_DEMAND' | 'AI_SEMI_AUTO' | 'AI_AUTO';
      extraInstruction?: string;
      forceDraft?: boolean;
      modelRunner?: CommentModelRunnerPort;
      onDraftReady?: (payload: {
        organizationId: string;
        threadId: string;
        draftId: string;
      }) => Promise<void>;
    }
  ) {
    const thread = await this.repo.findThreadById(organizationId, threadId);
    if (
      !thread ||
      thread.deletedRemoteAt ||
      !thread.unanswered ||
      thread.deliveries?.some((d) =>
        ['CLAIMED', 'UNCERTAIN'].includes(d.status)
      )
    )
      return null;

    const restricted = isYouTubeDataRestricted(thread.platform);
    const targetMessage = [...thread.messages]
      .reverse()
      .find(
        (m) => m.direction === 'INBOUND_VIEWER' && m.remoteState !== 'DELETED'
      );
    if (!targetMessage) return null;

    const effective = await this.policy.resolveEffectivePolicy(organizationId, {
      integrationId: thread.integrationId,
      trackedPostId: thread.trackedPostId,
      platform: thread.platform,
    });
    if (restricted && (!effective.aiAllowed || options.source === 'AI_AUTO')) {
      return { mode: 'MANUAL', draftCreated: false, skippedReason: 'DATA_RESTRICTED', rationale: YOUTUBE_COMMENT_RESTRICTION_REASON };
    }
    if (options.source !== 'AI_ON_DEMAND' && effective.paused) return null;

    const verifyConsent = async (config?: Parameters<typeof youtubeAiRecipient>[0]) => {
      const current = await this.repo.getYouTubeConsent(organizationId, thread.integrationId);
      const recipient = config ? youtubeAiRecipient(config) : undefined;
      if (!current.ai || !current.aiRecipient || !current.aiGrantedAt || current.aiGrantedAt.getTime() !== effective.aiGrantedAt?.getTime() ||
          (config && (!recipient || recipient !== current.aiRecipient))) {
        throw new ConflictException(YOUTUBE_COMMENT_RESTRICTION_REASON);
      }
    };

    const { snapshot } = await this.context.buildThreadContext(
      organizationId,
      threadId
    );

    const generation = await this.ai.triageAndDraft({
      organizationId,
      platform: thread.platform,
      context: snapshot,
      rules: effective.rules,
      targetCommentText: targetMessage.bodyText,
      targetAuthor:
        targetMessage.authorName || targetMessage.authorHandle || 'Зритель',
      extraInstruction: options.extraInstruction,
      forceDraft: options.forceDraft ?? options.source === 'AI_ON_DEMAND',
      modelRunner: options.modelRunner,
      beforeRestrictedGeneration: restricted ? verifyConsent : undefined,
      beforeGeneration: () =>
        this.policy.checkAiBudget(organizationId, effective.rules),
      onNativeUsage: async (usage) => {
        await this.repo.writeAuditLog({
          organizationId,
          integrationId: thread.integrationId,
          threadId,
          action: 'AI_GENERATION_USAGE',
          actorType: 'SYSTEM',
          detailsJson: { ...usage },
        });
      },
    });

    if (restricted) await verifyConsent();

    if (generation.budgetBlocked) {
      await this.repo.writeAuditLog({
        organizationId,
        integrationId: thread.integrationId,
        threadId,
        action: 'AI_BUDGET_LIMIT_REACHED',
        actorType: 'SYSTEM',
        detailsJson: { reason: generation.rationale },
      });
      return {
        mode: effective.mode,
        draftCreated: false,
        skippedReason: 'BUDGET_LIMIT',
        rationale: generation.rationale,
      };
    }

    const triage = generation.triage;
    const nextStatus =
      triage.shouldEscalate || thread.status === 'ESCALATED'
        ? 'ESCALATED'
        : triage.shouldSkip && !generation.suggestedText
        ? 'SKIPPED'
        : generation.suggestedText
        ? 'WAITING_APPROVAL'
        : thread.status;

    await this.repo.updateThread(organizationId, threadId, {
      ...(restricted ? {
        category: null, secondaryCategories: [], sentiment: null,
        isPotentialLead: false, leadScore: null, leadReason: null, lastTriagedAt: null,
      } : {
        category: triage.category,
        secondaryCategories: triage.secondaryCategories,
        priority: triage.priority,
        sentiment: triage.sentiment,
        isPotentialLead: triage.isPotentialLead,
        leadScore: triage.leadScore,
        leadReason: triage.leadReason ?? null,
        lastTriagedAt: new Date(),
      }),
      escalationReason:
        triage.escalationReason ??
        (thread.status === 'ESCALATED' ? thread.escalationReason : null),
      status: nextStatus,
    });

    if (!generation.suggestedText) {
      return {
        draftCreated: false,
        ...(restricted ? {} : { triage }),
        intentionalSilence: generation.intentionalSilence,
        rationale: generation.rationale,
      };
    }

    const isAutoEligible =
      !restricted && options.source === 'AI_AUTO' &&
      effective.mode === 'AUTOMATIC' &&
      effective.enabledForAutoReply &&
      !effective.paused &&
      nextStatus !== 'ESCALATED' &&
      !triage.isPotentialLead &&
      !generation.warnings.length &&
      !triage.detectedInjection &&
      isWithinOperatingHours(effective.rules, new Date());

    const draft = await this.repo.createDraft({
      organizationId,
      threadId,
      integrationId: thread.integrationId,
      targetExternalCommentId: targetMessage.externalCommentId,
      targetCommentHash: targetMessage.bodyHash,
      source: options.source,
      status: isAutoEligible ? 'APPROVED' : 'PROPOSED',
      suggestedText: generation.suggestedText,
      currentText: generation.suggestedText,
      language: generation.language,
      ...(restricted ? {} : { triageCategory: triage.category, confidence: triage.confidence }),
      rationale: generation.rationale,
      sourcesUsedJson: generation.sourcesUsed,
      warningsJson: generation.warnings,
      modelProvider: generation.modelProvider,
      modelId: generation.modelId,
      promptTokens: generation.promptTokens,
      completionTokens: generation.completionTokens,
      estimatedCostUsd: generation.estimatedCostUsd,
      scheduledSendAt: isAutoEligible
        ? computeAutoReplyDelayDate(effective.rules, new Date())
        : null,
    });

    if (isAutoEligible) {
      const digest = computeApprovalDigest({
        draftId: draft.id,
        revision: draft.revision,
        targetExternalCommentId: draft.targetExternalCommentId,
        targetCommentHash: draft.targetCommentHash,
        text: generation.suggestedText,
      });
      await this.repo.updateDraft(organizationId, draft.id, {
        approvedText: generation.suggestedText,
        approvedDigest: digest,
        approvedVia: 'AUTO_WORKER',
        approvedAt: new Date(),
      });
    } else if (options.onDraftReady) {
      await options.onDraftReady({
        organizationId,
        threadId,
        draftId: draft.id,
      });
    }

    return {
      draftCreated: true,
      draft: await this.repo.findDraftById(organizationId, draft.id),
      ...(restricted ? {} : { triage }),
      autoScheduled: isAutoEligible,
    };
  }

  /**
   * Executes due automatic replies on the server without requiring Codex or an external client.
   */
  async processDueAutoReplies(organizationId: string, now: Date = new Date()) {
    const dueDrafts = await this.repo.findDueAutoDrafts(
      organizationId,
      now,
      25
    );
    const results = [];
    for (const draft of dueDrafts) {
      const expected = {
        revision: draft.revision,
        status: 'APPROVED',
        approvedVia: draft.approvedVia,
        scheduledSendAt: draft.scheduledSendAt,
      };
      const clearSchedule = () => this.repo.updateDraft(organizationId, draft.id, {
        scheduledSendAt: null,
      }, expected);
      const review = () => draft.approvedVia === 'AUTO_WORKER'
        ? this.repo.updateDraft(organizationId, draft.id, {
            status: 'PROPOSED',
            scheduledSendAt: null,
            approvedVia: null,
            approvedText: null,
            approvedDigest: null,
            approvedAt: null,
            approvedByUserId: null,
          }, expected)
        : clearSchedule();
      const defer = (delayMs: number) => this.repo.updateDraft(organizationId, draft.id, {
        scheduledSendAt: new Date(now.getTime() + delayMs),
      }, expected);
      let dispatchAttempted = false;

      try {
        if (isYouTubeDataRestricted(draft.thread?.platform)) {
          await review();
          results.push({ draftId: draft.id, skipped: true, reason: 'DATA_RESTRICTED' });
          continue;
        }
        const effective = await this.policy.resolveEffectivePolicy(
          organizationId,
          {
            integrationId: draft.integrationId,
            trackedPostId: draft.thread?.trackedPostId,
              platform: draft.thread?.platform,
          }
        );
        const beforeActivation = effective.activatedAt && (
          draft.createdAt < effective.activatedAt ||
          draft.thread?.latestCommentAt < effective.activatedAt
        );
        if (
          effective.paused || effective.mode !== 'AUTOMATIC' ||
          !effective.enabledForAutoReply || beforeActivation ||
          draft.approvedVia !== 'AUTO_WORKER' ||
          effective.rules.maxAutoRepliesPerHour === 0 ||
          effective.rules.maxAutoRepliesPerDay === 0
        ) {
          // A superseded or paused schedule must never fire on a later resume.
          await review();
          results.push({
            draftId: draft.id,
            skipped: true,
            reason: beforeActivation ? 'BEFORE_ACTIVATION' : 'PAUSED_OR_DISABLED',
          });
          continue;
        }
        if (!isWithinOperatingHours(effective.rules, now)) {
          await defer(15 * 60_000);
          results.push({ draftId: draft.id, skipped: true, reason: 'OUTSIDE_OPERATING_HOURS' });
          continue;
        }

        dispatchAttempted = true;
        const res = await this.delivery.sendApprovedDraft(
          organizationId,
          null,
          'AUTO_WORKER',
          {
            draftId: draft.id,
            expectedDigest: draft.approvedDigest ?? undefined,
          }
        );
        // A prior receipt (including an unresolved claim) owns this send.
        // Remove any leftover schedule without rewriting its delivery state.
        if (res.duplicatePrevented || res.delivery?.status !== 'SENT') {
          await clearSchedule();
        }
        results.push({
          draftId: draft.id,
          ok: res.delivery?.status === 'SENT',
          result: res,
        });
      } catch (err) {
        const error = (err as Error)?.message ?? String(err);
        let reason = 'TRANSIENT_FAILURE';
        try {
          const receipt = dispatchAttempted
            ? await this.repo.findDeliveryByDraftAction(organizationId, draft.id, 'REPLY')
            : null;
          if (receipt || (err instanceof CommentProviderError && err.options?.uncertain)) {
            await clearSchedule();
            reason = 'DELIVERY_ALREADY_CLAIMED';
          } else {
            const response = err instanceof HttpException ? err.getResponse() : null;
            const status = err instanceof HttpException ? err.getStatus() : null;
            const code = typeof response === 'object' && response && 'code' in response
              ? response.code
              : null;
            if (code === 'AUTO_REPLY_HOURLY_LIMIT' || code === 'AUTO_REPLY_DAILY_LIMIT') {
              await defer(code === 'AUTO_REPLY_HOURLY_LIMIT' ? 3600_000 : 24 * 3600_000);
              reason = code;
            } else if (err instanceof CommentProviderError && err.code === 'rate_limited') {
              await defer((err.options?.retryAfterSeconds ?? 120) * 1000);
              reason = 'RATE_LIMITED';
            } else if ((status !== null && [400, 401, 403, 404, 409, 422].includes(status)) ||
                (err instanceof CommentProviderError && err.options?.retryable === false)) {
              await review();
              reason = 'MANUAL_REVIEW_REQUIRED';
            } else {
              await defer(15 * 60_000);
            }
          }
        } catch {
          // The claim could not be verified. Do not schedule another automated
          // attempt until its state is known, and continue the other drafts.
          try { await clearSchedule(); } catch { /* The delivery gate will recheck any surviving claim. */ }
          reason = 'DELIVERY_STATE_UNKNOWN';
        }
        results.push({
          draftId: draft.id,
          ok: false,
          reason,
          error,
        });
      }
    }
    return { processed: dueDrafts.length, results };
  }
}
