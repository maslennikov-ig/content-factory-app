import { Injectable, NotFoundException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { MediaService } from '@contentfactory/nestjs-libraries/database/prisma/media/media.service';
import { mcpUrls } from '@contentfactory/nestjs-libraries/database/prisma/oauth/mcp-urls';

export const MEDIA_PULL_TTL_SECONDS = 30 * 60;
const PULL_PURPOSE = 'provider_fetch' as const;

export type MediaPullScopeV1 = {
  organizationId: string;
  mediaId: string;
  purpose: typeof PULL_PURPOSE;
  exp: number;
};

function pullSigningKey(): Buffer {
  const override = process.env.MEDIA_PULL_URL_SECRET?.trim();
  if (override) {
    return createHmac('sha256', override).update('content-factory:media-pull-url:v1:override').digest();
  }
  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (!jwtSecret) {
    throw new Error('MEDIA_PULL_SECRET_UNCONFIGURED');
  }
  return createHmac('sha256', jwtSecret).update('content-factory:media-pull-url:v1').digest();
}

function pullBaseUrl(baseUrl?: string): string | undefined {
  const explicit = baseUrl?.trim().replace(/\/$/, '');
  if (explicit) return explicit;
  const fromMcp = mcpUrls()?.issuer?.replace(/\/$/, '');
  if (fromMcp) return fromMcp;
  const backend = process.env.NEXT_PUBLIC_BACKEND_URL?.trim().replace(/\/$/, '');
  return backend || undefined;
}

export function canSignMediaPullUrlV1(baseUrl?: string): boolean {
  if (!pullBaseUrl(baseUrl)) return false;
  return Boolean(process.env.MEDIA_PULL_URL_SECRET?.trim() || process.env.JWT_SECRET?.trim());
}

export function sanitizePullFilenameV1(filename?: string | null): string {
  const leaf = String(filename || '').split(/[/?#\\]/).filter(Boolean).pop() || '';
  const cleaned = leaf.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned && /[A-Za-z0-9]/.test(cleaned) ? cleaned.slice(0, 120) : 'media.bin';
}

export function signMediaPullTokenV1(input: {
  organizationId: string;
  mediaId: string;
  ttlSeconds?: number;
  nowMs?: number;
}): string {
  if (!input.organizationId || !input.mediaId) {
    throw new Error('MEDIA_PULL_SCOPE_INVALID');
  }
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const ttl = Math.max(1, Math.min(MEDIA_PULL_TTL_SECONDS, Math.floor(input.ttlSeconds ?? MEDIA_PULL_TTL_SECONDS)));
  const payload: MediaPullScopeV1 = {
    organizationId: input.organizationId,
    mediaId: input.mediaId,
    purpose: PULL_PURPOSE,
    exp: nowSec + ttl,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', pullSigningKey()).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyMediaPullTokenV1(
  token: string,
  options: { nowMs?: number } = {}
): MediaPullScopeV1 | null {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,512}\.[A-Za-z0-9_-]{43}$/.test(token)) {
    return null;
  }
  const dot = token.indexOf('.');
  const payloadB64 = token.slice(0, dot);
  const providedSigB64 = token.slice(dot + 1);
  let key: Buffer;
  try {
    key = pullSigningKey();
  } catch {
    return null;
  }
  const expectedSig = createHmac('sha256', key).update(payloadB64).digest();
  const providedSig = Buffer.from(providedSigB64, 'base64url');
  if (expectedSig.length !== providedSig.length || !timingSafeEqual(expectedSig, providedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<MediaPullScopeV1>;
    const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
    if (
      parsed.purpose !== PULL_PURPOSE ||
      typeof parsed.organizationId !== 'string' || !parsed.organizationId ||
      typeof parsed.mediaId !== 'string' || !parsed.mediaId ||
      typeof parsed.exp !== 'number' || !Number.isSafeInteger(parsed.exp) ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    return {
      organizationId: parsed.organizationId,
      mediaId: parsed.mediaId,
      purpose: PULL_PURPOSE,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function createMediaPullUrlV1(input: {
  organizationId: string;
  mediaId: string;
  filename?: string | null;
  baseUrl?: string;
  ttlSeconds?: number;
  nowMs?: number;
}): string {
  const base = pullBaseUrl(input.baseUrl);
  if (!base) throw new Error('MEDIA_PULL_BASE_UNCONFIGURED');
  const token = signMediaPullTokenV1(input);
  const filename = sanitizePullFilenameV1(input.filename);
  return `${base}/mcp-media/pull/${token}/${filename}`;
}

@Injectable()
export class MediaPullUrlServiceV1 {
  constructor(private readonly media: MediaService) {}

  async openPullMedia(
    token: string,
    options: { signal?: AbortSignal; range?: string; headOnly?: boolean } = {}
  ) {
    const scope = verifyMediaPullTokenV1(token);
    if (!scope) throw new NotFoundException();
    return this.media.openOwnedMediaV1(scope.organizationId, scope.mediaId, {
      signal: options.signal,
      range: options.range,
      localMetadataOnly: options.headOnly,
    });
  }
}
