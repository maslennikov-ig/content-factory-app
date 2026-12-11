import { openMediaUploadStreams } from './media-upload-sources';
import { providerErrorDiagnostic } from './provider-error-diagnostic';
import {
  AnalyticsData,
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@contentfactory/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeId } from '@contentfactory/nestjs-libraries/services/make.is';
import { redactSensitive } from '@contentfactory/nestjs-libraries/services/redact.sensitive';
import dayjs from 'dayjs';
import { BadBody, RefreshToken, SocialAbstract } from '@contentfactory/nestjs-libraries/integrations/social.abstract';
//@ts-ignore
import mime from 'mime';
import TelegramBot from 'node-telegram-bot-api';
import { Integration } from '@prisma/client';
import type { Readable } from 'node:stream';
import { TELEGRAM_CAPTION_LIMIT, telegramHtml } from './telegram-formatting';
import {
  compileTelegramRichLayout,
  type StoredTelegramRichLayout,
  telegramRichTextHash,
} from './telegram-rich-layout';
import {
  decryptTelegramStoryRelayToken,
  extractTelegramBusinessMeta,
  getTelegramStoryRelayDispatcher,
  probeTelegramVideoMetadataAndThumbnail,
  type TelegramStorySettingsInput,
  validateTelegramStoryInput,
  validateTelegramStoryRelayUrl,
} from './telegram-story-validation';

const TELEGRAM_STORY_RELAY_MAX_BUFFER_BYTES = 30 * 1024 * 1024;

function scrubRelaySecret(message: string, secret?: string | null): string {
  let cleaned = message;
  if (secret && secret.length >= 4) {
    cleaned = cleaned.split(secret).join('[REDACTED]');
  }
  const redacted = redactSensitive(cleaned);
  return typeof redacted === 'string' ? redacted : cleaned;
}

