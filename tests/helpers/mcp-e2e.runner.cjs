'use strict';

/**
 * MCP end to end (`content-factory-next-kcxz.26`), in a child process of
 * `tests/mcp.e2e.test.cjs`: the MCP SDK client and `@mastra/mcp` are loaded
 * as they run, which the jest runner does not do. Prints one line
 * `REPORT {json}` for the suite to read.
 *
 * Real: a Nest application with the product's MCP controllers, bearer
 * middleware, throttle guards, DTOs, the global `ValidationPipe` of `main.ts`
 * and Nest's own body parsers; `McpOAuthService`; `McpServers` building
 * `@mastra/mcp` servers from the capability registry; the real
 * `PermissionsService` behind the door policies; `acting.user`; the MCP SDK
 * client (`@modelcontextprotocol/sdk` Streamable HTTP with its OAuth flow).
 *
 * Stubbed: the database (the in-memory repository), the session in front of
 * the consent doors (the product's `AuthMiddleware` sets `req.user` and
 * `req.org`; this sets the same two), and the product services a capability
 * calls (fakes answering what the doors answer).
 */

require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { Module, ValidationPipe } = require('@nestjs/common');
const { ThrottlerModule } = require('@nestjs/throttler');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { auth } = require('@modelcontextprotocol/sdk/client/auth.js');
const { loadTypeScriptModule } = require('./load-ts-module.cjs');
const {
  loadRegistry,
  permissionsService,
  ordinaryWorkspace,
  services: serviceTokens,
} = require('./agent-capabilities.cjs');
const { createMemoryMcpOAuthRepository, standardPeople } = require('./mcp-oauth-memory.cjs');

const SECRET = 'sk-proj-E2ESECRETVALUE0123456789abcdef';
const ORG_API_KEY = '5f0c1d2e3f4a5b6c7d8e9f00112233445566778899aabbccddeeff';

/** Modules shared by every file loaded below, by each spelling of their import. */
const shared = {};
const load = (file, aliases = []) => {
  const exports = loadTypeScriptModule(file, {}, { resolve: (request) => shared[request] });
  for (const alias of aliases) shared[alias] = exports;
  return exports;
};

class PrismaService {}
const registry = loadRegistry({ mocks: { '../../database/prisma/prisma.service': { PrismaService } } });
const permissions = permissionsService();
const PermissionsService = permissions.constructor;
for (const alias of [
  '@contentfactory/nestjs-libraries/chat/capabilities/capability.registry',
  '@contentfactory/nestjs-libraries/chat/capabilities/door-policy',
  '@contentfactory/nestjs-libraries/chat/capabilities/capability.context',
  '@contentfactory/nestjs-libraries/chat/capabilities/mcp.adapter',
  '@contentfactory/nestjs-libraries/chat/capabilities/person-time',
]) {
  shared[alias] = registry;
}
shared['@contentfactory/backend/services/auth/permissions/permissions.service'] = { PermissionsService };
const McpOAuthRepository = class McpOAuthRepository {};
shared['@contentfactory/nestjs-libraries/database/prisma/oauth/mcp-oauth.repository'] = {
  McpOAuthRepository,
};

const actingUser = load('libraries/nestjs-libraries/src/user/acting.user.ts', [
  '@contentfactory/nestjs-libraries/user/acting.user',
]);
load('libraries/nestjs-libraries/src/database/prisma/oauth/mcp-oauth.rules.ts', [
  '@contentfactory/nestjs-libraries/database/prisma/oauth/mcp-oauth.rules',
]);
const { McpOAuthService } = load(
  'libraries/nestjs-libraries/src/database/prisma/oauth/mcp-oauth.service.ts',
  ['@contentfactory/nestjs-libraries/database/prisma/oauth/mcp-oauth.service']
);
const { McpServers, createMcpBodyParser } = load('libraries/nestjs-libraries/src/chat/start.mcp.ts', [
  '@contentfactory/nestjs-libraries/chat/start.mcp',
]);
load('apps/backend/src/api/routes/mcp.throttle.ts', ['./mcp.throttle']);
const { McpBearerMiddleware } = load('apps/backend/src/services/auth/mcp.bearer.middleware.ts', [
  '@contentfactory/backend/services/auth/mcp.bearer.middleware',
]);
const { McpOAuthMetadataController, McpOAuthController, McpOAuthConsentController } = load(
  'apps/backend/src/api/routes/mcp-oauth.controller.ts'
);
const { McpController } = load('apps/backend/src/api/routes/mcp.controller.ts');

