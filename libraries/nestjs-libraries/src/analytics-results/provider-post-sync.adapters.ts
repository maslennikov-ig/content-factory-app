import { loadGoogleApis } from '@contentfactory/nestjs-libraries/integrations/social/google.sdk';
import { META_GRAPH_API_VERSION } from '@contentfactory/nestjs-libraries/integrations/social/meta.constants';
import {
  emptyRawPostMetrics,
  type ProviderImportedPost,
  type RawPostMetricsReading,
  type ResultsFormat,
} from './results.types';
import {
  normalizeTelegramPublicUsername,
  TelegramPublicReader,
  type RedisLike,
} from './telegram-public-reader';

export class ProviderSyncAuthError extends Error {
  readonly code = 'PROVIDER_AUTH_EXPIRED';
  constructor(
    public readonly provider: string,
    message = 'Provider OAuth token expired or revoked'
  ) {
    super(message);
    this.name = 'ProviderSyncAuthError';
  }
}

export class ProviderSyncRateLimitError extends Error {
  readonly code = 'PROVIDER_RATE_LIMITED';
  constructor(
    public readonly provider: string,
    public readonly retryAfterSeconds: number,
    message = 'Provider rate limit reached'
  ) {
    super(message);
    this.name = 'ProviderSyncRateLimitError';
  }
}

export interface ChannelSyncContext {
  organizationId: string;
  integrationId: string;
  platform: string;
  internalId: string;
  accessToken: string;
  profile?: string | null;
}

export interface TelegramMetricLookupPort {
  findByChannelChatId(
    channelChatId: string,
    messageIds?: readonly string[]
  ): Promise<
    Array<{
      channelMessageId: string;
      reactionCount: number;
      commentCount: number;
    }>
  >;
}

export interface YoutubeSdkPort {
  listChannelUploads(params: {
    accessToken: string;
    internalId: string;
    limit: number;
  }): Promise<
    Array<{
      videoId: string;
      title: string | null;
      description: string | null;
      publishedAt: Date;
    }>
  >;
  getVideosDetails(params: {
    accessToken: string;
    videoIds: string[];
  }): Promise<
    Map<
      string,
      {
        title: string | null;
        description: string | null;
        publishedAt: Date | null;
        durationSeconds: number | null;
        views: number | null;
        likes: number | null;
        comments: number | null;
      }
    >
  >;
  getPerVideoAnalytics?(params: {
    accessToken: string;
    internalId?: string;
    videoIds: string[];
  }): Promise<
    Map<
      string,
      {
        watchTimeSeconds: number | null;
        avgViewDurationSeconds: number | null;
        avgViewPercentage: number | null;
        subscribersGained: number | null;
      }
    >
  >;
}

function finiteIntOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num);
}

function finiteFloatOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

function truncateExcerpt(text: string | null | undefined, max = 360): string | null {
  if (typeof text !== 'string') return null;
  const cleaned = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

function firstLineTitle(text: string | null | undefined, max = 120): string | null {
  if (typeof text !== 'string') return null;
  const firstLine = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .find(Boolean);
  if (!firstLine) return null;
  return firstLine.length <= max ? firstLine : `${firstLine.slice(0, max - 1)}…`;
}

/**
 * Parses ISO-8601 YouTube duration (`PT58S`, `PT1M30S`, `PT1H2M10S`) into seconds.
 */
export function parseIso8601DurationSeconds(iso: string | null | undefined): number | null {
  if (typeof iso !== 'string') return null;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso.trim());
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) ? total : null;
}

function parseRetryAfter(response: Response): number {
  const header = response.headers.get('retry-after');
  if (!header) return 300;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs > 0) {
    return Math.min(3_600, Math.max(30, Math.ceil(secs)));
  }
  return 300;
}

function checkHttpStatus(provider: string, response: Response, body?: any): void {
  if (response.status === 401) {
    throw new ProviderSyncAuthError(provider);
  }
  if (response.status === 429) {
    throw new ProviderSyncRateLimitError(provider, parseRetryAfter(response));
  }
  const errCode = body?.error?.code ?? body?.error?.error_code;
  if (errCode === 190 || errCode === 5) {
    // Meta Graph code 190 / VK error_code 5 = expired/invalid access token
    throw new ProviderSyncAuthError(provider);
  }
  if (errCode === 4 || errCode === 17 || errCode === 32 || errCode === 6 || errCode === 29) {
    // Meta Graph 4/17/32 or VK 6/29 = rate limit
    throw new ProviderSyncRateLimitError(provider, 300);
  }
}

function isYoutubeQuotaError(err: any): boolean {
  const status = Number(err?.code ?? err?.response?.status);
  if (status !== 403) return false;
  const reasons: string[] = (
    err?.errors ??
    err?.response?.data?.error?.errors ??
    []
  ).map((e: any) => String(e?.reason || '').toLowerCase());
  const msg = String(err?.message || '').toLowerCase();
  return (
    reasons.some((r) =>
      ['quotaexceeded', 'ratelimitexceeded', 'userratelimitexceeded', 'dailylimitexceeded'].includes(r)
    ) ||
    msg.includes('quota') ||
    msg.includes('rate limit')
  );
}

