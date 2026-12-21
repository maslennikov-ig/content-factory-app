import { Injectable, Logger, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { TelegramUpdatesService } from '@contentfactory/nestjs-libraries/integrations/telegram.updates.service';
import { isYouTubeDataRestricted } from '../../integrations/youtube-data-policy';
import { AudienceCommentsRepository } from '../audience-comments.repository';
import { AudienceCommentsPolicyService } from '../audience-comments-policy.service';
import { AudienceCommentsDeliveryService } from '../audience-comments-delivery.service';
import { AudienceCommentsSyncService } from '../audience-comments-sync.service';
import { commentDraftAllowed, isCurrentGrant } from '../audience-comments-consent';
import {
  COMMENT_CATEGORY_LABELS_RU,
  type CommentCategory,
  type CommentPolicyRules,
} from '../audience-comments.types';

export interface TelegramBotSenderPort {
  sendMessage(
    chatId: string,
    text: string,
    options?: {
      parse_mode?: 'HTML' | 'Markdown';
      reply_markup?: {
        inline_keyboard: Array<
          Array<{ text: string; callback_data?: string; url?: string }>
        >;
      };
      disable_web_page_preview?: boolean;
    }
  ): Promise<{ message_id: number }>;
  editMessageText(
    text: string,
    options: {
      chat_id: string;
      message_id: number;
      reply_markup?: {
        inline_keyboard: Array<
          Array<{ text: string; callback_data?: string; url?: string }>
        >;
      };
      disable_web_page_preview?: boolean;
    }
  ): Promise<unknown>;
  answerCallbackQuery(
    callbackQueryId: string,
    options?: { text?: string; show_alert?: boolean }
  ): Promise<unknown>;
}

export type TelegramCommentAction =
  | 'send'
  | 'edit'
  | 'regen'
  | 'skip';

export function parseTelegramCommentCallback(data?: string): {
  action: TelegramCommentAction;
  draftId: string;
  revision: number;
} | null {
  if (!data || !data.startsWith('cf_cmt:')) return null;
  const parts = data.split(':');
  if (parts.length < 4) return null;
  const [, action, draftId, revStr] = parts;
  if (!['send', 'edit', 'regen', 'skip'].includes(action)) return null;
  const revision = Number(revStr);
  if (!draftId || !Number.isFinite(revision)) return null;
  return {
    action: action as TelegramCommentAction,
    draftId,
    revision,
  };
}

export function isInTelegramQuietHours(
  params: {
    quietHoursEnabled: boolean;
    quietHoursStartHour: number;
    quietHoursEndHour: number;
  },
  now: Date
): boolean {
  if (!params.quietHoursEnabled) return false;
  const hour = now.getUTCHours();
  const start = params.quietHoursStartHour;
  const end = params.quietHoursEndHour;
  if (start === end) return false;
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

/**
 * Owner-facing Telegram approval cards for audience comments.
 * Strictly separated from audience-facing Telegram discussion-group replies.
 */
@Injectable()
export class AudienceCommentsTelegramService {
  private readonly logger = new Logger(AudienceCommentsTelegramService.name);
  // Bounded pending-edit map keyed by `${chatId}:${telegramUserId}` -> draft awaiting edited reply text.
  private readonly pendingEdits = new Map<
    string,
    { organizationId: string; draftId: string; revision: number; expiresAt: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: AudienceCommentsRepository,
    private readonly policy: AudienceCommentsPolicyService,
    private readonly delivery: AudienceCommentsDeliveryService,
    private readonly sync: AudienceCommentsSyncService,
    @Optional() private readonly telegramUpdates?: TelegramUpdatesService
  ) {
    this.telegramUpdates?.registerAudienceCommentsHandler({
      handleCallback: async (bot, action) => {
        const sender = bot as TelegramBotSenderPort;
        const binding = await this.resolveDraftOrganizationByCard(
          action.chatId,
          action.messageId
        );
        if (!binding) {
          await sender.answerCallbackQuery(action.callbackQueryId, {
            text: 'Черновик не найден или устарел.',
            show_alert: true,
          });
          return;
        }
        await this.handleCallback(sender, {
          callbackQueryId: action.callbackQueryId,
          chatId: action.chatId,
          messageId: Number(action.messageId),
          fromTelegramUserId: action.fromUserId,
          data: action.data,
          organizationId: binding.organizationId,
        });
      },
      handleDiscussionReply: async (action, channelChatId, channelMessageId, context) => {
        if (!action.text) return;
        const integration =
          await this.resolveTelegramIntegrationByChannelChat(channelChatId);
        if (!integration) return;
        const { organizationId, id: integrationId } = integration;
        if (!(await this.policy.getIntake(organizationId, integrationId, 'telegram')).enabled) return;
        const externalCommentId = `${action.discussionChatId}:${action.discussionMessageId}`;
        const parentExternalCommentId = `${action.discussionChatId}:${action.parentDiscussionMessageId}`;
        // A top-level comment starts a new conversation. Only replies to
        // an already known comment inherit that comment's conversation.
        // On repeated updates preserve the conversation recorded originally.
        const existingMessage = await this.repo.findMessageByExternalId(
          organizationId, integrationId, externalCommentId
        );
        const parentMessage = existingMessage ?? await this.repo.findMessageByExternalId(
          organizationId, integrationId, parentExternalCommentId
        );
        const knownThread = parentMessage
          ? await this.repo.findThreadById(organizationId, parentMessage.threadId)
          : null;
        const trackedPost = await this.prisma.analyticsTrackedPost.findFirst({
          where: {
            organizationId,
            integrationId,
            externalPostId: channelMessageId,
          },
        });
        const publishedAt = context?.publishedAt ?? existingMessage?.publishedAt ?? new Date();
        const ingested = await this.sync.ingestRemoteComment(
          organizationId,
          integrationId,
          'telegram',
          {
            externalPostId: knownThread?.externalPostId ?? trackedPost?.externalPostId ?? channelMessageId,
            trackedPostId: trackedPost?.id ?? knownThread?.trackedPostId,
            postId: trackedPost?.postId ?? knownThread?.postId,
            title: trackedPost?.title ?? knownThread?.postTitle,
            captionExcerpt: trackedPost?.excerpt ?? knownThread?.postCaptionExcerpt,
            thumbnailUrl: null,
            format: trackedPost?.format ?? 'telegram_post',
            url: trackedPost?.externalUrl ?? knownThread?.externalPostUrl,
            publishedAt: trackedPost?.publishedAt ?? knownThread?.postPublishedAt,
          },
          {
            externalCommentId,
            externalThreadId: knownThread?.externalThreadId ?? externalCommentId,
            parentExternalCommentId,
            authorExternalId: action.authorId ?? null,
            authorHandle: action.authorHandle ?? null,
            authorName: action.authorName ?? action.authorHandle ?? null,
            authorAvatarUrl: null,
            isChannelOwner: context?.senderChatId === channelChatId,
            isBotOrAutomated: context?.isBot || Boolean(context?.senderChatId),
            bodyText: action.text,
            remoteState: action.isEdit ? 'EDITED' : 'VISIBLE',
            likeCount: null,
            replyCount: null,
            externalUrl: null,
            publishedAt,
            editedAt: action.isEdit ? context?.editedAt ?? new Date() : null,
            rawMetadata: { discussionChatId: action.discussionChatId },
          },
          { isHistoricalBackfill: false }
        );
        if (ingested.needsProcessing && !action.isEdit && context?.publishedAt) {
          await this.sync.processIncomingThreadPolicy(organizationId, ingested.threadId, {
            onDraftReady: (payload) => this.notifyDraftReady(payload),
          });
        }
      },
      handlePendingEdit: async (bot, message) => {
        if (
          !message.text ||
          message.chat?.id == null ||
          message.from?.id == null
        ) {
          return false;
        }
        return this.handlePendingEditText(bot as TelegramBotSenderPort, {
          chatId: String(message.chat.id),
          fromTelegramUserId: String(message.from.id),
          text: message.text,
        });
      },
    });
  }

  private async resolveDraftOrganizationByCard(
    telegramChatId: string,
    telegramMessageId: string
  ) {
    return this.prisma.audienceCommentDraft.findFirst({
      where: { telegramChatId, telegramMessageId },
      select: { organizationId: true },
    });
  }

  private async resolveTelegramIntegrationByChannelChat(channelChatId: string) {
    if (!/^-100\d+$/.test(channelChatId) || !Number.isSafeInteger(Number(channelChatId))) return null;
    const idCandidates = [channelChatId, channelChatId.slice(4)];
    const matches = await this.prisma.integration.findMany({
      where: {
        providerIdentifier: 'telegram',
        deletedAt: null,
        disabled: false,
        OR: [{ internalId: { in: idCandidates } }, { token: channelChatId }],
      },
      select: { id: true, organizationId: true, internalId: true, token: true },
      take: 2,
    });
    if (matches.length !== 1) return null;
    const match = matches[0];
    // The token of the native Telegram integration is the numeric chat ID.
    // A conflicting numeric identity or a stories-only integration can never
    // be used to route a channel's comments into a workspace.
    if (/^(business|story-relay):/.test(match.token) || /^(business|story-relay):/.test(match.internalId)) return null;
    if (/^-?\d+$/.test(match.token) && match.token !== channelChatId) return null;
    if (/^-?\d+$/.test(match.internalId) && !idCandidates.includes(match.internalId)) return null;
    return match;
  }

  async notifyDraftReady(payload: { organizationId: string; threadId: string; draftId: string }): Promise<void> {
    const bot = this.telegramUpdates?.getAudienceCommentsBot();
    if (!bot) return;
    try {
      await this.sendApprovalCard(payload.organizationId, payload.draftId, bot as TelegramBotSenderPort, new Date(), true);
    } catch {
      // The draft is already persisted. Telegram egress must not turn a
      // successful comment sync into failed ingestion or another generation.
      this.logger.warn('Telegram comment approval card could not be sent.');
    }
  }

  buildApprovalCardContent(params: {
    platform: string;
    channelName: string;
    postTitle?: string | null;
    postUrl?: string | null;
    authorName: string;
    commentText: string;
    draftText: string;
    category?: string | null;
    isPotentialLead?: boolean;
    escalationReason?: string | null;
    draftId: string;
    revision: number;
    appBaseUrl?: string;
    threadId: string;
  }) {
    const appBase = (
      params.appBaseUrl ||
      process.env.FRONTEND_URL ||
      'https://factory.aidevteam.ru'
    ).replace(/\/+$/, '');
    const openUrl = `${appBase}/comments?thread=${encodeURIComponent(params.threadId)}`;
    const catLabel = params.category
      ? COMMENT_CATEGORY_LABELS_RU[params.category as CommentCategory] ?? params.category
      : 'Комментарий';

    const lines = [
      `Комментарий · ${params.platform} (${params.channelName})`,
      params.postTitle ? `Публикация: ${params.postTitle}` : null,
      params.postUrl ? `Ссылка: ${params.postUrl}` : null,
      `Категория: ${catLabel}${params.isPotentialLead ? ' · Потенциальный клиент' : ''}`,
      params.escalationReason ? `Внимание: ${params.escalationReason}` : null,
      '',
      `${params.authorName}:`,
      params.commentText.slice(0, 700),
      '',
      `Предложенный ответ (v${params.revision}):`,
      params.draftText.slice(0, 900),
    ].filter((l) => l !== null);

    return {
      text: lines.join('\n'),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: 'Отправить',
              callback_data: `cf_cmt:send:${params.draftId}:${params.revision}`,
            },
            {
              text: 'Изменить',
              callback_data: `cf_cmt:edit:${params.draftId}:${params.revision}`,
            },
          ],
          [
            {
              text: 'Другой вариант',
              callback_data: `cf_cmt:regen:${params.draftId}:${params.revision}`,
            },
            {
              text: 'Пропустить',
              callback_data: `cf_cmt:skip:${params.draftId}:${params.revision}`,
            },
          ],
          [
            {
              text: 'Открыть в Контент-заводе',
              url: openUrl,
            },
          ],
        ],
      },
    };
  }

  async sendApprovalCard(
    organizationId: string,
    draftId: string,
    bot: TelegramBotSenderPort,
    now: Date = new Date(),
    automatic = false
  ) {
    const draft = await this.repo.findDraftById(organizationId, draftId);
    if (!draft) return { sent: false, reason: 'DRAFT_NOT_FOUND' };
    if (!['PROPOSED', 'EDITED'].includes(draft.status)) {
      return { sent: false, reason: 'DRAFT_NOT_PENDING' };
    }
    if (automatic && (draft.telegramChatId || draft.telegramMessageId)) {
      return { sent: false, reason: 'CARD_ALREADY_SENT' };
    }
    const thread = await this.repo.findThreadById(organizationId, draft.threadId);
    if (!thread) return { sent: false, reason: 'THREAD_NOT_FOUND' };
    const restricted = isYouTubeDataRestricted(thread.platform);
    const consent = restricted ? await this.repo.getYouTubeConsent(organizationId, draft.integrationId) : null;
    if (restricted && (!consent?.telegram || !consent.telegramChatId ||
        !isCurrentGrant(draft.createdAt, consent.telegramGrantedAt) || !commentDraftAllowed(draft, consent))) {
      return { sent: false, reason: 'DATA_RESTRICTED' };
    }
    if (automatic && (!thread.unanswered || thread.isHistoricalBackfill || thread.deletedRemoteAt)) {
      return { sent: false, reason: 'THREAD_NOT_PENDING' };
    }
    if (automatic && !(await this.policy.getIntake(organizationId, draft.integrationId, thread.platform)).enabled) {
      return { sent: false, reason: 'INTAKE_DISABLED' };
    }

    const effective = await this.policy.resolveEffectivePolicy(organizationId, {
      integrationId: draft.integrationId,
      trackedPostId: thread.trackedPostId,
    });
    const tgCfg = effective.rules.telegramNotifications;
    if (automatic && (effective.mode === 'MANUAL' || effective.paused ||
        !['AI_SEMI_AUTO', 'AI_AUTO'].includes(draft.source))) {
      return { sent: false, reason: 'AUTOMATION_DISABLED' };
    }
    if (tgCfg.mode !== 'IMMEDIATE' && tgCfg.mode !== 'PRIORITY_ONLY') {
      return { sent: false, reason: `MODE_${tgCfg.mode}` };
    }
    if (
      tgCfg.mode === 'PRIORITY_ONLY' &&
      (restricted ? !(Array.isArray(draft.warningsJson) && draft.warningsJson.length) :
        !thread.isPotentialLead && thread.status !== 'ESCALATED' && !['HIGH', 'URGENT'].includes(thread.priority))
    ) {
      return { sent: false, reason: 'BELOW_PRIORITY_THRESHOLD' };
    }
    if (isInTelegramQuietHours(tgCfg, now)) {
      return { sent: false, reason: 'QUIET_HOURS' };
    }

    const destination = restricted && consent?.telegramChatId
      ? await this.resolveConsentedDestination(organizationId, tgCfg, consent.telegramChatId)
      : await this.resolveNotificationDestination(organizationId, tgCfg);
    if ('reason' in destination) return { sent: false, reason: destination.reason };
    const { chatId } = destination;
    if (restricted && chatId !== consent?.telegramChatId) {
      return { sent: false, reason: 'DATA_RESTRICTED' };
    }

    const integration = await this.prisma.integration.findFirst({
      where: { id: thread.integrationId, organizationId },
      select: { name: true },
    });

    const card = this.buildApprovalCardContent({
      platform: thread.platform,
      channelName: integration?.name ?? thread.platform,
      postTitle: thread.postTitle,
      postUrl: thread.externalPostUrl,
      authorName:
        thread.externalAuthorName || thread.externalAuthorHandle || 'Зритель',
      commentText: thread.latestCommentText ?? '',
      draftText: draft.currentText,
      category: restricted ? null : thread.category,
      isPotentialLead: !restricted && thread.isPotentialLead,
      escalationReason: restricted ? null : thread.escalationReason,
      draftId: draft.id,
      revision: draft.revision,
      threadId: thread.id,
    });

    if (restricted) {
      const current = await this.repo.getYouTubeConsent(organizationId, draft.integrationId);
      if (!current.telegram || current.telegramChatId !== chatId || !isCurrentGrant(draft.createdAt, current.telegramGrantedAt) ||
          !commentDraftAllowed(draft, current)) return { sent: false, reason: 'DATA_RESTRICTED' };
    }
    const sent = await bot.sendMessage(chatId, card.text, {
      reply_markup: card.replyMarkup,
      disable_web_page_preview: true,
    });

    await this.repo.updateDraft(organizationId, draft.id, {
      telegramChatId: String(chatId),
      telegramMessageId: String(sent.message_id),
    });

    return { sent: true, chatId: String(chatId), messageId: sent.message_id };
  }

  private async isAuthorizedActor(
    organizationId: string,
    telegramUserId: string,
    integrationId: string,
    trackedPostId?: string | null,
    requireAllowlist = false
  ): Promise<{ authorized: boolean; userId: string | null }> {
    const effective = await this.policy.resolveEffectivePolicy(organizationId, {
      integrationId,
      trackedPostId,
    });
    const allowlist = effective.rules.telegramNotifications.allowedTelegramUserIds;
    if (requireAllowlist && allowlist.length && !allowlist.includes(String(telegramUserId))) return { authorized: false, userId: null };
    return this.authorizeBoundActor(organizationId, telegramUserId, requireAllowlist ? [String(telegramUserId)] : allowlist);
  }

  private async authorizeBoundActor(
    organizationId: string,
    telegramUserId: string,
    allowlist: string[]
  ): Promise<{ authorized: boolean; userId: string | null }> {
    if (allowlist.length > 0 && !allowlist.includes(String(telegramUserId))) {
      return { authorized: false, userId: null };
    }

    const users = await this.prisma.user.findMany({
      where: {
        telegramChatId: String(telegramUserId),
        organizations: { some: { organizationId, role: { in: ['EDITOR', 'ADMIN', 'SUPERADMIN'] } } },
      },
      include: {
        organizations: {
          where: {
            organizationId,
            role: { in: ['EDITOR', 'ADMIN', 'SUPERADMIN'] },
          },
          select: { role: true },
        },
      },
      take: 2,
    });
    if (users.length !== 1 || !users[0].organizations.length) {
      return { authorized: false, userId: null };
    }
    return { authorized: true, userId: users[0].id };
  }

  private async resolveNotificationDestination(
    organizationId: string,
    config: CommentPolicyRules['telegramNotifications']
  ): Promise<{ chatId: string } | { reason: 'NO_DESTINATION_CHAT' | 'UNAUTHORIZED_DESTINATION' }> {
    // Comment data may only leave the workspace for its configured, bound
    // private chat, or a single explicitly allowlisted bound admin.
    let chatId = config.chatId?.trim() || '';
    if (!chatId && config.allowedTelegramUserIds.length > 0) {
      const admins = await this.prisma.userOrganization.findMany({
        where: {
          organizationId,
          role: { in: ['ADMIN', 'SUPERADMIN'] },
          user: { telegramChatId: { in: config.allowedTelegramUserIds } },
        },
        include: { user: { select: { telegramChatId: true } } },
        take: 2,
      });
      chatId = admins.length === 1 ? admins[0].user.telegramChatId ?? '' : '';
    }
    if (!/^[1-9]\d*$/.test(chatId)) return { reason: 'NO_DESTINATION_CHAT' };
    const recipient = await this.authorizeBoundActor(
      organizationId, chatId, config.allowedTelegramUserIds
    );
    return recipient.authorized ? { chatId } : { reason: 'UNAUTHORIZED_DESTINATION' };
  }

  private async resolveConsentedDestination(
    organizationId: string,
    config: CommentPolicyRules['telegramNotifications'],
    chatId: string
  ): Promise<{ chatId: string } | { reason: 'DATA_RESTRICTED' | 'UNAUTHORIZED_DESTINATION' }> {
    if ((config.chatId?.trim() && config.chatId.trim() !== chatId) ||
        (config.allowedTelegramUserIds.length && !config.allowedTelegramUserIds.includes(chatId))) {
      return { reason: 'DATA_RESTRICTED' };
    }
    const recipient = await this.authorizeBoundActor(organizationId, chatId, [chatId]);
    return recipient.authorized ? { chatId } : { reason: 'UNAUTHORIZED_DESTINATION' };
  }

  async handleCallback(
    bot: TelegramBotSenderPort,
    params: {
      callbackQueryId: string;
      chatId: string;
      messageId: number;
      fromTelegramUserId: string;
      data: string;
      organizationId: string;
    }
  ) {
    const parsed = parseTelegramCommentCallback(params.data);
    if (!parsed) return { handled: false };

    const draft = await this.repo.findDraftById(
      params.organizationId,
      parsed.draftId
    );
    if (!draft) {
      await bot.answerCallbackQuery(params.callbackQueryId, {
        text: 'Черновик не найден или недоступен.',
        show_alert: true,
      });
      return { handled: true, ok: false, reason: 'DRAFT_NOT_FOUND' };
    }

    const thread = await this.repo.findThreadById(params.organizationId, draft.threadId);
    const restricted = isYouTubeDataRestricted(thread?.platform);
    const consent = restricted ? await this.repo.getYouTubeConsent(params.organizationId, draft.integrationId) : null;
    if (restricted && (!consent?.telegram || consent.telegramChatId !== params.chatId ||
        consent.telegramChatId !== params.fromTelegramUserId || !isCurrentGrant(draft.createdAt, consent.telegramGrantedAt) ||
        !commentDraftAllowed(draft, consent))) {
      await bot.answerCallbackQuery(params.callbackQueryId, {
        text: 'Эта карточка больше недоступна. Откройте комментарии в Контент-заводе.',
        show_alert: true,
      });
      return { handled: true, ok: false, reason: 'DATA_RESTRICTED' };
    }
    const auth = await this.isAuthorizedActor(
      params.organizationId,
      params.fromTelegramUserId,
      draft.integrationId,
      thread?.trackedPostId,
      restricted
    );
    if (!auth.authorized) {
      await bot.answerCallbackQuery(params.callbackQueryId, {
        text: 'Недостаточно прав для согласования этого ответа.',
        show_alert: true,
      });
      await this.repo.writeAuditLog({
        organizationId: params.organizationId,
        integrationId: draft.integrationId,
        threadId: draft.threadId,
        draftId: draft.id,
        action: 'TELEGRAM_UNAUTHORIZED_ACTION_BLOCKED',
        actorType: 'TELEGRAM_USER',
        detailsJson: { telegramUserId: params.fromTelegramUserId, action: parsed.action },
      });
      return { handled: true, ok: false, reason: 'UNAUTHORIZED' };
    }

    if (!thread || draft.telegramChatId !== params.chatId ||
        draft.telegramMessageId !== String(params.messageId) ||
        params.chatId !== params.fromTelegramUserId ||
        draft.revision !== parsed.revision ||
        !['PROPOSED', 'EDITED'].includes(draft.status)) {
      await bot.answerCallbackQuery(params.callbackQueryId, {
        text: 'Черновик изменился или карточка устарела.',
        show_alert: true,
      });
      return { handled: true, ok: false, reason: 'STALE_CARD' };
    }

    if (restricted) {
      const current = await this.repo.getYouTubeConsent(params.organizationId, draft.integrationId);
      if (!current.telegram || current.telegramChatId !== params.chatId || !isCurrentGrant(draft.createdAt, current.telegramGrantedAt) ||
          !commentDraftAllowed(draft, current)) return { handled: true, ok: false, reason: 'DATA_RESTRICTED' };
    }

    if (parsed.action === 'send') {
      const approved = await this.delivery.approveDraft(
        params.organizationId,
        auth.userId,
        'TELEGRAM',
        draft.id,
        parsed.revision
      );
      const result = await this.delivery.sendApprovedDraft(
        params.organizationId,
        auth.userId,
        'TELEGRAM',
        {
          draftId: draft.id,
          expectedDigest: approved?.approvedDigest ?? undefined,
        }
      );
      const statusText = result.duplicatePrevented
        ? 'Ответ уже был отправлен ранее (дубликат предотвращён).'
        : result.delivery?.status === 'SENT'
        ? 'Ответ отправлен на платформу.'
        : `Статус отправки: ${result.delivery?.status ?? 'ошибка'}.`;
      await bot.answerCallbackQuery(params.callbackQueryId, { text: statusText });
      await bot
        .editMessageText(statusText, {
          chat_id: params.chatId,
          message_id: params.messageId,
          disable_web_page_preview: true,
        })
        .catch((err) => this.logger.warn(`Failed to update Telegram card: ${err}`));
      return { handled: true, ok: true, action: 'send', result };
    }

    if (parsed.action === 'skip') {
      await this.delivery.dismissDraft(
        params.organizationId,
        auth.userId,
        'TELEGRAM',
        draft.id,
        'Пропущено из Telegram'
      );
      await this.repo.updateThread(params.organizationId, draft.threadId, {
        status: 'SKIPPED',
        unread: false,
      });
      await bot.answerCallbackQuery(params.callbackQueryId, {
        text: 'Ответ пропущен.',
      });
      await bot
        .editMessageText('Комментарий пропущен (решение синхронизировано).', {
          chat_id: params.chatId,
          message_id: params.messageId,
        })
        .catch(() => undefined);
      return { handled: true, ok: true, action: 'skip' };
    }

    if (parsed.action === 'edit') {
      this.pendingEdits.set(`${params.chatId}:${params.fromTelegramUserId}`, {
        organizationId: params.organizationId,
        draftId: draft.id,
        revision: parsed.revision,
        expiresAt: Date.now() + 15 * 60_000,
      });
      await bot.answerCallbackQuery(params.callbackQueryId, {
        text: 'Пришлите новый текст ответа следующим сообщением.',
      });
      await bot.sendMessage(
        params.chatId,
        `Пришлите изменённый текст для черновика ${draft.id} (v${parsed.revision}):`
      );
      return { handled: true, ok: true, action: 'edit_requested' };
    }

    if (parsed.action === 'regen') {
      const next = await this.sync.generateDraftForThread(
        params.organizationId,
        draft.threadId,
        {
          source: 'AI_ON_DEMAND',
          extraInstruction: 'Suggest a different, shorter, more natural reply.',
          forceDraft: true,
        }
      );
      await bot.answerCallbackQuery(params.callbackQueryId, {
        text: next?.draftCreated
          ? 'Новый вариант подготовлен.'
          : 'Не удалось сформировать новый вариант.',
      });
      if (next && 'draft' in next && next.draft?.id) {
        await this.sendApprovalCard(params.organizationId, next.draft.id, bot);
      }
      return { handled: true, ok: true, action: 'regen', next };
    }

    return { handled: false };
  }

  async handlePendingEditText(
    bot: TelegramBotSenderPort,
    params: {
      chatId: string;
      fromTelegramUserId: string;
      text: string;
    }
  ): Promise<boolean> {
    const key = `${params.chatId}:${params.fromTelegramUserId}`;
    const pending = this.pendingEdits.get(key);
    if (!pending) return false;
    if (pending.expiresAt < Date.now()) {
      this.pendingEdits.delete(key);
      return false;
    }
    this.pendingEdits.delete(key);

    const draft = await this.repo.findDraftById(
      pending.organizationId,
      pending.draftId
    );
    if (!draft) return true;

    const thread = await this.repo.findThreadById(pending.organizationId, draft.threadId);
    const restricted = isYouTubeDataRestricted(thread?.platform);
    const consent = restricted ? await this.repo.getYouTubeConsent(pending.organizationId, draft.integrationId) : null;
    if (restricted && (!consent?.telegram || consent.telegramChatId !== params.chatId || consent.telegramChatId !== params.fromTelegramUserId ||
        !isCurrentGrant(draft.createdAt, consent.telegramGrantedAt) || !commentDraftAllowed(draft, consent))) {
      await bot.sendMessage(params.chatId, 'Эта карточка больше недоступна. Откройте комментарии в Контент-заводе.');
      return true;
    }
    const auth = await this.isAuthorizedActor(
      pending.organizationId,
      params.fromTelegramUserId,
      draft.integrationId,
      thread?.trackedPostId,
      restricted
    );
    if (!auth.authorized) {
      await bot.sendMessage(params.chatId, 'Недостаточно прав для изменения черновика.');
      return true;
    }
    if (!thread || draft.telegramChatId !== params.chatId ||
        params.chatId !== params.fromTelegramUserId || draft.revision !== pending.revision ||
        !['PROPOSED', 'EDITED'].includes(draft.status)) {
      await bot.sendMessage(params.chatId, 'Черновик изменился или карточка устарела.');
      return true;
    }

    if (restricted) {
      const current = await this.repo.getYouTubeConsent(pending.organizationId, draft.integrationId);
      if (!current.telegram || current.telegramChatId !== params.chatId || !isCurrentGrant(draft.createdAt, current.telegramGrantedAt) ||
          !commentDraftAllowed(draft, current)) return true;
    }
    const updated = await this.delivery.editDraft(
      pending.organizationId,
      auth.userId,
      pending.draftId,
      params.text
    );
    if (updated?.id) {
      await this.sendApprovalCard(pending.organizationId, updated.id, bot);
    }
    return true;
  }

  async buildDigestText(organizationId: string): Promise<string | null> {
    const summary = await this.repo.getInboxSummary(organizationId, { excludeRestricted: true });
    if (
      summary.unread === 0 &&
      summary.waitingApproval === 0 &&
      summary.escalated === 0 &&
      summary.leads === 0 &&
      summary.errors === 0
    ) {
      return null;
    }
    return [
      'Дайджест комментариев аудитории',
      `Новых / непрочитанных: ${summary.unread}`,
      `Ждут согласования: ${summary.waitingApproval}`,
      `Потенциальных клиентов: ${summary.leads}`,
      `Эскалированных: ${summary.escalated}`,
      `Ошибок доставки: ${summary.errors}`,
      '',
      `Открыть в Контент-заводе: ${(process.env.FRONTEND_URL || 'https://factory.aidevteam.ru').replace(/\/+$/, '')}/comments`,
    ].join('\n');
  }

  async sendDailyDigest(organizationId: string, now: Date = new Date()): Promise<
    { sent: true; length: number } | { sent: false; reason: string }
  > {
    const bot = this.telegramUpdates?.getAudienceCommentsBot();
    if (!bot) return { sent: false, reason: 'NO_TRANSPORT' };
    try {
      const effective = await this.policy.resolveEffectivePolicy(organizationId);
      const config = effective.rules.telegramNotifications;
      if (config.mode !== 'DIGEST') return { sent: false, reason: 'NOT_OPTED_IN' };
      if (!Number.isInteger(config.digestHourUtc) || config.digestHourUtc < 0 ||
          config.digestHourUtc > 23 || now.getUTCHours() < config.digestHourUtc) {
        return { sent: false, reason: 'NOT_DUE' };
      }
      if (isInTelegramQuietHours(config, now)) return { sent: false, reason: 'QUIET_HOURS' };
      const destination = await this.resolveNotificationDestination(organizationId, config);
      if ('reason' in destination) return { sent: false, reason: destination.reason };
      const text = await this.buildDigestText(organizationId);
      if (!text) return { sent: false, reason: 'EMPTY_DIGEST' };

      const dayUtc = now.toISOString().slice(0, 10);
      const claimId = createHash('sha256')
        .update(`telegram-audience-digest-v1:${organizationId}:${dayUtc}`)
        .digest('hex');
      try {
        // The audit table's primary key provides a durable atomic claim across
        // concurrent schedules and worker retries without a schema change.
        await this.prisma.audienceCommentAuditLog.create({
          data: {
            id: claimId,
            organizationId,
            action: 'TELEGRAM_DIGEST_CLAIMED',
            actorType: 'SYSTEM',
            detailsJson: { dayUtc },
          },
        });
      } catch (error) {
        if ((error as { code?: string })?.code === 'P2002') {
          return { sent: false, reason: 'ALREADY_CLAIMED' };
        }
        throw error;
      }

      try {
        await bot.sendMessage(destination.chatId, text, { disable_web_page_preview: true });
      } catch {
        // Telegram does not supply an idempotency key. A timeout may already
        // mean delivery, so keep the claim and never repeat an unknown send.
        await this.repo.writeAuditLog({
          organizationId,
          action: 'TELEGRAM_DIGEST_UNCERTAIN',
          actorType: 'SYSTEM',
          detailsJson: { dayUtc, claimId },
        });
        this.logger.warn('Telegram comment digest delivery could not be confirmed.');
        return { sent: false, reason: 'DELIVERY_UNCERTAIN' };
      }
      await this.repo.writeAuditLog({
        organizationId,
        action: 'TELEGRAM_DIGEST_SENT',
        actorType: 'SYSTEM',
        detailsJson: { dayUtc, claimId },
      });
      return { sent: true, length: text.length };
    } catch {
      // Do not turn a notification failure into a retry of the comment-sync
      // activity. A persisted delivery claim remains authoritative.
      this.logger.warn('Telegram comment digest could not be completed.');
      return { sent: false, reason: 'DIGEST_FAILED' };
    }
  }
}
