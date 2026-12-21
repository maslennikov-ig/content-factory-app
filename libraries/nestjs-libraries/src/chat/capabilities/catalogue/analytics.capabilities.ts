import { z } from 'zod';
import type { Organization } from '@prisma/client';
import { AnalyticsController } from '@contentfactory/backend/api/routes/analytics.controller';
import { ResultsDashboardService } from '@contentfactory/nestjs-libraries/analytics-results/results-dashboard.service';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.service';
import {
  audienceMetricValue,
  audiencePeriodsOf,
  hasAudienceAnalytics,
} from '@contentfactory/nestjs-libraries/integrations/audience-analytics.rules';
import { defineCapability, door } from '../capability.types';
import { channelRow } from './channel.capabilities';
import { codedFailure } from './selection';
import { restrictedYoutubeEgress } from '../youtube-tool-egress';

/**
 * «Аналитика» from the chat (spec §5.2, §5.8, `kcxz.24`): the two tabs the
 * analytics page has — «Производство» (what went out and what failed, from our
 * own rows) and a channel's audience (what the platform reports). Both are
 * reads on doors without a policy, like the page: any member reads them.
 *
 * `analytics.production` calls `PostsService.getProductionAnalytics`, the
 * door's step. `analytics.channel` calls `IntegrationService.checkAnalytics`,
 * the door's step, which asks the platform; which channels have it, for which
 * periods and the one number a metric shows are the screen's rules
 * (`audience-analytics.rules.ts`), not a copy of them.
 */

const channelId = z
  .string()
  .min(1)
  .max(128)
  .describe('Channel id from workspace.snapshot or channels.list');

type Production = {
  period: { days: number; from: string; to: string };
  summary: {
    publishedVolume: number;
    failureCount: number;
    failureRate: number;
    averageLeadTimeHours: number;
  };
  originMix: Array<{ origin: string; count: number; percentage: number }>;
  failureReasons: Array<{ reason: string; count: number }>;
};

export const analyticsProduction = defineCapability({
  id: 'analytics.production',
  group: 'analytics',
  label: { ru: 'Производство', en: 'Production' },
  description:
    'Read «Производство» of the analytics page: for the last `days` (7, 30 or 90; 30 if unnamed) — how many posts went out (`published`), how many failed and the share of failures, the average hours from drafting to the slot (`null` with a `leadTimeNote` when nothing went out), where posts came from (`origins`: `WEB` the editor, `MCP` an agent over MCP, `API`, `AUTOPOST`, `CLI`, `UNKNOWN`) and the failure reasons as the platforms gave them. `channelId` narrows to one channel. From our own records; free.',
  input: z.object({
    days: z
      .union([z.literal(7), z.literal(30), z.literal(90)])
      .optional()
      .describe('The period in days: 7, 30 or 90; 30 if unnamed'),
    channelId: channelId.optional().describe('Only this channel, when the person named one'),
  }),
  risk: 'read',
  door: door(AnalyticsController, 'getProductionAnalytics'),
  // Failure reasons are what the platforms answered.
  untrusted: ['channel-post'],
  run: async (ctx, input) => {
    if (input.channelId) await channelRow(ctx, input.channelId);
    const days = input.days ?? 30;
    const posts = ctx.service(PostsService);
    const answer = (await (restrictedYoutubeEgress()
      ? posts.getProductionAnalytics(ctx.organizationId, days, input.channelId, undefined, true)
      : posts.getProductionAnalytics(ctx.organizationId, days, input.channelId))) as unknown as Production;
    return {
      days,
      channelId: input.channelId ?? null,
      published: answer.summary.publishedVolume,
      failed: answer.summary.failureCount,
      failureRatePercent: answer.summary.failureRate,
      // With nothing published there is no lead time to average: the service
      // answers 0, which the model read as «0 часов» (W4 walk P3-G).
      averageLeadTimeHours: answer.summary.publishedVolume > 0 ? answer.summary.averageLeadTimeHours : null,
      ...(answer.summary.publishedVolume > 0
        ? {}
        : {
            leadTimeNote:
              'Nothing went out in this period, so there is no drafting-to-slot time yet. Say that there is none yet; never say 0 hours.',
          }),
      origins: answer.originMix,
      failureReasons: answer.failureReasons.slice(0, 5),
    };
  },
  summarize: (output) => ({ ...output }),
});

/** The platform's metric, as the audience tab reads it. */
type PlatformMetric = {
  label: string;
  data: Array<{ total: number | string; date: string }>;
  average?: boolean;
  percentageChange?: number | null;
};

