import { isYouTubeDataRestricted } from '../integrations/youtube-data-policy';
import { Injectable, NotFoundException, Optional, BadRequestException } from '@nestjs/common';
import { materialCode } from '@contentfactory/nestjs-libraries/content-intelligence/materials/material-presentation';
import { slopCheck as runSlopCheck } from '@contentfactory/nestjs-libraries/content-intelligence/text-quality/slop-check';
import {
  youtubeDerivationPermitted,
  youtubeGrantId,
  type YouTubeAnalyticsGrantV1,
} from '@contentfactory/nestjs-libraries/content-intelligence/social-factory/measurement/youtube-analytics-grant';
import {
  AnalyticsResultsRepository,
  inferNativePostFormat,
} from './results.repository';
import {
  aggregateEvaluatedReleases,
  computeFormatsAndTagsInsights,
  evaluateOrganizationPosts,
  selectEvergreenRepublishCandidates,
  suggestReleaseMergeCandidates,
  type ChannelFormatBaseline,
  type ReleaseGroupMetaInput,
  type StoredPostForEvaluation,
} from './results-statistics';
import { ResultsSyncService } from './results-sync.service';
import { TrackedLinksService } from './tracked-links.service';
import {
  emptyRawPostMetrics,
  RESULTS_AGE_BUCKETS,
  RESULTS_FORMATS,
  type EvaluatedResultsPost,
  type EvaluatedResultsRelease,
  type EvergreenRepublishCandidate,
  type FormatPerformanceSummary,
  type RawPostMetricsReading,
  type ReleaseMergeSuggestion,
  type ResultsAgeBucket,
  type ResultsBaselineStatus,
  type ResultsChannelStripItem,
  type ResultsDailyPoint,
  type ResultsFailedPostItem,
  type ResultsFormat,
  type ResultsHealthSummary,
  type ResultsOverviewResponse,
  type TagPerformanceSummary,
} from './results.types';

export interface ResultsWindowQuery {
  /** Internal consumers may narrow results before aggregation. */
  excludeRestricted?: boolean;
  days?: number;
  from?: string;
  to?: string;
}

export interface ResultsPostsQuery extends ResultsWindowQuery {
  integrationId?: string;
  platform?: string;
  format?: string;
  tag?: string;
  verdict?: string;
  search?: string;
  sortBy?: 'publishedAt' | 'ratioToMedian' | 'views' | 'engagements' | 'clicks';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface ResultsInsightsQuery extends ResultsWindowQuery {
  minAgeDays?: number;
  maxAgeDays?: number;
}

function resolveDateWindow(
  query: ResultsWindowQuery = {},
  now = new Date()
): { days: number; from: Date; to: Date } {
  if (query.from && query.to) {
    const parsedFrom = new Date(query.from);
    const parsedTo = new Date(query.to);
    if (
      !Number.isNaN(parsedFrom.getTime()) &&
      !Number.isNaN(parsedTo.getTime()) &&
      parsedFrom.getTime() <= parsedTo.getTime()
    ) {
      const spanDays = Math.max(
        1,
        Math.min(
          365,
          Math.ceil(
            (parsedTo.getTime() - parsedFrom.getTime()) / (24 * 60 * 60 * 1_000)
          )
        )
      );
      return { days: spanDays, from: parsedFrom, to: parsedTo };
    }
  }
  const days =
    query.days === 7 || query.days === 30 || query.days === 90
      ? query.days
      : typeof query.days === 'number' &&
          Number.isFinite(query.days) &&
          query.days >= 1 &&
          query.days <= 365
        ? Math.round(query.days)
        : 30;
  const to = now;
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1_000);
  return { days, from, to };
}

function extractUserTagsFromPieceTags(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.filter(
      (x): x is string =>
        typeof x === 'string' && Boolean(x.trim()) && !x.trim().startsWith('_cf')
    );
  }
  if (typeof raw === 'object') {
    const bag = raw as Record<string, unknown>;
    if (Array.isArray(bag.labels)) {
      return bag.labels.filter(
        (x): x is string => typeof x === 'string' && Boolean(x.trim())
      );
    }
    if (Array.isArray(bag.userTags)) {
      return bag.userTags.filter(
        (x): x is string => typeof x === 'string' && Boolean(x.trim())
      );
    }
  }
  return [];
}

function snapshotToReading(row: any): RawPostMetricsReading {
  return {
    views: typeof row.views === 'number' ? row.views : null,
    reach: typeof row.reach === 'number' ? row.reach : null,
    likes: typeof row.likes === 'number' ? row.likes : null,
    comments: typeof row.comments === 'number' ? row.comments : null,
    shares: typeof row.shares === 'number' ? row.shares : null,
    saves: typeof row.saves === 'number' ? row.saves : null,
    reactions: typeof row.reactions === 'number' ? row.reactions : null,
    clicks: typeof row.clicks === 'number' ? row.clicks : null,
    watchTimeSeconds:
      typeof row.watchTimeSeconds === 'number' ? row.watchTimeSeconds : null,
    avgViewDurationSeconds:
      typeof row.avgViewDurationSeconds === 'number'
        ? row.avgViewDurationSeconds
        : null,
    avgViewPercentage:
      typeof row.avgViewPercentage === 'number' ? row.avgViewPercentage : null,
    subscribersGained:
      typeof row.subscribersGained === 'number' ? row.subscribersGained : null,
  };
}

function normalizeFailureReason(rawError: string | null | undefined): string {
  const text = String(rawError || '').trim();
  if (!text) return 'unknown_error';
  const lower = text.toLowerCase();
  if (lower.includes('401') || lower.includes('token') || lower.includes('auth')) {
    return 'auth_expired';
  }
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('quota')) {
    return 'rate_limited';
  }
  if (lower.includes('media') || lower.includes('video') || lower.includes('image')) {
    return 'media_invalid';
  }
  if (lower.includes('timeout') || lower.includes('network') || lower.includes('econn')) {
    return 'network_timeout';
  }
  return text.length <= 96 ? text : `${text.slice(0, 95)}…`;
}

