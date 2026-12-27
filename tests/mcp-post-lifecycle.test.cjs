'use strict';

require('reflect-metadata');
const { randomUUID } = require('node:crypto');
const { Prisma } = require('@prisma/client');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const {
  loadRegistry,
  IDENTITY,
  ordinaryWorkspace,
  permissionsService,
  requestContextFor,
  services: serviceTokens,
} = require('./helpers/agent-capabilities.cjs');

const registry = loadRegistry();
const { isFireablePost } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/database/prisma/posts/post-fire-guard.ts'
);
const { PublicationStoreV106 } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/database/prisma/posts/publication-store.v106.ts'
);
const { MockRedis } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/redis/redis.service.ts'
);

const { PostsRepository } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/database/prisma/posts/posts.repository.ts',
  {
    '@nestjs/common': {
      Injectable: () => (t) => t,
      Logger: class {
        warn() {}
        error() {}
        log() {}
      },
      NotFoundException: class extends Error {},
    },
    '@contentfactory/nestjs-libraries/database/prisma/prisma.service': {
      PrismaRepository: class {},
      PrismaTransaction: class {},
    },
    '@contentfactory/nestjs-libraries/dtos/posts/integration-ids': {
      integrationIdsFilter: (q) => (q?.integrationId ? { id: q.integrationId } : {}),
    },
    '@contentfactory/nestjs-libraries/database/prisma/errors/error-ledger.payload': {
      safeErrorLedgerPayload: (e) => ({ message: String(e), body: '{}' }),
    },
    '@contentfactory/nestjs-libraries/content-intelligence/context/content-context.finalize': {
      validateContentContextForDraft: async () => ({}),
      writeContentContextDraftProvenance: async () => undefined,
    },
    '@contentfactory/nestjs-libraries/content-intelligence/pieces/adaptation-plan': {
      markPersonQueued: async () => undefined,
      supersededDraftPostIds: async () => [],
      withForeignQueueGate: async (_m, _o, _p, work) => work(),
    },
    '@contentfactory/nestjs-libraries/content-intelligence/search-terms': {
      searchWords: () => [],
    },
  },
  {
    sources: {
      '@contentfactory/nestjs-libraries/database/prisma/posts/publication-store.v106':
        'libraries/nestjs-libraries/src/database/prisma/posts/publication-store.v106.ts',
      '@contentfactory/nestjs-libraries/database/prisma/posts/publication-diagnostic.v110':
        'libraries/nestjs-libraries/src/database/prisma/posts/publication-diagnostic.v110.ts',
    },
  }
);

const { PostsService } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/database/prisma/posts/posts.service.ts',
  {
    '@nestjs/common': {
      BadRequestException: class extends Error {},
      Inject: () => () => undefined,
      Injectable: () => (t) => t,
      NotFoundException: class extends Error {},
      Optional: () => () => undefined,
      ValidationPipe: class {
        async transform(v) {
          return v;
        }
      },
    },
    '@contentfactory/nestjs-libraries/database/prisma/posts/posts.repository': {
      PostsRepository,
    },
    '@contentfactory/nestjs-libraries/dtos/posts/create.post.dto': {},
    '@contentfactory/nestjs-libraries/integrations/integration.manager': {
      IntegrationManager: class {},
    },
    '@contentfactory/nestjs-libraries/dtos/posts/get.posts.dto': {},
    '@contentfactory/nestjs-libraries/dtos/posts/get.posts.list.dto': {},
    '@contentfactory/nestjs-libraries/dtos/generator/create.generated.posts.dto': {},
    '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service': {
      IntegrationService: class {},
    },
    '@contentfactory/nestjs-libraries/services/make.is': {
      makeId: () => 'grp-test',
    },
    '@contentfactory/nestjs-libraries/database/prisma/media/media.service': {
      MediaService: class {},
    },
    '@contentfactory/nestjs-libraries/short-linking/short.link.service': {
      ShortLinkService: class {},
    },
    '@contentfactory/nestjs-libraries/dtos/posts/create.tag.dto': {},
    '@contentfactory/helpers/utils/posts.list.minify': {
      minifyPosts: (v) => v,
      minifyPostsList: (v) => v,
    },
    axios: { __esModule: true, default: {} },
    sharp: { __esModule: true, default: () => ({}) },
    '@contentfactory/nestjs-libraries/upload/upload.factory': {
      UploadFactory: { createStorage: () => ({}) },
    },
    '@contentfactory/nestjs-libraries/openai/openai.service': {
      OpenaiService: class {},
    },
    'nestjs-temporal-core': { TemporalService: class {} },
    '@temporalio/common': { TypedSearchAttributes: class {} },
    '@contentfactory/nestjs-libraries/temporal/temporal.search.attribute': {
      organizationId: 'organizationId',
      postId: 'postId',
    },
    '@contentfactory/nestjs-libraries/integrations/social/social.integrations.interface': {},
    '@contentfactory/helpers/utils/timer': { timer: async () => undefined },
    '@contentfactory/nestjs-libraries/redis/redis.service': { ioRedis: {} },
    '@contentfactory/nestjs-libraries/integrations/social.abstract': {
      RefreshToken: class extends Error {},
    },
    '@contentfactory/nestjs-libraries/integrations/refresh.integration.service': {
      RefreshIntegrationService: class {},
    },
    '@contentfactory/nestjs-libraries/integrations/telegram.updates.service': {
      TelegramUpdatesService: class {},
    },
    '@contentfactory/helpers/utils/has.extension': { hasExtension: () => true },
    '@contentfactory/helpers/utils/strip.links': { stripLinks: (v) => v },
    '@contentfactory/helpers/utils/strip.html.validation': { stripHtmlValidation: (v) => v },
    '@contentfactory/helpers/utils/count.length': { weightedLength: (v) => v.length },
  },
  {
    sources: {
      '@contentfactory/nestjs-libraries/database/prisma/posts/production.analytics':
        'libraries/nestjs-libraries/src/database/prisma/posts/production.analytics.ts',
      '@contentfactory/nestjs-libraries/locale/backend-strings':
        'libraries/nestjs-libraries/src/locale/backend-strings.ts',
    },
  }
);

