import {
  MAX_VIDEO_UPLOAD_SIZE,
  TELEGRAM_BOT_API_MAX_VIDEO_SIZE,
} from '@contentfactory/nestjs-libraries/upload/upload.limits';
import { hasSeparateRefreshToken } from '@contentfactory/nestjs-libraries/integrations/social/oauth-refresh-capability';
import { extractTelegramBusinessMeta } from '@contentfactory/nestjs-libraries/integrations/social/telegram-story-validation';

export type TokenStatusV1 = 'valid' | 'expiring_soon' | 'needs_reconnect';

export type ChannelCapabilitiesV1 = {
  supportedFormats: string[];
  supportsCustomCover: boolean;
  supportsFirstComment: boolean;
  supportsScheduledPublish: boolean;
  maxVideoSizeBytes: number;
  maxVideoDurationSeconds: number | null;
  maxCaptionLength: number;
  acceptedVideoMimeTypes: string[];
  tokenStatus: TokenStatusV1;
};

export type ChannelCapabilitiesOptionsV1 = {
  telegramBusinessStories?: boolean;
  telegramApiBaseUrl?: string | null;
};

export function telegramMaxVideoSizeBytes(
  customApiUrl: string | null | undefined = process.env.TELEGRAM_API_BASE_URL ||
    process.env.TELEGRAM_LOCAL_BOT_API_URL
): number {
  const trimmed = typeof customApiUrl === 'string' ? customApiUrl.trim() : '';
  if (trimmed && !/^https:\/\/api\.telegram\.org(?:\/|$)/i.test(trimmed)) {
    return MAX_VIDEO_UPLOAD_SIZE;
  }
  return TELEGRAM_BOT_API_MAX_VIDEO_SIZE;
}

const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Compute token health strictly as a bounded status enum without exposing raw
 * tokens or raw expiration timestamps.
 */
export function computeTokenStatusV1(
  row: {
    refreshNeeded?: boolean | null;
    disabled?: boolean | null;
    tokenExpiration?: Date | string | null;
    providerIdentifier?: string | null;
    hasRefreshToken?: boolean | null;
  },
  nowMs = Date.now()
): TokenStatusV1 {
  if (row.refreshNeeded || row.disabled) {
    return 'needs_reconnect';
  }
  if (row.hasRefreshToken && hasSeparateRefreshToken(row.providerIdentifier)) {
    return 'valid';
  }
  if (row.tokenExpiration) {
    const expMs = row.tokenExpiration instanceof Date
      ? row.tokenExpiration.getTime()
      : Date.parse(String(row.tokenExpiration));
    if (Number.isFinite(expMs)) {
      if (expMs <= nowMs) return 'needs_reconnect';
      if (expMs - nowMs <= EXPIRING_SOON_MS) return 'expiring_soon';
    }
  }
  return 'valid';
}

