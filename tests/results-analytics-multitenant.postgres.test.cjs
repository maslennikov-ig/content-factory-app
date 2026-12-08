'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');
const { PrismaClient } = require('@prisma/client');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const ROOT = path.resolve(__dirname, '..');
const SCHEMA_PATH = path.join(
  ROOT,
  'libraries/nestjs-libraries/src/database/prisma/schema.prisma'
);
const PRISMA_CLI = require.resolve('prisma/build/index.js');

const rawDbUrl = process.env.RESULTS_ANALYTICS_POSTGRES_URL;
if (rawDbUrl) {
  let parsed;
  try {
    parsed = new URL(rawDbUrl);
  } catch {
    parsed = null;
  }
  const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
  if (
    !parsed ||
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    !loopbackHosts.has(parsed.hostname) ||
    process.env.CF_DOCKER_CI_DISPOSABLE_POSTGRES !== '1'
  ) {
    throw new Error(
      'RESULTS_ANALYTICS_POSTGRES_URL must point to an explicitly marked loopback disposable PostgreSQL instance (CF_DOCKER_CI_DISPOSABLE_POSTGRES=1)'
    );
  }
}

const nestTokens = {
  '@contentfactory/nestjs-libraries/integrations/integration.manager': {
    IntegrationManager: class {},
  },
  '@contentfactory/nestjs-libraries/integrations/refresh.integration.service': {
    RefreshIntegrationService: class {},
  },
  'nestjs-temporal-core': {
    TemporalService: class {},
  },
  '@contentfactory/nestjs-libraries/redis/redis.service': {
    ioRedis: null,
  },
};

const { ProviderPostSyncAdapters, ProviderSyncAuthError } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/provider-post-sync.adapters.ts',
  nestTokens
);
const { AnalyticsResultsRepository } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/results.repository.ts',
  nestTokens
);
const { TrackedLinksRepository } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/tracked-links.repository.ts',
  nestTokens
);
const { ResultsSyncService } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/results-sync.service.ts',
  nestTokens
);
const { ResultsDashboardService } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/results-dashboard.service.ts',
  nestTokens
);
const { TrackedLinksService } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/tracked-links.service.ts',
  nestTokens
);
const { ShortLinkService } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/short-linking/short.link.service.ts',
  nestTokens
);

test('AnalyticsTrackedLink and AnalyticsTrackedLinkDailyClick Prisma definitions carry zero PII fields', () => {
  const fs = require('node:fs');
  const schemaText = fs.readFileSync(SCHEMA_PATH, 'utf8');
  for (const modelName of [
    'AnalyticsTrackedLink',
    'AnalyticsTrackedLinkDailyClick',
    'AnalyticsWorkspaceLinkSettings',
  ]) {
    const match = new RegExp(`^model ${modelName} \\{([\\s\\S]*?)^\\}`, 'm').exec(
      schemaText
    );
    expect(match).not.toBeNull();
    expect(match[1]).not.toMatch(
      /\b(ip|ipAddress|userAgent|cookie|fingerprint|visitorId|sessionId|refererIp)\b/i
    );
  }
});

const describePg = rawDbUrl ? describe : describe.skip;

