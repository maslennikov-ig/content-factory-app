import { Injectable, Logger, Optional } from '@nestjs/common';
import pLimit from 'p-limit';
import { TemporalService } from 'nestjs-temporal-core';
import { IntegrationManager } from '@contentfactory/nestjs-libraries/integrations/integration.manager';
import { AnalyticsSnapshotService } from '@contentfactory/nestjs-libraries/integrations/analytics.snapshot.service';
import { RefreshIntegrationService } from '@contentfactory/nestjs-libraries/integrations/refresh.integration.service';
import {
  hasSeparateRefreshToken,
  isRefreshableOAuthProvider,
} from '@contentfactory/nestjs-libraries/integrations/social/oauth-refresh-capability';
import { ioRedis } from '@contentfactory/nestjs-libraries/redis/redis.service';
import {
  ChannelSyncContext,
  ProviderPostSyncAdapters,
  ProviderSyncAuthError,
  ProviderSyncRateLimitError,
} from './provider-post-sync.adapters';
import {
  AnalyticsResultsRepository,
  extractCampaignIdFromSettings,
  extractPieceIdFromSettings,
  extractReleaseKeyFromSettings,
  inferNativePostFormat,
} from './results.repository';
import { resolveAgeBucketsToWrite } from './results-statistics';
import {
  RESULTS_FORMATS,
  type RawPostMetricsReading,
  type ResultsFormat,
} from './results.types';
import { normalizeTelegramPublicUsername, type RedisLike } from './telegram-public-reader';
import { TrackedLinksService } from './tracked-links.service';

export const CHANNEL_INITIAL_BACKFILL_WORKFLOW_V1 =
  'channelInitialBackfillWorkflowV1';
export const POST_METRICS_SCHEDULED_SYNC_WORKFLOW_V1 =
  'postMetricsScheduledSyncWorkflowV1';

const HOT_POST_WINDOW_MS = 6 * 60 * 60 * 1_000; // < 6h
const HOT_SYNC_INTERVAL_MS = 30 * 60 * 1_000; // 30m
const HOT_SYNC_JITTER_MS = 5 * 60 * 1_000; // effective 25m
const FRESH_POST_WINDOW_MS = 72 * 60 * 60 * 1_000; // < 72h
const FRESH_SYNC_INTERVAL_MS = 2 * 60 * 60 * 1_000; // 2h
const FRESH_SYNC_JITTER_MS = 10 * 60 * 1_000; // effective 110m
const MATURE_POST_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000; // <= 30d
const MATURE_SYNC_INTERVAL_MS = 20 * 60 * 60 * 1_000; // ~1x/day
const IDLE_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1_000; // 24h
const IDLE_SYNC_JITTER_MS = 15 * 60 * 1_000; // effective 23h 45m
const EMPTY_CHANNEL_RECHECK_MS = 4 * 60 * 60 * 1_000 - 15 * 60 * 1_000; // 3h 45m
const DEFAULT_STALE_ON_VISIT_MS = 15 * 60 * 1_000; // 15m
const MANUAL_SYNC_COOLDOWN_MS = 60 * 1_000; // 60s
const CHANNEL_SYNC_LOCK_TTL_SECONDS = 90;
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1_000;

export function isChannelDueForAdaptiveSync(input: {
  latestTracked: { publishedAt: Date; lastSyncedAt: Date | null } | null;
  checkedAtMs: number | null;
  nowMs: number;
}): boolean {
  const { latestTracked, checkedAtMs, nowMs } = input;
  if (!latestTracked) {
    return (
      checkedAtMs === null ||
      nowMs - checkedAtMs >= EMPTY_CHANNEL_RECHECK_MS
    );
  }
  const publishedMs = new Date(latestTracked.publishedAt).getTime();
  if (!latestTracked.lastSyncedAt) {
    // Sync newly published posts on the very next 30m tick even if the channel was checked recently,
    // while keeping unmeasurable posts (e.g. private Telegram, TikTok v_inbox_) on the ~4h throttle.
    return (
      checkedAtMs === null ||
      checkedAtMs < publishedMs ||
      nowMs - checkedAtMs >= EMPTY_CHANNEL_RECHECK_MS
    );
  }
  const postAgeMs = nowMs - publishedMs;
  const sinceSyncMs =
    nowMs - new Date(latestTracked.lastSyncedAt).getTime();
  if (postAgeMs <= HOT_POST_WINDOW_MS) {
    return sinceSyncMs >= HOT_SYNC_INTERVAL_MS - HOT_SYNC_JITTER_MS;
  }
  if (postAgeMs <= FRESH_POST_WINDOW_MS) {
    return sinceSyncMs >= FRESH_SYNC_INTERVAL_MS - FRESH_SYNC_JITTER_MS;
  }
  if (postAgeMs <= MATURE_POST_WINDOW_MS) {
    return sinceSyncMs >= MATURE_SYNC_INTERVAL_MS;
  }
  return sinceSyncMs >= IDLE_SYNC_INTERVAL_MS - IDLE_SYNC_JITTER_MS;
}

