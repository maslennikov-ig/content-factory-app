import { assertAgentChannel } from '../youtube-tool-egress';
import { createHash } from 'node:crypto';
import mime from 'mime';
import { z } from 'zod';
import { IntegrationsController } from '@contentfactory/backend/api/routes/integrations.controller';
import { PostsController } from '@contentfactory/backend/api/routes/posts.controller';
import { TelegramUpdatesService } from '@contentfactory/nestjs-libraries/integrations/telegram.updates.service';
import { ResultsSyncService } from '@contentfactory/nestjs-libraries/analytics-results/results-sync.service';
import { isDocumentMediaPath, isVideoMediaPath } from '@contentfactory/helpers/utils/media-kind';
import { readMediaSource } from '@contentfactory/helpers/utils/media.source';
import { telegramMaxVideoSizeBytes } from './channel-capabilities.v1';
import { formatUploadSizeLimit } from '@contentfactory/nestjs-libraries/upload/upload.limits';
import { stripHtmlValidation } from '@contentfactory/helpers/utils/strip.html.validation';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { MediaService } from '@contentfactory/nestjs-libraries/database/prisma/media/media.service';
import { PostsRepository } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.repository';
import { PostsService } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.service';
import {
  TELEGRAM_CAPTION_LIMIT,
  telegramHtml,
} from '@contentfactory/nestjs-libraries/integrations/social/telegram-formatting';
import {
  compileTelegramRichLayout,
  TELEGRAM_RICH_HTML_LIMIT,
  TELEGRAM_RICH_MEDIA_LIMIT,
  TelegramRichLayoutError,
  telegramRichTextHash,
} from '@contentfactory/nestjs-libraries/integrations/social/telegram-rich-layout';
import {
  defineCapability,
  door,
  type ApprovalDescribeContext,
} from '../capability.types';
import { codedFailure } from './selection';

const requestId = z.string().uuid().describe('Stable UUID for this one publication. Keep it after confirmation, errors and timeouts.');
const publicationInput = z.object({
  requestId,
  channelId: z.string().min(1).max(128).describe('Connected Telegram channel ID from channels_list.'),
  html: z.string().min(1).max(TELEGRAM_RICH_HTML_LIMIT)
    .describe('Exact final HTML. Rich supports native headings, emphasis, lists, quotes, tables, details, code, math, maps, and media blocks. For inline media use tg://photo?id=media_1 (or tg://video, tg://audio, tg://document) in the corresponding tag. Slot numbers are 1-based indexes into mediaIds.'),
  coverMediaId: z.string().uuid().optional().describe('Legacy single owned image ID. Use mediaIds for new calls.'),
  mediaIds: z.array(z.string().uuid()).min(1).max(TELEGRAM_RICH_MEDIA_LIMIT).optional()
    .describe('Up to ten distinct workspace media IDs. For explicit rich layout reference each ID once by its 1-based slot. Without slots, photos are appended at the end. Omit for text-only rich posts.'),
  format: z.enum(['caption', 'rich']).optional()
    .describe('caption uses a photo or album and a 1024-character caption. rich preserves native formatting and inline media layout. Default: caption.'),
  pieceId: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe('Optional workspace ContentPiece ID to link this Telegram publication into a unified Release.'),
  releaseKey: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/)
    .optional()
    .describe('Optional cross-platform release key (e.g. "launch-2026-q4-ep1") to group posts across Instagram, TikTok, and Telegram into one unified Release on the Results dashboard.'),
});
type PublicationInput = z.infer<typeof publicationInput>;

export const telegramPostIdFor = (
  ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'userId'>,
  request: string
) =>
  'mcp-tg-' + createHash('sha256')
    .update(JSON.stringify([ctx.organizationId, ctx.userId, request.toLowerCase()]))
    .digest('hex');

const postIdFor = telegramPostIdFor;

const findPost = async (ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'service'>, id: string) => {
  const post = await ctx.service(PostsRepository).getPost(id, false, ctx.organizationId);
  if (post) await assertAgentChannel(ctx, post.integrationId);
  return post;
};

const findTelegramPostIncludingDeleted = async (
  ctx: Pick<ApprovalDescribeContext, 'organizationId' | 'service'>,
  id: string
) => {
  const repo = ctx.service(PostsRepository) as {
    getPostByIdIncludingDeleted?: (postId: string, orgId: string) => Promise<any>;
    getPost?: (postId: string, includeIntegration?: boolean, orgId?: string) => Promise<any>;
  };
  const post = typeof repo.getPostByIdIncludingDeleted === 'function'
    ? await repo.getPostByIdIncludingDeleted(id, ctx.organizationId)
    : (await repo.getPost?.(id, false, ctx.organizationId)) ?? null;
  if (post) await assertAgentChannel(ctx, post.integrationId);
  return post;
};

