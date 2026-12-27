import { createHash } from 'node:crypto';
import { assertAgentChannel, youtubeEgressFailure } from '../youtube-tool-egress';
import { isYouTubeDataRestricted } from '../../../integrations/youtube-data-policy';
import { z } from 'zod';
import { PostsController } from '@contentfactory/backend/api/routes/posts.controller';
import { ResultsSyncService } from '@contentfactory/nestjs-libraries/analytics-results/results-sync.service';
import { isDocumentMediaPath, isVideoMediaPath } from '@contentfactory/helpers/utils/media-kind';
import { hasExtension } from '@contentfactory/helpers/utils/has.extension';
import { stripHtmlValidation } from '@contentfactory/helpers/utils/strip.html.validation';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { MediaService } from '@contentfactory/nestjs-libraries/database/prisma/media/media.service';
import { PostsRepository } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.repository';
import { PostsService } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationManager } from '@contentfactory/nestjs-libraries/integrations/integration.manager';
import { RefreshIntegrationService } from '@contentfactory/nestjs-libraries/integrations/refresh.integration.service';
import { RefreshToken } from '@contentfactory/nestjs-libraries/integrations/social.abstract';
import { needsPrePublishTokenRefresh } from '@contentfactory/nestjs-libraries/integrations/social/oauth-refresh-capability';
import {
  TIKTOK_DISCLOSURE_MESSAGE,
  validTikTokDisclosure,
  type TikTokCreatorInfo,
} from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/tiktok.dto';
import { tikTokRequiredDeclarations } from '@contentfactory/nestjs-libraries/integrations/social/tiktok-publication-policy';
import { TELEGRAM_RICH_HTML_LIMIT } from '@contentfactory/nestjs-libraries/integrations/social/telegram-rich-layout';
import {
  extractTelegramBusinessMeta,
  TELEGRAM_STORY_ACTIVE_PERIODS,
  validateTelegramStoryInput,
  validateTelegramStoryMedia,
} from '@contentfactory/nestjs-libraries/integrations/social/telegram-story-validation';
import {
  defineCapability,
  door,
  type ApprovalDescribeContext,
  type CapabilityRunContext,
} from '../capability.types';
import { ConfirmationNeeded } from '../mcp-confirmation';
import { localTime, zoneOffsetMinutes } from '../person-time';
import { namedTimeZone, namedTimeZoneInput } from './named-zone';
import { codedFailure } from './selection';
import { prepareTelegramReadyPost, telegramPostIdFor } from './telegram-publication.capabilities';

const requestIdSchema = z.string().uuid().describe(
  'Stable UUID for this one publication. Keep it across confirmation, errors, and status polling.'
);

const instagramSettingsSchema = z.object({
  shareToFeed: z.boolean().optional(),
  collaborators: z.array(z.string().min(1).max(100)).max(3).optional(),
  altText: z.string().max(1000).optional(),
  isTrialReel: z.boolean().optional(),
  graduationStrategy: z.enum(['MANUAL', 'SS_PERFORMANCE']).optional(),
  pinToProfileRequested: z.boolean().optional(),
  pinFirstCommentRequested: z.boolean().optional(),
  storyLinkStickerRequested: z.boolean().optional(),
}).strict();

const tiktokSettingsSchema = z.object({
  title: z.string().max(90).optional(),
  contentPostingMethod: z.enum(['DIRECT_POST', 'UPLOAD']).optional(),
  privacyLevel: z.enum([
    'PUBLIC_TO_EVERYONE',
    'MUTUAL_FOLLOW_FRIENDS',
    'FOLLOWER_OF_CREATOR',
    'SELF_ONLY',
  ]).optional(),
  isAigc: z.boolean().optional(),
  allowComment: z.boolean().optional(),
  allowDuet: z.boolean().optional(),
  allowStitch: z.boolean().optional(),
  autoAddMusic: z.boolean().optional(),
  disclose: z.boolean().optional(),
  brandContentToggle: z.boolean().optional(),
  brandOrganicToggle: z.boolean().optional(),
}).strict();

const telegramStoryLinkAreaSchema = z.object({
  url: z.string().url().max(2048),
  label: z.string().min(1).max(120).optional(),
  xPercentage: z.number().min(0).max(100).optional(),
  yPercentage: z.number().min(0).max(100).optional(),
  widthPercentage: z.number().positive().max(100).optional(),
  heightPercentage: z.number().positive().max(100).optional(),
  rotationAngle: z.number().min(-360).max(360).optional(),
  cornerRadiusPercentage: z.number().min(0).max(50).optional(),
}).strict();

const telegramSettingsSchema = z.object({
  activePeriod: z
    .union([
      z.literal(TELEGRAM_STORY_ACTIVE_PERIODS[0]),
      z.literal(TELEGRAM_STORY_ACTIVE_PERIODS[1]),
      z.literal(TELEGRAM_STORY_ACTIVE_PERIODS[2]),
      z.literal(TELEGRAM_STORY_ACTIVE_PERIODS[3]),
    ])
    .optional()
    .describe('Story lifetime in seconds: 21600 (6h), 43200 (12h), 86400 (24h, default), or 172800 (48h).'),
  postToChatPage: z.boolean().optional().describe('Keep the Story accessible on the profile/chat page after expiry (default true).'),
  isAnimation: z.boolean().optional(),
  coverFrameTimestamp: z.number().min(0).max(60).optional(),
  durationSeconds: z.number().positive().max(60).optional(),
  linkArea: telegramStoryLinkAreaSchema.optional().describe('Optional clickable Story link widget (StoryAreaTypeLink).'),
}).strict();

const threadsSettingsSchema = z.object({}).strict();

const vkSettingsSchema = z.object({
  groupId: z.number().int().positive().optional().describe('VK community (public/group) numeric ID without minus sign.'),
  fromGroup: z.boolean().optional().describe('Publish community wall post from the group name (default true).'),
  wallpost: z.boolean().optional().describe('For VK Clips in communities, also publish to the community wall (default true).'),
  description: z.string().max(2048).optional().describe('Optional clip description override.'),
}).strict();

const linkedinSettingsSchema = z.object({
  postAsImagesCarousel: z.boolean().optional().describe('Convert 2+ attached images into a LinkedIn PDF swipe carousel.'),
  carouselName: z.string().min(1).max(120).optional().describe('Title shown on LinkedIn PDF / document carousel.'),
}).strict();

const postPublishInput = z.object({
  requestId: requestIdSchema,
  channelId: z.string().min(1).max(128).describe('Connected channel ID from channels_list.'),
  mode: z.enum(['draft', 'reserve', 'schedule', 'publish_now'])
    .describe('draft/reserve create an unqueued post without confirmation. schedule/publish_now require the 24h confirmation code.'),
  format: z.enum(['reel', 'story', 'post', 'carousel', 'short', 'long_video', 'rich', 'caption', 'clip']),
  text: z.string().max(10000).optional().describe('Exact post caption/description. Published verbatim without LLM rewriting.'),
  html: z.string().max(TELEGRAM_RICH_HTML_LIMIT).optional().describe('Exact HTML for Telegram rich/caption/story posts.'),
  mediaIds: z.array(z.string().uuid()).max(10).optional().describe('Ordered list of owned media IDs from this workspace.'),
  coverMediaId: z.string().uuid().optional().describe('Optional owned image ID for Reels cover_url.'),
  coverTimestampMs: z.number().int().min(0).max(24 * 60 * 60 * 1000).optional().describe('Optional video cover frame offset in milliseconds.'),
  firstComment: z.string().min(1).max(2200).optional().describe('Optional first comment posted separately after root publication succeeds.'),
  scheduledAt: z.string().min(1).max(64).optional().describe('ISO date-time string for mode=schedule.'),
  timeZone: namedTimeZoneInput,
  pieceId: z.string().min(1).max(128).optional(),
  campaignId: z.string().min(1).max(128).optional(),
  releaseKey: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/)
    .optional()
    .describe(
      'Optional cross-platform release key (e.g. "launch-2026-q4-ep1") to group adaptations across Instagram, TikTok, Telegram, Threads, VK, and LinkedIn into one unified Release on the Results dashboard.'
    ),
  platformSettings: z.object({
    instagram: instagramSettingsSchema.optional(),
    tiktok: tiktokSettingsSchema.optional(),
    telegram: telegramSettingsSchema.optional(),
    threads: threadsSettingsSchema.optional(),
    vk: vkSettingsSchema.optional(),
    linkedin: linkedinSettingsSchema.optional(),
  }).strict().optional(),
}).strict();

type PostPublishInput = z.infer<typeof postPublishInput>;

type McpPostMetaV1 = {
  mode: PostPublishInput['mode'];
  format: PostPublishInput['format'];
  manualFollowUps: string[];
  pieceId?: string;
  campaignId?: string;
  releaseKey?: string;
  cancelledAt?: string;
};

const postIdParamSchema = z.string().min(1).max(128).describe(
  'Standalone post ID returned by plan_calendar, post_publish_ready, or telegram_publish_ready.'
);

const rootPostIdFor = (ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'userId'>, reqId: string) =>
  'mcp-post-' + createHash('sha256')
    .update(JSON.stringify([ctx.organizationId, ctx.userId, reqId.toLowerCase()]))
    .digest('hex');

const commentPostIdFor = (ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'userId'>, reqId: string) =>
  'mcp-post-comment-' + createHash('sha256')
    .update(JSON.stringify([ctx.organizationId, ctx.userId, reqId.toLowerCase()]))
    .digest('hex');

const fallbackCommentPostIdFor = (ctx: Pick<ApprovalDescribeContext, 'organizationId'>, rootPostId: string) =>
  'mcp-post-comment-' + createHash('sha256')
    .update(JSON.stringify([ctx.organizationId, rootPostId]))
    .digest('hex');

const findPost = async (ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'service'>, id: string) => {
  const post = await ctx.service(PostsRepository).getPost(id, false, ctx.organizationId);
  if (post) await assertAgentChannel(ctx, post.integrationId);
  return post;
};

