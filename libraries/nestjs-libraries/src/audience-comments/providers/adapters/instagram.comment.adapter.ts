import { META_GRAPH_API_VERSION } from '@contentfactory/nestjs-libraries/integrations/social/meta.constants';
import { COMMENT_PROVIDER_MATRIX } from '../comment-provider.matrix';
import {
  buildPlatformThreadUrl,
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

/**
 * Supports BOTH Instagram account types:
 * - `instagram` (Facebook Login / Business Portfolio) via `graph.facebook.com`
 * - `instagram-standalone` (Instagram Login) via `graph.instagram.com`
 */
export class InstagramCommentAdapter implements CommentProviderAdapter {
  readonly matrix;
  private readonly host: string;

  constructor(
    public readonly identifier: 'instagram' | 'instagram-standalone',
    private readonly fetchImpl: FetchLike = fetch
  ) {
    this.matrix = COMMENT_PROVIDER_MATRIX[identifier];
    this.host =
      identifier === 'instagram-standalone'
        ? 'https://graph.instagram.com'
        : 'https://graph.facebook.com';
  }

  private mapComment(
    raw: any,
    externalThreadId: string,
    ownerId: string,
    ownerHandle: string | null | undefined,
    postUrl?: string | null,
    parentId?: string | null
  ): RemoteCommentItem {
    const fromId = raw?.from?.id ? String(raw.from.id) : null;
    const username = raw?.from?.username ?? raw?.username ?? null;
    const isOwner = Boolean(
      (ownerId && fromId === ownerId) ||
        (ownerHandle &&
          username &&
          username.toLowerCase() === ownerHandle.replace(/^@/, '').toLowerCase())
    );
    const hidden = Boolean(raw?.hidden);
    return {
      externalCommentId: String(raw?.id ?? ''),
      externalThreadId,
      parentExternalCommentId: parentId ?? null,
      authorExternalId: fromId,
      authorHandle: username,
      authorName: username,
      authorAvatarUrl: null,
      isChannelOwner: isOwner,
      bodyText: String(raw?.text ?? ''),
      remoteState: hidden ? 'HIDDEN' : 'VISIBLE',
      likeCount: typeof raw?.like_count === 'number' ? raw.like_count : null,
      replyCount: Array.isArray(raw?.replies?.data)
        ? raw.replies.data.length
        : null,
      externalUrl: buildPlatformThreadUrl(this.identifier, postUrl),
      publishedAt: raw?.timestamp ? new Date(raw.timestamp) : new Date(),
      editedAt: null,
      rawMetadata: { hidden, accountType: this.identifier },
    };
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    const url = new URL(
      `${this.host}/${META_GRAPH_API_VERSION}/${encodeURIComponent(post.externalPostId)}/comments`
    );
    url.searchParams.set(
      'fields',
      'id,text,timestamp,username,from{id,username},like_count,hidden,replies{id,text,timestamp,username,from{id,username},like_count,hidden}'
    );
    url.searchParams.set('limit', String(Math.min(50, params?.limit ?? 30)));
    if (params?.cursor) {
      url.searchParams.set('after', params.cursor);
    }

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: {Authorization: 'Bearer ' + auth.accessToken}, redirect: 'error',
    });
    const comments: RemoteCommentItem[] = [];
    for (const item of data?.data ?? []) {
      const threadId = String(item?.id ?? '');
      comments.push(
        this.mapComment(item, threadId, auth.internalId, auth.profile, post.url)
      );
      for (const reply of item?.replies?.data ?? []) {
        comments.push(
          this.mapComment(
            reply,
            threadId,
            auth.internalId,
            auth.profile,
            post.url,
            threadId
          )
        );
      }
    }

    const nextCursor = data?.paging?.cursors?.after ?? null;
    return {
      comments,
      nextCursor,
      hasMore: Boolean(data?.paging?.next && nextCursor),
    };
  }

  async listThread(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    externalThreadId: string
  ): Promise<ListCommentsResult> {
    const url = new URL(
      `${this.host}/${META_GRAPH_API_VERSION}/${encodeURIComponent(externalThreadId)}/replies`
    );
    url.searchParams.set(
      'fields',
      'id,text,timestamp,username,from{id,username},like_count,hidden'
    );

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: {Authorization: 'Bearer ' + auth.accessToken}, redirect: 'error',
    });
    const comments = (Array.isArray(data?.data) ? data.data : []).map((reply: any) =>
      this.mapComment(
        reply,
        externalThreadId,
        auth.internalId,
        auth.profile,
        post.url,
        externalThreadId
      )
    );
    return {
      comments,
      nextCursor: data?.paging?.next ? data?.paging?.cursors?.after ?? null : null,
      hasMore: !Array.isArray(data?.data) || Boolean(data?.paging?.next),
    };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const targetId = req.externalThreadId || req.parentExternalCommentId;
    const url = new URL(
      `${this.host}/${META_GRAPH_API_VERSION}/${encodeURIComponent(targetId)}/replies`
    );
    url.searchParams.set('message', req.text);

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: {Authorization: 'Bearer ' + auth.accessToken}, redirect: 'error',
      method: 'POST',
    });
    return {
      externalReplyId: String(data?.id ?? ''),
      externalReplyUrl: req.postUrl ?? null,
    };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    const url = new URL(
      `${this.host}/${META_GRAPH_API_VERSION}/${encodeURIComponent(params.externalCommentId)}`
    );
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: {Authorization: 'Bearer ' + auth.accessToken}, redirect: 'error',
      method: 'DELETE',
    });
    return { ok: Boolean(data?.success !== false) };
  }

  async setHiddenState(
    auth: CommentAdapterAuthContext,
    params: { externalCommentId: string; hidden: boolean }
  ): Promise<CommentMutationResult> {
    const url = new URL(
      `${this.host}/${META_GRAPH_API_VERSION}/${encodeURIComponent(params.externalCommentId)}`
    );
    url.searchParams.set('hide', params.hidden ? 'true' : 'false');
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: {Authorization: 'Bearer ' + auth.accessToken}, redirect: 'error',
      method: 'POST',
    });
    return { ok: Boolean(data?.success !== false) };
  }
}
