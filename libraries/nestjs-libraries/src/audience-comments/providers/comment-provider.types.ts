import type {
  CommentCapabilityBlockerCode,
  CommentCapabilityMatrixEntry,
  CommentRemoteState,
} from '../audience-comments.types';

export interface CommentAdapterAuthContext {
  organizationId: string;
  integrationId: string;
  platform: string;
  internalId: string;
  accessToken: string;
  refreshToken?: string | null;
  profile?: string | null;
  name?: string | null;
  customInstanceDetails?: string | null;
  additionalSettings?: unknown;
  accountType?: string | null;
}

export interface RemotePostRef {
  externalPostId: string;
  trackedPostId?: string | null;
  postId?: string | null;
  campaignId?: string | null;
  contentPieceId?: string | null;
  title?: string | null;
  captionExcerpt?: string | null;
  thumbnailUrl?: string | null;
  format?: string | null;
  url?: string | null;
  publishedAt?: Date | null;
  commentCount?: number | null;
}

export interface RemoteCommentItem {
  externalCommentId: string;
  externalThreadId: string;
  externalPostId?: string;
  parentExternalCommentId?: string | null;
  authorExternalId?: string | null;
  authorHandle?: string | null;
  authorName?: string | null;
  authorAvatarUrl?: string | null;
  isChannelOwner: boolean;
  isBotOrAutomated?: boolean;
  bodyText: string;
  remoteState: CommentRemoteState;
  likeCount?: number | null;
  replyCount?: number | null;
  externalUrl?: string | null;
  publishedAt: Date;
  editedAt?: Date | null;
  rawMetadata?: Record<string, unknown>;
}

export interface ListCommentsResult {
  comments: RemoteCommentItem[];
  nextCursor?: string | null;
  hasMore: boolean;
  incompleteThreadIds?: string[];
  unavailableThreadIds?: string[];
  quotaUnitsUsed?: number;
  unavailableReason?: CommentCapabilityBlockerCode;
  message?: string;
}

export interface RemoteVideoInspection {
  externalPostId: string;
  title?: string;
  publishedAt?: Date;
  url?: string;
  availability: 'available' | 'private' | 'video_not_found';
}

export interface ReplySendRequest {
  externalPostId: string;
  externalThreadId: string;
  parentExternalCommentId: string;
  text: string;
  idempotencyKey: string;
  postUrl?: string | null;
  rawMetadata?: Record<string, unknown>;
}

export interface ReplySendResult {
  externalReplyId: string;
  externalReplyUrl?: string | null;
  quotaUnitsUsed?: number;
  rawMetadata?: Record<string, unknown>;
}

export interface CommentMutationResult {
  ok: boolean;
  quotaUnitsUsed?: number;
}

export class CommentProviderError extends Error {
  constructor(
    public readonly code: CommentCapabilityBlockerCode,
    public readonly provider: string,
    message: string,
    public readonly options?: {
      retryable?: boolean;
      uncertain?: boolean;
      retryAfterSeconds?: number;
      httpStatus?: number;
      providerErrorCode?: string;
      postUnavailableReason?: 'video_not_found' | 'comments_disabled';
    }
  ) {
    super(message);
    this.name = 'CommentProviderError';
  }
}