const findPostIncludingDeleted = async (
  ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'service'>,
  id: string
) => {
  const repo = ctx.service(PostsRepository) as {
    getPostByIdIncludingDeleted?: (postId: string, orgId: string) => Promise<any>;
    getPost?: (postId: string, includeIntegration?: boolean, orgId?: string) => Promise<any>;
  };
  const post = typeof repo.getPostByIdIncludingDeleted === 'function'
    ? await repo.getPostByIdIncludingDeleted(id, ctx.organizationId)
    : (await repo.getPost?.(id, true, ctx.organizationId)) ?? null;
  if (post) await assertAgentChannel(ctx, post.integrationId);
  return post;
};

async function resolveTargetPost(
  ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'userId' | 'service'>,
  target: { postId?: string; requestId?: string }
) {
  if (!target.postId && !target.requestId) {
    throw codedFailure('POST_TARGET_REQUIRED', 'Provide postId or requestId.');
  }
  if (target.postId && target.requestId) {
    const expectedPost = rootPostIdFor(ctx, target.requestId);
    const expectedTg = telegramPostIdFor(ctx, target.requestId);
    if (target.postId !== expectedPost && target.postId !== expectedTg) {
      throw codedFailure('POST_TARGET_MISMATCH', 'postId does not match requestId.');
    }
  }
  if (target.postId) {
    return findPostIncludingDeleted(ctx, target.postId);
  }
  const byUniversal = await findPostIncludingDeleted(ctx, rootPostIdFor(ctx, target.requestId!));
  if (byUniversal) return byUniversal;
  return findPostIncludingDeleted(ctx, telegramPostIdFor(ctx, target.requestId!));
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseJournalFlags(journal: unknown): { hasPending: boolean; hasConfirmed: boolean } {
  if (!journal || typeof journal !== 'object') return { hasPending: false, hasConfirmed: false };
  const attempts = (journal as { attempts?: unknown }).attempts;
  if (!Array.isArray(attempts)) return { hasPending: false, hasConfirmed: false };
  let hasPending = false;
  let hasConfirmed = false;
  for (const attempt of attempts) {
    const status = (attempt as { status?: unknown } | null)?.status;
    if (status === 'pending') hasPending = true;
    if (status === 'confirmed') hasConfirmed = true;
  }
  return { hasPending, hasConfirmed };
}

function getStandaloneMutabilityBlocker(
  post: any,
  options: { allowDeleted?: boolean; nowMs?: number } = {}
): { failureCode: string; message: string } | null {
  if (!post || post.parentPostId != null) {
    return { failureCode: 'POST_NOT_FOUND', message: 'Post was not found in this workspace.' };
  }
  if (Array.isArray(post.contentDerivations) && post.contentDerivations.length > 0) {
    return {
      failureCode: 'POST_MANAGED_BY_PIECE',
      message: 'This post belongs to a content piece. Use the plan_* or adaptation_* tools instead.',
    };
  }
  const { hasPending, hasConfirmed } = parseJournalFlags(post.publicationJournal);
  if (post.state === 'PUBLISHED' || post.releaseId != null || hasConfirmed) {
    return {
      failureCode: 'POST_ALREADY_PUBLISHED',
      message: 'This post has already been published and cannot be modified or cancelled.',
    };
  }
  if (hasPending) {
    return {
      failureCode: 'POST_IN_FLIGHT',
      message: 'This post is currently publishing or has an uncertain delivery state; check status first.',
    };
  }
  if (post.deletedAt != null && !options.allowDeleted) {
    return {
      failureCode: 'POST_ALREADY_CANCELLED',
      message: 'This post has already been cancelled and cannot be edited or rescheduled.',
    };
  }
  if (!post.deletedAt && post.state === 'QUEUE') {
    const settings = parseJsonSafe<{ _cfMcpMeta?: McpPostMetaV1 }>(post.settings);
    const nowMs = options.nowMs ?? Date.now();
    const publishMs = post.publishDate ? new Date(post.publishDate).getTime() : NaN;
    if (
      settings?._cfMcpMeta?.mode === 'publish_now' ||
      (Number.isFinite(publishMs) && publishMs <= nowMs)
    ) {
      return {
        failureCode: 'POST_IN_FLIGHT',
        message: 'This post is already due or dispatching and cannot be modified or cancelled.',
      };
    }
  }
  return null;
}

function assertMutableOrThrow(post: any, options: { allowDeleted?: boolean; nowMs?: number } = {}) {
  const blocker = getStandaloneMutabilityBlocker(post, options);
  if (blocker) throw codedFailure(blocker.failureCode, blocker.message);
}

const isAllowedTikTokPhoto = (path?: string | null) =>
  typeof path === 'string' && /\.(jpe?g|webp)(?:[?#]|$)/i.test(path);

const parseJsonSafe = <T = Record<string, unknown>>(raw: unknown): T | null => {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

function resolveScheduledIso(
  ctx: Pick<CapabilityRunContext, 'entrance' | 'timeZone'>,
  input: Pick<PostPublishInput, 'mode' | 'scheduledAt' | 'timeZone'>,
  options: { allowExistingScheduleTime?: boolean } = {}
): { publishDateIso: string; zone: string } {
  if (input.mode !== 'schedule') {
    return { publishDateIso: new Date().toISOString(), zone: input.timeZone || ctx.timeZone || 'UTC' };
  }
  if (options.allowExistingScheduleTime) {
    const zone = input.timeZone || ctx.timeZone || 'UTC';
    const raw = input.scheduledAt?.trim();
    const parsed = raw ? new Date(raw) : null;
    return {
      publishDateIso: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : new Date().toISOString(),
      zone,
    };
  }
  const zone = namedTimeZone(ctx, input.timeZone, {
    prefix: 'POST_PUBLISH',
    needed: true,
    subject: 'Scheduled publication',
    nothingDone: 'Nothing was published or scheduled.',
  });
  if (!input.scheduledAt) {
    throw codedFailure(
      'POST_PUBLISH_SCHEDULE_INVALID',
      'Provide scheduledAt (ISO date-time) when mode is schedule.'
    );
  }
  const raw = input.scheduledAt.trim();
  const hasExplicitOffset = /(?:Z|[+-]\d{2}:\d{2})$/i.test(raw);
  let date: Date;
  if (hasExplicitOffset) {
    date = new Date(raw);
  } else {
    const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
    if (!match) {
      throw codedFailure(
        'POST_PUBLISH_SCHEDULE_INVALID',
        'scheduledAt must be a valid ISO date-time string.'
      );
    }
    const [, y, m, d, hh, mm, ss] = match;
    const utcGuess = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss || '0'));
    const firstOffset = zoneOffsetMinutes(zone, new Date(utcGuess));
    const adjusted = utcGuess - firstOffset * 60_000;
    const secondOffset = zoneOffsetMinutes(zone, new Date(adjusted));
    date = new Date(utcGuess - secondOffset * 60_000);
  }
  if (Number.isNaN(date.getTime()) || date.getTime() <= Date.now() - 60_000) {
    throw codedFailure(
      'POST_PUBLISH_SCHEDULE_INVALID',
      'scheduledAt must be a valid future date-time.'
    );
  }
  return { publishDateIso: date.toISOString(), zone };
}

type PreparedPost = {
  channel: { id: string; name: string; displayName?: string | null; internalId: string; providerIdentifier: string; token?: string };
  media: Array<{ id: string; name: string; originalName?: string | null; path: string }>;
  cover: { id: string; name: string; originalName?: string | null; path: string } | null;
  body: any;
  textForPreview: string;
  publishDateIso: string;
  zone: string;
  manualFollowUps: string[];
  disclosures: readonly { id: string; url: string }[];
  canonicalContent: Record<string, unknown>;
};

async function prepareUniversalPost(
  ctx: ApprovalDescribeContext,
  input: PostPublishInput,
  options: {
    existingIds?: { rootId: string; commentId: string };
    allowExistingScheduleTime?: boolean;
  } = {}
): Promise<PreparedPost> {
  const entrance = ctx.entrance ?? 'mcp';
  const { publishDateIso, zone } = resolveScheduledIso(
    { entrance, timeZone: ctx.timeZone },
    input,
    { allowExistingScheduleTime: options.allowExistingScheduleTime }
  );

  const mediaIds = input.mediaIds ?? [];
  if (new Set(mediaIds.map((id) => id.toLowerCase())).size !== mediaIds.length) {
    throw codedFailure('POST_PUBLISH_MEDIA_UNAVAILABLE', 'Duplicate mediaIds are not allowed.');
  }

  const [channel, mediaRows, coverRow] = await Promise.all([
    ctx.service(IntegrationService).getIntegrationById(ctx.organizationId, input.channelId),
    Promise.all(
      mediaIds.map(async (id) => {
        const row = await ctx.service(MediaService).getMediaById(ctx.organizationId, id);
        if (!row || row.organizationId !== ctx.organizationId || row.deletedAt) {
          throw codedFailure('POST_PUBLISH_MEDIA_UNAVAILABLE', `Media "${id}" is unavailable in this workspace.`);
        }
        return row;
      })
    ),
    input.coverMediaId
      ? (async () => {
          const row = await ctx.service(MediaService).getMediaById(ctx.organizationId, input.coverMediaId!);
          if (!row || row.organizationId !== ctx.organizationId || row.deletedAt) {
            throw codedFailure('POST_PUBLISH_MEDIA_UNAVAILABLE', `Cover media "${input.coverMediaId}" is unavailable in this workspace.`);
          }
          return row;
        })()
      : Promise.resolve(null),
  ]);

  if (
    !channel ||
    channel.organizationId !== ctx.organizationId ||
    channel.deletedAt ||
    channel.disabled ||
    channel.refreshNeeded
  ) {
    throw codedFailure('POST_PUBLISH_CHANNEL_UNAVAILABLE', 'Choose an active, connected channel in this workspace.');
  }

  const providerId = channel.providerIdentifier;
  if (isYouTubeDataRestricted(providerId)) throw youtubeEgressFailure();
  const manualFollowUps: string[] = [];
  let disclosures: readonly { id: string; url: string }[] = [];
  const rootId = options.existingIds?.rootId ?? rootPostIdFor(ctx, input.requestId);
  const commentId = options.existingIds?.commentId ?? commentPostIdFor(ctx, input.requestId);
  const postsService = ctx.service(PostsService);
  const postType = input.mode === 'draft' || input.mode === 'reserve'
    ? 'draft'
    : input.mode === 'schedule'
      ? 'schedule'
      : 'now';

  if (providerId === 'telegram' && input.format !== 'story') {
    if (!['rich', 'caption'].includes(input.format)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'Telegram supports formats "rich", "caption", and "story" (for Business accounts).');
    }
    const html = input.html ?? input.text;
    if (!html?.trim()) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', 'Telegram posts require html or text.');
    }
    if (input.firstComment) {
      manualFollowUps.push('Post the follow-up comment manually in Telegram (not supported automatically for Telegram channel posts).');
    }
    const preparedTg = await prepareTelegramReadyPost(ctx, {
      requestId: input.requestId,
      channelId: input.channelId,
      html,
      ...(mediaIds.length ? { mediaIds } : {}),
      format: input.format === 'rich' ? 'rich' : 'caption',
    });
    const body = preparedTg.body;
    body.type = postType;
    body.date = publishDateIso;
    body.posts[0].type = postType;
    body.posts[0].value[0].id = rootId;
    if (input.mode === 'reserve') {
      body.posts[0].editorialStage = 'PLAN';
    } else if (input.mode === 'draft') {
      body.posts[0].editorialStage = 'DRAFT';
    }
    const meta: McpPostMetaV1 = {
      mode: input.mode,
      format: input.format,
      manualFollowUps,
      ...(input.pieceId ? { pieceId: input.pieceId } : {}),
      ...(input.campaignId ? { campaignId: input.campaignId } : {}),
      ...(input.releaseKey ? { releaseKey: input.releaseKey } : {}),
    };
    Object.assign(body.posts[0].settings, { _cfMcpMeta: meta });
    return {
      channel,
      media: mediaRows,
      cover: coverRow,
      body,
      textForPreview: preparedTg.caption.trim(),
      publishDateIso,
      zone,
      manualFollowUps,
      disclosures,
      canonicalContent: {
        channelId: channel.id,
        provider: providerId,
        internalId: channel.internalId,
        mode: input.mode,
        format: input.format,
        publishDateIso: input.mode === 'schedule' ? publishDateIso : null,
        text: preparedTg.richLayout?.html ?? preparedTg.content,
        media: mediaRows.map((m) => ({ id: m.id, path: m.path })),
        cover: null,
        coverTimestampMs: null,
        firstComment: input.firstComment ?? null,
        settings: body.posts[0].settings,
        manualFollowUps,
      },
    };
  }

  const rawText = input.text ?? input.html ?? '';
  let mappedSettings: Record<string, unknown>;
  let supportsComment = false;
  let mappedImages = mediaRows.map((m, idx) => ({
    id: m.id,
    path: m.path,
    ...(m.originalName || m.name ? { originalName: m.originalName || m.name } : {}),
    ...(idx === 0 && coverRow ? { thumbnail: coverRow.path, thumbnailId: coverRow.id } : {}),
    ...(idx === 0 && !coverRow && input.coverTimestampMs !== undefined ? { thumbnailTimestamp: input.coverTimestampMs } : {}),
  }));

  if (providerId === 'telegram' && input.format === 'story') {
    const businessMeta = extractTelegramBusinessMeta({
      token: (channel as { token?: string | null }).token,
      additionalSettings: (channel as { additionalSettings?: string | null }).additionalSettings,
    });
    if (
      !businessMeta.isBusiness ||
      (!businessMeta.businessConnectionId && !businessMeta.storyRelayUrl)
    ) {
      throw codedFailure(
        'POST_PUBLISH_SETTINGS_INVALID',
        'This Telegram channel is not linked to a Telegram Business account (business_connection_id or story relay missing).'
      );
    }
    if (!businessMeta.isEnabled || !businessMeta.canManageStories) {
      throw codedFailure(
        'POST_PUBLISH_SETTINGS_INVALID',
        'Telegram Business Story permission (can_manage_stories) is missing or connection is disabled.'
      );
    }
    if (input.firstComment) {
      manualFollowUps.push('Telegram Business Stories do not support automated first comments.');
    }
    const tgStorySettings = input.platformSettings?.telegram;
    try {
      validateTelegramStoryInput({
        captionHtml: rawText,
        storySettings: tgStorySettings,
      });
    } catch (error) {
      throw codedFailure(
        'POST_PUBLISH_SETTINGS_INVALID',
        error instanceof Error ? error.message : 'Invalid Telegram Story settings.'
      );
    }
    let validatedMedia: Awaited<ReturnType<typeof validateTelegramStoryMedia>>;
    try {
      validatedMedia = await validateTelegramStoryMedia({
        media: mediaRows.map((m) => ({
          path: m.path,
          fileSize: (m as { fileSize?: number }).fileSize,
          originalName: m.originalName,
          name: m.name,
        })),
      });
    } catch (error) {
      throw codedFailure(
        'POST_PUBLISH_FORMAT_INVALID',
        error instanceof Error ? error.message : 'Invalid Telegram Story media.'
      );
    }
    const normalizedStory = {
      activePeriod: tgStorySettings?.activePeriod ?? 86400,
      postToChatPage: tgStorySettings?.postToChatPage ?? true,
      ...(tgStorySettings?.isAnimation !== undefined ? { isAnimation: tgStorySettings.isAnimation } : {}),
      ...(tgStorySettings?.coverFrameTimestamp !== undefined
        ? { coverFrameTimestamp: tgStorySettings.coverFrameTimestamp }
        : {}),
      ...(tgStorySettings?.durationSeconds !== undefined
        ? { durationSeconds: tgStorySettings.durationSeconds }
        : validatedMedia.durationSeconds !== undefined
          ? { durationSeconds: validatedMedia.durationSeconds }
          : {}),
      ...(tgStorySettings?.linkArea ? { linkArea: tgStorySettings.linkArea } : {}),
    };
    mappedSettings = {
      __type: 'telegram',
      telegramFormat: 'story',
      telegramStory: normalizedStory,
    };
  } else if (providerId === 'instagram' || providerId === 'instagram-standalone') {
    if (!['reel', 'story', 'post', 'carousel'].includes(input.format)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'Instagram supports formats "reel", "story", "post", or "carousel".');
    }
    if (!mediaRows.length) {
      throw codedFailure('POST_PUBLISH_MEDIA_UNAVAILABLE', 'Instagram requires at least one media item.');
    }
    if (input.format === 'reel' && (mediaRows.length !== 1 || !isVideoMediaPath(mediaRows[0].path))) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'Instagram Reels require exactly one video (.mp4 or .mov).');
    }
    if (input.format === 'carousel' && (mediaRows.length < 2 || mediaRows.length > 10)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'Instagram Carousel requires between 2 and 10 media items.');
    }
    if (input.format === 'story' && mediaRows.length > 10) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'Instagram Stories support at most 10 items.');
    }
    const ig = input.platformSettings?.instagram;
    if (ig?.altText && mappedImages[0] && !isVideoMediaPath(mappedImages[0].path) && input.format !== 'story') {
      mappedImages = mappedImages.map((img, i) => (i === 0 ? { ...img, alt: ig.altText } : img));
    }
    supportsComment = input.format !== 'story';
    if (input.format === 'story' && input.firstComment) {
      manualFollowUps.push('Instagram Stories do not support comments via API.');
    }
    if (ig?.pinToProfileRequested) {
      manualFollowUps.push('Pin the Reel to your Instagram profile manually (not supported by Meta Graph API).');
    }
    if (ig?.pinFirstCommentRequested) {
      manualFollowUps.push('Pin the first comment manually in the Instagram app (not supported by Meta Graph API).');
    }
    if (ig?.storyLinkStickerRequested) {
      manualFollowUps.push('Add the clickable link sticker in Instagram Stories manually (not supported by Meta Graph API).');
    }
    mappedSettings = {
      __type: providerId,
      post_type: input.format === 'story' ? 'story' : 'post',
      ...(typeof ig?.shareToFeed === 'boolean' ? { share_to_feed: ig.shareToFeed } : {}),
      ...(ig?.collaborators?.length
        ? { collaborators: ig.collaborators.map((c) => ({ label: c.replace(/^@/, '') })) }
        : {}),
      ...(ig?.isTrialReel !== undefined ? { is_trial_reel: ig.isTrialReel } : {}),
      ...(ig?.graduationStrategy ? { graduation_strategy: ig.graduationStrategy } : {}),
    };
  } else if (providerId === 'tiktok') {
    if (!['reel', 'short', 'post', 'carousel'].includes(input.format)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'TikTok supports formats "post", "reel", "short", or "carousel".');
    }
    if (!mediaRows.length) {
      throw codedFailure('POST_PUBLISH_MEDIA_UNAVAILABLE', 'TikTok requires at least one media item.');
    }
    const hasVideo = mediaRows.some((m) => isVideoMediaPath(m.path));
    if (hasVideo) {
      if (mediaRows.length !== 1 || !hasExtension(mediaRows[0].path, 'mp4')) {
        throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'TikTok video posts require a single .mp4 file.');
      }
    } else if (mediaRows.some((m) => !isAllowedTikTokPhoto(m.path))) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'TikTok photo posts only support JPEG or WebP images.');
    }
    const tt = input.platformSettings?.tiktok;
    const method = tt?.contentPostingMethod ?? 'DIRECT_POST';
    const brandContent = Boolean(tt?.brandContentToggle);
    const brandOrganic = Boolean(tt?.brandOrganicToggle);
    const disclose = tt?.disclose ?? (brandContent || brandOrganic);

    if (method === 'DIRECT_POST') {
      if (!tt?.privacyLevel) {
        throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', 'TikTok DIRECT_POST requires an explicit privacyLevel from creator account options.');
      }
      if (!validTikTokDisclosure({
        content_posting_method: method,
        disclose,
        brand_content_toggle: brandContent,
        brand_organic_toggle: brandOrganic,
        privacy_level: tt.privacyLevel,
      })) {
        throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', TIKTOK_DISCLOSURE_MESSAGE);
      }
      let creator: TikTokCreatorInfo | undefined;
      try {
        const provider = ctx.service(IntegrationManager)?.getSocialIntegration?.('tiktok') as
          | { creatorInfo?: (token: string) => Promise<TikTokCreatorInfo> }
          | undefined;
        let refreshService: RefreshIntegrationService | undefined;
        try {
          refreshService = ctx.service(RefreshIntegrationService);
        } catch {
          refreshService = undefined;
        }
        let activeToken = channel.token;
        let refreshedOnce = false;
        if (refreshService && needsPrePublishTokenRefresh(channel)) {
          const refreshed = await refreshService.refresh(channel);
          if (!refreshed || !refreshed.accessToken) {
            throw new Error('TikTok token refresh failed');
          }
          activeToken = refreshed.accessToken;
          refreshedOnce = true;
        }
        if (provider?.creatorInfo && activeToken) {
          try {
            creator = await provider.creatorInfo(activeToken);
          } catch (error) {
            const isRefreshErr =
              error instanceof RefreshToken ||
              (error as { type?: string } | null)?.type === 'refresh_token';
            if (isRefreshErr && !refreshedOnce && refreshService && channel.refreshToken) {
              const refreshed = await refreshService.refresh(channel);
              if (!refreshed || !refreshed.accessToken) {
                throw error;
              }
              creator = await provider.creatorInfo(refreshed.accessToken);
            } else {
              throw error;
            }
          }
        }
      } catch {
        throw codedFailure(
          'POST_PUBLISH_TIKTOK_CREATOR_UNAVAILABLE',
          'Could not read live TikTok creator settings; try again or reconnect the channel.'
        );
      }
      if (creator) {
        if (!creator.privacyLevelOptions.includes(tt.privacyLevel)) {
          throw codedFailure(
            'POST_PUBLISH_SETTINGS_INVALID',
            `TikTok privacyLevel "${tt.privacyLevel}" is not allowed for this account (allowed: ${creator.privacyLevelOptions.join(', ')}).`
          );
        }
        if (
          (tt.allowComment && creator.commentDisabled) ||
          (hasVideo && ((tt.allowDuet && creator.duetDisabled) || (tt.allowStitch && creator.stitchDisabled)))
        ) {
          throw codedFailure(
            'POST_PUBLISH_SETTINGS_INVALID',
            'Requested TikTok interaction settings (comment/duet/stitch) are disabled on this creator account.'
          );
        }
      }
      if (tt.privacyLevel === 'SELF_ONLY') {
        manualFollowUps.push('Post is set to SELF_ONLY (private); if your TikTok app is unaudited, switch visibility manually in TikTok once approved.');
      }
      disclosures = tikTokRequiredDeclarations({
        content_posting_method: method,
        brand_content_toggle: brandContent,
      });
    } else {
      manualFollowUps.push('Finish publishing the uploaded draft inside your TikTok mobile app inbox within 24 hours.');
    }

    if (input.firstComment) {
      manualFollowUps.push('Post the first comment manually in TikTok (Content Posting API does not support posting comments).');
    }

    mappedSettings = {
      __type: 'tiktok',
      title: tt?.title || '',
      content_posting_method: method,
      privacy_level: tt?.privacyLevel ?? 'SELF_ONLY',
      duet: Boolean(tt?.allowDuet),
      stitch: Boolean(tt?.allowStitch),
      comment: Boolean(tt?.allowComment),
      autoAddMusic: tt?.autoAddMusic ? 'yes' : 'no',
      disclose,
      video_made_with_ai: Boolean(tt?.isAigc),
      brand_content_toggle: brandContent,
      brand_organic_toggle: brandOrganic,
    };
  } else if (providerId === 'threads') {
    if (!['post', 'carousel'].includes(input.format)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'Threads supports formats "post" and "carousel".');
    }
    if (mediaRows.some((m) => isDocumentMediaPath(m.path))) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'Threads supports photos and videos only (documents are not supported).');
    }
    const visibleLength = stripHtmlValidation('none', rawText).trim().length;
    if (visibleLength > 500) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', `Threads post text exceeds 500 characters (got ${visibleLength}).`);
    }
    if (input.firstComment && stripHtmlValidation('none', input.firstComment).trim().length > 500) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', 'Threads reply/firstComment exceeds 500 characters.');
    }
    if (!visibleLength && !mediaRows.length) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', 'Threads posts require text or media.');
    }
    if (input.format === 'post' && mediaRows.length > 1) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'Threads single post allows at most 1 media item; use format "carousel" for 2–10 items.');
    }
    if (input.format === 'carousel' && (mediaRows.length < 2 || mediaRows.length > 10)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'Threads carousel requires between 2 and 10 media items.');
    }
    supportsComment = true;
    mappedSettings = {
      __type: 'threads',
    };
  } else if (providerId === 'vk') {
    if (!['post', 'carousel', 'clip', 'reel', 'short'].includes(input.format)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'VK supports formats "post", "carousel", and "clip".');
    }
    if (mediaRows.some((m) => isDocumentMediaPath(m.path))) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'VK wall posts and Clips support photos and MP4 videos only.');
    }
    const visibleLength = stripHtmlValidation('none', rawText).trim().length;
    if (visibleLength > 2048) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', `VK post text exceeds 2048 characters (got ${visibleLength}).`);
    }
    if (input.firstComment && stripHtmlValidation('none', input.firstComment).trim().length > 2048) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', 'VK firstComment exceeds 2048 characters.');
    }
    const isClip = ['clip', 'reel', 'short'].includes(input.format);
    if (isClip) {
      if (mediaRows.length !== 1 || !hasExtension(mediaRows[0].path, 'mp4')) {
        throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'VK Clips require exactly one .mp4 video.');
      }
      supportsComment = false;
      if (input.firstComment) {
        manualFollowUps.push('Add the first comment manually in VK (automated comments are supported for wall posts, not VK Clips).');
      }
    } else {
      if (!visibleLength && !mediaRows.length) {
        throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', 'VK wall posts require text or media.');
      }
      if (input.format === 'carousel' && (mediaRows.length < 2 || mediaRows.length > 10)) {
        throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'VK carousel requires between 2 and 10 media items.');
      }
      supportsComment = true;
    }
    const vk = input.platformSettings?.vk;
    mappedSettings = {
      __type: 'vk',
      post_type: isClip ? 'clip' : 'post',
      ...(vk?.groupId !== undefined ? { group_id: vk.groupId } : {}),
      ...(vk?.fromGroup !== undefined ? { from_group: vk.fromGroup } : {}),
      ...(vk?.wallpost !== undefined ? { wallpost: vk.wallpost } : {}),
      ...(vk?.description ? { description: vk.description } : {}),
    };
  } else if (providerId === 'linkedin' || providerId === 'linkedin-page') {
    if (!['post', 'carousel'].includes(input.format)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'LinkedIn supports formats "post" and "carousel".');
    }
    const visibleLength = stripHtmlValidation('none', rawText).trim().length;
    if (visibleLength > 3000) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', `LinkedIn post text exceeds 3000 characters (got ${visibleLength}).`);
    }
    if (!visibleLength && !mediaRows.length) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', 'LinkedIn posts require text or media.');
    }
    const hasVideo = mediaRows.some((m) => isVideoMediaPath(m.path));
    const hasPdf = mediaRows.some((m) => hasExtension(m.path, 'pdf'));
    const hasUnsupportedDoc = mediaRows.some((m) => isDocumentMediaPath(m.path) && !hasExtension(m.path, 'pdf'));
    if (hasUnsupportedDoc) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'LinkedIn documents only support .pdf files.');
    }
    if (hasVideo && mediaRows.length > 1) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'LinkedIn allows at most 1 attachment when posting a video.');
    }
    if (hasPdf && mediaRows.length > 1) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'LinkedIn allows at most 1 PDF document per post.');
    }
    const li = input.platformSettings?.linkedin;
    const isPdfCarousel = hasPdf && mediaRows.length === 1;
    const postAsImagesCarousel = isPdfCarousel
      ? false
      : li?.postAsImagesCarousel ?? input.format === 'carousel';
    if (postAsImagesCarousel && (mediaRows.length < 2 || hasVideo || hasPdf)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'LinkedIn image carousel requires at least 2 images and no video.');
    }
    supportsComment = true;
    mappedSettings = {
      __type: providerId,
      post_as_images_carousel: Boolean(postAsImagesCarousel),
      ...(li?.carouselName ? { carousel_name: li.carouselName } : {}),
    };
  } else {
    throw codedFailure('POST_PUBLISH_CHANNEL_UNAVAILABLE', `Provider "${providerId}" is not supported by post_publish_ready.`);
  }

  const value = [
    {
      id: rootId,
      content: rawText,
      delay: 0,
      image: mappedImages,
    },
    ...(input.firstComment && supportsComment
      ? [{ id: commentId, content: input.firstComment, delay: 0, image: [] }]
      : []),
  ];

  let body: any;
  try {
    body = await postsService.mapTypeToPost(
      {
        type: postType,
        date: publishDateIso,
        shortLink: false,
        tags: [],
        posts: [
          {
            integration: { id: channel.id },
            settings: mappedSettings as any,
            value: value as any,
            ...(input.mode === 'reserve'
              ? { editorialStage: 'PLAN' as const }
              : input.mode === 'draft'
                ? { editorialStage: 'DRAFT' as const }
                : {}),
          },
        ],
      },
      ctx.organizationId
    );
  } catch (error) {
    if ((error as { status?: number })?.status === 400) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', 'The post settings did not match the selected platform schema.');
    }
    throw error;
  }

  const meta: McpPostMetaV1 = {
    mode: input.mode,
    format: input.format,
    manualFollowUps,
    ...(input.pieceId ? { pieceId: input.pieceId } : {}),
    ...(input.campaignId ? { campaignId: input.campaignId } : {}),
    ...(input.releaseKey ? { releaseKey: input.releaseKey } : {}),
  };
  Object.assign(body.posts[0].settings, { _cfMcpMeta: meta });

  return {
    channel,
    media: mediaRows,
    cover: coverRow,
    body,
    textForPreview: stripHtmlValidation('none', rawText).trim(),
    publishDateIso,
    zone,
    manualFollowUps,
    disclosures,
    canonicalContent: {
      channelId: channel.id,
      provider: providerId,
      internalId: channel.internalId,
      mode: input.mode,
      format: input.format,
      publishDateIso: input.mode === 'schedule' ? publishDateIso : null,
      text: rawText,
      media: mediaRows.map((m) => ({ id: m.id, path: m.path })),
      cover: coverRow ? { id: coverRow.id, path: coverRow.path } : null,
      coverTimestampMs: input.coverTimestampMs ?? null,
      firstComment: input.firstComment ?? null,
      settings: body.posts[0].settings,
      manualFollowUps,
      disclosures,
    },
  };
}

