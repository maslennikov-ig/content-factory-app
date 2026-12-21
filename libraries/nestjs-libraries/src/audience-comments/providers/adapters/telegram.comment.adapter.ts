import { COMMENT_PROVIDER_MATRIX } from '../comment-provider.matrix';
import {
  CommentProviderError,
  safeJsonFetch,
  type CommentAdapterAuthContext,
  type CommentMutationResult,
  type CommentProviderAdapter,
  type FetchLike,
  type ListCommentsResult,
  type RemotePostRef,
  type ReplySendRequest,
  type ReplySendResult,
} from '../comment-provider.types';

export interface TelegramDiscussionAccess {
  status: 'OK' | 'ERROR' | 'NOT_APPLICABLE';
  code: null | 'telegram_group_missing' | 'telegram_bot_missing' | 'telegram_bot_privacy' | 'telegram_unavailable' | 'telegram_not_channel' | 'telegram_ambiguous';
  message?: string;
  botUsername?: string;
}

const numericChatId = (value: string) => /^-?[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

/**
 * Telegram linked discussion groups operate via Bot API updates (push/getUpdates)
 * rather than historical message listing. Outbound replies, edits, and deletions
 * use the Bot API against the discussion group's `discussionChatId`.
 */
export class TelegramCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'telegram';
  readonly matrix = COMMENT_PROVIDER_MATRIX.telegram;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  async checkDiscussionAccess(auth: CommentAdapterAuthContext): Promise<TelegramDiscussionAccess> {
    const storedChatId = numericChatId(auth.accessToken) ? auth.accessToken : null;
    const internalChatId = numericChatId(auth.internalId) ? auth.internalId : null;
    const notChannel: TelegramDiscussionAccess = {
      status: 'NOT_APPLICABLE', code: 'telegram_not_channel',
      message: 'Комментарии к публикациям доступны для Telegram-каналов со связанной группой обсуждений.',
    };
    const unavailable: TelegramDiscussionAccess = {
      status: 'ERROR', code: 'telegram_unavailable',
      message: 'Не удалось проверить доступ бота к обсуждениям Telegram.',
    };
    const ambiguous: TelegramDiscussionAccess = {
      status: 'ERROR', code: 'telegram_ambiguous',
      message: 'Не удалось однозначно определить подключённый Telegram-канал.',
    };
    if (/^(business|story-relay):/.test(auth.accessToken) || /^(business|story-relay):/.test(auth.internalId)) {
      return notChannel;
    }
    if (storedChatId && internalChatId && storedChatId !== internalChatId && storedChatId !== `-100${internalChatId}`) {
      return ambiguous;
    }
    const chatId = storedChatId ?? internalChatId;
    // The intake poller uses the configured bot, even when an integration
    // stores a different credential. Testing another bot would misreport access.
    const token = process.env.TELEGRAM_TOKEN;
    if (!chatId || !token) return unavailable;

    const call = (method: string, params: Record<string, string> = {}) =>
      safeJsonFetch(this.fetchImpl, this.identifier, `https://api.telegram.org/bot${token}/${method}?${new URLSearchParams(params)}`);

    let botUsername: string | undefined;
    let checkingMembership = false;
    const missingBot = (): TelegramDiscussionAccess => ({
      status: 'ERROR', code: 'telegram_bot_missing',
      message: 'Добавьте бота в связанную группу обсуждений Telegram.',
      ...(botUsername ? { botUsername } : {}),
    });
    try {
      const channelResponse = await call('getChat', { chat_id: chatId });
      const channel = channelResponse?.result;
      if (!channelResponse?.ok || !channel || typeof channel.type !== 'string') return unavailable;
      if (String(channel.id) !== chatId) return ambiguous;
      if (channel.type !== 'channel') return notChannel;
      const linkedChatId = String(channel.linked_chat_id ?? '');
      if (!channel.linked_chat_id) {
        return { status: 'ERROR', code: 'telegram_group_missing', message: 'Подключите группу обсуждений к Telegram-каналу.' };
      }
      if (!numericChatId(linkedChatId) || !linkedChatId.startsWith('-100') || linkedChatId === chatId) return ambiguous;

      const botResponse = await call('getMe');
      const bot = botResponse?.result;
      if (!botResponse?.ok || !bot?.is_bot || !/^[1-9]\d*$/.test(String(bot.id)) || !numericChatId(String(bot.id))) return unavailable;
      if (typeof bot.username === 'string' && /^[A-Za-z0-9_]{5,32}$/.test(bot.username)) botUsername = bot.username;

      checkingMembership = true;
      const memberResponse = await call('getChatMember', { chat_id: linkedChatId, user_id: String(bot.id) });
      const member = memberResponse?.result;
      if (!memberResponse?.ok || !member || String(member.user?.id) !== String(bot.id)) return unavailable;
      if (member.status === 'left' || member.status === 'kicked' || (member.status === 'restricted' && !member.is_member)) {
        return missingBot();
      }
      const botIdentity = botUsername ? { botUsername } : {};
      if (member.status === 'administrator' || member.status === 'creator') return { status: 'OK', code: null, ...botIdentity };
      if (member.status === 'member' || member.status === 'restricted') {
        if (bot.can_read_all_group_messages === true) return { status: 'OK', code: null, ...botIdentity };
        return {
          status: 'ERROR', code: 'telegram_bot_privacy',
          message: 'Сделайте бота администратором группы обсуждений или отключите для него режим приватности в BotFather.',
          ...botIdentity,
        };
      }
      return unavailable;
    } catch (error) {
      // Telegram can refuse getChatMember when the bot cannot access the
      // linked group. Never expose the raw response or request URL.
      if (checkingMembership && error instanceof CommentProviderError && [400, 403].includes(error.options?.httpStatus ?? 0)) {
        return missingBot();
      }
      return { ...unavailable, ...(botUsername ? { botUsername } : {}) };
    }
  }

  private botToken(auth: CommentAdapterAuthContext): string {
    const token = process.env.TELEGRAM_TOKEN || auth.accessToken;
    if (!token || token.startsWith('-') || /^\d+$/.test(token)) {
      throw new CommentProviderError(
        'disconnected',
        this.identifier,
        'TELEGRAM_TOKEN не настроен для отправки ответов в группу обсуждений.'
      );
    }
    return token;
  }

  private discussionChatId(req: ReplySendRequest): string {
    const metaChatId = req.rawMetadata?.discussionChatId;
    if (typeof metaChatId === 'string' && metaChatId.trim()) {
      return metaChatId.trim();
    }
    if (typeof metaChatId === 'number') {
      return String(metaChatId);
    }
    throw new CommentProviderError(
      'missing_permissions',
      this.identifier,
      'Не найдена привязанная группа обсуждений Telegram для ответа.'
    );
  }

  private messageTarget(id: string, chatId: string) {
    const match = /^(?:(-\d+):)?([1-9]\d*)$/.exec(id);
    if (
      !match ||
      !/^-\d+$/.test(chatId) ||
      (match[1] && match[1] !== chatId) ||
      !Number.isSafeInteger(Number(match[2]))
    ) {
      throw new CommentProviderError(
        'missing_permissions',
        this.identifier,
        'Не удалось подтвердить сообщение в привязанной группе обсуждений.'
      );
    }
    return { chat_id: chatId, message_id: Number(match[2]) };
  }

  async listComments(): Promise<ListCommentsResult> {
    // Bot API does not allow pulling historical group messages.
    // Live comments arrive via TelegramUpdatesService -> AudienceCommentsSyncService.ingestInboundEvent.
    return {
      comments: [],
      hasMore: false,
      unavailableReason: 'supported',
      message:
        'Telegram Bot API не отдаёт архив старых сообщений: новые комментарии поступают автоматически через обновления бота.',
    };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const token = this.botToken(auth);
    const chatId = this.discussionChatId(req);
    const target = this.messageTarget(req.parentExternalCommentId, chatId);
    const url = `https://api.telegram.org/bot${token}/sendMessage`;

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: req.text,
        reply_parameters: { message_id: target.message_id },
      }),
    });

    const msgId = String(data?.result?.message_id ?? '');
    if (!data?.ok || !/^[1-9]\d*$/.test(msgId)) {
      throw new CommentProviderError(
        'temporary_failure',
        this.identifier,
        'Telegram не подтвердил доставку ответа.',
        { uncertain: true }
      );
    }
    return {
      externalReplyId: req.parentExternalCommentId.includes(':')
        ? `${chatId}:${msgId}`
        : msgId,
      externalReplyUrl: req.postUrl ?? null,
      rawMetadata: { discussionChatId: chatId },
    };
  }

  async editOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string; text: string }
  ): Promise<CommentMutationResult> {
    const token = this.botToken(auth);
    const url = `https://api.telegram.org/bot${token}/editMessageText`;
    await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...this.messageTarget(params.externalCommentId, params.externalPostId),
        text: params.text,
      }),
    });
    return { ok: true };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    const token = this.botToken(auth);
    const url = `https://api.telegram.org/bot${token}/deleteMessage`;
    await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...this.messageTarget(params.externalCommentId, params.externalPostId),
      }),
    });
    return { ok: true };
  }
}
