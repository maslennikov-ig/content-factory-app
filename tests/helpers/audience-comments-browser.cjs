'use strict';

const assert = require('node:assert/strict');

const frontend = 'http://127.0.0.1:4620';
const backend = 'http://127.0.0.1:4621';

function makeDraft(id, text = 'Спасибо за вопрос. Поделимся подробностями в следующей публикации.') {
  return { id: 'draft-' + id, revision: 1, status: 'PROPOSED', currentText: text, warningsJson: [] };
}

function makeThread(id, author, text, properties = {}) {
  return {
    id, externalAuthorName: author, latestCommentText: text, latestCommentHash: 'hash-' + id,
    integrationId: 'youtube-channel', platform: 'youtube', externalThreadId: 'thread-' + id,
    externalPostId: 'post-a', trackedPostId: 'tracked-a', campaignId: 'campaign-a',
    externalPostUrl: 'https://example.invalid/posts/a', externalThreadUrl: 'https://example.invalid/comments/' + id,
    postTitle: 'Как устроен наш редакционный процесс', postCaptionExcerpt: 'Собрали практические советы для редакторов.',
    status: 'WAITING_APPROVAL', unanswered: true, unread: true, drafts: [makeDraft(id)], deliveries: [],
    ...properties,
  };
}

function capability(provider, displayName, reply) {
  return {
    provider, displayName, contentFormats: reply ? ['Shorts', 'Длинные видео'] : ['Короткие видео'], applicable: true, supportsRead: reply, supportsReply: reply,
    supportsHistoricalBackfill: reply, supportsThreads: reply, supportsManualMode: true,
    supportsEditOwn: reply, supportsDeleteOwn: reply, supportsHideOrModerate: reply, supportsAuthorIdentity: reply,
    supportsSemiAutoMode: reply, supportsAutoMode: reply, syncTransport: reply ? 'POLL' : 'MANUAL_ONLY',
    requiredPermissions: reply ? ['comments.read', 'comments.reply'] : [],
    defaultBlocker: reply ? 'supported' : 'unsupported_by_provider_api',
    statusLabelRu: reply ? 'API доступен' : 'Ответ на самой площадке',
    limitations: [], reviewRequirement: 'Проверка', quotaNotes: 'Ограничения API',
    fallbackWorkflow: 'Ответить вручную',
  };
}

const rules = {
  maxAutoRepliesPerHour: 10, maxAutoRepliesPerDay: 30, maxAutoRepliesPerThread: 1,
  dailyAiBudgetUsd: 1, monthlyAiBudgetUsd: 10,
};

function makeChannel(integrationId, name, matrix, mode, revision) {
  return {
    integrationId, name, provider: matrix.provider, mode, policyRevision: revision,
    paused: false, channelPaused: false, pauseReason: null, rules: { ...rules },
    capabilities: {
      integrationId, provider: matrix.provider, displayName: matrix.displayName, channelName: name,
      connected: true, readiness: matrix.defaultBlocker, readinessReasonRu: matrix.statusLabelRu,
      matrix, missingPermissions: [],
      availableModes: {
        MANUAL: { available: true },
        SEMI_AUTOMATIC: { available: matrix.supportsSemiAutoMode, reasonRu: 'Требуется API' },
        AUTOMATIC: { available: matrix.supportsAutoMode, reasonRu: 'Требуется API' },
      },
    },
    syncHealth: { status: matrix.supportsRead ? 'OK' : 'MANUAL_ASSIST', lastSyncSucceededAt: null, lastSyncFailedAt: null, lastErrorCode: null, backoffUntil: null, backfillCompletedAt: null },
  };
}