const token = (module, name) => serviceTokens[module][name];
const paidCalls = [];
const telegramCover = {
  id: '1926f180-7f69-48fa-b83f-c268ce2c385e',
  name: 'cover.png',
  path: '/uploads/cover.png',
  organizationId: 'org-1',
};
const telegramChannel = {
  id: 'c1',
  name: 'Канал',
  internalId: 'editorial_test',
  providerIdentifier: 'telegram',
  organizationId: 'org-1',
};
const publications = new Map();
const publicationWrites = [];
const releaseBindings = [];
const fakes = [
  { provide: PrismaService, useValue: ordinaryWorkspace },
  {
    provide: token('@contentfactory/nestjs-libraries/analytics-results/results-dashboard.service', 'ResultsDashboardService'),
    useValue: {
      getOverview: async (organizationId, query) => ({
        period: { days: query?.days ?? 30, from: '2026-08-29T00:00:00.000Z', to: '2026-09-27T10:00:00.000Z' },
        totals: {
          viewsOrReach: organizationId === 'org-1' ? 12400 : 0,
          engagements: 610,
          linkClicks: 88,
          followersTotal: 3400,
          followersDelta: 45,
          publishedPosts: 6,
          aboveNormPosts: 2,
          aboveNormShare: 0.333,
        },
        daily: [],
        channels: [],
        health: { requiresAttention: false, failedPostsCount: 0, failureReasons: [], reconnectChannels: [], disabledChannels: [] },
      }),
      getPosts: async () => ({ posts: [], facets: { platforms: [], formats: [], tags: [], channels: [] } }),
      getReleases: async () => ({ releases: [], suggestions: [] }),
      getInsights: async () => ({ formats: [], tags: [], evergreen: { minAgeDays: 60, maxAgeDays: 90, provenHits: [], highEngagementLowReach: [] } }),
      linkPostToRelease: async (_org, body) => ({
        ok: true,
        trackedPostId: body.trackedPostId,
        source: 'EXTERNAL',
        releaseGroupId: body.releaseGroupId || 'rel-ext-1',
        releaseKey: body.releaseKey || 'launch-2026-q4-ep1',
        title: body.title || 'Unified Release',
        previousReleaseGroupId: null,
        manualLocked: true,
      }),
    },
  },
  {
    provide: token('@contentfactory/nestjs-libraries/analytics-results/results-sync.service', 'ResultsSyncService'),
    useValue: {
      bindPublishedPostRelease: async (params) => {
        releaseBindings.push(params);
        return { releaseGroupId: `rel-${params.releaseKey || params.pieceId}` };
      },
    },
  },
  {
    provide: token('@contentfactory/nestjs-libraries/integrations/telegram.updates.service', 'TelegramUpdatesService'),
    useValue: {
      listBusinessConnectionsForWorkspace: async (organizationId) =>
        organizationId === 'org-1'
          ? [
              {
                businessConnectionId: 'bc-e2e-1',
                telegramUserId: '555001',
                telegramUsername: 'igor_e2e',
                displayName: 'Igor E2E',
                canManageStories: true,
                canReply: true,
                isEnabled: true,
                boundIntegrationId: null,
                connectedAt: '2026-12-11T10:00:00.000Z',
                revokedAt: null,
              },
            ]
          : [],
      bindBusinessConnection: async (_org, _user, body) => ({
        businessConnectionId: body.businessConnectionId,
        integrationId: 'int-biz-e2e',
        name: '@igor_e2e',
        canManageStories: true,
        isEnabled: true,
      }),
      bindStoryRelayConnection: async (_org, _user, body) => ({
        mode: 'relay',
        integrationId: 'int-relay-e2e',
        name: body.displayName || '@igor_e2e (Stories)',
        handle: body.handle || null,
        relayUrl: body.relayUrl,
        canManageStories: true,
        isEnabled: true,
      }),
    },
  },
  {
    provide: token('@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service', 'IntegrationService'),
    useValue: {
      getIntegrationsForChannelList: async (organizationId) =>
        organizationId === 'org-1'
          ? [{ id: 'c1', name: 'Канал', providerIdentifier: 'telegram', disabled: false, refreshNeeded: false, _count: { posts: 2 } }]
          : [],
      getIntegrationById: async (org, id) =>
        org === telegramChannel.organizationId && id === telegramChannel.id ? telegramChannel : null,
    },
  },
  {
    provide: token('@contentfactory/nestjs-libraries/database/prisma/media/media.service', 'MediaService'),
    useValue: {
      getMediaById: async (org, id) =>
        org === telegramCover.organizationId && id === telegramCover.id ? telegramCover : null,
    },
  },
  {
    provide: token('@contentfactory/nestjs-libraries/database/prisma/posts/posts.repository', 'PostsRepository'),
    useValue: {
      getPost: async (id, _includeIntegration, org) =>
        publications.get(id)?.org === org && !publications.get(id)?.deletedAt ? publications.get(id) : null,
      getPostByIdIncludingDeleted: async (id, org) =>
        publications.get(id)?.org === org ? publications.get(id) : null,
    },
  },
  {
    provide: token('@contentfactory/nestjs-libraries/database/prisma/posts/posts.service', 'PostsService'),
    useValue: {
      mapTypeToPost: async body => body,
      validatePosts: async () => [{ valid: true, errors: true, emptyContent: false, tooLong: false }],
      createPost: async (org, body, source, options) => {
        const { integration, settings, value: [post] } = body.posts[0];
        publicationWrites.push({ org, source, options, content: post.content, image: post.image });
        publications.set(post.id, {
          id: post.id,
          org,
          organizationId: org,
          integrationId: integration.id,
          state: body.type === 'draft' ? 'DRAFT' : 'QUEUE',
          editorialStage: body.posts[0]?.editorialStage ?? null,
          publishDate: body.date,
          content: post.content,
          image: JSON.stringify(post.image || []),
          settings: settings ? JSON.stringify(settings) : null,
          releaseURL: null,
          deletedAt: null,
          childrenPost: [],
          contentDerivations: [],
          integration: telegramChannel,
        });
      },
      editStandalonePost: async (org, postId, update) => {
        const existing = publications.get(postId);
        if (!existing || existing.org !== org) throw new Error('not found');
        existing.content = update.rootContent;
        existing.image = JSON.stringify(update.rootImages);
        existing.settings = JSON.stringify(update.settings);
        return { post: existing, unchanged: false };
      },
      rescheduleStandalonePost: async (org, postId, publishDateIso) => {
        const existing = publications.get(postId);
        if (!existing || existing.org !== org) throw new Error('not found');
        existing.publishDate = publishDateIso;
        return { post: existing, unchanged: false };
      },
      cancelStandalonePost: async (org, postId, options = {}) => {
        const existing = publications.get(postId);
        if (!existing || existing.org !== org) throw new Error('not found');
        if (options.keepAsDraft) {
          existing.state = 'DRAFT';
          return { post: existing, alreadyCancelled: false, alreadyUnscheduled: false };
        }
        if (existing.deletedAt) {
          return { post: existing, alreadyCancelled: true, alreadyUnscheduled: false };
        }
        existing.deletedAt = new Date();
        return { post: existing, alreadyCancelled: false, alreadyUnscheduled: false };
      },
    },
  },
  {
    // A service failing the way a driver does: its message must not reach the client.
    provide: token('@contentfactory/nestjs-libraries/content-intelligence/pieces/piece.service', 'PieceService'),
    useValue: {
      list: async () => {
        throw new Error('connect ECONNREFUSED /srv/app/secret.sock');
      },
    },
  },
  {
    provide: token('@contentfactory/nestjs-libraries/content-intelligence/leads/content-lead.service', 'ContentLeadService'),
    useValue: {
      feedCheckEnabled: true,
      topicCheckEnabled: true,
      listSubscriptions: async () => ({
        subscriptions: [
          {
            id: 'sub-2',
            kind: 'TOPIC',
            displayName: 'ИИ в малом бизнесе',
            canonicalUrl: 'topic://ии',
            query: 'ИИ в малом бизнесе',
            state: 'ACTIVE',
            lastCheckedAt: null,
            lastErrorCode: null,
            leadsThisMonth: 0,
            acceptedThisMonth: 0,
          },
        ],
        capabilities: { feedCheck: true, topicCheck: true },
      }),
      // Where the door's own admission (`AiUsageService`) reads who pays.
      checkSubscription: async (organizationId, subscriptionId) => {
        paidCalls.push({ organizationId, subscriptionId, actingUser: actingUser.getActingUserId() ?? null });
        return { checked: true, created: 2 };
      },
    },
  },
];

