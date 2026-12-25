'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const nativeUsage = require('./helpers/ai-text-chain.cjs');

const ROOT = 'libraries/nestjs-libraries/src/audience-comments';
const { DEFAULT_COMMENT_POLICY_RULES: rules } = loadTypeScriptModule(`${ROOT}/audience-comments.types.ts`);

const context = {
  publication: { title: 'Как внедрить ИИ', transcript: 'Наш пример.' },
  voice: { learnedRules: [], styleSummary: 'Спокойный эксперт' },
  verifiedFacts: [],
  threadHistory: [],
  previousOwnerReplies: [],
  sourcesUsed: ['transcript'],
};

function buildAi(invoke) {
  const { AudienceCommentsAiService } = loadTypeScriptModule(`${ROOT}/audience-comments-ai.service.ts`, {
    '@contentfactory/nestjs-libraries/openai/ai.usage.service': { AiUsageService: class {} },
    '@contentfactory/nestjs-libraries/openai/ai.clients': { getChatModel: async () => ({ invoke }) },
    '@contentfactory/nestjs-libraries/openai/ai.provider.config': { requireActiveAiConfig: async () => ({ provider: 'openrouter' }) },
    '@contentfactory/nestjs-libraries/openai/ai.roles': { modelFor: () => 'configured' },
    '@contentfactory/nestjs-libraries/openai/ai.text-chain': nativeUsage,
    '../integrations/youtube-draft-provider': { youtubeDraftModel: () => ({ invoke }) },
  });
  const executeAiOperation = jest.fn(async (_org, _operation, callback) => callback());
  return { ai: new AudienceCommentsAiService({ executeAiOperation }), executeAiOperation };
}

function generate(ai, params = {}) {
  return ai.triageAndDraft({
    organizationId: 'org-a', context, rules,
    targetCommentText: 'Как это сделать?', targetAuthor: 'Ирина',
    ...params,
  });
}

