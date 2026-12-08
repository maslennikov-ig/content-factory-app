import { interquartileRange, median, quantile } from 'simple-statistics';
import {
  emptyRawPostMetrics,
  RESULTS_FORMATS,
  type EvaluatedResultsPost,
  type EvaluatedResultsRelease,
  type EvergreenRepublishCandidate,
  type FormatPerformanceSummary,
  type RawPostMetricsReading,
  type ReleaseMergeSuggestion,
  type ResultsAgeBucket,
  type ResultsBaselineStatus,
  type ResultsFormat,
  type ResultsPrimaryMetricKind,
  type ResultsTrajectoryPoints,
  type ResultsVerdict,
  type TagPerformanceSummary,
} from './results.types';

export const MIN_BASELINE_SAMPLE_SIZE = 5;
export const MAX_BASELINE_WINDOW_POSTS = 30;

export interface StoredPostForEvaluation {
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
  publishedAt: Date;
  tags: string[];
  contentPieceId: string | null;
  releaseGroupId: string | null;
  releaseTitle: string | null;
  lastRepublishedPieceId: string | null;
  lastRepublishedAt: Date | null;
  linkClicks: number;
  snapshotsByBucket: Partial<Record<ResultsAgeBucket, RawPostMetricsReading>>;
}

export interface ChannelFormatBaseline {
  key: string;
  integrationId: string;
  format: ResultsFormat;
  metricKind: ResultsPrimaryMetricKind;
  status: ResultsBaselineStatus;
  sampleSize: number;
  medianValue: number | null;
  iqrValue: number | null;
  q75SaveRate: number | null;
  q75ShareRate: number | null;
  q75EngagementRate: number | null;
}

/**
 * Determines which snapshot buckets (`24h | 72h | 7d | 30d | latest`) should be written
 * for an observation at `observedAt` on a post published at `publishedAt`.
 * Historical milestone buckets freeze once written so older readings never get overwritten by 60d totals.
 */
export function resolveAgeBucketsToWrite(
  publishedAt: Date,
  observedAt: Date,
  existingBuckets: ReadonlySet<string>
): ResultsAgeBucket[] {
  const buckets: ResultsAgeBucket[] = ['latest'];
  const ageMs = observedAt.getTime() - publishedAt.getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0) {
    return buckets;
  }
  const ageHours = ageMs / (1_000 * 60 * 60);
  const ageDays = ageHours / 24;

  if (!existingBuckets.has('24h') && ageHours >= 18 && ageHours <= 48) {
    buckets.push('24h');
  }
  if (!existingBuckets.has('72h') && ageHours >= 60 && ageHours <= 120) {
    buckets.push('72h');
  }
  if (!existingBuckets.has('7d') && ageDays >= 5.5 && ageDays <= 11) {
    buckets.push('7d');
  }
  if (!existingBuckets.has('30d') && ageDays >= 25 && ageDays <= 45) {
    buckets.push('30d');
  }
  return buckets;
}

/**
 * Picks the honest primary attention metric for a post:
 * - `views` when non-null
 * - `reach` when `views === null` and `reach !== null`
 * - `interactions` (sum of known non-null engagements + tracked link clicks) ONLY when both `views` and `reach` are `null`
 *   (e.g. private Telegram channels where Bot API provides reactions/comments and tracked links provide clicks, while views are honestly null).
 */
export function resolvePrimaryMetric(
  reading: RawPostMetricsReading | undefined,
  linkClicks = 0,
  options?: { allowsInteractionsFallback?: boolean }
): { kind: ResultsPrimaryMetricKind; value: number | null } {
  const allowsInteractions = options?.allowsInteractionsFallback ?? true;
  if (!reading) {
    return allowsInteractions && linkClicks > 0
      ? { kind: 'interactions', value: linkClicks }
      : { kind: 'views', value: null };
  }
  if (reading.views !== null && Number.isFinite(reading.views)) {
    return { kind: 'views', value: reading.views };
  }
  if (reading.reach !== null && Number.isFinite(reading.reach)) {
    return { kind: 'reach', value: reading.reach };
  }
  if (allowsInteractions) {
    const eng = sumKnownEngagements(reading);
    if (eng !== null || linkClicks > 0) {
      return { kind: 'interactions', value: (eng ?? 0) + linkClicks };
    }
  }
  return { kind: 'views', value: null };
}

