import { createHash } from 'node:crypto';
import { assertAgentChannel } from '../youtube-tool-egress';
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
import { prepareTelegramReadyPost } from './telegram-publication.capabilities';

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

const youtubeSettingsSchema = z.object({
  title: z.string().min(2).max(100),
  tags: z.array(z.string().min(1).max(100)).max(50).optional(),
  visibility: z.enum(['public', 'unlisted', 'private']),
  madeForKids: z.boolean(),
  categoryId: z.string().min(1).max(32).optional(),
  playlistId: z.string().min(1).max(128).optional(),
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
  coverMediaId: z.string().uuid().optional().describe('Optional owned image ID for Reels cover_url or YouTube thumbnail.'),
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
      'Optional cross-platform release key (e.g. "launch-2026-q4-ep1") to group adaptations across YouTube, Instagram, TikTok, Telegram, Threads, VK, and LinkedIn into one unified Release on the Results dashboard.'
    ),
  platformSettings: z.object({
    instagram: instagramSettingsSchema.optional(),
    youtube: youtubeSettingsSchema.optional(),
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
};

const rootPostIdFor = (ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'userId'>, reqId: string) =>
  'mcp-post-' + createHash('sha256')
    .update(JSON.stringify([ctx.organizationId, ctx.userId, reqId.toLowerCase()]))
    .digest('hex');

const commentPostIdFor = (ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'userId'>, reqId: string) =>
  'mcp-post-comment-' + createHash('sha256')
    .update(JSON.stringify([ctx.organizationId, ctx.userId, reqId.toLowerCase()]))
    .digest('hex');

const findPost = (ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'service'>, id: string) =>
  ctx.service(PostsRepository).getPost(id, false, ctx.organizationId);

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
  input: PostPublishInput
): { publishDateIso: string; zone: string } {
  if (input.mode !== 'schedule') {
    return { publishDateIso: new Date().toISOString(), zone: input.timeZone || ctx.timeZone || 'UTC' };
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
  input: PostPublishInput
): Promise<PreparedPost> {
  const entrance = ctx.entrance ?? 'mcp';
  const { publishDateIso, zone } = resolveScheduledIso({ entrance, timeZone: ctx.timeZone }, input);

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
  const manualFollowUps: string[] = [];
  let disclosures: readonly { id: string; url: string }[] = [];
  const rootId = rootPostIdFor(ctx, input.requestId);
  const commentId = commentPostIdFor(ctx, input.requestId);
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
  } else if (providerId === 'youtube') {
    if (!['short', 'long_video'].includes(input.format)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'YouTube supports formats "short" and "long_video".');
    }
    if (mediaRows.length !== 1 || !isVideoMediaPath(mediaRows[0].path)) {
      throw codedFailure('POST_PUBLISH_FORMAT_INVALID', 'YouTube requires exactly one video (.mp4 or .mov).');
    }
    const yt = input.platformSettings?.youtube;
    if (!yt) {
      throw codedFailure('POST_PUBLISH_SETTINGS_INVALID', 'YouTube requires platformSettings.youtube (title, visibility, madeForKids).');
    }
    supportsComment = true;
    if (yt.playlistId) {
      manualFollowUps.push(`Add the uploaded video to playlist "${yt.playlistId}" manually in YouTube Studio (not yet automated in Stage 1).`);
    }
    mappedSettings = {
      __type: 'youtube',
      title: yt.title,
      type: yt.visibility,
      selfDeclaredMadeForKids: yt.madeForKids ? 'yes' : 'no',
      categoryId: yt.categoryId || '22',
      ...(yt.tags?.length ? { tags: yt.tags.map((tag) => ({ value: tag, label: tag })) } : {}),
      ...(coverRow ? { thumbnail: { id: coverRow.id, path: coverRow.path } } : {}),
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
  publicationJournal?: unknown;
  childrenPost?: Array<{
    id: string;
    state: string;
    releaseId?: string | null;
    error?: string | null;
  }>;
}) {
  const settings = parseJsonSafe<{ _cfMcpMeta?: McpPostMetaV1 }>(post.settings);
  const meta = settings?._cfMcpMeta;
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

  const child = post.childrenPost?.[0];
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

  return {
    postId: post.id,
    channelId: post.integrationId,
    state,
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
    'Create, reserve, schedule, or immediately publish one ready post to Instagram, YouTube, TikTok, Telegram (including Telegram Business Stories), Threads, VK (personal/community + VK Clips), or LinkedIn with verbatim text (no LLM rewriting). Modes draft and reserve run without confirmation. Modes schedule (requires scheduledAt + timeZone) and publish_now first return a 24-hour one-time confirmation code; repeat the exact call with confirmation after the person approves. Poll post_publication_status with the same requestId.',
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
    const existing = await findPost(ctx, id);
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
  input: z.object({ requestId: requestIdSchema }),
  description:
    'Read delivery status for a post_publish_ready requestId, including root post state, providerPostId, publishedUrl, isolated firstCommentState, and manualFollowUps. Never retry an uncertain publication with a new requestId.',
  risk: 'read',
  door: door(PostsController, 'getPost'),
  untrusted: [],
  run: async (ctx, input) => {
    const post = await findPost(ctx, rootPostIdFor(ctx, input.requestId));
    if (post) await assertAgentChannel(ctx, post.integrationId);
    return post ? mapStatusReceipt(post) : { state: 'NOT_FOUND' as const };
  },
  summarize: (output) => output,
});