export interface CommentProviderAdapter {
  readonly identifier: string;
  readonly matrix: CommentCapabilityMatrixEntry;
  listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number; since?: Date | null }
  ): Promise<ListCommentsResult>;
  listChannelComments?(
    auth: CommentAdapterAuthContext,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult>;
  inspectVideos?(
    auth: CommentAdapterAuthContext,
    ids: string[]
  ): Promise<RemoteVideoInspection[]>;
  checkDiscussionAccess?(auth: CommentAdapterAuthContext): Promise<{
    status: 'OK' | 'ERROR' | 'NOT_APPLICABLE';
    code: null | 'telegram_group_missing' | 'telegram_bot_missing' | 'telegram_bot_privacy' | 'telegram_unavailable' | 'telegram_not_channel' | 'telegram_ambiguous';
    message?: string;
    botUsername?: string;
  }>;
  listThread?(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    externalThreadId: string
  ): Promise<ListCommentsResult>;
  replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult>;
  editOwnReply?(
    auth: CommentAdapterAuthContext,
    params: {
      externalPostId: string;
      externalCommentId: string;
      text: string;
    }
  ): Promise<CommentMutationResult>;
  deleteOwnReply?(
    auth: CommentAdapterAuthContext,
    params: {
      externalPostId: string;
      externalCommentId: string;
    }
  ): Promise<CommentMutationResult>;
  setHiddenState?(
    auth: CommentAdapterAuthContext,
    params: {
      externalCommentId: string;
      hidden: boolean;
    }
  ): Promise<CommentMutationResult>;
}

export type FetchLike = typeof fetch;

export function parseHttpStatusToError(
  provider: string,
  status: number,
  bodyText: string,
  headers?: Headers
): CommentProviderError {
  // Only structured YouTube reasons can restart a cursor or skip a video.
  // Generic permission and quota failures must stop the channel sync.
  if (provider === 'youtube' && (status === 400 || status === 404 || status === 403)) {
    let errors: unknown;
    try {
      errors = JSON.parse(bodyText)?.error?.errors;
    } catch {
      // An unrecognized response falls through to the standard HTTP error.
    }
    if (status === 404 && Array.isArray(errors) && errors.length &&
        errors.every((e) => e?.reason === 'commentNotFound')) {
      return new CommentProviderError(
        'temporary_failure', provider, 'Комментарий YouTube больше недоступен.',
        { retryable: false, httpStatus: status, providerErrorCode: 'COMMENT_NOT_FOUND' }
      );
    }
    const reason = status === 400 ? 'invalidPageToken' : status === 404 ? 'videoNotFound' : 'commentsDisabled';
    if (Array.isArray(errors) && errors.length && errors.every((e) => e?.reason === reason)) {
      if (status === 400) {
        return new CommentProviderError(
          'temporary_failure', provider, 'Курсор комментариев YouTube больше недействителен.',
          { retryable: false, httpStatus: status, providerErrorCode: 'INVALID_CURSOR' }
        );
      }
      return new CommentProviderError(
        'temporary_failure',
        provider,
        'Видео недоступно или комментарии к нему отключены.',
        {
          retryable: false,
          httpStatus: status,
          providerErrorCode: 'POST_UNAVAILABLE',
          postUnavailableReason: status === 404 ? 'video_not_found' : 'comments_disabled',
        }
      );
    }
  }
  if (status === 401) {
    return new CommentProviderError(
      'token_expired',
      provider,
      `Токен доступа ${provider} истёк или был отозван (HTTP 401).`,
      { retryable: false, httpStatus: status, providerErrorCode: 'HTTP_401' }
    );
  }
  if (status === 403) {
    const looksLikeQuota = /quotaExceeded|dailyLimitExceeded/i.test(bodyText);
    if (looksLikeQuota) {
      return new CommentProviderError(
        'rate_limited',
        provider,
        `Превышена дневная квота API ${provider}.`,
        {
          retryable: true,
          retryAfterSeconds: 3600,
          httpStatus: status,
          providerErrorCode: 'QUOTA_EXCEEDED',
        }
      );
    }
    return new CommentProviderError(
      'missing_permissions',
      provider,
      `Недостаточно прав или одобрения API для ${provider} (HTTP 403).`,
      { retryable: false, httpStatus: status, providerErrorCode: 'HTTP_403' }
    );
  }
  if (status === 429) {
    const retryAfter = Number(headers?.get('retry-after') ?? 120);
    return new CommentProviderError(
      'rate_limited',
      provider,
      `Превышен лимит запросов ${provider} (HTTP 429).`,
      {
        retryable: true,
        retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 120,
        httpStatus: status,
        providerErrorCode: 'HTTP_429',
      }
    );
  }
  if (status >= 500) {
    return new CommentProviderError(
      'temporary_failure',
      provider,
      `Временная ошибка сервера ${provider} (HTTP ${status}).`,
      { retryable: true, httpStatus: status, providerErrorCode: `HTTP_${status}` }
    );
  }
  return new CommentProviderError(
    'temporary_failure',
    provider,
    `Ошибка API ${provider} (HTTP ${status}).`,
    { retryable: false, httpStatus: status, providerErrorCode: `HTTP_${status}` }
  );
}

