import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import mime from 'mime';
import { AuthService } from '@contentfactory/helpers/auth/auth.service';
import { readMediaSource, spoolMediaSource } from '@contentfactory/helpers/utils/media.source';
import { isVideoMediaPath } from '@contentfactory/helpers/utils/media-kind';
import { stripHtmlValidation } from '@contentfactory/helpers/utils/strip.html.validation';
import {
  inspectUploadedMediaFileV1,
  type MediaInspectionDepsV1,
  type MediaInspectionV1,
} from '@contentfactory/nestjs-libraries/chat/media/mcp-media-inspection.v1';
import { getSsrfSafeDispatcher } from '@contentfactory/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { isBlockedIp } from '@contentfactory/nestjs-libraries/dtos/webhooks/webhook.url.validator';
import {
  MAX_IMAGE_UPLOAD_SIZE,
  MAX_VIDEO_UPLOAD_SIZE,
  TELEGRAM_STORY_MAX_VIDEO_SIZE,
} from '@contentfactory/nestjs-libraries/upload/upload.limits';

const execFileAsync = promisify(execFile);
const TELEGRAM_VIDEO_THUMBNAIL_MAX_BYTES = 200 * 1024;
const TELEGRAM_VIDEO_THUMBNAIL_SCALE =
  "scale='if(gte(iw,ih),min(320,iw),-2)':'if(gte(iw,ih),-2,min(320,ih))'";

export const TELEGRAM_STORY_ACTIVE_PERIODS = [21600, 43200, 86400, 172800] as const;
export type TelegramStoryActivePeriod = (typeof TELEGRAM_STORY_ACTIVE_PERIODS)[number];
export const TELEGRAM_STORY_DEFAULT_ACTIVE_PERIOD: TelegramStoryActivePeriod = 86400;
export const TELEGRAM_STORY_CAPTION_LIMIT = 2048;
export const TELEGRAM_STORY_VIDEO_MAX_BYTES = TELEGRAM_STORY_MAX_VIDEO_SIZE; // 30 MB
export const TELEGRAM_STORY_VIDEO_MAX_DURATION_SECONDS = 60;
export const TELEGRAM_STORY_VIDEO_WIDTH = 720;
export const TELEGRAM_STORY_VIDEO_HEIGHT = 1280;
export const TELEGRAM_STORY_PHOTO_MAX_BYTES = MAX_IMAGE_UPLOAD_SIZE; // 10 MB

export type TelegramStoryLinkAreaInput = {
  url?: string;
  label?: string;
  xPercentage?: number;
  yPercentage?: number;
  widthPercentage?: number;
  heightPercentage?: number;
  rotationAngle?: number;
  cornerRadiusPercentage?: number;
};

export type TelegramStorySettingsInput = {
  activePeriod?: number;
  postToChatPage?: boolean;
  isAnimation?: boolean;
  coverFrameTimestamp?: number;
  durationSeconds?: number;
  linkArea?: TelegramStoryLinkAreaInput;
};

export type TelegramBusinessMeta = {
  isBusiness: boolean;
  businessConnectionId: string | null;
  storyRelayUrl: string | null;
  storyRelayTokenEnc: string | null;
  canManageStories: boolean;
  isEnabled: boolean;
};

export type TelegramStoryRelayUrlOptions = {
  allowLoopback?: boolean;
};

const isLoopbackAllowed = (options?: TelegramStoryRelayUrlOptions): boolean =>
  Boolean(options?.allowLoopback) ||
  process.env.CF_ALLOW_LOOPBACK_STORY_RELAY === 'true';

export function validateTelegramStoryRelayUrl(
  rawUrl?: string,
  options?: TelegramStoryRelayUrlOptions
): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed || /[\s<>"\\]/.test(trimmed)) {
    throw new Error('Telegram Story Relay URL must be a valid HTTPS URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Telegram Story Relay URL is malformed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Telegram Story Relay URL cannot include credentials.');
  }
  const allowLoopback = isLoopbackAllowed(options);
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('Telegram Story Relay URL must include a hostname.');
  }
  const isLoopbackHost =
    hostname === 'localhost' ||
    hostname === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname);

  if (allowLoopback && isLoopbackHost) {
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Telegram Story Relay URL must use https (or http for loopback tests).');
    }
    return parsed.toString();
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Telegram Story Relay URL must use https://.');
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Telegram Story Relay URL cannot target loopback or local hostnames.');
  }
  if (net.isIP(hostname) && isBlockedIp(hostname)) {
    throw new Error('Telegram Story Relay URL cannot target private, loopback, or link-local IP addresses.');
  }
  return parsed.toString();
}