const people = standardPeople();
const memory = createMemoryMcpOAuthRepository(people);
const logs = [];
const logger = {
  log: (message, context) => logs.push(`${context ?? ''} ${message}`),
  warn: (message, context) => logs.push(`${context ?? ''} ${message}`),
  error: (message, context) => logs.push(`${context ?? ''} ${message}`),
  debug() {},
  verbose() {},
  fatal: (message) => logs.push(String(message)),
};

/** The session in front of the consent doors, as `AuthMiddleware` leaves it. */
const session = (req, _res, next) => {
  req.user = { id: 'user-1' };
  req.org = { id: 'org-1', name: 'Stand kcxz', createdAt: people.organizations['org-1'].createdAt };
  next();
};

class TestModule {
  configure(consumer) {
    consumer.apply(session).forRoutes(McpOAuthConsentController);
    consumer.apply(McpBearerMiddleware).forRoutes(McpController);
  }
}
Module({
  imports: [ThrottlerModule.forRoot({ throttlers: [{ ttl: 3_600_000, limit: 10_000 }] })],
  controllers: [McpOAuthMetadataController, McpOAuthController, McpOAuthConsentController, McpController],
  providers: [
    McpOAuthService,
    { provide: McpOAuthRepository, useValue: memory.repository },
    McpServers,
    McpBearerMiddleware,
    { provide: registry.McpConfirmationService, useValue: new registry.McpConfirmationService() },
    { provide: PermissionsService, useValue: permissions },
    ...fakes,
  ],
})(TestModule);

const REDIRECT = 'http://127.0.0.1:43210/callback';

