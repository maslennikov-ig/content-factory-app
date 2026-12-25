const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

describe('Area 1: TikTok UPLOAD inbox receipt and structured failure diagnostics', () => {
  const diagMod = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/integrations/social/provider-error-diagnostic.ts'
  );
  const {
    publicProviderDiagnosticV110,
    attachProviderDiagnosticMetaV110,
    publicProviderDiagnosticTextV110,
  } = diagMod;
  const { TiktokProvider } = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/integrations/social/tiktok.provider.ts',
    {
      './provider-error-diagnostic': diagMod,
      '@contentfactory/helpers/utils/media.source': {
        spoolMediaSource: async () => ({
          path: '/tmp/fake.mp4',
          size: 1024,
          dispose: async () => {},
        }),
        readMediaSource: async () => ({
          close: () => {},
        }),
      },
    }
  );
  const {
    PublicationStoreV106,
    PUBLICATION_UNCERTAIN_V106,
  } = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/database/prisma/posts/publication-store.v106.ts'
  );
  const { markPublicationUncertainV110 } = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/database/prisma/posts/publication-diagnostic.v110.ts'
  );

  test('SEND_TO_USER_INBOX returns publishId (not "missing") and passes PublicationStoreV106.confirm()', async () => {
    const provider = new TiktokProvider();
    provider.fetch = async () => ({
      json: async () => ({
        data: { status: 'SEND_TO_USER_INBOX' },
        error: { code: 'ok' },
      }),
    });
    const receipt = await provider.uploadedVideoSuccess(
      'creator_handle',
      'v_inbox_file~v2.7491234567890',
      'access-token'
    );
    assert.equal(receipt.id, 'v_inbox_file~v2.7491234567890');
    assert.equal(receipt.url, 'https://www.tiktok.com/messages?lang=en');

    // Verify PublicationStoreV106 accepts this receipt and transitions to PUBLISHED
    let storedPost = {
      id: 'post-1',
      organizationId: 'org-1',
      integrationId: 'int-1',
      deletedAt: null,
      state: 'QUEUE',
      releaseId: null,
      releaseURL: null,
      error: null,
      publicationJournal: null,
    };
    const fakePrisma = {
      post: {
        findFirst: async () => storedPost,
        updateMany: async ({ data }) => {
          storedPost = { ...storedPost, ...data };
          return { count: 1 };
        },
      },
    };
    const store = new PublicationStoreV106(fakePrisma);
    const key = {
      organizationId: 'org-1',
      postId: 'post-1',
      integrationId: 'int-1',
      operationId: 'initial',
    };
    assert.deepEqual(await store.claim(key), { status: 'claimed' });
    const confirmed = await store.confirm(key, [
      {
        id: 'post-1',
        postId: receipt.id,
        releaseURL: receipt.url,
        status: 'success',
      },
    ]);
    assert.equal(confirmed[0].postId, 'v_inbox_file~v2.7491234567890');
    assert.equal(storedPost.state, 'PUBLISHED');
    assert.equal(storedPost.releaseId, 'v_inbox_file~v2.7491234567890');
    assert.equal(storedPost.error, null);
  });

  test('TikTok status FAILED attaches structured diagnostic metadata and persists safely in journal', async () => {
    const provider = new TiktokProvider();
    provider.fetch = async () => ({
      json: async () => ({
        data: {
          status: 'FAILED',
          fail_reason: 'file_format_check_failed',
        },
        error: { code: 'ok' },
      }),
    });

    let caught;
    try {
      await provider.uploadedVideoSuccess(
        'creator_handle',
        'v_inbox_file~v2.999',
        'access-token'
      );
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof Error);
    const diag = publicProviderDiagnosticV110('tiktok', caught);
    assert.deepEqual(diag, {
      provider: 'tiktok',
      code: 'content',
      stage: 'status_poll',
      providerErrorCode: 'file_format_check_failed',
      publishId: 'v_inbox_file~v2.999',
    });

    let storedPost = {
      id: 'post-2',
      organizationId: 'org-1',
      integrationId: 'int-1',
      state: 'QUEUE',
      error: PUBLICATION_UNCERTAIN_V106,
      publicationJournal: {
        version: 106,
        attempts: [
          {
            operationId: 'initial',
            integrationId: 'int-1',
            status: 'pending',
          },
        ],
      },
    };
    const fakePrisma = {
      post: {
        findFirst: async () => storedPost,
        updateMany: async ({ data }) => {
          storedPost = { ...storedPost, ...data };
          return { count: 1 };
        },
      },
    };
    await markPublicationUncertainV110(
      fakePrisma,
      {
        organizationId: 'org-1',
        postId: 'post-2',
        integrationId: 'int-1',
        operationId: 'initial',
      },
      diag
    );
    assert.equal(storedPost.state, 'ERROR');
    assert.equal(
      storedPost.publicationJournal.attempts[0].diagnosticV110.stage,
      'status_poll'
    );
    assert.equal(
      storedPost.publicationJournal.attempts[0].diagnosticV110.providerErrorCode,
      'file_format_check_failed'
    );
    assert.equal(
      storedPost.publicationJournal.attempts[0].diagnosticV110.publishId,
      'v_inbox_file~v2.999'
    );
  });

  test('TikTok HTTP 200 init error or missing publish_id fails fast with stage=init', async () => {
    const provider = new TiktokProvider();
    provider.fetch = async () => ({
      json: async () => ({
        data: {},
        error: { code: 'invalid_params', message: 'bad init' },
      }),
    });

    let caught;
    try {
      await provider.post(
        'open-id-1',
        'access-token',
        [
          {
            id: 'post-init-fail',
            message: 'caption',
            settings: { content_posting_method: 'UPLOAD' },
            media: [{ path: 'https://example.com/clip.mp4' }],
          },
        ],
        { organizationId: 'org-1', profile: 'creator_handle' }
      );
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof Error);
    const diag = publicProviderDiagnosticV110('tiktok', caught);
    assert.deepEqual(diag, {
      provider: 'tiktok',
      code: 'content',
      stage: 'init',
      providerErrorCode: 'invalid_params',
    });
  });

  test('mediaUploadFetch does not attach raw responseBody and keeps only bounded providerErrorCode', async () => {
    const { mediaUploadFetch } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/integrations/social/media-upload-sources.ts'
    );
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          data: { fail_reason: 'file_format_check_failed' },
          secretToken: 'should_not_appear_on_error',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    try {
      let caught;
      try {
        await mediaUploadFetch('https://open-upload.tiktokapis.com/upload', {
          method: 'PUT',
        });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof Error);
      assert.equal(caught.message, 'MEDIA_UPLOAD_NOT_CONFIRMED');
      assert.equal(caught.httpStatus, 400);
      assert.equal(caught.providerErrorCode, 'file_format_check_failed');
      assert.equal(caught.responseBody, undefined);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('diagnostic metadata rejects unsafe raw strings (tokens/spaces)', () => {
    const err = attachProviderDiagnosticMetaV110(
      new Error(
        publicProviderDiagnosticTextV110({
          provider: 'tiktok',
          code: 'upload_failed',
        })
      ),
      {
        stage: 'chunk_upload',
        providerErrorCode: 'Bearer secret-token with spaces',
        publishId: 'pub_123.ok',
      }
    );
    const diag = publicProviderDiagnosticV110('tiktok', err);
    assert.equal(diag.code, 'upload_failed');
    assert.equal(diag.stage, 'chunk_upload');
    assert.equal(diag.providerErrorCode, undefined);
    assert.equal(diag.publishId, 'pub_123.ok');
  });
});

