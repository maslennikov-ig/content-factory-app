export type ResultsFormat =
  | 'short_video'
  | 'long_video'
  | 'post'
  | 'carousel'
  | 'thread'
  | 'story';

export type ResultsVerdict =
  | 'viral'
  | 'above_norm'
  | 'norm'
  | 'below_norm'
  | 'collecting'
  | 'policy_restricted';

export type ResultsBaselineStatus =
  | 'ready'
  | 'collecting'
  | 'policy_restricted';

export type ResultsPrimaryMetricKind = 'views' | 'reach' | 'interactions';

export type ResultsSurfaceState =
  | 'loading'
  | 'empty'
  | 'default'
  | 'selected'
  | 'error'
  | 'disabled'
  | 'restricted'
  | 'long-content';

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
  failedPosts?: ResultsFailedPostItem[];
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
    comparablePosts?: number;
    aboveNormPosts: number;
    aboveNormShare: number | null;
  };
  daily: ResultsDailyPoint[];
  channels: ResultsChannelStripItem[];
  health: ResultsHealthSummary;
}

export interface ResultsInsightsModel {
  formats: FormatPerformanceSummary[];
  tags: TagPerformanceSummary[];
  evergreen: {
    minAgeDays: number;
    maxAgeDays: number | null;
    provenHits: EvergreenRepublishCandidate[];
    highEngagementLowReach: EvergreenRepublishCandidate[];
  };
}

export function resolveResultsSurfaceState(input: {
  isLoading: boolean;
  error?: unknown;
  restricted?: boolean;
  overview?: ResultsOverviewResponse | null;
  selectedId?: string | null;
}): ResultsSurfaceState {
  if (input.restricted) return 'restricted';
  if (input.isLoading) return 'loading';
  if (input.error || !input.overview) return 'error';
  if (input.overview.channels.length === 0) return 'empty';
  const allInactive = input.overview.channels.every(
    (c) => c.status === 'disabled' || c.status === 'needs_reconnect'
  );
  if (allInactive && input.overview.totals.publishedPosts === 0) {
    return 'disabled';
  }
  if (input.selectedId) return 'selected';
  return 'default';
}

export function formatMetricNumber(
  value: number | null | undefined,
  locale: 'ru' | 'en' = 'ru'
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return new Intl.NumberFormat(locale === 'ru' ? 'ru-RU' : 'en-US').format(
    Math.round(value)
  );
}

export function formatSignedDelta(
  value: number | null | undefined,
  locale: 'ru' | 'en' = 'ru'
): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  const abs = new Intl.NumberFormat(locale === 'ru' ? 'ru-RU' : 'en-US').format(
    Math.abs(Math.round(value))
  );
  if (value > 0) return `+${abs}`;
  if (value < 0) return `−${abs}`;
  return '0';
}

export function formatRatioMultiplier(
  ratio: number | null | undefined
): string | null {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) {
    return null;
  }
  const rounded = ratio >= 10 ? ratio.toFixed(0) : ratio.toFixed(1);
  return `${rounded}×`;
}

export function formatPercentValue(
  fraction: number | null | undefined
): string {
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) {
    return '—';
  }
  return `${(fraction * 100).toFixed(1)}%`;
}

export function formatRatePer1k(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) {
    return '—';
  }
  return `${rate.toFixed(1)}/1k`;
}

export const RESULTS_STALE_AFTER_MS = 15 * 60 * 1_000;

export function getLatestChannelSyncAt(
  channels: readonly ResultsChannelStripItem[]
): string | null {
  let latestMs = Number.NEGATIVE_INFINITY;
  let latestIso: string | null = null;
  for (const ch of channels) {
    if (!ch.lastSyncedAt) continue;
    const ms = Date.parse(ch.lastSyncedAt);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latestIso = ch.lastSyncedAt;
    }
  }
  return latestIso;
}

