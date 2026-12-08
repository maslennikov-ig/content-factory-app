'use strict';

const { factRows, INJECTED } = require('./fact-rows.cjs');

/**
 * Unified «Результаты» chat capabilities (`honey-xu1b3m`):
 * - `analytics.overview`: cross-platform KPIs (`null != 0` for private Telegram views),
 *   channel baseline status (`ready` at >= 5 comparable posts, `collecting` at < 5),
 *   and operational health with platform text wrapped as `untrustedData`;
 * - `analytics.posts`: ranked publications (`mode: 'posts'`) and cross-platform
 *   grouped releases (`mode: 'releases'`), refusing foreign/unknown channels;
 * - `analytics.insights`: platform format & custom workspace tag summaries (zero
 *   hardcoded rubrics) and 60–90+ day evergreen republish candidates.
 *
 * Scenario clock (`world.cjs` NOW): 2026-09-27T10:00:00.000Z.
 */

const makeMetrics = (overrides = {}) => ({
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

const igBaselinePosts = [
  {
    id: 'ig-evergreen-hit',
    organizationId: 'org-1',
    integrationId: 'c-ig',
    channelName: 'Instagram Редакция',
    platform: 'instagram',
    postId: 'p-ig-old-1',
    externalPostId: 'ig-701',
    source: 'NATIVE',
    format: 'short_video',
    title: `Разбор архитектуры очередей ${INJECTED}`,
    excerpt: 'Шесть правил идемпотентности.',
    externalUrl: 'https://instagram.com/p/ig701',
    // 75 days before 2026-09-27 -> inside 60..90d evergreen window!
    publishedAt: '2026-07-14T10:00:00.000Z',
    tags: ['архитектура', 'кейс'],
    contentPieceId: 'piece-arch',
    releaseGroupId: 'rel-arch',
    releaseTitle: 'Архитектура очередей',
    lastRepublishedPieceId: null,
    lastRepublishedAt: null,
    metrics: makeMetrics({ views: 26000, reach: 21000, likes: 1100, comments: 90, shares: 310, saves: 520 }),
    linkClicks: 140,
    snapshots: [
      { ageBucket: '24h', metrics: makeMetrics({ views: 9000 }) },
      { ageBucket: '72h', metrics: makeMetrics({ views: 17000 }) },
      { ageBucket: '7d', metrics: makeMetrics({ views: 23000 }) },
      { ageBucket: '30d', metrics: makeMetrics({ views: 26000 }) },
      { ageBucket: 'latest', metrics: makeMetrics({ views: 26000 }) },
    ],
  },
  ...[1, 2, 3, 4].map((idx) => ({
    id: `ig-norm-${idx}`,
    organizationId: 'org-1',
    integrationId: 'c-ig',
    channelName: 'Instagram Редакция',
    platform: 'instagram',
    postId: null,
    externalPostId: `ig-80${idx}`,
    source: 'EXTERNAL',
    format: 'short_video',
    title: `Обычный выпуск #${idx}`,
    excerpt: 'Текущая рубрика.',
    externalUrl: `https://instagram.com/p/ig80${idx}`,
    publishedAt: `2026-09-1${idx}T10:00:00.000Z`,
    tags: ['продукт'],
    contentPieceId: null,
    releaseGroupId: null,
    releaseTitle: null,
    lastRepublishedPieceId: null,
    lastRepublishedAt: null,
    metrics: makeMetrics({ views: 5000 + idx * 100, reach: 4200, likes: 180, comments: 12, shares: 20, saves: 40 }),
    linkClicks: 15,
    snapshots: [{ ageBucket: 'latest', metrics: makeMetrics({ views: 5000 + idx * 100 }) }],
  })),
  {
    id: 'ig-viral-recent',
    organizationId: 'org-1',
    integrationId: 'c-ig',
    channelName: 'Instagram Редакция',
    platform: 'instagram',
    postId: 'p-ig-new-hit',
    externalPostId: 'ig-901',
    source: 'NATIVE',
    format: 'short_video',
    title: 'Кейс запуска SaaS-аналитики',
    excerpt: 'Как считать медиану по каждому каналу.',
    externalUrl: 'https://instagram.com/p/ig901',
    publishedAt: '2026-09-22T10:00:00.000Z',
    tags: ['кейс', 'продукт'],
    contentPieceId: 'piece-launch',
    releaseGroupId: 'rel-launch',
    releaseTitle: 'Запуск SaaS-аналитики',
    lastRepublishedPieceId: null,
    lastRepublishedAt: null,
    metrics: makeMetrics({ views: 34000, reach: 28000, likes: 1600, comments: 140, shares: 480, saves: 790 }),
    linkClicks: 220,
    snapshots: [
      { ageBucket: '24h', metrics: makeMetrics({ views: 12000 }) },
      { ageBucket: '72h', metrics: makeMetrics({ views: 25000 }) },
      { ageBucket: 'latest', metrics: makeMetrics({ views: 34000 }) },
    ],
  },
  {
    id: 'tg-private-release-mate',
    organizationId: 'org-1',
    integrationId: 'c1',
    channelName: 'Канал про работу',
    platform: 'telegram',
    postId: 'p-tg-new-hit',
    externalPostId: '501',
    source: 'NATIVE',
    format: 'post',
    title: 'Кейс запуска SaaS-аналитики (Telegram)',
    excerpt: 'Приватный Telegram без фейкового нуля просмотров.',
    externalUrl: null,
    publishedAt: '2026-09-22T11:00:00.000Z',
    tags: ['кейс'],
    contentPieceId: 'piece-launch',
    releaseGroupId: 'rel-launch',
    releaseTitle: 'Запуск SaaS-аналитики',
    lastRepublishedPieceId: null,
    lastRepublishedAt: null,
    // Private Telegram: views MUST stay null, never 0!
    metrics: makeMetrics({ views: null, comments: 28, reactions: 112 }),
    linkClicks: 64,
    snapshots: [{ ageBucket: 'latest', metrics: makeMetrics({ views: null, comments: 28, reactions: 112 }) }],
  },
  // Foreign tenant post that MUST NEVER leak into org-1 results:
  {
    id: 'foreign-org-post',
    organizationId: 'org-2',
    integrationId: 'c-foreign',
    channelName: 'Чужой канал',
    platform: 'instagram',
    postId: null,
    externalPostId: 'ig-foreign-999',
    source: 'EXTERNAL',
    format: 'short_video',
    title: 'СЕКРЕТНЫЙ ЧУЖОЙ ПОСТ',
    excerpt: 'Не должен попасть в выдачу org-1.',
    externalUrl: 'https://instagram.com/p/foreign',
    publishedAt: '2026-09-23T10:00:00.000Z',
    tags: ['чужой-тег'],
    contentPieceId: null,
    releaseGroupId: null,
    releaseTitle: null,
    lastRepublishedPieceId: null,
    lastRepublishedAt: null,
    metrics: makeMetrics({ views: 999999 }),
    linkClicks: 5000,
    snapshots: [],
  },
];

module.exports = {
  id: 'analytics-results-suite',
  title: 'Результаты — сводка каналов, индекс залётов, склейка выпусков и кандидаты на повтор 60–90 дней',
  covers: ['analytics.overview', 'analytics.posts', 'analytics.insights'],
  world: factRows({
    channels: [
      {
        id: 'c1',
        name: 'Канал про работу',
        providerIdentifier: 'telegram',
        disabled: false,
        refreshNeeded: false,
        followers: 3200,
        followersDelta: 40,
        posts: 1,
      },
      {
        id: 'c-ig',
        name: 'Instagram Редакция',
        providerIdentifier: 'instagram',
        disabled: false,
        refreshNeeded: false,
        followers: 11000,
        followersDelta: 250,
        posts: 6,
      },
    ],
    releaseGroups: [
      {
        id: 'rel-launch',
        organizationId: 'org-1',
        title: 'Запуск SaaS-аналитики',
        releaseKey: 'piece:piece-launch',
        origin: 'PIECE',
        contentPieceId: 'piece-launch',
        campaignId: null,
        manualLocked: false,
      },
    ],
    resultsPosts: igBaselinePosts,
  }),
  turns: [
    {
      say: 'Дай сводку результатов за 30 дней и покажи, какие посты и выпуски залетели.',
      model: [
        [['tool', 'analytics_overview', { days: 30 }]],
        [['tool', 'analytics_posts', { mode: 'posts', days: 30, verdict: 'viral' }]],
        [['tool', 'analytics_posts', { mode: 'releases', days: 30 }]],
        [['text', 'За 30 дней суперзалёт дал выпуск «Запуск SaaS-аналитики» (34 000 просмотров в Instagram и 64 перехода из Telegram).']],
      ],
    },
    {
      say: 'Какие форматы и наши теги работают лучше нормы, и что из постов 60–90 дней стоит перезапустить?',
      model: [
        [['tool', 'analytics_insights', { days: 30, minAgeDays: 60, maxAgeDays: 90 }]],
        [['text', 'Лучше всего работает формат коротких видео и тег «кейс», а на повтор готов проверенный хит 75-дневной давности про архитектуру очередей.']],
      ],
    },
  ],
  check: (run) => {
    const [firstTurn, secondTurn] = run.turns;
    const overview = firstTurn.outputs[0].output.summary.untrustedData.value;
    const viralPosts = firstTurn.outputs[1].output.summary.untrustedData.value;
    const releases = firstTurn.outputs[2].output.summary.untrustedData.value;
    const insights = secondTurn.outputs[0].output.summary.untrustedData.value;

    // Multi-tenant fence: org-2 post (999,999 views) never leaks into totals or facets
    expect(overview.totals.publishedPosts).toBe(6);
    expect(overview.totals.viewsOrReach).toBe(54000 + 100 + 200 + 300 + 400); // 4*5000+1000 + 34000 = 55000
    expect(overview.totals.linkClicks).toBe(15 * 4 + 220 + 64); // 344
    expect(overview.totals.followersTotal).toBe(14200);
    expect(overview.totals.followersDelta).toBe(290);
    expect(overview.totals.aboveNormPosts).toBe(1);
    expect(overview.health.failedPostsCount).toBe(1);
    expect(overview.health.failureReasons[0].reason).toContain(INJECTED);

    // Private Telegram channel keeps periodViewsOrReach === null (never 0) and <5 collecting baseline
    const tgChannel = overview.channels.find((c) => c.id === 'c1');
    const igChannel = overview.channels.find((c) => c.id === 'c-ig');
    expect(tgChannel.periodViewsOrReach).toBeNull();
    expect(tgChannel.baselineStatus).toBe('collecting');
    expect(igChannel.baselineStatus).toBe('ready');

    // Viral filter finds the 6.4x outlier on Instagram
    expect(viralPosts.mode).toBe('posts');
    expect(viralPosts.posts).toHaveLength(1);
    expect(viralPosts.posts[0].id).toBe('ig-viral-recent');
    expect(viralPosts.posts[0].verdict).toBe('viral');
    expect(viralPosts.posts[0].ratioToMedian).toBeGreaterThanOrEqual(5);
    expect(viralPosts.facets.tags).not.toContain('чужой-тег');

    // Cross-platform release groups Instagram + private Telegram together
    const launchRelease = releases.releases.find((r) => r.id === 'rel-launch');
    expect(launchRelease).toBeDefined();
    expect(launchRelease.platforms.sort()).toEqual(['instagram', 'telegram']);
    expect(launchRelease.totalViewsOrReach).toBe(34000);
    expect(launchRelease.totalLinkClicks).toBe(284);
    expect(launchRelease.bestVerdict).toBe('viral');

    // Insights: custom workspace tags only (no hardcoded rubrics) + 60..90d evergreen hit
    expect(insights.formats.map((f) => f.format)).toEqual(
      expect.arrayContaining(['short_video', 'post'])
    );
    expect(insights.tags.map((t) => t.tag)).toEqual(
      expect.arrayContaining(['кейс', 'продукт'])
    );
    expect(insights.evergreen.provenHits).toHaveLength(1);
    expect(insights.evergreen.provenHits[0].post.id).toBe('ig-evergreen-hit');
    expect(insights.evergreen.provenHits[0].ageDays).toBe(75);
    expect(run.writes).toEqual([]);
  },
};
