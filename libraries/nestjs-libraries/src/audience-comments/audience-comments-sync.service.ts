import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { AudienceCommentsRepository } from './audience-comments.repository';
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
import { getCommentCapabilityMatrixEntry } from './providers/comment-provider.matrix';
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
    return { syncedChannels: results.length, results };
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

    // Discover posts to scan from AnalyticsTrackedPost (reusing owned-post discovery foundation).
    const trackedPosts = options.posts
      ? null
      : await this.prisma.analyticsTrackedPost.findMany({
          where: { organizationId, integrationId },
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
          take: options.limitPosts ?? 25,
        });

    const posts: RemotePostRef[] =
      options.posts ??
      (trackedPosts ?? []).map((p) => ({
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

    const isInitialSync = !existingSync?.backfillCompletedAt;
    const isHistorical = Boolean(options.isBackfill || isInitialSync);
    let ingestedCount = 0;
    let invalidatedDraftsCount = 0;
    let generatedDraftsCount = 0;
    let externallyAnsweredCount = 0;
    const touchedThreadIds = new Set<string>();

    try {
      for (const post of posts) {
        const res = await adapter.listComments(auth, post, { limit: 50 });
        for (const item of res.comments) {
          const outcome = await this.ingestRemoteComment(
            organizationId,
            integration.id,
            integration.providerIdentifier,
            post,
            item,
            { isHistoricalBackfill: isHistorical }
          );
          ingestedCount += 1;
          invalidatedDraftsCount += outcome.invalidatedDrafts;
          if (outcome.externallyAnswered) externallyAnsweredCount += 1;
          if (outcome.needsProcessing) {
            touchedThreadIds.add(outcome.threadId);
          }
        }
      }

      // Run classification/drafting only for fresh non-backfill threads.
      for (const threadId of touchedThreadIds) {
        const draftOutcome = await this.processIncomingThreadPolicy(
          organizationId,
          threadId,
          options
        );
        if (draftOutcome?.draftCreated) generatedDraftsCount += 1;
      }

      await this.repo.upsertSyncState({
        organizationId,
        integrationId,
        platform: integration.providerIdentifier,
        lastSyncSucceededAt: new Date(),
        lastSyncStatus: 'OK',
        lastErrorCode: null,
        lastErrorMessage: null,
        backoffUntil: null,
        backfillCompletedAt: existingSync?.backfillCompletedAt ?? new Date(),
        initialSyncCommentCutoffAt:
          existingSync?.initialSyncCommentCutoffAt ?? new Date(),
        capabilitiesJson: capabilities as any,
      });

      return {
        integrationId,
        platform: integration.providerIdentifier,
        ok: true,
        ingestedCount,
        invalidatedDraftsCount,
        externallyAnsweredCount,
        generatedDraftsCount,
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
    const fresh =
      !existingMsg &&
      !item.isChannelOwner &&
      !isBot &&
      !older &&
      item.remoteState === 'VISIBLE' &&
      !options.isHistoricalBackfill;
    const reopen =
      fresh &&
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
          (!!existingMsg && existingMsg.bodyHash === bodyHash)),
      ...(reopen
        ? { status: 'NEW' as const, unread: true, unanswered: true }
        : {}),
    });

    const direction = item.isChannelOwner
      ? 'OUTBOUND_EXTERNAL_OWNER'
      : 'INBOUND_VIEWER';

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

    let invalidatedDrafts = 0;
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
      invalidatedDrafts = inv.count;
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
    if (item.isChannelOwner && !existingMsg && !older) {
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
    options: Pick<SyncChannelOptions, 'modelRunner' | 'onDraftReady'> = {}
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
    });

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
      !matrix.supportsSemiAutoMode ||
      (effective.mode === 'AUTOMATIC' && !matrix.supportsAutoMode)
    ) {
      return {
        mode: effective.mode,
        draftCreated: false,
        skippedReason: 'UNSUPPORTED_MODE',
      };
    }

    return this.generateDraftForThread(organizationId, threadId, {
      source: effective.mode === 'AUTOMATIC' ? 'AI_AUTO' : 'AI_SEMI_AUTO',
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

    const targetMessage = [...thread.messages]
      .reverse()
      .find(
        (m) => m.direction === 'INBOUND_VIEWER' && m.remoteState !== 'DELETED'
      );
    if (!targetMessage) return null;

    const effective = await this.policy.resolveEffectivePolicy(organizationId, {
      integrationId: thread.integrationId,
      trackedPostId: thread.trackedPostId,
    });

    const { snapshot } = await this.context.buildThreadContext(
      organizationId,
      threadId
    );

    const generation = await this.ai.triageAndDraft({
      organizationId,
      context: snapshot,
      rules: effective.rules,
      targetCommentText: targetMessage.bodyText,
      targetAuthor:
        targetMessage.authorName || targetMessage.authorHandle || 'Зритель',
      extraInstruction: options.extraInstruction,
      forceDraft: options.forceDraft ?? options.source === 'AI_ON_DEMAND',
      modelRunner: options.modelRunner,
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
      category: triage.category,
      secondaryCategories: triage.secondaryCategories,
      priority: triage.priority,
      sentiment: triage.sentiment,
      isPotentialLead: triage.isPotentialLead,
      leadScore: triage.leadScore,
      leadReason: triage.leadReason ?? null,
      escalationReason:
        triage.escalationReason ??
        (thread.status === 'ESCALATED' ? thread.escalationReason : null),
      status: nextStatus,
      lastTriagedAt: new Date(),
    });

    if (!generation.suggestedText) {
      return {
        draftCreated: false,
        triage,
        intentionalSilence: generation.intentionalSilence,
        rationale: generation.rationale,
      };
    }

    const isAutoEligible =
      options.source === 'AI_AUTO' &&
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
      triageCategory: triage.category,
      confidence: triage.confidence,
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
      triage,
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
      const effective = await this.policy.resolveEffectivePolicy(
        organizationId,
        {
          integrationId: draft.integrationId,
          trackedPostId: draft.thread?.trackedPostId,
        }
      );
      const beforeActivation =
        effective.activatedAt &&
        (draft.createdAt < effective.activatedAt ||
          draft.thread?.latestCommentAt < effective.activatedAt);
      if (
        effective.paused ||
        !effective.enabledForAutoReply ||
        beforeActivation
      ) {
        // A superseded or paused schedule must never fire on a later resume.
        await this.repo.updateDraft(
          organizationId,
          draft.id,
          {
            status: 'PROPOSED',
            scheduledSendAt: null,
            approvedVia: null,
            approvedText: null,
            approvedDigest: null,
            approvedAt: null,
            approvedByUserId: null,
          },
          { revision: draft.revision, status: 'APPROVED' }
        );
        results.push({
          draftId: draft.id,
          skipped: true,
          reason: beforeActivation ? 'BEFORE_ACTIVATION' : 'PAUSED_OR_DISABLED',
        });
        continue;
      }
      if (!isWithinOperatingHours(effective.rules, now)) {
        results.push({
          draftId: draft.id,
          skipped: true,
          reason: 'OUTSIDE_OPERATING_HOURS',
        });
        continue;
      }
      try {
        const res = await this.delivery.sendApprovedDraft(
          organizationId,
          null,
          'AUTO_WORKER',
          {
            draftId: draft.id,
            expectedDigest: draft.approvedDigest ?? undefined,
          }
        );
        results.push({
          draftId: draft.id,
          ok: res.delivery?.status === 'SENT',
          result: res,
        });
      } catch (err) {
        results.push({
          draftId: draft.id,
          ok: false,
          error: (err as Error)?.message ?? String(err),
        });
      }
    }
    return { processed: dueDrafts.length, results };
  }
}