const VIEWS_PRIMARY_PLATFORMS = new Set([
  'youtube',
  'instagram',
  'instagram-standalone',
  'tiktok',
  'threads',
  'vk',
  'linkedin-page',
]);

function isPublicTelegramPostUrl(externalUrl: string | null | undefined): boolean {
  if (!externalUrl) return false;
  return /^https:\/\/t\.me\/(?!c\/)[a-zA-Z][a-zA-Z0-9_]{3,31}\/\d+\/?$/i.test(
    externalUrl.trim()
  );
}

/**
 * Sums known engagement counters (`likes`, `comments`, `shares`, `saves`, `reactions`).
 * If ALL 5 counters are `null`, returns `null` (never `0`!).
 */
export function sumKnownEngagements(
  reading: RawPostMetricsReading | undefined
): number | null {
  if (!reading) return null;
  const parts = [
    reading.likes,
    reading.comments,
    reading.shares,
    reading.saves,
    reading.reactions,
  ].filter((v): v is number => v !== null && Number.isFinite(v));
  if (!parts.length) return null;
  return parts.reduce((sum, v) => sum + v, 0);
}

export function computeDepthSignals(reading: RawPostMetricsReading): {
  saveRatePer1k: number | null;
  shareRatePer1k: number | null;
  engagementCount: number | null;
  engagementRate: number | null;
} {
  const engagementCount = sumKnownEngagements(reading);
  const base = reading.views ?? reading.reach;
  if (base === null || !Number.isFinite(base) || base <= 0) {
    return {
      saveRatePer1k: null,
      shareRatePer1k: null,
      engagementCount,
      engagementRate: null,
    };
  }
  const saveRatePer1k =
    reading.saves !== null ? (reading.saves / base) * 1_000 : null;
  const shareRatePer1k =
    reading.shares !== null ? (reading.shares / base) * 1_000 : null;
  const engagementRate =
    engagementCount !== null ? engagementCount / base : null;
  return {
    saveRatePer1k,
    shareRatePer1k,
    engagementCount,
    engagementRate,
  };
}

export function classifyVerdictFromRatio(
  ratioToMedian: number | null,
  baselineStatus: ResultsBaselineStatus
): ResultsVerdict {
  if (baselineStatus === 'policy_restricted') return 'policy_restricted';
  if (baselineStatus === 'collecting' || ratioToMedian === null || !Number.isFinite(ratioToMedian)) {
    return 'collecting';
  }
  if (ratioToMedian >= 5) return 'viral';
  if (ratioToMedian >= 2) return 'above_norm';
  if (ratioToMedian >= 0.6) return 'norm';
  return 'below_norm';
}

const VERDICT_RANK: Record<ResultsVerdict, number> = {
  viral: 5,
  above_norm: 4,
  norm: 3,
  below_norm: 2,
  collecting: 1,
  policy_restricted: 0,
};

function baselineGroupKey(
  integrationId: string,
  format: ResultsFormat,
  metricKind: ResultsPrimaryMetricKind
): string {
  return `${integrationId}::${format}::${metricKind}`;
}

export interface EvaluatePostsOptions {
  /**
   * Set of YouTube `integrationId`s that hold a currently active, verified
   * `YouTubeAnalyticsGrantV1` (`youtubeDerivationPermitted === true`).
   * Any YouTube channel NOT in this set gets raw counters only, with derived ratios & verdicts fenced to `null` / `'policy_restricted'`.
   */
  permittedYoutubeChannelIds?: ReadonlySet<string>;
}

/**
 * Computes channel+format medians, IQRs, and 75th-percentile depth thresholds using `simple-statistics`,
 * then evaluates every post in a single organization.
 */
