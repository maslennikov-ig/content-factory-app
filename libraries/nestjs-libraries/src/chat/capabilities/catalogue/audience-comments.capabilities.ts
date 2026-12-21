import { z } from 'zod';
import { AudienceCommentsController } from '@contentfactory/backend/api/routes/audience-comments.controller';
import { AudienceCommentsRepository } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments.repository';
import { AudienceCommentsPolicyService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-policy.service';
import { AudienceCommentsContextService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-context.service';
import { AudienceCommentsSyncService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-sync.service';
import { AudienceCommentsDeliveryService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-delivery.service';
import { AudienceCommentsInsightsService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-insights.service';
import { CommentProviderRegistry } from '@contentfactory/nestjs-libraries/audience-comments/providers/comment-provider.registry';
import type {
  CommentOperatingMode,
  CommentPolicyScopeType,
  CommentPriority,
  CommentThreadStatus,
} from '@contentfactory/nestjs-libraries/audience-comments/audience-comments.types';
import { defineCapability, door } from '../capability.types';
import { isYouTubeDataRestricted } from '../../../integrations/youtube-data-policy';
import { allowedYoutubeCommentRead, restrictedYoutubeEgress, youtubeEgressFailure } from '../youtube-tool-egress';

const idStr = z.string().min(1).max(160);

export const commentsList = defineCapability({
  id: 'comments.list',
  group: 'comments',
  label: { ru: 'Список комментариев', en: 'List comments' },
  description:
    'List audience comment threads across all connected channels with filters by platform, channel (`integrationId`), post, campaign, status, category, priority, unread, unanswered, lead flag, date range, search and sorting. Read-only.',
  input: z.object({
    platform: z.string().max(64).optional(),
    integrationId: idStr.optional(),
    campaignId: idStr.optional(),
    status: z
      .enum([
        'NEW',
        'WAITING_APPROVAL',
        'ANSWERED',
        'EXTERNALLY_ANSWERED',
        'SKIPPED',
        'ESCALATED',
        'ERROR',
      ])
      .optional(),
    category: z.string().max(64).optional(),
    priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).optional(),
    unread: z.boolean().optional(),
    unanswered: z.boolean().optional(),
    isPotentialLead: z.boolean().optional(),
    dateFrom: z.string().max(64).optional(),
    dateTo: z.string().max(64).optional(),
    search: z.string().max(200).optional(),
    sort: z.enum(['newest', 'oldest', 'priority', 'unanswered']).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  risk: 'read',
  door: door(AudienceCommentsController, 'listThreads'),
  untrusted: ['channel-post'],
  run: async (ctx, input) => {
    const repo = ctx.service(AudienceCommentsRepository);
    const channel = await allowedYoutubeCommentRead(ctx, 'comments.list', input, ctx.entrance);
    const result = await repo.listThreads(ctx.organizationId, {
      ...(restrictedYoutubeEgress() && !channel ? {excludeRestricted: true} : {}),
      platform: input.platform,
      integrationId: input.integrationId,
      campaignId: input.campaignId,
      status: input.status as CommentThreadStatus | undefined,
      category: input.category,
      priority: input.priority as CommentPriority | undefined,
      unread: input.unread,
      unanswered: input.unanswered,
      isPotentialLead: input.isPotentialLead,
      dateFrom: input.dateFrom ? new Date(input.dateFrom) : undefined,
      dateTo: input.dateTo ? new Date(input.dateTo) : undefined,
      search: input.search,
      sort: input.sort,
      limit: input.limit,
      offset: input.offset,
    });
    if (!restrictedYoutubeEgress()) return result;
    return {...result, items: result.items.map(({contextSnapshotJson: _, ...thread}) => thread)};
  },
  summarize: (output) => output,
});

export const commentsGet = defineCapability({
  id: 'comments.get',
  group: 'comments',
  label: { ru: 'Открыть комментарий', en: 'Get comment' },
  description:
    'Get one audience comment thread with its current draft, delivery receipt, policy, and grounded publication context.',
  input: z.object({ threadId: idStr }),
  risk: 'read',
  door: door(AudienceCommentsController, 'getThread'),
  untrusted: ['channel-post'],
  run: async (ctx, input) => {
    const repo = ctx.service(AudienceCommentsRepository);
    const thread = await repo.findThreadById(ctx.organizationId, input.threadId);
    if (!thread) return { found: false, threadId: input.threadId };
    const restricted = isYouTubeDataRestricted(thread.platform);
    if (restricted && await allowedYoutubeCommentRead(ctx, 'comments.get', input, ctx.entrance) !== thread.integrationId) throw youtubeEgressFailure();
    const effective = await ctx
      .service(AudienceCommentsPolicyService)
      .resolveEffectivePolicy(ctx.organizationId, {
        integrationId: thread.integrationId,
        trackedPostId: thread.trackedPostId,
      });
    const context = await ctx
      .service(AudienceCommentsContextService)
      .buildThreadContext(ctx.organizationId, input.threadId);
    if (!restrictedYoutubeEgress()) return { found: true, thread, policy: effective, context: context.snapshot };
    // The historical snapshot may include workspace-wide voice and fact data.
    // Consent here authorizes the selected comment and publication only.
    const {contextSnapshotJson: _, ...selectedThread} = thread;
    const {publication, threadHistory, previousOwnerReplies} = context.snapshot;
    return {found: true, thread: selectedThread, policy: effective, context: {publication, threadHistory, previousOwnerReplies}};
  },
  summarize: (output) => output,
});

export const commentsThread = defineCapability({
  id: 'comments.thread',
  group: 'comments',
  label: { ru: 'История ветки', en: 'Comment thread history' },
  description:
    'Read the full available conversation history and publication context snapshot for one audience comment thread.',
  input: z.object({ threadId: idStr }),
  risk: 'read',
  door: door(AudienceCommentsController, 'getThread'),
  untrusted: ['channel-post'],
  run: async (ctx, input) => {
    const repo = ctx.service(AudienceCommentsRepository);
    const thread = await repo.findThreadById(ctx.organizationId, input.threadId);
    if (!thread) return { found: false, messages: [] };
    if (isYouTubeDataRestricted(thread.platform) && await allowedYoutubeCommentRead(ctx, 'comments.thread', input, ctx.entrance) !== thread.integrationId) throw youtubeEgressFailure();
    return {
      found: true,
      threadId: thread.id,
      platform: thread.platform,
      externalPostUrl: thread.externalPostUrl,
      messages: thread.messages,
      drafts: thread.drafts,
    };
  },
  summarize: (output) => output,
});

export const commentsSync = defineCapability({
  id: 'comments.sync',
  group: 'comments',
  label: { ru: 'Синхронизировать комментарии', en: 'Sync comments' },
  description:
    'Trigger comment synchronization for one channel (`integrationId`) or all connected channels. Bounded historical backfill never triggers automatic replies.',
  input: z.object({
    integrationId: idStr.optional(),
    isBackfill: z.boolean().optional(),
    limitPosts: z.number().int().min(1).max(100).optional(),
  }),
  risk: 'write',
  door: door(AudienceCommentsController, 'syncComments'),
  untrusted: ['channel-post'],
  run: async (ctx, input) => {
    const sync = ctx.service(AudienceCommentsSyncService);
    if (input.integrationId) {
      return sync.syncChannel(ctx.organizationId, input.integrationId, {
        isBackfill: input.isBackfill,
        limitPosts: input.limitPosts,
      });
    }
    return sync.syncWorkspaceChannels(ctx.organizationId, {
      isBackfill: input.isBackfill,
      limitPosts: input.limitPosts,
    });
  },
  summarize: (output) => output,
});

export const commentsDraft = defineCapability({
  id: 'comments.draft',
  group: 'comments',
  label: { ru: 'Подготовить ответ ИИ', en: 'Generate AI reply draft' },
  description:
    'Generate or regenerate a context-aware reply draft for one comment thread using the channel voice profile, publication context, and verified facts.',
  input: z.object({
    threadId: idStr,
    extraInstruction: z.string().max(1000).optional(),
    forceDraft: z.boolean().optional(),
  }),
  risk: 'paid',
  door: door(AudienceCommentsController, 'generateDraft'),
  untrusted: ['channel-post'],
  run: async (ctx, input) =>
    ctx.service(AudienceCommentsSyncService).generateDraftForThread(
      ctx.organizationId,
      input.threadId,
      {
        source: 'AI_ON_DEMAND',
        extraInstruction: input.extraInstruction,
        forceDraft: input.forceDraft ?? true,
      }
    ),
  summarize: (output) => output,
});

export const commentsEdit = defineCapability({
  id: 'comments.edit',
  group: 'comments',
  label: { ru: 'Изменить черновик ответа', en: 'Edit reply draft' },
  description:
    'Edit the text of a proposed reply draft. Editing increments revision and clears prior approval so only the exact new text can be approved and sent.',
  input: z.object({
    draftId: idStr,
    text: z.string().min(1).max(4000),
  }),
  risk: 'write',
  door: door(AudienceCommentsController, 'editDraft'),
  untrusted: [],
  run: async (ctx, input) =>
    ctx
      .service(AudienceCommentsDeliveryService)
      .editDraft(ctx.organizationId, ctx.userId, input.draftId, input.text),
  summarize: (output) => output,
});

export const commentsApprove = defineCapability({
  id: 'comments.approve',
  group: 'comments',
  label: { ru: 'Согласовать черновик', en: 'Approve reply draft' },
  description:
    'Approve one exact draft revision (binding its digest to the target comment hash) or explicitly selected `draftIds` for review.',
  input: z.object({
    draftId: idStr,
    expectedRevision: z.number().int().min(1).optional(),
  }),
  risk: 'write',
  door: door(AudienceCommentsController, 'approveDraft'),
  untrusted: [],
  run: async (ctx, input) =>
    ctx
      .service(AudienceCommentsDeliveryService)
      .approveDraft(
        ctx.organizationId,
        ctx.userId,
        ctx.entrance === 'mcp' ? 'MCP' : 'WEB_UI',
        input.draftId,
        input.expectedRevision
      ),
  summarize: (output) => output,
});

export const commentsSend = defineCapability({
  id: 'comments.send',
  group: 'comments',
  label: { ru: 'Отправить ответ', en: 'Send approved reply' },
  description:
    'Send an exact approved reply draft to the external platform. Requires explicit human confirmation (`confirm`). Prevents duplicates across UI, MCP, and Telegram.',
  input: z.object({
    draftId: idStr,
    expectedDigest: z.string().min(1).max(128).optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  }),
  risk: 'confirm',
  mcpConfirm: 'ask',
  door: door(AudienceCommentsController, 'sendDraft'),
  untrusted: [],
  describeApproval: async (ctx, input) => {
    const draft = await ctx
      .service(AudienceCommentsRepository)
      .findDraftById(ctx.organizationId, input.draftId);
    const preview = draft?.currentText?.slice(0, 120) ?? input.draftId;
    return ctx.language === 'ru'
      ? `Отправить ответ на платформу: «${preview}»`
      : `Send reply to platform: "${preview}"`;
  },
  run: async (ctx, input) =>
    ctx.service(AudienceCommentsDeliveryService).sendApprovedDraft(
      ctx.organizationId,
      ctx.userId,
      ctx.entrance === 'mcp' ? 'MCP' : 'WEB_UI',
      {
        draftId: input.draftId,
        expectedDigest: input.expectedDigest,
        idempotencyKey: input.idempotencyKey,
      }
    ),
  summarize: (output) => output,
});

export const commentsSkip = defineCapability({
  id: 'comments.skip',
  group: 'comments',
  label: { ru: 'Пропустить комментарий', en: 'Skip comment' },
  description: 'Mark an audience comment thread as skipped with an optional reason.',
  input: z.object({
    threadId: idStr,
    reason: z.string().max(500).optional(),
  }),
  risk: 'write',
  door: door(AudienceCommentsController, 'skipThread'),
  untrusted: [],
  run: async (ctx, input) => {
    const repo = ctx.service(AudienceCommentsRepository);
    const thread = await repo.findThreadById(ctx.organizationId, input.threadId);
    if (!thread) return { ok: false, reason: 'NOT_FOUND' };
    await repo.updateThread(ctx.organizationId, input.threadId, {
      status: 'SKIPPED',
      unread: false,
    });
    await repo.writeAuditLog({
      organizationId: ctx.organizationId,
      integrationId: thread.integrationId,
      threadId: input.threadId,
      action: 'THREAD_SKIPPED',
      actorType: ctx.entrance === 'mcp' ? 'MCP_AGENT' : 'USER',
      actorUserId: ctx.userId,
      detailsJson: { reason: input.reason ?? null },
    });
    return { ok: true, threadId: input.threadId, status: 'SKIPPED' };
  },
  summarize: (output) => output,
});

export const commentsEscalate = defineCapability({
  id: 'comments.escalate',
  group: 'comments',
  label: { ru: 'Эскалировать комментарий', en: 'Escalate comment' },
  description:
    'Escalate a sensitive or commercial audience comment thread for owner review.',
  input: z.object({
    threadId: idStr,
    reason: z.string().max(500).optional(),
  }),
  risk: 'write',
  door: door(AudienceCommentsController, 'escalateThread'),
  untrusted: [],
  run: async (ctx, input) => {
    const repo = ctx.service(AudienceCommentsRepository);
    const thread = await repo.findThreadById(ctx.organizationId, input.threadId);
    if (!thread) return { ok: false, reason: 'NOT_FOUND' };
    await repo.updateThread(ctx.organizationId, input.threadId, {
      status: 'ESCALATED',
      priority: 'HIGH',
      escalationReason: input.reason ?? 'Эскалировано агентом для проверки владельцем.',
    });
    await repo.writeAuditLog({
      organizationId: ctx.organizationId,
      integrationId: thread.integrationId,
      threadId: input.threadId,
      action: 'THREAD_ESCALATED',
      actorType: ctx.entrance === 'mcp' ? 'MCP_AGENT' : 'USER',
      actorUserId: ctx.userId,
      detailsJson: { reason: input.reason ?? null },
    });
    return { ok: true, threadId: input.threadId, status: 'ESCALATED' };
  },
  summarize: (output) => output,
});

export const commentsMarkRead = defineCapability({
  id: 'comments.mark_read',
  group: 'comments',
  label: { ru: 'Отметить прочитанным', en: 'Mark comment read' },
  description: 'Mark an audience comment thread as read or unread.',
  input: z.object({
    threadId: idStr,
    unread: z.boolean().optional(),
  }),
  risk: 'write',
  door: door(AudienceCommentsController, 'markRead'),
  untrusted: [],
  run: async (ctx, input) => {
    await ctx
      .service(AudienceCommentsRepository)
      .updateThread(ctx.organizationId, input.threadId, {
        unread: input.unread ?? false,
      });
    return { ok: true, threadId: input.threadId, unread: input.unread ?? false };
  },
  summarize: (output) => output,
});

export const commentsHistory = defineCapability({
  id: 'comments.history',
  group: 'comments',
  label: { ru: 'История действий', en: 'Comment audit history' },
  description:
    'Read persistent delivery and audit history for comments, policy switches, approvals, and pauses.',
  input: z.object({
    threadId: idStr.optional(),
    integrationId: idStr.optional(),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  risk: 'read',
  door: door(AudienceCommentsController, 'getHistory'),
  untrusted: [],
  run: async (ctx, input) => ({
    items: await ctx.service(AudienceCommentsRepository).listAuditLogs(
      ctx.organizationId,
      input
    ),
  }),
  summarize: (output) => output,
});

export const commentsSettings = defineCapability({
  id: 'comments.settings',
  group: 'comments',
  label: { ru: 'Настройки комментариев', en: 'Comment settings' },
  description:
    'Read workspace defaults, global emergency pause state, and per-channel operating mode/rules/sync health.',
  input: z.object({}),
  risk: 'read',
  door: door(AudienceCommentsController, 'getSettings'),
  untrusted: ['channel-post'],
  run: async (ctx) => {
    const overview = await ctx
      .service(AudienceCommentsPolicyService)
      .listSettingsOverview(ctx.organizationId);
    return {...overview, channels: overview.channels.filter(channel => !isYouTubeDataRestricted(channel.provider))};
  },
  summarize: (output) => output,
});

export const commentsSettingsUpdate = defineCapability({
  id: 'comments.settings_update',
  group: 'comments',
  label: { ru: 'Изменить режим комментариев', en: 'Update comment policy' },
  description:
    'Update workspace default, channel, or publication comment operating mode (MANUAL, SEMI_AUTOMATIC, AUTOMATIC) or safety rules. Admin only; requires confirmation.',
  input: z.object({
    scopeType: z.enum(['WORKSPACE_DEFAULT', 'CHANNEL', 'PUBLICATION']),
    integrationId: idStr.optional(),
    trackedPostId: idStr.optional(),
    mode: z.enum(['MANUAL', 'SEMI_AUTOMATIC', 'AUTOMATIC']).optional(),
    maxReplyLength: z.number().int().min(80).max(2000).optional(),
    dailyAiBudgetUsd: z.number().min(0).max(1000).optional(),
    monthlyAiBudgetUsd: z.number().min(0).max(10000).optional(),
  }),
  risk: 'confirm',
  mcpConfirm: 'ask',
  door: door(AudienceCommentsController, 'updateSettings'),
  untrusted: [],
  describeApproval: async (ctx, input) => {
    const modeLabel = input.mode ?? 'без смены режима';
    return ctx.language === 'ru'
      ? `Изменить политику комментариев (${input.scopeType}${input.integrationId ? ` · ${input.integrationId}` : ''}) → ${modeLabel}`
      : `Update comment policy (${input.scopeType}${input.integrationId ? ` · ${input.integrationId}` : ''}) → ${modeLabel}`;
  },
  run: async (ctx, input) =>
    ctx.service(AudienceCommentsPolicyService).updatePolicy(
      ctx.organizationId,
      ctx.userId,
      ctx.entrance === 'mcp' ? 'MCP_AGENT' : 'USER',
      {
        scopeType: input.scopeType as CommentPolicyScopeType,
        integrationId: input.integrationId,
        trackedPostId: input.trackedPostId,
        mode: input.mode as CommentOperatingMode | undefined,
        rules: {
          ...(input.maxReplyLength !== undefined
            ? { maxReplyLength: input.maxReplyLength }
            : {}),
          ...(input.dailyAiBudgetUsd !== undefined
            ? { dailyAiBudgetUsd: input.dailyAiBudgetUsd }
            : {}),
          ...(input.monthlyAiBudgetUsd !== undefined
            ? { monthlyAiBudgetUsd: input.monthlyAiBudgetUsd }
            : {}),
        },
      }
    ),
  summarize: (output) => output,
});

export const commentsInsights = defineCapability({
  id: 'comments.insights',
  group: 'comments',
  label: { ru: 'Инсайты аудитории', en: 'Audience insights' },
  description:
    'Analyze audience comments for FAQs, recurring problems, tutorial requests, confusing publications, objections, and suggested future content topics.',
  input: z.object({
    integrationId: idStr.optional(),
    days: z.number().int().min(1).max(365).optional(),
  }),
  risk: 'read',
  door: door(AudienceCommentsController, 'getInsights'),
  untrusted: ['channel-post'],
  run: async (ctx, input) => {
    const report = await ctx
      .service(AudienceCommentsInsightsService)
      .getInsights(ctx.organizationId, input);
    return { ...report } as Record<string, unknown>;
  },
  summarize: (output) => output,
});

export const commentsLeads = defineCapability({
  id: 'comments.leads',
  group: 'comments',
  label: { ru: 'Потенциальные клиенты', en: 'Comment leads' },
  description:
    'List potential customers and commercial inquiries surfaced from audience comments.',
  input: z.object({
    integrationId: idStr.optional(),
    days: z.number().int().min(1).max(365).optional(),
  }),
  risk: 'read',
  door: door(AudienceCommentsController, 'listLeads'),
  untrusted: ['channel-post'],
  run: async (ctx, input) => {
    const report = await ctx
      .service(AudienceCommentsInsightsService)
      .getInsights(ctx.organizationId, input);
    return {
      total: report.potentialCustomers.length,
      leads: report.potentialCustomers,
    };
  },
  summarize: (output) => output,
});

export const commentsIdeas = defineCapability({
  id: 'comments.ideas',
  group: 'comments',
  label: { ru: 'Идея из комментариев', en: 'Convert comments to idea' },
  description:
    'Convert selected audience comment threads into a content idea inside the workspace ContentLead ideas queue, preserving links to source conversations.',
  input: z.object({
    threadIds: z.array(idStr).min(1).max(20),
    title: z.string().max(200).optional(),
    note: z.string().max(1000).optional(),
  }),
  risk: 'write',
  door: door(AudienceCommentsController, 'convertToIdea'),
  untrusted: [],
  run: async (ctx, input) =>
    ctx
      .service(AudienceCommentsInsightsService)
      .convertThreadsToIdea(ctx.organizationId, ctx.userId, {
        ...input,
        threadIds: input.threadIds ?? [],
      }),
  summarize: (output) => output,
});

export const commentsAutomationPause = defineCapability({
  id: 'comments.automation_pause',
  group: 'comments',
  label: { ru: 'Пауза автоответов', en: 'Pause comment automation' },
  description:
    'Immediately pause automatic comment responses globally (if `integrationId` omitted) or for one channel. Admin only.',
  input: z.object({
    integrationId: idStr.optional(),
    reason: z.string().max(500).optional(),
  }),
  risk: 'write',
  door: door(AudienceCommentsController, 'pauseAutomation'),
  untrusted: [],
  run: async (ctx, input) =>
    ctx.service(AudienceCommentsPolicyService).pauseAutomation(
      ctx.organizationId,
      ctx.userId,
      ctx.entrance === 'mcp' ? 'MCP_AGENT' : 'USER',
      input
    ),
  summarize: (output) => output,
});

export const commentsAutomationResume = defineCapability({
  id: 'comments.automation_resume',
  group: 'comments',
  label: { ru: 'Возобновить автоответы', en: 'Resume comment automation' },
  description:
    'Resume automatic comment responses globally or for one channel after an emergency pause. Admin only; requires confirmation.',
  input: z.object({
    integrationId: idStr.optional(),
  }),
  risk: 'confirm',
  mcpConfirm: 'ask',
  door: door(AudienceCommentsController, 'resumeAutomation'),
  untrusted: [],
  describeApproval: async (ctx, input) =>
    ctx.language === 'ru'
      ? `Возобновить автоответы на комментарии${input.integrationId ? ` для канала ${input.integrationId}` : ' во всём пространстве'}`
      : `Resume automatic comment replies${input.integrationId ? ` for channel ${input.integrationId}` : ' across the workspace'}`,
  run: async (ctx, input) =>
    ctx.service(AudienceCommentsPolicyService).resumeAutomation(
      ctx.organizationId,
      ctx.userId,
      ctx.entrance === 'mcp' ? 'MCP_AGENT' : 'USER',
      input
    ),
  summarize: (output) => output,
});

export const commentsCapabilities = defineCapability({
  id: 'comments.capabilities',
  group: 'comments',
  label: { ru: 'Возможности платформ', en: 'Comment platform capabilities' },
  description:
    'Inspect the full 34-provider comment capability matrix and live readiness/available modes for every connected channel.',
  input: z.object({}),
  risk: 'read',
  door: door(AudienceCommentsController, 'getCapabilities'),
  untrusted: [],
  run: async (ctx) => {
    const overview = await ctx
      .service(AudienceCommentsPolicyService)
      .listSettingsOverview(ctx.organizationId);
    return {
      matrix: ctx.service(CommentProviderRegistry).getMatrix().filter(entry => !isYouTubeDataRestricted(entry.provider)),
      channels: overview.channels.filter(ch => !isYouTubeDataRestricted(ch.provider)).map((ch) => ({
        integrationId: ch.integrationId,
        name: ch.name,
        provider: ch.provider,
        mode: ch.mode,
        paused: ch.paused,
        intakeEnabled: ch.intakeEnabled,
        syncHealth: {
          status: ch.syncHealth.status,
          lastErrorCode: ch.syncHealth.lastErrorCode,
          lastSyncSucceededAt: ch.syncHealth.lastSyncSucceededAt,
        },
        capabilities: ch.capabilities,
      })),
    };
  },
  summarize: (output) => output,
});

export const AUDIENCE_COMMENTS_CAPABILITIES = [
  commentsList,
  commentsGet,
  commentsThread,
  commentsSync,
  commentsDraft,
  commentsEdit,
  commentsApprove,
  commentsSend,
  commentsSkip,
  commentsEscalate,
  commentsMarkRead,
  commentsHistory,
  commentsSettings,
  commentsSettingsUpdate,
  commentsInsights,
  commentsLeads,
  commentsIdeas,
  commentsAutomationPause,
  commentsAutomationResume,
  commentsCapabilities,
] as const;