const findCapability = (id) => registry.CAPABILITY_CATALOGUE.find((c) => c.id === id);

const MEDIA_VIDEO = '11111111-1111-4111-8111-111111111111';
const MEDIA_JPG_1 = '22222222-2222-4222-8222-222222222222';
const MEDIA_JPG_2 = '33333333-3333-4333-8333-333333333333';
const MEDIA_ORG2 = '99999999-9999-4999-8999-999999999999';

function createPrismaDouble(channels, derivations) {
  const posts = new Map();
  let seq = 0;

  const clone = (value) => {
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(clone);
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = clone(v);
    return out;
  };
  const equalsJson = (actual, expected) => {
    if (expected === Prisma.DbNull || expected === null) return actual == null;
    return JSON.stringify(actual ?? null) === JSON.stringify(expected ?? null);
  };

  const matchesWhere = (row, where = {}) => {
    if (!where) return true;
    for (const [key, cond] of Object.entries(where)) {
      if (key === 'AND') {
        if (!cond.every((sub) => matchesWhere(row, sub))) return false;
        continue;
      }
      if (key === 'OR') {
        if (!cond.some((sub) => matchesWhere(row, sub))) return false;
        continue;
      }
      if (key === 'integration') {
        const ch = channels.get(row.integrationId);
        if (!ch || !matchesWhere(ch, cond)) return false;
        continue;
      }
      const val = row[key];
      if (cond === null) {
        if (val !== null && val !== undefined) return false;
      } else if (cond instanceof Date) {
        if (!(val instanceof Date) && typeof val !== 'string') return false;
        if (new Date(val).getTime() !== cond.getTime()) return false;
      } else if (typeof cond === 'object' && !Array.isArray(cond)) {
        if ('equals' in cond) {
          if (!equalsJson(val, cond.equals)) return false;
        }
        if ('in' in cond) {
          if (!cond.in.includes(val)) return false;
        }
        if ('not' in cond) {
          if (cond.not === null) {
            if (val === null || val === undefined) return false;
          } else if (val === cond.not) return false;
        }
        if ('gte' in cond) {
          if (new Date(val).getTime() < new Date(cond.gte).getTime()) return false;
        }
        if ('lte' in cond) {
          if (new Date(val).getTime() > new Date(cond.lte).getTime()) return false;
        }
      } else {
        if (val !== cond) return false;
      }
    }
    return true;
  };

  const hydrate = (row, include) => {
    if (!row) return null;
    const out = clone(row);
    if (include?.integration) out.integration = clone(channels.get(row.integrationId) || null);
    if (include?.childrenPost) {
      out.childrenPost = [...posts.values()]
        .filter((p) => p.parentPostId === row.id)
        .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime())
        .map(clone);
    }
    if (include?.contentDerivations) {
      out.contentDerivations = derivations
        .filter((d) => d.postId === row.id && d.organizationId === row.organizationId)
        .map(clone);
    }
    return out;
  };

  let onBeforeUpdateMany = null;

  const postDelegate = {
    async findFirst({ where, include, select } = {}) {
      const found = [...posts.values()].find((r) => matchesWhere(r, where));
      if (!found) return null;
      const hydrated = hydrate(found, include);
      if (select) {
        return Object.fromEntries(Object.keys(select).map((k) => [k, hydrated[k]]));
      }
      return hydrated;
    },
    async findUnique({ where, include } = {}) {
      const row = where?.id ? posts.get(where.id) : null;
      if (!row || !matchesWhere(row, where)) return null;
      return hydrate(row, include);
    },
    async findMany({ where, include } = {}) {
      return [...posts.values()]
        .filter((r) => matchesWhere(r, where))
        .map((r) => {
          const h = hydrate(r, include || { integration: true, contentDerivations: true });
          if (h && include === undefined) {
            h.contentDerivations = derivations
              .filter((d) => d.postId === r.id && d.organizationId === r.organizationId)
              .map(clone);
          }
          return h;
        });
    },
    async create({ data }) {
      const id = data.id || `post-${++seq}`;
      if (posts.has(id)) {
        const err = new Error('Unique constraint failed on the fields: (`id`)');
        err.code = 'P2002';
        throw err;
      }
      const row = {
        id,
        organizationId: data.organizationId ?? data.organization?.connect?.id,
        integrationId: data.integrationId ?? data.integration?.connect?.id,
        parentPostId: data.parentPostId ?? data.parentPost?.connect?.id ?? null,
        group: data.group,
        state: data.state ?? 'QUEUE',
        editorialStage: data.editorialStage ?? null,
        publishDate: new Date(data.publishDate),
        content: data.content ?? '',
        delay: data.delay ?? 0,
        intervalInDays: data.intervalInDays ?? null,
        image: data.image ?? '[]',
        settings: data.settings ?? '{}',
        researchSources: data.researchSources ?? '[]',
        approvedSubmitForOrder: data.approvedSubmitForOrder ?? 'NO',
        creationMethod: data.creationMethod ?? 'API',
        releaseId: data.releaseId ?? null,
        releaseURL: data.releaseURL ?? null,
        publicationJournal: data.publicationJournal ?? null,
        error: data.error ?? null,
        deletedAt: data.deletedAt ?? null,
        createdAt: new Date(Date.now() + seq),
        updatedAt: new Date(Date.now() + seq),
      };
      posts.set(id, row);
      return clone(row);
    },
    async update({ where, data }) {
      const row = posts.get(where.id);
      if (!row || !matchesWhere(row, where)) throw new Error('Record not found');
      Object.assign(row, clone(data), { updatedAt: new Date() });
      return clone(row);
    },
    async updateMany({ where, data }) {
      if (onBeforeUpdateMany) {
        const hook = onBeforeUpdateMany;
        onBeforeUpdateMany = null;
        await hook({ where, data, posts });
      }
      let count = 0;
      for (const row of posts.values()) {
        if (matchesWhere(row, where)) {
          Object.assign(row, clone(data), { updatedAt: new Date() });
          count++;
        }
      }
      return { count };
    },
  };

  const model = {
    post: postDelegate,
    tags: { findMany: async () => [] },
    tagsPosts: { deleteMany: async () => ({ count: 0 }) },
    contentPiece: { findMany: async () => [] },
    contentDerivation: { updateMany: async () => ({ count: 0 }) },
    contentOutputContext: { deleteMany: async () => ({ count: 0 }) },
    draftEvidence: { deleteMany: async () => ({ count: 0 }) },
    $transaction: async (fn) => fn(model),
  };

  return {
    posts,
    model,
    setNextUpdateManyHook: (fn) => {
      onBeforeUpdateMany = fn;
    },
  };
}