function createWorkspace(foreign = false) {
  const youtube = capability('youtube', 'YouTube', true);
  const tiktok = capability('tiktok', 'TikTok', false);
  const channels = [
    makeChannel('youtube-channel', 'Редакция', youtube, 'SEMI_AUTOMATIC', 0),
    makeChannel('tiktok-channel', 'Короткие видео', tiktok, 'MANUAL', 1),
  ];
  return {
    threads: foreign ? [makeThread('foreign', 'Другой проект', 'Ветка из другой области.')] : [
      makeThread('draft', 'Дмитрий Орлов', 'Подскажите, будет ли запись эфира, чтобы посмотреть его позже?'),
      makeThread('manual', 'Алина Соколова', 'Можно ли получить шаблон редакционного календаря?', { status: 'NEW', drafts: [], externalPostId: 'post-b', trackedPostId: 'tracked-b', campaignId: 'campaign-b' }),
      makeThread('assist', 'Михаил Петров', 'Классное короткое видео!', { integrationId: 'tiktok-channel', platform: 'tiktok', drafts: [], status: 'NEW' }),
      makeThread('failed', 'Ольга Морозова', 'Какие есть способы подписаться?'),
      makeThread('uncertain', 'Иван Волков', 'Когда появится следующая часть?'),
      makeThread('lead', 'Анна Кузьмина', 'Хочу обсудить внедрение для нашей команды.', { isPotentialLead: true, leadReason: 'Запрос на внедрение' }),
      makeThread('skip', 'Павел Юдин', 'Спасибо, было интересно.'),
      makeThread('read', 'Елена Попова', 'Пришлите ссылку на учебные материалы.', { status: 'NEW', drafts: [] }),
      makeThread('answered', 'Софья Лебедева', 'Спасибо за запись эфира.', { status: 'ANSWERED', unanswered: false, unread: false, drafts: [] }),
    ],
    channels, matrix: [youtube, tiktok], globalPaused: false,
    workspaceDefaults: { mode: 'SEMI_AUTOMATIC', pauseReason: null, rules: { ...rules } },
    publicationModes: new Map(),
    appliedRules: [],
  };
}

function listThreads(workspace, query) {
  let items = workspace.threads.filter((thread) => {
    if (query.get('unanswered') === 'true' && thread.status === 'SKIPPED') return false;
    if (query.has('archiveBefore') && !(thread.status === 'NEW' && !thread.drafts.length &&
      !thread.deliveries.length && !thread.isPotentialLead &&
      Date.parse(thread.latestCommentAt) < Date.parse(query.get('archiveBefore')))) return false;
    for (const key of ['status', 'integrationId', 'trackedPostId', 'campaignId', 'externalPostId']) {
      if (query.has(key) && query.get(key) !== thread[key]) return false;
    }
    for (const key of ['unanswered', 'unread', 'isPotentialLead']) {
      if (query.has(key) && (query.get(key) === 'true') !== Boolean(thread[key])) return false;
    }
    const search = query.get('search')?.toLowerCase();
    return !search || [thread.latestCommentText, thread.externalAuthorName, thread.postTitle].some((value) => value.toLowerCase().includes(search));
  });
  if (query.get('sort') === 'oldest') items = items.reverse();
  const offset = Number(query.get('offset') || 0);
  const limit = Number(query.get('limit') || 30);
  return { items: items.slice(offset, offset + limit), total: items.length, offset, limit };
}

function report(workspace, query) {
  const scoped = listThreads(workspace, query).items;
  const source = scoped.find((thread) => thread.id === 'answered');
  const topic = source ? [{ topic: 'Запись эфира', count: 1, sampleThreadIds: ['answered'], sampleUrls: [source.externalThreadUrl] }] : [];
  return {
    generatedAt: '2026-12-19T10:00:00Z',
    totalThreads: workspace.threads.length, unreadCount: 6, unansweredCount: 5, waitingApprovalCount: 3, escalatedCount: 0, leadCount: 1, errorCount: 0,
    frequentlyAskedQuestions: topic, recurringProblems: [], tutorialRequests: [], discussionTopics: [], confusingPublications: [], objectionsAndCriticism: [],
    suggestedContentSubjects: source ? [{ title: 'Как посмотреть запись эфира', reason: 'Вопрос аудитории', sourceThreadIds: [source.id], category: 'GENUINE_QUESTION' }] : [],
    potentialCustomers: scoped.filter((thread) => thread.isPotentialLead).map((thread) => ({
      threadId: thread.id, integrationId: thread.integrationId, platform: thread.platform, author: thread.externalAuthorName, excerpt: thread.latestCommentText, leadScore: 0.9, reason: thread.leadReason, url: thread.externalThreadUrl,
    })),
  };
}