function mapStatusReceipt(post: {
  id: string;
  integrationId: string;
  state: string;
  publishDate?: Date | string;
  releaseId?: string | null;
  releaseURL?: string | null;
  error?: string | null;
  settings?: string | null;
  editorialStage?: string | null;
  deletedAt?: Date | string | null;
  publicationJournal?: unknown;
  childrenPost?: Array<{
    id: string;
    state: string;
    releaseId?: string | null;
    error?: string | null;
    deletedAt?: Date | string | null;
  }>;
}) {
  const settings = parseJsonSafe<{ _cfMcpMeta?: McpPostMetaV1 }>(post.settings);
  const meta = settings?._cfMcpMeta;

  if (post.deletedAt && post.state !== 'PUBLISHED') {
    return {
      postId: post.id,
      channelId: post.integrationId,
      state: 'CANCELLED' as const,
      cancelledAt: new Date(post.deletedAt).toISOString(),
      providerPostId: null as string | null,
      publishedUrl: null as string | null,
      firstCommentState: 'NONE' as const,
      firstCommentId: null as string | null,
      firstCommentError: null as string | null,
      manualFollowUps: meta?.manualFollowUps ?? [],
    };
  }
  const journal = post.publicationJournal as {
    attempts?: Array<{
      status?: string;
      diagnosticV110?: {
        provider?: string;
        code?: string;
        stage?: string;
        providerErrorCode?: string;
        publishId?: string;
      };
    }>;
  } | null | undefined;
  const hasPendingAttempt = Array.isArray(journal?.attempts) && journal!.attempts!.some((a) => a?.status === 'pending');
  const latestDiagnostic = Array.isArray(journal?.attempts)
    ? [...journal!.attempts!].reverse().find((a) => a?.diagnosticV110)?.diagnosticV110
    : undefined;

  let state: 'DRAFT' | 'RESERVED' | 'SCHEDULED' | 'UPLOADING' | 'PROCESSING' | 'PUBLISHED' | 'FAILED';
  if (post.state === 'PUBLISHED') {
    state = 'PUBLISHED';
  } else if (post.state === 'ERROR') {
    state = 'FAILED';
  } else if (post.state === 'DRAFT') {
    state = meta?.mode === 'reserve' || post.editorialStage === 'PLAN' ? 'RESERVED' : 'DRAFT';
  } else if (hasPendingAttempt) {
    state = 'UPLOADING';
  } else if (meta?.mode === 'publish_now' || (post.publishDate && new Date(post.publishDate).getTime() <= Date.now())) {
    state = 'PROCESSING';
  } else {
    state = 'SCHEDULED';
  }

  const liveChildren = Array.isArray(post.childrenPost)
    ? post.childrenPost.filter((c) => !c.deletedAt)
    : [];
  const child = liveChildren[0];
  let firstCommentState: 'NONE' | 'PENDING' | 'PUBLISHED' | 'FAILED' = 'NONE';
  let firstCommentId: string | null = null;
  let firstCommentError: string | null = null;
  if (child) {
    if (child.state === 'PUBLISHED') {
      firstCommentState = 'PUBLISHED';
      firstCommentId = child.releaseId ?? null;
    } else if (child.state === 'ERROR') {
      firstCommentState = 'FAILED';
      firstCommentError = child.error || 'First comment failed.';
    } else {
      firstCommentState = 'PENDING';
    }
  }

  const scheduledIso =
    (state === 'SCHEDULED' || state === 'RESERVED' || state === 'DRAFT') && post.publishDate
      ? (() => {
          const d = new Date(post.publishDate);
          return Number.isNaN(d.getTime()) ? null : d.toISOString();
        })()
      : null;

  return {
    postId: post.id,
    channelId: post.integrationId,
    state,
    ...(scheduledIso ? { scheduledAt: scheduledIso } : {}),
    providerPostId: post.state === 'PUBLISHED' ? post.releaseId ?? null : null,
    publishedUrl: post.state === 'PUBLISHED' ? post.releaseURL ?? null : null,
    ...(post.state === 'ERROR' && post.error ? { error: post.error } : {}),
    ...(post.state === 'ERROR' && latestDiagnostic?.code
      ? {
          diagnostic: {
            code: latestDiagnostic.code,
            ...(latestDiagnostic.stage ? { stage: latestDiagnostic.stage } : {}),
            ...(latestDiagnostic.providerErrorCode
              ? { providerErrorCode: latestDiagnostic.providerErrorCode }
              : {}),
            ...(latestDiagnostic.publishId
              ? { publishId: latestDiagnostic.publishId }
              : {}),
          },
        }
      : {}),
    firstCommentState,
    firstCommentId,
    firstCommentError,
    manualFollowUps: meta?.manualFollowUps ?? [],
  };
}