describe('Area 2: Analytics token auto-refresh parity with publishing', () => {
  const socialAbstract = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/integrations/social.abstract.ts'
  );
  const { RefreshToken } = socialAbstract;
  const { IntegrationService, AnalyticsReadRefusal } = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/database/prisma/integrations/integration.service.ts',
    {
      '@contentfactory/nestjs-libraries/redis/redis.service': {
        ioRedis: {
          get: async () => null,
          set: async () => 'OK',
        },
      },
      '@contentfactory/nestjs-libraries/integrations/social.abstract': socialAbstract,
    }
  );

  const makeService = ({
    providerIdentifier = 'youtube',
    tokenExpiration = '2020-01-01T00:00:00.000Z',
    refreshToken = 'valid-refresh-token',
    refreshResult = { accessToken: 'fresh-access-token' },
    analyticsFn = async (_id, token) => [{ label: 'Views', data: [{ total: '42', date: '2026-12-07' }], _token: token }],
  } = {}) => {
    const calls = [];
    let disconnectCalls = 0;
    const repo = {
      getIntegrationById: async () => ({
        id: 'ch-1',
        internalId: 'UC123',
        organizationId: 'org-1',
        type: 'social',
        providerIdentifier,
        token: 'old-token',
        refreshToken,
        tokenExpiration,
        refreshNeeded: false,
        disabled: false,
      }),
      disconnectChannel: async () => {
        disconnectCalls++;
      },
    };
    const manager = {
      getSocialIntegration: () => ({
        analytics: async (id, token, days) => {
          calls.push(['analytics', token]);
          return analyticsFn(id, token, days);
        },
      }),
    };
    const refreshService = {
      refresh: async (_integration, _cause, opts) => {
        calls.push(['refresh', Boolean(opts?.silent)]);
        return refreshResult;
      },
    };
    const service = new IntegrationService(
      repo,
      {},
      manager,
      { inAppNotification: async () => undefined },
      refreshService,
      {},
      { merge: async (_id, _days, live) => live }
    );
    return { service, calls, getDisconnectCalls: () => disconnectCalls };
  };

  test('a failed metrics backfill leaves the selected channel saved under its resolved id', async (t) => {
    const start = t.mock.fn(async () => { throw new Error('Temporal unavailable'); });
    const repository = {
      getIntegrationById: async () => ({ inBetweenSteps: true, providerIdentifier: 'youtube' }),
      checkForDeletedOnceAndUpdate: async () => {},
      updateIntegration: async () => ({ id: 'saved-channel' }),
    };
    const manager = {
      getSocialIntegration: () => ({ fetchPageInformation: async () => ({ id: 'page' }) }),
    };
    const temporal = { client: { getRawClient: () => ({ workflow: { start } }) } };
    const service = new IntegrationService(repository, {}, manager, {}, {}, temporal, {});

    await assert.rejects(service.saveProviderPage('org', 'pending', {}, 'external'), /Integration not found/);
    assert.equal(start.mock.callCount(), 0);

    assert.deepEqual(await service.saveProviderPage('org', 'pending', {}), {
      success: true, id: 'saved-channel',
    });
    assert.equal(start.mock.callCount(), 1);
    assert.deepEqual(start.mock.calls[0].arguments, [
      'channelInitialBackfillWorkflowV1',
      {
        workflowId: 'post-metrics-backfill-v1-org-saved-channel',
        taskQueue: 'main',
        args: [{ organizationId: 'org', integrationId: 'saved-channel' }],
      },
    ]);

    repository.updateIntegration = async () => { throw new Error('save failed'); };
    await assert.rejects(service.saveProviderPage('org', 'pending', {}), /save failed/);
    assert.equal(start.mock.callCount(), 1);
  });

  test('refreshes expired YouTube/TikTok access token cleanly when refresh token exists', async () => {
    for (const provider of ['youtube', 'tiktok']) {
      const { service, calls } = makeService({ providerIdentifier: provider });
      const result = await service.checkAnalytics(
        { id: 'org-1' },
        'ch-1',
        '7',
        false,
        { mayRefresh: true, strictRefusal: true }
      );
      assert.equal(result[0].label, 'Views');
      assert.deepEqual(calls, [
        ['refresh', true],
        ['analytics', 'fresh-access-token'],
      ]);
    }
  });

  test('returns ANALYTICS_CHANNEL_NEEDS_RECONNECT without disconnecting when refresh fails or token is self-refreshing hard-expired', async () => {
    const failed = makeService({
      providerIdentifier: 'youtube',
      refreshResult: false,
    });
    await assert.rejects(
      () =>
        failed.service.checkAnalytics({ id: 'org-1' }, 'ch-1', '7', false, {
          mayRefresh: true,
          strictRefusal: true,
        }),
      (err) =>
        err instanceof AnalyticsReadRefusal &&
        err.code === 'ANALYTICS_CHANNEL_NEEDS_RECONNECT'
    );
    assert.equal(failed.getDisconnectCalls(), 0);

    const selfRefreshingExpired = makeService({
      providerIdentifier: 'instagram-standalone',
      tokenExpiration: '2020-01-01T00:00:00.000Z',
      refreshToken: 'old-self-refreshing-token',
    });
    await assert.rejects(
      () =>
        selfRefreshingExpired.service.checkAnalytics(
          { id: 'org-1' },
          'ch-1',
          '7',
          false,
          { mayRefresh: true, strictRefusal: true }
        ),
      (err) =>
        err instanceof AnalyticsReadRefusal &&
        err.code === 'ANALYTICS_CHANNEL_NEEDS_RECONNECT'
    );
    assert.deepEqual(selfRefreshingExpired.calls, []);
    assert.equal(selfRefreshingExpired.getDisconnectCalls(), 0);

    const noRefreshToken = makeService({
      providerIdentifier: 'youtube',
      refreshToken: '',
    });
    await assert.rejects(
      () =>
        noRefreshToken.service.checkAnalytics(
          { id: 'org-1' },
          'ch-1',
          '7',
          false,
          { mayRefresh: true, strictRefusal: true }
        ),
      (err) =>
        err instanceof AnalyticsReadRefusal &&
        err.code === 'ANALYTICS_CHANNEL_NEEDS_RECONNECT'
    );
    assert.deepEqual(noRefreshToken.calls, []);
  });

  test('does not double-refresh if entry refresh already ran and platform still returns RefreshToken', async () => {
    const { service, calls } = makeService({
      providerIdentifier: 'youtube',
      tokenExpiration: '2020-01-01T00:00:00.000Z',
      analyticsFn: async () => {
        throw new RefreshToken('still rejected');
      },
    });
    await assert.rejects(
      () =>
        service.checkAnalytics({ id: 'org-1' }, 'ch-1', '7', false, {
          mayRefresh: true,
          strictRefusal: true,
        }),
      (err) =>
        err instanceof AnalyticsReadRefusal &&
        err.code === 'ANALYTICS_CHANNEL_NEEDS_RECONNECT'
    );
    assert.deepEqual(calls, [
      ['refresh', true],
      ['analytics', 'fresh-access-token'],
    ]);
  });

  test('retries once on RefreshToken error from platform when refreshable', async () => {
    let attempt = 0;
    const { service, calls } = makeService({
      providerIdentifier: 'tiktok',
      tokenExpiration: '2099-01-01T00:00:00.000Z',
      analyticsFn: async (_id, token) => {
        attempt++;
        if (attempt === 1) throw new RefreshToken('expired');
        return [{ label: 'Followers', data: [{ total: '10', date: '2026-12-07' }], _token: token }];
      },
    });
    const result = await service.checkAnalytics(
      { id: 'org-1' },
      'ch-1',
      '7',
      false,
      { mayRefresh: true, strictRefusal: true }
    );
    assert.equal(result[0].label, 'Followers');
    assert.deepEqual(calls, [
      ['analytics', 'old-token'],
      ['refresh', true],
      ['analytics', 'fresh-access-token'],
    ]);
  });
});

