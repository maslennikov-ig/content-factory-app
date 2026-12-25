'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const ROOT = 'libraries/nestjs-libraries/src/audience-comments';
const LEADS = 'libraries/nestjs-libraries/src/content-intelligence/leads';
const mocks = {
  '@contentfactory/nestjs-libraries/database/prisma/prisma.service': {
    PrismaService: class {},
    PrismaRepository: class {},
    PrismaTransaction: class {},
  },
  './audience-comments.repository': { AudienceCommentsRepository: class {} },
};
const { AudienceCommentsInsightsService } = loadTypeScriptModule(
  ROOT + '/audience-comments-insights.service.ts', mocks
);
const { AudienceCommentsContextService } = loadTypeScriptModule(
  ROOT + '/audience-comments-context.service.ts', mocks
);
const { readLeadSourceRefs } = loadTypeScriptModule(LEADS + '/lead-source-refs.ts');
const { readLeadsEnvelope } = loadTypeScriptModule(
  'apps/frontend/src/components/content-intelligence/content-leads.adapter.ts',
  { '../brand-voice/voice-materials.adapter': {} }
);

function thread(id, organizationId = 'org-a', extra = {}) {
  return {
    id, organizationId, integrationId: 'channel-a',
    externalPostId: 'post-a', platform: 'instagram',
    externalAuthorName: 'Читатель', latestCommentText: 'Где скачать инструкцию?',
    latestCommentAt: new Date('2026-01-03T10:00:00Z'),
    externalThreadUrl: 'https://example.test/comments/' + id,
    externalPostUrl: 'https://example.test/post/a',
    ...extra,
  };
}

function harness(threads) {
  const subscriptions = [];
  const leads = [];
  const matches = (object, filter) => Object.entries(filter).every(([key, value]) => object[key] === value);
  const uniqueConflict = () => Object.assign(new Error('Already exists'), { code: 'P2002' });
  const audits = [];
  let tail = Promise.resolve();
  const prisma = {
    $transaction: (work) => {
      const result = tail.then(() => work(prisma));
      tail = result.catch(() => {});
      return result;
    },
    integration: { findMany: async () => [{ id: 'channel-a', providerIdentifier: 'instagram' }], findFirst: async () => ({ providerIdentifier: 'instagram' }), updateMany: async () => ({ count: 1 }) },
    audienceCommentAuditLog: {
      findFirst: async ({ where }) => audits.find(a => a.organizationId === where.organizationId && a.action === where.action && a.detailsJson?.leadId === where.detailsJson.equals) ?? null,
      create: jest.fn(async ({ data }) => { audits.push(data); return data; }),
    },
    audienceCommentThread: {
      findMany: jest.fn(async ({ where }) => threads
        .filter(row => row.organizationId === where.organizationId && where.id.in.includes(row.id))
        .sort((a, b) => b.latestCommentAt - a.latestCommentAt || a.id.localeCompare(b.id))),
    },
    contentLeadSubscription: {
      upsert: async ({ create }) => subscriptions.find(s => matches(s, { organizationId: create.organizationId, canonicalUrl: create.canonicalUrl, kind: create.kind })) ?? prisma.contentLeadSubscription.create({ data: create }),
      findFirst: jest.fn(async ({ where }) => subscriptions.find(row => matches(row, where)) ?? null),
      create: jest.fn(async ({ data }) => {
        if (subscriptions.some(row => matches(row, { organizationId: data.organizationId, canonicalUrl: data.canonicalUrl, kind: data.kind }))) throw uniqueConflict();
        const row = { id: 'subscription-' + subscriptions.length, ...data };
        subscriptions.push(row);
        return row;
      }),
    },
    contentLead: {
      upsert: async ({ create }) => leads.find(l => matches(l, { organizationId: create.organizationId, subscriptionId: create.subscriptionId, externalId: create.externalId })) ?? prisma.contentLead.create({ data: create }),
      findFirst: jest.fn(async ({ where }) => leads.find(row => matches(row, where)) ?? null),
      create: jest.fn(async ({ data }) => {
        if (leads.some(row => matches(row, { organizationId: data.organizationId, subscriptionId: data.subscriptionId, externalId: data.externalId }))) throw uniqueConflict();
        const row = { id: 'lead-' + leads.length, ...data };
        leads.push(row);
        return row;
      }),
    },
  };
  const repo = { writeAuditLog: jest.fn(async data => prisma.audienceCommentAuditLog.create({ data })) };
  return { prisma, repo, subscriptions, leads, service: new AudienceCommentsInsightsService(repo, prisma) };
}