function buildConfirmationQuestion(ctx: ApprovalDescribeContext, input: PostPublishInput, prepared: PreparedPost): string {
  const ru = ctx.language === 'ru';
  const name = (prepared.channel.displayName || prepared.channel.name).slice(0, 80);
  const excerpt = prepared.textForPreview.slice(0, 80);
  const when = input.mode === 'schedule'
    ? localTime(prepared.publishDateIso, prepared.zone, ctx.language) || prepared.publishDateIso
    : null;
  const mediaLabel = prepared.media
    .map((m) => (m.originalName || m.name).slice(0, 40))
    .join(', ')
    .slice(0, 120);
  const disclosureNote = prepared.disclosures.length
    ? (ru
        ? ` Подтверждение TikTok: ${prepared.disclosures.map((d) => d.url).join(', ')}.`
        : ` TikTok declaration: ${prepared.disclosures.map((d) => d.url).join(', ')}.`)
    : '';
  const followUpNote = prepared.manualFollowUps.length
    ? (ru
        ? ` Ручные действия после публикации: ${prepared.manualFollowUps.join(' ')}`
        : ` Manual follow-ups: ${prepared.manualFollowUps.join(' ')}`)
    : '';

  const vkGroupId = input.platformSettings?.vk?.groupId;
  const communityNote =
    prepared.channel.providerIdentifier === 'vk' && vkGroupId
      ? (ru ? ` (сообщество club${vkGroupId})` : ` (community club${vkGroupId})`)
      : '';
  const storyLinkUrl = input.platformSettings?.telegram?.linkArea?.url;
  const storyNote =
    prepared.channel.providerIdentifier === 'telegram' && input.format === 'story'
      ? (ru
          ? ` (Stories ${Math.round((input.platformSettings?.telegram?.activePeriod ?? 86400) / 3600)}ч${storyLinkUrl ? `, ссылка ${storyLinkUrl}` : ''})`
          : ` (Story ${Math.round((input.platformSettings?.telegram?.activePeriod ?? 86400) / 3600)}h${storyLinkUrl ? `, link ${storyLinkUrl}` : ''})`)
      : '';

  if (ru) {
    const action = input.mode === 'draft'
      ? 'Создать черновик'
      : input.mode === 'reserve'
        ? 'Поставить в резерв'
        : when
          ? `Запланировать на ${when}`
          : 'Опубликовать сейчас';
    return `${action} в канал «${name}»${communityNote}${storyNote} (${prepared.channel.providerIdentifier}, формат ${input.format})${excerpt ? ` текст «${excerpt}»` : ''}${mediaLabel ? ` с медиа: ${mediaLabel}` : ''}${input.firstComment ? ' и первым комментарием' : ''}?${disclosureNote}${followUpNote}`;
  }
  const action = input.mode === 'draft'
    ? 'Create draft'
    : input.mode === 'reserve'
      ? 'Reserve'
      : when
        ? `Schedule for ${when}`
        : 'Publish now';
  return `${action} to “${name}”${communityNote}${storyNote} (${prepared.channel.providerIdentifier}, format ${input.format})${excerpt ? ` “${excerpt}”` : ''}${mediaLabel ? ` with media: ${mediaLabel}` : ''}${input.firstComment ? ' and a first comment' : ''}?${disclosureNote}${followUpNote}`;
}