export function isPostDueForMetricRefresh(input: {
  ageMs: number;
  sinceLastSyncMs: number;
  hasLatest: boolean;
  forceImport?: boolean;
}): boolean {
  if (!input.hasLatest || input.forceImport) {
    return true;
  }
  if (
    input.ageMs <= HOT_POST_WINDOW_MS &&
    input.sinceLastSyncMs >= HOT_SYNC_INTERVAL_MS - HOT_SYNC_JITTER_MS
  ) {
    return true;
  }
  if (
    input.ageMs <= FRESH_POST_WINDOW_MS &&
    input.sinceLastSyncMs >= FRESH_SYNC_INTERVAL_MS - FRESH_SYNC_JITTER_MS
  ) {
    return true;
  }
  if (
    input.ageMs <= MATURE_POST_WINDOW_MS &&
    input.sinceLastSyncMs >= MATURE_SYNC_INTERVAL_MS
  ) {
    return true;
  }
  return false;
}

function cleanExcerpt(
  content: string | null | undefined,
  max = 360
): string | null {
  if (typeof content !== 'string') return null;
  const plain = content
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return null;
  return plain.length <= max ? plain : `${plain.slice(0, max - 1)}…`;
}

function firstHeadingOrLine(
  title: string | null | undefined,
  content: string | null | undefined,
  max = 120
): string | null {
  if (typeof title === 'string' && title.trim()) {
    const t = title.trim();
    return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
  }
  if (typeof content !== 'string') return null;
  const line = content
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .find(Boolean);
  if (!line) return null;
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

function extractRefreshedAccessToken(refreshed: unknown): string | null {
  if (!refreshed || typeof refreshed !== 'object') return null;
  const bag = refreshed as Record<string, unknown>;
  if (typeof bag.accessToken === 'string' && bag.accessToken.trim()) {
    return bag.accessToken.trim();
  }
  if (typeof bag.token === 'string' && bag.token.trim()) {
    return bag.token.trim();
  }
  return null;
}

export interface SyncChannelResult {
  status:
    | 'ok'
    | 'skipped_inactive'
    | 'rate_limited'
    | 'needs_reconnect'
    | 'not_found'
    | 'already_syncing';
  importedCount: number;
  updatedSnapshots: number;
  reason?: string;
}

@Injectable()
export class ResultsSyncService {
  private readonly logger = new Logger(ResultsSyncService.name);
  private customAdapters?: ProviderPostSyncAdapters;
  private customRedis?: RedisLike | null;

  constructor(
    private readonly repo: AnalyticsResultsRepository,
    @Optional() private readonly integrationManager?: IntegrationManager,
    @Optional() private readonly refreshService?: RefreshIntegrationService,
    @Optional() private readonly temporalService?: TemporalService,
    @Optional() private readonly trackedLinks?: TrackedLinksService,
    @Optional() private readonly analyticsSnapshots?: AnalyticsSnapshotService
  ) {}

  setAdaptersForTest(adapters: ProviderPostSyncAdapters): void {
    this.customAdapters = adapters;
  }

  setRedisForTest(redis: RedisLike | null): void {
    this.customRedis = redis;
  }

  private get redis(): RedisLike | null {
    if (this.customRedis !== undefined) return this.customRedis;
    return (ioRedis as unknown as RedisLike) ?? null;
  }

  private buildAdapters(): ProviderPostSyncAdapters {
    if (this.customAdapters) return this.customAdapters;
    return new ProviderPostSyncAdapters({
      redis: this.redis,
      telegramMetrics: {
        findByChannelChatId: (channelChatId, messageIds) =>
          this.repo.findTelegramMetricsByChatId(channelChatId, messageIds),
      },
    });
  }

  private backoffKey(organizationId: string, integrationId: string): string {
    return `cf:analytics-sync:backoff:${organizationId}:${integrationId}`;
  }

  private emptyChannelCheckedKey(
    organizationId: string,
    integrationId: string
  ): string {
    return `cf:analytics-sync:checked:${organizationId}:${integrationId}`;
  }

  private channelSyncLockKey(
    organizationId: string,
    integrationId: string
  ): string {
    return `cf:analytics-sync:lock:${organizationId}:${integrationId}`;
  }

  private async getChannelCheckedAt(
    organizationId: string,
    integrationId: string
  ): Promise<number | null> {
    if (!this.redis) return null;
    try {
      const raw = await this.redis.get(
        this.emptyChannelCheckedKey(organizationId, integrationId)
      );
      if (!raw) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private async markChannelChecked(
    organizationId: string,
    integrationId: string,
    nowMs: number,
    ttlSeconds = 4 * 3_600
  ): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.set(
        this.emptyChannelCheckedKey(organizationId, integrationId),
        String(nowMs),
        'EX',
        ttlSeconds
      );
    } catch {
      // Best-effort Redis check stamp
    }
  }

  private async acquireChannelSyncLock(
    organizationId: string,
    integrationId: string
  ): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const acquired = await this.redis.set(
        this.channelSyncLockKey(organizationId, integrationId),
        '1',
        'EX',
        CHANNEL_SYNC_LOCK_TTL_SECONDS,
        'NX'
      );
      return (
        acquired === 'OK' ||
        acquired === ('1' as any) ||
        acquired === (true as any)
      );
    } catch {
      return true;
    }
  }

  private async releaseChannelSyncLock(
    organizationId: string,
    integrationId: string
  ): Promise<void> {
    if (!this.redis?.del) return;
    try {
      await this.redis.del(
        this.channelSyncLockKey(organizationId, integrationId)
      );
    } catch {
      // Best-effort Redis lock release
    }
  }

  private async isChannelRateLimited(
    organizationId: string,
    integrationId: string
  ): Promise<boolean> {
    if (!this.redis) return false;
    try {
      const val = await this.redis.get(
        this.backoffKey(organizationId, integrationId)
      );
      return Boolean(val);
    } catch {
      return false;
    }
  }

  private async setChannelRateLimitBackoff(
    organizationId: string,
    integrationId: string,
    seconds: number
  ): Promise<void> {
    if (!this.redis) return;
    const ttl = Math.min(3_600, Math.max(30, Math.ceil(seconds)));
    try {
      await this.redis.set(
        this.backoffKey(organizationId, integrationId),
        String(Date.now() + ttl * 1_000),
        'EX',
        ttl
      );
    } catch {
      // Best-effort Redis backoff
    }
  }

  /**
   * Scrubs or hides external imported post metrics when a channel is disconnected, disabled, or deleted.
   * Preserves native `Post` rows and owner-authored `ContentPiece` entities while removing external platform observations.
   */
  async scrubDisconnectedChannel(
    organizationId: string,
    integrationId: string,
    mode: 'hide' | 'purge' = 'purge'
  ): Promise<{ hiddenPosts: number; deletedSnapshots: number }> {
    if (!organizationId || !integrationId) {
      return { hiddenPosts: 0, deletedSnapshots: 0 };
    }
    return this.repo.scrubChannelAnalytics(organizationId, integrationId, mode);
  }

  /**
   * Triggers background initial backfill Temporal workflow on `taskQueue: 'main'` when a channel is connected.
   * Safe no-op if Temporal client is unavailable in unit tests.
   */
  async triggerInitialChannelBackfill(
    organizationId: string,
    integrationId: string
  ): Promise<boolean> {
    if (!organizationId || !integrationId) return false;
    try {
      const rawClient = this.temporalService?.client?.getRawClient?.();
      if (!rawClient?.workflow) return false;
      await rawClient.workflow.start(CHANNEL_INITIAL_BACKFILL_WORKFLOW_V1, {
        workflowId: `post-metrics-backfill-v1-${organizationId}-${integrationId}`,
        taskQueue: 'main',
        args: [{ organizationId, integrationId }],
      });
      return true;
    } catch (err) {
      this.logger.warn(
        `Initial backfill workflow trigger skipped for ${integrationId}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return false;
    }
  }

  private async ensureFreshToken(integration: any, now: Date): Promise<any> {
    const providerId = String(integration.providerIdentifier || '');
    if (!integration.tokenExpiration || !integration.refreshToken) {
      return integration;
    }
    const expiresMs = new Date(integration.tokenExpiration).getTime();
    if (
      !Number.isFinite(expiresMs) ||
      expiresMs > now.getTime() + TOKEN_REFRESH_BUFFER_MS
    ) {
      return integration;
    }
    const isExpired = expiresMs <= now.getTime();
    const canRefresh = isExpired
      ? hasSeparateRefreshToken(providerId)
      : isRefreshableOAuthProvider(providerId);
    if (!canRefresh || !this.refreshService) {
      return integration;
    }
    try {
      const refreshed = await this.refreshService.refresh(integration);
      const accessToken = extractRefreshedAccessToken(refreshed);
      if (accessToken) {
        return { ...integration, token: accessToken };
      }
      const reloaded = await this.repo.findIntegrationForOrg(
        integration.organizationId,
        integration.id,
        true
      );
      return reloaded ?? integration;
    } catch {
      return integration;
    }
  }

  /**
   * Synchronizes a single workspace channel:
   * 1) Upserts native published Content Factory posts
   * 2) Imports latest 30–50 external channel posts from the social platform
   * 3) Refreshes metrics for active posts and writes deduplicated `24h | 72h | 7d | 30d | latest` snapshots (`null != 0`)
   * 4) Reconciles cross-platform `AnalyticsReleaseGroup` within `organizationId`.
   */
  async syncChannel(
    organizationId: string,
    integrationId: string,
    options: { now?: Date; importLimit?: number; forceImport?: boolean } = {}
  ): Promise<SyncChannelResult> {
    const now = options.now ?? new Date();
    const integration = await this.repo.findIntegrationForOrg(
      organizationId,
      integrationId
    );
    if (!integration) {
      return { status: 'not_found', importedCount: 0, updatedSnapshots: 0 };
    }

    if (
      integration.deletedAt ||
      integration.disabled ||
      integration.inBetweenSteps
    ) {
      await this.scrubDisconnectedChannel(
        organizationId,
        integrationId,
        integration.deletedAt ? 'purge' : 'hide'
      );
      return {
        status: 'skipped_inactive',
        importedCount: 0,
        updatedSnapshots: 0,
      };
    }

    if (integration.refreshNeeded) {
      return {
        status: 'needs_reconnect',
        importedCount: 0,
        updatedSnapshots: 0,
      };
    }

    if (await this.isChannelRateLimited(organizationId, integrationId)) {
      return { status: 'rate_limited', importedCount: 0, updatedSnapshots: 0 };
    }

    const lockAcquired = await this.acquireChannelSyncLock(
      organizationId,
      integrationId
    );
    if (!lockAcquired) {
      return { status: 'already_syncing', importedCount: 0, updatedSnapshots: 0 };
    }

    try {
      await this.repo.reactivateHiddenChannelPosts(
        organizationId,
        integrationId,
        String(integration.providerIdentifier)
      );

      const activeIntegration = await this.ensureFreshToken(integration, now);
      if (activeIntegration.refreshNeeded) {
        return {
          status: 'needs_reconnect',
          importedCount: 0,
          updatedSnapshots: 0,
        };
      }
      const adapters = this.buildAdapters();
      const platform = String(activeIntegration.providerIdentifier);
      const isPublicTelegram =
        platform === 'telegram' &&
        Boolean(
          normalizeTelegramPublicUsername(activeIntegration.internalId) ??
            normalizeTelegramPublicUsername(activeIntegration.profile)
        );
      const expectsPrimaryViewsOrReach =
        platform !== 'linkedin' &&
        (platform !== 'telegram' || isPublicTelegram);

      // Step 1: Upsert native PUBLISHED posts of this channel
      const nativePosts = await this.repo.listNativePublishedPostsForChannel(
        organizationId,
        integrationId,
        100
      );

      for (const np of nativePosts) {
        const externalId =
          np.releaseId && np.releaseId !== 'missing'
            ? String(np.releaseId)
            : `native:${np.id}`;
        const tagNames = (np.tags ?? [])
          .map((tp: any) => tp?.tag?.name)
          .filter(
            (n: unknown): n is string =>
              typeof n === 'string' && Boolean(n.trim())
          );
        const format = inferNativePostFormat(platform, np.settings, np.image);
        const title = firstHeadingOrLine(np.title, np.content);
        const excerpt = cleanExcerpt(np.content);

        await this.repo.upsertNativePublishedPost(organizationId, {
          integrationId,
          postId: np.id,
          externalPostId: externalId,
          platform,
          format,
          title,
          excerpt,
          externalUrl: np.releaseURL ?? null,
          publishedAt: np.publishDate,
          customTags: tagNames,
        });
      }

      const syncCtx: ChannelSyncContext = {
        organizationId,
        integrationId,
        platform,
        internalId: String(activeIntegration.internalId || ''),
        accessToken: String(activeIntegration.token || ''),
        profile: activeIntegration.profile ?? null,
      };

      let importedCount = 0;
      let updatedSnapshots = 0;

      const executeProviderCalls = async (ctxToUse: ChannelSyncContext) => {
        const inlineReadings = new Map<string, RawPostMetricsReading>();

        // Step 2: Import recent 30–50 external posts from the connected channel
        if (adapters.supportsExternalImport(platform)) {
          const imported = await adapters.listRecentPosts(
            ctxToUse,
            options.importLimit ?? 40
          );
          for (const item of imported) {
            if (!item.externalPostId) continue;
            const format: ResultsFormat = (
              RESULTS_FORMATS as readonly string[]
            ).includes(item.format)
              ? item.format
              : 'post';
            const { created } = await this.repo.upsertExternalImportedPost(
              organizationId,
              {
                integrationId,
                externalPostId: item.externalPostId,
                platform,
                format,
                title: item.title,
                excerpt: item.excerpt,
                externalUrl: item.externalUrl,
                publishedAt: item.publishedAt,
              }
            );
            if (created) {
              importedCount += 1;
            }
            inlineReadings.set(item.externalPostId, item.metrics);
          }
        }

        // Step 3: Refresh metrics for due tracked posts (hot <6h, fresh <72h, maturing <=30d, or missing latest)
        const trackedRows = await this.repo.listActiveTrackedPostsForChannelSync(
          organizationId,
          integrationId,
          80
        );

        const idsNeedingBatchFetch: string[] = [];
        for (const row of trackedRows) {
          if (row.externalPostId.startsWith('native:')) continue;
          if (inlineReadings.has(row.externalPostId)) continue;
          const ageMs = now.getTime() - new Date(row.publishedAt).getTime();
          const sinceLastSyncMs = row.lastSyncedAt
            ? now.getTime() - new Date(row.lastSyncedAt).getTime()
            : Number.POSITIVE_INFINITY;
          const hasLatest = (row.snapshots ?? []).some(
            (s: any) => s.ageBucket === 'latest'
          );
          if (
            isPostDueForMetricRefresh({
              ageMs,
              sinceLastSyncMs,
              hasLatest,
              forceImport: options.forceImport,
            })
          ) {
            idsNeedingBatchFetch.push(row.externalPostId);
          }
        }

        if (
          idsNeedingBatchFetch.length > 0 &&
          adapters.supportsMetricSync(platform)
        ) {
          const fetched = await adapters.fetchPostMetricsBatch(
            ctxToUse,
            idsNeedingBatchFetch
          );
          for (const [extId, reading] of fetched.entries()) {
            inlineReadings.set(extId, reading);
          }
        }

        // Step 4: Persist deduplicated time-bucketed snapshots (`24h | 72h | 7d | 30d | latest`)
        for (const row of trackedRows) {
          if (row.externalPostId.startsWith('native:')) {
            continue;
          }
          const reading = inlineReadings.get(row.externalPostId) ?? null;
          if (!reading) continue;

          const hasPrimaryAttention =
            reading.views !== null || reading.reach !== null;
          const hasAnyCounter =
            hasPrimaryAttention ||
            reading.likes !== null ||
            reading.comments !== null ||
            reading.shares !== null ||
            reading.saves !== null ||
            reading.reactions !== null ||
            reading.clicks !== null;
          if (!hasAnyCounter) continue;

          const existingBuckets = new Set<string>(
            (row.snapshots ?? []).map((s: any) => String(s.ageBucket))
          );
          const candidateBuckets = resolveAgeBucketsToWrite(
            new Date(row.publishedAt),
            now,
            existingBuckets
          );
          // Never freeze immutable 24h/72h/7d/30d milestones with views: null on views-based platforms
          // when a transient limit/cap prevented measuring views in this tick!
          const bucketsToWrite =
            expectsPrimaryViewsOrReach && !hasPrimaryAttention
              ? candidateBuckets.filter((b) => b === 'latest')
              : candidateBuckets;

          for (const bucket of bucketsToWrite) {
            await this.repo.upsertMetricSnapshot(
              organizationId,
              row.id,
              bucket,
              reading,
              now
            );
            updatedSnapshots += 1;
          }

          if (!expectsPrimaryViewsOrReach || hasPrimaryAttention) {
            await this.repo.touchTrackedPostLastSyncedAt(
              organizationId,
              row.id,
              now
            );
          }
        }
      };

      try {
        await executeProviderCalls(syncCtx);
      } catch (err: any) {
        if (
          err instanceof ProviderSyncAuthError ||
          err?.code === 'PROVIDER_AUTH_EXPIRED'
        ) {
          // One retry if provider has a separate refresh token; otherwise mark refreshNeeded cleanly.
          if (
            hasSeparateRefreshToken(platform) &&
            activeIntegration.refreshToken &&
            this.refreshService
          ) {
            try {
              const retried =
                await this.refreshService.refresh(activeIntegration);
              let newAccessToken = extractRefreshedAccessToken(retried);
              if (!newAccessToken && retried) {
                const reloaded = await this.repo.findIntegrationForOrg(
                  organizationId,
                  integrationId,
                  true
                );
                if (reloaded?.token && reloaded.token !== syncCtx.accessToken) {
                  newAccessToken = String(reloaded.token);
                }
              }
              if (newAccessToken) {
                await executeProviderCalls({
                  ...syncCtx,
                  accessToken: newAccessToken,
                });
                await this.analyticsSnapshots
                  ?.captureOne(
                    {
                      id: activeIntegration.id,
                      organizationId,
                      internalId: String(activeIntegration.internalId || ''),
                      providerIdentifier: platform,
                      token: newAccessToken,
                    },
                    now
                  )
                  .catch(() => 0);
                await this.markChannelChecked(
                  organizationId,
                  integrationId,
                  now.getTime()
                );
                await this.reconcileAutoReleaseGroups(organizationId);
                return { status: 'ok', importedCount, updatedSnapshots };
              }
            } catch {
              // Fall through to mark refreshNeeded
            }
          }
          await this.repo.markIntegrationRefreshNeeded(
            organizationId,
            integrationId
          );
          return {
            status: 'needs_reconnect',
            importedCount,
            updatedSnapshots,
            reason: err.code,
          };
        }
        if (
          err instanceof ProviderSyncRateLimitError ||
          err?.code === 'PROVIDER_RATE_LIMITED'
        ) {
          await this.setChannelRateLimitBackoff(
            organizationId,
            integrationId,
            typeof err.retryAfterSeconds === 'number'
              ? err.retryAfterSeconds
              : 300
          );
          return {
            status: 'rate_limited',
            importedCount,
            updatedSnapshots,
            reason: err.code,
          };
        }
        throw err;
      }

      await this.analyticsSnapshots
        ?.captureOne(
          {
            id: activeIntegration.id,
            organizationId,
            internalId: String(activeIntegration.internalId || ''),
            providerIdentifier: platform,
            token: syncCtx.accessToken,
          },
          now
        )
        .catch(() => 0);
      await this.markChannelChecked(
        organizationId,
        integrationId,
        now.getTime()
      );
      await this.trackedLinks
        ?.refreshWorkspaceKuttLinks(organizationId, { now })
        .catch(() => 0);
      await this.reconcileAutoReleaseGroups(organizationId);
      return { status: 'ok', importedCount, updatedSnapshots };
    } finally {
      await this.releaseChannelSyncLock(organizationId, integrationId);
    }
  }

  /**
   * Automatically groups tracked posts of `organizationId` into cross-platform `AnalyticsReleaseGroup`s
   * by: (1) explicit `releaseKey`, (2) shared `ContentPiece` (`ContentDerivation` or `_cfMcpMeta.pieceId`),
   * (3) `CampaignItemV1.campaignId`, or (4) multi-channel `Post.group` (`>= 2` posts).
   * Respects `releaseDetached = true` and `manualLocked = true`.
   */
  async reconcileAutoReleaseGroups(organizationId: string): Promise<number> {
    const {
      trackedWithNative,
      posts,
      derivations,
      campaignItems,
      piecesById,
    } = await this.repo.loadAutoReleaseReconciliationInputs(organizationId);
    if (!trackedWithNative.length) return 0;

    const postById = new Map<string, any>(posts.map((p: any) => [p.id, p]));
    const pieceByPostId = new Map<
      string,
      { pieceId: string; title: string | null }
    >();
    for (const d of derivations) {
      if (d.postId && d.contentPieceId) {
        pieceByPostId.set(d.postId, {
          pieceId: d.contentPieceId,
          title: d.piece?.title ?? null,
        });
      }
    }
    for (const p of posts) {
      if (!pieceByPostId.has(p.id)) {
        const settingsPieceId = extractPieceIdFromSettings(p.settings);
        if (settingsPieceId && piecesById.has(settingsPieceId)) {
          const foundPiece = piecesById.get(settingsPieceId)!;
          pieceByPostId.set(p.id, {
            pieceId: foundPiece.id,
            title: foundPiece.title,
          });
        }
      }
    }

    const campaignByPostId = new Map<string, string>();
    for (const item of campaignItems) {
      const payload = item.payload as Record<string, any> | null;
      const pId = payload?.postId ?? payload?.delivery?.postId;
      const cId = payload?.campaignId ?? item.parentId;
      if (typeof pId === 'string' && typeof cId === 'string') {
        campaignByPostId.set(pId, cId);
      }
    }

    // Count multi-channel Post.group occurrences (>= 2 distinct posts)
    const groupCounts = new Map<string, number>();
    for (const p of posts) {
      if (typeof p.group === 'string' && p.group) {
        groupCounts.set(p.group, (groupCounts.get(p.group) ?? 0) + 1);
      }
    }

    let linkedCount = 0;
    for (const tracked of trackedWithNative) {
      const post = postById.get(tracked.postId);
      if (!post) continue;

      if (tracked.releaseGroupId) {
        const currentRelease = await this.repo.findReleaseGroupLockState(
          organizationId,
          tracked.releaseGroupId
        );
        if (currentRelease?.manualLocked) continue;
      }

      const explicitKey = extractReleaseKeyFromSettings(post.settings);
      const pieceInfo = pieceByPostId.get(post.id);
      const campaignId =
        campaignByPostId.get(post.id) ??
        extractCampaignIdFromSettings(post.settings);
      const multiPostGroup =
        post.group && (groupCounts.get(post.group) ?? 0) >= 2
          ? String(post.group)
          : null;

      let canonicalKey: string | null = null;
      let origin = 'AUTO';
      const title =
        pieceInfo?.title ||
        firstHeadingOrLine(post.title, post.content) ||
        tracked.title ||
        'Release';

      if (explicitKey) {
        canonicalKey = explicitKey;
        origin = 'RELEASE_KEY';
      } else if (pieceInfo) {
        canonicalKey = `piece:${pieceInfo.pieceId}`;
        origin = 'PIECE';
      } else if (campaignId) {
        canonicalKey = `campaign:${campaignId}`;
        origin = 'CAMPAIGN';
      } else if (multiPostGroup) {
        canonicalKey = `group:${multiPostGroup}`;
        origin = 'POST_GROUP';
      }

      if (!canonicalKey) continue;

      const release = await this.repo.upsertReleaseGroupByKey(organizationId, {
        releaseKey: canonicalKey,
        title,
        origin,
        contentPieceId: pieceInfo?.pieceId ?? null,
        postGroup: multiPostGroup,
        campaignId: campaignId ?? null,
      });

      if (tracked.releaseGroupId !== release.id) {
        await this.repo.attachTrackedPostToRelease(
          organizationId,
          tracked.id,
          release.id
        );
        linkedCount += 1;
      }
    }

    return linkedCount;
  }

  /**
   * Registers release metadata (`releaseKey` / `pieceId`) for a native `Post` and,
   * ONLY once `post.state === 'PUBLISHED'`, indexes it as an active `AnalyticsTrackedPost`.
   * Drafts, reserved slots, scheduled posts, and in-flight async sends keep their `_cfMcpMeta`
   * on `Post.settings` and are indexed into `AnalyticsTrackedPost` only after `PUBLISHED` is confirmed.
   */
  async bindPublishedPostRelease(params: {
    organizationId: string;
    postId: string;
    integrationId: string;
    platform: string;
    format?: string | null;
    releaseKey?: string | null;
    pieceId?: string | null;
    campaignId?: string | null;
    now?: Date;
  }): Promise<{ releaseGroupId: string | null }> {
    const { organizationId, postId, integrationId, platform } = params;
    const post = await this.repo.findNativePostForOrg(organizationId, postId);
    if (!post) return { releaseGroupId: null };

    const canonicalKey = params.releaseKey?.trim()
      ? params.releaseKey.trim()
      : params.pieceId?.trim()
        ? `piece:${params.pieceId.trim()}`
        : params.campaignId?.trim()
          ? `campaign:${params.campaignId.trim()}`
          : null;
    if (!canonicalKey) return { releaseGroupId: null };

    let pieceTitle: string | null = null;
    let verifiedPieceId: string | null = null;
    if (params.pieceId?.trim()) {
      const piece = await this.repo.findContentPieceTitle(
        organizationId,
        params.pieceId.trim()
      );
      if (piece) {
        verifiedPieceId = piece.id;
        pieceTitle = piece.title;
      }
    }

    const title =
      pieceTitle ||
      firstHeadingOrLine(post.title, post.content) ||
      canonicalKey;
    const origin = params.releaseKey?.trim()
      ? 'RELEASE_KEY'
      : params.pieceId?.trim()
        ? 'PIECE'
        : 'CAMPAIGN';
    const release = await this.repo.upsertReleaseGroupByKey(organizationId, {
      releaseKey: canonicalKey,
      title,
      origin,
      contentPieceId: verifiedPieceId,
      campaignId: params.campaignId?.trim() || null,
    });

    // Never index DRAFT, QUEUE, or unconfirmed posts into active Results publications prematurely!
    if (post.state !== 'PUBLISHED') {
      return { releaseGroupId: release.id };
    }

    const externalId =
      post.releaseId && post.releaseId !== 'missing'
        ? String(post.releaseId)
        : `native:${post.id}`;
    const format = inferNativePostFormat(platform, post.settings, post.image);

    await this.repo.upsertNativePublishedPost(organizationId, {
      integrationId,
      postId: post.id,
      externalPostId: externalId,
      platform,
      format,
      title: firstHeadingOrLine(post.title, post.content),
      excerpt: cleanExcerpt(post.content),
      externalUrl: post.releaseURL ?? null,
      publishedAt: post.publishDate,
      releaseGroupId: release.id,
    });

    return { releaseGroupId: release.id };
  }

  /**
   * Synchronizes all active eligible channels of a single workspace.
   * - When `onlyStale: true` (background refresh on Results page visit), syncs only channels whose latest sync is older than `staleAfterMs` (default 15m).
   * - When `onlyStale: false` (explicit "Sync all" click), syncs all eligible channels subject to a 60s double-click cooldown.
   */
  async syncWorkspaceChannels(
    organizationId: string,
    options: {
      onlyStale?: boolean;
      staleAfterMs?: number;
      now?: Date;
      concurrency?: number;
    } = {}
  ): Promise<{
    status: 'ok';
    evaluatedChannels: number;
    syncedChannels: number;
    skippedChannels: number;
    alreadySyncingChannels: number;
    rateLimitedChannels: number;
    reconnectNeededChannels: number;
    syncedAt: string;
  }> {
    const now = options.now ?? new Date();
    const nowMs = now.getTime();
    const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_ON_VISIT_MS;
    const channels = await this.repo.listOrganizationIntegrations(organizationId);
    const adapters = this.buildAdapters();
    const eligible = channels.filter(
      (ch: any) =>
        !ch.deletedAt &&
        !ch.disabled &&
        !ch.inBetweenSteps &&
        !ch.refreshNeeded &&
        adapters.supportsMetricSync(String(ch.providerIdentifier))
    );

    const dueChannels: string[] = [];
    let skippedChannels = 0;

    for (const ch of eligible) {
      const checkedAtMs = await this.getChannelCheckedAt(organizationId, ch.id);
      if (options.onlyStale) {
        const latestTracked = await this.repo.findLatestTrackedPostForChannel(
          organizationId,
          ch.id
        );
        let isDue = false;
        if (!latestTracked || !latestTracked.lastSyncedAt) {
          isDue =
            checkedAtMs === null ||
            (latestTracked !== null &&
              checkedAtMs < new Date(latestTracked.publishedAt).getTime()) ||
            nowMs - checkedAtMs >= EMPTY_CHANNEL_RECHECK_MS;
        } else {
          const sinceSyncMs =
            nowMs - new Date(latestTracked.lastSyncedAt).getTime();
          isDue =
            sinceSyncMs >= staleAfterMs &&
            (checkedAtMs === null || nowMs - checkedAtMs >= staleAfterMs);
        }
        if (isDue) {
          dueChannels.push(ch.id);
        } else {
          skippedChannels += 1;
        }
      } else {
        if (
          checkedAtMs !== null &&
          nowMs - checkedAtMs < MANUAL_SYNC_COOLDOWN_MS
        ) {
          skippedChannels += 1;
        } else {
          dueChannels.push(ch.id);
        }
      }
    }

    const limit = pLimit(Math.max(1, Math.min(4, options.concurrency ?? 3)));
    let syncedChannels = 0;
    let alreadySyncingChannels = 0;
    let rateLimitedChannels = 0;
    let reconnectNeededChannels = 0;

    await Promise.all(
      dueChannels.map((integrationId) =>
        limit(async () => {
          try {
            const res = await this.syncChannel(organizationId, integrationId, {
              now,
              forceImport: !options.onlyStale,
              importLimit: 40,
            });
            if (res.status === 'ok') syncedChannels += 1;
            else if (res.status === 'already_syncing') {
              alreadySyncingChannels += 1;
            } else if (res.status === 'rate_limited') {
              rateLimitedChannels += 1;
            } else if (res.status === 'needs_reconnect') {
              reconnectNeededChannels += 1;
            } else if (res.status === 'skipped_inactive') {
              skippedChannels += 1;
            }
          } catch (err) {
            this.logger.warn(
              `Workspace channel sync failed for channel ${integrationId}: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        })
      )
    );

    return {
      status: 'ok',
      evaluatedChannels: eligible.length,
      syncedChannels,
      skippedChannels,
      alreadySyncingChannels,
      rateLimitedChannels,
      reconnectNeededChannels,
      syncedAt: now.toISOString(),
    };
  }

  /**
   * Adaptive scheduled sync across active channels (`p-limit` concurrency cap = 3):
   * - Never-synced channels or new posts published after last check -> sync
   * - Channels with posts `< 6h` old and `lastSyncedAt >= 25m` ago (30m tier with jitter guard) -> sync
   * - Channels with posts `< 72h` old and `lastSyncedAt >= 110m` ago (2h tier with jitter guard) -> sync
   * - Channels with posts `<= 30d` old and `lastSyncedAt >= 20h` ago -> sync
   * - Older channels with `lastSyncedAt >= 23h 45m` ago -> sync
   */
  async syncDueChannelsAdaptive(
    options: { now?: Date; concurrency?: number } = {}
  ): Promise<{
    evaluatedChannels: number;
    syncedChannels: number;
    rateLimitedChannels: number;
    reconnectNeededChannels: number;
  }> {
    const now = options.now ?? new Date();
    const nowMs = now.getTime();
    await this.repo.expireYouTubeMetrics(now);
    const supportedProviders = [
      'youtube',
      'instagram',
      'instagram-standalone',
      'tiktok',
      'threads',
      'telegram',
      'vk',
      'linkedin-page',
      'linkedin',
    ];
    const activeChannels = await this.repo.listGloballyEligibleSyncChannels(
      500,
      supportedProviders
    );

    const adapters = this.buildAdapters();
    const eligible = activeChannels.filter((ch) =>
      adapters.supportsMetricSync(String(ch.providerIdentifier))
    );

    const dueChannels: Array<{
      organizationId: string;
      integrationId: string;
    }> = [];
    for (const ch of eligible) {
      const latestTracked = await this.repo.findLatestTrackedPostForChannel(
        ch.organizationId,
        ch.id
      );
      const checkedAtMs = await this.getChannelCheckedAt(
        ch.organizationId,
        ch.id
      );

      if (
        isChannelDueForAdaptiveSync({
          latestTracked,
          checkedAtMs,
          nowMs,
        })
      ) {
        dueChannels.push({
          organizationId: ch.organizationId,
          integrationId: ch.id,
        });
      }
    }

    const limit = pLimit(Math.max(1, Math.min(8, options.concurrency ?? 3)));
    let syncedChannels = 0;
    let rateLimitedChannels = 0;
    let reconnectNeededChannels = 0;

    await Promise.all(
      dueChannels.map((item) =>
        limit(async () => {
          try {
            const res = await this.syncChannel(
              item.organizationId,
              item.integrationId,
              { now }
            );
            if (res.status === 'ok') syncedChannels += 1;
            else if (res.status === 'rate_limited') rateLimitedChannels += 1;
            else if (res.status === 'needs_reconnect') {
              reconnectNeededChannels += 1;
            }
          } catch (err) {
            this.logger.warn(
              `Adaptive post metric sync failed for channel ${item.integrationId}: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        })
      )
    );

    return {
      evaluatedChannels: eligible.length,
      syncedChannels,
      rateLimitedChannels,
      reconnectNeededChannels,
    };
  }
}