/** An assistant's OAuth state, as the SDK asks a client to keep it. */
class Assistant {
  constructor(name) {
    this.name = name;
    this.saved = {};
  }
  get redirectUrl() {
    return REDIRECT;
  }
  get clientMetadata() {
    return {
      client_name: this.name,
      redirect_uris: [REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp offline_access',
    };
  }
  state() {
    return 'state-e2e';
  }
  clientInformation() {
    return this.saved.client;
  }
  saveClientInformation(client) {
    this.saved.client = client;
  }
  tokens() {
    return this.saved.tokens;
  }
  saveTokens(tokens) {
    this.saved.tokens = tokens;
  }
  redirectToAuthorization(url) {
    this.saved.authorizationUrl = url;
  }
  saveCodeVerifier(verifier) {
    this.saved.verifier = verifier;
  }
  codeVerifier() {
    return this.saved.verifier;
  }
}

(async () => {
  const app = await NestFactory.create(TestModule, { logger });
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  // As `main.ts` mounts it: the token is checked before the body is read.
  app.use(['/mcp'], createMcpBodyParser(() => app.get(McpOAuthService)));
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  Object.assign(process.env, {
    MCP_ENABLED: 'true',
    NEXT_PUBLIC_BACKEND_URL: base,
    FRONTEND_URL: 'http://frontend.test',
  });
  delete process.env.MCP_URL;
  const mcpUrl = new URL(`${base}/mcp`);

  const report = {};
  const step = async (name, run) => {
    try {
      report[name] = await run();
    } catch (error) {
      report[name] = { error: String(error?.stack ?? error) };
    }
  };

  // What went over the wire to the token endpoint: the content type only.
  const tokenRequests = [];
  const recordingFetch = async (url, init) => {
    if (String(url).endsWith('/oauth/mcp/token')) {
      tokenRequests.push(new Headers(init?.headers).get('content-type'));
    }
    return fetch(url, init);
  };

  const post = (path, body, headers = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const rpc = (accessToken, method, params = {}) =>
    post(
      '/mcp',
      { jsonrpc: '2.0', id: 1, method, params },
      {
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      }
    );

  /** The consent page's two requests, with the session. */
  const consent = async (authorizationUrl, action = 'approve') => {
    const query = authorizationUrl.search;
    const shown = await (await fetch(`${base}/oauth/mcp/authorize${query}`)).json();
    const decided = await (
      await post('/oauth/mcp/authorize', {
        ...Object.fromEntries(authorizationUrl.searchParams),
        action,
        // The workspace the page showed (review W5-26 F5).
        workspace_id: shown.workspace?.id,
      })
    ).json();
    return { shown, redirect: new URL(decided.redirect) };
  };

  const assistant = new Assistant('E2E Assistant');

  await step('discovery', async () => {
    const read = async (path) => {
      const response = await fetch(`${base}${path}`);
      return { status: response.status, body: response.status === 200 ? await response.json() : null };
    };
    return {
      prm: await read('/.well-known/oauth-protected-resource'),
      prmMcp: await read('/.well-known/oauth-protected-resource/mcp'),
      prmOther: await read('/.well-known/oauth-protected-resource/other'),
      as: await read('/.well-known/oauth-authorization-server'),
      asOther: await read('/.well-known/oauth-authorization-server/other'),
    };
  });

  // A backend under a path (production: `https://host/api`): the RFC's suffixed
  // locations, which an edge proxy passes here from the host root.
  await step('discoveryUnderPath', async () => {
    process.env.MCP_URL = `${base}/api`;
    const read = async (path) => {
      const response = await fetch(`${base}${path}`);
      return { status: response.status, body: response.status === 200 ? await response.json() : null };
    };
    const found = {
      prm: await read('/.well-known/oauth-protected-resource/api/mcp'),
      as: await read('/.well-known/oauth-authorization-server/api'),
      prmWrong: await read('/.well-known/oauth-protected-resource/mcp/api'),
    };
    delete process.env.MCP_URL;
    return found;
  });

  await step('unauthenticated', async () => {
    const bare = await rpc(null, 'tools/list');
    const apiKey = await rpc(ORG_API_KEY, 'tools/list');
    return {
      bare: { status: bare.status, challenge: bare.headers.get('www-authenticate'), body: await bare.json() },
      apiKey: { status: apiKey.status, challenge: apiKey.headers.get('www-authenticate') },
    };
  });

  await step('oauth', async () => {
    const transport = new StreamableHTTPClientTransport(mcpUrl, { authProvider: assistant, fetch: recordingFetch });
    const client = new Client({ name: 'e2e', version: '1.0.0' });
    let first;
    try {
      await client.connect(transport);
      first = 'connected without auth';
    } catch (error) {
      first = error?.constructor?.name;
    }
    const authorizationUrl = assistant.saved.authorizationUrl;
    const { shown, redirect } = await consent(authorizationUrl);
    await transport.finishAuth(redirect.searchParams.get('code'));
    return {
      first,
      registered: {
        clientIdPrefix: assistant.saved.client?.client_id?.slice(0, 4),
        method: assistant.saved.client?.token_endpoint_auth_method,
      },
      authorization: {
        origin: authorizationUrl.origin,
        path: authorizationUrl.pathname,
        method: authorizationUrl.searchParams.get('code_challenge_method'),
        hasChallenge: !!authorizationUrl.searchParams.get('code_challenge'),
        resource: authorizationUrl.searchParams.get('resource'),
        state: authorizationUrl.searchParams.get('state'),
      },
      shown,
      redirect: {
        origin: redirect.origin + redirect.pathname,
        state: redirect.searchParams.get('state'),
        iss: redirect.searchParams.get('iss'),
        hasCode: !!redirect.searchParams.get('code'),
      },
      tokens: {
        type: assistant.saved.tokens?.token_type,
        expiresIn: assistant.saved.tokens?.expires_in,
        access: assistant.saved.tokens?.access_token?.slice(0, 5),
        refresh: assistant.saved.tokens?.refresh_token?.slice(0, 5),
      },
      tokenContentTypes: [...tokenRequests],
    };
  });

  let client;
  await step('session', async () => {
    client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(mcpUrl, { authProvider: assistant, fetch: recordingFetch }));
    const tools = (await client.listTools()).tools;
    const channels = await client.callTool({ name: 'channels_list', arguments: {} });
    const paid = await client.callTool({ name: 'ideas_check', arguments: { subscriptionId: 'sub-2' } });
    const echoed = await client.callTool({
      name: 'piece_create',
      arguments: { text: 'мысль', inputKind: SECRET },
    });
    // A service that fails as a driver does (review W5-26 (c)).
    const failed = await client.callTool({ name: 'piece_list', arguments: {} });
    return {
      toolNames: tools.map((tool) => tool.name),
      annotations: Object.fromEntries(
        tools.filter((tool) => ['channels_list', 'piece_create', 'telegram_publish_ready', 'post_reschedule', 'post_edit'].includes(tool.name)).map((tool) => [tool.name, tool.annotations])
      ),
      channels: JSON.parse(channels.content[0].text),
      paid: JSON.parse(paid.content[0].text),
      paidCalls: [...paidCalls],
      echoed: { isError: !!echoed.isError, text: echoed.content[0].text },
      failed: { isError: !!failed.isError, text: failed.content[0].text },
    };
  });

  await step('logs', async () => logs.filter((line) => line.includes('tools/call')));

  await step('telegramPublication', async () => {
    const input = {
      requestId: '3ed97ca3-5bfc-4caf-bfa0-12770ee3403e',
      channelId: telegramChannel.id,
      coverMediaId: telegramCover.id,
      html: '<p><strong>Formatted caption</strong></p>',
    };
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      const payload = JSON.parse(result.content[0].text);
      if (!payload.ok) throw new Error(`Tool ${name} refused with ${payload.code}`);
      return payload.summary;
    };
    const preview = await call('telegram_publish_ready', input);
    const writesBeforeApproval = publicationWrites.length;
    const queued = await call('telegram_publish_ready', { ...input, confirmation: preview.confirmation });
    const saved = publications.get(queued.postId);
    saved.state = 'PUBLISHED';
    saved.releaseURL = 'https://t.me/editorial_test/42';
    const delivered = await call('telegram_publication_status', { requestId: input.requestId });
    return {
      needsConfirmation: preview.needsConfirmation,
      question: preview.question.untrustedData.value,
      writesBeforeApproval,
      queued,
      delivered,
      writes: [...publicationWrites],
    };
  });

  await step('universalPostPublication', async () => {
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      const payload = JSON.parse(result.content[0].text);
      if (!payload.ok) throw new Error(`Tool ${name} refused with ${payload.code}`);
      return payload.summary;
    };
    const draftReq = {
      requestId: '6ed97ca3-5bfc-4caf-bfa0-12770ee3403e',
      channelId: telegramChannel.id,
      mode: 'draft',
      format: 'caption',
      html: '<p>Universal draft caption</p>',
      mediaIds: [telegramCover.id],
      releaseKey: 'launch-2026-q4-ep1',
    };
    const draft = await call('post_publish_ready', draftReq);
    const status = await call('post_publication_status', { requestId: draftReq.requestId });
    const edited = await call('post_edit', { postId: draft.postId, html: '<p>Edited standalone caption</p>' });
    const newSlot = '2031-03-10T12:00:00+03:00';
    const rescheduled = await call('post_reschedule', {
      postId: draft.postId,
      scheduledAt: newSlot,
      timeZone: 'Europe/Moscow',
    });
    const statusByPostId = await call('post_publication_status', { postId: draft.postId });
    const cancelled = await call('post_cancel', { postId: draft.postId });
    const statusAfterCancel = await call('post_publication_status', { postId: draft.postId });
    const overview = await call('analytics_overview', { days: 30 });
    const linked = await call('analytics_release_link', { trackedPostId: 'ext-tiktok-1', releaseKey: draftReq.releaseKey });
    return {
      draft,
      status,
      edited,
      rescheduled,
      statusByPostId,
      cancelled,
      statusAfterCancel,
      overview,
      linked,
      releaseBindings: [...releaseBindings],
    };
  });