export const postPublishReady = defineCapability({
  id: 'post.publish_ready',
  label: { ru: 'Опубликовать готовый пост', en: 'Publish a ready post' },
  group: 'plan',
  entrances: ['mcp'],
  input: postPublishInput,
  description:
    'Create, reserve, schedule, or immediately publish one ready post to Instagram, TikTok, Telegram (including Telegram Business Stories), Threads, VK (personal/community + VK Clips), or LinkedIn with verbatim text (no LLM rewriting). Modes draft and reserve run without confirmation. Modes schedule (requires scheduledAt + timeZone) and publish_now first return a 24-hour one-time confirmation code; repeat the exact call with confirmation after the person approves. Poll post_publication_status with the same requestId.',
  risk: 'confirm',
  mcpConfirm: 'ask',
  mcpConfirmCondition: (input) => input.mode === 'schedule' || input.mode === 'publish_now',
  door: door(PostsController, 'createPost'),
  untrusted: [],
  describeApproval: async (ctx, input) => {
    const prepared = await prepareUniversalPost(ctx, input);
    const posts = ctx.service(PostsService);
    const [validation] = await posts.validatePosts(ctx.organizationId, prepared.body.posts);
    if (!validation || !validation.valid || validation.errors !== true ||
        validation.emptyContent || validation.tooLong) {
      throw codedFailure(
        'POST_PUBLISH_VALIDATION_FAILED',
        typeof validation?.errors === 'string'
          ? validation.errors
          : validation?.settingsError || 'The post does not pass channel validation.'
      );
    }
    return buildConfirmationQuestion(ctx, input, prepared);
  },
  approvalContent: async (ctx, input) => {
    const prepared = await prepareUniversalPost(ctx, input);
    return prepared.canonicalContent;
  },
  run: async (ctx, input) => {
    const id = rootPostIdFor(ctx, input.requestId);
    const existing = await findPostIncludingDeleted(ctx, id);
    if (existing) return mapStatusReceipt(existing);

    const prepared = await prepareUniversalPost(ctx, input);
    const posts = ctx.service(PostsService);
    const [validation] = await posts.validatePosts(ctx.organizationId, prepared.body.posts);
    if (!validation || !validation.valid || validation.errors !== true ||
        validation.emptyContent || validation.tooLong) {
      throw codedFailure(
        'POST_PUBLISH_VALIDATION_FAILED',
        typeof validation?.errors === 'string'
          ? validation.errors
          : validation?.settingsError || 'The post does not pass channel validation.'
      );
    }

    if ((input.mode === 'schedule' || input.mode === 'publish_now') && ctx.confirmed !== true) {
      throw new ConfirmationNeeded(buildConfirmationQuestion(ctx, input, prepared));
    }

    try {
      await posts.createPost(ctx.organizationId, prepared.body, 'API', { createOnly: true });
    } catch (error) {
      const saved = await findPost(ctx, id);
      if (saved) return mapStatusReceipt(saved);
      throw error;
    }

    const saved = await findPost(ctx, id);
    if (!saved) {
      throw codedFailure('POST_PUBLISH_UNKNOWN', 'Read post_publication_status before taking any further action.');
    }
    if (input.releaseKey || input.pieceId || input.campaignId) {
      let resultsSync: ResultsSyncService | undefined;
      try {
        resultsSync = ctx.service(ResultsSyncService);
      } catch {
        resultsSync = undefined;
      }
      if (resultsSync?.bindPublishedPostRelease) {
        await resultsSync.bindPublishedPostRelease({
          organizationId: ctx.organizationId,
          postId: saved.id,
          integrationId: saved.integrationId,
          platform: prepared.channel.providerIdentifier,
          format: input.format,
          releaseKey: input.releaseKey ?? null,
          pieceId: input.pieceId ?? null,
          campaignId: input.campaignId ?? null,
        });
      }
    }
    return mapStatusReceipt(saved);
  },
  summarize: (output) => output,
});

