import { COMMENT_PROVIDER_MATRIX } from '../comment-provider.matrix';
import {
  buildPlatformThreadUrl,
  CommentProviderError,
  parseVkObjectId,
  safeJsonFetch,
  type CommentAdapterAuthContext,
  type CommentMutationResult,
  type CommentProviderAdapter,
  type FetchLike,
  type ListCommentsResult,
  type RemoteCommentItem,
  type RemotePostRef,
  type ReplySendRequest,
  type ReplySendResult,
} from '../comment-provider.types';

const VK_API_BASE = 'https://api.vk.ru/method';
const VK_API_VERSION = '5.251';

/**
 * Supports VK wall posts (`wall.getComments`/`createComment`/`editComment`/`deleteComment`),
 * videos, and VK Clips (`video.getComments`/`createComment`/`editComment`/`deleteComment`).
 */
export class VkCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'vk';
  readonly matrix = COMMENT_PROVIDER_MATRIX.vk;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private checkVkError(payload: any) {
    if (!payload?.error) return;
    const code = Number(payload.error.error_code ?? 0);
    const msg = String(payload.error.error_msg ?? 'VK API error');
    if (code === 5) {
      throw new CommentProviderError('token_expired', this.identifier, msg, {
        providerErrorCode: `VK_${code}`,
      });
    }
    if (code === 6 || code === 29) {
      throw new CommentProviderError('rate_limited', this.identifier, msg, {
        retryable: true,
        retryAfterSeconds: 60,
        providerErrorCode: `VK_${code}`,
      });
    }
    if (code === 15 || code === 212 || code === 801) {
      throw new CommentProviderError(
        'missing_permissions',
        this.identifier,
        code === 801
          ? 'Комментарии к этому видео/клипу VK закрыты.'
          : msg,
        { providerErrorCode: `VK_${code}` }
      );
    }
    throw new CommentProviderError('temporary_failure', this.identifier, msg, {
      providerErrorCode: `VK_${code}`,
    });
  }

  private async callVk(method: string, params: Record<string, string>) {
    const body = new URLSearchParams({ v: VK_API_VERSION, ...params });
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${VK_API_BASE}/${method}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      }
    );
    this.checkVkError(data);
    return data?.response ?? {};
  }

  private buildAuthorMap(response: any) {
    const map = new Map<string, { name: string; handle?: string; avatar?: string }>();
    for (const p of response?.profiles ?? []) {
      map.set(String(p.id), {
        name: [p.first_name, p.last_name].filter(Boolean).join(' ') || String(p.id),
        handle: p.screen_name ?? undefined,
        avatar: p.photo_100 ?? undefined,
      });
    }
    for (const g of response?.groups ?? []) {
      map.set(String(-Math.abs(Number(g.id))), {
        name: g.name ?? String(g.id),
        handle: g.screen_name ?? undefined,
        avatar: g.photo_100 ?? undefined,
      });
    }
    return map;
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    const parsed = parseVkObjectId(post.externalPostId);
    if (!parsed) {
      return {
        comments: [],
        hasMore: false,
        message: `Не удалось разобрать идентификатор публикации VK: ${post.externalPostId}`,
      };
    }

    const offset = params?.cursor ? Number(params.cursor) : 0;
    const count = Math.min(100, params?.limit ?? 50);
    const isVideo = parsed.kind === 'video';
    const response = await this.callVk(
      isVideo ? 'video.getComments' : 'wall.getComments',
      {
        access_token: auth.accessToken,
        owner_id: parsed.ownerId,
        [isVideo ? 'video_id' : 'post_id']: parsed.itemId,
        need_likes: '1',
        extended: '1',
        thread_items_count: '10',
        offset: String(offset),
        count: String(count),
      }
    );

    const authors = this.buildAuthorMap(response);
    const ownerGroupId = `-${Math.abs(Number(parsed.ownerId))}`;
    const comments: RemoteCommentItem[] = [];

    const mapItem = (raw: any, threadId: string, parentId?: string | null): RemoteCommentItem => {
      const fromId = String(raw?.from_id ?? '');
      const author = authors.get(fromId);
      const isOwner =
        fromId === String(auth.internalId) ||
        fromId === ownerGroupId ||
        fromId === parsed.ownerId;
      return {
        externalCommentId: String(raw?.id ?? ''),
        externalThreadId: threadId,
        parentExternalCommentId: parentId ?? null,
        authorExternalId: fromId,
        authorHandle: author?.handle ?? null,
        authorName: author?.name ?? fromId,
        authorAvatarUrl: author?.avatar ?? null,
        isChannelOwner: isOwner,
        bodyText: String(raw?.text ?? ''),
        remoteState: raw?.deleted ? 'DELETED' : 'VISIBLE',
        likeCount:
          typeof raw?.likes?.count === 'number' ? raw.likes.count : null,
        replyCount:
          typeof raw?.thread?.count === 'number' ? raw.thread.count : null,
        externalUrl: buildPlatformThreadUrl('vk', post.url, post.externalPostId),
        publishedAt: raw?.date ? new Date(Number(raw.date) * 1000) : new Date(),
        editedAt: null,
        rawMetadata: { kind: parsed.kind, ownerId: parsed.ownerId, itemId: parsed.itemId },
      };
    };

    for (const item of response?.items ?? []) {
      const threadId = String(item?.id ?? '');
      comments.push(mapItem(item, threadId));
      for (const reply of item?.thread?.items ?? []) {
        comments.push(mapItem(reply, threadId, threadId));
      }
    }

    const total = Number(response?.count ?? comments.length);
    const nextOffset = offset + (response?.items?.length ?? 0);
    return {
      comments,
      nextCursor: nextOffset < total ? String(nextOffset) : null,
      hasMore: nextOffset < total,
    };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const parsed = parseVkObjectId(req.externalPostId);
    if (!parsed) {
      throw new CommentProviderError(
        'temporary_failure',
        this.identifier,
        `Некорректный ID публикации VK: ${req.externalPostId}`
      );
    }
    const isVideo = parsed.kind === 'video';
    const fromGroup = parsed.ownerId.startsWith('-') ? '1' : '0';
    const response = await this.callVk(
      isVideo ? 'video.createComment' : 'wall.createComment',
      {
        access_token: auth.accessToken,
        owner_id: parsed.ownerId,
        [isVideo ? 'video_id' : 'post_id']: parsed.itemId,
        message: req.text,
        reply_to_comment: req.parentExternalCommentId,
        from_group: fromGroup,
        guid: req.idempotencyKey,
      }
    );

    const id = String(response?.comment_id ?? response ?? '');
    return {
      externalReplyId: id,
      externalReplyUrl: buildPlatformThreadUrl('vk', req.postUrl, req.externalPostId),
    };
  }

  async editOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string; text: string }
  ): Promise<CommentMutationResult> {
    const parsed = parseVkObjectId(params.externalPostId);
    if (!parsed) return { ok: false };
    await this.callVk(
      parsed.kind === 'video' ? 'video.editComment' : 'wall.editComment',
      {
        access_token: auth.accessToken,
        owner_id: parsed.ownerId,
        comment_id: params.externalCommentId,
        message: params.text,
      }
    );
    return { ok: true };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    const parsed = parseVkObjectId(params.externalPostId);
    if (!parsed) return { ok: false };
    await this.callVk(
      parsed.kind === 'video' ? 'video.deleteComment' : 'wall.deleteComment',
      {
        access_token: auth.accessToken,
        owner_id: parsed.ownerId,
        comment_id: params.externalCommentId,
      }
    );
    return { ok: true };
  }
}