describePg('PostgreSQL multi-tenant Results analytics, releases, evergreen actions, and link tracking', () => {
  let schemaName;
  let adminClient;
  let prisma;
  let resultsRepo;
  let linksRepo;
  let syncService;
  let dashboardService;
  let linksService;
  let shortLinkService;
  let prevJwtSecret;

  beforeAll(async () => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'disposable-results-postgres-jwt-secret-key-2026';

    schemaName = `results_mt_${randomUUID().replace(/-/g, '')}`;
    adminClient = new Client({ connectionString: rawDbUrl });
    await adminClient.connect();
    await adminClient.query(`CREATE SCHEMA "${schemaName}"`);

    const diff = spawnSync(
      process.execPath,
      [
        PRISMA_CLI,
        'migrate',
        'diff',
        '--from-empty',
        '--to-schema-datamodel',
        SCHEMA_PATH,
        '--script',
      ],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
    );
    if (diff.status !== 0) {
      throw new Error(`prisma migrate diff failed: ${diff.stderr}`);
    }

    await adminClient.query(`SET search_path TO "${schemaName}";\n${diff.stdout}`);

    const scopedUrl = new URL(rawDbUrl);
    scopedUrl.searchParams.set('schema', schemaName);
    prisma = new PrismaClient({
      datasources: { db: { url: scopedUrl.toString() } },
    });
    await prisma.$connect();

    const prismaRepo = { model: prisma };
    resultsRepo = new AnalyticsResultsRepository(prismaRepo);
    linksRepo = new TrackedLinksRepository(prismaRepo);
    syncService = new ResultsSyncService(
      resultsRepo,
      { getSocialIntegration: () => null },
      null,
      null
    );
    linksService = new TrackedLinksService(linksRepo);
    shortLinkService = new ShortLinkService(linksService);
    dashboardService = new ResultsDashboardService(resultsRepo, syncService);
  }, 90_000);

  afterAll(async () => {
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;

    if (prisma) {
      await prisma.$disconnect().catch(() => undefined);
    }
    if (adminClient) {
      await adminClient
        .query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
        .catch(() => undefined);
      await adminClient.end().catch(() => undefined);
    }
  });

  test('isolates snapshots, baselines, cross-platform releases, 1-click ContentPiece creation, disconnect scrubbing, and short/Kutt links across two organizations', async () => {
    const now = new Date('2026-09-27T12:00:00.000Z');

    // Create two independent SaaS organizations and users
    const [orgA, orgB] = await Promise.all([
      prisma.organization.create({ data: { name: 'Tenant Alpha' } }),
      prisma.organization.create({ data: { name: 'Tenant Beta' } }),
    ]);
    const [userA, userB] = await Promise.all([
      prisma.user.create({
        data: {
          email: `alpha-${randomUUID()}@example.test`,
          activated: true,
          providerName: 'LOCAL',
          timezone: 180,
        },
      }),
      prisma.user.create({
        data: {
          email: `beta-${randomUUID()}@example.test`,
          activated: true,
          providerName: 'LOCAL',
          timezone: 180,
        },
      }),
    ]);

    // Channels for Org A (Instagram + Private Telegram) and Org B (Instagram)
    const [igA, tgPrivA, igB] = await Promise.all([
      prisma.integration.create({
        data: {
          organizationId: orgA.id,
          internalId: 'ig-acc-a',
          name: 'Alpha Instagram',
          providerIdentifier: 'instagram',
          type: 'social',
          token: 'tok-ig-a',
        },
      }),
      prisma.integration.create({
        data: {
          organizationId: orgA.id,
          internalId: '-100777666555',
          name: 'Alpha Private Telegram',
          providerIdentifier: 'telegram',
          type: 'social',
          token: '-100777666555',
        },
      }),
      prisma.integration.create({
        data: {
          organizationId: orgB.id,
          internalId: 'ig-acc-b',
          name: 'Beta Confidential Instagram',
          providerIdentifier: 'instagram',
          type: 'social',
          token: 'tok-ig-b',
        },
      }),
    ]);

    // Seed TelegramPostMetric for private Telegram message 301
    await prisma.telegramPostMetric.create({
      data: {
        channelChatId: '-100777666555',
        channelMessageId: '301',
        reactionCount: 96,
        commentCount: 18,
      },
    });

    // Seed custom workspace tag + native published posts in Org A bound by releaseKey
    const tagCase = await prisma.tags.create({
      data: { name: 'saas-benchmark', color: '#D96B43', orgId: orgA.id },
    });
    const nativeIgPostA = await prisma.post.create({
      data: {
        organizationId: orgA.id,
        integrationId: igA.id,
        state: 'PUBLISHED',
        publishDate: new Date('2026-09-25T10:00:00.000Z'),
        releaseId: 'ig-native-901',
        releaseURL: 'https://instagram.com/p/901',
        content: 'Cross-platform launch benchmark for SaaS teams',
        group: 'grp-launch-a',
        settings: JSON.stringify({
          _cfMcpMeta: { format: 'reel', releaseKey: 'q4-flagship-ep1' },
        }),
        tags: { create: [{ tagId: tagCase.id }] },
      },
    });
    const nativeTgPostA = await prisma.post.create({
      data: {
        organizationId: orgA.id,
        integrationId: tgPrivA.id,
        state: 'PUBLISHED',
        publishDate: new Date('2026-09-25T10:30:00.000Z'),
        releaseId: '301',
        content: 'Cross-platform launch benchmark (Telegram)',
        group: 'grp-tg-a',
        settings: JSON.stringify({
          _cfMcpMeta: { format: 'rich', releaseKey: 'q4-flagship-ep1' },
        }),
      },
    });

    // Bind both via MCP releaseKey hook
    const bind1 = await syncService.bindPublishedPostRelease({
      organizationId: orgA.id,
      postId: nativeIgPostA.id,
      integrationId: igA.id,
      platform: 'instagram',
      format: 'reel',
      releaseKey: 'q4-flagship-ep1',
      now,
    });
    const bind2 = await syncService.bindPublishedPostRelease({
      organizationId: orgA.id,
      postId: nativeTgPostA.id,
      integrationId: tgPrivA.id,
      platform: 'telegram',
      format: 'rich',
      releaseKey: 'q4-flagship-ep1',
      now,
    });
    expect(bind1.releaseGroupId).toBeTruthy();
    expect(bind2.releaseGroupId).toBe(bind1.releaseGroupId);

    // Inject scripted social HTTP fetch into syncService for external post import & snapshots
    let currentIgHitViews = 42000;
    syncService.setAdaptersForTest(
      new ProviderPostSyncAdapters({
        telegramMetrics: {
          findByChannelChatId: async (channelChatId, messageIds) =>
            prisma.telegramPostMetric.findMany({
              where: {
                channelChatId,
                ...(messageIds?.length
                  ? { channelMessageId: { in: [...messageIds] } }
                  : {}),
              },
              select: {
                channelMessageId: true,
                reactionCount: true,
                commentCount: true,
              },
            }),
        },
        fetchFn: async (rawUrl) => {
      const u = String(rawUrl);
      if (u.includes('/ig-acc-a/media')) {
        return new Response(
          JSON.stringify({
            data: [
              // Native post already on IG
              {
                id: 'ig-native-901',
                caption: 'Cross-platform launch benchmark for SaaS teams',
                media_type: 'VIDEO',
                media_product_type: 'REELS',
                permalink: 'https://instagram.com/p/901',
                timestamp: '2026-09-25T10:00:00.000Z',
                like_count: 1900,
                comments_count: 140,
              },
              // 72-day-old Evergreen hit (3.2x median)
              {
                id: 'ig-ext-evergreen',
                caption: '72-day-old evergreen architecture playbook',
                media_type: 'VIDEO',
                media_product_type: 'REELS',
                permalink: 'https://instagram.com/p/evergreen',
                timestamp: '2026-07-17T10:00:00.000Z',
                like_count: 1100,
                comments_count: 85,
              },
              // 4 normal baseline posts (~8,000 views)
              ...[1, 2, 3, 4].map((idx) => ({
                id: `ig-ext-norm-${idx}`,
                caption: `Regular editorial reel ${idx}`,
                media_type: 'VIDEO',
                media_product_type: 'REELS',
                permalink: `https://instagram.com/p/norm${idx}`,
                timestamp: `2026-09-1${idx}T10:00:00.000Z`,
                like_count: 220,
                comments_count: 15,
              })),
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('/ig-acc-b/media')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'ig-beta-secret-1',
                caption: 'CONFIDENTIAL TENANT BETA LAUNCH',
                media_type: 'VIDEO',
                media_product_type: 'REELS',
                permalink: 'https://instagram.com/p/beta1',
                timestamp: '2026-09-24T10:00:00.000Z',
                like_count: 9999,
                comments_count: 888,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('/ig-native-901/insights')) {
        return new Response(
          JSON.stringify({
            data: [
              { name: 'views', values: [{ value: currentIgHitViews }] },
              { name: 'reach', values: [{ value: 33000 }] },
              { name: 'saved', values: [{ value: 840 }] },
              { name: 'shares', values: [{ value: 510 }] },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('/ig-ext-evergreen/insights')) {
        return new Response(
          JSON.stringify({
            data: [
              { name: 'views', values: [{ value: 26000 }] },
              { name: 'reach', values: [{ value: 21000 }] },
              { name: 'saved', values: [{ value: 620 }] },
              { name: 'shares', values: [{ value: 290 }] },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('/ig-beta-secret-1/insights')) {
        return new Response(
          JSON.stringify({
            data: [{ name: 'views', values: [{ value: 777000 }] }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('/insights')) {
        return new Response(
          JSON.stringify({
            data: [
              { name: 'views', values: [{ value: 8000 }] },
              { name: 'reach', values: [{ value: 6500 }] },
              { name: 'saved', values: [{ value: 80 }] },
              { name: 'shares', values: [{ value: 30 }] },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
          return new Response('', { status: 302 });
        },
      })
    );

    const syncAt28h = new Date('2026-09-26T14:00:00.000Z');
    const syncAt34h = new Date('2026-09-26T20:00:00.000Z');

    // Sync channels for both tenants at T = +28h after 2026-09-25T10:00Z (captures 24h + latest)
    await syncService.syncChannel(orgA.id, igA.id, {
      now: syncAt28h,
      forceImport: true,
    });
    await syncService.syncChannel(orgA.id, tgPrivA.id, {
      now: syncAt28h,
      forceImport: true,
    });
    await syncService.syncChannel(orgB.id, igB.id, {
      now: syncAt28h,
      forceImport: true,
    });

    // Re-sync Org A Instagram 6 hours later (T = +34h) with higher views (48,000): 24h milestone MUST remain 42,000 while latest updates to 48,000!
    currentIgHitViews = 48000;
    await syncService.syncChannel(orgA.id, igA.id, {
      now: syncAt34h,
    });

    const trackedIgHit = await prisma.analyticsTrackedPost.findFirst({
      where: { organizationId: orgA.id, externalPostId: 'ig-native-901' },
      include: { snapshots: true },
    });
    const snap24h = trackedIgHit.snapshots.find((s) => s.ageBucket === '24h');
    const snapLatest = trackedIgHit.snapshots.find((s) => s.ageBucket === 'latest');
    expect(snap24h.views).toBe(42000);
    expect(snapLatest.views).toBe(48000);

    // Private Telegram post in PostgreSQL MUST keep views === null (never 0!) while recording reactions=96, comments=18
    const trackedTgPriv = await prisma.analyticsTrackedPost.findFirst({
      where: { organizationId: orgA.id, integrationId: tgPrivA.id, externalPostId: '301' },
      include: { snapshots: true },
    });
    const tgLatest = trackedTgPriv.snapshots.find((s) => s.ageBucket === 'latest');
    expect(tgLatest.views).toBeNull();
    expect(tgLatest.reactions).toBe(96);
    expect(tgLatest.comments).toBe(18);

    // First-party zero-PII short/UTM link creation & redirect click aggregation
    const linkA = await linksService.createTrackedLink(orgA.id, {
      targetUrl: 'https://product.alpha.example/docs',
      postId: nativeIgPostA.id,
      trackedPostId: trackedIgHit.id,
      releaseGroupId: bind1.releaseGroupId,
      utmSource: 'instagram',
      utmMedium: 'social',
      utmCampaign: 'q4_launch',
    });
    expect(linkA.targetUrl).toContain('utm_source=instagram');
    expect(linkA.targetUrl).toContain('utm_campaign=q4_launch');

    const redirect1 = await linksService.resolveAndRecordRedirect(
      linkA.code,
      now
    );
    const redirect2 = await linksService.resolveAndRecordRedirect(
      linkA.code,
      now
    );
    expect(redirect1.targetUrl).toBe(linkA.targetUrl);
    expect(redirect2.targetUrl).toBe(linkA.targetUrl);

    // Verify PostgreSQL information_schema has ZERO PII columns on link click tables
    const clickColumns = await adminClient.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'AnalyticsTrackedLinkDailyClick'`,
      [schemaName]
    );
    const colNames = clickColumns.rows.map((r) => r.column_name.toLowerCase());
    for (const pii of ['ip', 'ipaddress', 'useragent', 'cookie', 'visitorid']) {
      expect(colNames).not.toContain(pii);
    }

    // Verify multi-tenant Kutt settings & external link stats isolation
    linksService.setFetchForTest(async (url, init) => {
      if (String(url).endsWith('/links') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'kutt-uuid-alpha-1',
            link: 'https://go.alpha.example/q4',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      }
      if (String(url).includes('/links/kutt-uuid-alpha-1/stats')) {
        return new Response(JSON.stringify({ total: 135 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected Kutt call: ${url}`);
    });
    await linksService.updateWorkspaceLinkSettings(orgA.id, {
      provider: 'KUTT',
      kuttEndpoint: 'https://go.alpha.example/api/v2',
      kuttDomain: 'go.alpha.example',
      kuttApiKey: 'secret-alpha-kutt-api-key',
    });
    const kuttLinkA = await linksService.createTrackedLink(orgA.id, {
      targetUrl: 'https://product.alpha.example/pricing',
    });
    expect(kuttLinkA.shortUrl).toBe('https://go.alpha.example/q4');

    const orgALinks = await linksService.getOrganizationLinksStatistics(orgA.id);
    const orgBLinks = await linksService.getOrganizationLinksStatistics(orgB.id);
    expect(orgALinks.find((l) => l.short === 'https://go.alpha.example/q4').clicks).toBe(
      '135'
    );
    expect(orgBLinks).toEqual([]);
    expect((await linksService.getWorkspaceLinkSettings(orgB.id)).hasKuttApiKey).toBe(
      false
    );

    // Dashboard queries for Org A: verify zero leakage of Org B's 777,000 views, viral verdict on 48k vs 8k median (6.0x), and grouped Release
    const overviewA = await dashboardService.getOverview(orgA.id, { days: 30 }, now);
    expect(overviewA.totals.viewsOrReach).toBe(48000 + 4 * 8000); // 80,000 (Org B's 777,000 completely excluded)
    expect(overviewA.totals.linkClicks).toBeGreaterThanOrEqual(2);

    const postsA = await dashboardService.getPosts(orgA.id, { days: 30 }, now);
    expect(
      postsA.posts.some((p) => p.externalPostId === 'ig-beta-secret-1')
    ).toBe(false);
    const hitRow = postsA.posts.find((p) => p.externalPostId === 'ig-native-901');
    expect(hitRow.verdict).toBe('viral');
    expect(hitRow.ratioToMedian).toBe(6);
    expect(hitRow.trajectory.h24).toBe(42000);
    expect(hitRow.trajectory.latest).toBe(48000);
    expect(hitRow.linkClicks).toBe(2);

    const privTgRow = postsA.posts.find((p) => p.integrationId === tgPrivA.id);
    expect(privTgRow.metrics.views).toBeNull();
    expect(privTgRow.primaryMetricKind).toBe('interactions');

    const releasesA = await dashboardService.getReleases(orgA.id, { days: 30 }, now);
    expect(releasesA.releases).toHaveLength(1);
    expect(releasesA.releases[0].platforms.sort()).toEqual(['instagram', 'telegram']);
    expect(releasesA.releases[0].totalViewsOrReach).toBe(48000);

    // Cross-tenant release merge MUST be refused!
    const orgBTracked = await prisma.analyticsTrackedPost.findFirst({
      where: { organizationId: orgB.id },
    });
    await expect(
      dashboardService.mergePostsIntoRelease(orgA.id, {
        trackedPostIds: [trackedIgHit.id, orgBTracked.id],
      })
    ).rejects.toThrow();

    // Evergreen 60–90d queue + 1-click createPieceFromResult
    const insightsBefore = await dashboardService.getInsights(
      orgA.id,
      {
        days: 30,
        minAgeDays: 60,
        maxAgeDays: 90,
      },
      now
    );
    expect(insightsBefore.tags.map((t) => t.tag)).toContain('saas-benchmark');
    expect(
      insightsBefore.evergreen.provenHits.map((c) => c.post.externalPostId)
    ).toContain('ig-ext-evergreen');

    const evergreenPost = insightsBefore.evergreen.provenHits.find(
      (c) => c.post.externalPostId === 'ig-ext-evergreen'
    ).post;
    const createdPiece = await dashboardService.createPieceFromResult(
      orgA.id,
      userA.id,
      { trackedPostId: evergreenPost.id, language: 'ru' }
    );
    expect(createdPiece.pieceId).toBeTruthy();
    expect(createdPiece.path).toBe(`/content/pieces/${createdPiece.pieceId}`);

    const storedPiece = await prisma.contentPiece.findFirst({
      where: { id: createdPiece.pieceId, organizationId: orgA.id },
    });
    expect(storedPiece.kind).toBe('CORE');

    // Channel disconnect hides external posts; channel purge removes external tracked rows
    await syncService.scrubDisconnectedChannel(orgA.id, igA.id, 'hide');
    const afterHide = await dashboardService.getPosts(orgA.id, { days: 90 }, now);
    expect(
      afterHide.posts.some((p) => p.integrationId === igA.id && p.source === 'EXTERNAL')
    ).toBe(false);

    await syncService.scrubDisconnectedChannel(orgA.id, igA.id, 'purge');
    const remainingExternal = await prisma.analyticsTrackedPost.count({
      where: { organizationId: orgA.id, integrationId: igA.id, source: 'EXTERNAL' },
    });
    expect(remainingExternal).toBe(0);
  }, 60_000);

  test('composer auto-shortened links bind to post & release, explicit BUILTIN overrides KUTT_API_KEY, OAuth 401 retries with accessToken, and DRAFT/QUEUE posts stay unindexed until PUBLISHED', async () => {
    const now = new Date('2026-10-05T12:00:00.000Z');
    const org = await prisma.organization.create({
      data: { name: 'Tenant Composer & Sync Guards' },
    });
    const ytChannel = await prisma.integration.create({
      data: {
        organizationId: org.id,
        internalId: 'yt-chan-guard-1',
        name: 'Guard YouTube',
        providerIdentifier: 'youtube',
        token: 'expired-yt-token',
        refreshToken: 'valid-yt-refresh-token',
        type: 'social',
      },
    });

    // 1. Explicit workspace BUILTIN preference overrides global process.env.KUTT_API_KEY
    const prevKuttKey = process.env.KUTT_API_KEY;
    process.env.KUTT_API_KEY = 'instance-wide-kutt-key';
    try {
      await linksService.updateWorkspaceLinkSettings(org.id, {
        provider: 'BUILTIN',
      });
      const settings = await linksService.getWorkspaceLinkSettings(org.id);
      expect(settings.provider).toBe('BUILTIN');

      // Composer auto-shorten (`convertTextToShortLinks` + `bindTrackedLinksInPostTexts`)
      const converted = await shortLinkService.convertTextToShortLinks(
        org.id,
        ['Смотрите демо релиза: https://product.example/demo?utm_source=youtube'],
        { integrationId: ytChannel.id }
      );
      expect(converted[0]).toContain('/r/');

      // 2. DRAFT post with releaseKey is NOT prematurely indexed into AnalyticsTrackedPost
      const draftPost = await prisma.post.create({
        data: {
          organizationId: org.id,
          integrationId: ytChannel.id,
          group: 'grp-guard-1',
          state: 'DRAFT',
          publishDate: new Date('2026-10-04T10:00:00.000Z'),
          content: converted[0],
          image: JSON.stringify([{ path: '/uploads/short-demo.mp4' }]),
          settings: JSON.stringify({
            __type: 'youtube',
            _cfMcpMeta: { format: 'short', releaseKey: 'oct-launch-v2' },
          }),
        },
      });

      await shortLinkService.bindTrackedLinksInPostTexts(org.id, {
        postId: draftPost.id,
        integrationId: ytChannel.id,
        texts: converted,
      });

      const bindDraft = await syncService.bindPublishedPostRelease({
        organizationId: org.id,
        postId: draftPost.id,
        integrationId: ytChannel.id,
        platform: 'youtube',
        format: 'short',
        releaseKey: 'oct-launch-v2',
      });
      expect(bindDraft.releaseGroupId).toBeTruthy();

      const trackedWhileDraft = await prisma.analyticsTrackedPost.count({
        where: { organizationId: org.id, postId: draftPost.id },
      });
      expect(trackedWhileDraft).toBe(0);

      // Now publish the post (first before provider releaseId arrives -> native:<id>, then with real releaseId)
      await prisma.post.update({
        where: { id: draftPost.id },
        data: { state: 'PUBLISHED' },
      });

      // Open dashboard BEFORE background sync: format must be inferred as 'short_video' (not 'post'!)
      const preSyncPosts = await dashboardService.getPosts(org.id, { days: 30 }, now);
      expect(preSyncPosts.posts).toHaveLength(1);
      expect(preSyncPosts.posts[0].format).toBe('short_video');

      // Record a click on the composer-shortened link and verify attribution to the post & release!
      const codeMatch = /\/r\/([A-Za-z0-9_-]+)/.exec(converted[0]);
      expect(codeMatch).not.toBeNull();
      const redir = await linksService.resolveAndRecordRedirect(codeMatch[1], now);
      expect(redir.targetUrl).toBe('https://product.example/demo?utm_source=youtube');

      // Transition the post to its real YouTube releaseId and test OAuth 401 retry using `{ accessToken }`!
      await prisma.post.update({
        where: { id: draftPost.id },
        data: {
          releaseId: 'yt-vid-real-777',
          releaseURL: 'https://www.youtube.com/shorts/yt-vid-real-777',
        },
      });

      let refreshCalls = 0;
      const syncWithRefresh = new ResultsSyncService(
        resultsRepo,
        { getSocialIntegration: () => null },
        {
          refresh: async () => {
            refreshCalls += 1;
            return {
              accessToken: 'fresh-yt-access-token',
              refreshToken: 'valid-yt-refresh-token',
              expiresIn: 3600,
            };
          },
        },
        null
      );
      syncWithRefresh.setAdaptersForTest(
        new ProviderPostSyncAdapters({
          youtubeSdk: {
            async listChannelUploads({ accessToken }) {
              if (accessToken !== 'fresh-yt-access-token') {
                throw new ProviderSyncAuthError('youtube');
              }
              return [];
            },
            async getVideosDetails({ accessToken }) {
              if (accessToken !== 'fresh-yt-access-token') {
                throw new ProviderSyncAuthError('youtube');
              }
              return new Map([
                [
                  'yt-vid-real-777',
                  {
                    title: 'October Launch Short',
                    description: 'Short demo',
                    publishedAt: new Date('2026-10-04T10:00:00.000Z'),
                    durationSeconds: 42,
                    views: 19500,
                    likes: 910,
                    comments: 64,
                  },
                ],
              ]);
            },
          },
        })
      );

      const syncRes = await syncWithRefresh.syncChannel(org.id, ytChannel.id, {
        now,
      });
      expect(syncRes.status).toBe('ok');
      expect(refreshCalls).toBe(1);

      const updatedChannel = await prisma.integration.findUnique({
        where: { id: ytChannel.id },
      });
      expect(updatedChannel.refreshNeeded).toBe(false);

      // Verify zero duplicate native:<id> rows and full click attribution on both post & release!
      const allOrgTracked = await prisma.analyticsTrackedPost.findMany({
        where: { organizationId: org.id },
      });
      expect(allOrgTracked).toHaveLength(1);
      expect(allOrgTracked[0].externalPostId).toBe('yt-vid-real-777');
      expect(allOrgTracked[0].format).toBe('short_video');

      const postEval = await dashboardService.getPosts(org.id, { days: 30 }, now);
      expect(postEval.posts[0].linkClicks).toBe(1);
      expect(postEval.posts[0].metrics.views).toBe(19500);

      const relEval = await dashboardService.getReleases(org.id, { days: 30 }, now);
      expect(relEval.releases).toHaveLength(1);
      expect(relEval.releases[0].totalLinkClicks).toBe(1);

      // Verify purging an EXTERNAL post with an attached AnalyticsTrackedLink succeeds without PostgreSQL 23502 NOT NULL errors!
      const extTracked = await prisma.analyticsTrackedPost.create({
        data: {
          organizationId: org.id,
          integrationId: ytChannel.id,
          externalPostId: 'yt-ext-to-purge-999',
          platform: 'youtube',
          format: 'long_video',
          source: 'EXTERNAL',
          title: 'External YouTube Video With Link',
          publishedAt: new Date('2026-10-02T10:00:00.000Z'),
        },
      });
      const extLink = await linksService.createTrackedLink(org.id, {
        targetUrl: 'https://product.example/ext-video',
        trackedPostId: extTracked.id,
        integrationId: ytChannel.id,
      });
      expect(extLink.trackedPostId).toBe(extTracked.id);

      // Hide mode (temporary disconnect) hides EXTERNAL posts while keeping NATIVE posts ACTIVE
      await resultsRepo.scrubChannelAnalytics(org.id, ytChannel.id, 'hide');
      const nativeAfterHide = await prisma.analyticsTrackedPost.findFirst({
        where: { organizationId: org.id, postId: draftPost.id },
      });
      const extAfterHide = await prisma.analyticsTrackedPost.findUnique({
        where: {
          organizationId_id: { organizationId: org.id, id: extTracked.id },
        },
      });
      expect(nativeAfterHide.visibilityState).toBe('ACTIVE');
      expect(extAfterHide.visibilityState).toBe('HIDDEN_DISCONNECTED');

      // Purge mode (channel delete) deletes EXTERNAL posts and nulls trackedPostId on AnalyticsTrackedLink while keeping organizationId NOT NULL!
      await resultsRepo.scrubChannelAnalytics(org.id, ytChannel.id, 'purge');
      const survivingLink = await prisma.analyticsTrackedLink.findUnique({
        where: {
          organizationId_id: { organizationId: org.id, id: extLink.id },
        },
      });
      expect(survivingLink).not.toBeNull();
      expect(survivingLink.organizationId).toBe(org.id);
      expect(survivingLink.trackedPostId).toBeNull();
    } finally {
      if (prevKuttKey === undefined) delete process.env.KUTT_API_KEY;
      else process.env.KUTT_API_KEY = prevKuttKey;
    }
  }, 60_000);
});