export const postPublicationStatus = defineCapability({
  id: 'post.publication_status',
  label: { ru: 'Статус публикации поста', en: 'Post publication status' },
  group: 'plan',
  entrances: ['mcp'],
  input: z.object({
    requestId: requestIdSchema.optional(),
    postId: postIdParamSchema.optional(),
  }).strict(),
  description:
    'Read delivery status for a standalone ready post by requestId or postId (returned by plan_calendar, post_publish_ready, or telegram_publish_ready), including root post state (DRAFT, RESERVED, SCHEDULED, UPLOADING, PROCESSING, PUBLISHED, FAILED, CANCELLED), scheduledAt, cancelledAt, providerPostId, publishedUrl, isolated firstCommentState, and manualFollowUps. Never retry an uncertain publication with a new requestId.',
  risk: 'read',
  door: door(PostsController, 'getPost'),
  untrusted: [],
  run: async (ctx, input) => {
    const post = await resolveTargetPost(ctx, input);
    if (post) await assertAgentChannel(ctx, post.integrationId);
    return post ? mapStatusReceipt(post) : { state: 'NOT_FOUND' as const };
  },
  summarize: (output) => output,
});

function withoutUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}

const postCancelInput = z.object({
  postId: postIdParamSchema.optional(),
  requestId: requestIdSchema.optional(),
  keepAsDraft: z.boolean().optional()
    .describe('If true, unschedule a QUEUE or failed ERROR post back to DRAFT while keeping it editable. If false or omitted, cancel and soft-delete the post so it leaves the calendar and will not publish.'),
}).strict();

export const postCancel = defineCapability({
  id: 'post.cancel',
  label: { ru: 'Отменить готовый пост', en: 'Cancel a ready post' },
  group: 'plan',
  entrances: ['mcp'],
  input: postCancelInput,
  description:
    'Cancel (soft-delete) or unschedule (keepAsDraft: true) a not-yet-published standalone ready post by postId (from plan_calendar) or requestId (from post_publish_ready / telegram_publish_ready). Synchronously stops the underlying Temporal publishing workflow so it cannot fire. Refuses PUBLISHED, in-flight, and piece-managed posts. Idempotent on retries.',
  risk: 'write',
  door: door(PostsController, 'deletePost'),
  untrusted: [],
  run: async (ctx, input) => {
    const existing = await resolveTargetPost(ctx, input);
    if (!existing) {
      throw codedFailure('POST_NOT_FOUND', 'Post was not found in this workspace.');
    }
    await assertAgentChannel(ctx, existing.integrationId);
    assertMutableOrThrow(existing, { allowDeleted: !input.keepAsDraft });

    const { post, alreadyCancelled, alreadyUnscheduled } = await ctx
      .service(PostsService)
      .cancelStandalonePost(ctx.organizationId, existing.id, {
        keepAsDraft: Boolean(input.keepAsDraft),
      });
    const receipt = mapStatusReceipt(post);
    return {
      postId: receipt.postId,
      channelId: receipt.channelId,
      state: receipt.state,
      ...('cancelledAt' in receipt && receipt.cancelledAt ? { cancelledAt: receipt.cancelledAt } : {}),
      ...('scheduledAt' in receipt && receipt.scheduledAt ? { scheduledAt: receipt.scheduledAt } : {}),
      alreadyCancelled,
      alreadyUnscheduled,
      firstCommentState: receipt.firstCommentState,
      manualFollowUps: receipt.manualFollowUps,
    };
  },
  summarize: (output) => output,
});

const postRescheduleInput = z.object({
  postId: postIdParamSchema.optional(),
  requestId: requestIdSchema.optional(),
  scheduledAt: z.string().min(1).max(64)
    .describe('New future ISO date-time string (with offset, or local wall time interpreted in timeZone).'),
  timeZone: namedTimeZoneInput,
}).strict();

export const postReschedule = defineCapability({
  id: 'post.reschedule',
  label: { ru: 'Перенести готовый пост', en: 'Reschedule a ready post' },
  group: 'plan',
  entrances: ['mcp'],
  input: postRescheduleInput,
  description:
    'Reschedule a not-yet-published standalone ready post by postId or requestId to a new future scheduledAt and IANA timeZone. Synchronously terminates the previous scheduler workflow and starts a single job at the new time (no duplicate sends). DRAFT/RESERVED posts stay DRAFT at the new time (never promoted to QUEUE). Refuses PUBLISHED, in-flight, cancelled, and piece-managed posts.',
  risk: 'confirm',
  mcpConfirm: 'request',
  door: door(PostsController, 'changeDate'),
  untrusted: [],
  describeApproval: async (asked, input) => {
    const ru = asked.language === 'ru';
    const ctx = { ...asked, entrance: asked.entrance ?? ('mcp' as const) };
    let post: any;
    try {
      post = await resolveTargetPost(ctx, input);
    } catch {
      return ru
        ? 'Укажите postId или requestId — ничего не изменится'
        : 'Provide postId or requestId — nothing will change';
    }
    if (!post) {
      const target = input.postId ?? input.requestId ?? 'post';
      return ru
        ? `Поста ${target} в этом пространстве нет — ничего не изменится`
        : `Post ${target} was not found in this workspace — nothing will change`;
    }
    await assertAgentChannel(ctx, post.integrationId);
    const blocker = getStandaloneMutabilityBlocker(post, { allowDeleted: false });
    if (blocker) {
      return ru
        ? `Пост ${post.id} нельзя перенести (${blocker.failureCode}) — ничего не изменится`
        : `Post ${post.id} cannot be rescheduled (${blocker.failureCode}) — nothing will change`;
    }
    let resolved: { publishDateIso: string; zone: string };
    try {
      resolved = resolveScheduledIso(
        { entrance: ctx.entrance, timeZone: ctx.timeZone },
        { mode: 'schedule', scheduledAt: input.scheduledAt, timeZone: input.timeZone }
      );
    } catch {
      return ru
        ? `Перенести пост ${post.id} — укажите будущую дату и часовой пояс`
        : `Reschedule post ${post.id} — provide a valid future date and time zone`;
    }
    const when = localTime(resolved.publishDateIso, resolved.zone, ctx.language) || resolved.publishDateIso;
    const channelName = String(post.integration?.displayName || post.integration?.name || post.integrationId).slice(0, 60);
    return ru
      ? `Перенести пост ${post.id} в канале «${channelName}» на ${when} (${resolved.zone})`
      : `Reschedule post ${post.id} in “${channelName}” to ${when} (${resolved.zone})`;
  },
  run: async (ctx, input) => {
    const existing = await resolveTargetPost(ctx, input);
    if (!existing) {
      throw codedFailure('POST_NOT_FOUND', 'Post was not found in this workspace.');
    }
    await assertAgentChannel(ctx, existing.integrationId);
    assertMutableOrThrow(existing, { allowDeleted: false });

    const { publishDateIso, zone } = resolveScheduledIso(
      { entrance: ctx.entrance, timeZone: ctx.timeZone },
      { mode: 'schedule', scheduledAt: input.scheduledAt, timeZone: input.timeZone }
    );
    const { post, unchanged } = await ctx
      .service(PostsService)
      .rescheduleStandalonePost(ctx.organizationId, existing.id, publishDateIso);
    const receipt = mapStatusReceipt(post);
    return {
      postId: receipt.postId,
      channelId: receipt.channelId,
      state: receipt.state,
      scheduledAt: publishDateIso,
      timeZone: zone,
      local: localTime(publishDateIso, zone, ctx.language) || publishDateIso,
      unchanged,
      firstCommentState: receipt.firstCommentState,
      manualFollowUps: receipt.manualFollowUps,
    };
  },
  summarize: (output) => output,
});

