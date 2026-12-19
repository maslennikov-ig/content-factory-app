'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

describe('Telegram audience comments approval workflow & parser', () => {
  const parser = loadTypeScriptModule('libraries/nestjs-libraries/src/integrations/telegram.update.parser.ts');
  const types = loadTypeScriptModule('libraries/nestjs-libraries/src/audience-comments/audience-comments.types.ts');
  const tgMod = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/audience-comments/telegram/audience-comments-telegram.service.ts',
    {
      '@contentfactory/nestjs-libraries/database/prisma/prisma.service': { PrismaService: class {} },
      '@contentfactory/nestjs-libraries/integrations/telegram.updates.service': { TelegramUpdatesService: class {} },
      '../audience-comments.types': types,
      '../audience-comments.repository': { AudienceCommentsRepository: class {} },
      '../audience-comments-policy.service': { AudienceCommentsPolicyService: class {} },
      '../audience-comments-delivery.service': { AudienceCommentsDeliveryService: class {} },
      '../audience-comments-sync.service': { AudienceCommentsSyncService: class {} },
    }
  );

  test('parser handles cf_cmt callbacks, edited_message, and enriched discussion-reply', () => {
    const cb = parser.parseTelegramUpdate({
      update_id: 10,
      callback_query: {
        id: 'q1',
        from: { id: 777 },
        message: { chat: { id: 777 }, message_id: 5 },
        data: 'cf_cmt:send:drf-1:2',
      },
    });
    expect(cb).toEqual([
      { kind: 'comment-callback', callbackQueryId: 'q1', chatId: '777', messageId: '5', fromUserId: '777', data: 'cf_cmt:send:drf-1:2' },
    ]);

    const edit = parser.parseTelegramUpdate({
      update_id: 11,
      edited_message: {
        chat: { id: -1001, type: 'supergroup' },
        message_id: 55,
        reply_to_message: { message_id: 12 },
        from: { id: 99, username: 'viewer', first_name: 'Иван' },
        text: 'Отредактированный вопрос?',
      },
    });
    expect(edit[0]).toMatchObject({
      kind: 'discussion-reply',
      text: 'Отредактированный вопрос?',
      authorId: '99',
      authorHandle: 'viewer',
      authorName: 'Иван',
      isEdit: true,
    });
  });

  test('approval card contains required fields and all 5 Russian actions', () => {
    const svc = new tgMod.AudienceCommentsTelegramService({}, {}, {}, {}, {});
    const card = svc.buildApprovalCardContent({
      platform: 'youtube',
      channelName: 'Мой YouTube',
      postTitle: 'Как настроить ИИ',
      postUrl: 'https://youtube.com/watch?v=1',
      authorName: 'Алексей',
      commentText: 'Сколько стоит?',
      draftText: 'Напишите нам в личные сообщения.',
      category: 'POTENTIAL_CUSTOMER',
      isPotentialLead: true,
      escalationReason: 'Коммерческий запрос',
      draftId: 'd-1',
      revision: 3,
      threadId: 't-1',
    });
    expect(card.text).toContain('youtube');
    expect(card.text).toContain('Как настроить ИИ');
    expect(card.text).toContain('Потенциальный клиент');
    const buttons = card.replyMarkup.inline_keyboard.flat().map((b) => b.text);
    expect(buttons).toEqual([
      'Отправить',
      'Изменить',
      'Другой вариант',
      'Пропустить',
      'Открыть в Контент-заводе',
    ]);
  });

  test('unauthorized Telegram user cannot approve or modify a reply', async () => {
    const bot = { sendMessage: jest.fn(), editMessageText: jest.fn(), answerCallbackQuery: jest.fn() };
    const repo = {
      findDraftById: async () => ({ id: 'd-1', integrationId: 'c1', threadId: 't1', revision: 1 }),
      findThreadById: async () => ({ id: 't1' }),
      writeAuditLog: jest.fn(),
    };
    const policy = {
      resolveEffectivePolicy: async () => ({
        rules: { telegramNotifications: { allowedTelegramUserIds: ['111'] } },
      }),
    };
    const delivery = { approveDraft: jest.fn(), sendApprovedDraft: jest.fn() };
    const svc = new tgMod.AudienceCommentsTelegramService({}, repo, policy, delivery, {});
    const res = await svc.handleCallback(bot, {
      callbackQueryId: 'cb1',
      chatId: '999',
      messageId: 1,
      fromTelegramUserId: '999',
      data: 'cf_cmt:send:d-1:1',
      organizationId: 'org-1',
    });
    expect(res).toMatchObject({ handled: true, ok: false, reason: 'UNAUTHORIZED' });
    expect(delivery.approveDraft).not.toHaveBeenCalled();
    expect(repo.writeAuditLog).toHaveBeenCalled();
  });

  function approvalFixture({ mode = 'SEMI_AUTOMATIC', notification = {}, user = true, transport = true, admins = [] } = {}) {
    const bot = {
      sendMessage: jest.fn(async () => ({ message_id: 8 })),
      editMessageText: jest.fn(),
      answerCallbackQuery: jest.fn(),
    };
    const draft = { id: 'd-1', integrationId: 'c1', threadId: 't1', source: 'AI_SEMI_AUTO', status: 'PROPOSED', revision: 1, currentText: 'Предложение' };
    const thread = { id: 't1', integrationId: 'c1', trackedPostId: 'p1', platform: 'youtube', latestCommentText: 'Вопрос', priority: 'NORMAL', unanswered: true };
    const repo = {
      findDraftById: jest.fn(async () => draft),
      findThreadById: jest.fn(async () => thread),
      updateDraft: jest.fn(async (_org, _id, update) => Object.assign(draft, update)),
      writeAuditLog: jest.fn(),
    };
    const policy = {
      resolveEffectivePolicy: jest.fn(async () => ({
        mode,
        paused: false,
        rules: { telegramNotifications: {
          ...types.DEFAULT_COMMENT_POLICY_RULES.telegramNotifications,
          chatId: '111',
          allowedTelegramUserIds: ['111'],
          ...notification,
        } },
      })),
    };
    const prisma = {
      integration: { findFirst: jest.fn(async () => ({ name: 'Channel' })) },
      user: { findMany: jest.fn(async () => user ? [{ id: 'user1', organizations: [{ role: 'EDITOR' }] }] : []) },
      userOrganization: { findMany: jest.fn(async () => admins) },
    };
    const delivery = { approveDraft: jest.fn(), sendApprovedDraft: jest.fn() };
    const updates = {
      registerAudienceCommentsHandler: jest.fn(),
      getAudienceCommentsBot: () => transport ? bot : undefined,
    };
    const service = new tgMod.AudienceCommentsTelegramService(prisma, repo, policy, delivery, {}, updates);
    return { service, bot, repo, prisma, policy, draft, delivery };
  }

  test('scheduled draft notification is delivered once to an explicitly bound workspace editor', async () => {
    const { service, bot, repo, policy, prisma } = approvalFixture();
    const payload = { organizationId: 'org-1', threadId: 't1', draftId: 'd-1' };
    await service.notifyDraftReady(payload);
    await service.notifyDraftReady(payload);
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    expect(bot.sendMessage).toHaveBeenCalledWith('111', expect.stringContaining('Предложение'), expect.objectContaining({ reply_markup: expect.any(Object) }));
    expect(repo.updateDraft).toHaveBeenCalledWith('org-1', 'd-1', { telegramChatId: '111', telegramMessageId: '8' });
    expect(policy.resolveEffectivePolicy).toHaveBeenCalledWith('org-1', { integrationId: 'c1', trackedPostId: 'p1' });
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ telegramChatId: '111', organizations: { some: { organizationId: 'org-1', role: { in: ['EDITOR', 'ADMIN', 'SUPERADMIN'] } } } }),
    }));
  });

  test.each([
    ['manual mode', { mode: 'MANUAL' }],
    ['no transport', { transport: false }],
    ['unbound recipient', { user: false }],
    ['group destination', { notification: { chatId: '-100111' } }],
    ['no configured recipient', { notification: { chatId: undefined, allowedTelegramUserIds: [] } }],
    ['recipient outside allowlist', { notification: { allowedTelegramUserIds: ['222'] } }],
    ['muted notifications', { notification: { mode: 'OFF' } }],
    ['digest-only notifications', { notification: { mode: 'DIGEST' } }],
    ['ordinary comment in priority-only mode', { notification: { mode: 'PRIORITY_ONLY' } }],
  ])('does not deliver automatic approval cards in %s', async (_title, options) => {
    const { service, bot, repo } = approvalFixture(options);
    await service.notifyDraftReady({ organizationId: 'org-1', threadId: 't1', draftId: 'd-1' });
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(repo.updateDraft).not.toHaveBeenCalled();
  });

  test('quiet hours prevent delivery and ambiguous admin fallback is refused', async () => {
    const quiet = approvalFixture({ notification: { quietHoursEnabled: true, quietHoursStartHour: 23, quietHoursEndHour: 8 } });
    await expect(quiet.service.sendApprovalCard('org-1', 'd-1', quiet.bot, new Date('2026-01-03T02:00:00Z'), true)).resolves.toMatchObject({ sent: false, reason: 'QUIET_HOURS' });
    expect(quiet.bot.sendMessage).not.toHaveBeenCalled();

    const admin = { user: { telegramChatId: '111' } };
    const fallback = approvalFixture({ notification: { chatId: undefined }, admins: [admin] });
    await fallback.service.notifyDraftReady({ organizationId: 'org-1', threadId: 't1', draftId: 'd-1' });
    expect(fallback.bot.sendMessage).toHaveBeenCalledWith('111', expect.any(String), expect.any(Object));
    const ambiguous = approvalFixture({ notification: { chatId: undefined }, admins: [admin, admin] });
    await ambiguous.service.notifyDraftReady({ organizationId: 'org-1', threadId: 't1', draftId: 'd-1' });
    expect(ambiguous.bot.sendMessage).not.toHaveBeenCalled();
  });

  test('callback must match the saved card and current draft revision even for a bound editor', async () => {
    const { service, bot, draft, delivery } = approvalFixture();
    Object.assign(draft, { telegramChatId: '111', telegramMessageId: '8' });
    const params = { callbackQueryId: 'cb1', chatId: '111', messageId: 7, fromTelegramUserId: '111', data: 'cf_cmt:send:d-1:1', organizationId: 'org-1' };
    await expect(service.handleCallback(bot, params)).resolves.toMatchObject({ reason: 'STALE_CARD' });
    await expect(service.handleCallback(bot, { ...params, messageId: 8, data: 'cf_cmt:send:d-1:0' })).resolves.toMatchObject({ reason: 'STALE_CARD' });
    expect(delivery.approveDraft).not.toHaveBeenCalled();
  });

  test('discussion ingestion preserves timestamps and separates top-level viewers before processing policy', async () => {
    const messages = new Map();
    const threads = new Map();
    const repo = {
      findMessageByExternalId: async (_org, _channel, id) => messages.get(id),
      findThreadById: async (_org, id) => threads.get(id),
    };
    const sync = {
      ingestRemoteComment: jest.fn(async (_org, _channel, _platform, post, item) => {
        const existing = messages.get(item.externalCommentId);
        const threadId = item.externalThreadId;
        threads.set(threadId, { id: threadId, externalThreadId: threadId, externalPostId: post.externalPostId, trackedPostId: post.trackedPostId });
        messages.set(item.externalCommentId, { threadId, publishedAt: item.publishedAt });
        return { threadId, needsProcessing: !existing && !item.isBotOrAutomated };
      }),
      processIncomingThreadPolicy: jest.fn(async () => undefined),
    };
    const prisma = {
      integration: { findMany: jest.fn(async () => [{ id: 'channel', organizationId: 'org' }]) },
      analyticsTrackedPost: { findFirst: jest.fn(async () => ({ id: 'tracked', externalPostId: '10' })) },
    };
    let handler;
    new tgMod.AudienceCommentsTelegramService(prisma, repo, {}, {}, sync, {
      registerAudienceCommentsHandler: (value) => { handler = value; },
    });
    const publishedAt = new Date('2026-01-03T10:00:00Z');
    const message = { text: 'Вопрос', authorId: '123', discussionChatId: '-1002', discussionMessageId: '21', parentDiscussionMessageId: '20' };
    await handler.handleDiscussionReply(message, '-1001', '10', { publishedAt });
    await handler.handleDiscussionReply({ ...message, discussionMessageId: '22' }, '-1001', '10', { publishedAt });
    await handler.handleDiscussionReply({ ...message, discussionMessageId: '23', parentDiscussionMessageId: '21' }, '-1001', '10', { publishedAt });
    await handler.handleDiscussionReply({ ...message, isEdit: true }, '-1001', '10', { publishedAt });
    await handler.handleDiscussionReply({ ...message, discussionMessageId: '24' }, '-1001', '10', { publishedAt, isBot: true });
    const ingested = sync.ingestRemoteComment.mock.calls.map((call) => call[4]);
    expect(ingested.map((item) => item.externalThreadId)).toEqual(['-1002:21', '-1002:22', '-1002:21', '-1002:21', '-1002:24']);
    expect(ingested[0]).toMatchObject({ publishedAt, rawMetadata: { discussionChatId: '-1002' } });
    expect(sync.ingestRemoteComment.mock.calls[0][3]).toMatchObject({ trackedPostId: 'tracked', externalPostId: '10' });
    expect(sync.processIncomingThreadPolicy.mock.calls.map((call) => call[1])).toEqual(['-1002:21', '-1002:22', '-1002:21']);
    expect(sync.processIncomingThreadPolicy.mock.calls[0][2].onDraftReady).toEqual(expect.any(Function));
  });

  test('both scheduled sync activities forward persisted drafts to the notification bridge', async () => {
    const { AudienceCommentsActivityV1 } = loadTypeScriptModule(
      'apps/orchestrator/src/activities/audience-comments.activity.v1.ts',
      {
        'nestjs-temporal-core': { Activity: () => (target) => target, ActivityMethod: () => () => {} },
        '@contentfactory/nestjs-libraries/database/prisma/prisma.service': { PrismaService: class {} },
        '@contentfactory/nestjs-libraries/audience-comments/audience-comments-sync.service': { AudienceCommentsSyncService: class {} },
        '@contentfactory/nestjs-libraries/audience-comments/telegram/audience-comments-telegram.service': { AudienceCommentsTelegramService: class {} },
      }
    );
    const payload = { organizationId: 'org', threadId: 'thread', draftId: 'draft' };
    const notifyDraftReady = jest.fn(async () => undefined);
    const activity = new AudienceCommentsActivityV1(
      { integration: { findMany: async () => [{ organizationId: 'org' }] } },
      {
        syncWorkspaceChannels: async (_org, opts) => opts.onDraftReady(payload),
        syncChannel: async (_org, _channel, opts) => opts.onDraftReady(payload),
      },
      { notifyDraftReady }
    );
    await activity.syncDueAudienceCommentsV1();
    await activity.syncChannelAudienceCommentsV1({ organizationId: 'org', integrationId: 'c' });
    expect(notifyDraftReady.mock.calls).toEqual([[payload], [payload]]);
  });

  test('quiet hours helper correctly handles overnight ranges', () => {
    expect(tgMod.isInTelegramQuietHours({ quietHoursEnabled: true, quietHoursStartHour: 23, quietHoursEndHour: 8 }, new Date('2026-12-19T02:00:00Z'))).toBe(true);
    expect(tgMod.isInTelegramQuietHours({ quietHoursEnabled: true, quietHoursStartHour: 23, quietHoursEndHour: 8 }, new Date('2026-12-19T14:00:00Z'))).toBe(false);
  });
});