function buildLifecycleHarness(overrides = {}) {
  const channels = new Map([
    ['ch-ig', { id: 'ch-ig', organizationId: 'org-1', internalId: 'ig_1', name: 'IG Main', providerIdentifier: 'instagram', token: 'tok', disabled: false, refreshNeeded: false, deletedAt: null }],
    ['ch-tg', { id: 'ch-tg', organizationId: 'org-1', internalId: 'tg_chan', name: 'TG Main', providerIdentifier: 'telegram', token: 'tok', disabled: false, refreshNeeded: false, deletedAt: null }],
    ['ch-org2', { id: 'ch-org2', organizationId: 'org-2', internalId: 'ig_2', name: 'Org2 IG', providerIdentifier: 'instagram', token: 'tok', disabled: false, refreshNeeded: false, deletedAt: null }],
  ]);
  const mediaDb = new Map([
    [MEDIA_VIDEO, { id: MEDIA_VIDEO, organizationId: 'org-1', name: 'video.mp4', originalName: 'video.mp4', path: '/uploads/video.mp4' }],
    [MEDIA_JPG_1, { id: MEDIA_JPG_1, organizationId: 'org-1', name: 'photo1.jpg', originalName: 'photo1.jpg', path: '/uploads/photo1.jpg' }],
    [MEDIA_JPG_2, { id: MEDIA_JPG_2, organizationId: 'org-1', name: 'photo2.jpg', originalName: 'photo2.jpg', path: '/uploads/photo2.jpg' }],
    [MEDIA_ORG2, { id: MEDIA_ORG2, organizationId: 'org-2', name: 'foreign.jpg', originalName: 'foreign.jpg', path: '/uploads/foreign.jpg' }],
  ]);
  const derivations = [];
  const prisma = createPrismaDouble(channels, derivations);

  const temporalEvents = [];
  const runningWorkflows = new Map();
  let failNextWorkflowStart = false;

  const rawTemporalClient = {
    workflow: {
      getHandle: (workflowId) => ({
        terminate: async (reason) => {
          temporalEvents.push({ type: 'terminate', workflowId, reason });
          if (!runningWorkflows.has(workflowId)) {
            const err = new Error('not found');
            err.name = 'WorkflowNotFoundError';
            throw err;
          }
          runningWorkflows.delete(workflowId);
        },
      }),
      list: async function* ({ query }) {
        const match = /postId="([^"]+)"/.exec(query || '');
        const target = match?.[1];
        for (const [wfId, meta] of runningWorkflows.entries()) {
          if (!target || meta.postId === target) {
            yield { workflowId: wfId };
          }
        }
      },
      start: async (workflowName, options) => {
        temporalEvents.push({
          type: 'start',
          workflowName,
          workflowId: options.workflowId,
          postId: options.args[0].postId,
        });
        if (failNextWorkflowStart) {
          failNextWorkflowStart = false;
          throw new Error('temporal unavailable');
        }
        runningWorkflows.set(options.workflowId, {
          workflowName,
          postId: options.args[0].postId,
          taskQueue: options.args[0].taskQueue,
        });
      },
    },
  };

  const temporalService = {
    client: {
      getRawClient: () => rawTemporalClient,
      getWorkflowHandle: async (wfId) => ({
        describe: async () => ({ status: { name: runningWorkflows.has(wfId) ? 'RUNNING' : 'TERMINATED' } }),
        terminate: async () => {
          temporalEvents.push({ type: 'terminate_listed', workflowId: wfId });
          runningWorkflows.delete(wfId);
        },
      }),
    },
  };

  const repo = new PostsRepository(
    { model: prisma.model },
    { model: {} },
    { model: {} },
    { model: {} },
    { model: {} },
    { model: { create: async () => undefined } },
    { model: prisma.model }
  );

  const postsService = new PostsService(
    repo,
    { getSocialIntegration: () => ({}) },
    { getIntegrationById: async (org, id) => { const c = channels.get(id); return c && c.organizationId === org ? c : null; } },
    {},
    { bindTrackedLinksInPostTexts: async () => undefined },
    {},
    temporalService,
    {},
    {}
  );

  // Stub validatePosts & mapTypeToPost cleanly; keep createPost/cancel/reschedule/edit real!
  postsService.validatePosts = overrides.validatePosts || (async () => [{ valid: true, errors: true, emptyContent: false, tooLong: false }]);
  postsService.mapTypeToPost = async (body) => ({
    ...body,
    posts: body.posts.map((p) => ({ ...p, type: body.type })),
  });

  const confirmations = new registry.McpConfirmationService(new MockRedis());
  const gate = new registry.DoorPolicyGate(permissionsService());

  const tokenMap = new Map([
    [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service'].IntegrationService, {
      getIntegrationById: async (org, id) => {
        const ch = channels.get(id);
        return ch && ch.organizationId === org ? ch : null;
      },
    }],
    [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/media/media.service'].MediaService, {
      getMediaById: async (org, id) => {
        const m = mediaDb.get(id);
        return m && m.organizationId === org ? m : null;
      },
    }],
    [serviceTokens['@contentfactory/nestjs-libraries/integrations/integration.manager'].IntegrationManager, {
      getSocialIntegration: () => ({}),
    }],
    [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/posts/posts.repository'].PostsRepository, repo],
    [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/posts/posts.service'].PostsService, postsService],
    [registry.McpConfirmationService, confirmations],
  ]);

  const services = (token) => {
    if (token?.name === 'PrismaService' && !tokenMap.has(token)) return ordinaryWorkspace;
    return tokenMap.get(token);
  };
  const buildTools = (role = 'EDITOR') =>
    registry.buildMcpCapabilityTools(
      [
        findCapability('post.publish_ready'),
        findCapability('post.publication_status'),
        findCapability('telegram.publish_ready'),
        findCapability('telegram.publication_status'),
        findCapability('post.cancel'),
        findCapability('post.reschedule'),
        findCapability('post.edit'),
        findCapability('plan.calendar'),
      ],
      { services, gate, language: 'en', role }
    );

  const editorTools = buildTools('EDITOR');
  const userTools = buildTools('USER');

  const call = (toolName, args, identity = IDENTITY, toolset = editorTools) => {
    const requestContext = requestContextFor(registry, identity);
    return toolset[toolName].execute(args, { requestContext });
  };

  const flush = () => new Promise((r) => setTimeout(r, 20));

  const scheduleIg = async (overridesReq = {}) => {
    const requestId = overridesReq.requestId || randomUUID();
    const scheduledAt = overridesReq.scheduledAt || new Date(Date.now() + 24 * 3600_000).toISOString();
    const req = {
      requestId,
      channelId: 'ch-ig',
      mode: 'schedule',
      format: 'post',
      text: 'Initial verbatim text',
      mediaIds: [MEDIA_JPG_1],
      firstComment: 'Initial comment',
      scheduledAt,
      timeZone: 'Europe/Moscow',
      ...overridesReq,
    };
    const preview = await call('post_publish_ready', req);
    expect(preview.ok).toBe(true);
    const created = await call('post_publish_ready', {
      ...req,
      confirmation: preview.summary.confirmation,
    });
    expect(created.ok).toBe(true);
    await flush();
    return { requestId, postId: created.summary.postId, scheduledAt, req };
  };

  return {
    prisma,
    derivations,
    temporalEvents,
    runningWorkflows,
    setFailNextWorkflowStart: (v) => { failNextWorkflowStart = v; },
    repo,
    postsService,
    editorTools,
    userTools,
    call,
    flush,
    scheduleIg,
    store: new PublicationStoreV106(prisma.model),
  };
}