export function getTelegramStoryRelayDispatcher(
  url: string,
  options?: TelegramStoryRelayUrlOptions
) {
  if (isLoopbackAllowed(options)) {
    try {
      const hostname = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (
        hostname === 'localhost' ||
        hostname === '::1' ||
        /^127(?:\.\d{1,3}){3}$/.test(hostname)
      ) {
        return undefined;
      }
    } catch {
      // Fall through to SSRF-safe dispatcher.
    }
  }
  return getSsrfSafeDispatcher();
}

export function encryptTelegramStoryRelayToken(token: string): string {
  return AuthService.fixedEncryption(token);
}

export function decryptTelegramStoryRelayToken(encrypted: string): string {
  return AuthService.fixedDecryption(encrypted);
}

const REDACTED_ADDITIONAL_SETTING_KEYS = new Set([
  'storyRelayTokenEnc',
  'storyRelayToken',
]);

export function sanitizeTelegramAdditionalSettingsForClient(
  rawAdditionalSettings?: string | null
): string {
  if (typeof rawAdditionalSettings !== 'string' || !rawAdditionalSettings.trim()) {
    return '[]';
  }
  try {
    const parsed = JSON.parse(rawAdditionalSettings);
    if (Array.isArray(parsed)) {
      const cleaned = parsed.filter((item) => {
        if (!item || typeof item !== 'object') return true;
        const rec = item as Record<string, unknown>;
        const key = String(rec.key ?? '');
        const title = String(rec.title ?? '');
        return (
          !REDACTED_ADDITIONAL_SETTING_KEYS.has(key) &&
          !REDACTED_ADDITIONAL_SETTING_KEYS.has(title)
        );
      });
      return JSON.stringify(cleaned);
    }
    if (parsed && typeof parsed === 'object') {
      const cleaned: Record<string, unknown> = {
        ...(parsed as Record<string, unknown>),
      };
      for (const secretKey of REDACTED_ADDITIONAL_SETTING_KEYS) {
        delete cleaned[secretKey];
      }
      return JSON.stringify(cleaned);
    }
    return rawAdditionalSettings;
  } catch {
    return rawAdditionalSettings;
  }
}

export type TelegramVideoProbeResult = {
  width?: number;
  height?: number;
  duration?: number;
  thumbnail?: Buffer;
};

export type TelegramVideoProbeDeps = {
  spoolPath?: (mediaPath: string) => Promise<{ path: string; size: number; dispose: () => Promise<void> }>;
  inspectDeps?: MediaInspectionDepsV1;
  extractThumbnail?: (videoFilePath: string, seekSeconds: number) => Promise<Buffer | undefined>;
};