export function evaluateOrganizationPosts(
  posts: readonly StoredPostForEvaluation[],
  options: EvaluatePostsOptions = {}
): {
  posts: EvaluatedResultsPost[];
  baselines: Map<string, ChannelFormatBaseline>;
} {
  const permittedYoutube = options.permittedYoutubeChannelIds ?? new Set<string>();

  // Sort newest first so baseline takes the latest 15-30 comparable publications
  const sortedNewest = [...posts].sort(
    (a, b) => b.publishedAt.getTime() - a.publishedAt.getTime()
  );

  const groupedSamples = new Map<
    string,
    {
      integrationId: string;
      platform: string;
      format: ResultsFormat;
      metricKind: ResultsPrimaryMetricKind;
      values: number[];
      saveRates: number[];
      shareRates: number[];
      engagementRates: number[];
    }
  >();

  const channelsWithKnownViewsOrPublicTg = new Set<string>();
  for (const post of sortedNewest) {
    const latest = post.snapshotsByBucket.latest;
    if (
      VIEWS_PRIMARY_PLATFORMS.has(post.platform) ||
      (latest && (latest.views !== null || latest.reach !== null)) ||
      (post.platform === 'telegram' && isPublicTelegramPostUrl(post.externalUrl))
    ) {
      channelsWithKnownViewsOrPublicTg.add(post.integrationId);
    }
  }

  for (const post of sortedNewest) {
    const latest = post.snapshotsByBucket.latest ?? emptyRawPostMetrics();
    const allowsInteractionsFallback =
      !channelsWithKnownViewsOrPublicTg.has(post.integrationId);
    const primary = resolvePrimaryMetric(latest, post.linkClicks, {
      allowsInteractionsFallback,
    });
    const key = baselineGroupKey(post.integrationId, post.format, primary.kind);
    let group = groupedSamples.get(key);
    if (!group) {
      group = {
        integrationId: post.integrationId,
        platform: post.platform,
        format: post.format,
        metricKind: primary.kind,
        values: [],
        saveRates: [],
        shareRates: [],
        engagementRates: [],
      };
      groupedSamples.set(key, group);
    }
    if (
      primary.value !== null &&
      group.values.length < MAX_BASELINE_WINDOW_POSTS
    ) {
      group.values.push(primary.value);
      const depth = computeDepthSignals(latest);
      if (depth.saveRatePer1k !== null) group.saveRates.push(depth.saveRatePer1k);
      if (depth.shareRatePer1k !== null) group.shareRates.push(depth.shareRatePer1k);
      if (depth.engagementRate !== null) group.engagementRates.push(depth.engagementRate);
    }
  }

  const baselines = new Map<string, ChannelFormatBaseline>();
  for (const [key, group] of groupedSamples.entries()) {
    if (
      group.platform === 'youtube' &&
      !permittedYoutube.has(group.integrationId)
    ) {
      baselines.set(key, {
        key,
        integrationId: group.integrationId,
        format: group.format,
        metricKind: group.metricKind,
        status: 'policy_restricted',
        sampleSize: group.values.length,
        medianValue: null,
        iqrValue: null,
        q75SaveRate: null,
        q75ShareRate: null,
        q75EngagementRate: null,
      });
      continue;
    }

    if (group.values.length < MIN_BASELINE_SAMPLE_SIZE) {
      baselines.set(key, {
        key,
        integrationId: group.integrationId,
        format: group.format,
        metricKind: group.metricKind,
        status: 'collecting',
        sampleSize: group.values.length,
        medianValue: null,
        iqrValue: null,
        q75SaveRate: null,
        q75ShareRate: null,
        q75EngagementRate: null,
      });
      continue;
    }

    const med = median(group.values);
    const iqr = interquartileRange(group.values);
    baselines.set(key, {
      key,
      integrationId: group.integrationId,
      format: group.format,
      metricKind: group.metricKind,
      status: 'ready',
      sampleSize: group.values.length,
      medianValue: med,
      iqrValue: iqr,
      q75SaveRate:
        group.saveRates.length >= MIN_BASELINE_SAMPLE_SIZE
          ? quantile(group.saveRates, 0.75)
          : null,
      q75ShareRate:
        group.shareRates.length >= MIN_BASELINE_SAMPLE_SIZE
          ? quantile(group.shareRates, 0.75)
          : null,
      q75EngagementRate:
        group.engagementRates.length >= MIN_BASELINE_SAMPLE_SIZE
          ? quantile(group.engagementRates, 0.75)
          : null,
    });
  }

  const evaluated: EvaluatedResultsPost[] = sortedNewest.map((post) => {
    const latest = post.snapshotsByBucket.latest ?? emptyRawPostMetrics();
    const allowsInteractionsFallback =
      !channelsWithKnownViewsOrPublicTg.has(post.integrationId);
    const primary = resolvePrimaryMetric(latest, post.linkClicks, {
      allowsInteractionsFallback,
    });
    const key = baselineGroupKey(post.integrationId, post.format, primary.kind);
    const isYoutubeRestricted =
      post.platform === 'youtube' && !permittedYoutube.has(post.integrationId);

    const baseline = baselines.get(key) ?? {
      key,
      integrationId: post.integrationId,
      format: post.format,
      metricKind: primary.kind,
      status: isYoutubeRestricted ? 'policy_restricted' : 'collecting',
      sampleSize: 0,
      medianValue: null,
      iqrValue: null,
      q75SaveRate: null,
      q75ShareRate: null,
      q75EngagementRate: null,
    };

    const depth = computeDepthSignals(latest);
    const trajectoryValue = (bucket: ResultsAgeBucket): number | null => {
      const snap = post.snapshotsByBucket[bucket];
      if (!snap) return null;
      if (primary.kind === 'views') return snap.views;
      if (primary.kind === 'reach') return snap.reach;
      return sumKnownEngagements(snap);
    };

    const trajectory: ResultsTrajectoryPoints = {
      h24: trajectoryValue('24h'),
      h72: trajectoryValue('72h'),
      d7: trajectoryValue('7d'),
      d30: trajectoryValue('30d'),
      latest: primary.value,
    };

    let ratioToMedian: number | null = null;
    if (
      !isYoutubeRestricted &&
      baseline.status === 'ready' &&
      baseline.medianValue !== null &&
      baseline.medianValue > 0 &&
      primary.value !== null
    ) {
      ratioToMedian = Number((primary.value / baseline.medianValue).toFixed(3));
    } else if (
      !isYoutubeRestricted &&
      baseline.status === 'ready' &&
      baseline.medianValue === 0 &&
      primary.value === 0
    ) {
      ratioToMedian = 1;
    }

    const effectiveBaselineStatus: ResultsBaselineStatus = isYoutubeRestricted
      ? 'policy_restricted'
      : baseline.status === 'ready' && baseline.medianValue === 0 && (primary.value ?? 0) > 0
        ? 'collecting'
        : baseline.status;

    const verdict = classifyVerdictFromRatio(
      ratioToMedian,
      effectiveBaselineStatus
    );

    return {
      id: post.id,
      organizationId: post.organizationId,
      integrationId: post.integrationId,
      channelName: post.channelName,
      platform: post.platform,
      postId: post.postId,
      externalPostId: post.externalPostId,
      source: post.source,
      format: post.format,
      title: post.title,
      excerpt: post.excerpt,
      externalUrl: post.externalUrl,
      publishedAt: post.publishedAt.toISOString(),
      tags: post.tags,
      contentPieceId: post.contentPieceId,
      releaseGroupId: post.releaseGroupId,
      releaseTitle: post.releaseTitle,
      lastRepublishedPieceId: post.lastRepublishedPieceId,
      lastRepublishedAt: post.lastRepublishedAt
        ? post.lastRepublishedAt.toISOString()
        : null,
      primaryMetricKind: primary.kind,
      primaryMetricValue: primary.value,
      baselineStatus: effectiveBaselineStatus,
      baselineMedian: isYoutubeRestricted ? null : baseline.medianValue,
      baselineIqr: isYoutubeRestricted ? null : baseline.iqrValue,
      baselineSampleSize: baseline.sampleSize,
      ratioToMedian,
      verdict,
      metrics: latest,
      linkClicks: post.linkClicks,
      saveRatePer1k: isYoutubeRestricted ? null : depth.saveRatePer1k,
      shareRatePer1k: isYoutubeRestricted ? null : depth.shareRatePer1k,
      engagementCount: isYoutubeRestricted ? null : depth.engagementCount,
      engagementRate: isYoutubeRestricted ? null : depth.engagementRate,
      trajectory,
    };
  });

  return { posts: evaluated, baselines };
}