function extractFailedPostExcerpt(post: {
  title?: string | null;
  content?: string | null;
  settings?: string | null;
}): string {
  const directTitle = typeof post.title === 'string' ? post.title.trim() : '';
  if (directTitle) {
    return directTitle.length <= 140
      ? directTitle
      : `${directTitle.slice(0, 139)}…`;
  }
  if (typeof post.settings === 'string' && post.settings.trim()) {
    try {
      const parsed = JSON.parse(post.settings);
      const settingsTitle =
        typeof parsed?.title === 'string' ? parsed.title.trim() : '';
      if (settingsTitle) {
        return settingsTitle.length <= 140
          ? settingsTitle
          : `${settingsTitle.slice(0, 139)}…`;
      }
    } catch {
      // Ignore malformed settings JSON
    }
  }
  const plain = String(post.content || '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return '';
  return plain.length <= 140 ? plain : `${plain.slice(0, 139)}…`;
}

@Injectable()
export class ResultsDashboardService {
  constructor(
    private readonly repo: AnalyticsResultsRepository,
    private readonly syncService: ResultsSyncService,
    @Optional() private readonly trackedLinks?: TrackedLinksService
  ) {}

  private async loadPermittedYoutubeChannels(
    organizationId: string,
    youtubeChannelIds: readonly string[],
    now: Date
  ): Promise<Set<string>> {
    const permitted = new Set<string>();
    if (!youtubeChannelIds.length) {
      return permitted;
    }
    const grantIds = youtubeChannelIds.map((id) => youtubeGrantId(id));
    const records = await this.repo.findYoutubeAnalyticsGrants(
      organizationId,
      grantIds
    );
    for (const rec of records) {
      const grant = rec.payload as YouTubeAnalyticsGrantV1 | undefined;
      if (
        grant?.channelId &&
        youtubeDerivationPermitted(grant, grant.channelId, now)
      ) {
        permitted.add(grant.channelId);
      }
    }
    return permitted;
  }

  /**
   * Loads and evaluates all active tracked publications of `organizationId`
   * (also transparently syncing native `PUBLISHED` `Post` rows that haven't been indexed yet so newly published native posts appear immediately).
   */
  private async loadWorkspaceEvaluationDataset(
    organizationId: string,
    now = new Date(),
    excludeRestricted = false
  ): Promise<{
    channels: any[];
    evaluatedPosts: EvaluatedResultsPost[];
    baselines: Map<string, ChannelFormatBaseline>;
    releaseGroups: ReleaseGroupMetaInput[];
    trackedLinks: any[];
  }> {
    const restrict = excludeRestricted && isYouTubeDataRestricted('youtube');
    const allChannels = await this.repo.listOrganizationIntegrations(organizationId);
    const channels = restrict
      ? allChannels.filter(ch => ch.providerIdentifier && !isYouTubeDataRestricted(ch.providerIdentifier))
      : allChannels;

    const activeChannelById = new Map<string, any>();
    for (const ch of channels) {
      activeChannelById.set(ch.id, ch);
    }

    const healthyChannelIds = channels
      .filter((ch: any) => !ch.disabled && !ch.inBetweenSteps)
      .map((ch: any) => ch.id);

    if (!restrict && healthyChannelIds.length > 0) {
      const nativePublished =
        await this.repo.listNativePublishedPostsForChannels(
          organizationId,
          healthyChannelIds,
          150
        );

      if (nativePublished.length > 0) {
        const existingTracked = await this.repo.listTrackedPostsByNativeIds(
          organizationId,
          nativePublished.map((p: any) => p.id)
        );
        const existingByPostId = new Map<
          string,
          {
            id: string;
            externalPostId: string;
            format: string;
            visibilityState?: string;
          }
        >();
        for (const t of existingTracked) {
          if (t.postId) existingByPostId.set(t.postId, t);
        }

        let changedAny = false;
        for (const np of nativePublished) {
          const ch = activeChannelById.get(np.integrationId);
          if (!ch) continue;
          const platform = String(ch.providerIdentifier);
          const inferredFormat = inferNativePostFormat(
            platform,
            np.settings,
            np.image
          );
          const externalId =
            np.releaseId && np.releaseId !== 'missing'
              ? String(np.releaseId)
              : `native:${np.id}`;
          const existing = existingByPostId.get(np.id);
          if (
            existing &&
            existing.externalPostId === externalId &&
            existing.format === inferredFormat &&
            (existing.visibilityState ?? 'ACTIVE') === 'ACTIVE'
          ) {
            continue;
          }
          const tagNames = (np.tags ?? [])
            .map((tp: any) => tp?.tag?.name)
            .filter(
              (n: unknown): n is string =>
                typeof n === 'string' && Boolean(n.trim())
            );
          await this.repo
            .upsertNativePublishedPost(organizationId, {
              integrationId: np.integrationId,
              postId: np.id,
              externalPostId: externalId,
              platform,
              format: inferredFormat,
              title: np.title || null,
              excerpt:
                typeof np.content === 'string'
                  ? np.content
                      .replace(/<[^>]+>/g, ' ')
                      .replace(/\s+/g, ' ')
                      .trim()
                      .slice(0, 360) || null
                  : null,
              externalUrl: np.releaseURL ?? null,
              publishedAt: np.publishDate,
              customTags: tagNames,
            })
            .catch((): undefined => undefined);
          changedAny = true;
        }
        if (changedAny) {
          await this.syncService
            .reconcileAutoReleaseGroups(organizationId)
            .catch((): undefined => undefined);
        }
      }
    }

    if (!restrict) {
      await this.trackedLinks
        ?.refreshWorkspaceKuttLinks(organizationId, { now })
        .catch(() => 0);
    }

    const visibleChannelIds = channels
      .filter((ch: any) => !ch.disabled && !ch.inBetweenSteps)
      .map((ch: any) => ch.id);

    const { rawTrackedPosts, releaseGroupRows, trackedLinks: allLinks } =
      await this.repo.loadActiveEvaluationRecords(
        organizationId,
        visibleChannelIds,
        restrict
      );

    // Filter out EXTERNAL imported posts from channels currently flagged `refreshNeeded` (revoked OAuth token fence)
    // Group metadata and links may refer to a sibling outside the visible page.
    const groupIds = new Set(releaseGroupRows.map(g => g.id));
    const fencedTrackedPosts = rawTrackedPosts.filter((row: any) => {
      if (restrict && (!row.platform || isYouTubeDataRestricted(row.platform))) return false;
      const ch = activeChannelById.get(row.integrationId);
      if (!ch) return false;
      if (ch.refreshNeeded && row.source === 'EXTERNAL') return false;
      return true;
    }).map(row => restrict && !groupIds.has(row.releaseGroupId)
      ? { ...row, releaseGroup: null, releaseGroupId: null }
      : row);

    // Every populated foreign key must agree with the same visible post.
    const byTrackedId = new Map(fencedTrackedPosts.map(row => [row.id, row]));
    const byPostId = new Map(fencedTrackedPosts.filter(row => row.postId).map(row => [row.postId, row]));
    const trackedLinks = !restrict ? allLinks : allLinks.filter(link => {
      const row = link.trackedPostId ? byTrackedId.get(link.trackedPostId) : byPostId.get(link.postId);
      return row && (!link.integrationId || link.integrationId === row.integrationId) &&
        (!link.postId || link.postId === row.postId) &&
        (!link.releaseGroupId || link.releaseGroupId === row.releaseGroupId);
    });

    const nativePostIds = fencedTrackedPosts
      .map((r: any) => r.postId)
      .filter((id: unknown): id is string => typeof id === 'string');

    const tgTokens = channels
      .filter((c: any) => c.providerIdentifier === 'telegram' && c.token)
      .map((c: any) => String(c.token));

    const [{ nativePostsWithTags, derivations }, telegramBotMetrics] =
      await Promise.all([
        this.repo.loadNativeTagsAndDerivations(organizationId, nativePostIds),
        this.repo.findTelegramMetricsForTokens(tgTokens),
      ]);

    const postTagsMap = new Map<string, string[]>();
    for (const np of nativePostsWithTags) {
      const names = (np.tags ?? [])
        .filter((tp: any) => tp?.tag && !tp.tag.deletedAt)
        .map((tp: any) => String(tp.tag.name).trim())
        .filter(Boolean);
      postTagsMap.set(np.id, names);
    }

    const derivationByPost = new Map<
      string,
      { pieceId: string; pieceTags: string[] }
    >();
    for (const d of derivations) {
      if (d.postId && d.contentPieceId) {
        derivationByPost.set(d.postId, {
          pieceId: d.contentPieceId,
          pieceTags: extractUserTagsFromPieceTags(d.piece?.tags),
        });
      }
    }

    const tgMetricMap = new Map<
      string,
      { reactionCount: number; commentCount: number }
    >();
    for (const m of telegramBotMetrics) {
      tgMetricMap.set(`${m.channelChatId}::${m.channelMessageId}`, {
        reactionCount: m.reactionCount,
        commentCount: m.commentCount,
      });
    }

    // Aggregate tracked link clicks per trackedPostId or postId (avoid double counting if both are set on the same link!)
    const clicksByTrackedId = new Map<string, number>();
    const clicksByPostIdOnly = new Map<string, number>();
    for (const link of trackedLinks) {
      const c = Number(link.totalClicks) || 0;
      if (link.trackedPostId) {
        clicksByTrackedId.set(
          link.trackedPostId,
          (clicksByTrackedId.get(link.trackedPostId) ?? 0) + c
        );
      } else if (link.postId) {
        clicksByPostIdOnly.set(
          link.postId,
          (clicksByPostIdOnly.get(link.postId) ?? 0) + c
        );
      }
    }

    const storedForEval: StoredPostForEvaluation[] = fencedTrackedPosts.map(
      (row: any) => {
        const ch = activeChannelById.get(row.integrationId);
        const snapshotsByBucket: Partial<
          Record<ResultsAgeBucket, RawPostMetricsReading>
        > = {};
        for (const snap of row.snapshots ?? []) {
          if (
            (RESULTS_AGE_BUCKETS as readonly string[]).includes(snap.ageBucket)
          ) {
            snapshotsByBucket[snap.ageBucket as ResultsAgeBucket] =
              snapshotToReading(snap);
          }
        }

        if (ch?.providerIdentifier === 'telegram' && ch.token) {
          const tgKey = `${ch.token}::${row.externalPostId}`;
          const liveTg = tgMetricMap.get(tgKey);
          if (liveTg) {
            const latest = snapshotsByBucket.latest
              ? { ...snapshotsByBucket.latest }
              : emptyRawPostMetrics();
            latest.reactions = liveTg.reactionCount;
            latest.comments = liveTg.commentCount;
            snapshotsByBucket.latest = latest;
          }
        }

        const deriv = row.postId ? derivationByPost.get(row.postId) : undefined;
        const mergedTags = [
          ...new Set([
            ...(Array.isArray(row.customTags) ? row.customTags : []),
            ...(row.postId ? postTagsMap.get(row.postId) ?? [] : []),
            ...(deriv?.pieceTags ?? []),
          ]),
        ];

        const format: ResultsFormat = (
          RESULTS_FORMATS as readonly string[]
        ).includes(row.format)
          ? (row.format as ResultsFormat)
          : 'post';

        const linkClicks =
          (clicksByTrackedId.get(row.id) ?? 0) +
          (row.postId ? clicksByPostIdOnly.get(row.postId) ?? 0 : 0) +
          (snapshotsByBucket.latest?.clicks ?? 0);

        return {
          id: row.id,
          organizationId: row.organizationId,
          integrationId: row.integrationId,
          channelName: ch?.displayName || ch?.name || row.platform,
          platform: row.platform,
          postId: row.postId ?? null,
          externalPostId: row.externalPostId,
          source: row.source === 'NATIVE' ? 'NATIVE' : 'EXTERNAL',
          format,
          title: row.title ?? null,
          excerpt: row.excerpt ?? null,
          externalUrl: row.externalUrl ?? null,
          publishedAt: new Date(row.publishedAt),
          tags: mergedTags,
          contentPieceId:
            deriv?.pieceId ?? row.releaseGroup?.contentPieceId ?? null,
          releaseGroupId: row.releaseGroupId ?? null,
          releaseTitle: row.releaseGroup?.title ?? null,
          lastRepublishedPieceId:
            row.lastRepublishedPieceId ??
            row.releaseGroup?.lastRepublishedPieceId ??
            null,
          lastRepublishedAt: row.lastRepublishedAt
            ? new Date(row.lastRepublishedAt)
            : row.releaseGroup?.lastRepublishedAt
              ? new Date(row.releaseGroup.lastRepublishedAt)
              : null,
          linkClicks,
          snapshotsByBucket,
        };
      }
    );

    const youtubeChannelIds = channels
      .filter((c: any) => c.providerIdentifier === 'youtube')
      .map((c: any) => c.id);
    const permittedYoutubeChannelIds = await this.loadPermittedYoutubeChannels(
      organizationId,
      youtubeChannelIds,
      now
    );

    const { posts: evaluatedPosts, baselines } = evaluateOrganizationPosts(
      storedForEval,
      { permittedYoutubeChannelIds }
    );

    const releaseGroups: ReleaseGroupMetaInput[] = releaseGroupRows.map(
      (g: any) => ({
        id: g.id,
        organizationId: g.organizationId,
        title: g.title,
        releaseKey: g.releaseKey ?? null,
        origin: g.origin,
        contentPieceId: g.contentPieceId ?? null,
        campaignId: g.campaignId ?? null,
        manualLocked: Boolean(g.manualLocked),
        lastRepublishedPieceId: g.lastRepublishedPieceId ?? null,
        lastRepublishedAt: g.lastRepublishedAt
          ? new Date(g.lastRepublishedAt)
          : null,
      })
    );

    return {
      channels,
      evaluatedPosts,
      baselines,
      releaseGroups,
      trackedLinks,
    };
  }

  async getHealth(
    organizationId: string,
    query: ResultsWindowQuery = {},
    now = new Date()
  ): Promise<ResultsHealthSummary> {
    const window = resolveDateWindow(query, now);
    const [allChannels, allFailures] = await Promise.all([
      this.repo.listOrganizationIntegrationsForHealth(organizationId),
      this.repo.listFailedNativePostsInWindow(
        organizationId,
        window.from,
        window.to
      ),
    ]);

    const restrict = query.excludeRestricted && isYouTubeDataRestricted('youtube');
    const channels = restrict
      ? allChannels.filter(ch => ch.providerIdentifier && !isYouTubeDataRestricted(ch.providerIdentifier))
      : allChannels;
    const channelById = new Map<string, any>();
    for (const c of channels) {
      channelById.set(c.id, c);
    }

    const failedPosts = restrict
      ? allFailures.filter(item => channelById.has(item.integrationId) &&
          !isYouTubeDataRestricted(item.integration?.providerIdentifier))
      : allFailures;
    const reasonCounts = new Map<string, number>();
    const failedPostItems: ResultsFailedPostItem[] = [];
    for (const fp of failedPosts as Array<any>) {
      const reason = normalizeFailureReason(fp.error);
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
      const integration =
        fp.integration ??
        (fp.integrationId ? channelById.get(fp.integrationId) : undefined);
      failedPostItems.push({
        id: fp.id,
        group: fp.group || fp.id,
        publishDate: fp.publishDate
          ? new Date(fp.publishDate).toISOString()
          : now.toISOString(),
        integrationId: fp.integrationId || '',
        channelName:
          integration?.displayName || integration?.name || '',
        platform: integration?.providerIdentifier || '',
        excerpt: extractFailedPostExcerpt(fp),
        reason,
      });
    }

    const reconnectChannels = channels
      .filter((c: any) => c.refreshNeeded && !c.disabled)
      .map((c: any) => ({
        id: c.id,
        name: c.displayName || c.name,
        platform: c.providerIdentifier,
      }));
    const disabledChannels = channels
      .filter((c: any) => c.disabled)
      .map((c: any) => ({
        id: c.id,
        name: c.displayName || c.name,
        platform: c.providerIdentifier,
      }));

    return {
      requiresAttention:
        failedPosts.length > 0 ||
        reconnectChannels.length > 0 ||
        disabledChannels.length > 0,
      failedPostsCount: failedPosts.length,
      failedPosts: failedPostItems,
      failureReasons: [...reasonCounts.entries()]
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5),
      reconnectChannels,
      disabledChannels,
    };
  }

  async getOverview(
    organizationId: string,
    query: ResultsWindowQuery = {},
    now = new Date()
  ): Promise<ResultsOverviewResponse> {
    const window = resolveDateWindow(query, now);
    const [
      { channels, evaluatedPosts, baselines, trackedLinks },
      health,
      followerSnapshots,
      dailyLinkClicks,
      latestSyncRows,
    ] = await Promise.all([
      this.loadWorkspaceEvaluationDataset(organizationId, now, query.excludeRestricted),
      this.getHealth(organizationId, query, now),
      this.repo.listFollowerSnapshotsInWindow(
        organizationId,
        window.from,
        window.to
      ),
      this.repo.listDailyLinkClicksInWindow(
        organizationId,
        window.from,
        window.to
      ),
      this.repo.groupLastSyncedByChannel(organizationId),
    ]);

    const postsInWindow = evaluatedPosts.filter((p) => {
      const ms = Date.parse(p.publishedAt);
      return ms >= window.from.getTime() && ms <= window.to.getTime();
    });

    const snapsByChannel = new Map<
      string,
      Array<{ value: number; bucket: Date }>
    >();
    for (const s of followerSnapshots) {
      const arr = snapsByChannel.get(s.integrationId) ?? [];
      arr.push({ value: s.value, bucket: new Date(s.bucket) });
      snapsByChannel.set(s.integrationId, arr);
    }

    const lastSyncedByChannel = new Map<string, string | null>();
    for (const r of latestSyncRows) {
      lastSyncedByChannel.set(
        r.integrationId,
        r._max?.lastSyncedAt ? new Date(r._max.lastSyncedAt).toISOString() : null
      );
    }

    let followersTotalSum = 0;
    let hasAnyFollowers = false;
    let followersDeltaSum = 0;
    let hasAnyFollowersDelta = false;

    const channelItems: ResultsChannelStripItem[] = channels.map((ch: any) => {
      const chPosts = postsInWindow.filter((p) => p.integrationId === ch.id);
      const chViews = chPosts
        .map((p) => p.metrics.views ?? p.metrics.reach)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      const chInteractions = chPosts
        .map((p) => p.engagementCount)
        .filter((v): v is number => v !== null && Number.isFinite(v));

      const snaps = snapsByChannel.get(ch.id) ?? [];
      const followers = snaps.length ? snaps[snaps.length - 1].value : null;
      let followersDelta: number | null = null;
      const isRestrictedYoutubeChannel = chPosts.some(
        (p) => p.baselineStatus === 'policy_restricted'
      );
      if (snaps.length >= 2) {
        followersDelta = snaps[snaps.length - 1].value - snaps[0].value;
      } else if (!isRestrictedYoutubeChannel) {
        const gained = chPosts
          .map((p) => p.metrics.subscribersGained)
          .filter((v): v is number => v !== null && Number.isFinite(v));
        if (gained.length) {
          followersDelta = gained.reduce((s, v) => s + v, 0);
        }
      }

      if (followers !== null) {
        followersTotalSum += followers;
        hasAnyFollowers = true;
      }
      if (followersDelta !== null) {
        followersDeltaSum += followersDelta;
        hasAnyFollowersDelta = true;
      }

      const chBaselines = [...baselines.values()].filter(
        (b) => b.integrationId === ch.id
      );
      let baselineStatus: ResultsBaselineStatus = 'collecting';
      if (chBaselines.some((b) => b.status === 'ready')) {
        baselineStatus = 'ready';
      } else if (chBaselines.some((b) => b.status === 'policy_restricted')) {
        baselineStatus = 'policy_restricted';
      }

      const status: ResultsChannelStripItem['status'] = ch.disabled
        ? 'disabled'
        : ch.refreshNeeded
          ? 'needs_reconnect'
          : ch.inBetweenSteps
            ? 'setup_incomplete'
            : 'connected';

      return {
        id: ch.id,
        name: ch.displayName || ch.name,
        platform: ch.providerIdentifier,
        picture: ch.picture ?? null,
        status,
        followers,
        followersDelta,
        periodViewsOrReach: chViews.length
          ? chViews.reduce((s, v) => s + v, 0)
          : null,
        periodInteractions: chInteractions.length
          ? chInteractions.reduce((s, v) => s + v, 0)
          : null,
        publishedCount: chPosts.length,
        baselineStatus,
        lastSyncedAt: lastSyncedByChannel.get(ch.id) ?? null,
      };
    });

    const dailyMap = new Map<string, ResultsDailyPoint>();
    for (let d = 0; d <= window.days; d += 1) {
      const dt = new Date(window.from.getTime() + d * 24 * 60 * 60 * 1_000);
      if (dt.getTime() > window.to.getTime() + 12 * 60 * 60 * 1_000) break;
      const key = dt.toISOString().slice(0, 10);
      if (!dailyMap.has(key)) {
        dailyMap.set(key, {
          date: key,
          views: 0,
          interactions: 0,
          clicks: 0,
          postsPublished: 0,
          byPlatform: {},
        });
      }
    }

    const aggregatablePostsInWindow = postsInWindow.filter(
      (p) => p.baselineStatus !== 'policy_restricted'
    );

    for (const post of aggregatablePostsInWindow) {
      const dayKey = post.publishedAt.slice(0, 10);
      const bucket = dailyMap.get(dayKey) ?? {
        date: dayKey,
        views: 0,
        interactions: 0,
        clicks: 0,
        postsPublished: 0,
        byPlatform: {},
      };
      const v = post.metrics.views ?? post.metrics.reach ?? 0;
      const eng = post.engagementCount ?? 0;
      bucket.views += v;
      bucket.interactions += eng;
      bucket.postsPublished += 1;
      bucket.byPlatform[post.platform] =
        (bucket.byPlatform[post.platform] ?? 0) + (v > 0 ? v : eng);
      dailyMap.set(dayKey, bucket);
    }

    let dailyClickTotal = 0;
    const linksWithDailyRows = new Set<string>();
    const allowedLinks = query.excludeRestricted && isYouTubeDataRestricted('youtube')
      ? new Set(trackedLinks.map(link => link.id)) : null;
    for (const dc of dailyLinkClicks) {
      if (allowedLinks && !allowedLinks.has(dc.linkId)) continue;
      const dayKey = new Date(dc.dayBucket).toISOString().slice(0, 10);
      const c = Number(dc.clicks) || 0;
      dailyClickTotal += c;
      if (typeof dc.linkId === 'string') {
        linksWithDailyRows.add(dc.linkId);
      }
      const bucket = dailyMap.get(dayKey);
      if (bucket) {
        bucket.clicks += c;
      }
    }

    // Only add external Kutt links created inside [from, to] that have no daily click rows yet;
    // never inflate a historical [from, to] window with clicks accrued after `to`.
    let kuttWithoutDailyInWindow = 0;
    for (const link of trackedLinks) {
      if (link.provider !== 'KUTT' || linksWithDailyRows.has(link.id)) continue;
      const createdMs = link.createdAt ? new Date(link.createdAt).getTime() : 0;
      if (
        createdMs >= window.from.getTime() &&
        createdMs <= window.to.getTime()
      ) {
        kuttWithoutDailyInWindow += Number(link.totalClicks) || 0;
      }
    }

    const knownViews = aggregatablePostsInWindow
      .map((p) => p.metrics.views ?? p.metrics.reach)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const knownEng = aggregatablePostsInWindow
      .map((p) => p.engagementCount)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const comparableInWindow = postsInWindow.filter(
      (p) =>
        p.verdict === 'viral' ||
        p.verdict === 'above_norm' ||
        p.verdict === 'norm' ||
        p.verdict === 'below_norm'
    );
    const aboveNormPosts = comparableInWindow.filter(
      (p) => p.verdict === 'viral' || p.verdict === 'above_norm'
    ).length;

    return {
      period: {
        days: window.days,
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      totals: {
        viewsOrReach: knownViews.length
          ? knownViews.reduce((s, v) => s + v, 0)
          : null,
        engagements: knownEng.length
          ? knownEng.reduce((s, v) => s + v, 0)
          : null,
        linkClicks: dailyClickTotal + kuttWithoutDailyInWindow,
        followersTotal: hasAnyFollowers ? followersTotalSum : null,
        followersDelta: hasAnyFollowersDelta ? followersDeltaSum : null,
        publishedPosts: postsInWindow.length,
        comparablePosts: comparableInWindow.length,
        aboveNormPosts,
        aboveNormShare:
          comparableInWindow.length > 0
            ? Number((aboveNormPosts / comparableInWindow.length).toFixed(3))
            : null,
      },
      daily: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
      channels: channelItems,
      health,
    };
  }

  private applyPostFilters(
    posts: readonly EvaluatedResultsPost[],
    query: ResultsPostsQuery,
    window: { from: Date; to: Date }
  ): EvaluatedResultsPost[] {
    const searchLower = query.search?.trim().toLowerCase() || '';
    return posts.filter((p) => {
      const ms = Date.parse(p.publishedAt);
      if (ms < window.from.getTime() || ms > window.to.getTime()) return false;
      if (query.integrationId && p.integrationId !== query.integrationId) {
        return false;
      }
      if (query.platform && p.platform !== query.platform) {
        return false;
      }
      if (query.format && p.format !== query.format) {
        return false;
      }
      if (
        query.tag &&
        !p.tags.some((t) => t.toLowerCase() === query.tag!.trim().toLowerCase())
      ) {
        return false;
      }
      if (query.verdict && p.verdict !== query.verdict) {
        return false;
      }
      if (searchLower) {
        const hay = `${p.title || ''} ${p.excerpt || ''} ${p.channelName} ${p.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    });
  }

  async getPosts(
    organizationId: string,
    query: ResultsPostsQuery = {},
    now = new Date()
  ): Promise<{
    period: { days: number; from: string; to: string };
    total: number;
    posts: EvaluatedResultsPost[];
    facets: {
      platforms: string[];
      formats: ResultsFormat[];
      tags: string[];
      channels: Array<{ id: string; name: string; platform: string }>;
    };
  }> {
    const window = resolveDateWindow(query, now);
    const { channels, evaluatedPosts } =
      await this.loadWorkspaceEvaluationDataset(organizationId, now, query.excludeRestricted);

    const facets = {
      platforms: [...new Set(evaluatedPosts.map((p) => p.platform))].sort(),
      formats: [...new Set(evaluatedPosts.map((p) => p.format))],
      tags: [...new Set(evaluatedPosts.flatMap((p) => p.tags))].sort(),
      channels: channels.map((c: any) => ({
        id: c.id,
        name: c.displayName || c.name,
        platform: c.providerIdentifier,
      })),
    };

    const filtered = this.applyPostFilters(evaluatedPosts, query, window);
    const sortBy = query.sortBy ?? 'publishedAt';
    const dir = query.sortDir === 'asc' ? 1 : -1;

    const sorted = [...filtered].sort((a, b) => {
      const valueOf = (item: EvaluatedResultsPost): number | null => {
        switch (sortBy) {
          case 'ratioToMedian':
            return item.ratioToMedian;
          case 'views':
            return item.primaryMetricValue;
          case 'engagements':
            return item.engagementCount;
          case 'clicks':
            return item.linkClicks;
          case 'publishedAt':
          default:
            return Date.parse(item.publishedAt);
        }
      };
      const va = valueOf(a);
      const vb = valueOf(b);
      if (va === null && vb === null) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      return (va - vb) * dir;
    });

    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.max(1, Math.min(200, query.limit ?? 100));

    return {
      period: {
        days: window.days,
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      total: sorted.length,
      posts: sorted.slice(offset, offset + limit),
      facets,
    };
  }

  async getReleases(
    organizationId: string,
    query: ResultsPostsQuery = {},
    now = new Date()
  ): Promise<{
    period: { days: number; from: string; to: string };
    total: number;
    releases: EvaluatedResultsRelease[];
    suggestions: ReleaseMergeSuggestion[];
  }> {
    const window = resolveDateWindow(query, now);
    const { evaluatedPosts, releaseGroups, trackedLinks } =
      await this.loadWorkspaceEvaluationDataset(organizationId, now, query.excludeRestricted);

    // Include release-bound links whose originating sibling post was not indexed (e.g. failed channel in multi-post)
    const activeTrackedIds = new Set(evaluatedPosts.map((p) => p.id));
    const activeNativePostIds = new Set(
      evaluatedPosts
        .map((p) => p.postId)
        .filter((pid): pid is string => Boolean(pid))
    );
    const extraReleaseClicks = new Map<string, number>();
    for (const link of trackedLinks) {
      if (!link.releaseGroupId) continue;
      const alreadyCountedOnPost =
        (link.trackedPostId && activeTrackedIds.has(link.trackedPostId)) ||
        (!link.trackedPostId &&
          link.postId &&
          activeNativePostIds.has(link.postId));
      if (!alreadyCountedOnPost) {
        extraReleaseClicks.set(
          link.releaseGroupId,
          (extraReleaseClicks.get(link.releaseGroupId) ?? 0) +
            (Number(link.totalClicks) || 0)
        );
      }
    }

    const allReleases = aggregateEvaluatedReleases(
      releaseGroups,
      evaluatedPosts
    ).map((rel) => {
      const extra = extraReleaseClicks.get(rel.id) ?? 0;
      return extra > 0
        ? { ...rel, totalLinkClicks: rel.totalLinkClicks + extra }
        : rel;
    });
    const searchLower = query.search?.trim().toLowerCase() || '';

    const filtered = allReleases.filter((rel) => {
      const ms = Date.parse(rel.publishedAt);
      if (ms < window.from.getTime() || ms > window.to.getTime()) return false;
      if (query.platform && !rel.platforms.includes(query.platform)) {
        return false;
      }
      if (query.format && !rel.formats.includes(query.format as ResultsFormat)) {
        return false;
      }
      if (
        query.tag &&
        !rel.tags.some((t) => t.toLowerCase() === query.tag!.trim().toLowerCase())
      ) {
        return false;
      }
      if (query.verdict && rel.bestVerdict !== query.verdict) {
        return false;
      }
      if (
        query.integrationId &&
        !rel.adaptations.some((a) => a.integrationId === query.integrationId)
      ) {
        return false;
      }
      if (searchLower) {
        const hay = `${rel.title} ${rel.tags.join(' ')} ${rel.adaptations
          .map((a) => `${a.title || ''} ${a.excerpt || ''}`)
          .join(' ')}`.toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    });

    const sortBy = query.sortBy ?? 'publishedAt';
    const dir = query.sortDir === 'asc' ? 1 : -1;
    const sortedReleases = [...filtered].sort((a, b) => {
      const valueOf = (rel: EvaluatedResultsRelease): number | null => {
        switch (sortBy) {
          case 'ratioToMedian':
            return rel.bestRatioToMedian;
          case 'views':
            return rel.totalViewsOrReach;
          case 'engagements':
            return rel.totalEngagements;
          case 'clicks':
            return rel.totalLinkClicks;
          case 'publishedAt':
          default:
            return Date.parse(rel.publishedAt);
        }
      };
      const va = valueOf(a);
      const vb = valueOf(b);
      if (va === null && vb === null) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      return (va - vb) * dir;
    });
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.max(1, Math.min(200, query.limit ?? 100));

    const postsInWindow = evaluatedPosts.filter((p) => {
      const ms = Date.parse(p.publishedAt);
      return ms >= window.from.getTime() && ms <= window.to.getTime();
    });
    const suggestions = suggestReleaseMergeCandidates(postsInWindow);

    return {
      period: {
        days: window.days,
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      total: sortedReleases.length,
      releases: sortedReleases.slice(offset, offset + limit),
      suggestions,
    };
  }

  async getInsights(
    organizationId: string,
    query: ResultsInsightsQuery = {},
    now = new Date()
  ): Promise<{
    period: { days: number; from: string; to: string };
    formats: FormatPerformanceSummary[];
    tags: TagPerformanceSummary[];
    evergreen: {
      minAgeDays: number;
      maxAgeDays: number | null;
      provenHits: EvergreenRepublishCandidate[];
      highEngagementLowReach: EvergreenRepublishCandidate[];
    };
  }> {
    const window = resolveDateWindow(query, now);
    const { evaluatedPosts, baselines } =
      await this.loadWorkspaceEvaluationDataset(organizationId, now, query.excludeRestricted);

    const postsInWindow = evaluatedPosts.filter((p) => {
      const ms = Date.parse(p.publishedAt);
      return ms >= window.from.getTime() && ms <= window.to.getTime();
    });

    const { formats, tags } = computeFormatsAndTagsInsights(postsInWindow);
    const minAgeDays = Math.max(14, query.minAgeDays ?? 60);
    const maxAgeDays =
      typeof query.maxAgeDays === 'number' && query.maxAgeDays >= minAgeDays
        ? query.maxAgeDays
        : null;

    const evergreen = selectEvergreenRepublishCandidates(
      evaluatedPosts,
      baselines,
      {
        now,
        minAgeDays,
        maxAgeDays,
      }
    );

    return {
      period: {
        days: window.days,
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      formats,
      tags,
      evergreen: {
        minAgeDays,
        maxAgeDays,
        ...evergreen,
      },
    };
  }

  /**
   * Manually merges 2+ workspace publications (including phone/external imports) into one cross-platform Release («Выпуск»).
   */
  async mergePostsIntoRelease(
    organizationId: string,
    input: {
      trackedPostIds: string[];
      releaseGroupId?: string | null;
      title?: string | null;
    }
  ): Promise<{ releaseGroupId: string; title: string; attachedCount: number }> {
    const ids = [...new Set((input.trackedPostIds ?? []).filter(Boolean))];
    if (ids.length < 1 || (!input.releaseGroupId && ids.length < 2)) {
      throw new BadRequestException({
        code: 'RELEASE_MERGE_MIN_POSTS',
        message: 'Select at least two publications to merge into a release.',
      });
    }

    const posts = await this.repo.listTrackedPostsByIds(organizationId, ids);

    if (posts.length !== ids.length) {
      throw new NotFoundException({
        code: 'TRACKED_POST_NOT_FOUND',
        message: 'One or more publications do not belong to this workspace.',
      });
    }

    let targetRelease: any = null;
    if (input.releaseGroupId) {
      targetRelease = await this.repo.findReleaseGroupById(
        organizationId,
        input.releaseGroupId
      );
      if (!targetRelease) {
        throw new NotFoundException({
          code: 'RELEASE_NOT_FOUND',
          message: 'Release group not found in this workspace.',
        });
      }
      await this.repo.lockAndRenameReleaseGroup(
        organizationId,
        targetRelease.id,
        input.title
      );
    } else {
      const derivedTitle =
        input.title?.trim() ||
        posts.find((p: any) => p.title && !(p.platform === 'youtube' && p.source === 'EXTERNAL'))?.title ||
        posts.find((p: any) => p.excerpt && !(p.platform === 'youtube' && p.source === 'EXTERNAL'))?.excerpt?.slice(0, 100) ||
        'Cross-platform release';
      targetRelease = await this.repo.createManualReleaseGroup(
        organizationId,
        derivedTitle
      );
    }

    const attachedCount = await this.repo.attachTrackedPostsToReleaseMany(
      organizationId,
      ids,
      targetRelease.id
    );

    return {
      releaseGroupId: targetRelease.id,
      title: input.title?.trim() || targetRelease.title,
      attachedCount,
    };
  }

  async unlinkPostFromRelease(
    organizationId: string,
    trackedPostId: string
  ): Promise<{ unlinked: boolean }> {
    const existing = await this.repo.findTrackedPostById(
      organizationId,
      trackedPostId
    );
    if (!existing) {
      throw new NotFoundException({
        code: 'TRACKED_POST_NOT_FOUND',
        message: 'Publication not found in this workspace.',
      });
    }
    await this.repo.detachTrackedPostFromRelease(organizationId, existing.id);
    return { unlinked: true };
  }

  /**
   * Attaches or reassigns a tracked publication (including imported `EXTERNAL` posts such as
   * TikTok Studio Web uploads) to an existing or new unified Release by `releaseKey` or `releaseGroupId`.
   */
  async linkPostToRelease(
    organizationId: string,
    input: {
      trackedPostId: string;
      releaseKey?: string | null;
      releaseGroupId?: string | null;
      title?: string | null;
      force?: boolean;
    }
  ): Promise<{
    trackedPostId: string;
    source: string;
    releaseGroupId: string;
    releaseKey: string | null;
    title: string;
    previousReleaseGroupId: string | null;
    manualLocked: boolean;
  }> {
    const trackedPostId = typeof input.trackedPostId === 'string' ? input.trackedPostId.trim() : '';
    const releaseKey = typeof input.releaseKey === 'string' ? input.releaseKey.trim() : '';
    const releaseGroupId = typeof input.releaseGroupId === 'string' ? input.releaseGroupId.trim() : '';
    const customTitle = typeof input.title === 'string' ? input.title.trim() : '';

    if (!trackedPostId) {
      throw new BadRequestException({
        code: 'TRACKED_POST_NOT_FOUND',
        message: 'Provide trackedPostId.',
      });
    }
    if (!releaseKey && !releaseGroupId) {
      throw new BadRequestException({
        code: 'RELEASE_TARGET_REQUIRED',
        message: 'Provide releaseKey or releaseGroupId to link the publication to a release.',
      });
    }
    if (releaseKey && !/^[A-Za-z0-9._:-]{1,128}$/.test(releaseKey)) {
      throw new BadRequestException({
        code: 'RELEASE_KEY_INVALID',
        message: 'releaseKey must contain 1–128 characters from [A-Za-z0-9._:-].',
      });
    }

    const post = await this.repo.findTrackedPostById(organizationId, trackedPostId);
    if (!post) {
      throw new NotFoundException({
        code: 'TRACKED_POST_NOT_FOUND',
        message: 'Publication not found in this workspace.',
      });
    }

    let targetRelease: any = null;
    if (releaseGroupId) {
      targetRelease = await this.repo.findReleaseGroupById(
        organizationId,
        releaseGroupId
      );
      if (!targetRelease) {
        throw new NotFoundException({
          code: 'RELEASE_NOT_FOUND',
          message: 'Release group not found in this workspace.',
        });
      }
      if (
        releaseKey &&
        targetRelease.releaseKey &&
        targetRelease.releaseKey !== releaseKey
      ) {
        throw new BadRequestException({
          code: 'RELEASE_KEY_CONFLICT',
          message: `Release group already belongs to releaseKey "${targetRelease.releaseKey}".`,
        });
      }
    } else if (releaseKey) {
      targetRelease = await this.repo.findReleaseGroupByKey(
        organizationId,
        releaseKey
      );
      if (!targetRelease) {
        const derivedTitle =
          customTitle ||
          (post.platform === 'youtube' && post.source === 'EXTERNAL'
            ? releaseKey
            : post.title || post.excerpt?.slice(0, 100) || releaseKey);
        targetRelease = await this.repo.upsertReleaseGroupByKey(organizationId, {
          releaseKey,
          title: derivedTitle,
          origin: 'MANUAL',
        });
      }
    }

    const previousReleaseGroupId: string | null = post.releaseGroupId ?? null;
    if (
      previousReleaseGroupId &&
      previousReleaseGroupId !== targetRelease.id &&
      !input.force
    ) {
      const lockState = await this.repo.findReleaseGroupLockState(
        organizationId,
        previousReleaseGroupId
      );
      if (lockState?.manualLocked) {
        throw new BadRequestException({
          code: 'RELEASE_MANUAL_LOCKED',
          message:
            'This publication is already attached to a manually locked release. Pass force: true to reassign it.',
        });
      }
    }

    await this.repo.lockAndRenameReleaseGroup(
      organizationId,
      targetRelease.id,
      customTitle || undefined
    );
    await this.repo.attachTrackedPostsToReleaseMany(
      organizationId,
      [post.id],
      targetRelease.id
    );

    return {
      trackedPostId: post.id,
      source: post.source ?? 'EXTERNAL',
      releaseGroupId: targetRelease.id,
      releaseKey: targetRelease.releaseKey ?? (releaseKey || null),
      title: customTitle || targetRelease.title,
      previousReleaseGroupId,
      manualLocked: true,
    };
  }

  /**
   * 1-Click action («Создать заготовку по мотивам»): creates a canonical `CORE` `ContentPiece`
   * linked to the source tracked post or release without making any paid model calls,
   * and stamps `lastRepublishedAt` so the Evergreen queue excludes recently picked-up hits.
   */
  async createPieceFromResult(
    organizationId: string,
    userId: string,
    input: {
      trackedPostId?: string | null;
      releaseGroupId?: string | null;
      language?: 'ru' | 'en';
    },
    now = new Date()
  ): Promise<{ pieceId: string; code: string; title: string; path: string }> {
    if (!input.trackedPostId && !input.releaseGroupId) {
      throw new BadRequestException({
        code: 'SOURCE_RESULT_REQUIRED',
        message: 'Provide trackedPostId or releaseGroupId.',
      });
    }

    let sourceTitle = '';
    let sourceBody = '';
    let sourceTags: string[] = [];
    let trackedPostToStamp: string | null = null;
    let releaseToStamp: string | null = null;
    let youtubeCopy = false;
    let youtubeCopiedTitle: string | null = null;

    if (input.trackedPostId) {
      const tp = await this.repo.findTrackedPostById(
        organizationId,
        input.trackedPostId
      );
      if (!tp) {
        throw new NotFoundException({ code: 'TRACKED_POST_NOT_FOUND' });
      }
      trackedPostToStamp = tp.id;
      releaseToStamp = tp.releaseGroupId ?? null;

      let fullNativeText: string | null = null;
      if (tp.postId) {
        const np = await this.repo.findNativePostForOrg(
          organizationId,
          tp.postId
        );
        if (np?.content) {
          fullNativeText = np.content
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<[^>]+>/g, ' ')
            .replace(/[ \t]+/g, ' ')
            .trim();
        }
      }
      sourceBody =
        fullNativeText ||
        tp.excerpt ||
        tp.title ||
        `${tp.platform} (${tp.externalPostId})`;
      sourceTitle =
        tp.title ||
        sourceBody.split(/\r?\n/)[0]?.slice(0, 96) ||
        'Republished piece';
      sourceTags = Array.isArray(tp.customTags) ? tp.customTags : [];
      youtubeCopy = tp.platform === 'youtube' && tp.source === 'EXTERNAL';
      if (youtubeCopy) youtubeCopiedTitle = sourceTitle;
    } else if (input.releaseGroupId) {
      const rg = await this.repo.findReleaseGroupById(
        organizationId,
        input.releaseGroupId,
        true
      );
      if (!rg) {
        throw new NotFoundException({ code: 'RELEASE_NOT_FOUND' });
      }
      releaseToStamp = rg.id;
      sourceTitle = rg.title || 'Republished release';
      const primaryAdaptation = rg.trackedPosts?.[0];
      if (primaryAdaptation) {
        trackedPostToStamp = primaryAdaptation.id;
        let fullNativeText: string | null = null;
        if (primaryAdaptation.postId) {
          const np = await this.repo.findNativePostForOrg(
            organizationId,
            primaryAdaptation.postId
          );
          if (np?.content) {
            fullNativeText = np.content
              .replace(/<br\s*\/?>/gi, '\n')
              .replace(/<[^>]+>/g, ' ')
              .replace(/[ \t]+/g, ' ')
              .trim();
          }
        }
        sourceBody =
          fullNativeText ||
          primaryAdaptation.excerpt ||
          primaryAdaptation.title ||
          rg.title;
        youtubeCopy = primaryAdaptation.platform === 'youtube' && primaryAdaptation.source === 'EXTERNAL';
        if (youtubeCopy && (sourceTitle === primaryAdaptation.title || sourceTitle === primaryAdaptation.excerpt?.slice(0, 100))) youtubeCopiedTitle = sourceTitle;
        sourceTags = Array.isArray(primaryAdaptation.customTags)
          ? primaryAdaptation.customTags
          : [];
      } else {
        sourceBody = rg.title;
      }
    }

    const lang = input.language === 'en' ? 'en' : 'ru';
    const slop = runSlopCheck(sourceBody);
    const briefPayload = {
      brief: {
        thesis: sourceTitle,
        facts: [] as unknown[],
        audience: '',
        goal: 'republish_and_repackage',
      },
      answers: [] as unknown[],
      questions: [] as unknown[],
      slop,
      writtenBy: 'fallback',
      authorNumbers: false,
      inputText: sourceBody,
      republishedFrom: {
        trackedPostId: trackedPostToStamp,
        releaseGroupId: releaseToStamp,
        republishedAt: now.toISOString(),
        ...(youtubeCopy ? { youtubeCopiedTitle, youtubeCopiedBody: sourceBody } : {}),
      },
    };

    const { id: createdId, totalPieces } =
      await this.repo.createRepublishedContentPiece({
        organizationId,
        userId,
        trackedPostId: trackedPostToStamp,
        title: sourceTitle,
        body: sourceBody,
        brief: briefPayload,
        language: lang,
        tags: sourceTags.length ? { userTags: sourceTags } : undefined,
      });

    const code = materialCode(Math.max(0, totalPieces - 1));

    await this.repo.stampRepublishedResult(organizationId, {
      trackedPostId: trackedPostToStamp,
      releaseGroupId: releaseToStamp,
      pieceId: createdId,
      now,
    });

    return {
      pieceId: createdId,
      code,
      title: sourceTitle,
      path: `/content/pieces/${encodeURIComponent(createdId)}`,
    };
  }
}
