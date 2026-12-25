'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const ROOT = 'libraries/nestjs-libraries/src/audience-comments';
const { AudienceCommentsRepository } = loadTypeScriptModule(`${ROOT}/audience-comments.repository.ts`);
const { AudienceCommentsInsightsService } = loadTypeScriptModule(`${ROOT}/audience-comments-insights.service.ts`);
const { AudienceCommentsLearningService } = loadTypeScriptModule(`${ROOT}/audience-comments-learning.service.ts`);
const { AudienceCommentsSyncService } = loadTypeScriptModule(`${ROOT}/audience-comments-sync.service.ts`);

describe('restricted comment aggregate and learning queries', () => {
  let previous;
  beforeEach(() => {
    previous = process.env.CF_YOUTUBE_RESTRICT_API_DATA;
    process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true';
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
    else process.env.CF_YOUTUBE_RESTRICT_API_DATA = previous;
  });

  const rows = [
    { id: 'legacy-youtube', organizationId: 'org', integrationId: 'yt', platform: 'youtube', latestCommentText: 'Restricted example', category: 'POTENTIAL_CUSTOMER', isPotentialLead: true, unread: true, unanswered: true, status: 'WAITING_APPROVAL' },
    { id: 'allowed-instagram', organizationId: 'org', integrationId: 'ig', platform: 'instagram', latestCommentText: 'Allowed example', category: 'POTENTIAL_CUSTOMER', isPotentialLead: true, unread: true, unanswered: true, status: 'WAITING_APPROVAL' },
  ];

  function matches(row, where) {
    return Object.entries(where).every(([key, value]) => {
      if (key === 'AND') return value.every(term => matches(row, term));
      if (key === 'OR') return value.some(term => matches(row, term));
      if (key === 'drafts') return (row.drafts ?? []).some(draft => matches(draft, value.some));
      if (key === 'latestCommentAt') return true;
      if (value && typeof value === 'object' && 'not' in value) return row[key] !== value.not;
      if (value && typeof value === 'object' && 'in' in value) return value.in.includes(row[key]);
      if (value && typeof value === 'object' && 'gte' in value) return row[key] >= value.gte;
      return row[key] === value;
    });
  }

  function fixture(youtubeDraftCreatedAt) {
    const data = rows.map(row => row.platform === 'youtube' && youtubeDraftCreatedAt
      ? { ...row, drafts: [{ createdAt: youtubeDraftCreatedAt, source: 'AI_ON_DEMAND', status: 'PROPOSED' }] }
      : row);
    const feedback = data.map(row => ({
      ...row, eventType: 'APPROVED_EDITED', suggestedText: row.latestCommentText,
      createdAt: new Date(), appliedToLearning: false, revertedAt: null,
    }));
    const integrations = [
      { id: 'yt', organizationId: 'org', providerIdentifier: 'youtube' },
      { id: 'ig', organizationId: 'org', providerIdentifier: 'instagram' },
    ];
    const prisma = {
      integration: { findMany: jest.fn(async ({ where }) => integrations.filter(row => matches(row, where))) },
      audienceCommentThread: {
        findMany: jest.fn(async ({ where }) => data.filter(row => matches(row, where))),
        count: jest.fn(async ({ where }) => data.filter(row => matches(row, where)).length),
      },
      audienceCommentFeedbackEvent: { findMany: jest.fn(async ({ where }) => feedback.filter(row => matches(row, where))) },
    };
    const repo = new AudienceCommentsRepository(prisma);
    jest.spyOn(repo, 'getYouTubeConsent').mockResolvedValue({ ai: false, telegram: false, agents: false });
    const insights = new AudienceCommentsInsightsService(repo, prisma);
    const learning = new AudienceCommentsLearningService(repo, prisma);
    return { repo, prisma, insights, learning };
  }

  test('raw inbox preserves YouTube comments but approval, lead, category and shared agent queries omit them', async () => {
    const { repo } = fixture();
    expect(await repo.listThreads('org', {})).toMatchObject({ total: 2 });
    for (const filter of [{ excludeRestricted: true }, { isPotentialLead: true }, { category: 'POTENTIAL_CUSTOMER' }, { status: 'WAITING_APPROVAL' }]) {
      const { items, total } = await repo.listThreads('org', filter);
      expect(total).toBe(1);
      expect(items.map(row => row.platform)).toEqual(['instagram']);
    }
    expect(await repo.listThreads('org', { platform: 'youtube', excludeRestricted: true })).toMatchObject({ total: 0 });
    expect(await repo.getInboxSummary('org')).toMatchObject({ total: 2, unread: 2, waitingApproval: 1, leads: 1 });
    expect(await repo.getInboxSummary('org', { excludeRestricted: true })).toMatchObject({ total: 1, unread: 1, waitingApproval: 1, leads: 1 });
  });

  test('a stale platform label cannot disclose a YouTube channel in shared queries', async () => {
    const { repo, prisma } = fixture();
    const legacy = { ...rows[0], platform: 'instagram' };
    prisma.audienceCommentThread.findMany.mockImplementation(async ({ where }) => [legacy].filter(row => matches(row, where)));
    prisma.audienceCommentThread.count.mockImplementation(async ({ where }) => Number(matches(legacy, where)));
    prisma.integration.findFirst = async () => ({ providerIdentifier: 'youtube' });
    prisma.audienceCommentThread.findFirst = async () => legacy;
    expect(await repo.findThreadById('org', legacy.id)).toMatchObject({ platform: 'youtube' });
    expect(await repo.listThreads('org', { excludeRestricted: true })).toMatchObject({ total: 0 });
    expect(await repo.getInboxSummary('org', { excludeRestricted: true })).toMatchObject({ total: 0, leads: 0 });
  });

  test('insights exclude old YouTube-derived counts and excerpts, including scoped and mixed requests', async () => {
    const { insights } = fixture();
    const mixed = await insights.getInsights('org');
    expect(mixed).toMatchObject({ totalThreads: 1, leadCount: 1, potentialCustomers: [{ platform: 'instagram' }] });
    expect(JSON.stringify(mixed)).not.toContain('Restricted example');
    const restricted = await insights.getInsights('org', { integrationId: 'yt' });
    expect(restricted).toMatchObject({ totalThreads: 0, leadCount: 0, potentialCustomers: [] });
    await expect(insights.convertThreadsToIdea('org', 'actor', { threadIds: ['legacy-youtube', 'allowed-instagram'], title: 'Owner-provided title' })).rejects.toMatchObject({ status: 409 });
  });

  test('local review queue includes only drafts prepared during the current AI consent, while shared reports exclude them', async () => {
    const createdAt = new Date('2030-01-01T10:00:00Z');
    const { repo } = fixture(createdAt);
    const consent = { ai: true, telegram: false, agents: false, aiGrantedAt: new Date('2030-01-01T09:00:00Z') };
    repo.getYouTubeConsent.mockResolvedValue(consent);
    expect(await repo.listThreads('org', { status: 'WAITING_APPROVAL' })).toMatchObject({ total: 2 });
    expect(await repo.getInboxSummary('org')).toMatchObject({ waitingApproval: 2, leads: 1 });
    expect(await repo.getInboxSummary('org', { excludeRestricted: true })).toMatchObject({ waitingApproval: 1, total: 1 });
    repo.getYouTubeConsent.mockResolvedValue({ ...consent, aiGrantedAt: new Date('2030-01-01T11:00:00Z') });
    expect(await repo.listThreads('org', { status: 'WAITING_APPROVAL' })).toMatchObject({ total: 1 });
  });

  test('calibration omits old YouTube feedback and supports explicitly allowed channels', async () => {
    const { learning } = fixture();
    const mixed = await learning.getCalibrationReport('org');
    expect(mixed).toMatchObject({ totalEvaluated: 1, pendingLearningSuggestions: [{ integrationId: 'ig' }] });
    expect(JSON.stringify(mixed)).not.toContain('Restricted example');
    expect(await learning.getCalibrationReport('org', 'yt')).toMatchObject({ totalEvaluated: 0, pendingLearningSuggestions: [] });
    expect(await learning.getCalibrationReport('org', 'ig')).toMatchObject({ totalEvaluated: 1 });
  });

  test('a previously approved, scheduled YouTube reply cannot reach the delivery service', async () => {
    const now = new Date('2030-01-01T10:00:00Z');
    const draft = { id: 'legacy-auto', integrationId: 'yt', revision: 1, approvedVia: 'AUTO_WORKER', scheduledSendAt: now, thread: { platform: 'youtube' } };
    const repository = { findDueAutoDrafts: async () => [draft], updateDraft: jest.fn(async () => ({ count: 1 })) };
    const delivery = { sendApprovedDraft: jest.fn() };
    const sync = new AudienceCommentsSyncService({}, repository, {}, {}, {}, delivery, {});
    expect(await sync.processDueAutoReplies('org', now)).toMatchObject({ results: [{ draftId: draft.id, skipped: true, reason: 'DATA_RESTRICTED' }] });
    expect(repository.updateDraft).toHaveBeenCalledWith('org', draft.id, expect.objectContaining({ status: 'PROPOSED', scheduledSendAt: null, approvedVia: null }), expect.objectContaining({ revision: 1, status: 'APPROVED' }));
    expect(delivery.sendApprovedDraft).not.toHaveBeenCalled();
  });

  test('restriction applies without a deployment flag', async () => {
    const { repo, insights, learning } = fixture();
    delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
    expect(await repo.getInboxSummary('org', { excludeRestricted: true })).toMatchObject({ total: 1, leads: 1 });
    expect(await insights.getInsights('org')).toMatchObject({ totalThreads: 1, leadCount: 1 });
    expect(await learning.getCalibrationReport('org')).toMatchObject({ totalEvaluated: 1 });
  });
});