const postEditInput = z.object({
  postId: postIdParamSchema.optional(),
  requestId: requestIdSchema.optional(),
  format: z.enum(['reel', 'story', 'post', 'carousel', 'short', 'long_video', 'rich', 'caption', 'clip']).optional(),
  text: z.string().max(10000).optional().describe('Replacement verbatim post caption/description (no LLM rewriting).'),
  html: z.string().max(TELEGRAM_RICH_HTML_LIMIT).optional().describe('Replacement verbatim HTML for Telegram rich/caption/story posts.'),
  mediaIds: z.array(z.string().uuid()).max(10).optional().describe('Replacement ordered workspace media IDs. Omit to keep existing media.'),
  coverMediaId: z.string().uuid().nullable().optional().describe('Replacement owned cover/thumbnail ID, or null to clear.'),
  coverTimestampMs: z.number().int().min(0).max(24 * 60 * 60 * 1000).nullable().optional().describe('Replacement video cover frame offset in ms, or null to clear.'),
  firstComment: z.string().min(1).max(2200).nullable().optional().describe('Replacement first comment, or null to remove it.'),
  platformSettings: z.object({
    instagram: instagramSettingsSchema.optional(),
    tiktok: tiktokSettingsSchema.optional(),
    telegram: telegramSettingsSchema.optional(),
    threads: threadsSettingsSchema.optional(),
    vk: vkSettingsSchema.optional(),
    linkedin: linkedinSettingsSchema.optional(),
  }).strict().optional().describe('Optional platform-specific settings merged over existing settings.'),
}).strict();

type PostEditInput = z.infer<typeof postEditInput>;