/** The longest period the platform answers that is not longer than asked. */
const periodFor = (platform: string, asked: number | undefined) => {
  const periods = audiencePeriodsOf(platform);
  if (!asked) return periods[0];
  return [...periods].reverse().find((one) => one <= asked) ?? periods[0];
};

export const analyticsChannel = defineCapability({
  id: 'analytics.channel',
  group: 'analytics',
  label: { ru: 'Аналитика канала', en: 'Channel analytics' },
  description:
    'Read a channel’s audience analytics, as the analytics page shows them: each metric the platform reports, with the latest observed value for audience stocks, a sum for daily flows or a mean when the provider marks the series as an average. Empty or unavailable measurements have value=null. Average is not a unit: only a confirmed percentage metric carries a percent suffix. changePercent is optional and compares the first and last stored observations when a nonzero baseline exists; it does not compare against the previous period. The period is 7 days unless the person named a longer one; a platform that does not answer that long gets the longest it answers (Telegram answers 7) — `days` says which. Telegram audience analytics provides only the subscriber count and our stored daily snapshots; it provides no views, forwards, reactions or discussion comments through this capability. Refused for a platform without analytics (`ANALYTICS_NOT_AVAILABLE`) or a channel switched off, waiting to be reconnected or not fully connected (`ANALYTICS_CHANNEL_OFF`). Automatically refreshes expired short-lived OAuth access tokens when the channel has a valid refresh token (matching pre-publish behavior); returns `ANALYTICS_CHANNEL_NEEDS_RECONNECT` only when refresh fails or no refresh token is available, and `ANALYTICS_UNAVAILABLE` when the platform fails to answer — neither means the channel had no activity. Asks the platform; free.',
  input: z.object({
    channelId,
    days: z
      .union([z.literal(7), z.literal(30), z.literal(90)])
      .optional()
      .describe('The period in days, only when the person named one'),
  }),
  risk: 'read',
  door: door(AnalyticsController, 'getIntegration'),
  // The channel's name was set on the platform.
  untrusted: ['workspace-text'],
  run: async (ctx, input) => {
    const row = await channelRow(ctx, input.channelId);
    const platform = row.providerIdentifier;
    if (!hasAudienceAnalytics(platform, { disableX: !!process.env.DISABLE_X_ANALYTICS })) {
      throw codedFailure(
        'ANALYTICS_NOT_AVAILABLE',
        'This platform gives no audience analytics here; «Производство» still counts what went out.'
      );
    }
    // A channel half connected (no page chosen yet) has nothing to ask the
    // platform about (review W4-24 F8).
    if (row.disabled || row.refreshNeeded || row.inBetweenSteps) {
      throw codedFailure(
        'ANALYTICS_CHANNEL_OFF',
        'The channel is switched off, waits to be reconnected or its connection is not finished, so the platform was not asked.'
      );
    }
    const days = periodFor(platform, input.days);
    // Refresh expired short-lived OAuth access tokens when the channel has a
    // valid refresh token (matching pre-publish parity). Channels without a
    // refresh token or with a revoked/failed refresh still refuse with
    // `ANALYTICS_CHANNEL_NEEDS_RECONNECT`, and failed platform calls refuse
    // with `ANALYTICS_UNAVAILABLE` (strictRefusal: true).
    const metrics = (await ctx
      .service(IntegrationService)
      .checkAnalytics({ id: ctx.organizationId } as Organization, row.id, String(days), false, {
        mayRefresh: true,
        strictRefusal: true,
      })) as unknown as
      | PlatformMetric[]
      | null;
    return {
      channelId: row.id,
      channel: row.name,
      platform,
      days,
      metrics: (metrics ?? []).map((metric) => ({
        label: metric.label,
        value: audienceMetricValue(metric),
        ...(typeof metric.percentageChange === 'number' && Number.isFinite(metric.percentageChange) ? { changePercent: metric.percentageChange } : {}),
      })),
    };
  },
  summarize: (output) => ({ ...output }),
});

const periodDaysInput = z
  .union([z.literal(7), z.literal(30), z.literal(90)])
  .optional()
  .describe('The period in days: 7, 30 or 90; defaults to 30 when omitted');

