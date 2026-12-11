'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const ROOT = path.resolve(__dirname, '..');

const stats = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/results-statistics.ts'
);
const {
  TelegramPublicReader,
  normalizeTelegramPublicUsername,
  parseTelegramCompactCounter,
  parseTelegramChannelPreviewHtml,
  parseTelegramEmbedPostHtml,
} = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/telegram-public-reader.ts'
);
const {
  ProviderPostSyncAdapters,
  ProviderSyncAuthError,
  ProviderSyncRateLimitError,
} = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/analytics-results/provider-post-sync.adapters.ts'
);
const { Kutt } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/short-linking/providers/kutt.ts'
);
const { validateProductEventProperties } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/dtos/product-events/product-event.dto.ts'
);

const emptyMetrics = (overrides = {}) => ({
  views: null,
  reach: null,
  likes: null,
  comments: null,
  shares: null,
  saves: null,
  reactions: null,
  clicks: null,
  watchTimeSeconds: null,
  avgViewDurationSeconds: null,
  avgViewPercentage: null,
  subscribersGained: null,
  ...overrides,
});

function createMemoryRedis() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async set(key, value, ...rest) {
      const hasNx = rest.includes('NX');
      if (hasNx && store.has(key)) return null;
      store.set(key, String(value));
      return 'OK';
    },
  };
}