export function channelCapabilitiesFor(
  platform: string,
  tokenStatus: TokenStatusV1,
  platformMaxLength?: number | null,
  options?: ChannelCapabilitiesOptionsV1
): ChannelCapabilitiesV1 {
  switch (platform) {
    case 'instagram':
    case 'instagram-standalone':
      return {
        supportedFormats: ['reel', 'story', 'post', 'carousel'],
        supportsCustomCover: true,
        supportsFirstComment: true,
        supportsScheduledPublish: true,
        maxVideoSizeBytes: MAX_VIDEO_UPLOAD_SIZE,
        maxVideoDurationSeconds: 900, // 15 min Reels API limit (90s recommended)
        maxCaptionLength: platformMaxLength ?? 2200,
        acceptedVideoMimeTypes: ['video/mp4', 'video/quicktime'],
        tokenStatus,
      };
    case 'youtube':
      return {
        supportedFormats: ['short', 'long_video'],
        supportsCustomCover: true,
        supportsFirstComment: true,
        supportsScheduledPublish: true,
        maxVideoSizeBytes: MAX_VIDEO_UPLOAD_SIZE,
        maxVideoDurationSeconds: 180, // Shorts threshold; long_video may be longer
        maxCaptionLength: platformMaxLength ?? 5000,
        acceptedVideoMimeTypes: ['video/mp4', 'video/quicktime'],
        tokenStatus,
      };
    case 'tiktok':
      return {
        supportedFormats: ['post', 'reel', 'short', 'carousel'],
        supportsCustomCover: false,
        supportsFirstComment: false,
        supportsScheduledPublish: true,
        maxVideoSizeBytes: MAX_VIDEO_UPLOAD_SIZE,
        maxVideoDurationSeconds: 600,
        maxCaptionLength: platformMaxLength ?? 2000,
        acceptedVideoMimeTypes: ['video/mp4'],
        tokenStatus,
      };
    case 'telegram':
      return {
        supportedFormats: options?.telegramBusinessStories
          ? ['rich', 'caption', 'story']
          : ['rich', 'caption'],
        supportsCustomCover: false,
        supportsFirstComment: false,
        supportsScheduledPublish: true,
        maxVideoSizeBytes: telegramMaxVideoSizeBytes(options?.telegramApiBaseUrl),
        maxVideoDurationSeconds: options?.telegramBusinessStories ? 60 : null,
        maxCaptionLength: platformMaxLength ?? 4096,
        acceptedVideoMimeTypes: ['video/mp4', 'video/quicktime'],
        tokenStatus,
      };
    case 'threads':
      return {
        supportedFormats: ['post', 'carousel'],
        supportsCustomCover: false,
        supportsFirstComment: true,
        supportsScheduledPublish: true,
        maxVideoSizeBytes: MAX_VIDEO_UPLOAD_SIZE,
        maxVideoDurationSeconds: 300,
        maxCaptionLength: platformMaxLength ?? 500,
        acceptedVideoMimeTypes: ['video/mp4', 'video/quicktime'],
        tokenStatus,
      };
    case 'vk':
      return {
        supportedFormats: ['post', 'carousel', 'clip'],
        supportsCustomCover: false,
        supportsFirstComment: true,
        supportsScheduledPublish: true,
        maxVideoSizeBytes: MAX_VIDEO_UPLOAD_SIZE,
        maxVideoDurationSeconds: 180,
        maxCaptionLength: platformMaxLength ?? 2048,
        acceptedVideoMimeTypes: ['video/mp4'],
        tokenStatus,
      };
    case 'linkedin':
    case 'linkedin-page':
      return {
        supportedFormats: ['post', 'carousel'],
        supportsCustomCover: false,
        supportsFirstComment: true,
        supportsScheduledPublish: true,
        maxVideoSizeBytes: MAX_VIDEO_UPLOAD_SIZE,
        maxVideoDurationSeconds: 600,
        maxCaptionLength: platformMaxLength ?? 3000,
        acceptedVideoMimeTypes: ['video/mp4'],
        tokenStatus,
      };
    default:
      return {
        supportedFormats: ['post'],
        supportsCustomCover: false,
        supportsFirstComment: false,
        supportsScheduledPublish: true,
        maxVideoSizeBytes: MAX_VIDEO_UPLOAD_SIZE,
        maxVideoDurationSeconds: null,
        maxCaptionLength: platformMaxLength ?? 2000,
        acceptedVideoMimeTypes: ['video/mp4'],
        tokenStatus,
      };
  }
}

export function channelCapabilitiesOptionsForRow(row: {
  providerIdentifier?: string | null;
  additionalSettings?: string | null;
  token?: string | null;
}): ChannelCapabilitiesOptionsV1 {
  if (row.providerIdentifier !== 'telegram') return {};
  const meta = extractTelegramBusinessMeta({
    token: row.token,
    additionalSettings: row.additionalSettings,
  });
  return meta.isBusiness && meta.canManageStories && meta.isEnabled
    ? { telegramBusinessStories: true }
    : {};
}