describe('MCP standalone ready-post lifecycle', () => {
  test('schedule -> edit text/media/firstComment/settings -> verify payload, validation, and single synced workflow', async () => {
    const h = buildLifecycleHarness();
    const { postId, requestId } = await h.scheduleIg();

    // Appears in plan_calendar as QUEUE with piece: null
    const today = new Date();
    const from = new Date(today.getTime() - 86_400_000).toISOString().slice(0, 10);
    const to = new Date(today.getTime() + 5 * 86_400_000).toISOString().slice(0, 10);
    const calBefore = await h.call('plan_calendar', { from, to, timeZone: 'Europe/Moscow' });
    expect(calBefore.summary.untrustedData.value.posts).toEqual([
      expect.objectContaining({ postId, state: 'QUEUE', piece: null }),
    ]);

    // Cross-org media rejected without modifying post
    const badMedia = await h.call('post_edit', { postId, mediaIds: [MEDIA_ORG2] });
    expect(badMedia).toMatchObject({ ok: false, code: 'POST_PUBLISH_MEDIA_UNAVAILABLE' });
    expect(h.prisma.posts.get(postId).content).toBe('Initial verbatim text');

    // Empty edit refused
    const emptyEdit = await h.call('post_edit', { postId });
    expect(emptyEdit).toMatchObject({ ok: false, code: 'POST_EDIT_EMPTY' });

    // Edit verbatim text, mediaIds, platformSettings, and firstComment by postId
    h.temporalEvents.length = 0;
    const edited = await h.call('post_edit', {
      postId,
      format: 'carousel',
      text: 'Updated verbatim caption',
      mediaIds: [MEDIA_JPG_1, MEDIA_JPG_2],
      firstComment: 'Updated first comment',
      platformSettings: { instagram: { collaborators: ['@new_partner'] } },
    });
    expect(edited.ok).toBe(true);
    expect(edited.summary).toMatchObject({
      postId,
      state: 'SCHEDULED',
      format: 'carousel',
      unchanged: false,
      mediaCount: 2,
      firstCommentState: 'PENDING',
    });

    const saved = h.prisma.posts.get(postId);
    expect(saved.content).toBe('Updated verbatim caption');
    expect(JSON.parse(saved.image).map((i) => i.id)).toEqual([MEDIA_JPG_1, MEDIA_JPG_2]);
    expect(JSON.parse(saved.settings).collaborators).toEqual([{ label: 'new_partner' }]);
    const liveChild = [...h.prisma.posts.values()].find((p) => p.parentPostId === postId && !p.deletedAt);
    expect(liveChild.content).toBe('Updated first comment');

    // Old Temporal workflow terminated and single replacement running
    expect(h.temporalEvents.some((e) => e.type === 'terminate' && e.workflowId === `post_${postId}`)).toBe(true);
    expect(h.runningWorkflows.size).toBe(1);
    expect(h.runningWorkflows.has(`post_${postId}`)).toBe(true);

    // Idempotent retry with exact same edit
    const sameEdit = await h.call('post_edit', {
      requestId,
      format: 'carousel',
      text: 'Updated verbatim caption',
      mediaIds: [MEDIA_JPG_1, MEDIA_JPG_2],
      firstComment: 'Updated first comment',
      platformSettings: { instagram: { collaborators: ['@new_partner'] } },
    });
    expect(sameEdit.ok).toBe(true);
    expect(sameEdit.summary.unchanged).toBe(true);

    // Remove first comment with null, then re-add (restores soft-deleted deterministic child row without P2002)
    const removedComment = await h.call('post_edit', { postId, firstComment: null });
    expect(removedComment.ok).toBe(true);
    expect(removedComment.summary.firstCommentState).toBe('NONE');

    const readdedComment = await h.call('post_edit', { requestId, firstComment: 'Restored comment' });
    expect(readdedComment.ok).toBe(true);
    expect(readdedComment.summary.firstCommentState).toBe('PENDING');
  });

  test('reschedule replaces old scheduler job with only the new slot; DRAFT stays DRAFT; ERROR recovers to QUEUE', async () => {
    const h = buildLifecycleHarness();
    const { postId, requestId } = await h.scheduleIg();
    const targetIso = '2031-03-10T15:30:00+03:00';
    const expectedUtc = '2031-03-10T12:30:00.000Z';

    h.temporalEvents.length = 0;
    const moved = await h.call('post_reschedule', {
      postId,
      scheduledAt: targetIso,
      timeZone: 'Europe/Moscow',
    });
    expect(moved.ok).toBe(true);
    expect(moved.summary).toMatchObject({
      postId,
      state: 'SCHEDULED',
      scheduledAt: expectedUtc,
      timeZone: 'Europe/Moscow',
      unchanged: false,
    });
    expect(h.prisma.posts.get(postId).publishDate.toISOString()).toBe(expectedUtc);
    const child = [...h.prisma.posts.values()].find((p) => p.parentPostId === postId && !p.deletedAt);
    expect(child.publishDate.toISOString()).toBe(expectedUtc);

    // Exactly one active workflow remains for postId
    expect(h.runningWorkflows.size).toBe(1);
    expect(h.runningWorkflows.has(`post_${postId}`)).toBe(true);
    expect(h.temporalEvents.some((e) => e.type === 'terminate' && e.workflowId === `post_${postId}`)).toBe(true);

    // Dual addressing status check
    const byPost = await h.call('post_publication_status', { postId });
    const byReq = await h.call('post_publication_status', { requestId });
    expect(byPost.summary).toEqual(byReq.summary);
    expect(byPost.summary.scheduledAt).toBe(expectedUtc);

    // Idempotent retry
    const retryMoved = await h.call('post_reschedule', {
      requestId,
      scheduledAt: targetIso,
      timeZone: 'Europe/Moscow',
    });
    expect(retryMoved.ok).toBe(true);
    expect(retryMoved.summary.unchanged).toBe(true);

    // plan_calendar reflects only the new slot
    const calOld = await h.call('plan_calendar', {
      from: new Date().toISOString().slice(0, 10),
      to: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10),
      timeZone: 'Europe/Moscow',
    });
    expect(calOld.summary.untrustedData.value.posts).toHaveLength(0);
    const calNew = await h.call('plan_calendar', {
      from: '2031-03-09',
      to: '2031-03-11',
      timeZone: 'Europe/Moscow',
    });
    expect(calNew.summary.untrustedData.value.posts).toEqual([
      expect.objectContaining({ postId, at: expectedUtc, state: 'QUEUE' }),
    ]);

    // Security invariant: rescheduling a DRAFT keeps it DRAFT (never promotes to QUEUE)
    const draftReq = {
      requestId: randomUUID(),
      channelId: 'ch-ig',
      mode: 'draft',
      format: 'post',
      text: 'Draft text',
      mediaIds: [MEDIA_JPG_1],
    };
    const draft = await h.call('post_publish_ready', draftReq);
    const draftMoved = await h.call('post_reschedule', {
      postId: draft.summary.postId,
      scheduledAt: '2031-03-12T10:00:00+03:00',
      timeZone: 'Europe/Moscow',
    });
    expect(draftMoved.ok).toBe(true);
    expect(draftMoved.summary.state).toBe('DRAFT');
    expect(h.prisma.posts.get(draft.summary.postId).state).toBe('DRAFT');

    // Non-uncertain ERROR recovers cleanly to QUEUE with cleared error
    const row = h.prisma.posts.get(postId);
    row.state = 'ERROR';
    row.error = 'Preparation failed';
    const recovered = await h.call('post_reschedule', {
      postId,
      scheduledAt: '2031-03-15T10:00:00+03:00',
      timeZone: 'Europe/Moscow',
    });
    expect(recovered.ok).toBe(true);
    expect(recovered.summary.state).toBe('SCHEDULED');
    expect(h.prisma.posts.get(postId).error).toBeNull();
  });

  test('cancel removes from plan_calendar, stops Temporal workflow, blocks dispatch, updates status, and retries idempotently', async () => {
    const h = buildLifecycleHarness();
    const { postId, requestId } = await h.scheduleIg();

    // Unschedule with keepAsDraft: true first
    const unsched = await h.call('post_cancel', { postId, keepAsDraft: true });
    expect(unsched.ok).toBe(true);
    expect(unsched.summary).toMatchObject({ postId, state: 'DRAFT', alreadyUnscheduled: false });
    expect(h.runningWorkflows.size).toBe(0);
    expect(isFireablePost(h.prisma.posts.get(postId))).toBe(false);

    // Idempotent keepAsDraft retry
    const unschedRetry = await h.call('post_cancel', { requestId, keepAsDraft: true });
    expect(unschedRetry.ok).toBe(true);
    expect(unschedRetry.summary.alreadyUnscheduled).toBe(true);

    // Soft-delete cancel
    const cancelled = await h.call('post_cancel', { postId });
    expect(cancelled.ok).toBe(true);
    expect(cancelled.summary.state).toBe('CANCELLED');
    expect(cancelled.summary.cancelledAt).toBeTruthy();
    expect(cancelled.summary.alreadyCancelled).toBe(false);

    // Idempotent retry preserves original cancelledAt
    const cancelledRetry = await h.call('post_cancel', { requestId });
    expect(cancelledRetry.ok).toBe(true);
    expect(cancelledRetry.summary.alreadyCancelled).toBe(true);
    expect(cancelledRetry.summary.cancelledAt).toBe(cancelled.summary.cancelledAt);

    // Not in plan_calendar
    const cal = await h.call('plan_calendar', {
      from: new Date().toISOString().slice(0, 10),
      to: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
      timeZone: 'Europe/Moscow',
    });
    expect(cal.summary.untrustedData.value.posts).toHaveLength(0);

    // Status reports CANCELLED by both postId and requestId
    const status = await h.call('post_publication_status', { postId });
    expect(status.summary).toMatchObject({
      postId,
      state: 'CANCELLED',
      cancelledAt: cancelled.summary.cancelledAt,
    });

    // Fire guard and PublicationStoreV106 both refuse dispatch
    expect(isFireablePost(h.prisma.posts.get(postId))).toBe(false);
    const inspected = await h.store.inspect({
      organizationId: 'org-1',
      integrationId: 'ch-ig',
      postId,
      operationId: 'initial',
    });
    expect(inspected).toEqual({ status: 'refused' });

    // Retrying post_publish_ready with the cancelled requestId returns CANCELLED instead of P2002
    const retriedCreate = await h.call('post_publish_ready', {
      requestId,
      channelId: 'ch-ig',
      mode: 'draft',
      format: 'post',
      text: 'Retry after cancel',
      mediaIds: [MEDIA_JPG_1],
    });
    expect(retriedCreate.ok).toBe(true);
    expect(retriedCreate.summary.state).toBe('CANCELLED');
  });

  test('fail-closed guards reject PUBLISHED, in-flight, piece-managed, cross-workspace, CAS race, and USER role', async () => {
    const h = buildLifecycleHarness();
    const { postId, requestId } = await h.scheduleIg();

    // Cross-workspace isolation
    const org2 = { ...IDENTITY, organizationId: 'org-2', userId: 'user-2' };
    expect(await h.call('post_cancel', { postId }, org2)).toMatchObject({ ok: false, code: 'POST_NOT_FOUND' });
    expect(await h.call('post_reschedule', { postId, scheduledAt: '2031-03-10T12:00:00+03:00', timeZone: 'Europe/Moscow' }, org2)).toMatchObject({ ok: false, code: 'POST_NOT_FOUND' });
    expect(await h.call('post_edit', { postId, text: 'hack' }, org2)).toMatchObject({ ok: false, code: 'POST_NOT_FOUND' });
    expect(await h.call('post_publication_status', { postId }, org2)).toMatchObject({ ok: true, summary: { state: 'NOT_FOUND' } });

    // Mismatched postId + requestId
    expect(await h.call('post_cancel', { postId, requestId: randomUUID() })).toMatchObject({ ok: false, code: 'POST_TARGET_MISMATCH' });

    // USER role cannot see mutating tools
    expect(h.userTools.post_cancel).toBeUndefined();
    expect(h.userTools.post_reschedule).toBeUndefined();
    expect(h.userTools.post_edit).toBeUndefined();

    // PUBLISHED refused
    const pubPost = await h.scheduleIg();
    const pubRow = h.prisma.posts.get(pubPost.postId);
    pubRow.state = 'PUBLISHED';
    pubRow.releaseId = 'ig-rel-1';
    expect(await h.call('post_cancel', { postId: pubPost.postId })).toMatchObject({ ok: false, code: 'POST_ALREADY_PUBLISHED' });
    expect(await h.call('post_reschedule', { postId: pubPost.postId, scheduledAt: '2031-03-10T12:00:00+03:00', timeZone: 'Europe/Moscow' })).toMatchObject({ ok: false, code: 'POST_ALREADY_PUBLISHED' });
    expect(await h.call('post_edit', { postId: pubPost.postId, text: 'nope' })).toMatchObject({ ok: false, code: 'POST_ALREADY_PUBLISHED' });

    // In-flight (pending publicationJournal attempt) refused
    const infPost = await h.scheduleIg();
    h.prisma.posts.get(infPost.postId).publicationJournal = {
      version: 106,
      attempts: [{ operationId: 'initial', integrationId: 'ch-ig', status: 'pending' }],
    };
    expect(await h.call('post_cancel', { postId: infPost.postId })).toMatchObject({ ok: false, code: 'POST_IN_FLIGHT' });
    expect(await h.call('post_reschedule', { postId: infPost.postId, scheduledAt: '2031-03-10T12:00:00+03:00', timeZone: 'Europe/Moscow' })).toMatchObject({ ok: false, code: 'POST_IN_FLIGHT' });
    expect(await h.call('post_edit', { postId: infPost.postId, text: 'nope' })).toMatchObject({ ok: false, code: 'POST_IN_FLIGHT' });

    // Piece-managed post refused
    const piecePost = await h.scheduleIg();
    h.derivations.push({ id: 'der-1', organizationId: 'org-1', postId: piecePost.postId, contentPieceId: 'piece-1' });
    expect(await h.call('post_cancel', { postId: piecePost.postId })).toMatchObject({ ok: false, code: 'POST_MANAGED_BY_PIECE' });

    // CAS race: worker claims/publishes between read and updateMany
    h.prisma.setNextUpdateManyHook(async ({ posts }) => {
      const target = posts.get(postId);
      target.state = 'PUBLISHED';
      target.releaseId = 'raced-rel';
    });
    expect(await h.call('post_cancel', { postId })).toMatchObject({ ok: false, code: 'POST_ALREADY_PUBLISHED' });
    expect(h.prisma.posts.get(postId).deletedAt).toBeNull();
  });

  test('supports telegram_publish_ready (mcp-tg-*) posts via post_edit, post_reschedule, post_cancel, and telegram_publication_status({ postId })', async () => {
    const h = buildLifecycleHarness();
    const requestId = randomUUID();
    const tgReq = {
      requestId,
      channelId: 'ch-tg',
      format: 'rich',
      html: '<p>Original Telegram rich text</p>',
      mediaIds: [MEDIA_JPG_1],
    };
    const preview = await h.call('telegram_publish_ready', tgReq);
    const created = await h.call('telegram_publish_ready', {
      ...tgReq,
      confirmation: preview.summary.confirmation,
    });
    expect(created.ok).toBe(true);
    const postId = created.summary.postId;
    expect(postId).toMatch(/^mcp-tg-/);
    await h.flush();

    // Move into future QUEUE so we can exercise edit & reschedule
    h.prisma.posts.get(postId).publishDate = new Date(Date.now() + 24 * 3600_000);

    // Media-only edits on auto-appended Telegram rich posts must recompile cleanly without re-passing html
    const mediaOnlyAdd = await h.call('post_edit', {
      postId,
      mediaIds: [MEDIA_JPG_1, MEDIA_JPG_2],
    });
    expect(mediaOnlyAdd.ok).toBe(true);
    expect(mediaOnlyAdd.summary.mediaCount).toBe(2);
    const addedSettings = JSON.parse(h.prisma.posts.get(postId).settings);
    expect(addedSettings.telegramRichLayout.mediaIds).toEqual([MEDIA_JPG_1, MEDIA_JPG_2]);
    expect(addedSettings.telegramRichLayout.html).toContain('<tg-collage>');

    const mediaOnlyClear = await h.call('post_edit', {
      postId,
      mediaIds: [],
    });
    expect(mediaOnlyClear.ok).toBe(true);
    expect(mediaOnlyClear.summary.mediaCount).toBe(0);
    const clearedSettings = JSON.parse(h.prisma.posts.get(postId).settings);
    expect(clearedSettings.telegramRichLayout.mediaIds).toEqual([]);
    expect(clearedSettings.telegramRichLayout.html).toBe('<p>Original Telegram rich text</p>');

    const edited = await h.call('post_edit', {
      postId,
      html: '<p><b>Edited</b> Telegram rich text</p>',
      mediaIds: [MEDIA_JPG_1, MEDIA_JPG_2],
    });
    expect(edited.ok).toBe(true);
    const savedSettings = JSON.parse(h.prisma.posts.get(postId).settings);
    expect(savedSettings.telegramRichLayout.html).toContain('<b>Edited</b>');
    expect(savedSettings.telegramRichLayout.mediaIds).toEqual([MEDIA_JPG_1, MEDIA_JPG_2]);

    const rescheduled = await h.call('post_reschedule', {
      requestId,
      scheduledAt: '2031-04-01T10:00:00+03:00',
      timeZone: 'Europe/Moscow',
    });
    expect(rescheduled.ok).toBe(true);
    expect(rescheduled.summary.scheduledAt).toBe('2031-04-01T07:00:00.000Z');

    const cancelled = await h.call('post_cancel', { postId });
    expect(cancelled.ok).toBe(true);
    expect(cancelled.summary.state).toBe('CANCELLED');

    const tgStatus = await h.call('telegram_publication_status', { postId });
    expect(tgStatus.ok).toBe(true);
    expect(tgStatus.summary).toMatchObject({
      postId,
      state: 'CANCELLED',
      telegramUrl: null,
    });
  });

  test('fails loudly with POST_SCHEDULER_SYNC_FAILED if Temporal restart fails', async () => {
    const h = buildLifecycleHarness();
    const { postId } = await h.scheduleIg();
    h.setFailNextWorkflowStart(true);
    const res = await h.call('post_reschedule', {
      postId,
      scheduledAt: '2031-05-01T10:00:00+03:00',
      timeZone: 'Europe/Moscow',
    });
    expect(res).toMatchObject({ ok: false, code: 'POST_SCHEDULER_SYNC_FAILED' });
  });
});