export const analyticsOverview = defineCapability({
  id: 'analytics.overview',
  group: 'analytics',
  label: { ru: 'Сводка результатов', en: 'Results overview' },
  description:
    'Read the unified «Результаты» (Results) dashboard overview for the caller’s workspace over `days` (7, 30 or 90; 30 by default): cross-platform KPI totals (`viewsOrReach`, `engagements`, zero-PII `linkClicks`, `followersTotal`, `followersDelta`, `publishedPosts`, `aboveNormPosts`, `aboveNormShare`), daily momentum points, connected channels with status and baseline readiness (`ready`, `collecting` when < 5 comparable posts, or `policy_restricted`), and conditional operational health (queue failures, channels needing reconnect or disabled). Unknown or unsupported metrics are strictly `null`, never `0`. Free.',
  input: z.object({
    days: periodDaysInput,
  }),
  risk: 'read',
  door: door(AnalyticsController, 'getResultsOverview'),
  untrusted: ['workspace-text', 'channel-post'],
  run: async (ctx, input) => {
    const days = input.days ?? 30;
    return ctx
      .service(ResultsDashboardService)
      .getOverview(ctx.organizationId, { days, ...(restrictedYoutubeEgress() ? {excludeRestricted: true} : {}) });
  },
  summarize: (output) => ({ ...output }),
});

