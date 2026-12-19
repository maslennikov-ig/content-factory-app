import { META_GRAPH_API_VERSION } from '@contentfactory/nestjs-libraries/integrations/social/meta.constants';
import { COMMENT_PROVIDER_MATRIX } from '../comment-provider.matrix';
import {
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

const FB_GRAPH = 'https://graph.facebook.com';

export class FacebookCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'facebook';
  readonly matrix = COMMENT_PROVIDER_MATRIX.facebook;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private mapComment(
    raw: any,
    externalThreadId: string,
    pageId: string,
    postUrl?: string | null,
    parentId?: string | null
  ): RemoteCommentItem {
    const fromId = raw?.from?.id ? String(raw.from.id) : null;
    return {
      externalCommentId: String(raw?.id ?? ''),
      externalThreadId,
      parentExternalCommentId: parentId ?? null,
      authorExternalId: fromId,
      authorHandle: null,
      authorName: raw?.from?.name ?? null,
      authorAvatarUrl: null,
      isChannelOwner: Boolean(pageId && fromId === pageId),
      bodyText: String(raw?.message ?? ''),
      remoteState: raw?.is_hidden ? 'HIDDEN' : 'VISIBLE',
      likeCount: typeof raw?.like_count === 'number' ? raw.like_count : null,
      replyCount:
        typeof raw?.comment_count === 'number' ? raw.comment_count : null,
      externalUrl: raw?.permalink_url ?? postUrl ?? null,
      publishedAt: raw?.created_time ? new Date(raw.created_time) : new Date(),
      editedAt: null,
      rawMetadata: { isHidden: Boolean(raw?.is_hidden) },
    };
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    const url = new URL(
      `${FB_GRAPH}/${META_GRAPH_API_VERSION}/${encodeURIComponent(post.externalPostId)}/comments`
    );
    url.searchParams.set(
      'fields',
      'id,message,created_time,from{id,name},like_count,comment_count,is_hidden,permalink_url,comments{id,message,created_time,from{id,name},like_count,is_hidden,permalink_url}'
    );
    url.searchParams.set('limit', String(Math.min(50, params?.limit ?? 30)));
    url.searchParams.set('access_token', auth.accessToken);
    if (params?.cursor) url.searchParams.set('after', params.cursor);

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString());
    const comments: RemoteCommentItem[] = [];
    for (const item of data?.data ?? []) {
      const threadId = String(item?.id ?? '');
      comments.push(this.mapComment(item, threadId, auth.internalId, post.url));
      for (const reply of item?.comments?.data ?? []) {
        comments.push(
          this.mapComment(reply, threadId, auth.internalId, post.url, threadId)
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

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const targetId = req.externalThreadId || req.parentExternalCommentId;
    const url = `${FB_GRAPH}/${META_GRAPH_API_VERSION}/${encodeURIComponent(targetId)}/comments`;
    const body = new URLSearchParams({
      message: req.text,
      access_token: auth.accessToken,
    });
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    return {
      externalReplyId: String(data?.id ?? ''),
      externalReplyUrl: req.postUrl ?? null,
    };
  }

  async editOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string; text: string }
  ): Promise<CommentMutationResult> {
    const url = `${FB_GRAPH}/${META_GRAPH_API_VERSION}/${encodeURIComponent(params.externalCommentId)}`;
    const body = new URLSearchParams({
      message: params.text,
      access_token: auth.accessToken,
    });
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    return { ok: Boolean(data?.success !== false) };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    const url = new URL(
      `${FB_GRAPH}/${META_GRAPH_API_VERSION}/${encodeURIComponent(params.externalCommentId)}`
    );
    url.searchParams.set('access_token', auth.accessToken);
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      method: 'DELETE',
    });
    return { ok: Boolean(data?.success !== false) };
  }

  async setHiddenState(
    auth: CommentAdapterAuthContext,
    params: { externalCommentId: string; hidden: boolean }
  ): Promise<CommentMutationResult> {
    const url = `${FB_GRAPH}/${META_GRAPH_API_VERSION}/${encodeURIComponent(params.externalCommentId)}`;
    const body = new URLSearchParams({
      is_hidden: params.hidden ? 'true' : 'false',
      access_token: auth.accessToken,
    });
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    return { ok: Boolean(data?.success !== false) };
  }
}