describe('comment-to-idea persistence and normal Ideas queue contract', () => {
  const originalFrontend = process.env.FRONTEND_URL;
  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://factory.example.test';
  });
  afterEach(() => {
    if (originalFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = originalFrontend;
  });

  test('creates an owned paused capture container and a normal idea with parseable provenance', async () => {
    const h = harness([
      thread('a', 'org-a', { externalThreadUrl: 'https://example.test/comments/a' }),
      thread('b', 'org-a', { externalThreadUrl: 'https://example.test/comments/a' }),
      thread('c', 'org-a', { externalThreadUrl: null, externalPostUrl: null }),
    ]);
    const result = await h.service.convertThreadsToIdea('org-a', 'author-1', {
      threadIds: ['c', 'a', 'b', 'a'], title: '  Руководство  ', note: 'Два примера из комментариев.',
    });
    expect(h.subscriptions).toHaveLength(1);
    expect(h.subscriptions[0]).toMatchObject({
      organizationId: 'org-a', kind: 'URL', displayName: 'Комментарии аудитории', createdByUserId: 'author-1',
      canonicalUrl: 'cf://audience-comments/org-a', state: 'PAUSED', deletedAt: expect.any(Date),
    });
    expect(h.subscriptions[0]).not.toHaveProperty('label');
    expect(h.subscriptions[0]).not.toHaveProperty('url');
    expect(h.leads[0]).toMatchObject({
      organizationId: 'org-a', subscriptionId: h.subscriptions[0].id,
      externalId: expect.stringMatching(/^comments:[0-9a-f]{64}$/),
      title: 'Руководство', excerpt: 'Два примера из комментариев.',
      sourceUrl: 'https://example.test/comments/a', observedAt: expect.any(Date), status: 'NEW',
    });
    expect(h.leads[0]).not.toHaveProperty('discoveredAt');
    expect(readLeadSourceRefs(h.leads[0].sourceRefsJson)).toEqual({
      version: 1,
      sources: [
        { url: 'https://example.test/comments/a', canonicalUrl: null, primaryStatus: 'UNKNOWN' },
        { url: 'https://factory.example.test/comments?integrationId=channel-a&thread=c', canonicalUrl: null, primaryStatus: 'UNKNOWN' },
      ],
      attributions: [], truncated: false,
    });
    const [idea] = readLeadsEnvelope({
      leads: [{ ...h.leads[0], subscriptionName: h.subscriptions[0].displayName, observedAt: h.leads[0].observedAt.toISOString() }],
    });
    expect(idea).toMatchObject({
      id: result.leadId, status: 'NEW', subscriptionName: 'Комментарии аудитории',
      sourceUrl: h.leads[0].sourceUrl, sourceRefsJson: h.leads[0].sourceRefsJson,
    });
    expect(result.sourceRefs.map(row => row.threadId)).toEqual(['a', 'b', 'c']);
    expect(h.prisma.audienceCommentAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      organizationId: 'org-a', actorUserId: 'author-1',
      action: 'CONVERTED_TO_IDEA', detailsJson: expect.objectContaining({
        leadId: result.leadId, threadIds: ['a', 'b', 'c'],
      }),
    }) });
  });

  test('rejects missing actor and mixed-tenant selection before any persistence', async () => {
    const h = harness([thread('own'), thread('foreign', 'org-b')]);
    await expect(h.service.convertThreadsToIdea('org-a', null, { threadIds: ['own'] })).rejects.toMatchObject({ status: 401 });
    expect(h.prisma.audienceCommentThread.findMany).not.toHaveBeenCalled();
    await expect(h.service.convertThreadsToIdea('org-a', 'author', { threadIds: ['own', 'foreign'] })).rejects.toMatchObject({ status: 404 });
    expect(h.subscriptions).toHaveLength(0);
    expect(h.leads).toHaveLength(0);
    expect(h.repo.writeAuditLog).not.toHaveBeenCalled();
  });

  test('concurrent capture and subsequent retries do not duplicate or resurrect an idea', async () => {
    const h = harness([thread('a'), thread('b')]);
    const [first, second] = await Promise.all([
      h.service.convertThreadsToIdea('org-a', 'author-1', { threadIds: ['a', 'b'] }),
      h.service.convertThreadsToIdea('org-a', 'author-2', { threadIds: ['b', 'a'] }),
    ]);
    expect(first.leadId).toBe(second.leadId);
    expect(h.subscriptions).toHaveLength(1);
    expect(h.leads).toHaveLength(1);
    h.leads[0].status = 'DISMISSED';
    const retry = await h.service.convertThreadsToIdea('org-a', 'author-2', { threadIds: ['a', 'b'], title: 'Повтор' });
    expect(retry).toMatchObject({ leadId: first.leadId, status: 'DISMISSED', title: first.title });
    expect(h.leads).toHaveLength(1);
  });

  test('unsafe or missing URLs use a local comments deep link; absent app origin is honest', async () => {
    const h = harness([thread('a', 'org-a', {
      externalThreadUrl: 'https://username:secret@example.test/a',
      externalPostUrl: 'javascript:alert(1)',
    })]);
    await h.service.convertThreadsToIdea('org-a', 'author-1', { threadIds: ['a'] });
    expect(h.leads[0].sourceUrl).toBe('https://factory.example.test/comments?integrationId=channel-a&thread=a');
    delete process.env.FRONTEND_URL;
    const withoutOrigin = harness([thread('a', 'org-a', { externalThreadUrl: null, externalPostUrl: null })]);
    await withoutOrigin.service.convertThreadsToIdea('org-a', 'author-1', { threadIds: ['a'] });
    expect(withoutOrigin.leads[0].sourceUrl).toBe('');
    expect(withoutOrigin.leads[0]).not.toHaveProperty('sourceRefsJson');
  });
});

