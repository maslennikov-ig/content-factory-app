export type TelegramUpdateAction =
  | {
      kind: 'connect';
      word: string;
      chatId: string;
      messageId: string;
    }
  | {
      kind: 'admin-bind';
      code: string;
      chatId: string;
      messageId: string;
    }
  | {
      kind: 'reaction-count';
      chatId: string;
      messageId: string;
      total: number;
    }
  | {
      kind: 'discussion-forward';
      channelChatId: string;
      channelMessageId: string;
      discussionChatId: string;
      discussionMessageId: string;
    }
  | {
      kind: 'discussion-reply';
      discussionChatId: string;
      discussionMessageId: string;
      parentDiscussionMessageId: string;
      text?: string;
      authorId?: string;
      authorHandle?: string;
      authorName?: string;
      isEdit?: boolean;
    }
  | {
      kind: 'comment-callback';
      callbackQueryId: string;
      chatId: string;
      messageId: string;
      fromUserId: string;
      data: string;
    }
  | {
      kind: 'support-relay';
      sourceChatId: string;
      sourceMessageId: number;
    }
  | {
      kind: 'agent-callback';
      callbackQueryId: string;
      chatId: string;
      messageId: string;
      fromUserId: string;
      data: string;
    }
  | {
      kind: 'business-connection';
      businessConnectionId: string;
      telegramUserId: string;
      userChatId: string;
      username?: string;
      firstName?: string;
      lastName?: string;
      canManageStories: boolean;
      canReply: boolean;
      isEnabled: boolean;
      dateUnix: number;
      rights?: Record<string, unknown>;
    };

export type TelegramVoiceOrAudioLike = {
  file_id?: string;
  mime_type?: string;
  duration?: number;
  file_size?: number;
  file_name?: string;
};

export type TelegramSenderLike = {
  id?: string | number;
  username?: string;
  first_name?: string;
  last_name?: string;
};

export type TelegramMessageLike = {
  chat?: {
    id?: string | number;
    type?: 'private' | 'group' | 'supergroup' | 'channel' | string;
  };
  from?: TelegramSenderLike;
  message_id?: string | number;
  text?: string;
  caption?: string;
  voice?: TelegramVoiceOrAudioLike;
  audio?: TelegramVoiceOrAudioLike;
  is_automatic_forward?: boolean;
  forward_origin?: {
    type?: string;
    chat?: { id?: string | number };
    message_id?: string | number;
  };
  forward_from_chat?: { id?: string | number };
  forward_from_message_id?: string | number;
  reply_to_message?: { message_id?: string | number };
};

export type TelegramCallbackQueryLike = {
  id?: string | number;
  from?: TelegramSenderLike;
  message?: TelegramMessageLike;
  data?: string;
};

export type TelegramBusinessConnectionLike = {
  id?: string;
  user?: TelegramSenderLike;
  user_chat_id?: string | number;
  date?: number;
  rights?: {
    can_reply?: boolean;
    can_manage_stories?: boolean;
    [key: string]: unknown;
  };
  can_reply?: boolean;
  is_enabled?: boolean;
};

export type TelegramUpdateLike = {
  update_id: number;
  message?: TelegramMessageLike;
  edited_message?: TelegramMessageLike;
  channel_post?: TelegramMessageLike;
  callback_query?: TelegramCallbackQueryLike;
  business_connection?: TelegramBusinessConnectionLike;
  message_reaction_count?: {
    chat?: { id?: string | number };
    message_id?: string | number;
    reactions?: Array<{ total_count?: number }>;
  };
};

export type TelegramAgentLinkedMember = {
  organizationId: string;
  organizationCreatedAt: string;
  userId: string;
  role: 'ADMIN' | 'EDITOR' | 'SUPERADMIN';
  language: 'ru' | 'en';
  timeZone: string;
  chatId: string;
  telegramUserId: string;
  userName?: string;
};

