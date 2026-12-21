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

  test('only an automatic channel forward in the same discussion can restore an old post mapping', () => {
    const parent = {
      chat: { id: -1002, type: 'supergroup' }, message_id: 20,
      is_automatic_forward: true,
      forward_origin: { type: 'channel', chat: { id: -1001 }, message_id: 10 },
    };
    const update = (reply, type = 'supergroup') => ({ update_id: 12, message: {
      chat: { id: -1002, type }, message_id: 21, reply_to_message: reply, text: 'Комментарий',
    } });
    expect(parser.parseTelegramUpdate(update(parent))).toEqual([
      { kind: 'discussion-forward', channelChatId: '-1001', channelMessageId: '10', discussionChatId: '-1002', discussionMessageId: '20' },
      expect.objectContaining({ kind: 'discussion-reply', parentDiscussionMessageId: '20' }),
    ]);
    expect(parser.parseTelegramUpdate(update({ ...parent, is_automatic_forward: false }))).toEqual([
      expect.objectContaining({ kind: 'discussion-reply' }),
    ]);
    expect(parser.parseTelegramUpdate(update({ ...parent, chat: { id: -1003 } }))).toEqual([]);
    expect(parser.parseTelegramUpdate(update(parent, 'channel'))).toEqual([]);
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

  function approvalFixture({
    mode = 'SEMI_AUTOMATIC', notification = {}, user = true,
    transport = true, admins = [], claims = new Map(),
    platform = 'youtube', intakeEnabled = true,
    summary = { unread: 2, waitingApproval: 1, escalated: 0, leads: 1, errors: 0 },
  } = {}) {
    const bot = {
      sendMessage: jest.fn(async () => ({ message_id: 8 })),
      editMessageText: jest.fn(),
      answerCallbackQuery: jest.fn(),
    };
    const draft = { id: 'd-1', integrationId: 'c1', threadId: 't1', source: 'AI_SEMI_AUTO', status: 'PROPOSED', revision: 1, currentText: 'Предложение' };
    const thread = { id: 't1', integrationId: 'c1', trackedPostId: 'p1', platform, latestCommentText: 'Вопрос', priority: 'NORMAL', unanswered: true };
    const repo = {
      findDraftById: jest.fn(async () => draft),
      findThreadById: jest.fn(async () => thread),
      getYouTubeConsent: jest.fn(async () => ({ ai: false, telegram: false, agents: false })),
      updateDraft: jest.fn(async (_org, _id, update) => Object.assign(draft, update)),
      getInboxSummary: jest.fn(async () => summary),
      writeAuditLog: jest.fn(),
    };
    const policy = {
      getIntake: jest.fn(async () => ({ enabled: intakeEnabled })),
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
      audienceCommentAuditLog: { create: jest.fn(async ({ data }) => {
        if (claims.has(data.id)) throw Object.assign(new Error('duplicate claim'), { code: 'P2002' });
        claims.set(data.id, data);
        return data;
      }) },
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
    ['disabled Telegram intake', { platform: 'telegram', intakeEnabled: false }],
    ['disabled YouTube intake', { platform: 'youtube', intakeEnabled: false }],
  ])('does not deliver automatic approval cards in %s', async (_title, options) => {
    const { service, bot, repo } = approvalFixture(options);
    await service.notifyDraftReady({ organizationId: 'org-1', threadId: 't1', draftId: 'd-1' });
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(repo.updateDraft).not.toHaveBeenCalled();
  });

  test('an explicitly requested approval card still works for stored comments from a disabled source', async () => {
    const { service, bot, policy } = approvalFixture({ platform: 'telegram', intakeEnabled: false });
    await expect(service.sendApprovalCard('org-1', 'd-1', bot)).resolves.toMatchObject({ sent: true });
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    expect(policy.getIntake).not.toHaveBeenCalled();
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

  test('restricted YouTube cards cannot be sent or acted upon, including an edit already requested', async () => {
    const previous = process.env.CF_YOUTUBE_RESTRICT_API_DATA;
    try {
      delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
      const { service, bot, draft, delivery, repo } = approvalFixture();
      delivery.editDraft = jest.fn();
      delivery.dismissDraft = jest.fn();
      Object.assign(draft, { telegramChatId: '111', telegramMessageId: '8' });
      const params = { callbackQueryId: 'cb1', chatId: '111', messageId: 8, fromTelegramUserId: '111', organizationId: 'org-1' };
      await expect(service.handleCallback(bot, { ...params, data: 'cf_cmt:edit:d-1:1' })).resolves.toMatchObject({ action: 'edit_requested' });
      bot.sendMessage.mockClear();
      process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
      await expect(service.sendApprovalCard('org-1', 'd-1', bot)).resolves.toEqual({ sent: false, reason: 'DATA_RESTRICTED' });
      expect(bot.sendMessage).not.toHaveBeenCalled();
      for (const action of ['send', 'edit', 'skip', 'regen']) {
        await expect(service.handleCallback(bot, { ...params, data: `cf_cmt:${action}:d-1:1` })).resolves.toMatchObject({ handled: true, ok: false, reason: 'DATA_RESTRICTED' });
      }
      await expect(service.handlePendingEditText(bot, { chatId: '111', fromTelegramUserId: '111', text: 'Owner edit' })).resolves.toBe(true);
      expect(delivery.approveDraft).not.toHaveBeenCalled();
      expect(delivery.sendApprovedDraft).not.toHaveBeenCalled();
      expect(delivery.editDraft).not.toHaveBeenCalled();
      expect(delivery.dismissDraft).not.toHaveBeenCalled();
      expect(repo.updateDraft).not.toHaveBeenCalled();
      expect(bot.sendMessage).toHaveBeenCalledTimes(1);
      expect(bot.sendMessage.mock.calls[0][1]).not.toContain('Owner edit');

      const current = approvalFixture();
      Object.assign(current.draft, { createdAt: new Date() });
      const grantedAt = new Date(Date.now() - 10_000);
      current.repo.getYouTubeConsent.mockResolvedValue({ ai: true, telegram: true, agents: false, aiGrantedAt: grantedAt, telegramGrantedAt: grantedAt, telegramChatId: '111' });
      await expect(current.service.sendApprovalCard('org-1', 'd-1', current.bot)).resolves.toMatchObject({ sent: true });
      expect(current.bot.sendMessage).toHaveBeenCalledWith('111', expect.stringContaining('Предложение'), expect.anything());
      current.repo.getYouTubeConsent.mockResolvedValue({ ai: true, telegram: true, agents: false, aiGrantedAt: grantedAt, telegramGrantedAt: new Date(Date.now() + 10_000), telegramChatId: '111' });
      await expect(current.service.handleCallback(current.bot, { ...params, data: 'cf_cmt:send:d-1:1' })).resolves.toMatchObject({ ok: false, reason: 'DATA_RESTRICTED' });

      const wrongDestination = approvalFixture();
      Object.assign(wrongDestination.draft, { createdAt: new Date() });
      wrongDestination.repo.getYouTubeConsent.mockResolvedValue({ ai: true, telegram: true, agents: false, aiGrantedAt: grantedAt, telegramGrantedAt: grantedAt, telegramChatId: '222' });
      await expect(wrongDestination.service.sendApprovalCard('org-1', 'd-1', wrongDestination.bot)).resolves.toMatchObject({ sent: false, reason: 'DATA_RESTRICTED' });
      expect(wrongDestination.bot.sendMessage).not.toHaveBeenCalled();

      const ownerOnly = approvalFixture({ notification: { chatId: undefined, allowedTelegramUserIds: [] } });
      Object.assign(ownerOnly.draft, { createdAt: new Date() });
      ownerOnly.repo.getYouTubeConsent.mockResolvedValue({ ai: true, telegram: true, agents: false, aiGrantedAt: grantedAt, telegramGrantedAt: grantedAt, telegramChatId: '111' });
      await expect(ownerOnly.service.sendApprovalCard('org-1', 'd-1', ownerOnly.bot)).resolves.toMatchObject({ sent: true });
      expect(ownerOnly.bot.sendMessage).toHaveBeenCalledWith('111', expect.any(String), expect.anything());

      const allowed = approvalFixture({ platform: 'instagram' });
      await expect(allowed.service.sendApprovalCard('org-1', 'd-1', allowed.bot)).resolves.toMatchObject({ sent: true });
    } finally {
      if (previous === undefined) delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
      else process.env.CF_YOUTUBE_RESTRICT_API_DATA = previous;
    }
  });

  test('opted-in digest is sent once per workspace and UTC day across overlapping workers', async () => {
    const claims = new Map();
    const options = { mode: 'MANUAL', notification: { mode: 'DIGEST' }, claims };
    const first = approvalFixture(options);
    const second = approvalFixture(options);
    const now = new Date('2026-01-03T09:05:00Z');
    const results = await Promise.all([
      first.service.sendDailyDigest('org-1', now),
      second.service.sendDailyDigest('org-1', now),
    ]);
    expect(results.filter((result) => result.sent)).toHaveLength(1);
    expect(results).toContainEqual({ sent: false, reason: 'ALREADY_CLAIMED' });
    expect(first.bot.sendMessage.mock.calls.length + second.bot.sendMessage.mock.calls.length).toBe(1);
    const call = first.bot.sendMessage.mock.calls[0] ?? second.bot.sendMessage.mock.calls[0];
    expect(call).toEqual(['111', expect.stringContaining('Ждут согласования: 1'), { disable_web_page_preview: true }]);
    expect(first.repo.getInboxSummary).toHaveBeenCalledWith('org-1', { excludeRestricted: true });
    expect(first.prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ telegramChatId: '111', organizations: { some: { organizationId: 'org-1', role: { in: ['EDITOR', 'ADMIN', 'SUPERADMIN'] } } } }),
    }));
    await expect(second.service.sendDailyDigest('org-2', now)).resolves.toMatchObject({ sent: true });
    await expect(first.service.sendDailyDigest('org-1', new Date('2026-01-04T09:05:00Z'))).resolves.toMatchObject({ sent: true });
    expect(claims.size).toBe(3);
    expect(Array.from(claims.values())).toEqual(expect.arrayContaining([
      expect.objectContaining({ organizationId: 'org-1', action: 'TELEGRAM_DIGEST_CLAIMED', detailsJson: { dayUtc: '2026-01-03' } }),
      expect.objectContaining({ organizationId: 'org-2', action: 'TELEGRAM_DIGEST_CLAIMED', detailsJson: { dayUtc: '2026-01-03' } }),
    ]));
  });

  test.each([
    ['default immediate mode', { notification: { mode: 'IMMEDIATE' } }],
    ['OFF mode', { notification: { mode: 'OFF' } }],
    ['priority-only mode', { notification: { mode: 'PRIORITY_ONLY' } }],
    ['unbound recipient', { user: false }],
    ['group destination', { notification: { chatId: '-100111' } }],
    ['missing recipient', { notification: { chatId: undefined, allowedTelegramUserIds: [] } }],
    ['outside allowlist', { notification: { allowedTelegramUserIds: ['222'] } }],
    ['no transport', { transport: false }],
    ['empty report', { summary: { unread: 0, waitingApproval: 0, escalated: 0, leads: 0, errors: 0 } }],
  ])('does not claim or deliver a digest for %s', async (_title, options) => {
    const config = { ...options, notification: { mode: 'DIGEST', ...options.notification } };
    const { service, bot, prisma } = approvalFixture(config);
    await expect(service.sendDailyDigest('org-1', new Date('2026-01-03T11:00:00Z'))).resolves.toMatchObject({ sent: false });
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(prisma.audienceCommentAuditLog.create).not.toHaveBeenCalled();
  });

  test('digest respects the configured hour and waits until quiet hours end without consuming its daily claim', async () => {
    const { service, bot, prisma } = approvalFixture({
      notification: { mode: 'DIGEST', digestHourUtc: 2, quietHoursEnabled: true, quietHoursStartHour: 23, quietHoursEndHour: 8 },
      summary: { unread: 0, waitingApproval: 0, escalated: 0, leads: 0, errors: 1 },
    });
    await expect(service.sendDailyDigest('org-1', new Date('2026-01-03T01:00:00Z'))).resolves.toMatchObject({ reason: 'NOT_DUE' });
    await expect(service.sendDailyDigest('org-1', new Date('2026-01-03T02:05:00Z'))).resolves.toMatchObject({ reason: 'QUIET_HOURS' });
    expect(prisma.audienceCommentAuditLog.create).not.toHaveBeenCalled();
    await expect(service.sendDailyDigest('org-1', new Date('2026-01-03T08:05:00Z'))).resolves.toMatchObject({ sent: true });
    expect(bot.sendMessage).toHaveBeenCalledWith('111', expect.stringContaining('Ошибок доставки: 1'), expect.any(Object));
  });

  test('ambiguous and uncertain digest deliveries are never retried', async () => {
    const admin = { user: { telegramChatId: '111' } };
    const ambiguous = approvalFixture({ notification: { mode: 'DIGEST', chatId: undefined }, admins: [admin, admin] });
    const now = new Date('2026-01-03T09:05:00Z');
    await expect(ambiguous.service.sendDailyDigest('org-1', now)).resolves.toMatchObject({ reason: 'NO_DESTINATION_CHAT' });
    expect(ambiguous.bot.sendMessage).not.toHaveBeenCalled();
    const uncertain = approvalFixture({ notification: { mode: 'DIGEST' } });
    uncertain.bot.sendMessage.mockRejectedValueOnce(new Error('simulated network timeout'));
    await expect(uncertain.service.sendDailyDigest('org-1', now)).resolves.toMatchObject({ reason: 'DELIVERY_UNCERTAIN' });
    await expect(uncertain.service.sendDailyDigest('org-1', now)).resolves.toMatchObject({ reason: 'ALREADY_CLAIMED' });
    expect(uncertain.bot.sendMessage).toHaveBeenCalledTimes(1);
    expect(uncertain.repo.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1', action: 'TELEGRAM_DIGEST_UNCERTAIN' }));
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
      integration: { findMany: jest.fn(async () => [{ id: 'channel', organizationId: 'org', internalId: 'publicchannel', token: '-1001' }]) },
      analyticsTrackedPost: { findFirst: jest.fn(async () => ({ id: 'tracked', externalPostId: '10' })) },
    };
    let handler;
    const policy = { getIntake: jest.fn(async () => ({ enabled: true })) };
    new tgMod.AudienceCommentsTelegramService(prisma, repo, policy, {}, sync, {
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
    expect(prisma.integration.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ providerIdentifier: 'telegram', disabled: false, deletedAt: null, OR: [
        { internalId: { in: ['-1001', '1'] } }, { token: '-1001' },
      ] }), take: 2,
    }));
    prisma.integration.findMany.mockResolvedValueOnce([
      { id: 'channel', organizationId: 'org', internalId: 'publicchannel', token: '-1001' },
      { id: 'other', organizationId: 'other-org', internalId: '-1001', token: '-1001' },
    ]);
    await handler.handleDiscussionReply(message, '-1001', '10', { publishedAt });
    prisma.integration.findMany.mockResolvedValueOnce([
      { id: 'channel', organizationId: 'org', internalId: '-1001', token: '-1003' },
    ]);
    await handler.handleDiscussionReply(message, '-1001', '10', { publishedAt });
    expect(sync.ingestRemoteComment).toHaveBeenCalledTimes(5);
    expect(policy.getIntake).toHaveBeenCalledTimes(5);
    expect(policy.getIntake).toHaveBeenCalledWith('org', 'channel', 'telegram');
  });

  test('disabled Telegram intake stops incoming discussion replies before reading workspace comment data', async () => {
    const prisma = {
      integration: { findMany: jest.fn(async () => [{ id: 'channel', organizationId: 'org', internalId: 'publicchannel', token: '-1001' }]) },
      analyticsTrackedPost: { findFirst: jest.fn() },
    };
    const repo = { findMessageByExternalId: jest.fn(), findThreadById: jest.fn() };
    const sync = { ingestRemoteComment: jest.fn(), processIncomingThreadPolicy: jest.fn() };
    const policy = { getIntake: jest.fn(async () => ({ enabled: false })) };
    let handler;
    new tgMod.AudienceCommentsTelegramService(prisma, repo, policy, {}, sync, {
      registerAudienceCommentsHandler: (value) => { handler = value; },
    });
    await handler.handleDiscussionReply({ text: 'Комментарий', discussionChatId: '-1002', discussionMessageId: '21', parentDiscussionMessageId: '20' }, '-1001', '10', { publishedAt: new Date() });
    expect(policy.getIntake).toHaveBeenCalledWith('org', 'channel', 'telegram');
    expect(repo.findMessageByExternalId).not.toHaveBeenCalled();
    expect(repo.findThreadById).not.toHaveBeenCalled();
    expect(prisma.analyticsTrackedPost.findFirst).not.toHaveBeenCalled();
    expect(sync.ingestRemoteComment).not.toHaveBeenCalled();
    expect(sync.processIncomingThreadPolicy).not.toHaveBeenCalled();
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
    const sendDailyDigest = jest.fn(async () => ({ sent: true, length: 10 }));
    const activity = new AudienceCommentsActivityV1(
      {
        integration: { findMany: async () => [{ organizationId: 'org' }] },
        audienceCommentPolicy: { findMany: async () => [{ organizationId: 'org' }] },
      },
      {
        syncWorkspaceChannels: async (_org, opts) => opts.onDraftReady(payload),
        syncChannel: async (_org, _channel, opts) => opts.onDraftReady(payload),
      },
      { notifyDraftReady, sendDailyDigest, buildDigestText: async () => '0123456789' }
    );
    await activity.syncDueAudienceCommentsV1();
    await activity.syncChannelAudienceCommentsV1({ organizationId: 'org', integrationId: 'c' });
    expect(notifyDraftReady.mock.calls).toEqual([[payload], [payload]]);
    await expect(activity.sendAudienceCommentsDigestsV1()).resolves.toEqual({
      prepared: 1, digests: [{ organizationId: 'org', prepared: true, length: 10 }],
    });
    expect(sendDailyDigest).not.toHaveBeenCalled();
    await expect(activity.sendAudienceCommentsDigestsV2()).resolves.toEqual({ sent: 1 });
    expect(sendDailyDigest.mock.calls).toEqual([['org']]);
  });

  test('old digest workflow retries only prepare text and the new entrypoint sends', async () => {
    const prepare = jest.fn();
    const send = jest.fn();
    const workflows = loadTypeScriptModule(
      'apps/orchestrator/src/workflows/audience-comments.workflow.v1.ts',
      { '@temporalio/workflow': { proxyActivities: () => ({
        sendAudienceCommentsDigestsV1: prepare,
        sendAudienceCommentsDigestsV2: send,
      }) } }
    );
    await workflows.audienceCommentsDigestWorkflowV1();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    await workflows.audienceCommentsDigestWorkflowV2();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('quiet hours helper correctly handles overnight ranges', () => {
    expect(tgMod.isInTelegramQuietHours({ quietHoursEnabled: true, quietHoursStartHour: 23, quietHoursEndHour: 8 }, new Date('2026-12-19T02:00:00Z'))).toBe(true);
    expect(tgMod.isInTelegramQuietHours({ quietHoursEnabled: true, quietHoursStartHour: 23, quietHoursEndHour: 8 }, new Date('2026-12-19T14:00:00Z'))).toBe(false);
  });
});