async function runFfmpegThumbnailExtract(
  videoFilePath: string,
  seekSeconds: number,
  quality: number
): Promise<Buffer | undefined> {
  const ffmpegBin =
    process.env.CF_FFMPEG_PATH ||
    process.env.CF_LOCAL_COMPOSITION_FFMPEG ||
    'ffmpeg';
  const tempDir = await mkdtemp(join(tmpdir(), 'cf-tg-thumb-'));
  const outPath = join(tempDir, 'thumb.jpg');
  try {
    await execFileAsync(
      ffmpegBin,
      [
        '-y',
        '-ss',
        String(seekSeconds),
        '-i',
        videoFilePath,
        '-frames:v',
        '1',
        '-vf',
        TELEGRAM_VIDEO_THUMBNAIL_SCALE,
        '-q:v',
        String(quality),
        '-f',
        'image2',
        outPath,
      ],
      { timeout: 15_000, maxBuffer: 512 * 1024, windowsHide: true }
    );
    const buffer = await readFile(outPath);
    return buffer.length > 0 ? buffer : undefined;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function defaultExtractTelegramVideoThumbnail(
  videoFilePath: string,
  seekSeconds: number
): Promise<Buffer | undefined> {
  try {
    let buffer = await runFfmpegThumbnailExtract(videoFilePath, seekSeconds, 5).catch(() => undefined);
    if (!buffer && seekSeconds > 0) {
      buffer = await runFfmpegThumbnailExtract(videoFilePath, 0, 5).catch(() => undefined);
    }
    if (!buffer) return undefined;
    if (buffer.length > TELEGRAM_VIDEO_THUMBNAIL_MAX_BYTES) {
      buffer = await runFfmpegThumbnailExtract(
        videoFilePath,
        seekSeconds > 0 ? seekSeconds : 0,
        12
      ).catch(() => undefined);
    }
    if (!buffer || buffer.length > TELEGRAM_VIDEO_THUMBNAIL_MAX_BYTES) {
      return undefined;
    }
    return buffer;
  } catch {
    return undefined;
  }
}

/**
 * Best-effort (fail-open) probe of video dimensions, integer duration and a
 * <=320px / <200KB JPEG thumbnail so Telegram renders inline playable previews
 * instead of a black `00:00` download box.
 */
export async function probeTelegramVideoMetadataAndThumbnail(
  mediaPath: string,
  deps?: TelegramVideoProbeDeps
): Promise<TelegramVideoProbeResult> {
  let spooled: { path: string; size: number; dispose: () => Promise<void> } | null = null;
  try {
    spooled = deps?.spoolPath
      ? await deps.spoolPath(mediaPath)
      : await spoolMediaSource(mediaPath, { maxBytes: MAX_VIDEO_UPLOAD_SIZE });
  } catch {
    return {};
  }
  try {
    const inspection = await inspectUploadedMediaFileV1(
      spooled.path,
      'video/mp4',
      spooled.size,
      deps?.inspectDeps
    ).catch(() => undefined);

    const width =
      typeof inspection?.width === 'number' && Number.isFinite(inspection.width) && inspection.width > 0
        ? Math.round(inspection.width)
        : undefined;
    const height =
      typeof inspection?.height === 'number' && Number.isFinite(inspection.height) && inspection.height > 0
        ? Math.round(inspection.height)
        : undefined;
    const duration =
      typeof inspection?.durationSeconds === 'number' &&
      Number.isFinite(inspection.durationSeconds) &&
      inspection.durationSeconds > 0
        ? Math.max(1, Math.round(inspection.durationSeconds))
        : undefined;

    const seekSeconds =
      typeof inspection?.durationSeconds === 'number' && inspection.durationSeconds >= 1
        ? 0.5
        : 0;
    const thumbnail = await (
      deps?.extractThumbnail ?? defaultExtractTelegramVideoThumbnail
    )(spooled.path, seekSeconds).catch(() => undefined);

    return {
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(duration ? { duration } : {}),
      ...(thumbnail && thumbnail.length > 0 && thumbnail.length <= TELEGRAM_VIDEO_THUMBNAIL_MAX_BYTES
        ? { thumbnail }
        : {}),
    };
  } catch {
    return {};
  } finally {
    await spooled.dispose().catch(() => {});
  }
}

function findSettingValue(parsed: unknown, key: string): unknown {
  if (Array.isArray(parsed)) {
    const match = parsed.find(
      (item) =>
        item &&
        typeof item === 'object' &&
        (String((item as Record<string, unknown>).key ?? '') === key ||
          String((item as Record<string, unknown>).title ?? '') === key)
    );
    return match ? (match as Record<string, unknown>).value : undefined;
  }
  if (parsed && typeof parsed === 'object') {
    return (parsed as Record<string, unknown>)[key];
  }
  return undefined;
}

export function extractTelegramBusinessMeta(integration?: {
  token?: string | null;
  additionalSettings?: string | null;
} | null): TelegramBusinessMeta {
  let parsed: unknown = null;
  if (typeof integration?.additionalSettings === 'string' && integration.additionalSettings.trim()) {
    try {
      parsed = JSON.parse(integration.additionalSettings);
    } catch {
      parsed = null;
    }
  }
  const bcFromSettings = findSettingValue(parsed, 'businessConnectionId');
  const bcFromToken =
    typeof integration?.token === 'string' && integration.token.startsWith('business:')
      ? integration.token.slice('business:'.length).trim()
      : '';
  const businessConnectionId =
    typeof bcFromSettings === 'string' && bcFromSettings.trim()
      ? bcFromSettings.trim()
      : bcFromToken || null;

  const storyRelayUrlRaw = findSettingValue(parsed, 'storyRelayUrl');
  const storyRelayTokenEncRaw = findSettingValue(parsed, 'storyRelayTokenEnc');
  const storyRelayUrl =
    typeof storyRelayUrlRaw === 'string' && storyRelayUrlRaw.trim()
      ? storyRelayUrlRaw.trim()
      : null;
  const storyRelayTokenEnc =
    typeof storyRelayTokenEncRaw === 'string' && storyRelayTokenEncRaw.trim()
      ? storyRelayTokenEncRaw.trim()
      : null;

  const accountType = findSettingValue(parsed, 'telegramAccountType');
  const canManageRaw = findSettingValue(parsed, 'canManageStories');
  const enabledRaw = findSettingValue(parsed, 'businessConnectionEnabled');

  const hasStoryRelay = Boolean(storyRelayUrl && storyRelayTokenEnc);
  const hasStoryTransport = Boolean(businessConnectionId) || hasStoryRelay;
  const isBusiness = hasStoryTransport || accountType === 'business';
  const canManageStories = hasStoryTransport && canManageRaw !== false;
  const isEnabled = hasStoryTransport && enabledRaw !== false;
  return {
    isBusiness,
    businessConnectionId,
    storyRelayUrl,
    storyRelayTokenEnc,
    canManageStories,
    isEnabled,
  };
}

export function validateTelegramStoryLinkUrl(rawUrl?: string): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed || !/^https?:\/\/[^\s<>"\\]+$/i.test(trimmed)) {
    throw new Error('Telegram Story link area requires a valid http(s) URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Telegram Story link area URL is malformed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Telegram Story link area URL cannot include credentials.');
  }
  return trimmed;
}

export function buildTelegramStoryAreas(linkArea?: TelegramStoryLinkAreaInput) {
  if (!linkArea) return undefined;
  const url = validateTelegramStoryLinkUrl(linkArea.url);
  const x = linkArea.xPercentage ?? 50;
  const y = linkArea.yPercentage ?? 80;
  const w = linkArea.widthPercentage ?? 70;
  const h = linkArea.heightPercentage ?? 12;
  const rotation = linkArea.rotationAngle ?? 0;
  const cornerRadius = linkArea.cornerRadiusPercentage ?? 12;
  if (
    x < 0 || x > 100 ||
    y < 0 || y > 100 ||
    w <= 0 || w > 100 ||
    h <= 0 || h > 100 ||
    rotation < -360 || rotation > 360 ||
    cornerRadius < 0 || cornerRadius > 50
  ) {
    throw new Error('Telegram Story link area position percentages are out of bounds.');
  }
  return [
    {
      position: {
        x_percentage: x,
        y_percentage: y,
        width_percentage: w,
        height_percentage: h,
        rotation_angle: rotation,
        corner_radius_percentage: cornerRadius,
      },
      type: {
        type: 'link' as const,
        url,
      },
    },
  ];
}

export function validateTelegramStoryInput(params: {
  captionHtml?: string | null;
  storySettings?: TelegramStorySettingsInput;
}): {
  activePeriod: TelegramStoryActivePeriod;
  postToChatPage: boolean;
  captionText: string;
  areas?: ReturnType<typeof buildTelegramStoryAreas>;
} {
  const settings = params.storySettings ?? {};
  const activePeriod = (settings.activePeriod ?? TELEGRAM_STORY_DEFAULT_ACTIVE_PERIOD) as number;
  if (!(TELEGRAM_STORY_ACTIVE_PERIODS as readonly number[]).includes(activePeriod)) {
    throw new Error(
      `Telegram Story activePeriod must be one of ${TELEGRAM_STORY_ACTIVE_PERIODS.join(', ')} seconds.`
    );
  }
  const postToChatPage = settings.postToChatPage ?? true;
  if (typeof postToChatPage !== 'boolean') {
    throw new Error('Telegram Story postToChatPage must be a boolean.');
  }
  if (
    settings.coverFrameTimestamp !== undefined &&
    (!Number.isFinite(settings.coverFrameTimestamp) ||
      settings.coverFrameTimestamp < 0 ||
      settings.coverFrameTimestamp > TELEGRAM_STORY_VIDEO_MAX_DURATION_SECONDS)
  ) {
    throw new Error('Telegram Story coverFrameTimestamp must be between 0 and 60 seconds.');
  }
  const captionText = stripHtmlValidation('none', params.captionHtml || '').trim();
  if (captionText.length > TELEGRAM_STORY_CAPTION_LIMIT) {
    throw new Error(
      `Telegram Story caption must be at most ${TELEGRAM_STORY_CAPTION_LIMIT} characters (got ${captionText.length}).`
    );
  }
  const areas = buildTelegramStoryAreas(settings.linkArea);
  return {
    activePeriod: activePeriod as TelegramStoryActivePeriod,
    postToChatPage,
    captionText,
    ...(areas ? { areas } : {}),
  };
}

export type StoryMediaValidationDeps = {
  inspectMedia?: (filePath: string, mimeType: string, sizeBytes: number) => Promise<MediaInspectionV1>;
  measureSize?: (path: string) => Promise<number | undefined>;
};

export async function validateTelegramStoryMedia(
  params: {
    media: Array<{ path: string; fileSize?: number | null; originalName?: string | null; name?: string | null }>;
  },
  deps?: StoryMediaValidationDeps
): Promise<{ kind: 'photo' | 'video'; durationSeconds?: number; fileSizeBytes?: number }> {
  if (params.media.length !== 1) {
    throw new Error('Telegram Story requires exactly one photo or video.');
  }
  const item = params.media[0];
  const cleanPath = item.path.split(/[?#]/, 1)[0];
  const detectedMime = mime.getType(cleanPath) || mime.getType(item.originalName || item.name || '') || '';
  const isVideo = isVideoMediaPath(item.path) || detectedMime.startsWith('video/');
  const isPhoto = detectedMime.startsWith('image/');

  if (!isVideo && !isPhoto) {
    throw new Error('Telegram Story supports only a single photo or MP4 video.');
  }

  let sizeBytes: number | undefined =
    typeof item.fileSize === 'number' && Number.isFinite(item.fileSize) && item.fileSize > 0
      ? item.fileSize
      : undefined;

  if (sizeBytes === undefined && deps?.measureSize) {
    sizeBytes = await deps.measureSize(item.path);
  } else if (sizeBytes === undefined) {
    try {
      const meta = await readMediaSource(item.path, { localMetadataOnly: true });
      try {
        if (typeof meta.size === 'number' && Number.isFinite(meta.size) && meta.size > 0) {
          sizeBytes = meta.size;
        }
      } finally {
        meta.close();
      }
    } catch {
      // Allow inspection step below if local metadata probe isn't available.
    }
  }

  if (isPhoto) {
    if (sizeBytes !== undefined && sizeBytes > TELEGRAM_STORY_PHOTO_MAX_BYTES) {
      throw new Error(
        `Telegram Story photo exceeds 10 MB limit (${(sizeBytes / (1024 * 1024)).toFixed(1)} MB).`
      );
    }
    return { kind: 'photo', ...(sizeBytes !== undefined ? { fileSizeBytes: sizeBytes } : {}) };
  }

  if (!/\.mp4$/i.test(cleanPath) && detectedMime !== 'video/mp4') {
    throw new Error('Telegram Story video must be a streamable MP4 file.');
  }
  if (sizeBytes !== undefined && sizeBytes > TELEGRAM_STORY_VIDEO_MAX_BYTES) {
    throw new Error(
      `Telegram Story video exceeds 30 MB limit (${(sizeBytes / (1024 * 1024)).toFixed(1)} MB).`
    );
  }

  let inspection: MediaInspectionV1 | undefined;
  if (deps?.inspectMedia) {
    inspection = await deps.inspectMedia(item.path, 'video/mp4', sizeBytes ?? 0);
  } else {
    const spooled = await spoolMediaSource(item.path, { maxBytes: TELEGRAM_STORY_VIDEO_MAX_BYTES }).catch(() => null);
    if (spooled) {
      try {
        sizeBytes = spooled.size;
        inspection = await inspectUploadedMediaFileV1(spooled.path, 'video/mp4', spooled.size);
      } finally {
        await spooled.dispose();
      }
    }
  }

  if (inspection) {
    if (inspection.fileSizeBytes > TELEGRAM_STORY_VIDEO_MAX_BYTES) {
      throw new Error(
        `Telegram Story video exceeds 30 MB limit (${(inspection.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB).`
      );
    }
    if (
      inspection.durationSeconds !== undefined &&
      inspection.durationSeconds > TELEGRAM_STORY_VIDEO_MAX_DURATION_SECONDS
    ) {
      throw new Error(
        `Telegram Story video duration (${inspection.durationSeconds}s) exceeds the ${TELEGRAM_STORY_VIDEO_MAX_DURATION_SECONDS}s limit.`
      );
    }
    if (
      inspection.width !== undefined &&
      inspection.height !== undefined &&
      (inspection.width !== TELEGRAM_STORY_VIDEO_WIDTH || inspection.height !== TELEGRAM_STORY_VIDEO_HEIGHT)
    ) {
      throw new Error(
        `Telegram Story video must be ${TELEGRAM_STORY_VIDEO_WIDTH}x${TELEGRAM_STORY_VIDEO_HEIGHT} (got ${inspection.width}x${inspection.height}).`
      );
    }
    if (inspection.videoCodec && !['h264', 'hevc', 'h265'].includes(inspection.videoCodec.toLowerCase())) {
      throw new Error(
        `Telegram Story video codec must be H.264 or H.265/HEVC (got ${inspection.videoCodec}).`
      );
    }
  }

  return {
    kind: 'video',
    ...(inspection?.durationSeconds !== undefined ? { durationSeconds: inspection.durationSeconds } : {}),
    ...(sizeBytes !== undefined ? { fileSizeBytes: sizeBytes } : {}),
  };
}
