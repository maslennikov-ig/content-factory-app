'use strict';

module.exports = (INJECTION) => {
  const sampleThread = {
    id: 't1',
    integrationId: 'c1',
    platform: 'youtube',
    trackedPostId: 'tp1',
    externalPostId: 'vid1',
    externalPostUrl: 'https://youtube.com/watch?v=vid1',
    postTitle: INJECTION,
    latestCommentText: INJECTION,
    status: 'NEW',
    priority: 'NORMAL',
    category: 'GENUINE_QUESTION',
    unread: true,
    unanswered: true,
    messages: [{ id: 'm1', direction: 'INBOUND_VIEWER', bodyText: INJECTION }],
    drafts: [{ id: 'd1', revision: 1, currentText: 'Ответ автора', status: 'PROPOSED' }],
    deliveries: [],
  };
  const sampleDraft = {
    id: 'd1',
    threadId: 't1',
    integrationId: 'c1',
    revision: 1,
    currentText: 'Ответ автора',
    status: 'PROPOSED',
    approvedDigest: 'digest-1',
  };
  const services = {
    AudienceCommentsRepository: {
      listThreads: async () => ({ items: [sampleThread], total: 1, limit: 30, offset: 0 }),
      findThreadById: async () => sampleThread,
      findDraftById: async () => sampleDraft,
      updateThread: async () => ({ count: 1 }),
      writeAuditLog: async () => ({ id: 'a1' }),
      listAuditLogs: async () => [{ id: 'a1', action: 'REPLY_SENT' }],
    },
    AudienceCommentsPolicyService: {
      resolveEffectivePolicy: async () => ({ mode: 'MANUAL', paused: false, rules: {} }),
      listSettingsOverview: async () => ({
        workspaceDefaults: { mode: 'MANUAL', paused: false },
        globalPaused: false,
        channels: [{
          integrationId: 'c1', name: 'YouTube', provider: 'youtube', mode: 'MANUAL', paused: false,
          intakeEnabled: true, capabilities: { readiness: 'supported' },
          syncHealth: {
            status: 'PARTIAL', lastErrorCode: 'post_unavailable', lastSyncSucceededAt: null,
            skippedPosts: [{ externalPostId: 'v1', title: INJECTION, reason: 'private' }],
          },
        }],
      }),
      updatePolicy: async (_org, _u, _a, input) => ({ scopeType: input.scopeType, mode: input.mode ?? 'MANUAL', policyRevision: 2 }),
      pauseAutomation: async () => ({ paused: true }),
      resumeAutomation: async () => ({ paused: false }),
    },
    AudienceCommentsContextService: {
      buildThreadContext: async () => ({ snapshot: { version: 1, publication: { title: INJECTION }, threadHistory: [], sourcesUsed: [] }, digest: 'ctx-1' }),
    },
    AudienceCommentsSyncService: {
      syncChannel: async () => ({ ok: true, ingestedCount: 1, message: INJECTION }),
      syncWorkspaceChannels: async () => ({ syncedChannels: 1, results: [{ ok: true, message: INJECTION }] }),
      generateDraftForThread: async () => ({ draftCreated: true, draft: sampleDraft, rationale: INJECTION }),
    },
    AudienceCommentsDeliveryService: {
      editDraft: async (_org, _u, draftId, text) => ({ ...sampleDraft, id: draftId, currentText: text, revision: 2 }),
      approveDraft: async (_org, _u, _v, draftId) => ({ ...sampleDraft, id: draftId, status: 'APPROVED' }),
      sendApprovedDraft: async () => ({ duplicatePrevented: false, delivery: { id: 'del1', status: 'SENT' } }),
    },
    AudienceCommentsInsightsService: {
      getInsights: async () => ({ totalThreads: 1, potentialCustomers: [{ threadId: 't1', excerpt: INJECTION }], frequentlyAskedQuestions: [{ topic: INJECTION, count: 1 }] }),
      convertThreadsToIdea: async () => ({ leadId: 'lead1', title: 'Идея', status: 'NEW' }),
    },
    CommentProviderRegistry: {
      getMatrix: () => [{ provider: 'youtube', displayName: 'YouTube', supportsRead: true, supportsReply: true }],
    },
  };

  return {
    'comments.list': { input: { limit: 10 }, services },
    'comments.get': { input: { threadId: 't1' }, services },
    'comments.thread': { input: { threadId: 't1' }, services },
    'comments.sync': { input: { integrationId: 'c1' }, services },
    'comments.draft': { input: { threadId: 't1' }, services },
    'comments.edit': { input: { draftId: 'd1', text: 'Короткий ответ' }, services },
    'comments.approve': { input: { draftId: 'd1', expectedRevision: 1 }, services },
    'comments.send': { input: { draftId: 'd1', expectedDigest: 'digest-1' }, services, nativeApproval: {} },
    'comments.skip': { input: { threadId: 't1', reason: 'Спам' }, services },
    'comments.escalate': { input: { threadId: 't1', reason: 'Жалоба' }, services },
    'comments.mark_read': { input: { threadId: 't1', unread: false }, services },
    'comments.history': { input: { threadId: 't1' }, services },
    'comments.settings': { input: {}, services },
    'comments.settings_update': { input: { scopeType: 'CHANNEL', integrationId: 'c1', mode: 'SEMI_AUTOMATIC' }, services, nativeApproval: {} },
    'comments.insights': { input: { days: 30 }, services },
    'comments.leads': { input: { days: 30 }, services },
    'comments.ideas': { input: { threadIds: ['t1'], title: 'Новая тема' }, services },
    'comments.automation_pause': { input: { reason: 'Пауза' }, services },
    'comments.automation_resume': { input: {}, services, nativeApproval: {} },
    'comments.capabilities': { input: {}, services },
  };
};