async function defaultYoutubeSdkPort(): Promise<YoutubeSdkPort> {
  const { google } = await loadGoogleApis();
  const makeClient = (accessToken: string) => {
    const oauth = new google.auth.OAuth2(
      process.env.YOUTUBE_CLIENT_ID,
      process.env.YOUTUBE_CLIENT_SECRET
    );
    oauth.setCredentials({ access_token: accessToken });
    return oauth;
  };

  return {
    async listChannelUploads({ accessToken, internalId, limit }) {
      const auth = makeClient(accessToken);
      const yt = google.youtube({ version: 'v3', auth });
      try {
        const cleanInternal = typeof internalId === 'string' ? internalId.trim() : '';
        const ch = await yt.channels.list({
          part: ['contentDetails'],
          ...(cleanInternal.startsWith('UC')
            ? { id: [cleanInternal] }
            : { mine: true }),
        });
        const uploadsId =
          ch.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
        if (!uploadsId) return [];
        const pl = await yt.playlistItems.list({
          part: ['contentDetails', 'snippet'],
          playlistId: uploadsId,
          maxResults: Math.max(1, Math.min(50, limit)),
        });
        return (pl.data.items ?? [])
          .map((item) => {
            const videoId =
              item.contentDetails?.videoId || item.snippet?.resourceId?.videoId;
            if (!videoId) return null;
            const publishedRaw =
              item.contentDetails?.videoPublishedAt || item.snippet?.publishedAt;
            const publishedAt = publishedRaw ? new Date(publishedRaw) : new Date();
            return {
              videoId,
              title: item.snippet?.title ?? null,
              description: item.snippet?.description ?? null,
              publishedAt: Number.isNaN(publishedAt.getTime())
                ? new Date()
                : publishedAt,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
      } catch (err: any) {
        const status = Number(err?.code ?? err?.response?.status);
        if (status === 401) throw new ProviderSyncAuthError('youtube');
        if (status === 429 || isYoutubeQuotaError(err)) {
          throw new ProviderSyncRateLimitError('youtube', 900);
        }
        throw err;
      }
    },

    async getVideosDetails({ accessToken, videoIds }) {
      const map = new Map<
        string,
        {
          title: string | null;
          description: string | null;
          publishedAt: Date | null;
          durationSeconds: number | null;
          views: number | null;
          likes: number | null;
          comments: number | null;
        }
      >();
      if (!videoIds.length) return map;
      const auth = makeClient(accessToken);
      const yt = google.youtube({ version: 'v3', auth });
      try {
        for (let i = 0; i < videoIds.length; i += 50) {
          const chunk = videoIds.slice(i, i + 50);
          const res = await yt.videos.list({
            part: ['statistics', 'contentDetails', 'snippet'],
            id: chunk,
          });
          for (const item of res.data.items ?? []) {
            if (!item.id) continue;
            const publishedRaw = item.snippet?.publishedAt;
            const parsedDate = publishedRaw ? new Date(publishedRaw) : null;
            map.set(item.id, {
              title: item.snippet?.title ?? null,
              description: item.snippet?.description ?? null,
              publishedAt:
                parsedDate && !Number.isNaN(parsedDate.getTime())
                  ? parsedDate
                  : null,
              durationSeconds: parseIso8601DurationSeconds(
                item.contentDetails?.duration
              ),
              views: finiteIntOrNull(item.statistics?.viewCount),
              likes: finiteIntOrNull(item.statistics?.likeCount),
              comments: finiteIntOrNull(item.statistics?.commentCount),
            });
          }
        }
        return map;
      } catch (err: any) {
        const status = Number(err?.code ?? err?.response?.status);
        if (status === 401) throw new ProviderSyncAuthError('youtube');
        if (status === 429 || isYoutubeQuotaError(err)) {
          throw new ProviderSyncRateLimitError('youtube', 900);
        }
        throw err;
      }
    },

    async getPerVideoAnalytics({ accessToken, internalId, videoIds }) {
      const map = new Map<
        string,
        {
          watchTimeSeconds: number | null;
          avgViewDurationSeconds: number | null;
          avgViewPercentage: number | null;
          subscribersGained: number | null;
        }
      >();
      if (!videoIds.length) return map;
      try {
        const auth = makeClient(accessToken);
        const yta = google.youtubeAnalytics({ version: 'v2', auth });
        const endDate = new Date().toISOString().slice(0, 10);
        const startDate = '2020-01-01';
        const cleanInternal = typeof internalId === 'string' ? internalId.trim() : '';
        const channelTarget = cleanInternal.startsWith('UC')
          ? `channel==${cleanInternal}`
          : 'channel==MINE';
        for (let i = 0; i < videoIds.length; i += 40) {
          const chunk = videoIds.slice(i, i + 40);
          const res = await yta.reports.query({
            ids: channelTarget,
            startDate,
            endDate,
            dimensions: 'video',
            filters: `video==${chunk.join(',')}`,
            metrics:
              'estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained',
          });
          const headers = (res.data.columnHeaders ?? []).map((h) => h.name || '');
          for (const row of res.data.rows ?? []) {
            const obj: Record<string, unknown> = {};
            headers.forEach((h, idx) => {
              obj[h] = row[idx];
            });
            const vid = typeof obj.video === 'string' ? obj.video : null;
            if (!vid) continue;
            const mins = finiteFloatOrNull(obj.estimatedMinutesWatched);
            map.set(vid, {
              watchTimeSeconds: mins !== null ? Math.round(mins * 60) : null,
              avgViewDurationSeconds: finiteFloatOrNull(obj.averageViewDuration),
              avgViewPercentage: finiteFloatOrNull(obj.averageViewPercentage),
              subscribersGained: finiteIntOrNull(obj.subscribersGained),
            });
          }
        }
      } catch {
        // Optional per-video YouTube Analytics scope: keep missing fields null without failing videos.list counters.
      }
      return map;
    },
  };
}

export interface ProviderPostSyncAdaptersDeps {
  fetchFn?: typeof fetch;
  redis?: RedisLike | null;
  telegramMetrics?: TelegramMetricLookupPort;
  youtubeSdk?: YoutubeSdkPort;
}

export class ProviderPostSyncAdapters {
  private readonly rawFetch: typeof fetch;
  private readonly telegramReader: TelegramPublicReader;
  private readonly recentTelegramPreviewCache = new Map<
    string,
    { at: number; viewsByMsgId: Map<string, number | null> }
  >();

  constructor(private readonly deps: ProviderPostSyncAdaptersDeps = {}) {
    this.rawFetch = deps.fetchFn ?? fetch;
    this.telegramReader = new TelegramPublicReader({
      fetchFn: this.rawFetch,
      redis: deps.redis ?? null,
    });
  }

  private readonly fetchFn = (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    if (this.deps.fetchFn) {
      return this.rawFetch(input, init);
    }
    return this.rawFetch(input, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(12_000),
    });
  };

  private async youtube(): Promise<YoutubeSdkPort> {
    return this.deps.youtubeSdk ?? defaultYoutubeSdkPort();
  }

  supportsExternalImport(platform: string): boolean {
    return [
      'youtube',
      'instagram',
      'instagram-standalone',
      'tiktok',
      'threads',
      'telegram',
      'vk',
      'linkedin-page',
    ].includes(platform);
  }

  supportsMetricSync(platform: string): boolean {
    return [
      'youtube',
      'instagram',
      'instagram-standalone',
      'tiktok',
      'threads',
      'telegram',
      'vk',
      'linkedin-page',
      'linkedin',
    ].includes(platform);
  }

  async listRecentPosts(
    ctx: ChannelSyncContext,
    limit = 40
  ): Promise<ProviderImportedPost[]> {
    const capped = Math.max(1, Math.min(50, limit));
    switch (ctx.platform) {
      case 'youtube':
        return this.listYoutubePosts(ctx, capped);
      case 'instagram':
        return this.listInstagramPosts(ctx, capped, 'graph.facebook.com');
      case 'instagram-standalone':
        return this.listInstagramPosts(ctx, capped, 'graph.instagram.com');
      case 'tiktok':
        return this.listTiktokPosts(ctx, capped);
      case 'threads':
        return this.listThreadsPosts(ctx, capped);
      case 'telegram':
        return this.listTelegramPosts(ctx, capped);
      case 'vk':
        return this.listVkPosts(ctx, capped);
      case 'linkedin-page':
        return this.listLinkedinPagePosts(ctx, capped);
      default:
        return [];
    }
  }

  async fetchPostMetricsBatch(
    ctx: ChannelSyncContext,
    externalPostIds: string[]
  ): Promise<Map<string, RawPostMetricsReading>> {
    const uniqueIds = [...new Set(externalPostIds.filter(Boolean))];
    if (!uniqueIds.length) return new Map();
    switch (ctx.platform) {
      case 'youtube':
        return this.fetchYoutubeMetrics(ctx, uniqueIds);
      case 'instagram':
        return this.fetchInstagramMetrics(ctx, uniqueIds, 'graph.facebook.com');
      case 'instagram-standalone':
        return this.fetchInstagramMetrics(ctx, uniqueIds, 'graph.instagram.com');
      case 'tiktok':
        return this.fetchTiktokMetrics(ctx, uniqueIds);
      case 'threads':
        return this.fetchThreadsMetrics(ctx, uniqueIds);
      case 'telegram':
        return this.fetchTelegramMetrics(ctx, uniqueIds);
      case 'vk':
        return this.fetchVkMetrics(ctx, uniqueIds);
      case 'linkedin-page':
        return this.fetchLinkedinPageMetrics(ctx, uniqueIds);
      case 'linkedin':
        return this.fetchLinkedinPersonalMetrics(ctx, uniqueIds);
      default:
        return new Map();
    }
  }

  // ---- YouTube ----
  private classifyYoutubeFormat(
    durationSeconds: number | null,
    title: string | null,
    description: string | null
  ): ResultsFormat {
    const combined = `${title || ''} ${description || ''}`.toLowerCase();
    if (combined.includes('#shorts') || combined.includes('#short')) {
      return 'short_video';
    }
    if (durationSeconds !== null && durationSeconds > 0 && durationSeconds <= 180) {
      return 'short_video';
    }
    return 'long_video';
  }

  private async listYoutubePosts(
    ctx: ChannelSyncContext,
    limit: number
  ): Promise<ProviderImportedPost[]> {
    const sdk = await this.youtube();
    const uploads = await sdk.listChannelUploads({
      accessToken: ctx.accessToken,
      internalId: ctx.internalId,
      limit,
    });
    if (!uploads.length) return [];
    const videoIds = uploads.map((u) => u.videoId);
    const details = await sdk.getVideosDetails({
      accessToken: ctx.accessToken,
      videoIds,
    });
    const perVideoAnalytics = sdk.getPerVideoAnalytics
      ? await sdk.getPerVideoAnalytics({
          accessToken: ctx.accessToken,
          internalId: ctx.internalId,
          videoIds,
        })
      : new Map();

    return uploads.map((upload) => {
      const det = details.get(upload.videoId);
      const yta = perVideoAnalytics.get(upload.videoId);
      const title = det?.title ?? upload.title;
      const desc = det?.description ?? upload.description;
      const format = this.classifyYoutubeFormat(
        det?.durationSeconds ?? null,
        title,
        desc
      );
      const metrics = emptyRawPostMetrics();
      metrics.views = det?.views ?? null;
      metrics.likes = det?.likes ?? null;
      metrics.comments = det?.comments ?? null;
      if (yta) {
        metrics.watchTimeSeconds = yta.watchTimeSeconds;
        metrics.avgViewDurationSeconds = yta.avgViewDurationSeconds;
        metrics.avgViewPercentage = yta.avgViewPercentage;
        metrics.subscribersGained = yta.subscribersGained;
      }
      return {
        externalPostId: upload.videoId,
        format,
        title,
        excerpt: truncateExcerpt(desc || title),
        externalUrl:
          format === 'short_video'
            ? `https://www.youtube.com/shorts/${upload.videoId}`
            : `https://www.youtube.com/watch?v=${upload.videoId}`,
        publishedAt: det?.publishedAt ?? upload.publishedAt,
        metrics,
      };
    });
  }

  private async fetchYoutubeMetrics(
    ctx: ChannelSyncContext,
    videoIds: string[]
  ): Promise<Map<string, RawPostMetricsReading>> {
    const sdk = await this.youtube();
    const details = await sdk.getVideosDetails({
      accessToken: ctx.accessToken,
      videoIds,
    });
    const perVideo = sdk.getPerVideoAnalytics
      ? await sdk.getPerVideoAnalytics({
          accessToken: ctx.accessToken,
          internalId: ctx.internalId,
          videoIds,
        })
      : new Map();
    const out = new Map<string, RawPostMetricsReading>();
    for (const [videoId, det] of details.entries()) {
      const m = emptyRawPostMetrics();
      m.views = det.views;
      m.likes = det.likes;
      m.comments = det.comments;
      const yta = perVideo.get(videoId);
      if (yta) {
        m.watchTimeSeconds = yta.watchTimeSeconds;
        m.avgViewDurationSeconds = yta.avgViewDurationSeconds;
        m.avgViewPercentage = yta.avgViewPercentage;
        m.subscribersGained = yta.subscribersGained;
      }
      out.set(videoId, m);
    }
    return out;
  }

  // ---- Instagram / Instagram Standalone ----
  private classifyInstagramFormat(
    mediaType?: string,
    mediaProductType?: string
  ): ResultsFormat {
    const prod = (mediaProductType || '').toUpperCase();
    const mType = (mediaType || '').toUpperCase();
    if (prod === 'REELS') return 'short_video';
    if (prod === 'STORY') return 'story';
    if (mType === 'CAROUSEL_ALBUM') return 'carousel';
    if (mType === 'VIDEO') return 'short_video';
    return 'post';
  }

  private async fetchSingleInstagramInsights(
    host: string,
    accessToken: string,
    mediaId: string,
    fallbackLikes: number | null = null,
    fallbackComments: number | null = null
  ): Promise<RawPostMetricsReading | null> {
    const metrics = emptyRawPostMetrics();
    metrics.likes = fallbackLikes;
    metrics.comments = fallbackComments;
    const response = await this.fetchFn(
      `https://${host}/${META_GRAPH_API_VERSION}/${encodeURIComponent(mediaId)}/insights?metric=views,reach,saved,likes,comments,shares`,
      {headers: {Authorization: 'Bearer ' + accessToken}, redirect: 'error'}
    );
    let body: any = await response.json().catch(() => ({}));
    // Always enforce auth (190/401) and Meta rate-limit (4/17/32/429) checks before reading data.
    checkHttpStatus('instagram', response, body);

    if (response.status === 400 && body?.error?.code === 100) {
      // Stories or certain legacy media types reject `shares` / `saved`; retry core `views,reach`.
      const retryResp = await this.fetchFn(
        `https://${host}/${META_GRAPH_API_VERSION}/${encodeURIComponent(mediaId)}/insights?metric=views,reach`,
        { headers: { Authorization: 'Bearer ' + accessToken }, redirect: 'error' }
      );
      body = await retryResp.json().catch(() => ({}));
      checkHttpStatus('instagram', retryResp, body);
      if (!retryResp.ok) {
        return fallbackLikes !== null || fallbackComments !== null ? metrics : null;
      }
    } else if (!response.ok) {
      return fallbackLikes !== null || fallbackComments !== null ? metrics : null;
    }

    for (const entry of body?.data ?? []) {
      const val = finiteIntOrNull(
        entry?.values?.[0]?.value ?? entry?.total_value?.value
      );
      if (val === null) continue;
      switch (entry?.name) {
        case 'views':
          metrics.views = val;
          break;
        case 'reach':
          metrics.reach = val;
          break;
        case 'saved':
          metrics.saves = val;
          break;
        case 'likes':
          metrics.likes = val;
          break;
        case 'comments':
          metrics.comments = val;
          break;
        case 'shares':
          metrics.shares = val;
          break;
      }
    }
    return metrics;
  }

  private async listInstagramPosts(
    ctx: ChannelSyncContext,
    limit: number,
    host: string
  ): Promise<ProviderImportedPost[]> {
    const [accessToken] = ctx.accessToken.split('___');
    const url = `https://${host}/${META_GRAPH_API_VERSION}/${encodeURIComponent(ctx.internalId)}/media?fields=id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count&limit=${limit}`;
    const response = await this.fetchFn(url, {
      headers: {Authorization: 'Bearer ' + accessToken}, redirect: 'error',
    });
    const body: any = await response.json().catch(() => ({}));
    checkHttpStatus(ctx.platform, response, body);
    const items: any[] = Array.isArray(body?.data) ? body.data.slice(0, limit) : [];
    const results: ProviderImportedPost[] = [];
    for (const item of items) {
      if (!item?.id) continue;
      const likes = finiteIntOrNull(item.like_count);
      const comments = finiteIntOrNull(item.comments_count);
      const metrics =
        (await this.fetchSingleInstagramInsights(
          host,
          accessToken,
          String(item.id),
          likes,
          comments
        )) ?? emptyRawPostMetrics();
      const publishedAt = item.timestamp ? new Date(item.timestamp) : new Date();
      results.push({
        externalPostId: String(item.id),
        format: this.classifyInstagramFormat(
          item.media_type,
          item.media_product_type
        ),
        title: firstLineTitle(item.caption),
        excerpt: truncateExcerpt(item.caption),
        externalUrl: typeof item.permalink === 'string' ? item.permalink : null,
        publishedAt: Number.isNaN(publishedAt.getTime()) ? new Date() : publishedAt,
        metrics,
      });
    }
    return results;
  }

  private async fetchInstagramMetrics(
    ctx: ChannelSyncContext,
    mediaIds: string[],
    host: string
  ): Promise<Map<string, RawPostMetricsReading>> {
    const [accessToken] = ctx.accessToken.split('___');
    const out = new Map<string, RawPostMetricsReading>();
    for (const id of mediaIds) {
      const m = await this.fetchSingleInstagramInsights(host, accessToken, id);
      if (m) {
        out.set(id, m);
      }
    }
    return out;
  }

  // ---- TikTok ----
  private async listTiktokPosts(
    ctx: ChannelSyncContext,
    limit: number
  ): Promise<ProviderImportedPost[]> {
    const collected: any[] = [];
    let cursor: number | undefined;
    while (collected.length < limit) {
      const batchSize = Math.min(20, limit - collected.length);
      const response = await this.fetchFn(
        'https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,create_time,share_url,duration,view_count,like_count,comment_count,share_count',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ctx.accessToken}`,
          },
          body: JSON.stringify({
            max_count: batchSize,
            ...(cursor !== undefined ? { cursor } : {}),
          }),
        }
      );
      const body: any = await response.json().catch(() => ({}));
      if (body?.error?.code === 'access_token_invalid') {
        throw new ProviderSyncAuthError('tiktok');
      }
      if (body?.error?.code === 'rate_limit_exceeded') {
        throw new ProviderSyncRateLimitError('tiktok', 300);
      }
      checkHttpStatus('tiktok', response, body);
      const videos: any[] = Array.isArray(body?.data?.videos)
        ? body.data.videos
        : [];
      if (!videos.length) break;
      collected.push(...videos);
      if (!body?.data?.has_more || typeof body?.data?.cursor !== 'number') {
        break;
      }
      cursor = body.data.cursor;
    }

    return collected.slice(0, limit).map((v) => {
      const metrics = emptyRawPostMetrics();
      metrics.views = finiteIntOrNull(v.view_count);
      metrics.likes = finiteIntOrNull(v.like_count);
      metrics.comments = finiteIntOrNull(v.comment_count);
      metrics.shares = finiteIntOrNull(v.share_count);
      const text = v.title || v.video_description || null;
      const createSec = Number(v.create_time);
      const publishedAt =
        Number.isFinite(createSec) && createSec > 0
          ? new Date(createSec * 1_000)
          : new Date();
      return {
        externalPostId: String(v.id),
        format: Number(v.duration) === 0 ? 'carousel' : 'short_video',
        title: firstLineTitle(text),
        excerpt: truncateExcerpt(v.video_description || text),
        externalUrl: typeof v.share_url === 'string' ? v.share_url : null,
        publishedAt,
        metrics,
      };
    });
  }

  private async resolveTiktokVideoId(
    accessToken: string,
    rawId: string
  ): Promise<string | null> {
    if (rawId.startsWith('v_inbox_')) {
      // Unpublished TikTok inbox uploads do not yet have a public numeric video_id.
      return null;
    }
    if (!rawId.includes('~')) return rawId;
    const response = await this.fetchFn(
      'https://open.tiktokapis.com/v2/post/publish/status/fetch/',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ publish_id: rawId }),
      }
    );
    const body: any = await response.json().catch(() => ({}));
    checkHttpStatus('tiktok', response, body);
    const resolved = body?.data?.publicaly_available_post_id?.[0];
    return resolved ? String(resolved) : null;
  }

  private async fetchTiktokMetrics(
    ctx: ChannelSyncContext,
    externalIds: string[]
  ): Promise<Map<string, RawPostMetricsReading>> {
    const resolvedToOriginal = new Map<string, string[]>();
    for (const orig of externalIds) {
      const resolved = await this.resolveTiktokVideoId(ctx.accessToken, orig);
      if (!resolved) continue;
      const arr = resolvedToOriginal.get(resolved) ?? [];
      arr.push(orig);
      resolvedToOriginal.set(resolved, arr);
    }

    const queryIds = [...resolvedToOriginal.keys()];
    const out = new Map<string, RawPostMetricsReading>();
    for (let i = 0; i < queryIds.length; i += 20) {
      const chunk = queryIds.slice(i, i + 20);
      const response = await this.fetchFn(
        'https://open.tiktokapis.com/v2/video/query/?fields=id,like_count,comment_count,share_count,view_count',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ctx.accessToken}`,
          },
          body: JSON.stringify({ filters: { video_ids: chunk } }),
        }
      );
      const body: any = await response.json().catch(() => ({}));
      if (body?.error?.code === 'access_token_invalid') {
        throw new ProviderSyncAuthError('tiktok');
      }
      if (body?.error?.code === 'rate_limit_exceeded') {
        throw new ProviderSyncRateLimitError('tiktok', 300);
      }
      checkHttpStatus('tiktok', response, body);
      for (const video of body?.data?.videos ?? []) {
        if (!video?.id) continue;
        const m = emptyRawPostMetrics();
        m.views = finiteIntOrNull(video.view_count);
        m.likes = finiteIntOrNull(video.like_count);
        m.comments = finiteIntOrNull(video.comment_count);
        m.shares = finiteIntOrNull(video.share_count);
        for (const origKey of resolvedToOriginal.get(String(video.id)) ?? [
          String(video.id),
        ]) {
          out.set(origKey, m);
        }
      }
    }
    return out;
  }

  // ---- Threads ----
  private async fetchSingleThreadInsights(
    accessToken: string,
    postId: string
  ): Promise<RawPostMetricsReading | null> {
    const response = await this.fetchFn(
      `https://graph.threads.net/v1.0/${encodeURIComponent(postId)}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(accessToken)}`
    );
    const body: any = await response.json().catch(() => ({}));
    checkHttpStatus('threads', response, body);
    if (!response.ok) return null;
    const m = emptyRawPostMetrics();
    let reposts: number | null = null;
    let quotes: number | null = null;
    for (const item of body?.data ?? []) {
      const val = finiteIntOrNull(
        item?.values?.[0]?.value ?? item?.total_value?.value
      );
      if (val === null) continue;
      switch (item?.name) {
        case 'views':
          m.views = val;
          break;
        case 'likes':
          m.likes = val;
          break;
        case 'replies':
          m.comments = val;
          break;
        case 'reposts':
          reposts = val;
          break;
        case 'quotes':
          quotes = val;
          break;
      }
    }
    if (reposts !== null || quotes !== null) {
      m.shares = (reposts ?? 0) + (quotes ?? 0);
    }
    return m;
  }

  private async listThreadsPosts(
    ctx: ChannelSyncContext,
    limit: number
  ): Promise<ProviderImportedPost[]> {
    const response = await this.fetchFn(
      `https://graph.threads.net/v1.0/${encodeURIComponent(ctx.internalId)}/threads?fields=id,text,media_type,permalink,timestamp&limit=${limit}&access_token=${encodeURIComponent(ctx.accessToken)}`
    );
    const body: any = await response.json().catch(() => ({}));
    checkHttpStatus('threads', response, body);
    const items: any[] = Array.isArray(body?.data) ? body.data.slice(0, limit) : [];
    const results: ProviderImportedPost[] = [];
    for (const item of items) {
      if (!item?.id) continue;
      const metrics =
        (await this.fetchSingleThreadInsights(
          ctx.accessToken,
          String(item.id)
        )) ?? emptyRawPostMetrics();
      const publishedAt = item.timestamp ? new Date(item.timestamp) : new Date();
      const mediaType = String(item.media_type || '').toUpperCase();
      const format: ResultsFormat =
        mediaType === 'CAROUSEL_ALBUM'
          ? 'carousel'
          : mediaType === 'VIDEO'
            ? 'short_video'
            : 'thread';
      results.push({
        externalPostId: String(item.id),
        format,
        title: firstLineTitle(item.text),
        excerpt: truncateExcerpt(item.text),
        externalUrl: typeof item.permalink === 'string' ? item.permalink : null,
        publishedAt: Number.isNaN(publishedAt.getTime()) ? new Date() : publishedAt,
        metrics,
      });
    }
    return results;
  }

  private async fetchThreadsMetrics(
    ctx: ChannelSyncContext,
    postIds: string[]
  ): Promise<Map<string, RawPostMetricsReading>> {
    const out = new Map<string, RawPostMetricsReading>();
    for (const id of postIds) {
      const m = await this.fetchSingleThreadInsights(ctx.accessToken, id);
      if (m) out.set(id, m);
    }
    return out;
  }

  // ---- Telegram (Bot API reactions/comments + safe parse5 public views) ----
  private resolveTelegramUsername(ctx: ChannelSyncContext): string | null {
    return (
      normalizeTelegramPublicUsername(ctx.internalId) ??
      normalizeTelegramPublicUsername(ctx.profile)
    );
  }

  private async listTelegramPosts(
    ctx: ChannelSyncContext,
    limit: number
  ): Promise<ProviderImportedPost[]> {
    const username = this.resolveTelegramUsername(ctx);
    if (!username) {
      // Private Telegram channel: views are strictly null and no t.me HTTP calls are made.
      return [];
    }
    const publicRead = await this.telegramReader.readRecentChannelPosts(
      username,
      limit
    );
    if (!publicRead.reason && publicRead.posts.length) {
      const previewMap = new Map<string, number | null>();
      for (const p of publicRead.posts) {
        previewMap.set(p.externalPostId, p.views);
      }
      this.recentTelegramPreviewCache.set(username.toLowerCase(), {
        at: Date.now(),
        viewsByMsgId: previewMap,
      });
    }
    if (!publicRead.posts.length) return [];

    const botMetricsMap = new Map<
      string,
      { reactionCount: number; commentCount: number }
    >();
    if (this.deps.telegramMetrics && ctx.accessToken) {
      const rows = await this.deps.telegramMetrics.findByChannelChatId(
        ctx.accessToken,
        publicRead.posts.map((p) => p.externalPostId)
      );
      for (const r of rows) {
        botMetricsMap.set(r.channelMessageId, {
          reactionCount: r.reactionCount,
          commentCount: r.commentCount,
        });
      }
    }

    return publicRead.posts.map((p) => {
      const m = emptyRawPostMetrics();
      m.views = p.views; // null if counter absent on page
      const bot = botMetricsMap.get(p.externalPostId);
      if (bot) {
        m.reactions = bot.reactionCount;
        m.comments = bot.commentCount;
      }
      return {
        externalPostId: p.externalPostId,
        format: 'post',
        title: firstLineTitle(p.text),
        excerpt: truncateExcerpt(p.text),
        externalUrl: p.externalUrl,
        publishedAt: p.publishedAt ?? new Date(),
        metrics: m,
      };
    });
  }

  private async fetchTelegramMetrics(
    ctx: ChannelSyncContext,
    messageIds: string[]
  ): Promise<Map<string, RawPostMetricsReading>> {
    const out = new Map<string, RawPostMetricsReading>();
    const username = this.resolveTelegramUsername(ctx);

    const botMetricsMap = new Map<
      string,
      { reactionCount: number; commentCount: number }
    >();
    if (this.deps.telegramMetrics && ctx.accessToken) {
      const rows = await this.deps.telegramMetrics.findByChannelChatId(
        ctx.accessToken,
        messageIds
      );
      for (const r of rows) {
        botMetricsMap.set(r.channelMessageId, {
          reactionCount: r.reactionCount,
          commentCount: r.commentCount,
        });
      }
    }

    const publicViewsMap = new Map<string, number | null>();
    if (username) {
      const cacheKey = username.toLowerCase();
      const cached = this.recentTelegramPreviewCache.get(cacheKey);
      if (cached && Date.now() - cached.at <= 30_000) {
        for (const [k, v] of cached.viewsByMsgId.entries()) {
          publicViewsMap.set(k, v);
        }
      } else {
        const preview = await this.telegramReader.readRecentChannelPosts(
          username,
          50
        );
        if (!preview.reason) {
          for (const p of preview.posts) {
            publicViewsMap.set(p.externalPostId, p.views);
          }
          this.recentTelegramPreviewCache.set(cacheKey, {
            at: Date.now(),
            viewsByMsgId: new Map(publicViewsMap),
          });
        }
      }
      let embedLookups = 0;
      const MAX_EMBED_FALLBACKS_PER_BATCH = 5;
      for (const msgId of messageIds) {
        if (publicViewsMap.has(msgId)) continue;
        if (embedLookups >= MAX_EMBED_FALLBACKS_PER_BATCH) break;
        embedLookups += 1;
        const single = await this.telegramReader.readSinglePostViews(
          username,
          msgId
        );
        if (!single.reason) {
          publicViewsMap.set(msgId, single.views);
        }
      }
    }

    for (const msgId of messageIds) {
      const bot = botMetricsMap.get(msgId);
      if (username && !publicViewsMap.has(msgId) && !bot) {
        // Gate/backoff or embed cap prevented reading this public post in this tick;
        // omit so existing latest snapshot views are not replaced with an unmeasured null.
        continue;
      }
      const m = emptyRawPostMetrics();
      // Private Telegram channels ALWAYS keep views = null (never 0!).
      m.views = username ? (publicViewsMap.get(msgId) ?? null) : null;
      if (bot) {
        m.reactions = bot.reactionCount;
        m.comments = bot.commentCount;
      }
      out.set(msgId, m);
    }

    return out;
  }

  // ---- VK (wall posts, VK Video & VK Clips) ----
  private classifyVkFormat(item: any): ResultsFormat {
    const attachments: any[] = Array.isArray(item?.attachments)
      ? item.attachments
      : [];
    const videoAtt = attachments.find((a) => a?.type === 'video')?.video;
    if (videoAtt) {
      const isClip =
        videoAtt.type === 'short_video' ||
        (typeof videoAtt.duration === 'number' &&
          videoAtt.duration > 0 &&
          videoAtt.duration <= 180 &&
          Number(videoAtt.height) > Number(videoAtt.width));
      return isClip ? 'short_video' : 'long_video';
    }
    const photoCount = attachments.filter((a) => a?.type === 'photo').length;
    if (photoCount >= 2) return 'carousel';
    return 'post';
  }

  private extractVkMetrics(item: any): RawPostMetricsReading {
    const m = emptyRawPostMetrics();
    const wallViews = finiteIntOrNull(item?.views?.count);
    const videoViews = finiteIntOrNull(
      item?.attachments?.find((a: any) => a?.type === 'video')?.video?.views
    );
    m.views =
      wallViews !== null && videoViews !== null
        ? Math.max(wallViews, videoViews)
        : wallViews ?? videoViews;
    m.likes = finiteIntOrNull(item?.likes?.count);
    m.comments = finiteIntOrNull(item?.comments?.count);
    m.shares = finiteIntOrNull(item?.reposts?.count);
    return m;
  }

  private async listVkPosts(
    ctx: ChannelSyncContext,
    limit: number
  ): Promise<ProviderImportedPost[]> {
    const ownerId = String(ctx.internalId).trim();
    const response = await this.fetchFn(
      `https://api.vk.ru/method/wall.get?owner_id=${encodeURIComponent(ownerId)}&count=${limit}&v=5.251&access_token=${encodeURIComponent(ctx.accessToken)}`
    );
    const body: any = await response.json().catch(() => ({}));
    checkHttpStatus('vk', response, body);
    const items: any[] = Array.isArray(body?.response?.items)
      ? body.response.items
      : [];
    const wallImported: ProviderImportedPost[] = items
      .filter((item) => item?.id !== undefined)
      .map((item) => {
        const postId = String(item.id);
        const ts = Number(item.date);
        const publishedAt =
          Number.isFinite(ts) && ts > 0 ? new Date(ts * 1_000) : new Date();
        const text = typeof item.text === 'string' ? item.text : null;
        return {
          externalPostId: postId,
          format: this.classifyVkFormat(item),
          title: firstLineTitle(text),
          excerpt: truncateExcerpt(text),
          externalUrl: `https://vk.com/wall${ownerId}_${postId}`,
          publishedAt,
          metrics: this.extractVkMetrics(item),
        };
      });

    // Also import standalone VK Videos & VK Clips (`video.get`) when token carries video scope
    try {
      const vidResp = await this.fetchFn(
        `https://api.vk.ru/method/video.get?owner_id=${encodeURIComponent(ownerId)}&count=${Math.min(20, limit)}&v=5.251&access_token=${encodeURIComponent(ctx.accessToken)}`
      );
      const vidBody: any = await vidResp.json().catch(() => ({}));
      if (vidBody?.error?.error_code === 5) {
        checkHttpStatus('vk', vidResp, vidBody);
      }
      const wallVideoIds = new Set<string>();
      for (const item of items) {
        for (const att of item?.attachments ?? []) {
          if (att?.type === 'video' && att.video?.id !== undefined) {
            wallVideoIds.add(`video${att.video.owner_id ?? ownerId}_${att.video.id}`);
          }
        }
      }
      const vidItems: any[] = Array.isArray(vidBody?.response?.items)
        ? vidBody.response.items
        : [];
      for (const v of vidItems) {
        if (v?.id === undefined) continue;
        const vidKey = `video${v.owner_id ?? ownerId}_${v.id}`;
        if (wallVideoIds.has(vidKey)) continue;
        const m = emptyRawPostMetrics();
        m.views = finiteIntOrNull(v.views);
        m.likes = finiteIntOrNull(v.likes?.count);
        m.comments = finiteIntOrNull(v.comments);
        m.shares = finiteIntOrNull(v.reposts?.count);
        const isClip =
          v.type === 'short_video' ||
          (typeof v.duration === 'number' &&
            v.duration > 0 &&
            v.duration <= 180 &&
            Number(v.height) > Number(v.width));
        const ts = Number(v.date);
        const publishedAt =
          Number.isFinite(ts) && ts > 0 ? new Date(ts * 1_000) : new Date();
        const title = typeof v.title === 'string' && v.title.trim() ? v.title.trim() : null;
        const desc = typeof v.description === 'string' ? v.description : null;
        wallImported.push({
          externalPostId: vidKey,
          format: isClip ? 'short_video' : 'long_video',
          title: firstLineTitle(title || desc),
          excerpt: truncateExcerpt(desc || title),
          externalUrl: isClip
            ? `https://vk.com/clip${v.owner_id ?? ownerId}_${v.id}`
            : `https://vk.com/${vidKey}`,
          publishedAt,
          metrics: m,
        });
      }
    } catch (err) {
      if (
        err instanceof ProviderSyncAuthError ||
        err instanceof ProviderSyncRateLimitError
      ) {
        throw err;
      }
    }

    return wallImported
      .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
      .slice(0, limit);
  }

  private async fetchVkMetrics(
    ctx: ChannelSyncContext,
    postIds: string[]
  ): Promise<Map<string, RawPostMetricsReading>> {
    const ownerId = String(ctx.internalId).trim();
    const out = new Map<string, RawPostMetricsReading>();
    const wallIds = postIds.filter((id) => !id.startsWith('video'));
    const videoKeys = postIds.filter((id) => id.startsWith('video'));
    for (let i = 0; i < wallIds.length; i += 50) {
      const chunk = wallIds.slice(i, i + 50);
      const qualified = chunk
        .map((id) => (id.includes('_') ? id : `${ownerId}_${id}`))
        .join(',');
      const response = await this.fetchFn(
        `https://api.vk.ru/method/wall.getById?posts=${encodeURIComponent(qualified)}&v=5.251&access_token=${encodeURIComponent(ctx.accessToken)}`
      );
      const body: any = await response.json().catch(() => ({}));
      checkHttpStatus('vk', response, body);
      const items: any[] = Array.isArray(body?.response?.items)
        ? body.response.items
        : Array.isArray(body?.response)
          ? body.response
          : [];
      for (const item of items) {
        if (item?.id === undefined) continue;
        const plainId = String(item.id);
        const fullId = `${item.owner_id ?? ownerId}_${plainId}`;
        const reading = this.extractVkMetrics(item);
        if (chunk.includes(plainId)) out.set(plainId, reading);
        if (chunk.includes(fullId)) out.set(fullId, reading);
      }
    }
    if (videoKeys.length > 0) {
      const videosParam = videoKeys
        .map((k) => k.replace(/^video/, ''))
        .join(',');
      try {
        const vidResp = await this.fetchFn(
          `https://api.vk.ru/method/video.get?videos=${encodeURIComponent(videosParam)}&v=5.251&access_token=${encodeURIComponent(ctx.accessToken)}`
        );
        const vidBody: any = await vidResp.json().catch(() => ({}));
        if (vidBody?.error?.error_code === 5) {
          checkHttpStatus('vk', vidResp, vidBody);
        }
        for (const v of vidBody?.response?.items ?? []) {
          if (v?.id === undefined) continue;
          const key = `video${v.owner_id ?? ownerId}_${v.id}`;
          const m = emptyRawPostMetrics();
          m.views = finiteIntOrNull(v.views);
          m.likes = finiteIntOrNull(v.likes?.count);
          m.comments = finiteIntOrNull(v.comments);
          m.shares = finiteIntOrNull(v.reposts?.count);
          out.set(key, m);
        }
      } catch (err) {
        if (
          err instanceof ProviderSyncAuthError ||
          err instanceof ProviderSyncRateLimitError
        ) {
          throw err;
        }
      }
    }
    return out;
  }

  // ---- LinkedIn Page & LinkedIn Personal ----
  private async listLinkedinPagePosts(
    ctx: ChannelSyncContext,
    limit: number
  ): Promise<ProviderImportedPost[]> {
    const authorUrn = `urn:li:organization:${ctx.internalId}`;
    const response = await this.fetchFn(
      `https://api.linkedin.com/v2/ugcPosts?q=authors&authors=List(${encodeURIComponent(authorUrn)})&count=${limit}`,
      {
        headers: {
          Authorization: `Bearer ${ctx.accessToken}`,
          'LinkedIn-Version': '202601',
          'X-Restli-Protocol-Version': '2.0.0',
        },
      }
    );
    const body: any = await response.json().catch(() => ({}));
    checkHttpStatus('linkedin-page', response, body);
    const elements: any[] = Array.isArray(body?.elements)
      ? body.elements.slice(0, limit)
      : [];
    if (!elements.length) return [];

    const postUrns = elements
      .map((el) => (typeof el?.id === 'string' ? el.id : null))
      .filter((x): x is string => Boolean(x));
    const statsMap = await this.fetchLinkedinPageMetrics(ctx, postUrns);

    return elements
      .filter((el) => typeof el?.id === 'string')
      .map((el) => {
        const urn = String(el.id);
        const shareContent =
          el?.specificContent?.['com.linkedin.ugc.ShareContent'];
        const text =
          shareContent?.shareCommentary?.text ??
          el?.commentary ??
          null;
        const mediaCategory = String(
          shareContent?.shareMediaCategory || ''
        ).toUpperCase();
        const mediaArr: any[] = Array.isArray(shareContent?.media)
          ? shareContent.media
          : [];
        const format: ResultsFormat =
          mediaCategory === 'VIDEO'
            ? 'long_video'
            : mediaArr.length >= 2
              ? 'carousel'
              : 'post';
        const createdMs = Number(el?.created?.time ?? el?.publishedAt);
        const publishedAt =
          Number.isFinite(createdMs) && createdMs > 0
            ? new Date(createdMs)
            : new Date();
        return {
          externalPostId: urn,
          format,
          title: firstLineTitle(text),
          excerpt: truncateExcerpt(text),
          externalUrl: `https://www.linkedin.com/feed/update/${encodeURIComponent(urn)}/`,
          publishedAt,
          metrics: statsMap.get(urn) ?? emptyRawPostMetrics(),
        };
      });
  }

  private async fetchLinkedinPageMetrics(
    ctx: ChannelSyncContext,
    postUrns: string[]
  ): Promise<Map<string, RawPostMetricsReading>> {
    const out = new Map<string, RawPostMetricsReading>();
    const orgUrn = `urn:li:organization:${ctx.internalId}`;
    const shareUrns = postUrns
      .filter((u) => u.includes(':share:'))
      .map((u) => encodeURIComponent(u));
    const ugcUrns = postUrns
      .filter((u) => u.includes(':ugcPost:') || u.includes(':post:'))
      .map((u) => encodeURIComponent(u));

    const queryParts: string[] = [];
    if (shareUrns.length) queryParts.push(`shares=List(${shareUrns.join(',')})`);
    if (ugcUrns.length) queryParts.push(`ugcPosts=List(${ugcUrns.join(',')})`);

    if (queryParts.length) {
      const url = `https://api.linkedin.com/v2/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(orgUrn)}&${queryParts.join('&')}`;
      const response = await this.fetchFn(url, {
        headers: {
          Authorization: `Bearer ${ctx.accessToken}`,
          'LinkedIn-Version': '202601',
          'X-Restli-Protocol-Version': '2.0.0',
        },
      });
      const body: any = await response.json().catch(() => ({}));
      checkHttpStatus('linkedin-page', response, body);
      for (const el of body?.elements ?? []) {
        const urn = el?.share || el?.ugcPost;
        if (!urn) continue;
        const st = el?.totalShareStatistics;
        if (!st) continue;
        const m = emptyRawPostMetrics();
        m.views = finiteIntOrNull(st.impressionCount);
        m.reach = finiteIntOrNull(st.uniqueImpressionsCount);
        m.clicks = finiteIntOrNull(st.clickCount);
        m.likes = finiteIntOrNull(st.likeCount);
        m.comments = finiteIntOrNull(st.commentCount);
        m.shares = finiteIntOrNull(st.shareCount);
        out.set(String(urn), m);
      }
    }

    for (const urn of postUrns) {
      if (out.has(urn)) continue;
      const fallback = await this.fetchSingleLinkedinSocialActions(
        'linkedin-page',
        ctx.accessToken,
        urn
      );
      if (fallback) out.set(urn, fallback);
    }
    return out;
  }

  private async fetchSingleLinkedinSocialActions(
    provider: string,
    accessToken: string,
    urn: string
  ): Promise<RawPostMetricsReading | null> {
    const response = await this.fetchFn(
      `https://api.linkedin.com/v2/socialActions/${encodeURIComponent(urn)}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'LinkedIn-Version': '202601',
          'X-Restli-Protocol-Version': '2.0.0',
        },
      }
    );
    const body: any = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 429) {
      checkHttpStatus(provider, response, body);
    }
    if (!response.ok) return null;
    const m = emptyRawPostMetrics();
    // Personal profile LinkedIn API does not expose impression counts without restricted member analytics grant -> views remains null, never 0.
    m.views = null;
    m.likes = finiteIntOrNull(body?.likesSummary?.totalLikes);
    m.comments = finiteIntOrNull(
      body?.commentsSummary?.totalFirstLevelComments
    );
    return m;
  }

  private async fetchLinkedinPersonalMetrics(
    ctx: ChannelSyncContext,
    postUrns: string[]
  ): Promise<Map<string, RawPostMetricsReading>> {
    const out = new Map<string, RawPostMetricsReading>();
    for (const urn of postUrns) {
      const m = await this.fetchSingleLinkedinSocialActions(
        'linkedin',
        ctx.accessToken,
        urn
      );
      if (m) out.set(urn, m);
    }
    return out;
  }
}
