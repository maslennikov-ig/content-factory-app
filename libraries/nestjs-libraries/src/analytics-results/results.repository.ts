import { Injectable } from '@nestjs/common';
import { withYouTubeWriteFence } from '../database/prisma/integrations/youtube-write-fence';
import { expireYouTubeMetrics, purgeYouTubeMetrics } from './youtube-metrics-retention';
import { PrismaRepository, type PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import type {
  RawPostMetricsReading,
  ResultsAgeBucket,
  ResultsFormat,
} from './results.types';

export function inferNativePostFormat(
  platform: string,
  settingsRaw: string | null | undefined,
  imageRaw: string | null | undefined
): ResultsFormat {
  let parsedSettings: Record<string, any> = {};
  if (typeof settingsRaw === 'string' && settingsRaw.trim()) {
    try {
      parsedSettings = JSON.parse(settingsRaw) ?? {};
    } catch {
      parsedSettings = {};
    }
  }
  const mcpFormat = String(
    parsedSettings?._cfMcpMeta?.format || parsedSettings?.post_type || ''
  ).toLowerCase();
  if (
    mcpFormat === 'short' ||
    mcpFormat === 'reel' ||
    mcpFormat === 'clip' ||
    mcpFormat === 'short_video'
  ) {
    return 'short_video';
  }
  if (mcpFormat === 'long_video') return 'long_video';
  if (mcpFormat === 'story') return 'story';
  if (mcpFormat === 'carousel') return 'carousel';
  if (mcpFormat === 'thread') return 'thread';

  let mediaCount = 0;
  let hasVideo = false;
  if (typeof imageRaw === 'string' && imageRaw.trim()) {
    try {
      const arr = JSON.parse(imageRaw);
      if (Array.isArray(arr)) {
        mediaCount = arr.length;
        hasVideo = arr.some((item) =>
          /\.(mp4|mov|webm|m4v)(\?|$)/i.test(String(item?.path || ''))
        );
      }
    } catch {
      // Ignore malformed legacy media JSON
    }
  }

  if (platform === 'tiktok') {
    return mediaCount >= 2 && !hasVideo ? 'carousel' : 'short_video';
  }
  if (platform === 'youtube') {
    return hasVideo && mcpFormat !== 'short' ? 'long_video' : 'short_video';
  }
  if (platform === 'threads') {
    return mediaCount >= 2 ? 'carousel' : 'thread';
  }
  if (mediaCount >= 2 && !hasVideo) return 'carousel';
  if (hasVideo) {
    return platform === 'instagram' || platform === 'instagram-standalone'
      ? 'short_video'
      : 'long_video';
  }
  return 'post';
}

export function extractReleaseKeyFromSettings(
  settingsRaw: string | null | undefined
): string | null {
  if (typeof settingsRaw !== 'string' || !settingsRaw.trim()) return null;
  try {
    const parsed = JSON.parse(settingsRaw);
    const raw =
      parsed?._cfMcpMeta?.releaseKey ?? parsed?.releaseKey ?? null;
    if (typeof raw === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(raw.trim())) {
      return raw.trim();
    }
  } catch {
    return null;
  }
  return null;
}

export function extractPieceIdFromSettings(
  settingsRaw: string | null | undefined
): string | null {
  if (typeof settingsRaw !== 'string' || !settingsRaw.trim()) return null;
  try {
    const parsed = JSON.parse(settingsRaw);
    const raw = parsed?._cfMcpMeta?.pieceId ?? null;
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  } catch {
    return null;
  }
  return null;
}

export function extractCampaignIdFromSettings(
  settingsRaw: string | null | undefined
): string | null {
  if (typeof settingsRaw !== 'string' || !settingsRaw.trim()) return null;
  try {
    const parsed = JSON.parse(settingsRaw);
    const raw = parsed?._cfMcpMeta?.campaignId ?? null;
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  } catch {
    return null;
  }
  return null;
}

@Injectable()
export class AnalyticsResultsRepository {
  constructor(private readonly prisma: PrismaRepository<keyof PrismaService>) {}

  private get db(): Record<string, any> {
    return this.prisma.model as Record<string, any>;
  }

  private writeForChannel<T>(
    organizationId: string,
    integrationId: string,
    platform: string,
    write: (db: Record<string, any>) => Promise<T>
  ): Promise<T> {
    return platform === 'youtube'
      ? withYouTubeWriteFence(this.prisma.model, organizationId, integrationId, write)
      : write(this.db);
  }

  private async writeForTrackedPost<T>(
    organizationId: string,
    trackedPostId: string,
    write: (db: Record<string, any>, platform: string) => Promise<T>
  ): Promise<T> {
    const row = await this.db.analyticsTrackedPost.findFirst({
      where: { organizationId, id: trackedPostId },
      select: { integrationId: true, platform: true },
    });
    if (!row) throw new Error('Tracked publication no longer exists');
    return this.writeForChannel(organizationId, row.integrationId, row.platform, db => write(db, row.platform));
  }

  expireYouTubeMetrics(now: Date): Promise<void> {
    return expireYouTubeMetrics(this.prisma.model, now);
  }

  async findTelegramMetricsByChatId(
    channelChatId: string,
    messageIds?: readonly string[]
  ): Promise<
    Array<{
      channelMessageId: string;
      reactionCount: number;
      commentCount: number;
    }>
  > {
    if (!this.db.telegramPostMetric) return [];
    return this.db.telegramPostMetric.findMany({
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
    });
  }

  async findTelegramMetricsForTokens(channelTokens: readonly string[]): Promise<any[]> {
    if (!this.db.telegramPostMetric || !channelTokens.length) return [];
    return this.db.telegramPostMetric.findMany({
      where: { channelChatId: { in: [...channelTokens] } },
    });
  }

  async findIntegrationForOrg(
    organizationId: string,
    integrationId: string,
    activeOnly = false
  ): Promise<any | null> {
    return this.db.integration.findFirst({
      where: {
        id: integrationId,
        organizationId,
        ...(activeOnly ? { deletedAt: null } : {}),
      },
    });
  }

  async listOrganizationIntegrations(organizationId: string): Promise<any[]> {
    return this.db.integration.findMany({
      where: {
        organizationId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async listOrganizationIntegrationsForHealth(
    organizationId: string
  ): Promise<any[]> {
    return this.db.integration.findMany({
      where: { organizationId, deletedAt: null },
      select: {
        id: true,
        name: true,
        displayName: true,
        providerIdentifier: true,
        disabled: true,
        refreshNeeded: true,
      },
    });
  }

  async listGloballyEligibleSyncChannels(
    limit = 500,
    supportedProviders?: readonly string[]
  ): Promise<
    Array<{
      id: string;
      organizationId: string;
      providerIdentifier: string;
    }>
  > {
    return this.db.integration.findMany({
      where: {
        deletedAt: null,
        disabled: false,
        inBetweenSteps: false,
        refreshNeeded: false,
        ...(supportedProviders?.length
          ? { providerIdentifier: { in: [...supportedProviders] } }
          : {}),
      },
      orderBy: { updatedAt: 'asc' },
      select: {
        id: true,
        organizationId: true,
        providerIdentifier: true,
      },
      take: limit,
    });
  }

  async markIntegrationRefreshNeeded(
    organizationId: string,
    integrationId: string
  ): Promise<void> {
    await this.db.integration.updateMany({
      where: { id: integrationId, organizationId },
      data: { refreshNeeded: true },
    });
  }

  async scrubChannelAnalytics(
    organizationId: string,
    integrationId: string,
    mode: 'hide' | 'purge'
  ): Promise<{ hiddenPosts: number; deletedSnapshots: number }> {
    if (!this.db.analyticsTrackedPost) {
      return { hiddenPosts: 0, deletedSnapshots: 0 };
    }
    const channel = await this.db.integration.findFirst({
      where: { organizationId, id: integrationId },
      select: { providerIdentifier: true },
    });
    if (mode === 'purge' && channel?.providerIdentifier === 'youtube') {
      await this.prisma.model.$transaction(async tx => {
        const claim = await tx.integration.updateMany({
          where: { organizationId, id: integrationId, providerIdentifier: 'youtube', deletedAt: { not: null } },
          data: { id: integrationId },
        });
        if (claim.count === 1) await purgeYouTubeMetrics(tx, organizationId, integrationId);
      });
      return { hiddenPosts: 0, deletedSnapshots: 0 };
    }
    const externalPosts = await this.db.analyticsTrackedPost.findMany({
      where: {
        organizationId,
        integrationId,
        source: 'EXTERNAL',
      },
      select: { id: true },
    });
    const allChannelPosts = await this.db.analyticsTrackedPost.findMany({
      where: {
        organizationId,
        integrationId,
      },
      select: { id: true },
    });

    let deletedSnapshots = 0;
    if (
      mode === 'purge' &&
      allChannelPosts.length &&
      this.db.analyticsPostMetricSnapshot
    ) {
      const del = await this.db.analyticsPostMetricSnapshot.deleteMany({
        where: {
          organizationId,
          trackedPostId: { in: allChannelPosts.map((p: any) => p.id) },
        },
      });
      deletedSnapshots = del?.count ?? 0;
    }

    let hiddenPosts = 0;
    if (mode === 'purge' && externalPosts.length) {
      if (this.db.analyticsTrackedLink) {
        await this.db.analyticsTrackedLink.updateMany({
          where: {
            organizationId,
            trackedPostId: { in: externalPosts.map((p: any) => p.id) },
          },
          data: { trackedPostId: null },
        });
      }
      const delPosts = await this.db.analyticsTrackedPost.deleteMany({
        where: {
          organizationId,
          integrationId,
          source: 'EXTERNAL',
        },
      });
      hiddenPosts = delPosts?.count ?? 0;
      await this.db.analyticsTrackedPost.updateMany({
        where: { organizationId, integrationId, source: 'NATIVE' },
        data: { visibilityState: 'HIDDEN_DISCONNECTED' },
      });
    } else if (mode === 'purge') {
      const upd = await this.db.analyticsTrackedPost.updateMany({
        where: { organizationId, integrationId, source: 'NATIVE' },
        data: { visibilityState: 'HIDDEN_DISCONNECTED' },
      });
      hiddenPosts = upd?.count ?? 0;
    } else {
      const upd = await this.db.analyticsTrackedPost.updateMany({
        where: {
          organizationId,
          integrationId,
          source: 'EXTERNAL',
        },
        data: { visibilityState: 'HIDDEN_DISCONNECTED' },
      });
      hiddenPosts = upd?.count ?? 0;
    }

    return { hiddenPosts, deletedSnapshots };
  }

  async reactivateHiddenChannelPosts(
    organizationId: string,
    integrationId: string,
    platform = ''
  ): Promise<void> {
    if (!this.db.analyticsTrackedPost) return;
    await this.writeForChannel(organizationId, integrationId, platform, async db => {
      await db.analyticsTrackedPost.updateMany({
        where: {
          organizationId,
          integrationId,
          visibilityState: 'HIDDEN_DISCONNECTED',
        },
        data: { visibilityState: 'ACTIVE' },
      });
    });
  }

  async listNativePublishedPostsForChannel(
    organizationId: string,
    integrationId: string,
    take = 100
  ): Promise<any[]> {
    return this.db.post.findMany({
      where: {
        organizationId,
        integrationId,
        deletedAt: null,
        parentPostId: null,
        state: 'PUBLISHED',
      },
      include: {
        tags: {
          include: { tag: true },
        },
      },
      orderBy: { publishDate: 'desc' },
      take,
    });
  }

  async listNativePublishedPostsForChannels(
    organizationId: string,
    integrationIds: readonly string[],
    take = 150
  ): Promise<any[]> {
    if (!integrationIds.length) return [];
    return this.db.post.findMany({
      where: {
        organizationId,
        integrationId: { in: [...integrationIds] },
        deletedAt: null,
        parentPostId: null,
        state: 'PUBLISHED',
      },
      include: {
        tags: { include: { tag: true } },
      },
      orderBy: { publishDate: 'desc' },
      take,
    });
  }

  async listTrackedPostsByNativeIds(
    organizationId: string,
    postIds: readonly string[]
  ): Promise<
    Array<{
      id: string;
      postId: string | null;
      externalPostId: string;
      format: string;
      visibilityState?: string;
    }>
  > {
    if (!postIds.length || !this.db.analyticsTrackedPost) return [];
    return this.db.analyticsTrackedPost.findMany({
      where: {
        organizationId,
        postId: { in: [...postIds] },
      },
      select: {
        id: true,
        postId: true,
        externalPostId: true,
        format: true,
        visibilityState: true,
      },
    });
  }

  /**
   * Upserts a `PUBLISHED` native `Post` into `AnalyticsTrackedPost`, cleanly migrating
   * any earlier `native:<postId>` key to the final provider `releaseId` without duplicate rows,
   * and propagates `trackedPostId` / `releaseGroupId` onto any `AnalyticsTrackedLink` bound to `postId`.
   */
  async upsertNativePublishedPost(
    organizationId: string,
    params: {
      integrationId: string;
      postId: string;
      externalPostId: string;
      platform: string;
      format: ResultsFormat;
      title: string | null;
      excerpt: string | null;
      externalUrl: string | null;
      publishedAt: Date;
      customTags?: string[];
      releaseGroupId?: string | null;
    }
  ): Promise<any> {
    return this.writeForChannel(organizationId, params.integrationId, params.platform, async db => {
      const existingByPost = await db.analyticsTrackedPost.findFirst({
        where: {
          organizationId,
          postId: params.postId,
        },
      });

      const existingByExternal = await db.analyticsTrackedPost.findUnique({
        where: {
          organizationId_integrationId_externalPostId: {
            organizationId,
            integrationId: params.integrationId,
            externalPostId: params.externalPostId,
          },
        },
      });

      let saved: any;
      if (
        existingByPost &&
        existingByExternal &&
        existingByPost.id !== existingByExternal.id
      ) {
        // Merge the provisional `native:<id>` stub into the real `externalPostId` row
        const mergedReleaseGroupId =
          params.releaseGroupId ??
          existingByPost.releaseGroupId ??
          existingByExternal.releaseGroupId ??
          null;
        saved = await db.analyticsTrackedPost.update({
          where: {
            organizationId_id: {
              organizationId,
              id: existingByExternal.id,
            },
          },
          data: {
            postId: params.postId,
            format: params.format,
            source: 'NATIVE',
            title: params.platform === 'youtube' ? params.title : (params.title ?? existingByExternal.title),
            excerpt: params.platform === 'youtube' ? params.excerpt : (params.excerpt ?? existingByExternal.excerpt),
            externalUrl: params.platform === 'youtube' ? params.externalUrl : (params.externalUrl ?? existingByExternal.externalUrl),
            customTags: params.customTags?.length
              ? params.customTags
              : existingByPost.customTags,
            ...(mergedReleaseGroupId ? { releaseGroupId: mergedReleaseGroupId } : {}),
            visibilityState: 'ACTIVE',
          },
        });
        if (db.analyticsTrackedLink) {
          await db.analyticsTrackedLink.updateMany({
            where: { organizationId, trackedPostId: existingByPost.id },
            data: {
              trackedPostId: saved.id,
              ...(saved.releaseGroupId
                ? { releaseGroupId: saved.releaseGroupId }
                : {}),
            },
          });
        }
        await db.analyticsTrackedPost.delete({
          where: {
            organizationId_id: {
              organizationId,
              id: existingByPost.id,
            },
          },
        });
      } else if (existingByPost) {
        saved = await db.analyticsTrackedPost.update({
          where: {
            organizationId_id: {
              organizationId,
              id: existingByPost.id,
            },
          },
          data: {
            externalPostId: params.externalPostId,
            format: params.format,
            source: 'NATIVE',
            title: params.platform === 'youtube' ? params.title : (params.title ?? existingByPost.title),
            excerpt: params.platform === 'youtube' ? params.excerpt : (params.excerpt ?? existingByPost.excerpt),
            externalUrl: params.platform === 'youtube' ? params.externalUrl : (params.externalUrl ?? existingByPost.externalUrl),
            ...(params.customTags?.length ? { customTags: params.customTags } : {}),
            ...(params.releaseGroupId ? { releaseGroupId: params.releaseGroupId } : {}),
            visibilityState: 'ACTIVE',
          },
        });
      } else {
        saved = await db.analyticsTrackedPost.upsert({
          where: {
            organizationId_integrationId_externalPostId: {
              organizationId,
              integrationId: params.integrationId,
              externalPostId: params.externalPostId,
            },
          },
          create: {
            organizationId,
            integrationId: params.integrationId,
            postId: params.postId,
            externalPostId: params.externalPostId,
            platform: params.platform,
            format: params.format,
            source: 'NATIVE',
            title: params.title,
            excerpt: params.excerpt,
            externalUrl: params.externalUrl,
            publishedAt: params.publishedAt,
            customTags: params.customTags ?? [],
            releaseGroupId: params.releaseGroupId ?? null,
            visibilityState: 'ACTIVE',
          },
          update: {
            postId: params.postId,
            format: params.format,
            source: 'NATIVE',
            title: params.platform === 'youtube' ? params.title : (params.title ?? undefined),
            excerpt: params.platform === 'youtube' ? params.excerpt : (params.excerpt ?? undefined),
            externalUrl: params.platform === 'youtube' ? params.externalUrl : (params.externalUrl ?? undefined),
            ...(params.customTags?.length ? { customTags: params.customTags } : {}),
            ...(params.releaseGroupId ? { releaseGroupId: params.releaseGroupId } : {}),
            visibilityState: 'ACTIVE',
          },
        });
      }

      if (db.analyticsTrackedLink) {
        await db.analyticsTrackedLink.updateMany({
          where: { organizationId, postId: params.postId },
          data: {
            trackedPostId: saved.id,
            integrationId: params.integrationId,
            ...(saved.releaseGroupId ? { releaseGroupId: saved.releaseGroupId } : {}),
          },
        });
      }

      return saved;
    });
  }

  async upsertExternalImportedPost(
    organizationId: string,
    params: {
      integrationId: string;
      externalPostId: string;
      platform: string;
      format: ResultsFormat;
      title: string | null;
      excerpt: string | null;
      externalUrl: string | null;
      publishedAt: Date;
    }
  ): Promise<{ created: boolean; row: any }> {
    return this.writeForChannel(organizationId, params.integrationId, params.platform, async db => {
      const existing = await db.analyticsTrackedPost.findUnique({
        where: {
          organizationId_integrationId_externalPostId: {
            organizationId,
            integrationId: params.integrationId,
            externalPostId: params.externalPostId,
          },
        },
      });
      if (!existing) {
        const row = await db.analyticsTrackedPost.create({
          data: {
            organizationId,
            integrationId: params.integrationId,
            externalPostId: params.externalPostId,
            platform: params.platform,
            format: params.format,
            source: 'EXTERNAL',
            title: params.title,
            excerpt: params.excerpt,
            externalUrl: params.externalUrl,
            publishedAt: params.publishedAt,
            visibilityState: 'ACTIVE',
          },
        });
        return { created: true, row };
      }
      const row = await db.analyticsTrackedPost.update({
        where: {
          organizationId_id: {
            organizationId,
            id: existing.id,
          },
        },
        data: {
          format: existing.source === 'EXTERNAL' ? params.format : existing.format,
          title: params.platform === 'youtube' ? (existing.source === 'EXTERNAL' ? params.title : existing.title) : (existing.title ?? params.title),
          excerpt: params.platform === 'youtube' ? (existing.source === 'EXTERNAL' ? params.excerpt : existing.excerpt) : (existing.excerpt ?? params.excerpt),
          externalUrl: params.platform === 'youtube' ? (existing.source === 'EXTERNAL' ? params.externalUrl : existing.externalUrl) : (existing.externalUrl ?? params.externalUrl),
          visibilityState: 'ACTIVE',
        },
      });
      return { created: false, row };
    });
  }

  async listActiveTrackedPostsForChannelSync(
    organizationId: string,
    integrationId: string,
    take = 80
  ): Promise<any[]> {
    return this.db.analyticsTrackedPost.findMany({
      where: {
        organizationId,
        integrationId,
        visibilityState: 'ACTIVE',
      },
      include: {
        snapshots: {
          select: { ageBucket: true },
        },
      },
      orderBy: { publishedAt: 'desc' },
      take,
    });
  }

  async findLatestTrackedPostForChannel(
    organizationId: string,
    integrationId: string
  ): Promise<{ publishedAt: Date; lastSyncedAt: Date | null } | null> {
    return this.db.analyticsTrackedPost.findFirst({
      where: {
        organizationId,
        integrationId,
        visibilityState: 'ACTIVE',
      },
      orderBy: { publishedAt: 'desc' },
      select: { publishedAt: true, lastSyncedAt: true },
    });
  }

  /**
   * Writes deduplicated `24h | 72h | 7d | 30d | latest` snapshot buckets.
   * On `latest` updates, only non-null incoming fields overwrite existing counters so a transient partial fetch never erases known values,
   * while initial creation writes `null` honestly (`null !== 0`).
   */
  async upsertMetricSnapshot(
    organizationId: string,
    trackedPostId: string,
    ageBucket: ResultsAgeBucket,
    reading: RawPostMetricsReading,
    observedAt: Date
  ): Promise<void> {
    return this.writeForTrackedPost(organizationId, trackedPostId, async (db, platform) => {
      const nonNullPatch: Record<string, unknown> = { observedAt };
      const fields: Array<keyof RawPostMetricsReading> = [
        'views',
        'reach',
        'likes',
        'comments',
        'shares',
        'saves',
        'reactions',
        'clicks',
        'watchTimeSeconds',
        'avgViewDurationSeconds',
        'avgViewPercentage',
        'subscribersGained',
      ];
      for (const key of fields) {
        if (platform === 'youtube' || (reading[key] !== null && reading[key] !== undefined)) {
          nonNullPatch[key] = reading[key] ?? null;
        }
      }

      await db.analyticsPostMetricSnapshot.upsert({
        where: {
          organizationId_trackedPostId_ageBucket: {
            organizationId,
            trackedPostId,
            ageBucket,
          },
        },
        create: {
          organizationId,
          trackedPostId,
          ageBucket,
          views: reading.views,
          reach: reading.reach,
          likes: reading.likes,
          comments: reading.comments,
          shares: reading.shares,
          saves: reading.saves,
          reactions: reading.reactions,
          clicks: reading.clicks,
          watchTimeSeconds: reading.watchTimeSeconds,
          avgViewDurationSeconds: reading.avgViewDurationSeconds,
          avgViewPercentage: reading.avgViewPercentage,
          subscribersGained: reading.subscribersGained,
          observedAt,
        },
        update: ageBucket === 'latest' ? nonNullPatch : {},
      });
    });
  }

  async touchTrackedPostLastSyncedAt(
    organizationId: string,
    trackedPostId: string,
    lastSyncedAt: Date
  ): Promise<void> {
    return this.writeForTrackedPost(organizationId, trackedPostId, async db => {
      await db.analyticsTrackedPost.update({
        where: {
          organizationId_id: {
            organizationId,
            id: trackedPostId,
          },
        },
        data: { lastSyncedAt },
      });
    });
  }

  async loadAutoReleaseReconciliationInputs(organizationId: string): Promise<{
    trackedWithNative: any[];
    posts: any[];
    derivations: any[];
    campaignItems: any[];
    piecesById: Map<string, { id: string; title: string | null }>;
  }> {
    const trackedWithNative = await this.db.analyticsTrackedPost.findMany({
      where: {
        organizationId,
        postId: { not: null },
        releaseDetached: false,
      },
      select: {
        id: true,
        postId: true,
        title: true,
        excerpt: true,
        releaseGroupId: true,
      },
    });
    if (!trackedWithNative.length) {
      return {
        trackedWithNative: [],
        posts: [],
        derivations: [],
        campaignItems: [],
        piecesById: new Map(),
      };
    }

    const postIds = trackedWithNative
      .map((t: any) => t.postId)
      .filter((id: unknown): id is string => typeof id === 'string');

    const [posts, derivations, campaignItems] = await Promise.all([
      this.db.post.findMany({
        where: { organizationId, id: { in: postIds }, deletedAt: null },
        select: {
          id: true,
          group: true,
          title: true,
          content: true,
          settings: true,
        },
      }),
      this.db.contentDerivation
        ? this.db.contentDerivation.findMany({
            where: { organizationId, postId: { in: postIds } },
            select: {
              postId: true,
              contentPieceId: true,
              piece: { select: { title: true } },
            },
          })
        : Promise.resolve([]),
      this.db.socialFactoryRecord
        ? this.db.socialFactoryRecord.findMany({
            where: {
              organizationId,
              kind: 'campaign_item',
              deletedAt: null,
              invalidatedAt: null,
            },
            select: { id: true, parentId: true, payload: true },
          })
        : Promise.resolve([]),
    ]);

    const settingsPieceIds = [
      ...new Set(
        posts
          .map((p: any) => extractPieceIdFromSettings(p.settings))
          .filter((id: unknown): id is string => typeof id === 'string')
      ),
    ];
    const piecesById = new Map<string, { id: string; title: string | null }>();
    if (settingsPieceIds.length && this.db.contentPiece) {
      const pieceRows = await this.db.contentPiece.findMany({
        where: { organizationId, id: { in: settingsPieceIds } },
        select: { id: true, title: true },
      });
      for (const row of pieceRows) {
        piecesById.set(row.id, { id: row.id, title: row.title ?? null });
      }
    }

    return {
      trackedWithNative,
      posts,
      derivations,
      campaignItems,
      piecesById,
    };
  }

  async findReleaseGroupLockState(
    organizationId: string,
    releaseGroupId: string
  ): Promise<{ manualLocked: boolean } | null> {
    return this.db.analyticsReleaseGroup.findFirst({
      where: { organizationId, id: releaseGroupId },
      select: { manualLocked: true },
    });
  }

  async upsertReleaseGroupByKey(
    organizationId: string,
    params: {
      releaseKey: string;
      title: string;
      origin: string;
      contentPieceId?: string | null;
      postGroup?: string | null;
      campaignId?: string | null;
    }
  ): Promise<any> {
    return this.db.analyticsReleaseGroup.upsert({
      where: {
        organizationId_releaseKey: {
          organizationId,
          releaseKey: params.releaseKey,
        },
      },
      create: {
        organizationId,
        title: params.title,
        releaseKey: params.releaseKey,
        origin: params.origin,
        contentPieceId: params.contentPieceId ?? null,
        postGroup: params.postGroup ?? null,
        campaignId: params.campaignId ?? null,
      },
      update: {
        ...(params.contentPieceId ? { contentPieceId: params.contentPieceId } : {}),
        ...(params.campaignId ? { campaignId: params.campaignId } : {}),
      },
    });
  }

  async attachTrackedPostToRelease(
    organizationId: string,
    trackedPostId: string,
    releaseGroupId: string
  ): Promise<void> {
    await this.db.analyticsTrackedPost.update({
      where: {
        organizationId_id: {
          organizationId,
          id: trackedPostId,
        },
      },
      data: { releaseGroupId },
    });
    if (this.db.analyticsTrackedLink) {
      await this.db.analyticsTrackedLink.updateMany({
        where: { organizationId, trackedPostId },
        data: { releaseGroupId },
      });
    }
  }

  async findNativePostForOrg(
    organizationId: string,
    postId: string
  ): Promise<any | null> {
    return this.db.post.findFirst({
      where: { id: postId, organizationId, deletedAt: null },
    });
  }

  async findContentPieceTitle(
    organizationId: string,
    pieceId: string
  ): Promise<{ id: string; title: string } | null> {
    if (!this.db.contentPiece) return null;
    return this.db.contentPiece.findFirst({
      where: { organizationId, id: pieceId },
      select: { id: true, title: true },
    });
  }

  async findYoutubeAnalyticsGrants(
    organizationId: string,
    grantIds: readonly string[]
  ): Promise<any[]> {
    if (!grantIds.length || !this.db.socialFactoryRecord) return [];
    return this.db.socialFactoryRecord.findMany({
      where: {
        organizationId,
        kind: 'grant',
        id: { in: [...grantIds] },
        deletedAt: null,
        invalidatedAt: null,
      },
    });
  }

  async loadActiveEvaluationRecords(
    organizationId: string,
    visibleChannelIds: readonly string[],
    excludeUnscopedGroups = false
  ): Promise<{
    rawTrackedPosts: any[];
    releaseGroupRows: any[];
    trackedLinks: any[];
  }> {
    const [rawTrackedPosts, releaseGroupRows, trackedLinks] = await Promise.all([
      visibleChannelIds.length
        ? this.db.analyticsTrackedPost.findMany({
            where: {
              organizationId,
              integrationId: { in: [...visibleChannelIds] },
              visibilityState: 'ACTIVE',
            },
            include: {
              snapshots: true,
              releaseGroup: true,
            },
            orderBy: { publishedAt: 'desc' },
            take: 1_000,
          })
        : Promise.resolve([]),
      this.db.analyticsReleaseGroup.findMany({
        where: {
          organizationId,
          ...(excludeUnscopedGroups ? {
            trackedPosts: {
              some: { organizationId },
              every: { organizationId, integrationId: { in: [...visibleChannelIds] }, platform: { not: 'youtube' } },
            },
          } : {}),
        },
        orderBy: { updatedAt: 'desc' },
      }),
      this.db.analyticsTrackedLink
        ? this.db.analyticsTrackedLink.findMany({
            where: { organizationId },
          })
        : Promise.resolve([]),
    ]);
    return { rawTrackedPosts, releaseGroupRows, trackedLinks };
  }

  async loadNativeTagsAndDerivations(
    organizationId: string,
    nativePostIds: readonly string[]
  ): Promise<{
    nativePostsWithTags: any[];
    derivations: any[];
  }> {
    if (!nativePostIds.length) {
      return { nativePostsWithTags: [], derivations: [] };
    }
    const [nativePostsWithTags, derivations] = await Promise.all([
      this.db.post.findMany({
        where: { organizationId, id: { in: [...nativePostIds] }, deletedAt: null },
        select: {
          id: true,
          tags: {
            include: { tag: true },
          },
        },
      }),
      this.db.contentDerivation
        ? this.db.contentDerivation.findMany({
            where: { organizationId, postId: { in: [...nativePostIds] } },
            select: {
              postId: true,
              contentPieceId: true,
              piece: { select: { id: true, tags: true } },
            },
          })
        : Promise.resolve([]),
    ]);
    return { nativePostsWithTags, derivations };
  }

  async listFailedNativePostsInWindow(
    organizationId: string,
    from: Date,
    to: Date
  ): Promise<
    Array<{
      id: string;
      group: string;
      publishDate: Date;
      integrationId: string;
      content: string;
      title: string | null;
      settings: string | null;
      error: string | null;
      integration: {
        id: string;
        name: string;
        displayName: string | null;
        providerIdentifier: string;
      } | null;
    }>
  > {
    return this.db.post.findMany({
      where: {
        organizationId,
        deletedAt: null,
        parentPostId: null,
        state: 'ERROR',
        publishDate: { gte: from, lte: to },
      },
      select: {
        id: true,
        group: true,
        publishDate: true,
        integrationId: true,
        content: true,
        title: true,
        settings: true,
        error: true,
        integration: {
          select: {
            id: true,
            name: true,
            displayName: true,
            providerIdentifier: true,
          },
        },
      },
      orderBy: { publishDate: 'desc' },
      take: 200,
    });
  }

  async listFollowerSnapshotsInWindow(
    organizationId: string,
    from: Date,
    to: Date
  ): Promise<any[]> {
    if (!this.db.integrationAnalyticsSnapshot) return [];
    return this.db.integrationAnalyticsSnapshot.findMany({
      where: {
        integration: { organizationId, deletedAt: null },
        metric: { in: ['Subscribers', 'Followers', 'Follower Count'] },
        bucket: { gte: from, lte: to },
      },
      orderBy: { bucket: 'asc' },
    });
  }

  async listDailyLinkClicksInWindow(
    organizationId: string,
    from: Date,
    to: Date
  ): Promise<any[]> {
    if (!this.db.analyticsTrackedLinkDailyClick) return [];
    return this.db.analyticsTrackedLinkDailyClick.findMany({
      where: {
        organizationId,
        dayBucket: { gte: from, lte: to },
      },
    });
  }

  async groupLastSyncedByChannel(organizationId: string): Promise<any[]> {
    if (!this.db.analyticsTrackedPost) return [];
    return this.db.analyticsTrackedPost.groupBy({
      by: ['integrationId'],
      where: { organizationId },
      _max: { lastSyncedAt: true },
    });
  }

  async listTrackedPostsByIds(
    organizationId: string,
    trackedPostIds: readonly string[]
  ): Promise<any[]> {
    return this.db.analyticsTrackedPost.findMany({
      where: {
        organizationId,
        id: { in: [...trackedPostIds] },
      },
      orderBy: { publishedAt: 'asc' },
    });
  }

  async findReleaseGroupById(
    organizationId: string,
    releaseGroupId: string,
    includePosts = false
  ): Promise<any | null> {
    return this.db.analyticsReleaseGroup.findFirst({
      where: { organizationId, id: releaseGroupId },
      ...(includePosts
        ? {
            include: {
              trackedPosts: {
                orderBy: { publishedAt: 'desc' },
              },
            },
          }
        : {}),
    });
  }

  async findReleaseGroupByKey(
    organizationId: string,
    releaseKey: string
  ): Promise<any | null> {
    if (!releaseKey?.trim()) return null;
    return this.db.analyticsReleaseGroup.findUnique({
      where: {
        organizationId_releaseKey: {
          organizationId,
          releaseKey: releaseKey.trim(),
        },
      },
    });
  }

  async lockAndRenameReleaseGroup(
    organizationId: string,
    releaseGroupId: string,
    title?: string | null
  ): Promise<void> {
    await this.db.analyticsReleaseGroup.update({
      where: {
        organizationId_id: {
          organizationId,
          id: releaseGroupId,
        },
      },
      data: {
        manualLocked: true,
        ...(title?.trim() ? { title: title.trim() } : {}),
      },
    });
  }

  async createManualReleaseGroup(
    organizationId: string,
    title: string
  ): Promise<any> {
    return this.db.analyticsReleaseGroup.create({
      data: {
        organizationId,
        title,
        origin: 'MANUAL',
        manualLocked: true,
      },
    });
  }

  async attachTrackedPostsToReleaseMany(
    organizationId: string,
    trackedPostIds: readonly string[],
    releaseGroupId: string
  ): Promise<number> {
    const upd = await this.db.analyticsTrackedPost.updateMany({
      where: {
        organizationId,
        id: { in: [...trackedPostIds] },
      },
      data: {
        releaseGroupId,
        releaseDetached: false,
      },
    });
    if (this.db.analyticsTrackedLink) {
      await this.db.analyticsTrackedLink.updateMany({
        where: {
          organizationId,
          trackedPostId: { in: [...trackedPostIds] },
        },
        data: { releaseGroupId },
      });
    }
    return upd?.count ?? trackedPostIds.length;
  }

  async findTrackedPostById(
    organizationId: string,
    trackedPostId: string
  ): Promise<any | null> {
    return this.db.analyticsTrackedPost.findFirst({
      where: { organizationId, id: trackedPostId },
    });
  }

  async detachTrackedPostFromRelease(
    organizationId: string,
    trackedPostId: string
  ): Promise<void> {
    await this.db.analyticsTrackedPost.update({
      where: {
        organizationId_id: {
          organizationId,
          id: trackedPostId,
        },
      },
      data: {
        releaseGroupId: null,
        releaseDetached: true,
      },
    });
    if (this.db.analyticsTrackedLink) {
      await this.db.analyticsTrackedLink.updateMany({
        where: { organizationId, trackedPostId },
        data: { releaseGroupId: null },
      });
    }
  }

  async createRepublishedContentPiece(params: {
    organizationId: string;
    userId: string;
    title: string;
    body: string;
    brief: Record<string, unknown>;
    language: 'ru' | 'en';
    tags?: Record<string, unknown>;
    trackedPostId?: string | null;
  }): Promise<{ id: string; totalPieces: number }> {
    const create = async (db: Record<string, any>) => {
      const created = await db.contentPiece.create({
        data: {
          organizationId: params.organizationId,
          kind: 'CORE',
          title: params.title,
          body: params.body,
          brief: params.brief,
          language: params.language,
          tags: params.tags,
          createdByUserId: params.userId,
        },
        select: { id: true },
      });
      const totalPieces = await db.contentPiece.count({
        where: { organizationId: params.organizationId },
      });
      return { id: created.id, totalPieces };
    };
    if (params.trackedPostId) {
      return this.writeForTrackedPost(params.organizationId, params.trackedPostId, async (db, platform) => {
        if (platform === 'youtube') {
          const source = await db.analyticsTrackedPost.findFirst({
            where: { organizationId: params.organizationId, id: params.trackedPostId, visibilityState: 'ACTIVE' },
            select: { id: true },
          });
          if (!source) throw new Error('Publication source is no longer available');
        }
        return create(db);
      });
    }
    return create(this.db);
  }

  async stampRepublishedResult(
    organizationId: string,
    params: {
      trackedPostId: string | null;
      releaseGroupId: string | null;
      pieceId: string;
      now: Date;
    }
  ): Promise<void> {
    if (params.trackedPostId) {
      await this.db.analyticsTrackedPost.update({
        where: {
          organizationId_id: {
            organizationId,
            id: params.trackedPostId,
          },
        },
        data: {
          lastRepublishedPieceId: params.pieceId,
          lastRepublishedAt: params.now,
        },
      });
    }
    if (params.releaseGroupId) {
      await this.db.analyticsReleaseGroup.update({
        where: {
          organizationId_id: {
            organizationId,
            id: params.releaseGroupId,
          },
        },
        data: {
          lastRepublishedPieceId: params.pieceId,
          lastRepublishedAt: params.now,
        },
      });
    }
  }
}