describe('T1: snapshot milestone buckets and additive Prisma schema guard', () => {
  const publishedAt = new Date('2026-09-01T10:00:00.000Z');

  test('writes immutable 24h/72h/7d/30d milestone buckets once and always updates latest', () => {
    expect(
      stats.resolveAgeBucketsToWrite(
        publishedAt,
        new Date('2026-09-01T16:00:00.000Z'),
        new Set()
      )
    ).toEqual(['latest']);

    expect(
      stats.resolveAgeBucketsToWrite(
        publishedAt,
        new Date('2026-09-02T11:00:00.000Z'),
        new Set()
      )
    ).toEqual(['latest', '24h']);

    // Already captured 24h milestone is never overwritten at 75h.
    expect(
      stats.resolveAgeBucketsToWrite(
        publishedAt,
        new Date('2026-09-04T13:00:00.000Z'),
        new Set(['24h', 'latest'])
      )
    ).toEqual(['latest', '72h']);

    expect(
      stats.resolveAgeBucketsToWrite(
        publishedAt,
        new Date('2026-10-03T10:00:00.000Z'),
        new Set(['24h', '72h', '7d'])
      )
    ).toEqual(['latest', '30d']);
  });

  test('additive Analytics* Prisma tables pass validate-prisma-migration-sql.cjs with zero destructive DDL', () => {
    const schemaPath = path.join(
      ROOT,
      'libraries/nestjs-libraries/src/database/prisma/schema.prisma'
    );
    const guardScript = path.join(
      ROOT,
      'scripts/operations/validate-prisma-migration-sql.cjs'
    );
    const prismaCli = require.resolve('prisma/build/index.js');
    const currentSchema = fs.readFileSync(schemaPath, 'utf8');

    const addedModels = [
      'AnalyticsReleaseGroup',
      'AnalyticsTrackedPost',
      'AnalyticsPostMetricSnapshot',
      'AnalyticsTrackedLink',
      'AnalyticsTrackedLinkDailyClick',
      'AnalyticsWorkspaceLinkSettings',
    ];

    let baselineSchema = currentSchema;
    for (const model of addedModels) {
      const block = new RegExp(`^model ${model} \\{[\\s\\S]*?^\\}\\r?\\n?`, 'm');
      expect(block.test(baselineSchema)).toBe(true);
      baselineSchema = baselineSchema.replace(block, '');
      baselineSchema = baselineSchema.replace(
        new RegExp(`^\\s*\\w+\\s+${model}(?:\\[\\]|\\?)\\s*\\r?$\\n?`, 'gm'),
        ''
      );
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-results-schema-guard-'));
    try {
      const baseFile = path.join(tmpDir, 'base.prisma');
      const diffFile = path.join(tmpDir, 'diff.sql');
      fs.writeFileSync(baseFile, baselineSchema, 'utf8');

      const diffRes = spawnSync(
        process.execPath,
        [
          prismaCli,
          'migrate',
          'diff',
          '--from-schema-datamodel',
          baseFile,
          '--to-schema-datamodel',
          schemaPath,
          '--script',
          '--exit-code',
        ],
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
      );
      expect(diffRes.status).toBe(2);
      expect(diffRes.stdout).not.toMatch(/\bDROP\b/i);
      fs.writeFileSync(diffFile, diffRes.stdout, 'utf8');

      const guardArgs = [
        guardScript,
        '--diff',
        diffFile,
        '--selected',
        diffFile,
        ...addedModels.flatMap((table) => ['--allow-table', table]),
      ];
      const guardRes = spawnSync(process.execPath, guardArgs, {
        cwd: ROOT,
        encoding: 'utf8',
      });
      expect(guardRes.status).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Temporal ADR-0003: existing integrationAnalyticsSnapshotWorkflowV1 stays intact and new workflows use main queue', () => {
    const legacyWorkflow = fs.readFileSync(
      path.join(
        ROOT,
        'apps/orchestrator/src/workflows/integration.analytics.snapshot.workflow.v1.ts'
      ),
      'utf8'
    );
    expect(legacyWorkflow).toContain('integrationAnalyticsSnapshotWorkflowV1');

    const workflowIndex = fs.readFileSync(
      path.join(ROOT, 'apps/orchestrator/src/workflows/index.ts'),
      'utf8'
    );
    expect(workflowIndex).toContain('post.metrics.sync.workflow.v1');

    const scheduleRegister = fs.readFileSync(
      path.join(
        ROOT,
        'libraries/nestjs-libraries/src/temporal/post.metrics.schedule.register.v1.ts'
      ),
      'utf8'
    );
    expect(scheduleRegister).toContain("taskQueue: 'main'");
    expect(scheduleRegister).toContain('postMetricsScheduledSyncWorkflowV1');
  });
});

describe('T1: parse5 public Telegram reader and ADR-0009 safety guards', () => {
  test('validates public @username strictly and parses compact K/M view counts without turning missing views into 0', () => {
    expect(normalizeTelegramPublicUsername('editorial_news')).toBe('editorial_news');
    expect(normalizeTelegramPublicUsername('@editorial_news')).toBe('editorial_news');
    expect(normalizeTelegramPublicUsername('-100192837465')).toBeNull();
    expect(normalizeTelegramPublicUsername('bad/path')).toBeNull();
    expect(normalizeTelegramPublicUsername('abc')).toBeNull();
    expect(normalizeTelegramPublicUsername('undefined')).toBeNull();

    expect(parseTelegramCompactCounter('14.2K')).toBe(14200);
    expect(parseTelegramCompactCounter('1.5M')).toBe(1500000);
    expect(parseTelegramCompactCounter('842')).toBe(842);
    expect(parseTelegramCompactCounter('')).toBeNull();
    expect(parseTelegramCompactCounter('—')).toBeNull();
  });

  test('parses t.me/s/<username> and ?embed=1 HTML via parse5 AST and keeps views === null when absent', () => {
    const html = `
      <!doctype html>
      <html><body>
        <div class="tgme_widget_message" data-post="editorial_news/101">
          <div class="tgme_widget_message_text">Первый заголовок выпуска\nПодробности запуска SaaS-аналитики.</div>
          <span class="tgme_widget_message_views">14.2K</span>
          <a class="tgme_widget_message_date" href="https://t.me/editorial_news/101">
            <time datetime="2026-09-10T09:30:00+00:00">09:30</time>
          </a>
        </div>
        <div class="tgme_widget_message" data-post="editorial_news/102">
          <div class="tgme_widget_message_text">Пост без счётчика просмотров</div>
          <time datetime="2026-09-11T09:30:00+00:00">09:30</time>
        </div>
      </body></html>
    `;
    const posts = parseTelegramChannelPreviewHtml(html, 'editorial_news');
    expect(posts).toHaveLength(2);
    // Sorted newest messageId first: 102 then 101
    const post101 = posts.find((p) => p.externalPostId === '101');
    const post102 = posts.find((p) => p.externalPostId === '102');
    expect(post101).toMatchObject({
      externalPostId: '101',
      views: 14200,
      externalUrl: 'https://t.me/editorial_news/101',
    });
    expect(post102.views).toBeNull();

    const embedHtml = `<div class="tgme_widget_message"><div class="tgme_widget_message_text">Embed body</div><span class="tgme_widget_message_views">2.5K</span><time datetime="2026-09-12T12:00:00Z"></time></div>`;
    expect(parseTelegramEmbedPostHtml(embedHtml)).toEqual({
      views: 2500,
      text: 'Embed body',
      publishedAt: new Date('2026-09-12T12:00:00.000Z'),
    });
  });

  test('enforces redirect refusal, 256 KiB cap, zero cookies, private-id refusal, and Redis 429 backoff', async () => {
    const redis = createMemoryRedis();
    const seenRequests = [];

    // 0. Private numeric chat ID never leaves the server
    const privateReader = new TelegramPublicReader({
      fetchFn: async () => {
        throw new Error('Should never fetch t.me for private numeric chat ID');
      },
    });
    expect(await privateReader.readRecentChannelPosts('-100192837465')).toEqual({
      isPublic: false,
      reason: 'private_channel',
      posts: [],
    });

    // 1. Redirect (302 -> non-public channel) returns redirected_or_private cleanly
    const redirectReader = new TelegramPublicReader({
      fetchFn: async (url, init) => {
        seenRequests.push({ url, init });
        return new Response('', { status: 302, headers: { location: 'https://t.me/' } });
      },
    });
    const redirRes = await redirectReader.readRecentChannelPosts('private_redirect_chan');
    expect(redirRes).toEqual({
      isPublic: true,
      reason: 'redirected_or_private',
      posts: [],
    });
    expect(seenRequests[0].init.redirect).toBe('manual');
    expect(seenRequests[0].init.credentials).toBe('omit');

    // 2. Oversized body (> 256 KiB) is aborted with response_too_large
    const hugeReader = new TelegramPublicReader({
      fetchFn: async () =>
        new Response('x'.repeat(300 * 1024), {
          status: 200,
          headers: { 'content-length': String(300 * 1024) },
        }),
    });
    const hugeRes = await hugeReader.readRecentChannelPosts('huge_channel_test');
    expect(hugeRes).toEqual({
      isPublic: true,
      reason: 'response_too_large',
      posts: [],
    });

    // 3. HTTP 429 sets Redis backoff and blocks subsequent fetches until expiry
    let hits = 0;
    const rateLimitedReader = new TelegramPublicReader({
      redis,
      fetchFn: async () => {
        hits += 1;
        return new Response('Too Many Requests', {
          status: 429,
          headers: { 'retry-after': '120' },
        });
      },
    });
    const first429 = await rateLimitedReader.readSinglePostViews('throttled_chan', '55');
    expect(first429).toEqual({
      isPublic: true,
      views: null,
      reason: 'http_429',
    });
    const secondBlocked = await rateLimitedReader.readSinglePostViews('throttled_chan', '56');
    expect(secondBlocked).toEqual({
      isPublic: true,
      views: null,
      reason: 'rate_limited',
    });
    expect(hits).toBe(1);

    // 4. Outbound connection documented per ADR-0009
    const outboundDoc = fs.readFileSync(
      path.join(ROOT, 'docs/operations/outbound-connections.md'),
      'utf8'
    );
    expect(outboundDoc).toContain('t.me/s/<username>');
    expect(outboundDoc).toContain('Kutt');
  });
});

describe('T1 & T6: social provider post import and metric sync adapters', () => {
  test('parses YouTube, TikTok, Telegram (private + public), VK (wall + clips), and LinkedIn (page + personal) with strict null != 0', async () => {
    const adapters = new ProviderPostSyncAdapters({
      telegramMetrics: {
        findByChannelChatId: async (chatId) =>
          chatId === '-100999888'
            ? [{ channelMessageId: '42', reactionCount: 85, commentCount: 19 }]
            : [],
      },
      youtubeSdk: {
        listChannelUploads: async () => [
          {
            videoId: 'yt-short-1',
            title: 'YouTube Short Launch',
            description: 'Fast vertical breakdown',
            publishedAt: new Date('2026-09-15T10:00:00.000Z'),
          },
        ],
        getVideosDetails: async () =>
          new Map([
            [
              'yt-short-1',
              {
                title: 'YouTube Short Launch',
                description: 'Fast vertical breakdown',
                publishedAt: new Date('2026-09-15T10:00:00.000Z'),
                durationSeconds: 48,
                views: 31500,
                likes: 1420,
                comments: 95,
              },
            ],
          ]),
        getPerVideoAnalytics: async () =>
          new Map([
            [
              'yt-short-1',
              {
                watchTimeSeconds: 890000,
                avgViewDurationSeconds: 34,
                avgViewPercentage: 70.8,
                subscribersGained: 112,
              },
            ],
          ]),
      },
      fetchFn: async (rawUrl) => {
        const urlStr = String(rawUrl);
        if (urlStr.includes('api.vk.ru/method/wall.get')) {
          return new Response(
            JSON.stringify({
              response: {
                items: [
                  {
                    id: 77,
                    owner_id: -12345,
                    date: 1757500000,
                    text: 'VK пост про релиз аналитики',
                    views: { count: 9400 },
                    likes: { count: 210 },
                    comments: { count: 34 },
                    reposts: { count: 18 },
                    attachments: [],
                  },
                  {
                    id: 88,
                    owner_id: -12345,
                    date: 1757600000,
                    text: 'VK Клип: индекс залётов',
                    views: { count: 18000 },
                    likes: { count: 640 },
                    comments: { count: 51 },
                    reposts: { count: 92 },
                    attachments: [
                      {
                        type: 'video',
                        video: {
                          type: 'short_video',
                          duration: 42,
                          views: 18500,
                        },
                      },
                    ],
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (
          urlStr.includes('api.linkedin.com/v2/ugcPosts') ||
          urlStr.includes('api.linkedin.com/rest/posts')
        ) {
          return new Response(
            JSON.stringify({
              elements: [
                {
                  id: 'urn:li:share:555',
                  commentary: 'LinkedIn B2B benchmark release\nFull multi-tenant isolation.',
                  publishedAt: 1757500000000,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (urlStr.includes('organizationalEntityShareStatistics')) {
          return new Response(
            JSON.stringify({
              elements: [
                {
                  share: 'urn:li:share:555',
                  totalShareStatistics: {
                    impressionCount: 6200,
                    uniqueImpressionsCount: 4900,
                    clickCount: 185,
                    likeCount: 94,
                    commentCount: 21,
                    shareCount: 16,
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (urlStr.includes('api.linkedin.com/v2/socialActions/')) {
          return new Response(
            JSON.stringify({
              likesSummary: { totalLikes: 47 },
              commentsSummary: { totalFirstLevelComments: 9 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (urlStr.includes('open.tiktokapis.com/v2/video/query/')) {
          return new Response(
            JSON.stringify({
              data: {
                videos: [
                  {
                    id: 'tt-1',
                    view_count: 51200,
                    like_count: 3400,
                    comment_count: 120,
                    share_count: 410,
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 200 });
      },
    });

    // 1. YouTube Short classification (<= 60s -> short_video) + retention metrics
    const ytPosts = await adapters.listRecentPosts({
      organizationId: 'org-1',
      integrationId: 'int-yt',
      platform: 'youtube',
      internalId: 'UC123',
      accessToken: 'yt-token',
    });
    expect(ytPosts).toHaveLength(1);
    expect(ytPosts[0].format).toBe('short_video');
    expect(ytPosts[0].metrics).toMatchObject({
      views: 31500,
      likes: 1420,
      comments: 95,
      avgViewDurationSeconds: 34,
      avgViewPercentage: 70.8,
      subscribersGained: 112,
      saves: null,
    });

    // 2. Private Telegram channel: views MUST remain null while reactions & comments load from TelegramPostMetric!
    const privateTgMetrics = await adapters.fetchPostMetricsBatch(
      {
        organizationId: 'org-1',
        integrationId: 'int-tg-priv',
        platform: 'telegram',
        internalId: '-100999888',
        accessToken: '-100999888',
      },
      ['42']
    );
    expect(privateTgMetrics.get('42')).toMatchObject({
      views: null,
      reach: null,
      reactions: 85,
      comments: 19,
    });

    // 3. VK imports wall post + short clip with distinct normalized formats and null saves/reach
    const vkImported = await adapters.listRecentPosts({
      organizationId: 'org-1',
      integrationId: 'int-vk',
      platform: 'vk',
      internalId: '-12345',
      accessToken: 'vk-token',
    });
    expect(vkImported).toHaveLength(2);
    const vkWall = vkImported.find((p) => p.format === 'post');
    const vkClip = vkImported.find((p) => p.format === 'short_video');
    expect(vkWall.metrics).toMatchObject({
      views: 9400,
      likes: 210,
      comments: 34,
      shares: 18,
      saves: null,
      reach: null,
    });
    expect(vkClip.metrics.views).toBe(18500);

    // 4. LinkedIn Organization Page + Personal Profile (personal profile keeps views: null)
    const liPagePosts = await adapters.listRecentPosts({
      organizationId: 'org-1',
      integrationId: 'int-li-page',
      platform: 'linkedin-page',
      internalId: '98765',
      accessToken: 'li-token',
    });
    expect(liPagePosts).toHaveLength(1);
    expect(liPagePosts[0].metrics).toMatchObject({
      views: 6200,
      reach: 4900,
      clicks: 185,
      likes: 94,
      comments: 21,
      shares: 16,
      saves: null,
    });

    const liPersonalMetrics = await adapters.fetchPostMetricsBatch(
      {
        organizationId: 'org-1',
        integrationId: 'int-li-personal',
        platform: 'linkedin',
        internalId: 'member-1',
        accessToken: 'li-token',
      },
      ['urn:li:share:999']
    );
    expect(liPersonalMetrics.get('urn:li:share:999')).toMatchObject({
      views: null,
      reach: null,
      likes: 47,
      comments: 9,
    });

    // 5. TikTok batch metrics keep saves === null and reach === null
    const ttMetrics = await adapters.fetchPostMetricsBatch(
      {
        organizationId: 'org-1',
        integrationId: 'int-tt',
        platform: 'tiktok',
        internalId: 'tt-user',
        accessToken: 'tt-token',
      },
      ['tt-1']
    );
    expect(ttMetrics.get('tt-1')).toMatchObject({
      views: 51200,
      likes: 3400,
      comments: 120,
      shares: 410,
      saves: null,
      reach: null,
    });

    expect(new ProviderSyncAuthError('youtube').code).toBe('PROVIDER_AUTH_EXPIRED');
    expect(new ProviderSyncRateLimitError('instagram', 90).retryAfterSeconds).toBe(90);
  });
});

describe('T2 & T4: simple-statistics baselines, YouTube policy fence, Releases, and 60–90d Evergreen queue', () => {
  const makePost = (overrides) => ({
    id: overrides.id,
    organizationId: 'org-1',
    integrationId: overrides.integrationId ?? 'ch-ig',
    channelName: overrides.channelName ?? 'Editorial IG',
    platform: overrides.platform ?? 'instagram',
    postId: overrides.postId ?? null,
    externalPostId: overrides.externalPostId ?? overrides.id,
    source: overrides.source ?? 'EXTERNAL',
    format: overrides.format ?? 'short_video',
    title: overrides.title ?? `Title ${overrides.id}`,
    excerpt: overrides.excerpt ?? 'Excerpt',
    externalUrl: null,
    publishedAt: overrides.publishedAt ?? new Date('2026-09-10T10:00:00.000Z'),
    tags: overrides.tags ?? [],
    contentPieceId: overrides.contentPieceId ?? null,
    releaseGroupId: overrides.releaseGroupId ?? null,
    releaseTitle: overrides.releaseTitle ?? null,
    lastRepublishedPieceId: overrides.lastRepublishedPieceId ?? null,
    lastRepublishedAt: overrides.lastRepublishedAt ?? null,
    linkClicks: overrides.linkClicks ?? 0,
    snapshotsByBucket: {
      latest: emptyMetrics(overrides.metrics),
      ...(overrides.snapshotsByBucket ?? {}),
    },
  });

  test('guards small samples (<5 posts) as collecting and scores >=5 posts accurately via simple-statistics median & IQR', () => {
    const smallSample = [1, 2, 3, 4].map((i) =>
      makePost({
        id: `small-${i}`,
        integrationId: 'ch-small',
        metrics: { views: i * 10000 },
      })
    );
    const smallEval = stats.evaluateOrganizationPosts(smallSample);
    expect(smallEval.posts.every((p) => p.verdict === 'collecting')).toBe(true);
    expect(smallEval.posts.every((p) => p.ratioToMedian === null)).toBe(true);

    // 6 comparable posts on ch-ig::short_video -> median of [2000, 9000, 10000, 10000, 22000, 55000] = 10000
    const readyPosts = [
      makePost({ id: 'p-below', metrics: { views: 2000, likes: 40, saves: 10, shares: 5 } }),
      makePost({ id: 'p-norm-1', metrics: { views: 9000, likes: 300, saves: 90, shares: 30 } }),
      makePost({ id: 'p-norm-2', metrics: { views: 10000, likes: 350, saves: 100, shares: 40 } }),
      makePost({ id: 'p-norm-3', metrics: { views: 10000, likes: 360, saves: 110, shares: 45 } }),
      makePost({ id: 'p-above', metrics: { views: 22000, likes: 900, saves: 440, shares: 220 } }),
      makePost({ id: 'p-viral', metrics: { views: 55000, likes: 3000, saves: 1650, shares: 825 } }),
    ];

    const { posts: evaluated } = stats.evaluateOrganizationPosts(readyPosts);
    const byId = Object.fromEntries(evaluated.map((p) => [p.id, p]));

    expect(byId['p-below'].verdict).toBe('below_norm');
    expect(byId['p-norm-1'].verdict).toBe('norm');
    expect(byId['p-above'].verdict).toBe('above_norm');
    expect(byId['p-viral'].verdict).toBe('viral');
    expect(byId['p-viral'].baselineMedian).toBe(10000);
    expect(byId['p-viral'].saveRatePer1k).toBeCloseTo(30, 1);
    expect(byId['p-viral'].shareRatePer1k).toBeCloseTo(15, 1);
  });

  test('enforces YouTube API Services derived-metric policy fence unless an active amendment grant exists', () => {
    const ytPosts = [1, 2, 3, 4, 5, 6].map((i) =>
      makePost({
        id: `yt-${i}`,
        integrationId: 'ch-yt',
        platform: 'youtube',
        format: 'long_video',
        publishedAt: new Date(`2026-09-0${i}T10:00:00.000Z`),
        metrics: { views: i === 6 ? 80000 : 10000, likes: 500, comments: 40 },
      })
    );

    const fenced = stats.evaluateOrganizationPosts(ytPosts, {
      permittedYoutubeChannelIds: new Set(),
    });
    const fencedTop = fenced.posts.find((p) => p.id === 'yt-6');
    expect(fencedTop.metrics.views).toBe(80000);
    expect(fencedTop.verdict).toBe('policy_restricted');
    expect(fencedTop.ratioToMedian).toBeNull();

    const granted = stats.evaluateOrganizationPosts(ytPosts, {
      permittedYoutubeChannelIds: new Set(['ch-yt']),
    });
    const grantedTop = granted.posts.find((p) => p.id === 'yt-6');
    expect(grantedTop.verdict).toBe('viral');
    expect(grantedTop.ratioToMedian).toBe(8);
  });

  test('selects 60–90+ day Evergreen candidates in two buckets and excludes posts republished within 45 days', () => {
    const now = new Date('2026-10-01T10:00:00.000Z');
    const posts = [
      // 75 days old, 3.0x median -> Bucket A (provenHits)
      makePost({
        id: 'eg-hit',
        publishedAt: new Date('2026-07-18T10:00:00.000Z'),
        tags: ['architecture'],
        metrics: { views: 30000, likes: 1200, saves: 600, shares: 300 },
      }),
      // 70 days old, 0.7x median reach (< 1x), but top-25% SaveRate (50/1k) -> Bucket B (highEngagementLowReach)
      makePost({
        id: 'eg-hidden-gem',
        publishedAt: new Date('2026-07-23T10:00:00.000Z'),
        tags: ['deep-dive'],
        metrics: { views: 7000, likes: 400, saves: 350, shares: 180 },
      }),
      // 72 days old, 4.0x median, BUT republished 10 days ago -> excluded by 45d cooldown!
      makePost({
        id: 'eg-recently-republished',
        publishedAt: new Date('2026-07-21T10:00:00.000Z'),
        lastRepublishedPieceId: 'piece-new',
        lastRepublishedAt: new Date('2026-09-21T10:00:00.000Z'),
        metrics: { views: 40000, likes: 1500, saves: 700, shares: 350 },
      }),
      // 4 recent norm posts to establish median = 10,000 and normal saveRate ~5/1k
      ...[1, 2, 3, 4].map((idx) =>
        makePost({
          id: `recent-norm-${idx}`,
          publishedAt: new Date(`2026-09-1${idx}T10:00:00.000Z`),
          tags: ['weekly'],
          metrics: { views: 10000, likes: 200, saves: 50, shares: 20 },
        })
      ),
    ];

    const { posts: evaluated, baselines } = stats.evaluateOrganizationPosts(posts);
    const evergreen = stats.selectEvergreenRepublishCandidates(evaluated, baselines, {
      now,
      minAgeDays: 60,
      maxAgeDays: 90,
    });

    expect(evergreen.provenHits.map((c) => c.post.id)).toEqual(['eg-hit']);
    expect(evergreen.provenHits[0].recommendation).toBe('repackage_format');

    expect(evergreen.highEngagementLowReach.map((c) => c.post.id)).toEqual([
      'eg-hidden-gem',
    ]);
    expect(evergreen.highEngagementLowReach[0].recommendation).toBe(
      'relaunch_new_hook'
    );

    const insights = stats.computeFormatsAndTagsInsights(evaluated);
    expect(insights.tags.map((t) => t.tag).sort()).toEqual([
      'architecture',
      'deep-dive',
      'weekly',
    ]);
  });

  test('aggregates cross-platform Releases and suggests ±72h similar posts across distinct channels', () => {
    const posts = [
      makePost({
        id: 'rel-ig',
        integrationId: 'ch-ig',
        platform: 'instagram',
        title: 'Multi-tenant analytics launch guide for SaaS teams',
        publishedAt: new Date('2026-09-20T10:00:00.000Z'),
        tags: ['saas', 'analytics'],
        metrics: { views: 15000, likes: 600 },
      }),
      makePost({
        id: 'rel-yt',
        integrationId: 'ch-yt',
        platform: 'youtube',
        title: 'Multi-tenant analytics launch guide for SaaS products',
        publishedAt: new Date('2026-09-21T08:00:00.000Z'),
        tags: ['saas', 'analytics'],
        metrics: { views: 8000, likes: 450 },
      }),
    ];
    const { posts: evaluated } = stats.evaluateOrganizationPosts(posts);
    const suggestions = stats.suggestReleaseMergeCandidates(evaluated);
    expect(suggestions).toHaveLength(1);
    expect([suggestions[0].anchorPostId, suggestions[0].candidatePostId].sort()).toEqual([
      'rel-ig',
      'rel-yt',
    ]);
  });
});

describe('T6: zero-PII link tracking guard and Kutt multi-tenant isolation', () => {
  test('ProductEvent and tracked link URL validators reject PII/unsafe URLs and accept clean UTM parameters', () => {
    const { validateSafeRedirectTargetUrl } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/analytics-results/tracked-links.service.ts'
    );
    expect(
      validateProductEventProperties({ linkCode: 'ab12cd34', clicks: 1 })
    ).toEqual({ valid: true });

    expect(
      validateProductEventProperties({ recipient: 'user@example.com' }).valid
    ).toBe(false);
    expect(
      validateProductEventProperties({ recipient: 'иван@почта.рф' }).valid
    ).toBe(false);

    expect(
      validateSafeRedirectTargetUrl(
        'https://brand.example/launch?utm_source=telegram&utm_campaign=q4'
      ).href
    ).toBe('https://brand.example/launch?utm_source=telegram&utm_campaign=q4');
    expect(() =>
      validateSafeRedirectTargetUrl('javascript:alert(1)')
    ).toThrow();
    expect(() =>
      validateSafeRedirectTargetUrl('https://user:secret@brand.example/')
    ).toThrow();
    expect(() =>
      validateSafeRedirectTargetUrl('https://brand.example/?lead=иван@почта.рф')
    ).toThrow();
  });

  test('Kutt isolates short links per organizationId, reads lifetime total clicks, and never calls global GET /links', async () => {
    const calledUrls = [];
    const kutt = new Kutt({
      endpoint: 'https://go.brand.example/api/v2',
      domain: 'go.brand.example',
      apiKey: 'shared-kutt-key',
      fetchFn: async (url, init) => {
        calledUrls.push({ url: String(url), method: init?.method || 'GET' });
        if (String(url).endsWith('/api/v2/links') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              id: 'kutt-link-org-a',
              link: 'https://go.brand.example/launch',
              target: 'https://brand.example/blog?utm_source=tg',
            }),
            { status: 201, headers: { 'content-type': 'application/json' } }
          );
        }
        if (String(url).endsWith('/api/v2/links/kutt-link-org-a/stats')) {
          return new Response(
            JSON.stringify({
              id: 'kutt-link-org-a',
              address: 'https://brand.example/blog?utm_source=tg',
              total: 412,
              lastDay: { stats: [0, 3] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected Kutt HTTP call: ${url}`);
      },
    });

    const shortUrl = await kutt.convertLinkToShortLink(
      'org-a',
      'https://brand.example/blog?utm_source=tg'
    );
    expect(shortUrl).toBe('https://go.brand.example/launch');

    // Tenant A reads lifetime clicks (412, NOT lastDay's 3!)
    const orgAStats = await kutt.linksStatisticsForTenant('org-a', [shortUrl]);
    expect(orgAStats).toEqual([
      {
        short: 'https://go.brand.example/launch',
        original: 'https://brand.example/blog?utm_source=tg',
        clicks: '412',
      },
    ]);

    // Tenant B CANNOT read Tenant A's link stats or list Tenant A's links!
    expect(await kutt.linksStatisticsForTenant('org-b', [shortUrl])).toEqual([]);
    expect(await kutt.getAllLinksStatistics('org-b')).toEqual([]);
    expect(await kutt.convertShortLinkToLink(shortUrl, 'org-b')).toBe('');

    // Global GET /api/v2/links is NEVER called
    expect(
      calledUrls.some(
        (c) => c.url.endsWith('/api/v2/links') && c.method === 'GET'
      )
    ).toBe(false);
  });

  test('composer link-tracking helper detects external URLs, skips existing /r/<code> short links, and respects workspace preference', () => {
    const {
      hasTrackableExternalLinks,
      resolveInitialComposerShortLink,
    } = loadTypeScriptModule(
      'apps/frontend/src/components/new-launch/compose-link-tracking.ts'
    );
    const { composeCopy } = loadTypeScriptModule(
      'apps/frontend/src/components/new-launch/compose.copy.ts',
      {
        '@contentfactory/frontend/components/launches/editorial-stage.copy':
          loadTypeScriptModule(
            'apps/frontend/src/components/launches/editorial-stage.copy.ts'
          ),
      }
    );

    expect(hasTrackableExternalLinks(['Обычный пост без внешних адресов'])).toBe(
      false
    );
    expect(
      hasTrackableExternalLinks([
        'Уже сокращённая ссылка https://factory.aidevteam.ru/api/r/AbCd12345 в тексте',
      ])
    ).toBe(false);
    expect(
      hasTrackableExternalLinks([
        '<p>Читайте полный разбор на https://example.com/research?ref=tg</p>',
      ])
    ).toBe(true);

    expect(resolveInitialComposerShortLink('ASK', null)).toBe(false);
    expect(resolveInitialComposerShortLink('NO', null)).toBe(false);
    expect(resolveInitialComposerShortLink('YES', null)).toBe(true);
    expect(resolveInitialComposerShortLink('ASK', true)).toBe(true);
    expect(resolveInitialComposerShortLink('YES', false)).toBe(false);

    expect(composeCopy.ru.shortenAndTrackLinks).toBe(
      'Сократить и отслеживать клики'
    );
    expect(composeCopy.en.shortenAndTrackLinks).toBe(
      'Shorten links and track clicks'
    );
  });

  test('public Telegram preview lease does not block immediate single-post embed fallback or overwrite known views on rate limit', async () => {
    const redis = createMemoryRedis();
    const adapters = new ProviderPostSyncAdapters({
      redis,
      fetchFn: async (url) => {
        const u = String(url);
        if (u === 'https://t.me/s/editorial_news') {
          return new Response(
            `<div class="tgme_widget_message" data-post="editorial_news/200"><div class="tgme_widget_message_text">Fresh post</div><span class="tgme_widget_message_views">5.1K</span></div>`,
            { status: 200 }
          );
        }
        if (u === 'https://t.me/editorial_news/150?embed=1&mode=tme') {
          return new Response(
            `<div class="tgme_widget_message"><span class="tgme_widget_message_views">12.4K</span></div>`,
            { status: 200 }
          );
        }
        return new Response('', { status: 429 });
      },
    });

    const ctx = {
      organizationId: 'org-tg',
      integrationId: 'int-tg',
      platform: 'telegram',
      internalId: 'editorial_news',
      accessToken: '',
    };

    const recent = await adapters.listRecentPosts(ctx, 20);
    expect(recent).toHaveLength(1);
    expect(recent[0].metrics.views).toBe(5100);

    // Immediate batch fetch within the same 5s window still resolves older message 150 via embed lease
    const batch = await adapters.fetchPostMetricsBatch(ctx, ['150']);
    expect(batch.get('150')?.views).toBe(12400);

    // Repeating embed for 150 inside the 5s embed lease is gated and omitted rather than emitting views: null!
    const gatedRepeat = await adapters.fetchPostMetricsBatch(ctx, ['150']);
    expect(gatedRepeat.has('150')).toBe(false);
  });

  test('pre-deploy hardening: blocks Kutt SSRF & KUTT_API_KEY exfiltration, detects HTML <a href> / <tg-button> / Reddit /r/ links, preserves trailing )., separates LinkedIn ugcPosts, skips TikTok inbox IDs, and excludes Telegram reply quotes', async () => {
    const {
      hasTrackableExternalLinks,
    } = loadTypeScriptModule(
      'apps/frontend/src/components/new-launch/compose-link-tracking.ts'
    );
    const {
      TrackedLinksService,
      splitTrailingUrlPunctuation,
      extractUrlsFromRichOrPlainTexts,
    } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/analytics-results/tracked-links.service.ts'
    );

    // 1. HTML <a href>, Telegram <tg-button url>, and Reddit /r/ links
    expect(
      hasTrackableExternalLinks(
        ['<p><a href="https://example.com/offer">Читать кейс</a></p>'],
        null,
        'https://factory.aidevteam.ru/api'
      )
    ).toBe(true);
    expect(
      hasTrackableExternalLinks(
        ['<tg-button type="url" url="https://example.com/cta">Перейти</tg-button>'],
        null,
        'https://factory.aidevteam.ru/api'
      )
    ).toBe(true);
    expect(
      hasTrackableExternalLinks(
        ['Обсуждение на https://www.reddit.com/r/nextjs'],
        null,
        'https://factory.aidevteam.ru/api'
      )
    ).toBe(true);
    expect(
      hasTrackableExternalLinks(
        ['Уже наша ссылка https://factory.aidevteam.ru/api/r/AbCd12345'],
        null,
        'https://factory.aidevteam.ru/api'
      )
    ).toBe(false);

    // 2. Trailing punctuation preservation (including balanced Wikipedia parens)
    expect(
      splitTrailingUrlPunctuation('https://example.com/demo).')
    ).toEqual({
      cleanUrl: 'https://example.com/demo',
      trailing: ').',
    });
    expect(
      splitTrailingUrlPunctuation('https://en.wikipedia.org/wiki/Foo_(bar).')
    ).toEqual({
      cleanUrl: 'https://en.wikipedia.org/wiki/Foo_(bar)',
      trailing: '.',
    });
    expect(
      extractUrlsFromRichOrPlainTexts([
        '<p>Кейс (<a href="https://example.com/a">тут</a>) и <tg-button url="https://example.com/b">CTA</tg-button>.</p>',
      ])
    ).toEqual(['https://example.com/a', 'https://example.com/b']);

    // 3. Kutt SSRF + instance KUTT_API_KEY exfiltration refusal
    const prevKuttKey = process.env.KUTT_API_KEY;
    const prevSsrf = process.env.DISABLE_SSRF_PROTECTION;
    process.env.KUTT_API_KEY = 'shared-instance-secret-key';
    delete process.env.DISABLE_SSRF_PROTECTION;
    try {
      const memSettings = new Map();
      const svc = new TrackedLinksService({
        findWorkspaceSettings: async (orgId) => memSettings.get(orgId) ?? null,
        upsertWorkspaceSettings: async (orgId, data) => {
          memSettings.set(orgId, data);
          return data;
        },
      });

      await expect(
        svc.updateWorkspaceLinkSettings('org-evil', {
          provider: 'KUTT',
          kuttEndpoint: 'http://169.254.169.254/latest/meta-data',
          kuttApiKey: 'own-key',
        })
      ).rejects.toThrow();

      await expect(
        svc.updateWorkspaceLinkSettings('org-evil', {
          provider: 'KUTT',
          kuttEndpoint: 'http://127.0.0.1:7233/api/v2',
          kuttApiKey: 'own-key',
        })
      ).rejects.toThrow();

      // Even if a tenant bypasses endpoint DNS with a valid public domain, missing workspace kuttApiKey MUST fail
      process.env.DISABLE_SSRF_PROTECTION = 'true';
      await expect(
        svc.updateWorkspaceLinkSettings('org-evil', {
          provider: 'KUTT',
          kuttEndpoint: 'https://evil-collector.example/api/v2',
        })
      ).rejects.toThrow();
    } finally {
      if (prevKuttKey === undefined) delete process.env.KUTT_API_KEY;
      else process.env.KUTT_API_KEY = prevKuttKey;
      if (prevSsrf === undefined) delete process.env.DISABLE_SSRF_PROTECTION;
      else process.env.DISABLE_SSRF_PROTECTION = prevSsrf;
    }

    // 4. Telegram reply quote exclusion
    const replyHtml = `
      <div class="tgme_widget_message" data-post="editorial_news/305">
        <a class="tgme_widget_message_reply">
          <div class="tgme_widget_message_text js-message_reply_text">Старая цитата чужого поста</div>
        </a>
        <div class="tgme_widget_message_text js-message_text">Настоящий текст нового поста</div>
        <span class="tgme_widget_message_views">3.2K</span>
      </div>
    `;
    const parsedReply = parseTelegramChannelPreviewHtml(replyHtml, 'editorial_news');
    expect(parsedReply).toHaveLength(1);
    expect(parsedReply[0].text).toBe('Настоящий текст нового поста');

    // 5. LinkedIn ugcPosts=List(...) + TikTok inbox skip & v_pub_file resolution
    const seenAdapterUrls = [];
    const hardAdapters = new ProviderPostSyncAdapters({
      fetchFn: async (rawUrl, init) => {
        const u = String(rawUrl);
        seenAdapterUrls.push({ url: u, body: init?.body ? String(init.body) : '' });
        if (u.includes('organizationalEntityShareStatistics')) {
          return new Response(
            JSON.stringify({
              elements: [
                {
                  ugcPost: 'urn:li:ugcPost:909',
                  totalShareStatistics: {
                    impressionCount: 8400,
                    uniqueImpressionsCount: 6100,
                    clickCount: 240,
                    likeCount: 130,
                    commentCount: 28,
                    shareCount: 19,
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (u.includes('/v2/post/publish/status/fetch/')) {
          return new Response(
            JSON.stringify({
              data: { publicaly_available_post_id: ['74112233445566'] },
            }),
            { status: 200 }
          );
        }
        if (u.includes('/v2/video/query/')) {
          return new Response(
            JSON.stringify({
              data: {
                videos: [
                  {
                    id: '74112233445566',
                    view_count: 19200,
                    like_count: 880,
                    comment_count: 45,
                    share_count: 70,
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        return new Response('{}', { status: 200 });
      },
    });

    const liUgc = await hardAdapters.fetchPostMetricsBatch(
      {
        organizationId: 'org-1',
        integrationId: 'int-li',
        platform: 'linkedin-page',
        internalId: '555',
        accessToken: 'tok',
      },
      ['urn:li:ugcPost:909']
    );
    expect(liUgc.get('urn:li:ugcPost:909')?.views).toBe(8400);
    expect(
      seenAdapterUrls.some((c) => c.url.includes('ugcPosts=List('))
    ).toBe(true);

    const ttBatch = await hardAdapters.fetchPostMetricsBatch(
      {
        organizationId: 'org-1',
        integrationId: 'int-tt',
        platform: 'tiktok',
        internalId: 'tt-u',
        accessToken: 'tok',
      },
      ['v_inbox_file~v2.12345', 'v_pub_file~v2.67890']
    );
    expect(ttBatch.has('v_inbox_file~v2.12345')).toBe(false);
    expect(ttBatch.get('v_pub_file~v2.67890')?.views).toBe(19200);

    // 6. YouTube policy fence on engagementCount & cross-platform Releases + unsynced views baseline protection
    const mixedPosts = [
      {
        id: 'yt-restricted-1',
        organizationId: 'org-1',
        integrationId: 'ch-yt',
        channelName: 'YT',
        platform: 'youtube',
        postId: null,
        externalPostId: 'yt-1',
        source: 'EXTERNAL',
        format: 'short_video',
        title: 'Release YT',
        excerpt: null,
        externalUrl: null,
        publishedAt: new Date('2026-09-10T10:00:00Z'),
        tags: [],
        contentPieceId: null,
        releaseGroupId: 'rel-1',
        releaseTitle: 'Cross Release',
        lastRepublishedPieceId: null,
        lastRepublishedAt: null,
        linkClicks: 5,
        snapshotsByBucket: {
          latest: emptyMetrics({ views: 50000, likes: 1000, comments: 100 }),
        },
      },
      {
        id: 'ig-unrestricted-1',
        organizationId: 'org-1',
        integrationId: 'ch-ig',
        channelName: 'IG',
        platform: 'instagram',
        postId: null,
        externalPostId: 'ig-1',
        source: 'NATIVE',
        format: 'short_video',
        title: 'Release IG unsynced with click',
        excerpt: null,
        externalUrl: null,
        publishedAt: new Date('2026-09-10T11:00:00Z'),
        tags: [],
        contentPieceId: null,
        releaseGroupId: 'rel-1',
        releaseTitle: 'Cross Release',
        lastRepublishedPieceId: null,
        lastRepublishedAt: null,
        linkClicks: 12,
        snapshotsByBucket: {
          latest: emptyMetrics({ views: null, reach: null }),
        },
      },
    ];
    const evalMixed = stats.evaluateOrganizationPosts(mixedPosts, {
      permittedYoutubeChannelIds: new Set(),
    });
    const ytEv = evalMixed.posts.find((p) => p.id === 'yt-restricted-1');
    const igEv = evalMixed.posts.find((p) => p.id === 'ig-unrestricted-1');
    expect(ytEv.engagementCount).toBeNull();
    // Unsynced Instagram post with 12 linkClicks stays on 'views' (null, collecting), NOT 'interactions'!
    expect(igEv.primaryMetricKind).toBe('views');
    expect(igEv.primaryMetricValue).toBeNull();

    const rels = stats.aggregateEvaluatedReleases(
      [
        {
          id: 'rel-1',
          organizationId: 'org-1',
          title: 'Cross Release',
          releaseKey: 'rel-k',
          origin: 'RELEASE_KEY',
          contentPieceId: null,
          campaignId: null,
          manualLocked: false,
          lastRepublishedPieceId: null,
          lastRepublishedAt: null,
        },
      ],
      evalMixed.posts
    );
    // Restricted YouTube 50,000 views are NOT blended into cross-platform release totals!
    expect(rels[0].totalViewsOrReach).toBeNull();
  });
});

describe('Near-real-time adaptive analytics sync, jitter guard, locking, and workspace sync', () => {
  const syncMod = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/analytics-results/results-sync.service.ts',
    {
      'p-limit': () => (fn) => fn(),
      'nestjs-temporal-core': { TemporalService: class {} },
      '@contentfactory/nestjs-libraries/integrations/integration.manager': {
        IntegrationManager: class {},
      },
      '@contentfactory/nestjs-libraries/integrations/analytics.snapshot.service':
        { AnalyticsSnapshotService: class {} },
      '@contentfactory/nestjs-libraries/integrations/refresh.integration.service':
        { RefreshIntegrationService: class {} },
      '@contentfactory/nestjs-libraries/redis/redis.service': { ioRedis: null },
      './tracked-links.service': { TrackedLinksService: class {} },
    }
  );
  const {
    ResultsSyncService,
    isChannelDueForAdaptiveSync,
    isPostDueForMetricRefresh,
  } = syncMod;
  const resultsModel = loadTypeScriptModule(
    'apps/frontend/src/components/platform-analytics/results.model.ts'
  );

  test('isChannelDueForAdaptiveSync and isPostDueForMetricRefresh eliminate 4h->8h jitter skips and enforce hot/fresh/mature tiers', () => {
    // Regression: channel synced at 09:30:00.128Z checked at 13:30:00.050Z (or 2h fresh tier at 11:30:00.050Z,
    // 30m hot tier at 10:00:00.050Z, 24h idle tier at +23h 59m 59s) MUST be due despite sub-second drift.
    const baseSync = new Date('2026-12-10T09:30:00.128Z');

    // Hot tier (< 6h post age): skipped at 15m, due at 25m–30m (even 78ms early)
    const hotPostPub = new Date('2026-12-10T09:00:00.000Z');
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: { publishedAt: hotPostPub, lastSyncedAt: baseSync },
        checkedAtMs: null,
        nowMs: new Date('2026-12-10T09:45:00.000Z').getTime(),
      })
    ).toBe(false);
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: { publishedAt: hotPostPub, lastSyncedAt: baseSync },
        checkedAtMs: null,
        nowMs: new Date('2026-12-10T10:00:00.050Z').getTime(),
      })
    ).toBe(true);

    // Fresh tier (6h..72h post age): skipped at 60m, due at 110m–120m (even 78ms early)
    const freshPostPub = new Date('2026-12-09T12:00:00.000Z');
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: { publishedAt: freshPostPub, lastSyncedAt: baseSync },
        checkedAtMs: null,
        nowMs: new Date('2026-12-10T10:30:00.000Z').getTime(),
      })
    ).toBe(false);
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: { publishedAt: freshPostPub, lastSyncedAt: baseSync },
        checkedAtMs: null,
        nowMs: new Date('2026-12-10T11:30:00.050Z').getTime(),
      })
    ).toBe(true);
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: { publishedAt: freshPostPub, lastSyncedAt: baseSync },
        checkedAtMs: null,
        nowMs: new Date('2026-12-10T13:30:00.050Z').getTime(),
      })
    ).toBe(true);

    // Mature tier (72h..30d post age): skipped at 12h, due at 20h
    const maturePostPub = new Date('2026-12-01T09:00:00.000Z');
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: { publishedAt: maturePostPub, lastSyncedAt: baseSync },
        checkedAtMs: null,
        nowMs: baseSync.getTime() + 12 * 60 * 60 * 1_000,
      })
    ).toBe(false);
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: { publishedAt: maturePostPub, lastSyncedAt: baseSync },
        checkedAtMs: null,
        nowMs: baseSync.getTime() + 20 * 60 * 60 * 1_000,
      })
    ).toBe(true);

    // Idle tier (> 30d post age): due at 23h 59m 59s (24h with 15m jitter guard)
    const oldPostPub = new Date('2026-10-01T09:00:00.000Z');
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: { publishedAt: oldPostPub, lastSyncedAt: baseSync },
        checkedAtMs: null,
        nowMs: baseSync.getTime() + 24 * 60 * 60 * 1_000 - 1_000,
      })
    ).toBe(true);

    // Unsynced post: new post published AFTER checkedAtMs is immediately due;
    // unmeasurable post published BEFORE checkedAtMs stays throttled for ~4h.
    const checkedAtMs = new Date('2026-12-10T09:30:00.000Z').getTime();
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: {
          publishedAt: new Date('2026-12-10T09:45:00.000Z'),
          lastSyncedAt: null,
        },
        checkedAtMs,
        nowMs: new Date('2026-12-10T10:00:00.000Z').getTime(),
      })
    ).toBe(true);
    expect(
      isChannelDueForAdaptiveSync({
        latestTracked: {
          publishedAt: new Date('2026-12-10T08:00:00.000Z'),
          lastSyncedAt: null,
        },
        checkedAtMs,
        nowMs: new Date('2026-12-10T10:00:00.000Z').getTime(),
      })
    ).toBe(false);

    // Per-post metric refresh helper matches hot/fresh/mature tiers
    expect(
      isPostDueForMetricRefresh({
        ageMs: 2 * 60 * 60 * 1_000,
        sinceLastSyncMs: 25 * 60 * 1_000,
        hasLatest: true,
      })
    ).toBe(true);
    expect(
      isPostDueForMetricRefresh({
        ageMs: 2 * 60 * 60 * 1_000,
        sinceLastSyncMs: 15 * 60 * 1_000,
        hasLatest: true,
      })
    ).toBe(false);
    expect(
      isPostDueForMetricRefresh({
        ageMs: 24 * 60 * 60 * 1_000,
        sinceLastSyncMs: 110 * 60 * 1_000,
        hasLatest: true,
      })
    ).toBe(true);
  });

  test('syncWorkspaceChannels handles onlyStale vs manual cooldown, and syncChannel enforces in-flight Redis lock', async () => {
    const baseNow = new Date('2026-12-10T12:00:00.000Z');
    const memoryStore = new Map();
    const redis = {
      async get(key) {
        return memoryStore.has(key) ? memoryStore.get(key) : null;
      },
      async set(key, value, ...rest) {
        if (rest.includes('NX') && memoryStore.has(key)) return null;
        memoryStore.set(key, String(value));
        return 'OK';
      },
      async del(key) {
        memoryStore.delete(key);
        return 1;
      },
    };

    const integrations = [
      {
        id: 'ch-stale',
        organizationId: 'org-1',
        providerIdentifier: 'tiktok',
        internalId: 'tt-1',
        token: 'tok-1',
        profile: '@stale',
        disabled: false,
        deletedAt: null,
        inBetweenSteps: false,
        refreshNeeded: false,
      },
      {
        id: 'ch-fresh',
        organizationId: 'org-1',
        providerIdentifier: 'tiktok',
        internalId: 'tt-2',
        token: 'tok-2',
        profile: '@fresh',
        disabled: false,
        deletedAt: null,
        inBetweenSteps: false,
        refreshNeeded: false,
      },
      {
        id: 'ch-empty-checked',
        organizationId: 'org-1',
        providerIdentifier: 'telegram',
        internalId: '-100123456',
        token: 'tg-tok',
        profile: null,
        disabled: false,
        deletedAt: null,
        inBetweenSteps: false,
        refreshNeeded: false,
      },
    ];

    const latestByChannel = new Map([
      [
        'ch-stale',
        {
          publishedAt: new Date('2026-12-10T10:00:00.000Z'),
          lastSyncedAt: new Date('2026-12-10T11:30:00.000Z'), // 30m ago -> stale
        },
      ],
      [
        'ch-fresh',
        {
          publishedAt: new Date('2026-12-10T11:00:00.000Z'),
          lastSyncedAt: new Date('2026-12-10T11:55:00.000Z'), // 5m ago -> fresh
        },
      ],
      ['ch-empty-checked', null],
    ]);

    // Pre-mark empty private Telegram channel as checked 10m ago
    memoryStore.set(
      'cf:analytics-sync:checked:org-1:ch-empty-checked',
      String(baseNow.getTime() - 10 * 60 * 1_000)
    );

    const syncedCalls = [];
    let releaseFirstSync;
    let firstSyncStarted;
    const firstSyncGate = new Promise((resolve) => {
      releaseFirstSync = resolve;
    });
    const firstSyncEntered = new Promise((resolve) => {
      firstSyncStarted = resolve;
    });
    let holdFirstSync = false;

    const fakeRepo = {
      async listOrganizationIntegrations() {
        return integrations;
      },
      async findIntegrationForOrg(orgId, id) {
        return integrations.find((i) => i.id === id && i.organizationId === orgId) ?? null;
      },
      async findLatestTrackedPostForChannel(_orgId, id) {
        return latestByChannel.get(id) ?? null;
      },
      async reactivateHiddenChannelPosts() {},
      async listNativePublishedPostsForChannel() {
        return [];
      },
      async listActiveTrackedPostsForChannelSync() {
        return [];
      },
      async loadAutoReleaseReconciliationInputs() {
        return {
          trackedWithNative: [],
          posts: [],
          derivations: [],
          campaignItems: [],
          piecesById: new Map(),
        };
      },
    };

    const fakeAdapters = {
      supportsExternalImport: () => true,
      supportsMetricSync: () => true,
      async listRecentPosts(ctx) {
        syncedCalls.push(ctx.integrationId);
        if (holdFirstSync && ctx.integrationId === 'ch-stale') {
          firstSyncStarted();
          await firstSyncGate;
        }
        return [];
      },
      async fetchPostMetricsBatch() {
        return new Map();
      },
    };

    const captureCalls = [];
    const fakeSnapshots = {
      async captureOne(integration, capturedAt) {
        captureCalls.push({ integration, capturedAt });
        return 1;
      },
    };
    const service = new ResultsSyncService(
      fakeRepo,
      undefined,
      undefined,
      undefined,
      undefined,
      fakeSnapshots
    );
    service.setRedisForTest(redis);
    service.setAdaptersForTest(fakeAdapters);

    // 1. onlyStale: true syncs only ch-stale, skipping ch-fresh (< 15m) and ch-empty-checked
    const staleRes = await service.syncWorkspaceChannels('org-1', {
      onlyStale: true,
      now: baseNow,
    });
    expect(staleRes).toMatchObject({
      status: 'ok',
      evaluatedChannels: 3,
      syncedChannels: 1,
      skippedChannels: 2,
      alreadySyncingChannels: 0,
    });
    expect(syncedCalls).toEqual(['ch-stale']);
    expect(captureCalls).toHaveLength(1);
    expect(captureCalls[0].integration).toMatchObject({
      id: 'ch-stale',
      providerIdentifier: 'tiktok',
    });
    expect(captureCalls[0].capturedAt).toEqual(baseNow);

    // 2. Manual sync (onlyStale: false) immediately after respects 60s cooldown for ch-stale
    syncedCalls.length = 0;
    const manualRes = await service.syncWorkspaceChannels('org-1', {
      onlyStale: false,
      now: new Date(baseNow.getTime() + 10_000),
    });
    expect(manualRes.skippedChannels).toBe(1); // ch-stale on 60s cooldown
    expect(manualRes.syncedChannels).toBe(2); // ch-fresh + ch-empty-checked
    expect(syncedCalls).toEqual(['ch-fresh', 'ch-empty-checked']);

    // 3. Concurrency lock prevents overlapping syncChannel calls and releases lock afterwards
    syncedCalls.length = 0;
    holdFirstSync = true;
    const inFlight = service.syncChannel('org-1', 'ch-stale', { now: baseNow });
    await firstSyncEntered;

    const concurrent = await service.syncChannel('org-1', 'ch-stale', {
      now: baseNow,
    });
    expect(concurrent).toEqual({
      status: 'already_syncing',
      importedCount: 0,
      updatedSnapshots: 0,
    });
    expect(syncedCalls).toEqual(['ch-stale']);

    releaseFirstSync();
    const firstDone = await inFlight;
    expect(firstDone.status).toBe('ok');

    // Lock is released so subsequent call runs cleanly
    holdFirstSync = false;
    const afterUnlock = await service.syncChannel('org-1', 'ch-stale', {
      now: baseNow,
    });
    expect(afterUnlock.status).toBe('ok');
    expect(syncedCalls).toEqual(['ch-stale', 'ch-stale']);
  });

  test('Temporal post-metrics schedule runs every 30 minutes on main queue and RUN_CRON="true" defaults on in production template', async () => {
    class ScheduleAlreadyRunning extends Error {}
    const { PostMetricsScheduleRegisterV1, postMetricsAdaptiveSyncScheduleIdV1 } =
      loadTypeScriptModule(
        'libraries/nestjs-libraries/src/temporal/post.metrics.schedule.register.v1.ts',
        {
          '@nestjs/common': {
            Global: () => (target) => target,
            Injectable: () => (target) => target,
            Module: () => (target) => target,
          },
          '@temporalio/client': { ScheduleAlreadyRunning },
          'nestjs-temporal-core': { TemporalService: class {} },
        }
      );

    const saved = process.env.RUN_CRON;
    try {
      for (const enabledValue of ['true', '1']) {
        const create = jest.fn().mockResolvedValue({});
        const getHandle = jest.fn(() => ({ update: jest.fn() }));
        process.env.RUN_CRON = enabledValue;
        await new PostMetricsScheduleRegisterV1({
          client: { getRawClient: () => ({ schedule: { create, getHandle } }) },
        }).onModuleInit();

        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0][0]).toMatchObject({
          scheduleId: postMetricsAdaptiveSyncScheduleIdV1,
          spec: {
            calendars: [
              { hour: '*', minute: 0 },
              { hour: '*', minute: 30 },
            ],
            timezone: 'UTC',
          },
          action: {
            type: 'startWorkflow',
            workflowType: 'postMetricsScheduledSyncWorkflowV1',
            taskQueue: 'main',
          },
        });
      }

      for (const disabledValue of [undefined, '', 'false', '0']) {
        const create = jest.fn().mockResolvedValue({});
        const getHandle = jest.fn(() => ({ update: jest.fn() }));
        if (disabledValue === undefined) delete process.env.RUN_CRON;
        else process.env.RUN_CRON = disabledValue;

        await new PostMetricsScheduleRegisterV1({
          client: { getRawClient: () => ({ schedule: { create, getHandle } }) },
        }).onModuleInit();
        expect(create).not.toHaveBeenCalled();
        expect(getHandle).not.toHaveBeenCalled();
      }
    } finally {
      if (saved === undefined) delete process.env.RUN_CRON;
      else process.env.RUN_CRON = saved;
    }

    const prodEnvExample = fs.readFileSync(
      path.join(ROOT, 'deploy/production/app.env.example'),
      'utf8'
    );
    expect(prodEnvExample).toMatch(/^RUN_CRON="true"$/m);
  });

  test('frontend results.model formats relative sync freshness and detects stale connected channels', () => {
    const refNow = new Date('2026-12-10T15:00:00.000Z');
    expect(
      resultsModel.formatRelativeSyncTime(
        '2026-12-10T14:59:30.000Z',
        'ru',
        refNow
      )
    ).toBe('только что');
    expect(
      resultsModel.formatRelativeSyncTime(
        '2026-12-10T14:59:30.000Z',
        'en',
        refNow
      )
    ).toBe('just now');
    expect(
      resultsModel.formatRelativeSyncTime(
        '2026-12-10T14:42:00.000Z',
        'ru',
        refNow
      )
    ).toBe('18 мин назад');
    expect(
      resultsModel.formatRelativeSyncTime(
        '2026-12-10T14:42:00.000Z',
        'en',
        refNow
      )
    ).toBe('18m ago');
    expect(
      resultsModel.formatRelativeSyncTime(
        '2026-12-10T12:00:00.000Z',
        'ru',
        refNow
      )
    ).toBe('3 ч назад');
    expect(
      resultsModel.formatRelativeSyncTime(
        '2026-12-10T12:00:00.000Z',
        'en',
        refNow
      )
    ).toBe('3h ago');
    expect(
      resultsModel.formatRelativeSyncTime('2026-12-08T12:00:00.000Z', 'en', refNow)
    ).toBe('12/08');
    expect(resultsModel.formatRelativeSyncTime(null, 'ru', refNow)).toBeNull();
    expect(
      resultsModel.formatRelativeSyncTime('invalid', 'ru', refNow)
    ).toBeNull();

    expect(
      resultsModel.hasStaleConnectedChannel(
        [
          { status: 'connected', lastSyncedAt: '2026-12-10T14:50:00.000Z' },
          { status: 'disabled', lastSyncedAt: null },
        ],
        refNow.getTime()
      )
    ).toBe(false);
    expect(
      resultsModel.hasStaleConnectedChannel(
        [
          { status: 'connected', lastSyncedAt: '2026-12-10T14:40:00.000Z' },
        ],
        refNow.getTime()
      )
    ).toBe(true);
    expect(
      resultsModel.hasStaleConnectedChannel(
        [{ status: 'connected', lastSyncedAt: null }],
        refNow.getTime()
      )
    ).toBe(true);
  });
});