export interface TelegramAgentChannelHandler {
  resolveLinkedMember(
    transaction: unknown,
    message: TelegramMessageLike
  ): Promise<TelegramAgentLinkedMember | null>;
  resolveLinkedMemberByTelegramId(
    transaction: unknown,
    telegramUserId: string,
    chatId: string
  ): Promise<TelegramAgentLinkedMember | null>;
  handleIncomingMessage(
    bot: unknown,
    member: TelegramAgentLinkedMember,
    message: TelegramMessageLike
  ): Promise<void>;
  handleCallbackQuery(
    bot: unknown,
    member: TelegramAgentLinkedMember,
    action: Extract<TelegramUpdateAction, { kind: 'agent-callback' }>
  ): Promise<void>;
}

export const isTelegramSupportOrSystemCommand = (text?: string): boolean => {
  if (typeof text !== 'string') return false;
  return /^\/(?:support|start|connect)(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(
    text.trim()
  );
};

const present = (value: unknown): value is string | number =>
  value !== undefined && value !== null;

const connectWord = (text?: string) =>
  text?.match(/^\/connect\s+([A-Za-z0-9_-]+)\s*$/)?.[1];

/**
 * `/start <code>` is what Telegram sends when someone follows a
 * `https://t.me/<bot>?start=<code>` deep link — the payload arrives as a
 * plain `/start` command argument, not as anything special about the update.
 * Bare `/start` (no payload, the normal "hello" a person sends by opening the
 * bot directly) does not match and falls through to the ordinary private
 * message handling below, exactly like `/connect` with no word does.
 */
const adminBindCode = (text?: string) =>
  text?.match(/^\/start\s+([A-Za-z0-9_-]+)\s*$/)?.[1];

export function parseTelegramUpdate(
  update: TelegramUpdateLike
): TelegramUpdateAction[] {
  const actions: TelegramUpdateAction[] = [];

  const bc = update.business_connection;
  if (
    typeof bc?.id === 'string' &&
    bc.id.trim() &&
    present(bc.user?.id) &&
    present(bc.user_chat_id)
  ) {
    actions.push({
      kind: 'business-connection',
      businessConnectionId: bc.id.trim(),
      telegramUserId: String(bc.user!.id),
      userChatId: String(bc.user_chat_id),
      ...(typeof bc.user?.username === 'string' && bc.user.username.trim()
        ? { username: bc.user.username.trim() }
        : {}),
      ...(typeof bc.user?.first_name === 'string' && bc.user.first_name.trim()
        ? { firstName: bc.user.first_name.trim() }
        : {}),
      ...(typeof bc.user?.last_name === 'string' && bc.user.last_name.trim()
        ? { lastName: bc.user.last_name.trim() }
        : {}),
      canManageStories: Boolean(bc.rights?.can_manage_stories),
      canReply: Boolean(bc.rights?.can_reply ?? bc.can_reply),
      isEnabled: bc.is_enabled !== false,
      dateUnix: Number.isFinite(Number(bc.date)) ? Number(bc.date) : Math.floor(Date.now() / 1000),
      ...(bc.rights && typeof bc.rights === 'object' ? { rights: bc.rights } : {}),
    });
  }

  const reaction = update.message_reaction_count;

  if (present(reaction?.chat?.id) && present(reaction?.message_id)) {
    actions.push({
      kind: 'reaction-count',
      chatId: String(reaction.chat.id),
      messageId: String(reaction.message_id),
      total: (reaction.reactions || []).reduce(
        (sum, item) => sum + Math.max(0, Number(item.total_count) || 0),
        0
      ),
    });
  }

  const callback = update.callback_query;
  if (
    present(callback?.id) &&
    present(callback?.message?.chat?.id) &&
    present(callback?.message?.message_id) &&
    typeof callback?.data === 'string' &&
    callback.data.startsWith('cf_agent_')
  ) {
    actions.push({
      kind: 'agent-callback',
      callbackQueryId: String(callback.id),
      chatId: String(callback.message.chat.id),
      messageId: String(callback.message.message_id),
      fromUserId: present(callback.from?.id)
        ? String(callback.from.id)
        : String(callback.message.chat.id),
      data: callback.data,
    });
  } else if (
    present(callback?.id) &&
    present(callback?.message?.chat?.id) &&
    present(callback?.message?.message_id) &&
    typeof callback?.data === 'string' &&
    callback.data.startsWith('cf_cmt:')
  ) {
    actions.push({
      kind: 'comment-callback',
      callbackQueryId: String(callback.id),
      chatId: String(callback.message.chat.id),
      messageId: String(callback.message.message_id),
      fromUserId: present(callback.from?.id)
        ? String(callback.from.id)
        : String(callback.message.chat.id),
      data: callback.data,
    });
  }

  const incoming = update.message || update.edited_message || update.channel_post;
  const isEdit = Boolean(!update.message && update.edited_message);
  if (
    !incoming ||
    !present(incoming.chat?.id) ||
    !present(incoming.message_id)
  ) {
    return actions;
  }

  const word = connectWord(incoming.text);
  if (word) {
    actions.push({
      kind: 'connect',
      word,
      chatId: String(incoming.chat.id),
      messageId: String(incoming.message_id),
    });
  }

  // Only meaningful in the chat that sent it — a bot cannot be added to a
  // group with the `/start` deep link, so a code arriving from a channel or
  // group post is never a real binding attempt.
  const bindCode =
    update.message === incoming && incoming.chat?.type === 'private'
      ? adminBindCode(incoming.text)
      : undefined;
  if (bindCode) {
    actions.push({
      kind: 'admin-bind',
      code: bindCode,
      chatId: String(incoming.chat.id),
      messageId: String(incoming.message_id),
    });
  }

  const numericMessageId = Number(incoming.message_id);
  if (
    update.message === incoming &&
    incoming.chat?.type === 'private' &&
    !word &&
    !bindCode &&
    Number.isSafeInteger(numericMessageId) &&
    numericMessageId > 0
  ) {
    actions.push({
      kind: 'support-relay',
      sourceChatId: String(incoming.chat.id),
      sourceMessageId: numericMessageId,
    });
  }

  const origin = incoming.forward_origin;
  const channelChatId =
    origin?.type === 'channel'
      ? origin.chat?.id
      : incoming.forward_from_chat?.id;
  const channelMessageId =
    origin?.type === 'channel'
      ? origin.message_id
      : incoming.forward_from_message_id;

  if (
    incoming.is_automatic_forward &&
    present(channelChatId) &&
    present(channelMessageId)
  ) {
    actions.push({
      kind: 'discussion-forward',
      channelChatId: String(channelChatId),
      channelMessageId: String(channelMessageId),
      discussionChatId: String(incoming.chat.id),
      discussionMessageId: String(incoming.message_id),
    });
  } else if (present(incoming.reply_to_message?.message_id)) {
    const authorName = [incoming.from?.first_name, incoming.from?.last_name]
      .filter(Boolean)
      .join(' ')
      .trim();
    const bodyText = incoming.text ?? incoming.caption;
    actions.push({
      kind: 'discussion-reply',
      discussionChatId: String(incoming.chat.id),
      discussionMessageId: String(incoming.message_id),
      parentDiscussionMessageId: String(incoming.reply_to_message.message_id),
      ...(typeof bodyText === 'string' ? { text: bodyText } : {}),
      ...(present(incoming.from?.id) ? { authorId: String(incoming.from!.id) } : {}),
      ...(incoming.from?.username ? { authorHandle: incoming.from.username } : {}),
      ...(authorName ? { authorName } : {}),
      ...(isEdit ? { isEdit: true } : {}),
    });
  }

  return actions;
}
