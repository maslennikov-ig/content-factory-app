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

/**
 * Telegram linked discussion groups operate via Bot API updates (push/getUpdates)
 * rather than historical message listing. Outbound replies, edits, and deletions
 * use the Bot API against the discussion group's `discussionChatId`.
 */
export class TelegramCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'telegram';
  readonly matrix = COMMENT_PROVIDER_MATRIX.telegram;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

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