export interface ReleaseGroupMetaInput {
  id: string;
  organizationId: string;
  title: string;
  releaseKey: string | null;
  origin: string;
  contentPieceId: string | null;
  campaignId: string | null;
  manualLocked: boolean;
  lastRepublishedPieceId: string | null;
  lastRepublishedAt: Date | null;
}

export function aggregateEvaluatedReleases(
  groups: readonly ReleaseGroupMetaInput[],
  evaluatedPosts: readonly EvaluatedResultsPost[]
): EvaluatedResultsRelease[] {
  const byGroup = new Map<string, EvaluatedResultsPost[]>();
  for (const post of evaluatedPosts) {
    if (!post.releaseGroupId) continue;
    const arr = byGroup.get(post.releaseGroupId) ?? [];
    arr.push(post);
    byGroup.set(post.releaseGroupId, arr);
  }

  const out: EvaluatedResultsRelease[] = [];
  for (const group of groups) {
    const adaptations = byGroup.get(group.id) ?? [];
    if (!adaptations.length) continue;

    const sortedAdaptations = [...adaptations].sort(
      (a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt)
    );
    const aggregatableAdaptations = sortedAdaptations.filter(
      (a) => a.baselineStatus !== 'policy_restricted'
    );
    const knownViews = aggregatableAdaptations
      .map((a) => a.metrics.views ?? a.metrics.reach)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const knownEngagements = aggregatableAdaptations
      .map((a) => a.engagementCount)
      .filter((v): v is number => v !== null && Number.isFinite(v));

    let bestVerdict: ResultsVerdict = 'collecting';
    let bestRatioToMedian: number | null = null;
    for (const adaptation of sortedAdaptations) {
      if (VERDICT_RANK[adaptation.verdict] > VERDICT_RANK[bestVerdict]) {
        bestVerdict = adaptation.verdict;
      }
      if (
        adaptation.ratioToMedian !== null &&
        (bestRatioToMedian === null || adaptation.ratioToMedian > bestRatioToMedian)
      ) {
        bestRatioToMedian = adaptation.ratioToMedian;
      }
    }
    if (
      sortedAdaptations.every((a) => a.verdict === 'policy_restricted')
    ) {
      bestVerdict = 'policy_restricted';
    }

    out.push({
      id: group.id,
      organizationId: group.organizationId,
      title:
        group.title ||
        sortedAdaptations.find((a) => a.title)?.title ||
        sortedAdaptations.find((a) => a.excerpt)?.excerpt ||
        group.id,
      releaseKey: group.releaseKey,
      origin: group.origin,
      contentPieceId:
        group.contentPieceId ??
        sortedAdaptations.find((a) => a.contentPieceId)?.contentPieceId ??
        null,
      campaignId: group.campaignId,
      manualLocked: group.manualLocked,
      publishedAt: sortedAdaptations[sortedAdaptations.length - 1].publishedAt,
      platforms: [...new Set(sortedAdaptations.map((a) => a.platform))],
      formats: [...new Set(sortedAdaptations.map((a) => a.format))],
      tags: [...new Set(sortedAdaptations.flatMap((a) => a.tags))],
      adaptationCount: sortedAdaptations.length,
      totalViewsOrReach: knownViews.length
        ? knownViews.reduce((s, v) => s + v, 0)
        : null,
      totalEngagements: knownEngagements.length
        ? knownEngagements.reduce((s, v) => s + v, 0)
        : null,
      totalLinkClicks: sortedAdaptations.reduce((s, a) => s + a.linkClicks, 0),
      bestVerdict,
      bestRatioToMedian,
      lastRepublishedPieceId: group.lastRepublishedPieceId,
      lastRepublishedAt: group.lastRepublishedAt
        ? group.lastRepublishedAt.toISOString()
        : null,
      adaptations: sortedAdaptations,
    });
  }

  return out.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'how', 'why', 'what', 'your', 'you', 'are', 'our',
  'как', 'что', 'это', 'для', 'или', 'при', 'все', 'про', 'без', 'над', 'под', 'где', 'когда', 'почему', 'мы', 'вы',
]);