function calibration(workspace, query) {
  const id = query.get('integrationId');
  return {
    totalEvaluated: 12, targetWindow: { min: 30, max: 50 }, readyForBroaderAutomation: false,
    approvedUnchanged: 7, approvedWithEdits: 3, dismissed: 1, escalated: 1, averageEditShare: 0.2,
    topCorrectionPatterns: [{ pattern: 'Убрать лишние обещания', count: 3 }],
    pendingLearningSuggestions: !id || id === 'youtube-channel' ? [{
      id: 'feedback-edit', integrationId: 'youtube-channel', eventType: 'APPROVED_EDITED', suggestedText: 'Скоро поделимся!', finalText: 'Запись появится завтра.', editShare: 0.4, reason: null, createdAt: '2026-12-19T10:00:00Z',
    }] : [],
    appliedRules: workspace.appliedRules.filter((entry) => !id || entry.integrationId === id),
  };
}

function createFixture() {
  const workspaces = new Map([['fixture-org-a', createWorkspace()], ['fixture-org-b', createWorkspace(true)]]);
  const operations = [];
  const blocked = [];
  const unexpected = [];
  const identities = { 'fixture-owner': 'ADMIN', 'fixture-editor': 'EDITOR', 'fixture-reader': 'USER', 'fixture-other': 'ADMIN' };
  const getWorkspace = (org = 'fixture-org-a') => workspaces.get(org);

  async function routeApi(route, request, url) {
    const method = request.method();
    const pathname = url.pathname;
    const headers = await request.allHeaders();
    const auth = headers.auth || /(?:^|;\s*)auth=([^;]+)/.exec(headers.cookie || '')?.[1];
    const org = headers.showorg || /(?:^|;\s*)showorg=([^;]+)/.exec(headers.cookie || '')?.[1] || 'fixture-org-a';
    const cors = {
      'access-control-allow-origin': frontend, 'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
      'access-control-allow-headers': headers['access-control-request-headers'] || 'auth,content-type,showorg',
    };
    const respond = (json, status = 200) => route.fulfill({ status, headers: cors, json });
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const role = identities[auth];
    if (!role || !workspaces.has(org)) return respond({ message: 'Fixture identity required' }, 401);
    const workspace = getWorkspace(org);
    const body = method === 'POST' || method === 'PATCH' ? request.postDataJSON() : undefined;
    if (pathname === '/user/self') return respond({
      id: auth, name: 'Проверка комментариев', email: 'fixture@example.invalid', language: 'ru', orgId: org, role,
      picture: null, tier: 'PRO', totalChannels: workspace.channels.length, publicApi: '', admin: false,
      impersonate: false, allowTrial: false, isTrailing: false, streakSince: null,
    });
    if (pathname === '/user/organizations') return respond([{ id: 'fixture-org-a', name: 'Проверка контента' }, { id: 'fixture-org-b', name: 'Другой проект' }]);
    if (pathname === '/user/change-org') return route.fulfill({ status: 200, json: {}, headers: { ...cors, showorg: body.id, 'access-control-expose-headers': 'showorg' } });
    if (['/announcements', '/third-party', '/integrations/list', '/integrations', '/agent/threads'].includes(pathname)) return respond([]);
    if (pathname === '/notifications') return respond({ total: 0 });
    if (pathname === '/notifications/list') return respond({ notifications: [], total: 0 });
    if (['/onboarding', '/onboarding/progress'].includes(pathname)) return respond({ complete: true, dismissed: true });
    if (pathname === '/agent/work-context') return respond({ version: 1, kind: 'workspace' });
    if (pathname === '/settings/ai') return respond({ usageMode: 'workspace_key' });
    if (!pathname.startsWith('/audience-comments/')) {
      unexpected.push(method + ' ' + pathname);
      return respond({});
    }

    const endpoint = pathname.slice('/audience-comments'.length);
    operations.push({ method, endpoint, query: Object.fromEntries(url.searchParams), body, org, auth });
    if (method === 'GET') {
      if (endpoint === '/threads') return respond(listThreads(workspace, url.searchParams));
      if (endpoint === '/settings') return respond({ globalPaused: workspace.globalPaused, workspaceDefaults: workspace.workspaceDefaults, channels: workspace.channels });
      if (endpoint === '/capabilities') return respond({ matrix: workspace.matrix, channels: workspace.channels });
      if (endpoint === '/insights') return respond(report(workspace, url.searchParams));
      if (endpoint === '/calibration') return respond(calibration(workspace, url.searchParams));
      const match = /^\/threads\/([^/]+)$/.exec(endpoint);
      if (match) {
        const thread = workspace.threads.find((item) => item.id === match[1]);
        if (!thread) return respond({}, 404);
        const channel = workspace.channels.find((item) => item.integrationId === thread.integrationId);
        const publicationMode = workspace.publicationModes.get(thread.trackedPostId);
        return respond({
          thread: { ...thread, messages: [{ id: 'message-' + thread.id, authorName: thread.externalAuthorName, bodyText: thread.latestCommentText, remoteState: 'ACTIVE' }] },
          context: { publication: { title: thread.postTitle, caption: thread.postCaptionExcerpt, transcript: 'Сценарий записи эфира', url: thread.externalPostUrl } },
          policy: { mode: publicationMode || channel.mode, sourceScope: publicationMode ? 'PUBLICATION' : 'CHANNEL', rules, paused: workspace.globalPaused || channel.paused },
        });
      }
    }
    if (role === 'USER' && method !== 'GET') return respond({ message: 'Reader cannot mutate' }, 403);
    if (method !== 'GET') {
      if (endpoint === '/threads/archive') {
        const selected = body.threads.map(target => workspace.threads.find(item =>
          item.id === target.id && item.integrationId === body.integrationId &&
          item.latestCommentHash === target.latestCommentHash && item.latestCommentAt === target.latestCommentAt &&
          Date.parse(item.latestCommentAt) < Date.parse(body.before) && item.status === 'NEW'));
        if (selected.some(item => !item)) return respond({},409);
        for (const item of selected) Object.assign(item,{status:'SKIPPED', unread:false});
        return respond({count:selected.length});
      }
      const restore = /^\/threads\/([^/]+)\/restore$/.exec(endpoint);
      if (restore) {
        const item = workspace.threads.find(thread => thread.id === restore[1] && thread.status === 'SKIPPED');
        if (!item) return respond({},409);
        item.status = 'NEW';
        return respond({count:1});
      }
      const draftPath = /^\/drafts\/([^/]+)(?:\/(approve|send|dismiss))?$/.exec(endpoint);
      if (draftPath) {
        const thread = workspace.threads.find((item) => item.drafts[0]?.id === draftPath[1]);
        if (!thread) return respond({}, 404);
        const draft = thread.drafts[0];
        if (method === 'PATCH' && !draftPath[2]) {
          assert.equal(body.expectedRevision, draft.revision);
          Object.assign(draft, { revision: draft.revision + 1, currentText: body.text, status: 'EDITED', approvedText: null, approvedDigest: null });
          return respond(draft);
        }
        if (draftPath[2] === 'approve') {
          assert.equal(body.expectedRevision, draft.revision);
          if (thread.status === 'WAITING_APPROVAL') thread.status = 'NEW';
          Object.assign(draft, { status: 'APPROVED', approvedText: draft.currentText, approvedDigest: 'digest-' + draft.id + '-' + draft.revision });
          return respond(draft);
        }
        if (draftPath[2] === 'dismiss') {
          if (thread.status === 'WAITING_APPROVAL') thread.status = 'NEW';
          draft.status = 'DISMISSED';
          return respond({ ok: true });
        }
        if (draftPath[2] === 'send') {
          assert.equal(draft.status, 'APPROVED'); assert.equal(body.expectedDigest, draft.approvedDigest);
          const status = thread.id === 'failed' ? 'FAILED' : thread.id === 'uncertain' ? 'UNCERTAIN' : 'SENT';
          const delivery = { id: 'delivery-' + thread.id, status };
          thread.deliveries = [delivery];
          draft.status = status; thread.status = status === 'SENT' ? 'ANSWERED' : 'ERROR'; thread.unanswered = status !== 'SENT';
          return respond({ delivery });
        }
      }
      const threadPath = /^\/threads\/([^/]+)\/(reply|draft|skip|escalate|read)$/.exec(endpoint);
      if (threadPath) {
        const thread = workspace.threads.find((item) => item.id === threadPath[1]);
        if (!thread) return respond({}, 404);
        if (threadPath[2] === 'reply') {
          assert.equal(body.expectedCommentHash, thread.latestCommentHash); assert.ok(body.idempotencyKey);
          const delivery = { id: 'delivery-' + thread.id, status: 'SENT' };
          thread.status = 'ANSWERED'; thread.unanswered = false; thread.deliveries = [delivery];
          return respond({ delivery });
        }
        if (threadPath[2] === 'draft') {
          thread.drafts = [makeDraft(thread.id, 'Вот ссылка на материалы редакции.')]; thread.status = 'WAITING_APPROVAL';
          return respond({ draftCreated: true });
        }
        if (threadPath[2] === 'skip') { thread.status = 'SKIPPED'; thread.unread = false; }
        if (threadPath[2] === 'escalate') { thread.status = 'ESCALATED'; thread.escalationReason = 'Эскалация по просьбе редактора'; }
        if (threadPath[2] === 'read') thread.unread = false;
        return respond({ ok: true });
      }
      if (endpoint === '/deliveries/delivery-uncertain/reconcile') {
        const thread = workspace.threads.find((item) => item.id === 'uncertain');
        thread.status = 'ANSWERED'; thread.unanswered = false; thread.deliveries[0].status = 'RECONCILED_SENT'; thread.drafts[0].status = 'SENT';
        return respond({ status: 'RECONCILED_SENT' });
      }
      if (endpoint === '/ideas') {
        assert.ok(body.threadIds.length && body.threadIds.every((id) => workspace.threads.some((item) => item.id === id)));
        return respond({ leadId: 'synthetic-idea', title: body.title || 'Идея', status: 'NEW', sourceRefs: [] });
      }
      if (endpoint === '/learning/rules') {
        if (body.revert) {
          workspace.appliedRules = workspace.appliedRules.filter((entry) => entry.id !== body.eventId);
          return respond({ reverted: true, eventId: body.eventId });
        }
        const rule = { id: 'rule-' + operations.length, integrationId: body.integrationId, rule: { instruction: body.instruction, kind: body.kind }, createdAt: '2026-12-19T10:00:00Z' };
        workspace.appliedRules.push(rule);
        return respond({ applied: true, ruleEvent: rule });
      }
      if (endpoint === '/sync') return respond({ ok: true });
      if (role !== 'ADMIN') return respond({ message: 'Administrator required' }, 403);
      if (endpoint === '/settings' && method === 'PATCH') {
        if (body.scopeType === 'WORKSPACE_DEFAULT') {
          workspace.workspaceDefaults.mode = body.mode;
          workspace.channels.filter((channel) => !channel.policyRevision).forEach((channel) => { channel.mode = body.mode; });
        } else if (body.scopeType === 'PUBLICATION') workspace.publicationModes.set(body.trackedPostId, body.mode);
        else {
          const channel = workspace.channels.find((item) => item.integrationId === body.integrationId);
          if (body.mode) channel.mode = body.mode;
          if ('paused' in body) channel.paused = channel.channelPaused = body.paused;
          channel.policyRevision += 1;
        }
        return respond({ ok: true });
      }
      if (['/automation/pause', '/automation/resume'].includes(endpoint)) {
        const paused = endpoint.endsWith('/pause');
        if (body.integrationId) {
          const channel = workspace.channels.find((item) => item.integrationId === body.integrationId);
          channel.paused = channel.channelPaused = paused;
        } else workspace.globalPaused = paused;
        return respond({ ok: true });
      }
    }
    unexpected.push(method + ' ' + pathname);
    return respond({ message: 'Unhandled fixture endpoint' }, 404);
  }

  return {
    operations, blocked, unexpected, getWorkspace,
    async install(context) {
      await context.route('**/*', async (route, request) => {
        const url = new URL(request.url());
        if (url.origin === frontend) return route.continue();
        if (url.origin === backend) {
          try { return await routeApi(route, request, url); }
          catch (error) {
            unexpected.push(request.method() + ' ' + url.pathname + ': ' + error.message);
            return route.fulfill({ status: 500, headers: { 'access-control-allow-origin': frontend, 'access-control-allow-credentials': 'true' }, json: { message: 'Fixture assertion failed' } });
          }
        }
        blocked.push(url.origin);
        return route.abort('blockedbyclient');
      });
    },
    async signIn(context, actor = 'fixture-owner', org = 'fixture-org-a', theme = 'dark') {
      assert.ok(identities[actor] && workspaces.has(org));
      await context.addCookies([
        { name: 'auth', value: actor, url: frontend },
        { name: 'showorg', value: org, url: frontend },
        { name: 'mode', value: theme, url: frontend },
        { name: 'i18next', value: 'ru', url: frontend },
      ]);
    },
  };
}

module.exports = { createFixture, frontend, backend };
