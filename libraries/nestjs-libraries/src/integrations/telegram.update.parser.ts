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
  reply_to_message?: TelegramMessageLike;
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

const positiveMessageId = (value: unknown) =>
  /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));

const isDiscussionChat = (chat: TelegramMessageLike['chat']) =>
  /^-\d+$/.test(String(chat?.id)) && (!chat?.type || chat.type === 'supergroup' || chat.type === 'group');

function automaticDiscussionForward(message: TelegramMessageLike): Extract<TelegramUpdateAction, { kind: 'discussion-forward' }> | null {
  if (!message.is_automatic_forward || !isDiscussionChat(message.chat)) return null;
  const origin = message.forward_origin;
  if (origin && origin.type !== 'channel') return null;
  const channelChatId = origin ? origin.chat?.id : message.forward_from_chat?.id;
  const channelMessageId = origin ? origin.message_id : message.forward_from_message_id;
  if (!/^-100\d+$/.test(String(channelChatId)) || !positiveMessageId(channelMessageId) || !positiveMessageId(message.message_id)) return null;
  return {
    kind: 'discussion-forward',
    channelChatId: String(channelChatId),
    channelMessageId: String(channelMessageId),
    discussionChatId: String(message.chat!.id),
    discussionMessageId: String(message.message_id),
  };
}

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

  if (!isDiscussionChat(incoming.chat) || !positiveMessageId(incoming.message_id)) return actions;

  if (incoming.is_automatic_forward) {
    const forward = automaticDiscussionForward(incoming);
    if (forward) actions.push(forward);
  } else if (incoming.reply_to_message && positiveMessageId(incoming.reply_to_message.message_id)) {
    const parent = incoming.reply_to_message;
    if (parent.chat && (String(parent.chat.id) !== String(incoming.chat.id) || !isDiscussionChat(parent.chat))) return actions;
    // A reply carries its original parent Message. Telegram marks the
    // automatic channel forward even if the original update was missed.
    // Reconstruct the mapping before applying the reply in the same transaction.
    const parentForward = automaticDiscussionForward(parent);
    if (parentForward) actions.push(parentForward);
    const authorName = [incoming.from?.first_name, incoming.from?.last_name]
      .filter(Boolean)
      .join(' ')
      .trim();
    const bodyText = incoming.text ?? incoming.caption;
    actions.push({
      kind: 'discussion-reply',
      discussionChatId: String(incoming.chat.id),
      discussionMessageId: String(incoming.message_id),
      parentDiscussionMessageId: String(parent.message_id),
      ...(typeof bodyText === 'string' ? { text: bodyText } : {}),
      ...(present(incoming.from?.id) ? { authorId: String(incoming.from!.id) } : {}),
      ...(incoming.from?.username ? { authorHandle: incoming.from.username } : {}),
      ...(authorName ? { authorName } : {}),
      ...(isEdit ? { isEdit: true } : {}),
    });
  }

  return actions;
}