function tokenizeForSimilarity(text: string | null | undefined): Set<string> {
  if (!text) return new Set();
  const tokens = text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !STOPWORDS.has(tok));
  return new Set(tokens);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const tok of a) {
    if (b.has(tok)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Auto-suggests cross-channel merge candidates for ungrouped posts within the same organization
 * based on temporal proximity (`<= 72h`) and title/hook similarity (`>= 0.35`).
 */
export function suggestReleaseMergeCandidates(
  posts: readonly EvaluatedResultsPost[],
  maxSuggestions = 12
): ReleaseMergeSuggestion[] {
  const ungrouped = posts.filter((p) => !p.releaseGroupId);
  if (!ungrouped.length || posts.length < 2) return [];

  const tokensCache = new Map<string, Set<string>>();
  for (const p of posts) {
    tokensCache.set(p.id, tokenizeForSimilarity(`${p.title || ''} ${p.excerpt || ''}`));
  }

  const seenPairs = new Set<string>();
  const suggestions: ReleaseMergeSuggestion[] = [];

  for (const anchor of ungrouped) {
    const anchorTokens = tokensCache.get(anchor.id);
    if (!anchorTokens || anchorTokens.size < 2) continue;
    const anchorMs = Date.parse(anchor.publishedAt);

    for (const candidate of posts) {
      if (
        candidate.id === anchor.id ||
        candidate.organizationId !== anchor.organizationId ||
        candidate.integrationId === anchor.integrationId
      ) {
        continue;
      }
      const pairKey = [anchor.id, candidate.id].sort().join('::');
      if (seenPairs.has(pairKey)) continue;

      const hoursApart = Math.abs(Date.parse(candidate.publishedAt) - anchorMs) / (1_000 * 60 * 60);
      if (!Number.isFinite(hoursApart) || hoursApart > 72) continue;

      const candidateTokens = tokensCache.get(candidate.id);
      if (!candidateTokens || candidateTokens.size < 2) continue;

      const score = jaccardSimilarity(anchorTokens, candidateTokens);
      if (score >= 0.35) {
        seenPairs.add(pairKey);
        suggestions.push({
          anchorPostId: anchor.id,
          candidatePostId: candidate.id,
          candidateReleaseGroupId: candidate.releaseGroupId,
          similarityScore: Number(score.toFixed(2)),
          hoursApart: Math.round(hoursApart * 10) / 10,
          suggestedTitle:
            anchor.title ||
            candidate.title ||
            anchor.excerpt?.slice(0, 80) ||
            'Cross-platform release',
        });
      }
    }
  }

  return suggestions
    .sort((a, b) => b.similarityScore - a.similarityScore || a.hoursApart - b.hoursApart)
    .slice(0, maxSuggestions);
}

/**
 * Aggregates performance breakdowns across platform formats and workspace-defined custom tags.
 * Zero hardcoded rubrics or channel names.
 */
export function computeFormatsAndTagsInsights(
  posts: readonly EvaluatedResultsPost[]
): {
  formats: FormatPerformanceSummary[];
  tags: TagPerformanceSummary[];
} {
  const summarizeGroup = (subset: readonly EvaluatedResultsPost[]) => {
    const primaryValues = subset
      .filter((p) => p.baselineStatus !== 'policy_restricted')
      .map((p) => p.primaryMetricValue)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const comparable = subset.filter(
      (p) =>
        p.verdict === 'viral' ||
        p.verdict === 'above_norm' ||
        p.verdict === 'norm' ||
        p.verdict === 'below_norm'
    );
    const aboveNormCount = comparable.filter(
      (p) => p.verdict === 'viral' || p.verdict === 'above_norm'
    ).length;
    const ers = subset
      .map((p) => p.engagementRate)
      .filter((v): v is number => v !== null && Number.isFinite(v));

    return {
      postCount: subset.length,
      comparableCount: comparable.length,
      medianPrimaryMetric: primaryValues.length ? median(primaryValues) : null,
      aboveNormCount,
      aboveNormShare:
        comparable.length > 0
          ? Number((aboveNormCount / comparable.length).toFixed(3))
          : null,
      medianEngagementRate: ers.length ? Number(median(ers).toFixed(4)) : null,
    };
  };

  const byFormat = new Map<ResultsFormat, EvaluatedResultsPost[]>();
  const byTag = new Map<string, EvaluatedResultsPost[]>();

  for (const post of posts) {
    if ((RESULTS_FORMATS as readonly string[]).includes(post.format)) {
      const fArr = byFormat.get(post.format) ?? [];
      fArr.push(post);
      byFormat.set(post.format, fArr);
    }
    for (const rawTag of post.tags) {
      const clean = rawTag.trim();
      if (!clean || clean.startsWith('_cf')) continue;
      const tArr = byTag.get(clean) ?? [];
      tArr.push(post);
      byTag.set(clean, tArr);
    }
  }

  const formats: FormatPerformanceSummary[] = [...byFormat.entries()]
    .map(([format, subset]) => ({
      format,
      ...summarizeGroup(subset),
    }))
    .sort(
      (a, b) =>
        (b.aboveNormShare ?? -1) - (a.aboveNormShare ?? -1) ||
        b.postCount - a.postCount
    );

  const tags: TagPerformanceSummary[] = [...byTag.entries()]
    .map(([tag, subset]) => ({
      tag,
      ...summarizeGroup(subset),
    }))
    .sort(
      (a, b) =>
        (b.aboveNormShare ?? -1) - (a.aboveNormShare ?? -1) ||
        b.postCount - a.postCount
    );

  return { formats, tags };
}

export interface SelectEvergreenOptions {
  now?: Date;
  minAgeDays?: number;
  maxAgeDays?: number | null;
  cooldownDays?: number;
  limitPerBucket?: number;
}

/**
 * Selects Evergreen 60–90+ day republish candidates into 2 clear SaaS buckets:
 * 1. `proven_hit` (`>= 2x` channel median): repackage or republish for fresh reach.
 * 2. `high_engagement_low_reach` (`< 1x` channel median, but Save rate, Share rate, or ER in channel top quartile `>= p75`):
 *    relaunch with a stronger hook/cover.
 * Excludes posts republished within `cooldownDays` (default 45d) or whose piece/release had a fresh publication within `cooldownDays`.
 */
export function selectEvergreenRepublishCandidates(
  posts: readonly EvaluatedResultsPost[],
  baselines: ReadonlyMap<string, ChannelFormatBaseline>,
  options: SelectEvergreenOptions = {}
): {
  provenHits: EvergreenRepublishCandidate[];
  highEngagementLowReach: EvergreenRepublishCandidate[];
} {
  const nowMs = (options.now ?? new Date()).getTime();
  const minAgeDays = Math.max(14, options.minAgeDays ?? 60);
  const maxAgeDays = options.maxAgeDays ?? null;
  const cooldownMs = Math.max(1, options.cooldownDays ?? 45) * 24 * 60 * 60 * 1_000;
  const limit = Math.max(1, options.limitPerBucket ?? 20);

  // Track recent activity on the same ContentPiece or releaseGroupId so recently relaunched topics are excluded.
  const recentPieceIds = new Set<string>();
  const recentReleaseIds = new Set<string>();
  for (const post of posts) {
    const pubMs = Date.parse(post.publishedAt);
    if (Number.isFinite(pubMs) && nowMs - pubMs < cooldownMs) {
      if (post.contentPieceId) recentPieceIds.add(post.contentPieceId);
      if (post.releaseGroupId) recentReleaseIds.add(post.releaseGroupId);
    }
    if (post.lastRepublishedAt) {
      const repMs = Date.parse(post.lastRepublishedAt);
      if (Number.isFinite(repMs) && nowMs - repMs < cooldownMs) {
        if (post.contentPieceId) recentPieceIds.add(post.contentPieceId);
        if (post.releaseGroupId) recentReleaseIds.add(post.releaseGroupId);
      }
    }
  }

  const provenHits: EvergreenRepublishCandidate[] = [];
  const highEngagementLowReach: EvergreenRepublishCandidate[] = [];

  for (const post of posts) {
    if (post.baselineStatus !== 'ready') continue;
    const pubMs = Date.parse(post.publishedAt);
    if (!Number.isFinite(pubMs)) continue;
    const ageDays = Math.floor((nowMs - pubMs) / (24 * 60 * 60 * 1_000));
    if (ageDays < minAgeDays) continue;
    if (maxAgeDays !== null && maxAgeDays >= minAgeDays && ageDays > maxAgeDays) {
      continue;
    }

    if (post.lastRepublishedAt) {
      const repMs = Date.parse(post.lastRepublishedAt);
      if (Number.isFinite(repMs) && nowMs - repMs < cooldownMs) continue;
    }
    if (post.contentPieceId && recentPieceIds.has(post.contentPieceId)) continue;
    if (post.releaseGroupId && recentReleaseIds.has(post.releaseGroupId)) continue;

    if (
      (post.verdict === 'viral' || post.verdict === 'above_norm') &&
      post.ratioToMedian !== null &&
      post.ratioToMedian >= 2
    ) {
      provenHits.push({
        bucket: 'proven_hit',
        recommendation: 'repackage_format',
        ageDays,
        post,
      });
      continue;
    }

    if (post.ratioToMedian !== null && post.ratioToMedian < 1) {
      const bKey = baselineGroupKey(
        post.integrationId,
        post.format,
        post.primaryMetricKind
      );
      const baseline = baselines.get(bKey);
      if (!baseline) continue;
      const topSave =
        post.saveRatePer1k !== null &&
        baseline.q75SaveRate !== null &&
        baseline.q75SaveRate > 0 &&
        post.saveRatePer1k >= baseline.q75SaveRate;
      const topShare =
        post.shareRatePer1k !== null &&
        baseline.q75ShareRate !== null &&
        baseline.q75ShareRate > 0 &&
        post.shareRatePer1k >= baseline.q75ShareRate;
      const topEr =
        post.engagementRate !== null &&
        baseline.q75EngagementRate !== null &&
        baseline.q75EngagementRate > 0 &&
        post.engagementRate >= baseline.q75EngagementRate;

      if (topSave || topShare || topEr) {
        highEngagementLowReach.push({
          bucket: 'high_engagement_low_reach',
          recommendation: 'relaunch_new_hook',
          ageDays,
          post,
        });
      }
    }
  }

  provenHits.sort(
    (a, b) => (b.post.ratioToMedian ?? 0) - (a.post.ratioToMedian ?? 0)
  );
  highEngagementLowReach.sort((a, b) => {
    const scoreOf = (p: EvaluatedResultsPost) =>
      Math.max(
        p.saveRatePer1k ?? 0,
        p.shareRatePer1k ?? 0,
        (p.engagementRate ?? 0) * 1_000
      );
    return scoreOf(b.post) - scoreOf(a.post);
  });

  return {
    provenHits: provenHits.slice(0, limit),
    highEngagementLowReach: highEngagementLowReach.slice(0, limit),
  };
}
