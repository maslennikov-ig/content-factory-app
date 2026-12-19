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

const THREADS_GRAPH = 'https://graph.threads.net/v1.0';

export class ThreadsCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'threads';
  readonly matrix = COMMENT_PROVIDER_MATRIX.threads;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private mapReply(
    raw: any,
    ownerHandle: string | null | undefined,
    postUrl?: string | null
  ): RemoteCommentItem {
    const username = raw?.username ?? null;
    const isOwner = Boolean(
      raw?.is_reply_owned_by_me ||
        (ownerHandle &&
          username &&
          username.toLowerCase() === ownerHandle.replace(/^@/, '').toLowerCase())
    );
    const hidden = raw?.hide_status && raw.hide_status !== 'NOT_HUSHED';
    const id = String(raw?.id ?? '');
    const repliedToId = raw?.replied_to?.id ? String(raw.replied_to.id) : null;
    return {
      externalCommentId: id,
      externalThreadId: raw?.root_post?.id ? `${raw.root_post.id}:${id}` : id,
      parentExternalCommentId: repliedToId,
      authorExternalId: username,
      authorHandle: username,
      authorName: username,
      authorAvatarUrl: null,
      isChannelOwner: isOwner,
      bodyText: String(raw?.text ?? ''),
      remoteState: hidden ? 'HIDDEN' : 'VISIBLE',
      likeCount: null,
      replyCount: null,
      externalUrl: raw?.permalink ?? postUrl ?? null,
      publishedAt: raw?.timestamp ? new Date(raw.timestamp) : new Date(),
      editedAt: null,
      rawMetadata: {
        hideStatus: raw?.hide_status ?? null,
        hasReplies: Boolean(raw?.has_replies),
      },
    };
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    const url = new URL(
      `${THREADS_GRAPH}/${encodeURIComponent(post.externalPostId)}/conversation`
    );
    url.searchParams.set(
      'fields',
      'id,text,timestamp,username,permalink,hide_status,is_reply_owned_by_me,has_replies,root_post,replied_to'
    );
    url.searchParams.set('reverse', 'false');
    url.searchParams.set('limit', String(Math.min(50, params?.limit ?? 30)));
    url.searchParams.set('access_token', auth.accessToken);
    if (params?.cursor) url.searchParams.set('after', params.cursor);

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString());
    const comments = (data?.data ?? []).map((item: any) =>
      this.mapReply(item, auth.profile, post.url)
    );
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
    // Threads requires a 2-step container creation + publish flow.
    const createUrl = new URL(
      `${THREADS_GRAPH}/${encodeURIComponent(auth.internalId)}/threads`
    );
    createUrl.searchParams.set('media_type', 'TEXT');
    createUrl.searchParams.set('text', req.text);
    createUrl.searchParams.set('reply_to_id', req.parentExternalCommentId);
    createUrl.searchParams.set('access_token', auth.accessToken);

    const container = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      createUrl.toString(),
      { method: 'POST' }
    );
    const creationId = String(container?.id ?? '');

    const publishUrl = new URL(
      `${THREADS_GRAPH}/${encodeURIComponent(auth.internalId)}/threads_publish`
    );
    publishUrl.searchParams.set('creation_id', creationId);
    publishUrl.searchParams.set('access_token', auth.accessToken);

    const published = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      publishUrl.toString(),
      { method: 'POST' }
    );
    return {
      externalReplyId: String(published?.id ?? ''),
      externalReplyUrl: req.postUrl ?? null,
    };
  }

  async setHiddenState(
    auth: CommentAdapterAuthContext,
    params: { externalCommentId: string; hidden: boolean }
  ): Promise<CommentMutationResult> {
    const url = new URL(
      `${THREADS_GRAPH}/${encodeURIComponent(params.externalCommentId)}/manage_reply`
    );
    url.searchParams.set('hide', params.hidden ? 'true' : 'false');
    url.searchParams.set('access_token', auth.accessToken);
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      method: 'POST',
    });
    return { ok: Boolean(data?.success !== false) };
  }
}