export async function safeJsonFetch(
  fetchImpl: FetchLike,
  provider: string,
  url: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<any> {
  const controller = new AbortController();
  const timeoutMs = init?.timeoutMs ?? 15_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      ...init,
      signal: init?.signal ?? controller.signal,
    });
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text };
    }
    if (!res.ok) {
      throw parseHttpStatusToError(provider, res.status, text, res.headers);
    }
    return parsed;
  } catch (err) {
    if (err instanceof CommentProviderError) throw err;
    const isAbort =
      (err as { name?: string })?.name === 'AbortError' ||
      /timeout|aborted|ECONNRESET|ETIMEDOUT/i.test(String(err));
    const isWrite = (init?.method ?? 'GET').toUpperCase() !== 'GET';
    throw new CommentProviderError(
      'temporary_failure',
      provider,
      isAbort
        ? `Таймаут запроса к ${provider}. Результат отправки требует сверки.`
        : `Сетевая ошибка при обращении к ${provider}.`,
      {
        retryable: !isWrite,
        uncertain: isWrite,
        providerErrorCode: isAbort ? 'NETWORK_TIMEOUT' : 'NETWORK_ERROR',
      }
    );
  } finally {
    clearTimeout(timer);
  }
}

export function buildPlatformThreadUrl(
  provider: string,
  postUrl?: string | null,
  externalPostId?: string,
  externalCommentId?: string
): string | null {
  if (postUrl) {
    if (provider === 'youtube' && externalCommentId) {
      try {
        const u = new URL(postUrl);
        u.searchParams.set('lc', externalCommentId);
        return u.toString();
      } catch {
        return postUrl;
      }
    }
    return postUrl;
  }
  if (provider === 'youtube' && externalPostId) {
    return externalCommentId
      ? `https://www.youtube.com/watch?v=${encodeURIComponent(externalPostId)}&lc=${encodeURIComponent(externalCommentId)}`
      : `https://www.youtube.com/watch?v=${encodeURIComponent(externalPostId)}`;
  }
  if (provider === 'vk' && externalPostId) {
    if (externalPostId.startsWith('clip')) {
      return `https://vk.com/${externalPostId}`;
    }
    if (externalPostId.startsWith('video')) {
      return `https://vk.com/${externalPostId}`;
    }
    return `https://vk.com/wall${externalPostId}`;
  }
  if (provider === 'reddit' && externalPostId) {
    const clean = externalPostId.replace(/^t3_/, '');
    return `https://www.reddit.com/comments/${encodeURIComponent(clean)}`;
  }
  return null;
}

export function parseVkObjectId(externalPostId: string): {
  kind: 'wall' | 'video';
  ownerId: string;
  itemId: string;
} | null {
  const raw = externalPostId.trim();
  const clipMatch = /^(?:clip)(-?\d+)_(\d+)$/i.exec(raw);
  if (clipMatch) {
    return { kind: 'video', ownerId: clipMatch[1], itemId: clipMatch[2] };
  }
  const videoMatch = /^(?:video)(-?\d+)_(\d+)$/i.exec(raw);
  if (videoMatch) {
    return { kind: 'video', ownerId: videoMatch[1], itemId: videoMatch[2] };
  }
  const wallMatch = /^(?:wall)?(-?\d+)_(\d+)$/i.exec(raw);
  if (wallMatch) {
    return { kind: 'wall', ownerId: wallMatch[1], itemId: wallMatch[2] };
  }
  return null;
}