  await step('telegramBusiness', async () => {
    const prevRole = people.memberships['user-1:org-1'].role;
    people.memberships['user-1:org-1'].role = 'ADMIN';
    try {
      const call = async (name, args) => {
        const result = await client.callTool({ name, arguments: args });
        const payload = JSON.parse(result.content[0].text);
        if (!payload.ok) throw new Error(`Tool ${name} refused with ${payload.code}`);
        return payload.summary;
      };
      const listed = await call('telegram_business_connections', {});
      const connectedBot = await call('telegram_business_connect', {
        mode: 'bot',
        businessConnectionId: 'bc-e2e-1',
      });
      const connectedRelay = await call('telegram_business_connect', {
        mode: 'relay',
        relayUrl: 'https://relay.example.test/api/personal-dm/story',
        relayToken: 'relay-secret-e2e-token-12345',
        handle: 'igor_e2e',
        displayName: '@igor_e2e (Stories)',
      });
      return { listed, connectedBot, connectedRelay };
    } finally {
      people.memberships['user-1:org-1'].role = prevRole;
    }
  });

  await step('demotion', async () => {
    people.memberships['user-1:org-1'].role = 'USER';
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    const refused = await client.callTool({ name: 'ideas_check', arguments: { subscriptionId: 'sub-2' } });
    people.memberships['user-1:org-1'].role = 'EDITOR';
    return { tools, refused: { isError: !!refused.isError, text: refused.content[0].text } };
  });