export const analyticsPosts = defineCapability({
  id: 'analytics.posts',
  group: 'analytics',
  label: {
    ru: 'Результаты публикаций и выпусков',
    en: 'Publications and releases results',
  },
  description:
    'Read ranked publications (`mode: "posts"`, default) or cross-platform grouped topic releases (`mode: "releases"`) from «Результаты» for the caller’s workspace. Each publication includes its per-channel+format median baseline, hit verdict (`viral` ≥ 5×, `above_norm` ≥ 2×, `norm` 0.6×–2×, `below_norm` < 0.6×, `collecting` when < 5 comparable posts, or `policy_restricted`), `24h / 72h / 7d / 30d / latest` growth trajectory, depth metrics (`saveRatePer1k`, `shareRatePer1k`, `engagementRate`) and link clicks. Filter by `channelId`, `platform`, `format`, `tag`, `verdict`, `search`, `days` (7, 30 or 90) and `limit` (1..50, default 20). Unknown metrics stay `null`, never `0`. Free.',
  input: z.object({
    mode: z
      .enum(['posts', 'releases'])
      .optional()
      .describe(
        'Whether to list individual channel publications ("posts", default) or cross-platform grouped releases ("releases")'
      ),
    days: periodDaysInput,
    channelId: channelId
      .optional()
      .describe('Filter to one workspace channel id when named'),
    platform: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe(
        'Filter by platform identifier (e.g. telegram, instagram, youtube, tiktok, threads, vk, linkedin-page, linkedin)'
      ),
    format: z
      .enum([
        'short_video',
        'long_video',
        'post',
        'carousel',
        'thread',
        'story',
      ])
      .optional()
      .describe('Filter by normalized format'),
    tag: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe('Filter by workspace custom tag'),
    verdict: z
      .enum([
        'viral',
        'above_norm',
        'norm',
        'below_norm',
        'collecting',
        'policy_restricted',
      ])
      .optional()
      .describe('Filter by channel-norm verdict'),
    search: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Search by publication title, excerpt or tag'),
    sortBy: z
      .enum(['publishedAt', 'ratioToMedian', 'views', 'engagements', 'clicks'])
      .optional()
      .describe(
        'Sort publications or releases by metric ("publishedAt" default, "ratioToMedian" for top hits, "views", "engagements", or "clicks")'
      ),
    sortDir: z
      .enum(['asc', 'desc'])
      .optional()
      .describe('Sort direction ("desc" default, or "asc")'),
    offset: z
      .number()
      .int()
      .min(0)
      .max(5000)
      .optional()
      .describe('Pagination offset (default 0)'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe('Maximum rows returned (1..50, default 20)'),
  }),
  risk: 'read',
  door: door(AnalyticsController, 'getResultsPosts'),
  untrusted: ['workspace-text', 'channel-post'],
  run: async (ctx, input) => {
    if (input.channelId) {
      await channelRow(ctx, input.channelId);
    }
    const mode = input.mode ?? 'posts';
    const days = input.days ?? 30;
    const limit = input.limit ?? 20;
    const offset = input.offset ?? 0;
    const query = {
      days,
      ...(restrictedYoutubeEgress() ? {excludeRestricted: true} : {}),
      ...(input.channelId ? { integrationId: input.channelId } : {}),
      ...(input.platform ? { platform: input.platform } : {}),
      ...(input.format ? { format: input.format } : {}),
      ...(input.tag ? { tag: input.tag } : {}),
      ...(input.verdict ? { verdict: input.verdict } : {}),
      ...(input.search ? { search: input.search } : {}),
      ...(input.sortBy ? { sortBy: input.sortBy } : {}),
      ...(input.sortDir ? { sortDir: input.sortDir } : {}),
      offset,
      limit,
    };
    const dashboard = ctx.service(ResultsDashboardService);
    if (mode === 'releases') {
      const result = await dashboard.getReleases(ctx.organizationId, query);
      return {
        mode: 'releases' as const,
        days,
        total: result.total,
        releases: result.releases,
        suggestions: result.suggestions,
      };
    }
    const result = await dashboard.getPosts(ctx.organizationId, query);
    return {
      mode: 'posts' as const,
      days,
      total: result.total,
      posts: result.posts,
      facets: result.facets,
    };
  },
  summarize: (output) => ({ ...output }),
});

export const analyticsInsights = defineCapability({
  id: 'analytics.insights',
  group: 'analytics',
  label: {
    ru: 'Форматы, теги и кандидаты на повтор',
    en: 'Formats, tags, and evergreen candidates',
  },
  description:
    'Read «Результаты» performance insights for the caller’s workspace: breakdown by normalized platform formats (`short_video`, `long_video`, `post`, `carousel`, `thread`, `story`), breakdown by the workspace’s own custom tags (zero hardcoded rubrics), and the two-bucket Evergreen republish queue (`minAgeDays` default 60, optional `maxAgeDays` e.g. 90): `provenHits` (≥ 2× channel norm) and `highEngagementLowReach` (< 1× median reach with top-25% Save/Share/ER), excluding items republished in the last 45 days. Free.',
  input: z.object({
    days: periodDaysInput,
    minAgeDays: z
      .number()
      .int()
      .min(14)
      .max(365)
      .optional()
      .describe('Minimum post age in days for evergreen candidates (default 60)'),
    maxAgeDays: z
      .number()
      .int()
      .min(14)
      .max(730)
      .optional()
      .describe(
        'Optional maximum post age in days for evergreen candidates (e.g. 90 for the 60–90 day window)'
      ),
  }),
  risk: 'read',
  door: door(AnalyticsController, 'getResultsInsights'),
  untrusted: ['workspace-text', 'channel-post'],
  run: async (ctx, input) => {
    return ctx.service(ResultsDashboardService).getInsights(ctx.organizationId, {
      days: input.days ?? 30,
      ...(restrictedYoutubeEgress() ? {excludeRestricted: true} : {}),
      minAgeDays: input.minAgeDays ?? 60,
      ...(input.maxAgeDays !== undefined ? { maxAgeDays: input.maxAgeDays } : {}),
    });
  },
  summarize: (output) => ({ ...output }),
});

export const analyticsReleaseLink = defineCapability({
  id: 'analytics.release_link',
  group: 'analytics',
  entrances: ['mcp'],
  label: {
    ru: 'Привязать публикацию к релизу',
    en: 'Link publication to a release',
  },
  description:
    'Attach or reassign an existing workspace publication (including imported EXTERNAL posts such as TikTok Studio Web uploads) to an existing or new cross-platform Release by `releaseKey` or `releaseGroupId`, locking the release against auto-reconciliation overrides. Pass `force: true` only to move a post out of another manually locked release.',
  input: z.object({
    trackedPostId: z.string().min(1).max(128).describe('Tracked publication ID from analytics_posts(mode: "posts").'),
    releaseKey: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9._:-]+$/)
      .optional()
      .describe('Cross-platform release key (e.g. "launch-2026-q4-ep1"). Creates the release if it does not exist yet.'),
    releaseGroupId: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe('Existing releaseGroupId from analytics_posts(mode: "releases").'),
    title: z.string().min(1).max(240).optional().describe('Optional display title for the unified release.'),
    force: z.boolean().optional().describe('Allow reassigning a post already bound to a different manually locked release.'),
  }).strict(),
  risk: 'write',
  door: door(AnalyticsController, 'linkReleasePost'),
  untrusted: ['workspace-text'],
  run: async (ctx, input) => {
    try {
      return await ctx.service(ResultsDashboardService).linkPostToRelease(ctx.organizationId, {
        trackedPostId: input.trackedPostId,
        ...(input.releaseKey ? { releaseKey: input.releaseKey } : {}),
        ...(input.releaseGroupId ? { releaseGroupId: input.releaseGroupId } : {}),
        ...(input.title ? { title: input.title } : {}),
        ...(input.force !== undefined ? { force: input.force } : {}),
      });
    } catch (error) {
      const response = (error as { getResponse?: () => unknown })?.getResponse?.() as
        | { code?: unknown; message?: unknown }
        | undefined;
      if (typeof response?.code === 'string') {
        throw codedFailure(
          response.code,
          typeof response.message === 'string' ? response.message : response.code
        );
      }
      throw error;
    }
  },
  summarize: (output) => ({ ...output }),
});
