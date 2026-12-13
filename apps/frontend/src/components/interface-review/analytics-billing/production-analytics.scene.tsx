import {
  defineInterfaceReviewScene,
  InterfaceReviewFrame,
  type InterfaceReviewContext,
} from '../fixture-contract';
import { ProductionAnalyticsReviewClient } from './production-analytics.client-preview';
import type {
  EvaluatedResultsPost,
  EvaluatedResultsRelease,
  ResultsInsightsModel,
  ResultsOverviewResponse,
} from '../../platform-analytics/results.model';

const NO_STR: string | null = null;
const NO_NUM: number | null = null;

const SYNTHETIC_POSTS = [
  {
    id: 'post-hit-1',
    organizationId: 'org-review',
    integrationId: 'channel-ig-1',
    channelName: 'Synthetic editorial channel',
    platform: 'instagram',
    postId: 'native-1',
    externalPostId: 'ig-101',
    source: 'NATIVE' as const,
    format: 'short_video' as const,
    title: 'How multi-tenant editorial baselines spot real outliers',
    excerpt:
      'Why comparing every reel against the last 30 comparable posts avoids false viral badges.',
    externalUrl: 'https://instagram.com/p/ig101',
    publishedAt: '2026-09-01T10:00:00.000Z',
    tags: ['product-launch', 'case-study'],
    contentPieceId: 'piece-1',
    releaseGroupId: 'rel-1',
    releaseTitle: 'Multi-tenant editorial baselines',
    lastRepublishedPieceId: NO_STR,
    lastRepublishedAt: NO_STR,
    primaryMetricKind: 'views' as const,
    primaryMetricValue: 48200,
    baselineStatus: 'ready' as const,
    baselineMedian: 8400,
    baselineIqr: 3100,
    baselineSampleSize: 18,
    ratioToMedian: 5.738,
    verdict: 'viral' as const,
    metrics: {
      views: 48200,
      reach: 39100,
      likes: 2150,
      comments: 184,
      shares: 640,
      saves: 920,
      reactions: NO_NUM,
      clicks: NO_NUM,
      watchTimeSeconds: NO_NUM,
      avgViewDurationSeconds: NO_NUM,
      avgViewPercentage: NO_NUM,
      subscribersGained: NO_NUM,
    },
    linkClicks: 312,
    saveRatePer1k: 19.1,
    shareRatePer1k: 13.3,
    engagementCount: 3894,
    engagementRate: 0.0808,
    trajectory: {
      h24: 14200,
      h72: 29800,
      d7: 41000,
      d30: 48200,
      latest: 48200,
    },
  },
  {
    id: 'post-tg-private',
    organizationId: 'org-review',
    integrationId: 'channel-tg-1',
    channelName: 'Private community Telegram',
    platform: 'telegram',
    postId: 'native-2',
    externalPostId: '402',
    source: 'NATIVE' as const,
    format: 'post' as const,
    title: 'Deep architecture checklist for multi-channel teams',
    excerpt:
      'Private Telegram channel views stay null honestly while Bot API reactions and link clicks measure response.',
    externalUrl: NO_STR,
    publishedAt: '2026-09-03T12:00:00.000Z',
    tags: ['architecture'],
    contentPieceId: 'piece-1',
    releaseGroupId: 'rel-1',
    releaseTitle: 'Multi-tenant editorial baselines',
    lastRepublishedPieceId: NO_STR,
    lastRepublishedAt: NO_STR,
    primaryMetricKind: 'interactions' as const,
    primaryMetricValue: 215,
    baselineStatus: 'collecting' as const,
    baselineMedian: NO_NUM,
    baselineIqr: NO_NUM,
    baselineSampleSize: 3,
    ratioToMedian: NO_NUM,
    verdict: 'collecting' as const,
    metrics: {
      views: NO_NUM,
      reach: NO_NUM,
      likes: NO_NUM,
      comments: 31,
      shares: NO_NUM,
      saves: NO_NUM,
      reactions: 142,
      clicks: NO_NUM,
      watchTimeSeconds: NO_NUM,
      avgViewDurationSeconds: NO_NUM,
      avgViewPercentage: NO_NUM,
      subscribersGained: NO_NUM,
    },
    linkClicks: 42,
    saveRatePer1k: NO_NUM,
    shareRatePer1k: NO_NUM,
    engagementCount: 173,
    engagementRate: NO_NUM,
    trajectory: {
      h24: 98,
      h72: 148,
      d7: 173,
      d30: NO_NUM,
      latest: 215,
    },
  },
] as const;

const SYNTHETIC_RELEASES = [
  {
    id: 'rel-1',
    organizationId: 'org-review',
    title: 'Multi-tenant editorial baselines',
    releaseKey: 'piece:piece-1',
    origin: 'PIECE',
    contentPieceId: 'piece-1',
    campaignId: NO_STR,
    manualLocked: false,
    publishedAt: '2026-09-03T12:00:00.000Z',
    platforms: ['instagram', 'telegram'],
    formats: ['short_video', 'post'],
    tags: ['product-launch', 'case-study', 'architecture'],
    adaptationCount: 2,
    totalViewsOrReach: 48200,
    totalEngagements: 4067,
    totalLinkClicks: 354,
    bestVerdict: 'viral',
    bestRatioToMedian: 5.738,
    lastRepublishedPieceId: NO_STR,
    lastRepublishedAt: NO_STR,
    adaptations: SYNTHETIC_POSTS,
  },
] as const;