  await step('refresh', async () => {
    const before = { ...assistant.saved.tokens };
    const result = await auth(assistant, { serverUrl: mcpUrl, fetchFn: recordingFetch });
    const after = { ...assistant.saved.tokens };
    const oldAccess = await rpc(before.access_token, 'tools/list');
    const newAccess = await rpc(after.access_token, 'tools/list');
    // The rotated-away refresh token comes back: refused, and the connection goes.
    const replay = await fetch(`${base}/oauth/mcp/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: assistant.saved.client.client_id,
        refresh_token: before.refresh_token,
      }),
    });
    const afterReplay = await rpc(after.access_token, 'tools/list');
    return {
      result,
      rotated: before.refresh_token !== after.refresh_token && before.access_token !== after.access_token,
      oldAccess: oldAccess.status,
      newAccess: newAccess.status,
      replay: { status: replay.status, body: await replay.json(), cache: replay.headers.get('cache-control') },
      afterReplay: afterReplay.status,
      tokenContentTypes: [...tokenRequests],
    };
  });

  /** A whole OAuth connection by hand, with a JSON token request. */
  const connectByHand = async (name, { clientId } = {}) => {
    const registered = clientId
      ? { client_id: clientId }
      : await (await post('/oauth/mcp/register', { client_name: name, redirect_uris: [REDIRECT] })).json();
    const verifier = 'e2e-verifier-'.padEnd(64, 'x');
    const challenge = require('node:crypto').createHash('sha256').update(verifier).digest('base64url');
    const authorizationUrl = new URL('http://frontend.test/oauth/authorize');
    authorizationUrl.search = new URLSearchParams({
      client_id: registered.client_id,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: mcpUrl.href,
      state: 'x',
    }).toString();
    const { redirect } = await consent(authorizationUrl);
    const tokens = await (
      await post('/oauth/mcp/token', {
        grant_type: 'authorization_code',
        client_id: registered.client_id,
        code: redirect.searchParams.get('code'),
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        resource: mcpUrl.href,
      })
    ).json();
    return tokens.access_token;
  };

  await step('membership', async () => {
    const accessToken = await connectByHand('Membership');
    const live = await rpc(accessToken, 'tools/list');
    people.memberships['user-1:org-1'].disabled = true;
    const disabled = await rpc(accessToken, 'tools/list');
    people.memberships['user-1:org-1'].disabled = false;
    return { jsonToken: accessToken?.slice(0, 5), live: live.status, disabled: disabled.status };
  });

  await step('largeBodies', async () => {
    const accessToken = await connectByHand('Large bodies');
    // A tool call with a pasted text over express's 100 KB default.
    const big = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'channels_list', arguments: {}, _meta: { pad: 'я'.repeat(150_000) } },
    });
    const send = (authorization) =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          authorization,
        },
        body: big,
      });
    return {
      bytes: Buffer.byteLength(big),
      live: (await send(`Bearer ${accessToken}`)).status,
      // An unknown `mcpa_` gets Nest's 100 KB parser, not the 4 MB one (R2).
      fake: (await send('Bearer mcpa_Xk3v9QpL0aZ-7yN2bR8sT1uV4wE6fG5hJ_cD0eIoKmM')).status,
    };
  });

  await step('oldPaths', async () => {
    const accessToken = await connectByHand('Old paths');
    const statuses = {};
    for (const [method, path] of [
      ['GET', '/sse'],
      ['POST', '/message'],
      ['GET', '/mcp-oauth'],
      ['POST', '/mcp-oauth'],
      ['GET', `/mcp/${ORG_API_KEY}`],
      ['POST', '/mcp/sse'],
    ]) {
      statuses[`${method} ${path}`] = (
        await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${accessToken}` } })
      ).status;
    }
    // The standalone SSE stream of Streamable HTTP is not offered either.
    const stream = await fetch(`${base}/mcp`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'text/event-stream' },
    });
    statuses['GET /mcp'] = stream.status;
    statuses['GET /mcp allow'] = stream.headers.get('allow');
    statuses['DELETE /mcp'] = (
      await fetch(`${base}/mcp`, { method: 'DELETE', headers: { authorization: `Bearer ${accessToken}` } })
    ).status;
    return statuses;
  });

  await step('concurrentStartup', async () => {
    const postMcp = (accessToken, payload) =>
      post('/mcp', payload, {
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        authorization: `Bearer ${accessToken}`,
      });

    const burstClient = await (
      await post('/oauth/mcp/register', { client_name: 'Codex Shared', redirect_uris: [REDIRECT] })
    ).json();
    const burstToken = await connectByHand('Codex Burst', { clientId: burstClient.client_id });
    const protocolSteps = [
      'initialize',
      'notifications/initialized',
      'tools/list',
      'resources/list',
      'resources/templates/list',
      'prompts/list',
    ];
    const byMethod = {};
    const count = (method, status) => {
      if (!byMethod[method]) byMethod[method] = { total: 0, ok200: 0, ok202: 0, rate429: 0, other: 0 };
      byMethod[method].total += 1;
      if (status === 200) byMethod[method].ok200 += 1;
      else if (status === 202) byMethod[method].ok202 += 1;
      else if (status === 429) byMethod[method].rate429 += 1;
      else byMethod[method].other += 1;
    };

    let initializedCount = 0;
    let channelsListSucceeded = 0;
    await Promise.all(
      Array.from({ length: 23 }, async (_, idx) => {
        let ready = true;
        for (let stepIdx = 0; stepIdx < protocolSteps.length; stepIdx += 1) {
          const method = protocolSteps[stepIdx];
          const isNotification = method.startsWith('notifications/');
          const payload = isNotification
            ? { jsonrpc: '2.0', method }
            : method === 'initialize'
              ? {
                  jsonrpc: '2.0',
                  id: `${idx}-${stepIdx}`,
                  method,
                  params: {
                    protocolVersion: '2025-06-18',
                    capabilities: {},
                    clientInfo: { name: `codex-${idx}`, version: '1.0.0' },
                  },
                }
              : { jsonrpc: '2.0', id: `${idx}-${stepIdx}`, method, params: {} };
          const res = await postMcp(burstToken, payload);
          count(method, res.status);
          if (res.status !== 200 && res.status !== 202) {
            ready = false;
            break;
          }
        }
        if (ready) {
          initializedCount += 1;
          const callRes = await postMcp(burstToken, {
            jsonrpc: '2.0',
            id: `${idx}-call`,
            method: 'tools/call',
            params: { name: 'channels_list', arguments: {} },
          });
          count('tools/call', callRes.status);
          if (callRes.status === 200) {
            const body = await callRes.json();
            const parsed = JSON.parse(body.result.content[0].text);
            if (parsed.ok && parsed.capability === 'channels.list') channelsListSucceeded += 1;
          }
        }
      })
    );

    // Fresh grant: 23 parallel startups (including GET /mcp SSE probe -> 405, as real SDK does) must leave all 60 tools/call slots intact.
    const cleanToken = await connectByHand('Protocol Zero Tool Drain', { clientId: burstClient.client_id });
    const startupStatuses = [];
    const getProbeStatuses = [];
    await Promise.all(
      Array.from({ length: 23 }, async (_, idx) => {
        const initRes = await postMcp(cleanToken, {
          jsonrpc: '2.0',
          id: `clean-${idx}-init`,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: `codex-clean-${idx}`, version: '1.0.0' },
          },
        });
        startupStatuses.push(initRes.status);
        const notifRes = await postMcp(cleanToken, {
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        });
        startupStatuses.push(notifRes.status);
        const getProbeRes = await fetch(`${base}/mcp`, {
          method: 'GET',
          headers: {
            accept: 'text/event-stream',
            authorization: `Bearer ${cleanToken}`,
          },
        });
        getProbeStatuses.push(getProbeRes.status);
        const listRes = await postMcp(cleanToken, {
          jsonrpc: '2.0',
          id: `clean-${idx}-list`,
          method: 'tools/list',
          params: {},
        });
        startupStatuses.push(listRes.status);
      })
    );

    const toolStatusesAfterStartup = [];
    let tool61thBody = null;
    let tool61thRetryAfter = null;
    for (let i = 0; i < 61; i += 1) {
      const res = await postMcp(cleanToken, {
        jsonrpc: '2.0',
        id: `tool-${i}`,
        method: 'tools/call',
        params: { name: 'channels_list', arguments: {} },
      });
      toolStatusesAfterStartup.push(res.status);
      if (i === 60) {
        tool61thRetryAfter = res.headers.get('retry-after');
        tool61thBody = await res.json();
      }
    }

    return {
      byMethod,
      initializedCount,
      channelsListSucceeded,
      startupStatuses: [...new Set(startupStatuses)].sort(),
      getProbeStatuses,
      firstSixtyToolsAfterStartup: [...new Set(toolStatusesAfterStartup.slice(0, 60))],
      sixtyFirstToolAfterStartup: toolStatusesAfterStartup[60],
      sixtyFirstToolBody: tool61thBody,
      sixtyFirstToolRetryAfter: Number(tool61thRetryAfter),
    };
  });

  await step('throttle', async () => {
    const throttleClient = await (
      await post('/oauth/mcp/register', { client_name: 'Throttle Shared', redirect_uris: [REDIRECT] })
    ).json();
    const first = await connectByHand('Throttle A', { clientId: throttleClient.client_id });
    const second = await connectByHand('Throttle B', { clientId: throttleClient.client_id });
    const third = await connectByHand('Throttle C', { clientId: throttleClient.client_id });
    const postMcp = (accessToken, payload) =>
      post('/mcp', payload, {
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        authorization: `Bearer ${accessToken}`,
      });

    const toolStatuses = [];
    let toolBlockedBody = null;
    let toolBlockedRetryAfter = null;
    for (let index = 0; index < 61; index += 1) {
      const res = await rpc(first, 'tools/call', { name: 'channels_list', arguments: {} });
      toolStatuses.push(res.status);
      if (index === 60) {
        toolBlockedRetryAfter = Number(res.headers.get('retry-after'));
        toolBlockedBody = await res.json();
      }
    }

    const protocolWhileToolsBlocked = {
      toolsList: (await rpc(first, 'tools/list')).status,
      ping: (await rpc(first, 'ping')).status,
    };
    const fallbackWhileToolsBlocked = {
      unknownMethod: (await rpc(first, 'custom/unknown_probe')).status,
      emptyBody: (await postMcp(first, {})).status,
      batch: (
        await postMcp(first, [
          { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'channels_list', arguments: {} } },
        ])
      ).status,
    };

    const protocolStatuses = [];
    let protocolBlockedBody = null;
    let protocolBlockedRetryAfter = null;
    for (let index = 0; index < 301; index += 1) {
      const res = await rpc(third, 'ping');
      protocolStatuses.push(res.status);
      if (index === 300) {
        protocolBlockedRetryAfter = Number(res.headers.get('retry-after'));
        protocolBlockedBody = await res.json();
      }
    }
    const toolWhileProtocolBlocked = (
      await rpc(third, 'tools/call', { name: 'channels_list', arguments: {} })
    ).status;

    return {
      firstSixtyTools: [...new Set(toolStatuses.slice(0, 60))],
      sixtyFirstTool: toolStatuses[60],
      toolBlockedBody,
      toolBlockedRetryAfter,
      protocolWhileToolsBlocked,
      fallbackWhileToolsBlocked,
      otherTokenTool: (await rpc(second, 'tools/call', { name: 'channels_list', arguments: {} })).status,
      firstThreeHundredProtocol: [...new Set(protocolStatuses.slice(0, 300))],
      threeHundredFirstProtocol: protocolStatuses[300],
      protocolBlockedBody,
      protocolBlockedRetryAfter,
      toolWhileProtocolBlocked,
      otherTokenProtocol: (
        await rpc(second, 'initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'other', version: '1.0.0' },
        })
      ).status,
    };
  });

  await step('consentRefusals', async () => {
    const registered = await (
      await post('/oauth/mcp/register', { client_name: 'Evil', redirect_uris: ['https://evil.example/login'] })
    ).json();
    // No PKCE and an implicit response type: refused after the redirect is known.
    const refusedQuery = new URLSearchParams({
      client_id: registered.client_id,
      redirect_uri: 'https://evil.example/login',
      response_type: 'token',
    });
    const refused = await (await fetch(`${base}/oauth/mcp/authorize?${refusedQuery}`)).json();
    // A workspace other than the one shown is refused at the decision.
    const good = new URLSearchParams({
      client_id: registered.client_id,
      redirect_uri: 'https://evil.example/login',
      response_type: 'code',
      code_challenge: 'x'.repeat(43),
      code_challenge_method: 'S256',
    });
    const mismatch = await post('/oauth/mcp/authorize', {
      ...Object.fromEntries(good),
      action: 'approve',
      workspace_id: 'org-other',
    });
    const grantsBefore = memory.grants.length;
    const missing = await post('/oauth/mcp/authorize', { ...Object.fromEntries(good), action: 'approve' });
    // Deny is never blocked by the workspace check (R4).
    const denied = await (
      await post('/oauth/mcp/authorize', { ...Object.fromEntries(good), action: 'deny', workspace_id: 'org-other' })
    ).json();
    return {
      denied: new URL(denied.redirect).searchParams.get('error'),
      refused: { ...refused, redirect: refused.redirect && new URL(refused.redirect).host },
      mismatch: { status: mismatch.status, body: await mismatch.json() },
      missing: missing.status,
      grantsWritten: memory.grants.length - grantsBefore,
    };
  });

  await step('dark', async () => {
    process.env.MCP_ENABLED = 'false';
    const statuses = {
      mcp: (await rpc(null, 'tools/list')).status,
      prm: (await fetch(`${base}/.well-known/oauth-protected-resource`)).status,
      register: (await post('/oauth/mcp/register', { redirect_uris: [REDIRECT] })).status,
    };
    process.env.MCP_ENABLED = 'true';
    return statuses;
  });

  await step('refusalThrottle', async () => {
    const statuses = [];
    let firstChallenge = null;
    let first429Body = null;
    let first429RetryAfter = null;
    for (let index = 0; index < 65; index += 1) {
      const res = await post(
        '/mcp',
        { jsonrpc: '2.0', id: 1, method: index % 2 === 0 ? 'initialize' : 'ping', params: {} },
        {
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          'x-forwarded-for': '203.0.113.77',
        }
      );
      statuses.push(res.status);
      if (index === 0) firstChallenge = res.headers.get('www-authenticate');
      if (res.status === 429 && first429Body === null) {
        first429RetryAfter = Number(res.headers.get('retry-after'));
        first429Body = await res.json();
      }
    }
    return {
      statuses: [...new Set(statuses)].sort(),
      first429Index: statuses.indexOf(429),
      hasChallengeOn401: Boolean(firstChallenge && firstChallenge.startsWith('Bearer ')),
      first429Body,
      first429RetryAfter,
    };
  });

  await client?.close().catch(() => undefined);
  await app.close();
  process.stdout.write(`\nREPORT ${JSON.stringify(report)}\n`);
  process.exit(0);
})().catch((error) => {
  process.stdout.write(`\nREPORT ${JSON.stringify({ fatal: String(error?.stack ?? error) })}\n`);
  process.exit(1);
});