async function readStreamToBoundedBuffer(
  stream: Readable,
  maxBytes: number
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error('Telegram Story media exceeds 30 MB limit.');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

export { telegramHtml } from './telegram-formatting';

const customTelegramApiUrl =
  process.env.TELEGRAM_API_BASE_URL?.trim() ||
  process.env.TELEGRAM_LOCAL_BOT_API_URL?.trim() ||
  '';
const telegramBot = customTelegramApiUrl
  ? new TelegramBot(process.env.TELEGRAM_TOKEN!, { baseApiUrl: customTelegramApiUrl })
  : new TelegramBot(process.env.TELEGRAM_TOKEN!);

type RichPhotoPart = {
  value: Readable | Buffer;
  options: { filename?: string; contentType: string };
};
type RichRequest = { form: Record<string, string> } | {
  formData: Record<string, string | RichPhotoPart>;
};

export const telegramReleaseUrl = (
  internalId: string,
  accessToken: string,
  messageId: number
) => {
  const channelPath =
    internalId === 'undefined' || /^-100\d+$/.test(internalId)
      ? `c/${accessToken.replace(/^-100/, '')}`
      : internalId;
  return `https://t.me/${channelPath}/${messageId}`;
};

export class TelegramProvider extends SocialAbstract implements SocialProvider {
  override maxConcurrentJob = 3; // Telegram has moderate bot API limits
  identifier = 'telegram';
  name = 'Telegram';
  isBetweenSteps = false;
  isWeb3 = true;
  scopes = [] as string[];
  editor = 'html' as const;
  maxLength() {
    return 4096;
  }
  /**
   * A single attachment carries the text as a caption, and Telegram caps a
   * caption at a quarter of a message. Callers that know a picture is coming
   * ask for this instead of guessing from `maxLength`.
   */
  maxCaptionLength() {
    return TELEGRAM_CAPTION_LIMIT;
  }

  async refreshToken(refresh_token: string): Promise<AuthTokenDetails> {
    return {
      refreshToken: '',
      expiresIn: 0,
      accessToken: '',
      id: '',
      name: '',
      picture: '',
      username: '',
    };
  }

  async generateAuthUrl() {
    const state = makeId(17);
    return {
      url: state,
      codeVerifier: makeId(10),
      state,
    };
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const chat = await telegramBot.getChat(params.code);

    if (!chat?.id) {
      return 'No chat found';
    }

    const photo = !chat?.photo?.big_file_id
      ? ''
      : await telegramBot.getFileLink(chat.photo.big_file_id);

    // Modified id to work with chat.username (public groups/channels) or chat.id (private groups/channels) when chat.username is not available
    return {
      id: String(chat.username ? chat.username : chat.id),
      name: chat.title!,
      accessToken: String(chat.id),
      refreshToken: '',
      expiresIn: dayjs().add(200, 'year').unix() - dayjs().unix(),
      picture: photo || '',
      username: chat.username!,
    };
  }

  /**
   * Subscriber count for the connected channel.
   *
   * This is everything the Bot API offers about an audience, and it offers
   * only the current value — there is no history endpoint, so the series is a
   * single point until we start storing our own snapshots. Per-post numbers
   * (views, forwards) are not in the Bot API at all; they live in MTProto,
   * which needs a real user session rather than a bot, so they are out of
   * scope by design. Reaction counts are officially available, but only as
   * `message_reaction_count` updates, which requires a persistent update
   * consumer this instance does not run yet.
   */
  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    try {
      const [{ value: total }] = await this.analyticsSnapshot(id, accessToken);

      return [
        {
          label: 'Subscribers',
          percentageChange: null,
          data: [{ total: String(total), date: dayjs().format('YYYY-MM-DD') }],
        },
      ];
    } catch (err) {
      // A channel the bot was removed from should read as "no data", not as a
      // broken analytics page for every other channel in the list.
      // The thrown error holds the request URL, and the request URL holds the
      // bot token.
      console.error('Telegram analytics failed:', redactSensitive(err));
      return [];
    }
  }

  async analyticsSnapshot(_id: string, accessToken: string) {
    const total = await telegramBot.getChatMemberCount(accessToken);
    return [{ metric: 'Subscribers', value: total }];
  }

  private processMedia(mediaFiles: PostDetails['media'], sources: Awaited<ReturnType<typeof openMediaUploadStreams>>['sources']) {
    return (mediaFiles || []).map((media, index) => {
      const mediaUrl = media.path;
      const cleanPath = mediaUrl.split(/[?#]/, 1)[0];
      const rawName = media.originalName || media.name || cleanPath.split('/').pop() || 'media';
      let filename = rawName.replace(/[\r\n\0/\\]/g, '_').trim() || 'media';
      //get mime type to pass contentType to telegram api.
      //some photos and videos might not pass telegram api restrictions, so they are sent as documents instead of returning errors
      const mimeType = mime.getType(cleanPath) || mime.getType(filename); // Detect MIME type
      let mediaType: 'photo' | 'video' | 'voice' | 'audio' | 'document';
      let contentType = mimeType || 'application/octet-stream';

      if (mimeType?.startsWith('image/')) {
        mediaType = 'photo';
      } else if (mimeType?.startsWith('video/')) {
        mediaType = 'video';
      } else if (/\.(?:ogg|oga|opus)$/i.test(cleanPath) || mimeType === 'audio/ogg' || mimeType === 'audio/opus') {
        mediaType = 'voice';
        contentType = 'audio/ogg';
        if (/\.opus$/i.test(filename)) {
          filename = filename.replace(/\.opus$/i, '.ogg');
        }
      } else if (/\.(?:mp3|m4a|wav|aac)$/i.test(cleanPath) || mimeType?.startsWith('audio/')) {
        mediaType = 'audio';
      } else {
        mediaType = 'document';
      }

      return {
        type: mediaType,
        path: mediaUrl,
        media: sources[index].stream,
        fileOptions: {
          filename,
          contentType,
        },
      };
    });
  }

  override handleErrors(body: string, status = 0) {
    return providerErrorDiagnostic('telegram', body, status);
  }

  private async sendMessage(
    accessToken: string,
    message: PostDetails,
    replyToMessageId?: number,
    integration?: Integration
  ): Promise<number> {
    try {
      const id = await this.sendMessageRequest(accessToken, message, replyToMessageId, integration);
      if (!Number.isInteger(id) || Number(id) <= 0) throw new Error('Missing receipt');
      return id!;
    } catch (error) {
      const diagnostic = providerErrorDiagnostic('telegram', error);
      // SDK error objects include the bot URL and message text. Never serialize them.
      if (diagnostic.type === 'refresh-token') throw new RefreshToken(this.identifier, '{}', '{}', diagnostic.value);
      // A media group may have partially succeeded. Do not replay the whole post.
      throw new BadBody(this.identifier, '{}', '{}', diagnostic.value);
    }
  }

  private async sendMessageRequest(
    accessToken: string,
    message: PostDetails,
    replyToMessageId?: number,
    integration?: Integration
  ): Promise<number | null> {
    let messageId: number | null = null;
    const mediaFiles = message.media || [];
    const text = telegramHtml(message.message || '');

    const layout = message.settings?.telegramFormat === 'rich'
      ? this.checkedRichLayout(message, message.settings.telegramRichLayout)
      : undefined;
    const opened = await openMediaUploadStreams(mediaFiles.map(media => media.path));
    try {
    const processedMedia = this.processMedia(mediaFiles, opened.sources);

    if (message.settings?.telegramFormat === 'story') {
      const result = await this.sendStory(accessToken, message, processedMedia, integration);
      return Number(result.storyId);
    }

    if (message.settings?.telegramFormat === 'rich') {
      return await this.sendRichMessage(accessToken, message.message, processedMedia, replyToMessageId, layout);
    }

    // if there's no media, bot sends a text message only
    if (processedMedia.length === 0) {
      const structured = /<(?:h[1-6]|ol|ul)\b/iu.test(message.message || '');
      const response = structured
        ? { message_id: await this.sendRichMessage(accessToken, message.message, [], replyToMessageId) }
        : await telegramBot.sendMessage(accessToken, text, {
            parse_mode: 'HTML',
            ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}),
          });
      messageId = response.message_id;
    }
    // if there's only one media, bot sends the media with the text message as caption
    else if (processedMedia.length === 1) {
      const media = processedMedia[0];
      const options = {
        caption: text,
        parse_mode: 'HTML' as const,
        ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}),
      };
      let response: { message_id: number };
      if (media.type === 'video') {
        const videoMeta = await probeTelegramVideoMetadataAndThumbnail(media.path).catch(() => ({} as {
          width?: number;
          height?: number;
          duration?: number;
          thumbnail?: Buffer;
        }));
        const rawRequest = telegramBot as unknown as {
          _request?: (method: 'sendVideo', options: RichRequest) => Promise<{ message_id: number }>;
        };
        if (videoMeta.thumbnail && typeof rawRequest._request === 'function') {
          const formData: Record<string, string | RichPhotoPart> = {
            chat_id: accessToken,
            ...(text ? { caption: text, parse_mode: 'HTML' } : {}),
            supports_streaming: 'true',
            ...(videoMeta.width ? { width: String(videoMeta.width) } : {}),
            ...(videoMeta.height ? { height: String(videoMeta.height) } : {}),
            ...(videoMeta.duration ? { duration: String(videoMeta.duration) } : {}),
            ...(replyToMessageId ? { reply_to_message_id: String(replyToMessageId) } : {}),
            thumbnail: 'attach://thumb_0',
            video: { value: media.media, options: media.fileOptions },
            thumb_0: {
              value: videoMeta.thumbnail,
              options: { filename: 'thumb_0.jpg', contentType: 'image/jpeg' },
            },
          };
          response = await rawRequest._request('sendVideo', { formData });
        } else {
          const videoOptions: TelegramBot.SendVideoOptions & {
            supports_streaming?: boolean;
          } = {
            ...options,
            supports_streaming: true,
            ...(videoMeta.width ? { width: videoMeta.width } : {}),
            ...(videoMeta.height ? { height: videoMeta.height } : {}),
            ...(videoMeta.duration ? { duration: videoMeta.duration } : {}),
          };
          response = await telegramBot.sendVideo(
            accessToken,
            media.media,
            videoOptions,
            media.fileOptions
          );
        }
      } else {
        response =
          media.type === 'photo'
            ? await telegramBot.sendPhoto(
                accessToken,
                media.media,
                options,
                media.fileOptions
              )
            : media.type === 'voice'
            ? await telegramBot.sendVoice(
                accessToken,
                media.media,
                options,
                media.fileOptions
              )
            : media.type === 'audio'
            ? await telegramBot.sendAudio(
                accessToken,
                media.media,
                options,
                media.fileOptions
              )
            : await telegramBot.sendDocument(
                accessToken,
                media.media,
                options,
                media.fileOptions
              );
      }
      messageId = response.message_id;
    }
    // if there are multiple media, bot sends them as a media group - max 10 media per group - with the text as a caption (if there are more than 1 group, the caption will only be sent with the first group)
    else {
      const mediaGroups = this.chunkMedia(processedMedia, 10);
      const rawRequest = telegramBot as unknown as {
        _request?: (method: 'sendMediaGroup', options: RichRequest) => Promise<Array<{ message_id: number }>>;
      };
      for (let i = 0; i < mediaGroups.length; i++) {
        const chunk = mediaGroups[i];
        const videoMetas = await Promise.all(
          chunk.map((m) =>
            m.type === 'video'
              ? probeTelegramVideoMetadataAndThumbnail(m.path).catch(() => ({} as {
                  width?: number;
                  height?: number;
                  duration?: number;
                  thumbnail?: Buffer;
                }))
              : Promise.resolve(undefined)
          )
        );
        const hasExtractedThumb = videoMetas.some((meta) => Boolean(meta?.thumbnail));
        let response: Array<{ message_id: number }>;
        if (hasExtractedThumb && typeof rawRequest._request === 'function') {
          const formData: Record<string, string | RichPhotoPart> = {
            chat_id: accessToken,
            ...(replyToMessageId && i === 0
              ? { reply_to_message_id: String(replyToMessageId) }
              : {}),
          };
          const inputMedia = chunk.map((m, index) => {
            const attachKey = `media_${index}`;
            formData[attachKey] = { value: m.media, options: m.fileOptions };
            const videoMeta = videoMetas[index];
            let thumbnailRef: string | undefined;
            if (m.type === 'video' && videoMeta?.thumbnail) {
              const thumbKey = `thumb_${index}`;
              formData[thumbKey] = {
                value: videoMeta.thumbnail,
                options: { filename: `${thumbKey}.jpg`, contentType: 'image/jpeg' },
              };
              thumbnailRef = `attach://${thumbKey}`;
            }
            return {
              type: m.type === 'document' ? 'document' : m.type,
              media: `attach://${attachKey}`,
              ...(i === 0 && index === 0 ? { caption: text, parse_mode: 'HTML' } : {}),
              ...(m.type === 'video'
                ? {
                    supports_streaming: true,
                    ...(videoMeta?.width ? { width: videoMeta.width } : {}),
                    ...(videoMeta?.height ? { height: videoMeta.height } : {}),
                    ...(videoMeta?.duration ? { duration: videoMeta.duration } : {}),
                    ...(thumbnailRef ? { thumbnail: thumbnailRef } : {}),
                  }
                : {}),
            };
          });
          formData.media = JSON.stringify(inputMedia);
          response = await rawRequest._request('sendMediaGroup', { formData });
        } else {
          const mediaGroup = chunk.map((m, index) => {
            const videoMeta = videoMetas[index];
            return {
              type: m.type === 'document' ? 'document' : m.type, // Documents are not allowed in media groups
              media: m.media,
              fileOptions: m.fileOptions,
              caption: i === 0 && index === 0 ? text : undefined,
              parse_mode: 'HTML',
              ...(m.type === 'video'
                ? {
                    supports_streaming: true,
                    ...(videoMeta?.width ? { width: videoMeta.width } : {}),
                    ...(videoMeta?.height ? { height: videoMeta.height } : {}),
                    ...(videoMeta?.duration ? { duration: videoMeta.duration } : {}),
                  }
                : {}),
            };
          });

          response = await telegramBot.sendMediaGroup(
            accessToken,
            mediaGroup as any[],
            {
              ...(replyToMessageId && i === 0
                ? { reply_to_message_id: replyToMessageId }
                : {}),
            }
          );
        }
        if (i === 0) {
          messageId = response[0].message_id;
        }
      }
    }

    return messageId;
    } finally { opened.close(); }
  }

  private checkedRichLayout(message: PostDetails, settings: StoredTelegramRichLayout | undefined) {
    if (settings === undefined) return;
    const media = message.media ?? [];
    if (!settings || typeof settings.html !== 'string' ||
        settings.previewHash !== telegramRichTextHash(message.message || '') ||
        !Array.isArray(settings.mediaIds) || settings.mediaIds.length !== media.length ||
        media.some((file, index) => !('id' in file) || file.id !== settings.mediaIds[index])) {
      throw new Error('Telegram rich layout no longer matches the approved post or its attachments.');
    }
    return compileTelegramRichLayout(settings.html, media.map(file => file.path));
  }

  private async sendRichMessage(
    chatId: string,
    html: string,
    photos: ReturnType<TelegramProvider['processMedia']>,
    replyToMessageId?: number,
    layout?: ReturnType<typeof compileTelegramRichLayout>,
  ): Promise<number> {
    if (!layout && (photos.length > 10 || photos.some(photo => photo.type !== 'photo'))) {
      throw new Error('A Telegram rich post supports up to ten photos.');
    }

    // The provider generates every reference from the owned media list.
    const baseMedia = layout?.media ?? photos.map((_, index) => {
      const id = `photo_${index}`;
      return { id, media: { type: 'photo' as const, media: `attach://${id}` } };
    });
    const thumbParts: Record<string, RichPhotoPart> = {};
    const media = await Promise.all(
      baseMedia.map(async (entry, index) => {
        if (entry.media.type !== 'video') {
          return { id: entry.id, media: { ...entry.media } };
        }
        const photo = photos[index];
        const videoMeta = photo?.path
          ? await probeTelegramVideoMetadataAndThumbnail(photo.path).catch(() => ({} as {
              width?: number;
              height?: number;
              duration?: number;
              thumbnail?: Buffer;
            }))
          : {};
        let thumbnailRef: string | undefined = entry.media.thumbnail;
        if (!thumbnailRef && videoMeta.thumbnail) {
          const thumbKey = `thumb_${index}`;
          thumbParts[thumbKey] = {
            value: videoMeta.thumbnail,
            options: { filename: `${thumbKey}.jpg`, contentType: 'image/jpeg' },
          };
          thumbnailRef = `attach://${thumbKey}`;
        }
        return {
          id: entry.id,
          media: {
            ...entry.media,
            supports_streaming: true,
            ...(videoMeta.width ? { width: videoMeta.width } : {}),
            ...(videoMeta.height ? { height: videoMeta.height } : {}),
            ...(videoMeta.duration ? { duration: videoMeta.duration } : {}),
            ...(thumbnailRef ? { thumbnail: thumbnailRef } : {}),
          },
        };
      })
    );
    const images = media.map(({ id }) => `<img src="tg://photo?id=${id}"/>`).join('');
    const photoBlock = images && (media.length > 1 ? `<tg-collage>${images}</tg-collage>` : images);
    const fields = {
      chat_id: chatId,
      rich_message: JSON.stringify({
        html: layout?.html ?? (telegramHtml(html, true) + photoBlock),
        ...(media.length ? { media } : {}),
      }),
      ...(replyToMessageId ? { reply_parameters: JSON.stringify({ message_id: replyToMessageId }) } : {}),
    };
    const formData: Record<string, string | RichPhotoPart> = { ...fields };
    media.forEach(({ id }, index) => {
      const photo = photos[index];
      formData[id] = { value: photo.media, options: photo.fileOptions };
    });
    Object.assign(formData, thumbParts);
    const request = telegramBot as unknown as {
      _request(method: 'sendRichMessage', options: RichRequest): Promise<{ message_id: number }>;
    };
    const response = await request._request('sendRichMessage', media.length ? { formData } : { form: fields });
    return response.message_id;
  }

  private async sendStory(
    accessToken: string,
    message: PostDetails,
    processedMedia: ReturnType<TelegramProvider['processMedia']>,
    integration?: Integration
  ): Promise<{ storyId: string; releaseURL?: string }> {
    const meta = extractTelegramBusinessMeta({
      token: accessToken,
      additionalSettings: integration?.additionalSettings,
    });
    if (!meta.businessConnectionId && !meta.storyRelayUrl) {
      throw new Error('Telegram Business connection or Story Relay is missing for Story publishing.');
    }
    if (!meta.isEnabled || !meta.canManageStories) {
      throw new Error('Telegram Business Story permission (can_manage_stories) is missing or disabled.');
    }
    if (processedMedia.length !== 1) {
      throw new Error('Telegram Story requires exactly one photo or video.');
    }
    const mediaItem = processedMedia[0];
    if (mediaItem.type !== 'photo' && mediaItem.type !== 'video') {
      throw new Error('Telegram Story supports only photo or MP4 video media.');
    }

    const storySettings = (message.settings?.telegramStory ?? {}) as TelegramStorySettingsInput;
    const validated = validateTelegramStoryInput({
      captionHtml: message.message || '',
      storySettings,
    });
    const captionHtml = telegramHtml(message.message || '').trim();

    if (meta.storyRelayUrl) {
      if (!meta.storyRelayTokenEnc) {
        throw new Error('Telegram Story Relay token is missing.');
      }
      const relayUrl = validateTelegramStoryRelayUrl(meta.storyRelayUrl);
      const relayToken = decryptTelegramStoryRelayToken(meta.storyRelayTokenEnc);
      try {
        const mediaBuffer = await readStreamToBoundedBuffer(
          mediaItem.media,
          TELEGRAM_STORY_RELAY_MAX_BUFFER_BYTES
        );
        const form = new FormData();
        form.append(
          'media',
          new Blob([mediaBuffer], { type: mediaItem.fileOptions.contentType }),
          mediaItem.fileOptions.filename
        );
        form.append('mediaType', mediaItem.type);
        if (captionHtml) {
          form.append('caption', captionHtml);
        }
        form.append('activePeriod', String(validated.activePeriod));
        form.append('postToChatPage', String(validated.postToChatPage));
        if (mediaItem.type === 'video') {
          if (
            typeof storySettings.durationSeconds === 'number' &&
            Number.isFinite(storySettings.durationSeconds) &&
            storySettings.durationSeconds > 0
          ) {
            form.append('duration', String(storySettings.durationSeconds));
          }
          if (
            typeof storySettings.coverFrameTimestamp === 'number' &&
            Number.isFinite(storySettings.coverFrameTimestamp)
          ) {
            form.append('coverFrameTimestamp', String(storySettings.coverFrameTimestamp));
          }
          if (storySettings.isAnimation) {
            form.append('isAnimation', 'true');
          }
        }
        if (validated.areas) {
          form.append('areas', JSON.stringify(validated.areas));
        }
        const dispatcher = getTelegramStoryRelayDispatcher(relayUrl);
        const response = await fetch(relayUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${relayToken}`,
            Accept: 'application/json',
          },
          body: form,
          redirect: 'error',
          signal: AbortSignal.timeout(120_000),
          ...(dispatcher ? { dispatcher } : {}),
        } as RequestInit);
        const bodyText = await response.text().catch(() => '');
        let parsed: { ok?: boolean; storyId?: string | number; releaseURL?: string; error?: string } | null = null;
        try {
          parsed = bodyText ? JSON.parse(bodyText) : null;
        } catch {
          parsed = null;
        }
        if (!response.ok || !parsed?.ok || parsed.storyId === undefined || parsed.storyId === null || String(parsed.storyId).trim() === '') {
          const detail = scrubRelaySecret(
            parsed?.error || `HTTP ${response.status}`,
            relayToken
          );
          throw new Error(`Telegram Story Relay failed: ${detail}`);
        }
        return {
          storyId: String(parsed.storyId),
          ...(typeof parsed.releaseURL === 'string' && parsed.releaseURL.trim()
            ? { releaseURL: parsed.releaseURL.trim() }
            : {}),
        };
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        throw new Error(scrubRelaySecret(messageText, relayToken));
      }
    }

    const content =
      mediaItem.type === 'photo'
        ? {
            type: 'photo' as const,
            photo: 'attach://story_media',
          }
        : {
            type: 'video' as const,
            video: 'attach://story_media',
            ...(typeof storySettings.durationSeconds === 'number' &&
            Number.isFinite(storySettings.durationSeconds) &&
            storySettings.durationSeconds > 0
              ? { duration: storySettings.durationSeconds }
              : {}),
            ...(typeof storySettings.coverFrameTimestamp === 'number' &&
            Number.isFinite(storySettings.coverFrameTimestamp)
              ? { cover_frame_timestamp: storySettings.coverFrameTimestamp }
              : {}),
            ...(storySettings.isAnimation ? { is_animation: true } : {}),
          };

    const formData: Record<string, string | RichPhotoPart> = {
      business_connection_id: meta.businessConnectionId!,
      content: JSON.stringify(content),
      active_period: String(validated.activePeriod),
      post_to_chat_page: String(validated.postToChatPage),
      ...(captionHtml
        ? {
            caption: captionHtml,
            parse_mode: 'HTML',
          }
        : {}),
      ...(validated.areas ? { areas: JSON.stringify(validated.areas) } : {}),
      story_media: {
        value: mediaItem.media,
        options: mediaItem.fileOptions,
      },
    };

    const request = telegramBot as unknown as {
      _request(
        method: 'postStory',
        options: RichRequest
      ): Promise<{ id: number; chat?: { id?: number | string; username?: string } }>;
    };
    const response = await request._request('postStory', { formData });
    return { storyId: String(response.id) };
  }

  private async sendStoryPost(
    accessToken: string,
    message: PostDetails,
    integration?: Integration
  ): Promise<{ storyId: string; releaseURL?: string }> {
    const mediaFiles = message.media || [];
    const opened = await openMediaUploadStreams(mediaFiles.map((media) => media.path));
    try {
      const processedMedia = this.processMedia(mediaFiles, opened.sources);
      return await this.sendStory(accessToken, message, processedMedia, integration);
    } catch (error) {
      const diagnostic = providerErrorDiagnostic('telegram', error);
      if (diagnostic.type === 'refresh-token') {
        throw new RefreshToken(this.identifier, '{}', '{}', diagnostic.value);
      }
      throw new BadBody(this.identifier, '{}', '{}', diagnostic.value);
    } finally {
      opened.close();
    }
  }

  async deleteStory(
    businessConnectionId: string,
    storyId: number | string,
    integration?: { token?: string | null; additionalSettings?: string | null }
  ): Promise<boolean> {
    const meta = integration ? extractTelegramBusinessMeta(integration) : null;
    if (meta?.storyRelayUrl && meta?.storyRelayTokenEnc) {
      const relayUrl = validateTelegramStoryRelayUrl(meta.storyRelayUrl);
      const relayToken = decryptTelegramStoryRelayToken(meta.storyRelayTokenEnc);
      try {
        const target = new URL(relayUrl);
        target.searchParams.set('storyId', String(storyId));
        const dispatcher = getTelegramStoryRelayDispatcher(relayUrl);
        const response = await fetch(target.toString(), {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${relayToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ storyId: String(storyId) }),
          redirect: 'error',
          signal: AbortSignal.timeout(30_000),
          ...(dispatcher ? { dispatcher } : {}),
        } as RequestInit);
        if (!response.ok) {
          throw new Error(`Telegram Story Relay delete failed: HTTP ${response.status}`);
        }
        return true;
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        throw new Error(scrubRelaySecret(messageText, relayToken));
      }
    }

    const request = telegramBot as unknown as {
      _request(
        method: 'deleteStory',
        options: { form: Record<string, string> }
      ): Promise<boolean>;
    };
    return request._request('deleteStory', {
      form: {
        business_connection_id: businessConnectionId,
        story_id: String(storyId),
      },
    });
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails[],
    integration?: Integration
  ): Promise<PostResponse[]> {
    const [firstPost] = postDetails;

    if (firstPost.settings?.telegramFormat === 'story') {
      const storyResult = await this.sendStoryPost(accessToken, firstPost, integration);
      if (!storyResult.storyId) {
        return [];
      }
      const cleanHandle = /^[a-z][a-z0-9_]{3,31}$/i.test(id)
        ? id
        : typeof integration?.profile === 'string' &&
            /^[a-z][a-z0-9_]{3,31}$/i.test(integration.profile)
          ? integration.profile
          : '';
      return [
        {
          id: firstPost.id,
          postId: String(storyResult.storyId),
          releaseURL:
            storyResult.releaseURL ||
            (cleanHandle ? `https://t.me/${cleanHandle}/s/${storyResult.storyId}` : ''),
          status: 'completed',
        },
      ];
    }

    const messageId = await this.sendMessage(accessToken, firstPost, undefined, integration);

    // for private groups/channels message.id is undefined so the link generated by Postiz will be unusable "https://t.me/c/undefined/16"
    // to avoid that, we use accessToken instead of message.id and we generate the link manually removing the -100 from the start.
    if (messageId) {
      return [
        {
          id: firstPost.id,
          postId: String(messageId),
          releaseURL: telegramReleaseUrl(id, accessToken, messageId),
          status: 'completed',
        },
      ];
    }

    return [];
  }

  async comment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [commentPost] = postDetails;
    const replyToId = Number(lastCommentId || postId);

    const messageId = await this.sendMessage(
      accessToken,
      commentPost,
      replyToId
    );

    if (messageId) {
      return [
        {
          id: commentPost.id,
          postId: String(messageId),
          releaseURL: telegramReleaseUrl(id, accessToken, messageId),
          status: 'completed',
        },
      ];
    }

    return [];
  }
  // chunkMedia is used to split media into groups of "size". 10 is used here because telegram api allows a maximum of 10 media per group
  private chunkMedia(media: ReturnType<TelegramProvider['processMedia']>, size: number) {
    const result = [];
    for (let i = 0; i < media.length; i += size) {
      result.push(media.slice(i, i + size));
    }
    return result;
  }
}