const SYNTHETIC_OVERVIEW = {
  period: {
    days: 30,
    from: '2026-08-10T00:00:00.000Z',
    to: '2026-09-09T00:00:00.000Z',
  },
  totals: {
    viewsOrReach: 48200,
    engagements: 4067,
    linkClicks: 354,
    followersTotal: 14820,
    followersDelta: 410,
    publishedPosts: 12,
    comparablePosts: 12,
    aboveNormPosts: 4,
    aboveNormShare: 0.333,
  },
  daily: [
    {
      date: '2026-09-01',
      views: 28200,
      interactions: 2210,
      clicks: 180,
      postsPublished: 6,
      byPlatform: { instagram: 28200 },
    },
    {
      date: '2026-09-03',
      views: 20000,
      interactions: 1857,
      clicks: 174,
      postsPublished: 6,
      byPlatform: { instagram: 20000, telegram: 215 },
    },
  ],
  channels: [
    {
      id: 'channel-ig-1',
      name: 'Synthetic editorial channel',
      platform: 'instagram',
      picture: NO_STR,
      status: 'connected' as const,
      followers: 11200,
      followersDelta: 340,
      periodViewsOrReach: 48200,
      periodInteractions: 3894,
      publishedCount: 10,
      baselineStatus: 'ready' as const,
      lastSyncedAt: '2026-09-09T08:00:00.000Z',
    },
    {
      id: 'channel-tg-1',
      name: 'Private community Telegram',
      platform: 'telegram',
      picture: NO_STR,
      status: 'connected' as const,
      followers: 3620,
      followersDelta: 70,
      periodViewsOrReach: NO_NUM,
      periodInteractions: 173,
      publishedCount: 2,
      baselineStatus: 'collecting' as const,
      lastSyncedAt: '2026-09-09T08:00:00.000Z',
    },
  ],
  health: {
    requiresAttention: true,
    failedPostsCount: 2,
    failedPosts: [
      {
        id: 'failed-post-1',
        group: 'group-failed-1',
        publishDate: '2026-09-02T14:30:00.000Z',
        integrationId: 'channel-ig-1',
        channelName: 'Synthetic editorial channel',
        platform: 'instagram',
        excerpt: 'Product teaser reel that timed out during upload',
        reason: 'network_timeout',
      },
      {
        id: 'failed-post-2',
        group: 'group-failed-2',
        publishDate: '2026-09-06T09:15:00.000Z',
        integrationId: 'channel-tg-1',
        channelName: 'Private community Telegram',
        platform: 'telegram',
        excerpt: 'Weekly digest post awaiting manual confirmation check',
        reason: 'unconfirmed_delivery',
      },
    ],
    failureReasons: [
      { reason: 'network_timeout', count: 1 },
      { reason: 'unconfirmed_delivery', count: 1 },
    ],
    reconnectChannels: [],
    disabledChannels: [],
  },
} as const;

const SYNTHETIC_INSIGHTS = {
  formats: [
    {
      format: 'short_video' as const,
      postCount: 10,
      comparableCount: 10,
      medianPrimaryMetric: 8400,
      aboveNormCount: 4,
      aboveNormShare: 0.4,
      medianEngagementRate: 0.062,
    },
    {
      format: 'post' as const,
      postCount: 2,
      comparableCount: 0,
      medianPrimaryMetric: 215,
      aboveNormCount: 0,
      aboveNormShare: NO_NUM,
      medianEngagementRate: NO_NUM,
    },
  ],
  tags: [
    {
      tag: 'product-launch',
      postCount: 5,
      comparableCount: 5,
      medianPrimaryMetric: 19200,
      aboveNormCount: 3,
      aboveNormShare: 0.6,
      medianEngagementRate: 0.071,
    },
  ],
  evergreen: {
    minAgeDays: 60,
    maxAgeDays: 90,
    provenHits: [
      {
        bucket: 'proven_hit',
        recommendation: 'repackage_format',
        ageDays: 74,
        post: SYNTHETIC_POSTS[0],
      },
    ],
    highEngagementLowReach: [],
  },
} as const;

export const scene = defineInterfaceReviewScene({
  id: 'analytics-billing/production',
  states: ['loading', 'empty', 'default', 'selected', 'error', 'long-content'],
  fixture: {
    overview: SYNTHETIC_OVERVIEW,
    posts: SYNTHETIC_POSTS,
    releases: SYNTHETIC_RELEASES,
    insights: SYNTHETIC_INSIGHTS,
    exclusions: {
      success: 'Read-only results computation has no separate success banner state.',
      restricted:
        'Workspace authorization refusal is covered by resolveResultsSurfaceState.',
      disabled: 'Paused/disconnected channels are covered in analytics-billing/audience.',
    },
  },
});

export function Scene({ context }: { context: InterfaceReviewContext }) {
  const isLong = context.state === 'long-content';
  const posts = isLong
    ? SYNTHETIC_POSTS.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              title:
                'Long-form cross-platform benchmark title verifying graceful line clamping without horizontal overflow on 390px viewports',
              tags: [
                'enterprise-saas-workflow',
                'multi-platform-distribution',
                'evergreen-repackaging',
              ],
            }
          : p
      )
    : scene.fixture.posts;

  return (
    <InterfaceReviewFrame scene={scene} context={context}>
      <ProductionAnalyticsReviewClient
        state={
          context.state as
            | 'loading'
            | 'empty'
            | 'default'
            | 'selected'
            | 'error'
            | 'long-content'
        }
        locale={context.locale}
        overview={
          (context.state === 'empty'
            ? { ...scene.fixture.overview, channels: [] }
            : scene.fixture.overview) as unknown as ResultsOverviewResponse
        }
        posts={posts as unknown as readonly EvaluatedResultsPost[]}
        releases={
          scene.fixture.releases as unknown as readonly EvaluatedResultsRelease[]
        }
        insights={scene.fixture.insights as unknown as ResultsInsightsModel}
      />
    </InterfaceReviewFrame>
  );
}