describe('Area 3: Clean defaults for newly connected channels & audience deduplication', () => {
  const { resolveChannelProfileV1 } = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/content-intelligence/social-factory/profiles/channel-profile.v1.ts',
    {
      '../social-factory.repository': {
        sourceRef: (id) => `source:${id}`,
        resourceRef: (kind, id) => `resource:${kind}:${id}`,
      },
    }
  );

  test('drops malformed/duplicated voice-sample audience snippets and inherits workspace language', () => {
    const company = {
      project: {
        audiences: [
          {
            name: 'Автор обращается к подписчикам напрямую, преимущественно на «вы»: «Друзья, привет!», «Только для вас, моих дорогих искат',
            need: 'Автор обращается к подписчикам напрямую, преимущественно на «вы»: «Друзья, привет!», «Только для вас, моих дорогих искателей бизнес-сокровищ»',
          },
        ],
        oneLineDescription: 'AI automation notes',
        contentGoals: ['educate'],
      },
      voice: { defaultLanguage: 'ru' },
      guardrails: { prohibitedTopics: [], prohibitedClaims: [] },
    };

    const resolved = resolveChannelProfileV1(
      {
        id: 'yt-new',
        platform: 'youtube',
        contentLanguage: 'en',
        hasStoredWritingProfile: false,
      },
      null,
      company
    );

    assert.equal(resolved.profile.audience, '');
    assert.deepEqual(resolved.profile.languages, ['ru']);
    assert.ok(
      resolved.profile.openQuestions.some((q) => q.id === 'missing:audience')
    );
  });

  test('deduplicates prefix-split clean audience without losing distinct name: need', () => {
    const company = {
      project: {
        audiences: [
          { name: 'Владельцы малого бизнеса', need: 'Владельцы малого бизнеса в РФ' },
          { name: 'Founders', need: 'Weekly playbooks' },
        ],
        oneLineDescription: 'Playbooks',
        contentGoals: [],
      },
      voice: { defaultLanguage: 'ru' },
      guardrails: { prohibitedTopics: [], prohibitedClaims: [] },
    };

    const resolved = resolveChannelProfileV1(
      { id: 'ch-2', platform: 'tiktok', contentLanguage: 'ru' },
      null,
      company
    );

    assert.equal(
      resolved.profile.audience,
      'Владельцы малого бизнеса в РФ; Founders: Weekly playbooks'
    );
  });
});

