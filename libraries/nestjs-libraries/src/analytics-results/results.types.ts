export const RESULTS_AGE_BUCKETS = [
  '24h',
  '72h',
  '7d',
  '30d',
  'latest',
] as const;
export type ResultsAgeBucket = (typeof RESULTS_AGE_BUCKETS)[number];

export const RESULTS_FORMATS = [
  'short_video',
  'long_video',
  'post',
  'carousel',
  'thread',
  'story',
] as const;
export type ResultsFormat = (typeof RESULTS_FORMATS)[number];

export const RESULTS_VERDICTS = [
  'viral',
  'above_norm',
  'norm',
  'below_norm',
  'collecting',
  'policy_restricted',
] as const;
export type ResultsVerdict = (typeof RESULTS_VERDICTS)[number];

export type ResultsBaselineStatus =
  | 'ready'
  | 'collecting'
  | 'policy_restricted';

export type ResultsPrimaryMetricKind = 'views' | 'reach' | 'interactions';

export interface RawPostMetricsReading {
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  reactions: number | null;
  clicks: number | null;
  watchTimeSeconds: number | null;
  avgViewDurationSeconds: number | null;
  avgViewPercentage: number | null;
  subscribersGained: number | null;
}

export const emptyRawPostMetrics = (): RawPostMetricsReading => ({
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
});

export interface ProviderImportedPost {
  externalPostId: string;
  format: ResultsFormat;
  title: string | null;
  excerpt: string | null;
  externalUrl: string | null;
  publishedAt: Date;
  metrics: RawPostMetricsReading;
}

export interface ResultsTrajectoryPoints {
  h24: number | null;
  h72: number | null;
  d7: number | null;
  d30: number | null;
  latest: number | null;
}

export interface EvaluatedResultsPost {
  id: string;
  organizationId: string;
  integrationId: string;
  channelName: string;
  platform: string;
  postId: string | null;
  externalPostId: string;
  source: 'NATIVE' | 'EXTERNAL';
  format: ResultsFormat;
  title: string | null;
  excerpt: string | null;
  externalUrl: string | null;
  publishedAt: string;
  tags: string[];
  contentPieceId: string | null;
  releaseGroupId: string | null;
  releaseTitle: string | null;
  lastRepublishedPieceId: string | null;
  lastRepublishedAt: string | null;
  primaryMetricKind: ResultsPrimaryMetricKind;
  primaryMetricValue: number | null;
  baselineStatus: ResultsBaselineStatus;
  baselineMedian: number | null;
  baselineIqr: number | null;
  baselineSampleSize: number;
  ratioToMedian: number | null;
  verdict: ResultsVerdict;
  metrics: RawPostMetricsReading;
  linkClicks: number;
  saveRatePer1k: number | null;
  shareRatePer1k: number | null;
  engagementCount: number | null;
  engagementRate: number | null;
  trajectory: ResultsTrajectoryPoints;
}

export interface EvaluatedResultsRelease {
  id: string;
  organizationId: string;
  title: string;
  releaseKey: string | null;
  origin: string;
  contentPieceId: string | null;
  campaignId: string | null;
  manualLocked: boolean;
  publishedAt: string;
  platforms: string[];
  formats: ResultsFormat[];
  tags: string[];
  adaptationCount: number;
  totalViewsOrReach: number | null;
  totalEngagements: number | null;
  totalLinkClicks: number;
  bestVerdict: ResultsVerdict;
  bestRatioToMedian: number | null;
  lastRepublishedPieceId: string | null;
  lastRepublishedAt: string | null;
  adaptations: EvaluatedResultsPost[];
}

export interface ReleaseMergeSuggestion {
  anchorPostId: string;
  candidatePostId: string;
  candidateReleaseGroupId: string | null;
  similarityScore: number;
  hoursApart: number;
  suggestedTitle: string;
}

export interface FormatPerformanceSummary {
  format: ResultsFormat;
  postCount: number;
  comparableCount: number;
  medianPrimaryMetric: number | null;
  aboveNormCount: number;
  aboveNormShare: number | null;
  medianEngagementRate: number | null;
}

export interface TagPerformanceSummary {
  tag: string;
  postCount: number;
  comparableCount: number;
  medianPrimaryMetric: number | null;
  aboveNormCount: number;
  aboveNormShare: number | null;
  medianEngagementRate: number | null;
}

export type EvergreenCandidateBucket =
  | 'proven_hit'
  | 'high_engagement_low_reach';

export type EvergreenRecommendationAction =
  | 'repackage_format'
  | 'relaunch_new_hook';

export interface EvergreenRepublishCandidate {
  bucket: EvergreenCandidateBucket;
  recommendation: EvergreenRecommendationAction;
  ageDays: number;
  post: EvaluatedResultsPost;
}

export interface ResultsChannelStripItem {
  id: string;
  name: string;
  platform: string;
  picture: string | null;
  status: 'connected' | 'needs_reconnect' | 'disabled' | 'setup_incomplete';
  followers: number | null;
  followersDelta: number | null;
  periodViewsOrReach: number | null;
  periodInteractions: number | null;
  publishedCount: number;
  baselineStatus: ResultsBaselineStatus;
  lastSyncedAt: string | null;
}

export interface ResultsFailedPostItem {
  id: string;
  group: string;
  publishDate: string;
  integrationId: string;
  channelName: string;
  platform: string;
  excerpt: string;
  reason: string;
}

export interface ResultsHealthSummary {
  requiresAttention: boolean;
  failedPostsCount: number;
  failedPosts: ResultsFailedPostItem[];
  failureReasons: Array<{ reason: string; count: number }>;
  reconnectChannels: Array<{ id: string; name: string; platform: string }>;
  disabledChannels: Array<{ id: string; name: string; platform: string }>;
}

export interface ResultsDailyPoint {
  date: string;
  views: number;
  interactions: number;
  clicks: number;
  postsPublished: number;
  byPlatform: Record<string, number>;
}

export interface ResultsOverviewResponse {
  period: { days: number; from: string; to: string };
  totals: {
    viewsOrReach: number | null;
    engagements: number | null;
    linkClicks: number;
    followersTotal: number | null;
    followersDelta: number | null;
    publishedPosts: number;
    comparablePosts: number;
    aboveNormPosts: number;
    aboveNormShare: number | null;
  };
  daily: ResultsDailyPoint[];
  channels: ResultsChannelStripItem[];
  health: ResultsHealthSummary;
}