describe('audience comment AI accounting and budget', () => {
  test('consented YouTube uses reported usage without recording an existing pinned ledger entry twice', async () => {
    const previous = process.env.CF_YOUTUBE_RESTRICT_API_DATA;
    try {
      process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
      const onNativeUsage = jest.fn();
      const verify = jest.fn(async () => undefined);
      const response = { content: 'Owner-reviewed reply.', usage_metadata: { input_tokens: 40, output_tokens: 4 }, response_metadata: { model: 'served', usage: { cost: 0.02 } } };
      const { ai } = buildAi(async () => response);
      await generate(ai, { platform: 'youtube', beforeRestrictedGeneration: verify, onNativeUsage });
      expect(verify).toHaveBeenCalled();
      expect(onNativeUsage).toHaveBeenLastCalledWith({ costUsd: 0.02, promptTokens: 40, completionTokens: 4, unknownCost: false });

      const { ai: accounted } = buildAi(async () => {
        nativeUsage.currentUsageLedger().record({ attempt: 1, model: 'served', costUsd: 0.02, promptTokens: 40, completionTokens: 4 });
        return response;
      });
      await generate(accounted, { platform: 'youtube', beforeRestrictedGeneration: verify, onNativeUsage });
      expect(onNativeUsage).toHaveBeenLastCalledWith({ costUsd: 0.02, promptTokens: 40, completionTokens: 4, unknownCost: false });
    } finally {
      if (previous === undefined) delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
      else process.env.CF_YOUTUBE_RESTRICT_API_DATA = previous;
    }
  });

  test('native paid silence is accounted once in its parent operation and in comment spend, excluding unrelated calls', async () => {
    const ledger = new nativeUsage.TextUsageLedger();
    ledger.record({ attempt: 1, costUsd: 9, model: 'agent' });
    const seen = jest.fn();
    const onNativeUsage = jest.fn();
    const { ai, executeAiOperation } = buildAi(async (messages) => {
      expect(messages[0].content).toContain('Write the final reply in Russian.');
      expect(messages[0].content).toContain('Never invent facts');
      expect(messages[1].content).toContain('Transcript: Наш пример.');
      expect(messages[1].content).toContain('Как это сделать?');
      nativeUsage.currentUsageLedger().record({
        attempt: 1, model: 'served', promptTokens: 200, completionTokens: 3, costUsd: 0.02,
      });
      return { content: '[SILENCE]' };
    });
    const result = await nativeUsage.runWithAiExecutionUsage({ text: seen }, () =>
      nativeUsage.runWithUsageLedger(ledger, () => generate(ai, { onNativeUsage }))
    );
    expect(result.intentionalSilence).toBe(true);
    expect(result.modelId).toBe('served');
    expect(result.promptTokens).toBe(200);
    expect(result.estimatedCostUsd).toBeNull();
    expect(ledger.calls).toHaveLength(2);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(executeAiOperation).toHaveBeenCalledTimes(1);
    expect(onNativeUsage).toHaveBeenCalledWith({ costUsd: 0.02, promptTokens: 200, completionTokens: 3, unknownCost: false });
  });

  test('a possibly billed provider error and a successful response without money are recorded honestly', async () => {
    const onNativeUsage = jest.fn();
    const { ai: failed } = buildAi(async () => {
      nativeUsage.currentUsageLedger().record({ attempt: 1, failed: true, possiblyBilled: true });
      throw new Error('timeout');
    });
    await expect(generate(failed, { onNativeUsage })).rejects.toThrow('timeout');
    expect(onNativeUsage).toHaveBeenNthCalledWith(1, { costUsd: null, promptTokens: null, completionTokens: null, unknownCost: true });
    const { ai: unknown } = buildAi(async () => {
      nativeUsage.currentUsageLedger().record({ attempt: 1, promptTokens: 100, completionTokens: 10 });
      return { content: 'Короткий ответ.' };
    });
    await generate(unknown, { onNativeUsage });
    expect(onNativeUsage).toHaveBeenNthCalledWith(2, { costUsd: null, promptTokens: 100, completionTokens: 10, unknownCost: true });
  });

  test('positive budget blocks paid requests, preserving no-cost safety triage', async () => {
    const invoke = jest.fn();
    const { ai, executeAiOperation } = buildAi(invoke);
    const beforeGeneration = jest.fn(async () => ({ allowed: false, reason: 'Лимит расходов' }));
    const onNativeUsage = jest.fn();
    const denied = await generate(ai, { beforeGeneration, onNativeUsage, forceDraft: true });
    expect(denied).toMatchObject({ budgetBlocked: true, suggestedText: null, rationale: 'Лимит расходов' });
    const risky = await generate(ai, { beforeGeneration, onNativeUsage, targetCommentText: 'Верните деньги!' });
    expect(risky.triage.shouldEscalate).toBe(true);
    expect(beforeGeneration).toHaveBeenCalledTimes(1);
    expect(executeAiOperation).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(onNativeUsage).not.toHaveBeenCalled();
  });

  test('the shared thread entry point meters a paid request from a manual regeneration or automation', async () => {
    const invoke = jest.fn();
    const { ai } = buildAi(invoke);
    const { AudienceCommentsSyncService } = loadTypeScriptModule(`${ROOT}/audience-comments-sync.service.ts`);
    const thread = {
      id: 'thread', integrationId: 'channel', platform: 'instagram', unanswered: true, latestCommentAt: new Date(),
      messages: [{ direction: 'INBOUND_VIEWER', remoteState: 'VISIBLE', bodyText: 'Как это сделать?', authorName: 'Ирина' }],
    };
    const repo = {
      findThreadById: async () => thread,
      updateThread: jest.fn(),
      createDraft: jest.fn(),
      writeAuditLog: jest.fn(),
    };
    const policy = {
      resolveEffectivePolicy: async () => ({ mode: 'SEMI_AUTOMATIC', rules }),
      checkAiBudget: jest.fn(async () => ({ allowed: false, reason: 'Лимит расходов' })),
    };
    const service = new AudienceCommentsSyncService({}, repo, policy, { buildThreadContext: async () => ({ snapshot: context }) }, ai, {}, {});
    const onDemand = await service.generateDraftForThread('org-a', 'thread', { source: 'AI_ON_DEMAND' });
    const automated = await service.processIncomingThreadPolicy('org-a', 'thread');
    expect(onDemand.skippedReason).toBe('BUDGET_LIMIT');
    expect(automated.skippedReason).toBe('BUDGET_LIMIT');
    expect(policy.checkAiBudget).toHaveBeenCalledTimes(2);
    expect(repo.writeAuditLog).toHaveBeenCalledTimes(2);
    expect(repo.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-a', action: 'AI_BUDGET_LIMIT_REACHED' }));
    expect(repo.createDraft).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  test('cost and unknown-price evidence are tenant- and period-scoped, using native comment usage plus legacy estimates', async () => {
    const now = new Date('2026-12-19T12:00:00Z');
    const records = [
      { organizationId: 'org-a', action: 'AI_GENERATION_USAGE', createdAt: new Date('2026-12-18T12:00:00Z'), detailsJson: { costUsd: 0.25, unknownCost: false } },
      { organizationId: 'org-a', action: 'AI_GENERATION_USAGE', createdAt: now, detailsJson: { costUsd: 0.5, unknownCost: false } },
      { organizationId: 'org-b', action: 'AI_GENERATION_USAGE', createdAt: now, detailsJson: { costUsd: 50, unknownCost: true } },
      { organizationId: 'org-a', action: 'AI_GENERATION_USAGE', createdAt: new Date('2026-11-18T12:00:00Z'), detailsJson: { costUsd: null, unknownCost: true } },
      { organizationId: 'org-a', action: 'OTHER', createdAt: now, detailsJson: { costUsd: 50 } },
    ];
    const findMany = jest.fn(async ({ where }) => records.filter((row) => row.organizationId === where.organizationId && row.action === where.action && row.createdAt >= where.createdAt.gte));
    const prisma = {
      audienceCommentAuditLog: { findMany },
      audienceCommentDraft: { aggregate: async () => ({ _sum: { estimatedCostUsd: 0.125 } }) },
    };
    const { AudienceCommentsRepository } = loadTypeScriptModule(`${ROOT}/audience-comments.repository.ts`);
    const { AudienceCommentsPolicyService } = loadTypeScriptModule(`${ROOT}/audience-comments-policy.service.ts`, {
      './audience-comments.repository': { AudienceCommentsRepository },
    });
    const policy = new AudienceCommentsPolicyService(new AudienceCommentsRepository(prisma), prisma, {});
    expect(await policy.checkAiBudget('org-a', { ...rules, dailyAiBudgetUsd: 0.6 }, now)).toMatchObject({ allowed: false, dailySpent: 0.625, monthlySpent: 0.875 });
    expect(await policy.checkAiBudget('org-a', { ...rules, dailyAiBudgetUsd: 1, monthlyAiBudgetUsd: 0.85 }, now)).toMatchObject({ allowed: false });
    expect(await policy.checkAiBudget('org-a', rules, now)).toMatchObject({ allowed: true });
    records.push({ organizationId: 'org-a', action: 'AI_GENERATION_USAGE', createdAt: now, detailsJson: { costUsd: null, unknownCost: true } });
    expect(await policy.checkAiBudget('org-a', rules, now)).toMatchObject({ allowed: false, reason: expect.stringContaining('не сообщил') });
    expect(await policy.checkAiBudget('org-a', { ...rules, dailyAiBudgetUsd: 0, monthlyAiBudgetUsd: 0 }, now)).toMatchObject({ allowed: true });
  });
});