describe('Area 4: Channel public handle & profileUrl resolution', () => {
  const { resolveChannelPublicProfileV1 } = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/integrations/social/channel-public-profile.v1.ts'
  );

  test('resolves YouTube and TikTok handles and https profile URLs', () => {
    assert.deepEqual(
      resolveChannelPublicProfileV1({
        providerIdentifier: 'youtube',
        profile: '@hoba_ru',
        internalId: 'UCabc123',
      }),
      {
        handle: '@hoba_ru',
        profileUrl: 'https://www.youtube.com/@hoba_ru',
      }
    );

    assert.deepEqual(
      resolveChannelPublicProfileV1({
        providerIdentifier: 'youtube',
        profile: '',
        internalId: 'UCabc123',
      }),
      {
        handle: null,
        profileUrl: 'https://www.youtube.com/channel/UCabc123',
      }
    );

    assert.deepEqual(
      resolveChannelPublicProfileV1({
        providerIdentifier: 'tiktok',
        profile: 'hoba_tiktok',
        internalId: 'open-id-1',
      }),
      {
        handle: '@hoba_tiktok',
        profileUrl: 'https://www.tiktok.com/@hoba_tiktok',
      }
    );

    assert.deepEqual(
      resolveChannelPublicProfileV1({
        providerIdentifier: 'telegram',
        profile: '-1001234567890',
        internalId: '-1001234567890',
      }),
      {
        handle: null,
        profileUrl: null,
      }
    );
  });
});

