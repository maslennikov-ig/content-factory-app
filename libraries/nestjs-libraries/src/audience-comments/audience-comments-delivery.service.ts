import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { isYouTubeDataRestricted } from '../integrations/youtube-data-policy';
import { AudienceCommentsRepository } from './audience-comments.repository';
import { AudienceCommentsAccess } from './audience-comments-access';
import { AudienceCommentsPolicyService } from './audience-comments-policy.service';
import { AudienceCommentsLearningService } from './audience-comments-learning.service';
import { CommentProviderRegistry } from './providers/comment-provider.registry';
import { YOUTUBE_COMMENT_RESTRICTION_REASON } from './providers/comment-provider.matrix';
import { commentApprovalAllowed, commentDraftAllowed, commentViaAllowed } from './audience-comments-consent';
import {
  CommentProviderError,
  type CommentAdapterAuthContext,
  type CommentProviderAdapter,
  type RemotePostRef,
} from './providers/comment-provider.types';
import {
  computeApprovalDigest,
  computeCommentHash,
  findUnapprovedLinks,
  normalizeCommentText,
} from './audience-comments-security';
import type { CommentActionSource } from './audience-comments.types';

function deliveryConflict(code: string, message: string) {
  return new ConflictException({ code, message });
}

@Injectable()
export class AudienceCommentsDeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: AudienceCommentsRepository,
    private readonly policy: AudienceCommentsPolicyService,
    private readonly learning: AudienceCommentsLearningService,
    private readonly registry: CommentProviderRegistry,
    private readonly access: AudienceCommentsAccess,
    @Optional()
    private readonly customAdapterResolver?: (
      provider: string
    ) => CommentProviderAdapter
  ) {}

  private adapterFor(provider: string): CommentProviderAdapter {
    return this.customAdapterResolver
      ? this.customAdapterResolver(provider)
      : this.registry.getAdapter(provider);
  }

  private async loadIntegrationAuth(
    organizationId: string,
    integrationId: string
  ): Promise<CommentAdapterAuthContext & { canAutomate: boolean }> {
    const integration = await this.prisma.integration.findFirst({
      where: { id: integrationId, organizationId },
    });
    if (!integration) {
      throw new NotFoundException(
        'Канал не найден в этом рабочем пространстве.'
      );
    }
    const caps = this.registry.resolveChannelCapabilities(integration);
    if (!caps.connected || !caps.matrix.supportsReply || integration.deletedAt) {
      throw new ConflictException('Проверьте подключение канала и доступ к ответам.');
    }
    const accessToken = await this.access.tokenFor(integration);
    if (!accessToken) {
      throw new ConflictException('Не удалось продлить доступ к каналу. Проверьте подключение.');
    }
    return {
      organizationId,
      integrationId: integration.id,
      canAutomate: caps.availableModes.AUTOMATIC.available,
      platform: integration.providerIdentifier,
      internalId: integration.internalId,
      accessToken,
      refreshToken: integration.refreshToken,
      profile: integration.profile,
      name: integration.name,
      customInstanceDetails: integration.customInstanceDetails,
      additionalSettings: integration.additionalSettings,
    };
  }

  async editDraft(
    organizationId: string,
    actorUserId: string | null,
    draftId: string,
    newText: string,
    expectedRevision?: number
  ) {
    const draft = await this.repo.findDraftById(organizationId, draftId);
    if (!draft) throw new NotFoundException('Черновик не найден.');
    if (isYouTubeDataRestricted('youtube') && draft.source !== 'MANUAL_OWNER') {
      const thread = await this.repo.findThreadById(organizationId, draft.threadId);
      if (isYouTubeDataRestricted(thread?.platform)) {
        const consent = await this.repo.getYouTubeConsent(organizationId, draft.integrationId);
        if (!commentDraftAllowed(draft, consent)) throw deliveryConflict('COMMENT_DATA_RESTRICTED', YOUTUBE_COMMENT_RESTRICTION_REASON);
      }
    }
    if (expectedRevision !== undefined && expectedRevision !== draft.revision) {
      throw new ConflictException('Черновик уже изменён. Обновите данные.');
    }
    if (!['PROPOSED', 'EDITED', 'APPROVED'].includes(draft.status)) {
      throw new ConflictException(
        `Нельзя изменить черновик в статусе ${draft.status}.`
      );
    }

    const cleaned = normalizeCommentText(newText);
    if (!cleaned) {
      throw new BadRequestException('Текст ответа не может быть пустым.');
    }

    const policy = await this.policy.resolveEffectivePolicy(organizationId, {
      integrationId: draft.integrationId,
    });
    const unapprovedLinks = findUnapprovedLinks(
      cleaned,
      policy.rules.approvedLinks
    );
    const warnings = unapprovedLinks.length
      ? [`Неразрешённые ссылки: ${unapprovedLinks.join(', ')}`]
      : [];

    const nextRevision = draft.revision + 1;
    const edited = await this.repo.updateDraft(
      organizationId,
      draftId,
      {
        currentText: cleaned,
        scheduledSendAt: null,
        revision: nextRevision,
        status: 'EDITED',
        // Any edit clears a previous approval so the new exact text must be approved.
        approvedText: null,
        approvedDigest: null,
        approvedAt: null,
        approvedByUserId: null,
        approvedVia: null,
        warningsJson: warnings,
      },
      { revision: draft.revision, status: draft.status }
    );
    if (!edited.count)
      throw new ConflictException('Черновик изменился во время правки.');
    await this.repo.updateThread(
      organizationId,
      draft.threadId,
      { status: 'WAITING_APPROVAL' },
      'NEW'
    );

    await this.repo.writeAuditLog({
      organizationId,
      integrationId: draft.integrationId,
      threadId: draft.threadId,
      draftId,
      action: 'DRAFT_EDITED',
      actorType: 'USER',
      actorUserId,
      detailsJson: { revision: nextRevision, textLength: cleaned.length },
    });

    return this.repo.findDraftById(organizationId, draftId);
  }

  async approveDraft(
    organizationId: string,
    actorUserId: string | null,
    via: CommentActionSource,
    draftId: string,
    expectedRevision?: number
  ) {
    const draft = await this.repo.findDraftById(organizationId, draftId);
    if (!draft) throw new NotFoundException('Черновик не найден.');
    if (!['PROPOSED', 'EDITED', 'APPROVED'].includes(draft.status)) {
      throw new ConflictException(
        `Нельзя согласовать черновик в статусе ${draft.status}.`
      );
    }
    if (expectedRevision !== undefined && draft.revision !== expectedRevision) {
      throw new ConflictException(
        `Версия черновика изменилась (ожидалась ${expectedRevision}, текущая ${draft.revision}). Обновите данные.`
      );
    }

    const thread = await this.repo.findThreadById(
      organizationId,
      draft.threadId
    );
    if (!thread) throw new NotFoundException('Ветка комментария не найдена.');
    if (isYouTubeDataRestricted(thread.platform)) {
      const consent = await this.repo.getYouTubeConsent(organizationId, draft.integrationId);
      if (!commentViaAllowed(via, consent) || !commentDraftAllowed(draft, consent)) {
        throw deliveryConflict('COMMENT_DATA_RESTRICTED', YOUTUBE_COMMENT_RESTRICTION_REASON);
      }
    }
    if (thread.deletedRemoteAt) {
      await this.repo.updateDraft(organizationId, draftId, {
        status: 'INVALIDATED_STALE',
        invalidatedReason: 'Комментарий был удалён на платформе.',
      });
      throw new ConflictException('Комментарий был удалён на платформе.');
    }

    const approvedText = normalizeCommentText(draft.currentText);
    const approvedDigest = computeApprovalDigest({
      draftId: draft.id,
      revision: draft.revision,
      targetExternalCommentId: draft.targetExternalCommentId,
      targetCommentHash: draft.targetCommentHash,
      text: approvedText,
    });

    const approved = await this.repo.updateDraft(
      organizationId,
      draftId,
      {
        status: 'APPROVED',
        approvedText,
        approvedDigest,
        scheduledSendAt: null,
        approvedByUserId: actorUserId,
        approvedVia: via,
        approvedAt: new Date(),
      },
      { revision: draft.revision, status: draft.status }
    );
    if (!approved.count)
      throw new ConflictException('Черновик изменился во время согласования.');
    await this.repo.updateThread(
      organizationId,
      draft.threadId,
      { status: 'NEW' },
      'WAITING_APPROVAL'
    );

    const changed = normalizeCommentText(draft.suggestedText) !== approvedText;
    await this.learning.recordDraftDecision({
      organizationId,
      integrationId: draft.integrationId,
      threadId: draft.threadId,
      draftId: draft.id,
      eventType: changed ? 'APPROVED_EDITED' : 'APPROVED_UNCHANGED',
      suggestedText: draft.suggestedText,
      finalText: approvedText,
      actorUserId,
    });

    await this.repo.writeAuditLog({
      organizationId,
      integrationId: draft.integrationId,
      threadId: draft.threadId,
      draftId,
      action: 'DRAFT_APPROVED',
      actorType:
        via === 'MCP'
          ? 'MCP_AGENT'
          : via === 'TELEGRAM'
          ? 'TELEGRAM_USER'
          : via === 'AUTO_WORKER'
          ? 'AUTO_WORKER'
          : 'USER',
      actorUserId,
      detailsJson: {
        revision: draft.revision,
        approvedDigest,
        changedByOwner: changed,
        via,
      },
    });

    return this.repo.findDraftById(organizationId, draftId);
  }

  async bulkApproveDrafts(
    organizationId: string,
    actorUserId: string | null,
    via: CommentActionSource,
    draftIds: string[]
  ) {
    const results: Array<{
      draftId: string;
      ok: boolean;
      status?: string;
      error?: string;
    }> = [];
    for (const draftId of draftIds) {
      try {
        const updated = await this.approveDraft(
          organizationId,
          actorUserId,
          via,
          draftId
        );
        results.push({ draftId, ok: true, status: updated?.status });
      } catch (err) {
        results.push({
          draftId,
          ok: false,
          error: (err as Error)?.message ?? String(err),
        });
      }
    }
    return { results, approvedCount: results.filter((r) => r.ok).length };
  }

  async dismissDraft(
    organizationId: string,
    actorUserId: string | null,
    via: CommentActionSource,
    draftId: string,
    reason?: string
  ) {
    const draft = await this.repo.findDraftById(organizationId, draftId);
    if (!draft) throw new NotFoundException('Черновик не найден.');
    if (isYouTubeDataRestricted('youtube') && via !== 'WEB_UI') {
      const thread = await this.repo.findThreadById(organizationId, draft.threadId);
      if (isYouTubeDataRestricted(thread?.platform)) {
        const consent = await this.repo.getYouTubeConsent(organizationId, draft.integrationId);
        if (!commentViaAllowed(via, consent)) throw deliveryConflict('COMMENT_DATA_RESTRICTED', YOUTUBE_COMMENT_RESTRICTION_REASON);
      }
    }
    if (draft.status === 'SENT' || draft.status === 'SENDING') {
      throw new ConflictException(
        'Нельзя отклонить уже отправляемый или отправленный ответ.'
      );
    }

    const dismissed = await this.repo.updateDraft(
      organizationId,
      draftId,
      {
        status: 'DISMISSED',
        dismissedByUserId: actorUserId,
        dismissedReason: reason ?? 'Отклонено владельцем',
        scheduledSendAt: null,
      },
      { revision: draft.revision, status: draft.status }
    );
    if (!dismissed.count)
      throw new ConflictException('Черновик изменился перед отклонением.');
    await this.repo.updateThread(
      organizationId,
      draft.threadId,
      { status: 'NEW' },
      'WAITING_APPROVAL'
    );

    await this.learning.recordDraftDecision({
      organizationId,
      integrationId: draft.integrationId,
      threadId: draft.threadId,
      draftId,
      eventType: 'DISMISSED',
      suggestedText: draft.suggestedText,
      reason: reason ?? 'Отклонено владельцем',
      actorUserId,
    });

    await this.repo.writeAuditLog({
      organizationId,
      integrationId: draft.integrationId,
      threadId: draft.threadId,
      draftId,
      action: 'DRAFT_DISMISSED',
      actorType:
        via === 'TELEGRAM'
          ? 'TELEGRAM_USER'
          : via === 'MCP'
          ? 'MCP_AGENT'
          : 'USER',
      actorUserId,
      detailsJson: { reason: reason ?? null },
    });

    return this.repo.findDraftById(organizationId, draftId);
  }

  async sendManualReply(
    organizationId: string,
    actorUserId: string | null,
    via: CommentActionSource,
    params: {
      threadId: string;
      text: string;
      expectedCommentHash?: string;
      idempotencyKey?: string;
    }
  ) {
    const thread = await this.repo.findThreadById(
      organizationId,
      params.threadId
    );
    if (!thread) throw new NotFoundException('Ветка не найдена.');
    if (isYouTubeDataRestricted(thread.platform) && via !== 'WEB_UI') {
      const consent = await this.repo.getYouTubeConsent(organizationId, thread.integrationId);
      if (!commentViaAllowed(via, consent)) throw deliveryConflict('COMMENT_DATA_RESTRICTED', YOUTUBE_COMMENT_RESTRICTION_REASON);
    }

    const cleaned = normalizeCommentText(params.text);
    if (!cleaned)
      throw new BadRequestException('Текст ответа не может быть пустым.');

    if (params.idempotencyKey) {
      const previous = await this.repo.findDeliveryByIdempotencyKey(organizationId, params.idempotencyKey);
      if (previous) {
        const draft = await this.repo.findDraftById(organizationId, previous.draftId);
        if (
          previous.threadId === thread.id &&
          previous.sentText === cleaned &&
          draft?.source === 'MANUAL_OWNER' &&
          (params.expectedCommentHash === undefined || params.expectedCommentHash === draft.targetCommentHash)
        ) {
          return { duplicatePrevented: true, delivery: previous, draft };
        }
        throw deliveryConflict('COMMENT_IDEMPOTENCY_CONFLICT', 'Ключ отправки уже использован для другого ответа.');
      }
    }

    const targetMessage = [...thread.messages]
      .reverse()
      .find(
        (m) => m.direction === 'INBOUND_VIEWER' && m.remoteState !== 'DELETED'
      );

    if (
      !targetMessage ||
      thread.deletedRemoteAt ||
      (params.expectedCommentHash !== undefined &&
        params.expectedCommentHash !== targetMessage.bodyHash)
    ) {
      throw deliveryConflict('COMMENT_TARGET_CHANGED',
        'Перед ответом обновите ветку и проверьте состояние комментария.'
      );
    }
    if (thread.deliveries.some((d) => ['CLAIMED', 'UNCERTAIN'].includes(d.status))) {
      throw deliveryConflict('COMMENT_REPLY_PENDING', 'В этой ветке уже есть незавершённая отправка.');
    }
    if (!thread.unanswered) {
      throw deliveryConflict('COMMENT_TARGET_ANSWERED', 'На этот комментарий уже ответили.');
    }

    const targetExternalCommentId = targetMessage.externalCommentId;
    const targetCommentHash = targetMessage.bodyHash;

    const draft = await this.repo.createDraft({
      organizationId,
      threadId: thread.id,
      integrationId: thread.integrationId,
      targetExternalCommentId,
      targetCommentHash,
      source: 'MANUAL_OWNER',
      status: 'APPROVED',
      suggestedText: cleaned,
      currentText: cleaned,
      approvedText: cleaned,
      approvedDigest: 'pending',
      approvedByUserId: actorUserId,
      approvedVia: via,
      approvedAt: new Date(),
    });

    const digest = computeApprovalDigest({
      draftId: draft.id,
      revision: draft.revision,
      targetExternalCommentId,
      targetCommentHash,
      text: cleaned,
    });
    await this.repo.updateDraft(organizationId, draft.id, {
      approvedDigest: digest,
    });

    try {
      const result = await this.sendApprovedDraft(organizationId, actorUserId, via, {
        draftId: draft.id,
        expectedDigest: digest,
        idempotencyKey: params.idempotencyKey,
      });
      if (result.duplicatePrevented && result.delivery?.draftId !== draft.id) {
        await this.repo.updateDraft(organizationId, draft.id, { status: 'DISMISSED' }, { revision: draft.revision, status: 'APPROVED' });
      }
      return result;
    } catch (error) {
      if (error instanceof ConflictException) {
        await this.repo.updateDraft(organizationId, draft.id, { status: 'DISMISSED' }, { revision: draft.revision, status: 'APPROVED' });
      }
      throw error;
    }
  }

  /**
   * Single authoritative delivery gate shared by Web UI, MCP, Telegram, and Temporal auto-worker.
   * Guarantees:
   * - Exact approved digest matches current draft text & target comment hash.
   * - Atomic idempotent claim prevents duplicate sends across concurrent interfaces.
   * - Network timeouts record `UNCERTAIN` instead of blind retries.
   */
  async sendApprovedDraft(
    organizationId: string,
    actorUserId: string | null,
    via: CommentActionSource,
    params: {
      draftId: string;
      expectedDigest?: string;
      idempotencyKey?: string;
    }
  ) {
    const draft = await this.repo.findDraftById(organizationId, params.draftId);
    if (!draft) throw new NotFoundException('Черновик не найден.');

    const policyThread = isYouTubeDataRestricted('youtube')
      ? await this.repo.findThreadById(organizationId, draft.threadId)
      : null;
    const restricted = isYouTubeDataRestricted(policyThread?.platform);
    const verifyConsent = async () => {
      if (!restricted) return;
      if (via === 'WEB_UI' && draft.source === 'MANUAL_OWNER' && draft.approvedVia === 'WEB_UI') return;
      const consent = await this.repo.getYouTubeConsent(organizationId, draft.integrationId);
      if (!commentViaAllowed(via, consent) || !commentDraftAllowed(draft, consent) || !commentApprovalAllowed(draft, consent)) {
        throw deliveryConflict('COMMENT_DATA_RESTRICTED', YOUTUBE_COMMENT_RESTRICTION_REASON);
      }
    };
    await verifyConsent();

    // Check existing delivery claim first so duplicate concurrent approvals return receipt idempotently.
    const existingDelivery = await this.repo.findDeliveryByDraftAction(
      organizationId,
      draft.id,
      'REPLY'
    );
    if (existingDelivery) {
      return {
        duplicatePrevented: true,
        delivery: existingDelivery,
        draft,
      };
    }

    if (draft.status !== 'APPROVED') {
      throw deliveryConflict('COMMENT_DRAFT_CHANGED',
        `Отправить можно только согласованный черновик (текущий статус: ${draft.status}).`
      );
    }

    const thread = policyThread ?? await this.repo.findThreadById(
      organizationId,
      draft.threadId
    );
    if (!thread) throw new NotFoundException('Ветка не найдена.');

    // Pre-send staleness checks.
    if (thread.deletedRemoteAt) {
      await this.repo.updateDraft(organizationId, draft.id, {
        status: 'INVALIDATED_STALE',
        invalidatedReason: 'Комментарий удалён на платформе.',
      }, { revision: draft.revision, status: 'APPROVED' });
      throw deliveryConflict('COMMENT_TARGET_CHANGED', 'Комментарий удалён на платформе.');
    }

    const targetMsg = thread.messages.find(
      (m) => m.externalCommentId === draft.targetExternalCommentId
    );
    if (targetMsg) {
      if (targetMsg.remoteState === 'DELETED') {
        await this.repo.updateDraft(organizationId, draft.id, {
          status: 'INVALIDATED_STALE',
          invalidatedReason: 'Целевой комментарий удалён на платформе.',
        }, { revision: draft.revision, status: 'APPROVED' });
        throw deliveryConflict('COMMENT_TARGET_CHANGED', 'Целевой комментарий удалён на платформе.');
      }
      if (targetMsg.bodyHash !== draft.targetCommentHash) {
        await this.repo.updateDraft(organizationId, draft.id, {
          status: 'INVALIDATED_STALE',
          invalidatedReason:
            'Комментарий был изменён зрителем после подготовки ответа.',
        }, { revision: draft.revision, status: 'APPROVED' });
        throw deliveryConflict('COMMENT_TARGET_CHANGED',
          'Комментарий был изменён зрителем — черновик устарел и требует пересмотра.'
        );
      }
    }

    const exactText = normalizeCommentText(
      draft.approvedText ?? draft.currentText
    );
    const recomputedDigest = computeApprovalDigest({
      draftId: draft.id,
      revision: draft.revision,
      targetExternalCommentId: draft.targetExternalCommentId,
      targetCommentHash: draft.targetCommentHash,
      text: exactText,
    });

    if (
      draft.approvedDigest !== recomputedDigest ||
      (params.expectedDigest && params.expectedDigest !== recomputedDigest)
    ) {
      throw deliveryConflict('COMMENT_DRAFT_CHANGED',
        'Контрольная сумма утверждённой версии не совпадает — отправка отменена.'
      );
    }

    const effectivePolicy = await this.policy.resolveEffectivePolicy(
      organizationId,
      {
        integrationId: draft.integrationId,
        trackedPostId: thread.trackedPostId,
        platform: thread.platform,
      }
    );

    // Global or channel pause always blocks automatic sending.
    if (via === 'AUTO_WORKER' && effectivePolicy.paused) {
      throw new ConflictException(
        effectivePolicy.pauseReason ??
          'Автоматическая отправка остановлена паузой.'
      );
    }

    if (via === 'AUTO_WORKER') {
      if (
        draft.source !== 'AI_AUTO' ||
        draft.approvedVia !== 'AUTO_WORKER' ||
        !draft.scheduledSendAt ||
        thread.isHistoricalBackfill ||
        thread.isPotentialLead ||
        thread.escalationReason ||
        [
          'ESCALATED',
          'SKIPPED',
          'ANSWERED',
          'EXTERNALLY_ANSWERED',
          'ERROR',
        ].includes(thread.status) ||
        (effectivePolicy.activatedAt &&
          thread.latestCommentAt < effectivePolicy.activatedAt)
      ) {
        throw new ConflictException(
          'Этот комментарий требует ручной проверки.'
        );
      }
      if (
        effectivePolicy.mode !== 'AUTOMATIC' ||
        !effectivePolicy.enabledForAutoReply
      ) {
        throw new ConflictException(
          'Канал больше не находится в автоматическом режиме.'
        );
      }
      if (
        thread.autoReplyCount >= effectivePolicy.rules.maxAutoRepliesPerThread
      ) {
        throw new ConflictException(
          'Достигнут лимит автоматических ответов в одной ветке.'
        );
      }
      const hourAgo = new Date(Date.now() - 3600_000);
      const dayAgo = new Date(Date.now() - 24 * 3600_000);
      const [hourly, daily] = await Promise.all([
        this.repo.countRecentAutoDeliveries(
          organizationId,
          thread.integrationId,
          hourAgo
        ),
        this.repo.countRecentAutoDeliveries(
          organizationId,
          thread.integrationId,
          dayAgo
        ),
      ]);
      if (hourly >= effectivePolicy.rules.maxAutoRepliesPerHour) {
        throw deliveryConflict('AUTO_REPLY_HOURLY_LIMIT',
          'Достигнут часовой лимит автоответов канала.'
        );
      }
      if (daily >= effectivePolicy.rules.maxAutoRepliesPerDay) {
        throw deliveryConflict('AUTO_REPLY_DAILY_LIMIT',
          'Достигнут дневной лимит автоответов канала.'
        );
      }
    }

    const auth = await this.loadIntegrationAuth(
      organizationId,
      thread.integrationId
    );
    if (via === 'AUTO_WORKER' && !auth.canAutomate) {
      throw new ConflictException(
        'Площадка не поддерживает выбранный режим ответа.'
      );
    }

    const adapter = this.adapterFor(auth.platform);
    const idempotencyKey =
      params.idempotencyKey ?? `draft:${draft.id}:r${draft.revision}`;

    await verifyConsent();
    // Reserve the conversation target and exact approved draft in one database transaction.
    const claim = await this.repo.claimDelivery({
        organizationId,
        threadId: thread.id,
        draftId: draft.id,
        integrationId: thread.integrationId,
        platform: thread.platform,
        idempotencyKey,
        actionType: 'REPLY',
        sentText: exactText,
        sentDigest: recomputedDigest,
        draftRevision: draft.revision,
        initiatedVia: via,
        initiatedByUserId: actorUserId,
        policyRevision: effectivePolicy.policyRevision,
    });
    if (claim.outcome === 'duplicate') {
      return { duplicatePrevented: true, delivery: claim.delivery, draft: await this.repo.findDraftById(organizationId, claim.delivery.draftId) };
    }
    if (claim.outcome === 'pending') throw deliveryConflict('COMMENT_REPLY_PENDING', 'В этой ветке уже есть незавершённая отправка.');
    if (claim.outcome === 'answered') throw deliveryConflict('COMMENT_TARGET_ANSWERED', 'На этот комментарий уже ответили.');
    if (claim.outcome === 'target_changed') throw deliveryConflict('COMMENT_TARGET_CHANGED', 'Комментарий изменился перед отправкой.');
    if (claim.outcome === 'key_conflict') throw deliveryConflict('COMMENT_IDEMPOTENCY_CONFLICT', 'Ключ отправки уже использован для другого ответа.');
    if (claim.outcome !== 'claimed') throw deliveryConflict('COMMENT_DRAFT_CHANGED', 'Черновик изменился перед отправкой.');
    const { delivery } = claim;

    let dispatchStarted = false;
    try {
      await verifyConsent();
      dispatchStarted = true;
      const result = await adapter.replyToComment(auth, {
        externalPostId: thread.externalPostId,
        externalThreadId: thread.externalThreadId,
        parentExternalCommentId: draft.targetExternalCommentId,
        text: exactText,
        idempotencyKey,
        postUrl: thread.externalPostUrl,
        rawMetadata:
          (targetMsg?.rawMetadataJson as Record<string, unknown> | null) ??
          undefined,
      });

      await this.repo.updateDelivery(organizationId, delivery.id, {
        status: 'SENT',
        externalReplyId: result.externalReplyId,
        externalReplyUrl:
          result.externalReplyUrl ?? thread.externalThreadUrl ?? null,
        completedAt: new Date(),
      });

      await this.repo.updateDraft(organizationId, draft.id, {
        status: 'SENT',
        scheduledSendAt: null,
      });

      const direction =
        via === 'AUTO_WORKER'
          ? 'OUTBOUND_CF_AUTO'
          : draft.source === 'MANUAL_OWNER'
          ? 'OUTBOUND_CF_MANUAL'
          : 'OUTBOUND_CF_ASSISTED';

      if (result.externalReplyId) {
        await this.repo.upsertMessage({
          organizationId,
          threadId: thread.id,
          integrationId: thread.integrationId,
          platform: thread.platform,
          externalCommentId: result.externalReplyId,
          parentExternalCommentId: draft.targetExternalCommentId,
          direction,
          authorExternalId: auth.internalId,
          authorHandle: auth.profile,
          authorName: auth.name,
          isChannelOwner: true,
          bodyText: exactText,
          bodyHash: computeCommentHash(exactText),
          externalUrl:
            result.externalReplyUrl ?? thread.externalThreadUrl ?? null,
          publishedAt: new Date(),
        });
      }

      await this.repo.recordAnsweredThread(organizationId, thread.id, {
        latestCommentAt: claim.latestCommentAt,
        latestCommentHash: claim.latestCommentHash,
      }, {
        ownerReplyCount: { increment: 1 },
        ...(via === 'AUTO_WORKER' ? { autoReplyCount: { increment: 1 } } : {}),
      });

      await this.repo.writeAuditLog({
        organizationId,
        integrationId: thread.integrationId,
        threadId: thread.id,
        draftId: draft.id,
        deliveryId: delivery.id,
        action: 'REPLY_SENT',
        actorType:
          via === 'AUTO_WORKER'
            ? 'AUTO_WORKER'
            : via === 'MCP'
            ? 'MCP_AGENT'
            : via === 'TELEGRAM'
            ? 'TELEGRAM_USER'
            : 'USER',
        actorUserId,
        detailsJson: {
          externalReplyId: result.externalReplyId,
          via,
          policyRevision: effectivePolicy.policyRevision,
        },
      });

      return {
        duplicatePrevented: false,
        delivery: await this.repo.findDeliveryById(organizationId, delivery.id),
        draft: await this.repo.findDraftById(organizationId, draft.id),
      };
    } catch (err) {
      const providerErr = err instanceof CommentProviderError ? err : null;
      // Unknown transport and persistence failures may follow a successful remote write.
      const isUncertain = dispatchStarted && (
        !providerErr ||
        Boolean(providerErr.options?.uncertain) ||
        (providerErr.options?.httpStatus ?? 0) >= 500);

      await this.repo.updateDelivery(organizationId, delivery.id, {
        status: isUncertain ? 'UNCERTAIN' : 'FAILED',
        providerErrorCode:
          providerErr?.options?.providerErrorCode ??
          providerErr?.code ??
          'UNKNOWN_ERROR',
        providerErrorMessage: (err as Error)?.message ?? String(err),
        completedAt: isUncertain ? null : new Date(),
      });

      await this.repo.updateDraft(organizationId, draft.id, {
        status: isUncertain ? 'UNCERTAIN' : 'FAILED',
      });

      await this.repo.updateThread(organizationId, thread.id, {
        status: 'ERROR',
      });

      await this.repo.writeAuditLog({
        organizationId,
        integrationId: thread.integrationId,
        threadId: thread.id,
        draftId: draft.id,
        deliveryId: delivery.id,
        action: isUncertain ? 'REPLY_UNCERTAIN' : 'REPLY_FAILED',
        actorType: via === 'AUTO_WORKER' ? 'AUTO_WORKER' : 'USER',
        actorUserId,
        detailsJson: {
          code: providerErr?.code ?? 'UNKNOWN_ERROR',
          message: (err as Error)?.message ?? String(err),
        },
      });

      return {
        duplicatePrevented: false,
        uncertain: isUncertain,
        error: (err as Error)?.message ?? String(err),
        delivery: await this.repo.findDeliveryById(organizationId, delivery.id),
        draft: await this.repo.findDraftById(organizationId, draft.id),
      };
    }
  }

  /**
   * Reconciles an UNCERTAIN delivery (e.g., after a network timeout) by checking
   * the remote platform thread BEFORE ever permitting a retry.
   */
  async reconcileDelivery(
    organizationId: string,
    actorUserId: string | null,
    deliveryId: string
  ) {
    const delivery = await this.repo.findDeliveryById(
      organizationId,
      deliveryId
    );
    if (!delivery) throw new NotFoundException('Запись доставки не найдена.');
    if (delivery.status !== 'UNCERTAIN') {
      return { delivery, status: delivery.status, changed: false };
    }

    const thread = await this.repo.findThreadById(
      organizationId,
      delivery.threadId
    );
    if (!thread) throw new NotFoundException('Ветка не найдена.');

    const auth = await this.loadIntegrationAuth(
      organizationId,
      thread.integrationId
    );
    const adapter = this.adapterFor(auth.platform);
    const postRef: RemotePostRef = {
      externalPostId: thread.externalPostId,
      url: thread.externalPostUrl,
    };

    const result = adapter.listThread
      ? await adapter.listThread(auth, postRef, thread.externalThreadId)
      : await adapter.listComments(auth, postRef);

    const targetHash = computeCommentHash(delivery.sentText);
    const match = result.comments.find(
      (item) =>
        item.isChannelOwner &&
        item.externalThreadId === thread.externalThreadId &&
        item.remoteState !== 'DELETED' &&
        computeCommentHash(item.bodyText) === targetHash
    );

    if (match) {
      await this.repo.updateDelivery(organizationId, delivery.id, {
        status: 'RECONCILED_SENT',
        externalReplyId: match.externalCommentId,
        externalReplyUrl: match.externalUrl ?? thread.externalThreadUrl ?? null,
        reconciledAt: new Date(),
        completedAt: new Date(),
      });
      await this.repo.updateDraft(organizationId, delivery.draftId, {
        status: 'SENT',
      });
      const target = thread.drafts.find((draft) => draft.id === delivery.draftId);
      const latest = [...thread.messages].reverse().find((message) =>
        message.direction === 'INBOUND_VIEWER' && message.remoteState !== 'DELETED');
      // Reconciliation can take place after a fresh viewer reply has arrived.
      // Complete the older delivery without closing the new question.
      if (target && latest?.externalCommentId === target.targetExternalCommentId &&
          latest.bodyHash === target.targetCommentHash) {
        await this.repo.recordAnsweredThread(organizationId, thread.id, {
          latestCommentAt: thread.latestCommentAt,
          latestCommentHash: thread.latestCommentHash,
        });
      }
      await this.repo.writeAuditLog({
        organizationId,
        integrationId: thread.integrationId,
        threadId: thread.id,
        draftId: delivery.draftId,
        deliveryId: delivery.id,
        action: 'DELIVERY_RECONCILED_SENT',
        actorType: 'USER',
        actorUserId,
        detailsJson: { externalReplyId: match.externalCommentId },
      });
      return {
        delivery: await this.repo.findDeliveryById(organizationId, delivery.id),
        status: 'RECONCILED_SENT',
        changed: true,
        duplicatePrevented: true,
      };
    }

    // A partial post page or an events-only provider cannot prove non-delivery.
    if (result.hasMore !== false || result.nextCursor || result.unavailableReason || !adapter.listThread) {
      return {
        delivery,
        status: 'UNCERTAIN',
        changed: false,
        safeToRetry: false,
      };
    }
    await this.repo.updateDelivery(organizationId, delivery.id, {
      status: 'RECONCILED_ABSENT',
      reconciledAt: new Date(),
    });
    await this.repo.updateDraft(organizationId, delivery.draftId, {
      status: 'FAILED',
    });
    await this.repo.writeAuditLog({
      organizationId,
      integrationId: thread.integrationId,
      threadId: thread.id,
      draftId: delivery.draftId,
      deliveryId: delivery.id,
      action: 'DELIVERY_RECONCILED_ABSENT',
      actorType: 'USER',
      actorUserId,
    });
    return {
      delivery: await this.repo.findDeliveryById(organizationId, delivery.id),
      status: 'RECONCILED_ABSENT',
      changed: true,
      safeToRetry: true,
    };
  }
}