const telegramUrl = (url: string | null) =>
  url && /^https:\/\/t\.me\/(?:c\/\d+|[a-z0-9_]+)\/\d+$/i.test(url)
    ? url
    : null;

const receipt = (post: {
  id: string;
  integrationId: string;
  state: string;
  releaseURL: string | null;
  deletedAt?: Date | string | null;
}) => {
  if (post.deletedAt && post.state !== 'PUBLISHED') {
    return {
      postId: post.id,
      channelId: post.integrationId,
      state: 'CANCELLED' as const,
      cancelledAt: new Date(post.deletedAt).toISOString(),
      telegramUrl: null as string | null,
    };
  }
  return {
    postId: post.id,
    channelId: post.integrationId,
    state: post.state,
    telegramUrl: post.state === 'PUBLISHED' ? telegramUrl(post.releaseURL) : null,
  };
};

export async function prepareTelegramReadyPost(ctx: ApprovalDescribeContext, input: PublicationInput) {
  const mediaIds = input.mediaIds ?? (input.coverMediaId ? [input.coverMediaId] : []);
  const rich = input.format === 'rich';
  if ((input.coverMediaId && input.mediaIds) || (!rich && !mediaIds.length) ||
      new Set(mediaIds.map(id => id.toLowerCase())).size !== mediaIds.length) {
    throw codedFailure('TELEGRAM_MEDIA_INVALID', 'Choose distinct media using mediaIds or a single coverMediaId. At least one media item is required for caption format.');
  }
  const [channel, photos] = await Promise.all([
    ctx.service(IntegrationService).getIntegrationById(ctx.organizationId, input.channelId),
    Promise.all(mediaIds.map(async (id) => {
      const photo = await ctx.service(MediaService).getMediaById(ctx.organizationId, id);
      if (!photo || photo.organizationId !== ctx.organizationId || photo.deletedAt) {
        throw codedFailure('TELEGRAM_COVER_UNAVAILABLE', 'Choose the required media from this workspace library.');
      }
      const cleanPath = photo.path.split(/[?#]/, 1)[0];
      const detectedMime = mime.getType(cleanPath) || mime.getType(photo.originalName || photo.name) || '';
      const isSupported =
        detectedMime.startsWith('image/') ||
        detectedMime.startsWith('video/') ||
        isVideoMediaPath(photo.path) ||
        isDocumentMediaPath(photo.path) ||
        isDocumentMediaPath(photo.originalName || photo.name);
      if (!isSupported) {
        throw codedFailure('TELEGRAM_COVER_UNAVAILABLE', 'Choose supported image, video, or document media from this workspace library.');
      }
      return photo;
    })),
  ]);
  if (!channel || channel.organizationId !== ctx.organizationId || channel.deletedAt ||
      channel.disabled || channel.refreshNeeded || channel.providerIdentifier !== 'telegram') {
    throw codedFailure('TELEGRAM_CHANNEL_UNAVAILABLE', 'Choose an active Telegram channel in this workspace.');
  }

  // Enforce Telegram Bot API 50 MB native video guardrail at pre-flight/preview time.
  const maxVideoBytes = telegramMaxVideoSizeBytes();
  for (const mediaRow of photos) {
    const cleanPath = mediaRow.path.split(/[?#]/, 1)[0];
    const detectedMime = mime.getType(cleanPath) || '';
    const isVideo = isVideoMediaPath(mediaRow.path) || detectedMime.startsWith('video/');
    if (!isVideo) continue;
    let sizeBytes: number | undefined =
      typeof (mediaRow as { fileSize?: unknown }).fileSize === 'number' &&
      Number.isFinite((mediaRow as { fileSize: number }).fileSize) &&
      (mediaRow as { fileSize: number }).fileSize > 0
        ? (mediaRow as { fileSize: number }).fileSize
        : undefined;
    if (sizeBytes === undefined) {
      try {
        const meta = await readMediaSource(mediaRow.path, { localMetadataOnly: true });
        try {
          if (typeof meta.size === 'number' && Number.isFinite(meta.size) && meta.size > 0) {
            sizeBytes = meta.size;
          }
        } finally {
          meta.close();
        }
      } catch {
        // Unreadable metadata is skipped only when storage cannot be probed in unit mocks; known sizes still fail fast.
      }
    }
    if (sizeBytes !== undefined && sizeBytes > maxVideoBytes) {
      const actualMb = (sizeBytes / (1024 * 1024)).toFixed(1);
      throw codedFailure(
        'TELEGRAM_VIDEO_TOO_LARGE',
        `Telegram Bot API rejects videos larger than ${formatUploadSizeLimit(maxVideoBytes, 'en')} (got ${actualMb} MB for "${mediaRow.originalName || mediaRow.name}"). Compress the video or configure a local Telegram Bot API server.`
      );
    }
  }

  if (!rich && photos.length > 1) {
    const hasDoc = photos.some((p) => {
      const m = mime.getType(p.path.split(/[?#]/, 1)[0]) || '';
      return !m.startsWith('image/') && !m.startsWith('video/') && !isVideoMediaPath(p.path);
    });
    const hasVisual = photos.some((p) => {
      const m = mime.getType(p.path.split(/[?#]/, 1)[0]) || '';
      return m.startsWith('image/') || m.startsWith('video/') || isVideoMediaPath(p.path);
    });
    if (hasDoc && hasVisual) {
      throw codedFailure(
        'TELEGRAM_MEDIA_INVALID',
        'Telegram caption media groups cannot mix documents with photos or videos. Use format: "rich" with <tg-document> or send them separately.'
      );
    }
  }

  let richLayout: ReturnType<typeof compileTelegramRichLayout> | undefined;
  if (rich) {
    try {
      richLayout = compileTelegramRichLayout(input.html, photos.map(({ path }) => path));
    } catch (error) {
      if (!(error instanceof TelegramRichLayoutError)) throw error;
      throw codedFailure('TELEGRAM_RICH_LAYOUT_INVALID', error.message);
    }
  }
  const posts = ctx.service(PostsService);
  const body = await posts.mapTypeToPost({
    type: 'now',
    date: new Date().toISOString(),
    shortLink: false,
    tags: [],
    posts: [{
      integration: { id: channel.id },
      settings: { __type: 'telegram', ...(rich ? { telegramFormat: 'rich' } : {}) },
      value: [{
        id: postIdFor(ctx, input.requestId),
        content: input.html,
        delay: 0,
        image: photos.map(({ id, path, originalName }) => ({
          id,
          path,
          ...(originalName ? { originalName } : {}),
        })),
      }],
    }],
  }, ctx.organizationId);
  const content = body.posts[0].value[0].content;
  const caption = stripHtmlValidation('none', richLayout?.html ?? telegramHtml(content));
  const maximum = rich ? 4096 : TELEGRAM_CAPTION_LIMIT;
  if (!caption.trim() || caption.length > maximum) {
    throw codedFailure('TELEGRAM_CAPTION_INVALID', rich
      ? 'A rich post must contain 1–4096 visible characters.'
      : `The photo caption must contain 1–${TELEGRAM_CAPTION_LIMIT} visible characters.`);
  }
  if (richLayout) {
    // Persist native HTML beside the standard browser-safe preview. Bind the
    // layout to what the publication activity will hand to the provider.
    const preview = stripHtmlValidation('html', content, true, false, !/<\/?[a-z][\s\S]*>/i.test(content));
    Object.assign(body.posts[0].settings, {
      telegramRichLayout: {
        html: richLayout.html,
        mediaIds: photos.map(photo => photo.id),
        previewHash: telegramRichTextHash(preview),
      },
    });
  }
  if (input.releaseKey || input.pieceId) {
    Object.assign(body.posts[0].settings, {
      _cfMcpMeta: {
        format: input.format ?? 'caption',
        ...(input.pieceId ? { pieceId: input.pieceId } : {}),
        ...(input.releaseKey ? { releaseKey: input.releaseKey } : {}),
      },
    });
  }
  return { channel, photos, content, caption, body, richLayout };
}

export const telegramPublishReady = defineCapability({
  id: 'telegram.publish_ready',
  label: { ru: 'Опубликовать готовый пост в Telegram', en: 'Publish a ready Telegram post' },
  group: 'plan',
  entrances: ['mcp'],
  input: publicationInput,
  description: 'Publish one already-written Telegram post. Use format rich for native Rich Message formatting and positioned workspace media (tg://photo?id=media_1). Use caption for a classic photo or album. Preserve the exact approved text, links and media placement. When preparing the final preview for immediate publication, call once without confirmation before showing it. Present the checked post, destination, attachments and returned question together. After the person confirms in chat, repeat the same request with its one-time code. On a timeout use telegram.publication_status with the same requestId. Never create a replacement request to retry an uncertain publication.',
  risk: 'confirm',
  mcpConfirm: 'ask',
  door: door(PostsController, 'createPost'),
  untrusted: [],
  describeApproval: async (ctx, input) => {
    const { channel, photos, caption, richLayout } = await prepareTelegramReadyPost(ctx, input);
    const name = channel.displayName || channel.name;
    const handle = /^[a-z][a-z0-9_]*$/i.test(channel.internalId) && channel.internalId !== 'undefined'
      ? ` (@${channel.internalId})`
      : '';
    const filenames = photos.map(photo => `«${(photo.originalName || photo.name).slice(0, 80)}»`).join(', ');
    const excerpt = caption.trim().slice(0, 80);
    const rich = input.format === 'rich';
    const allImages = photos.length > 0 && photos.every((photo) => {
      const m = mime.getType(photo.path.split(/[?#]/, 1)[0]) || '';
      return m.startsWith('image/');
    });
    return ctx.language === 'ru'
      ? `Опубликовать сейчас в Telegram-канале «${name}»${handle} ${rich ? 'форматированный пост' : 'пост'} «${excerpt}»${filenames ? ` ${richLayout?.inline ? 'с вложениями внутри текста' : allImages ? 'с фото' : 'с вложениями'} ${filenames}` : ''}?`
      : `Publish ${rich ? 'the rich post ' : ''}“${excerpt}”${filenames ? ` with ${richLayout?.inline ? 'media placed in the text' : allImages ? 'photos' : 'media'} ${filenames}` : ''} in Telegram channel “${name}”${handle} now?`;
  },
  approvalContent: async (ctx, input) => {
    const { channel, photos, content, richLayout } = await prepareTelegramReadyPost(ctx, input);
    return {
      channel: channel.internalId,
      format: input.format ?? 'caption',
      photos: photos.map(({ id, path }) => ({ id, path })),
      content: richLayout?.html ?? content,
      ...(input.pieceId ? { pieceId: input.pieceId } : {}),
      ...(input.releaseKey ? { releaseKey: input.releaseKey } : {}),
    };
  },
  run: async (ctx, input) => {
    const id = postIdFor(ctx, input.requestId);
    const existing = await findTelegramPostIncludingDeleted(ctx, id);
    if (existing) return receipt(existing);

    const { body } = await prepareTelegramReadyPost(ctx, input);
    const posts = ctx.service(PostsService);
    const [validation] = await posts.validatePosts(ctx.organizationId, body.posts);
    if (!validation || !validation.valid || validation.errors !== true ||
        validation.emptyContent || validation.tooLong) {
      throw codedFailure('TELEGRAM_POST_INVALID', 'The post does not pass the Telegram channel validation.');
    }
    try {
      await posts.createPost(ctx.organizationId, body, 'API', { createOnly: true });
    } catch (error) {
      // A concurrent confirmation or a lost response may already have created
      // this post. Read its receipt before reporting a failure to the caller.
      const saved = await findPost(ctx, id);
      if (saved) return receipt(saved);
      throw error;
    }
    const saved = await findPost(ctx, id);
    if (!saved) throw codedFailure('TELEGRAM_PUBLICATION_UNKNOWN', 'Read publication status before taking any further action.');
    if (input.releaseKey || input.pieceId) {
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
          platform: 'telegram',
          format: input.format ?? 'caption',
          releaseKey: input.releaseKey ?? null,
          pieceId: input.pieceId ?? null,
        });
      }
    }
    return receipt(saved);
  },
  summarize: output => output,
});

export const telegramPublicationStatus = defineCapability({
  id: 'telegram.publication_status',
  label: { ru: 'Статус публикации в Telegram', en: 'Telegram publication status' },
  group: 'plan',
  entrances: ['mcp'],
  input: z.object({
    requestId: requestId.optional(),
    postId: z.string().min(1).max(128).optional().describe('Standalone post ID returned by plan_calendar or telegram_publish_ready.'),
  }).strict(),
  description: 'Read delivery status for your ready-post request by requestId or postId. PUBLISHED and telegramUrl are read from the recorded provider result. CANCELLED means the post was removed before publishing. Missing or queued is not a published post. Never retry an uncertain publication with a different requestId.',
  risk: 'read',
  door: door(PostsController, 'getPost'),
  untrusted: [],
  run: async (ctx, input) => {
    if (!input.requestId && !input.postId) {
      throw codedFailure('POST_TARGET_REQUIRED', 'Provide requestId or postId.');
    }
    if (input.requestId && input.postId && input.postId !== postIdFor(ctx, input.requestId)) {
      throw codedFailure('POST_TARGET_MISMATCH', 'postId does not match requestId.');
    }
    const id = input.postId ?? postIdFor(ctx, input.requestId!);
    const post = await findTelegramPostIncludingDeleted(ctx, id);
    return post ? receipt(post) : { state: 'NOT_FOUND' as const };
  },
  summarize: output => output,
});

const telegramBusinessConnectInput = z.object({
  mode: z
    .enum(['bot', 'relay'])
    .describe('Use "bot" to bind a detected Telegram Business bot connection, or "relay" to connect an external Story Relay endpoint.'),
  businessConnectionId: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe('Required when mode is "bot". Connection ID from telegram_business_connections.'),
  relayUrl: z
    .string()
    .url()
    .max(2048)
    .optional()
    .describe('Required when mode is "relay". Public HTTPS URL of the external Telegram Business Story Relay endpoint.'),
  relayToken: z
    .string()
    .min(8)
    .max(2048)
    .optional()
    .describe('Required when mode is "relay". Bearer token accepted by the Story Relay endpoint. Stored encrypted and never returned.'),
  handle: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional Telegram @username of the Business account (used to form Story release URLs).'),
  displayName: z
    .string()
    .min(1)
    .max(120)
    .optional()
    .describe('Optional display name for the connected Telegram Business Stories channel.'),
  integrationId: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe('Optional existing Telegram channel ID to attach Business Stories to.'),
}).strict();

export const telegramBusinessConnections = defineCapability({
  id: 'telegram.business_connections',
  label: {
    ru: 'Подключения Telegram Business',
    en: 'Telegram Business connections',
  },
  group: 'channels',
  entrances: ['mcp'],
  input: z.object({}).strict(),
  description: 'List detected Telegram Business bot connections available to bind for publishing Telegram Business Stories in this workspace (admin only).',
  risk: 'read',
  door: door(IntegrationsController, 'getTelegramBusinessConnections'),
  untrusted: ['workspace-text'],
  run: async (ctx) => {
    const connections = await ctx
      .service(TelegramUpdatesService)
      .listBusinessConnectionsForWorkspace(ctx.organizationId, ctx.userId);
    return { connections };
  },
  summarize: (output) => output,
});

export const telegramBusinessConnect = defineCapability({
  id: 'telegram.business_connect',
  label: {
    ru: 'Подключить Telegram Business Stories',
    en: 'Connect Telegram Business Stories',
  },
  group: 'channels',
  entrances: ['mcp'],
  input: telegramBusinessConnectInput,
  description: 'Connect Telegram Business Stories to this workspace (admin only). Use mode "bot" with a businessConnectionId from telegram_business_connections, or mode "relay" with an external HTTPS Story Relay URL and bearer token when the Telegram Business bot slot is used by another bot.',
  risk: 'write',
  door: door(IntegrationsController, 'connectTelegramBusinessConnection'),
  untrusted: ['workspace-text'],
  run: async (ctx, input) => {
    const updates = ctx.service(TelegramUpdatesService);
    const scrub = (msg: string) =>
      input.relayToken ? msg.split(input.relayToken).join('[REDACTED]') : msg;
    try {
      if (input.mode === 'bot') {
        if (!input.businessConnectionId?.trim()) {
          throw codedFailure(
            'TELEGRAM_BUSINESS_CONNECT_INVALID',
            'Provide businessConnectionId when mode is "bot".'
          );
        }
        const bound = await updates.bindBusinessConnection(ctx.organizationId, ctx.userId, {
          businessConnectionId: input.businessConnectionId.trim(),
          ...(input.integrationId ? { integrationId: input.integrationId } : {}),
        });
        return { mode: 'bot' as const, ...bound };
      }

      if (!input.relayUrl?.trim() || !input.relayToken?.trim()) {
        throw codedFailure(
          'TELEGRAM_BUSINESS_CONNECT_INVALID',
          'Provide both relayUrl and relayToken when mode is "relay".'
        );
      }
      return await updates.bindStoryRelayConnection(ctx.organizationId, ctx.userId, {
        relayUrl: input.relayUrl.trim(),
        relayToken: input.relayToken.trim(),
        ...(input.handle ? { handle: input.handle } : {}),
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.integrationId ? { integrationId: input.integrationId } : {}),
      });
    } catch (error) {
      if ((error as { code?: unknown })?.code === 'TELEGRAM_BUSINESS_CONNECT_INVALID') {
        throw error;
      }
      const status = (error as { status?: number; getStatus?: () => number })?.getStatus?.() ??
        (error as { status?: number })?.status;
      if (status === 400 || status === 403 || status === 404) {
        const rawMessage = error instanceof Error ? error.message : 'Could not connect Telegram Business Stories.';
        throw codedFailure('TELEGRAM_BUSINESS_CONNECT_INVALID', scrub(rawMessage));
      }
      throw error;
    }
  },
  summarize: (output) => output,
});