describe('comment reply context refresh', () => {
  test('same-size edits, deletions, profile changes and rule application/reversion refresh without force', async () => {
    const current = thread('a', 'org-a', {
      contextSnapshotJson: null, contextDigest: null,
      messages: [
        {
          externalCommentId: 'viewer-1', direction: 'INBOUND_VIEWER', authorName: 'Читатель',
          bodyText: 'Первый текст', publishedAt: new Date('2026-01-03T10:00:00Z'), remoteState: 'VISIBLE',
        },
      ],
    });
    const activeEvents = [];
    const profile = { id: 'channel-a', writingProfile: { tone: 'Первый стиль' } };
    const avatarRules = Array.from({ length: 8 }, (_, index) => 'Общее правило ' + index);
    const facts = [{ id: 'fact-a', statement: 'Первый факт' }];
    const repo = {
      findThreadById: jest.fn(async () => current),
      updateThread: jest.fn(async (_org, _id, data) => Object.assign(current, data)),
    };
    const prisma = {
      integration: { findFirst: jest.fn(async () => profile) },
      socialFactoryRecord: {
        findFirst: jest.fn(async ({ where }) => {
          expect(where).toEqual({ organizationId: 'org-a', kind: 'channel_profile', id: 'channel-a', deletedAt: null });
          return { id: 'channel-a', payload: { format: 'channel-profile-base/v1' } };
        }),
      },
      projectBrandProfile: {
        findFirst: jest.fn(async () => ({ id: 'avatar-a', name: 'Автор', learnedRules: { rules: avatarRules } })),
      },
      contentFact: { findMany: jest.fn(async () => facts) },
      audienceCommentFeedbackEvent: {
        findMany: jest.fn(async ({ where }) => {
          expect(where).toEqual({ organizationId: 'org-a', integrationId: 'channel-a', appliedToLearning: true, revertedAt: null });
          return activeEvents.filter(event => event.appliedToLearning && !event.revertedAt);
        }),
      },
    };
    const service = new AudienceCommentsContextService(prisma, repo);
    const first = await service.buildThreadContext('org-a', 'a');
    expect(first.snapshot.threadHistory[0].text).toBe('Первый текст');
    const unchanged = await service.buildThreadContext('org-a', 'a');
    expect(unchanged.digest).toBe(first.digest);
    expect(repo.updateThread).toHaveBeenCalledTimes(1);

    current.messages[0].bodyText = 'Исправленный текст';
    const edited = await service.buildThreadContext('org-a', 'a');
    expect(edited.snapshot.threadHistory[0].text).toBe('Исправленный текст');
    expect(edited.digest).not.toBe(first.digest);

    // A profile may change while the thread and its history stay unchanged.
    profile.writingProfile = { tone: 'Новый стиль' };
    const voice = await service.buildThreadContext('org-a', 'a');
    expect(voice.snapshot.voice.channelWritingProfile).toEqual({ tone: 'Новый стиль' });
    expect(voice.digest).not.toBe(edited.digest);

    // A rule stays active even if many other feedback events follow it.
    const rule = { appliedToLearning: true, learningRuleJson: { instruction: 'Проверять дату' }, revertedAt: null };
    activeEvents.push(rule, ...Array.from({ length: 30 }, () => ({ appliedToLearning: false })));
    const learned = await service.buildThreadContext('org-a', 'a');
    expect(learned.snapshot.voice.learnedRules).toEqual(['Проверять дату', ...avatarRules]);
    expect(learned.digest).not.toBe(voice.digest);
    rule.revertedAt = new Date();
    const reverted = await service.buildThreadContext('org-a', 'a');
    expect(reverted.snapshot.voice.learnedRules).toEqual(avatarRules);
    expect(reverted.digest).toBe(voice.digest);

    facts[0] = { id: 'fact-a', statement: 'Уточнённый факт' };
    current.messages[0].remoteState = 'DELETED';
    const deleted = await service.buildThreadContext('org-a', 'a');
    expect(deleted.snapshot.verifiedFacts).toEqual(facts);
    expect(deleted.snapshot.threadHistory[0].remoteState).toBe('DELETED');
    expect(deleted.digest).not.toBe(reverted.digest);
  });
});