function parseImageArray(raw: unknown): Array<Record<string, any>> {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function reconstructPostPublishInputForEdit(
  ctx: Pick<ApprovalDescribeContext, 'timeZone'>,
  post: any,
  providerId: string,
  edit: PostEditInput
): {
  publishInput: PostPublishInput;
  prevMeta: Partial<McpPostMetaV1>;
  hasExplicitFirstComment: boolean;
  preservedManualFollowUps: string[];
} {
  const settingsObj = parseJsonSafe<Record<string, any>>(post.settings) ?? {};
  const prevMeta = (settingsObj._cfMcpMeta && typeof settingsObj._cfMcpMeta === 'object'
    ? settingsObj._cfMcpMeta
    : {}) as Partial<McpPostMetaV1>;
  const existingImages = parseImageArray(post.image);
  const existingMediaIds = existingImages
    .map((item) => (typeof item?.id === 'string' && UUID_PATTERN.test(item.id) ? item.id : null))
    .filter((id): id is string => id !== null);
  const existingCoverIdRaw =
    typeof existingImages[0]?.thumbnailId === 'string'
      ? existingImages[0].thumbnailId
      : typeof settingsObj?.thumbnail?.id === 'string'
        ? settingsObj.thumbnail.id
        : undefined;
  const existingCoverMediaId = existingCoverIdRaw && UUID_PATTERN.test(existingCoverIdRaw)
    ? existingCoverIdRaw
    : undefined;
  const existingCoverTimestampMs =
    typeof existingImages[0]?.thumbnailTimestamp === 'number'
      ? existingImages[0].thumbnailTimestamp
      : undefined;
  const liveChildren = Array.isArray(post.childrenPost)
    ? post.childrenPost.filter((c: any) => !c.deletedAt)
    : [];
  const existingFirstComment =
    typeof liveChildren[0]?.content === 'string' && liveChildren[0].content.trim()
      ? liveChildren[0].content
      : undefined;

  const effectiveMediaIds = edit.mediaIds !== undefined ? edit.mediaIds : existingMediaIds;
  const inferFormat = (): PostPublishInput['format'] => {
    if (providerId === 'telegram') {
      if (settingsObj.telegramFormat === 'story') return 'story';
      if (settingsObj.telegramFormat === 'rich') return 'rich';
      return 'caption';
    }
    if (providerId === 'instagram' || providerId === 'instagram-standalone') {
      if (settingsObj.post_type === 'story') return 'story';
      if (effectiveMediaIds.length > 1) return 'carousel';
      const firstPath = typeof existingImages[0]?.path === 'string' ? existingImages[0].path : '';
      return isVideoMediaPath(firstPath) ? 'reel' : 'post';
    }
    if (providerId === 'tiktok') return effectiveMediaIds.length > 1 ? 'carousel' : 'short';
    if (providerId === 'threads') return effectiveMediaIds.length > 1 ? 'carousel' : 'post';
    if (providerId === 'vk') {
      if (settingsObj.post_type === 'clip') return 'clip';
      return effectiveMediaIds.length > 1 ? 'carousel' : 'post';
    }
    if (providerId === 'linkedin' || providerId === 'linkedin-page') {
      return settingsObj.post_as_images_carousel ? 'carousel' : 'post';
    }
    return 'post';
  };
  const format = edit.format ?? prevMeta.format ?? inferFormat();

  const rawPostContent = typeof post.content === 'string' ? post.content : '';
  const hasExplicitTelegramSlots = /tg:\/\/(?:photo|video|audio|document)\?id=media_(?:10|[1-9])\b/i.test(rawPostContent);
  const storedContent =
    providerId === 'telegram' &&
    format === 'rich' &&
    typeof settingsObj?.telegramRichLayout?.html === 'string' &&
    (hasExplicitTelegramSlots || !rawPostContent.trim())
      ? settingsObj.telegramRichLayout.html
      : rawPostContent;

  const effectiveText =
    edit.html !== undefined
      ? edit.html
      : edit.text !== undefined
        ? edit.text
        : storedContent;

  const coverMediaId =
    edit.coverMediaId === null
      ? undefined
      : edit.coverMediaId !== undefined
        ? edit.coverMediaId
        : existingCoverMediaId;

  const coverTimestampMs =
    edit.coverTimestampMs === null
      ? undefined
      : edit.coverTimestampMs !== undefined
        ? edit.coverTimestampMs
        : existingCoverTimestampMs;

  const firstComment =
    edit.firstComment === null
      ? undefined
      : edit.firstComment !== undefined
        ? edit.firstComment
        : existingFirstComment;

  const existingPlatform: Record<string, any> = {};
  if (providerId === 'instagram' || providerId === 'instagram-standalone') {
    const collaborators = Array.isArray(settingsObj.collaborators)
      ? settingsObj.collaborators
          .map((c: any) => (typeof c === 'string' ? c : c?.label))
          .filter((c: unknown): c is string => typeof c === 'string' && c.length > 0)
      : undefined;
    existingPlatform.instagram = withoutUndefined({
      shareToFeed: typeof settingsObj.share_to_feed === 'boolean' ? settingsObj.share_to_feed : undefined,
      collaborators: collaborators?.length ? collaborators : undefined,
      altText: typeof existingImages[0]?.alt === 'string' ? existingImages[0].alt : undefined,
      isTrialReel: typeof settingsObj.is_trial_reel === 'boolean' ? settingsObj.is_trial_reel : undefined,
      graduationStrategy: settingsObj.graduation_strategy,
    });
  } else if (providerId === 'tiktok') {
    existingPlatform.tiktok = withoutUndefined({
      title: typeof settingsObj.title === 'string' ? settingsObj.title : undefined,
      contentPostingMethod: settingsObj.content_posting_method,
      privacyLevel: settingsObj.privacy_level,
      isAigc: typeof settingsObj.video_made_with_ai === 'boolean' ? settingsObj.video_made_with_ai : undefined,
      allowComment: typeof settingsObj.comment === 'boolean' ? settingsObj.comment : undefined,
      allowDuet: typeof settingsObj.duet === 'boolean' ? settingsObj.duet : undefined,
      allowStitch: typeof settingsObj.stitch === 'boolean' ? settingsObj.stitch : undefined,
      autoAddMusic: settingsObj.autoAddMusic === 'yes' ? true : settingsObj.autoAddMusic === 'no' ? false : undefined,
      disclose: typeof settingsObj.disclose === 'boolean' ? settingsObj.disclose : undefined,
      brandContentToggle: typeof settingsObj.brand_content_toggle === 'boolean' ? settingsObj.brand_content_toggle : undefined,
      brandOrganicToggle: typeof settingsObj.brand_organic_toggle === 'boolean' ? settingsObj.brand_organic_toggle : undefined,
    });
  } else if (providerId === 'telegram' && format === 'story' && settingsObj.telegramStory) {
    existingPlatform.telegram = withoutUndefined({ ...settingsObj.telegramStory });
  } else if (providerId === 'vk') {
    existingPlatform.vk = withoutUndefined({
      groupId: typeof settingsObj.group_id === 'number' ? settingsObj.group_id : undefined,
      fromGroup: typeof settingsObj.from_group === 'boolean' ? settingsObj.from_group : undefined,
      wallpost: typeof settingsObj.wallpost === 'boolean' ? settingsObj.wallpost : undefined,
      description: typeof settingsObj.description === 'string' ? settingsObj.description : undefined,
    });
  } else if (providerId === 'linkedin' || providerId === 'linkedin-page') {
    existingPlatform.linkedin = withoutUndefined({
      postAsImagesCarousel:
        typeof settingsObj.post_as_images_carousel === 'boolean'
          ? settingsObj.post_as_images_carousel
          : undefined,
      carouselName: typeof settingsObj.carousel_name === 'string' ? settingsObj.carousel_name : undefined,
    });
  }

  const mergedPlatformSettings: Record<string, any> = {};
  for (const key of ['instagram', 'tiktok', 'telegram', 'threads', 'vk', 'linkedin'] as const) {
    const base = existingPlatform[key];
    const override = edit.platformSettings?.[key];
    if (base || override) {
      mergedPlatformSettings[key] = { ...(base ?? {}), ...(override ?? {}) };
    }
  }

  const mode: PostPublishInput['mode'] =
    post.state === 'DRAFT'
      ? prevMeta.mode === 'reserve' || post.editorialStage === 'PLAN'
        ? 'reserve'
        : 'draft'
      : 'schedule';

  const preservedManualFollowUps: string[] = [];
  if (Array.isArray(prevMeta.manualFollowUps) && !edit.platformSettings) {
    preservedManualFollowUps.push(...prevMeta.manualFollowUps);
  }

  const publishInput: PostPublishInput = {
    requestId: edit.requestId ?? '00000000-0000-4000-8000-000000000000',
    channelId: post.integrationId,
    mode,
    format,
    ...(providerId === 'telegram' ? { html: effectiveText } : { text: effectiveText }),
    ...(effectiveMediaIds.length ? { mediaIds: effectiveMediaIds } : {}),
    ...(coverMediaId ? { coverMediaId } : {}),
    ...(coverTimestampMs !== undefined ? { coverTimestampMs } : {}),
    ...(firstComment ? { firstComment } : {}),
    ...(mode === 'schedule' && post.publishDate
      ? { scheduledAt: new Date(post.publishDate).toISOString(), timeZone: ctx.timeZone || 'UTC' }
      : {}),
    ...(prevMeta.pieceId ? { pieceId: prevMeta.pieceId } : {}),
    ...(prevMeta.campaignId ? { campaignId: prevMeta.campaignId } : {}),
    ...(prevMeta.releaseKey ? { releaseKey: prevMeta.releaseKey } : {}),
    ...(Object.keys(mergedPlatformSettings).length ? { platformSettings: mergedPlatformSettings } : {}),
  };

  return {
    publishInput,
    prevMeta,
    hasExplicitFirstComment: edit.firstComment !== undefined,
    preservedManualFollowUps,
  };
}

function hasAnyEditField(input: PostEditInput): boolean {
  return (
    input.format !== undefined ||
    input.text !== undefined ||
    input.html !== undefined ||
    input.mediaIds !== undefined ||
    input.coverMediaId !== undefined ||
    input.coverTimestampMs !== undefined ||
    input.firstComment !== undefined ||
    input.platformSettings !== undefined
  );
}

export const postEdit = defineCapability({
  id: 'post.edit',
  label: { ru: 'Изменить готовый пост', en: 'Edit a ready post' },
  group: 'plan',
  entrances: ['mcp'],
  input: postEditInput,
  description:
    'Edit a not-yet-published standalone ready post verbatim (no LLM rewriting) by postId or requestId: update text/html, ordered mediaIds, coverMediaId/coverTimestampMs, format, platformSettings, or firstComment (pass null to remove). Enforces the same workspace media ownership and platform validation rules as post_publish_ready. Does not change delivery state (DRAFT stays DRAFT, QUEUE stays QUEUE). If QUEUE, resyncs the Temporal workflow so the old version can never publish. Refuses PUBLISHED, in-flight, cancelled, and piece-managed posts.',
  risk: 'confirm',
  mcpConfirm: 'request',
  door: door(PostsController, 'changeDate'),
  untrusted: [],
  describeApproval: async (asked, input) => {
    const ru = asked.language === 'ru';
    const ctx = { ...asked, entrance: asked.entrance ?? ('mcp' as const) };
    let post: any;
    try {
      post = await resolveTargetPost(ctx, input);
    } catch {
      return ru
        ? 'Укажите postId или requestId — ничего не изменится'
        : 'Provide postId or requestId — nothing will change';
    }
    if (!post) {
      const target = input.postId ?? input.requestId ?? 'post';
      return ru
        ? `Поста ${target} в этом пространстве нет — ничего не изменится`
        : `Post ${target} was not found in this workspace — nothing will change`;
    }
    await assertAgentChannel(ctx, post.integrationId);
    const blocker = getStandaloneMutabilityBlocker(post, { allowDeleted: false });
    if (blocker) {
      return ru
        ? `Пост ${post.id} нельзя изменить (${blocker.failureCode}) — ничего не изменится`
        : `Post ${post.id} cannot be edited (${blocker.failureCode}) — nothing will change`;
    }
    const fields = [
      input.format !== undefined ? 'format' : null,
      input.text !== undefined || input.html !== undefined ? 'text' : null,
      input.mediaIds !== undefined ? 'media' : null,
      input.coverMediaId !== undefined || input.coverTimestampMs !== undefined ? 'cover' : null,
      input.firstComment !== undefined ? 'firstComment' : null,
      input.platformSettings !== undefined ? 'platformSettings' : null,
    ].filter(Boolean);
    const channelName = String(post.integration?.displayName || post.integration?.name || post.integrationId).slice(0, 60);
    return ru
      ? `Изменить пост ${post.id} в канале «${channelName}» (${fields.join(', ') || 'без изменений'})`
      : `Edit post ${post.id} in “${channelName}” (${fields.join(', ') || 'no fields'})`;
  },
  run: async (ctx, input) => {
    if (!hasAnyEditField(input)) {
      throw codedFailure('POST_EDIT_EMPTY', 'Provide at least one field to update (text, html, mediaIds, coverMediaId, coverTimestampMs, format, platformSettings, or firstComment).');
    }
    const existing = await resolveTargetPost(ctx, input);
    if (!existing) {
      throw codedFailure('POST_NOT_FOUND', 'Post was not found in this workspace.');
    }
    await assertAgentChannel(ctx, existing.integrationId);
    assertMutableOrThrow(existing, { allowDeleted: false });

    const channel = await ctx
      .service(IntegrationService)
      .getIntegrationById(ctx.organizationId, existing.integrationId);
    if (
      !channel ||
      channel.organizationId !== ctx.organizationId ||
      channel.deletedAt ||
      channel.disabled ||
      channel.refreshNeeded
    ) {
      throw codedFailure('POST_PUBLISH_CHANNEL_UNAVAILABLE', 'Choose an active, connected channel in this workspace.');
    }
    if (isYouTubeDataRestricted(channel.providerIdentifier)) throw youtubeEgressFailure();

    const liveChildren = Array.isArray(existing.childrenPost)
      ? existing.childrenPost.filter((c: any) => !c.deletedAt)
      : [];
    const commentId =
      input.requestId
        ? commentPostIdFor(ctx, input.requestId)
        : liveChildren[0]?.id ?? fallbackCommentPostIdFor(ctx, existing.id);

    const { publishInput, prevMeta, hasExplicitFirstComment, preservedManualFollowUps } =
      reconstructPostPublishInputForEdit(ctx, existing, channel.providerIdentifier, input);

    const prepared = await prepareUniversalPost(ctx, publishInput, {
      existingIds: { rootId: existing.id, commentId },
      allowExistingScheduleTime: true,
    });
    const postsService = ctx.service(PostsService);
    const [validation] = await postsService.validatePosts(ctx.organizationId, prepared.body.posts);
    if (
      !validation ||
      !validation.valid ||
      validation.errors !== true ||
      validation.emptyContent ||
      validation.tooLong
    ) {
      throw codedFailure(
        'POST_PUBLISH_VALIDATION_FAILED',
        typeof validation?.errors === 'string'
          ? validation.errors
          : validation?.settingsError || 'The post does not pass channel validation.'
      );
    }

    const nextSettings: Record<string, unknown> = { ...(prepared.body.posts[0].settings ?? {}) };
    const nextMeta = (nextSettings._cfMcpMeta && typeof nextSettings._cfMcpMeta === 'object'
      ? nextSettings._cfMcpMeta
      : {}) as McpPostMetaV1;
    const mergedFollowUps = preservedManualFollowUps.length
      ? [...new Set([...nextMeta.manualFollowUps, ...preservedManualFollowUps])]
      : nextMeta.manualFollowUps;
    nextSettings._cfMcpMeta = {
      ...prevMeta,
      ...nextMeta,
      format: publishInput.format,
      manualFollowUps: mergedFollowUps,
      ...(prevMeta.pieceId ? { pieceId: prevMeta.pieceId } : {}),
      ...(prevMeta.campaignId ? { campaignId: prevMeta.campaignId } : {}),
      ...(prevMeta.releaseKey ? { releaseKey: prevMeta.releaseKey } : {}),
    };
    // Preserve cancelledAt removal invariant: only active posts reach edit.
    delete (nextSettings._cfMcpMeta as Record<string, unknown>).cancelledAt;

    const values = prepared.body.posts[0].value ?? [];
    const rootValue = values[0];
    const commentValue = values[1];
    const firstCommentUpdate = commentValue
      ? { id: commentValue.id, content: commentValue.content }
      : input.firstComment === null || (hasExplicitFirstComment && !commentValue)
        ? null
        : undefined;

    const { post, unchanged } = await postsService.editStandalonePost(
      ctx.organizationId,
      existing.id,
      {
        rootContent: rootValue.content,
        rootImages: Array.isArray(rootValue.image) ? rootValue.image : [],
        settings: nextSettings,
        firstComment: firstCommentUpdate,
      }
    );
    const receipt = mapStatusReceipt(post);
    return {
      postId: receipt.postId,
      channelId: receipt.channelId,
      state: receipt.state,
      format: publishInput.format,
      ...('scheduledAt' in receipt && receipt.scheduledAt ? { scheduledAt: receipt.scheduledAt } : {}),
      unchanged,
      mediaCount: Array.isArray(rootValue.image) ? rootValue.image.length : 0,
      firstCommentState: receipt.firstCommentState,
      manualFollowUps: receipt.manualFollowUps,
    };
  },
  summarize: (output) => output,
});