describe('Area 5: MCP media upload ticket headers & structured 403 errors', () => {
  const uploadMocks = {
    '@contentfactory/nestjs-libraries/redis/redis.service': {
      ioRedis: {
        getdel: async () => null,
      },
    },
    '@contentfactory/backend/services/auth/permissions/permission.exception.class': {
      AuthorizationActions: { Create: 'create' },
      Sections: { POSTS_PER_MONTH: 'posts_per_month' },
    },
    '@contentfactory/backend/services/auth/permissions/permissions.service': {
      PermissionsService: class {},
    },
  };
  const { extractUploadTicketFromHeaders } = loadTypeScriptModule(
    'apps/backend/src/api/routes/mcp-media.controller.ts',
    uploadMocks
  );
  const { McpMediaUploadServiceV1 } = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/chat/media/mcp-media-upload.service.v1.ts',
    uploadMocks
  );

  const validProof = 'A'.repeat(43);

  test('extractUploadTicketFromHeaders accepts cf-upload-ticket, x-cf-upload-ticket, and Accept parameter', () => {
    assert.equal(
      extractUploadTicketFromHeaders({ 'cf-upload-ticket': validProof }),
      validProof
    );
    assert.equal(
      extractUploadTicketFromHeaders({ 'x-cf-upload-ticket': validProof }),
      validProof
    );
    assert.equal(
      extractUploadTicketFromHeaders({
        accept: `application/json; cf-upload-ticket=${validProof}`,
      }),
      validProof
    );
    assert.equal(
      extractUploadTicketFromHeaders({
        accept: `application/json; cf-upload-ticket="${validProof}", */*`,
      }),
      validProof
    );
    assert.equal(
      extractUploadTicketFromHeaders({
        accept: 'application/json; cf-upload-ticket=bad proof',
      }),
      'bad proof'
    );
    assert.equal(
      extractUploadTicketFromHeaders({ accept: 'application/json' }),
      undefined
    );
  });

  test('claim() returns structured 403 codes distinguishing missing, malformed, and expired tickets', async () => {
    const service = new McpMediaUploadServiceV1({}, {}, {});

    await assert.rejects(
      () => service.claim(undefined),
      (err) =>
        err.getStatus?.() === 403 &&
        err.getResponse?.()?.code === 'UPLOAD_TICKET_MISSING'
    );

    await assert.rejects(
      () => service.claim('not-a-valid-43-char-proof'),
      (err) =>
        err.getStatus?.() === 403 &&
        err.getResponse?.()?.code === 'UPLOAD_TICKET_INVALID_FORMAT'
    );

    await assert.rejects(
      () => service.claim(validProof),
      (err) =>
        err.getStatus?.() === 403 &&
        err.getResponse?.()?.code === 'UPLOAD_TICKET_EXPIRED_OR_INVALID'
    );
  });
});