export function hasStaleConnectedChannel(
  channels: readonly ResultsChannelStripItem[],
  nowMs: number,
  staleAfterMs = RESULTS_STALE_AFTER_MS
): boolean {
  return channels.some((ch) => {
    if (ch.status !== 'connected') return false;
    if (!ch.lastSyncedAt) return true;
    const syncedMs = Date.parse(ch.lastSyncedAt);
    if (!Number.isFinite(syncedMs)) return true;
    return nowMs - syncedMs >= staleAfterMs;
  });
}

export function formatRelativeSyncTime(
  iso: string | null | undefined,
  locale: 'ru' | 'en' = 'ru',
  referenceNow?: Date | string | null
): string | null {
  if (!iso) return null;
  const dtMs = Date.parse(iso);
  if (!Number.isFinite(dtMs)) return null;
  const refMs =
    referenceNow instanceof Date
      ? referenceNow.getTime()
      : typeof referenceNow === 'string'
        ? Date.parse(referenceNow)
        : Date.now();
  if (!Number.isFinite(refMs)) return null;
  const diffMs = Math.max(0, refMs - dtMs);
  if (diffMs < 60_000) {
    return locale === 'ru' ? 'только что' : 'just now';
  }
  if (diffMs < 3_600_000) {
    const mins = Math.floor(diffMs / 60_000);
    return locale === 'ru' ? `${mins} мин назад` : `${mins}m ago`;
  }
  if (diffMs < 86_400_000) {
    const hrs = Math.floor(diffMs / 3_600_000);
    return locale === 'ru' ? `${hrs} ч назад` : `${hrs}h ago`;
  }
  return formatShortDate(iso, locale);
}

export function formatShortDate(
  iso: string,
  locale: 'ru' | 'en' = 'ru'
): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-US', {
    day: '2-digit',
    month: '2-digit',
  }).format(dt);
}

const PLATFORM_DISPLAY_NAMES_RU: Record<string, string> = {
  telegram: 'Telegram',
  youtube: 'YouTube',
  instagram: 'Instagram',
  'instagram-standalone': 'Instagram',
  tiktok: 'TikTok',
  threads: 'Threads',
  vk: 'ВКонтакте',
  'linkedin-page': 'LinkedIn (страница)',
  linkedin: 'LinkedIn',
  x: 'X',
  facebook: 'Facebook',
};

const PLATFORM_DISPLAY_NAMES_EN: Record<string, string> = {
  telegram: 'Telegram',
  youtube: 'YouTube',
  instagram: 'Instagram',
  'instagram-standalone': 'Instagram (Direct)',
  tiktok: 'TikTok',
  threads: 'Threads',
  vk: 'VK',
  'linkedin-page': 'LinkedIn Page',
  linkedin: 'LinkedIn',
  x: 'X',
  facebook: 'Facebook',
};

export function formatPlatformDisplayName(
  platform: string,
  locale: 'ru' | 'en' = 'ru'
): string {
  const key = platform.trim().toLowerCase();
  const dict =
    locale === 'ru' ? PLATFORM_DISPLAY_NAMES_RU : PLATFORM_DISPLAY_NAMES_EN;
  return dict[key] ?? platform;
}

export function buildCalendarWeekHref(publishDateIso: string): string {
  const dt = new Date(publishDateIso);
  if (Number.isNaN(dt.getTime())) {
    return '/launches';
  }
  const day = dt.getUTCDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = new Date(
    Date.UTC(
      dt.getUTCFullYear(),
      dt.getUTCMonth(),
      dt.getUTCDate() + diffToMonday
    )
  );
  const sunday = new Date(
    Date.UTC(
      monday.getUTCFullYear(),
      monday.getUTCMonth(),
      monday.getUTCDate() + 6
    )
  );
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return `/launches?display=week&startDate=${fmt(monday)}&endDate=${fmt(sunday)}`;
}

export function formatFailedPostDateTime(
  iso: string,
  locale: 'ru' | 'en' = 'ru'
): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 16);
  return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-US', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(dt);
}
