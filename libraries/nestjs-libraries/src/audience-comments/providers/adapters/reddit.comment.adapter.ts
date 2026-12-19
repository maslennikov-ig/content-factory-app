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

const REDDIT_OAUTH = 'https://oauth.reddit.com';

export class RedditCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'reddit';
  readonly matrix = COMMENT_PROVIDER_MATRIX.reddit;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private headers(accessToken: string) {
    return {
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': 'ContentFactory/1.0 (AudienceComments)',
    };
  }

  private flattenTree(
    children: any[],
    ownerHandle: string | null | undefined,
    externalPostId: string,
    parentThreadId: string | null,
    postUrl: string | null | undefined,
    out: RemoteCommentItem[]
  ) {
    for (const child of children ?? []) {
      if (child?.kind !== 't1' || !child?.data) continue;
      const d = child.data;
      const id = String(d.name ?? `t1_${d.id}`);
      const threadId = parentThreadId ?? id;
      const author = String(d.author ?? '[deleted]');
      const isDeleted = d.body === '[deleted]' || d.body === '[removed]';
      out.push({
        externalCommentId: id,
        externalThreadId: threadId,
        parentExternalCommentId: d.parent_id ? String(d.parent_id) : null,
        authorExternalId: d.author_fullname ?? author,
        authorHandle: author,
        authorName: author,
        authorAvatarUrl: null,
        isChannelOwner: Boolean(
          ownerHandle &&
            author.toLowerCase() === ownerHandle.replace(/^u\//, '').toLowerCase()
        ),
        isBotOrAutomated: author.toLowerCase() === 'automoderator',
        bodyText: String(d.body ?? ''),
        remoteState: isDeleted ? 'DELETED' : d.edited ? 'EDITED' : 'VISIBLE',
        likeCount: typeof d.ups === 'number' ? d.ups : null,
        replyCount: null,
        externalUrl: d.permalink
          ? `https://www.reddit.com${d.permalink}`
          : buildPlatformThreadUrl('reddit', postUrl, externalPostId),
        publishedAt: d.created_utc ? new Date(Number(d.created_utc) * 1000) : new Date(),
        editedAt: typeof d.edited === 'number' ? new Date(d.edited * 1000) : null,
      });
      if (d.replies?.data?.children) {
        this.flattenTree(
          d.replies.data.children,
          ownerHandle,
          externalPostId,
          threadId,
          postUrl,
          out
        );
      }
    }
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef
  ): Promise<ListCommentsResult> {
    const articleId = post.externalPostId.replace(/^t3_/, '');
    const url = `${REDDIT_OAUTH}/comments/${encodeURIComponent(articleId)}.json?raw_json=1&limit=100`;
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      headers: this.headers(auth.accessToken),
    });

    const comments: RemoteCommentItem[] = [];
    const listing = Array.isArray(data) ? data[1] : null;
    this.flattenTree(
      listing?.data?.children ?? [],
      auth.profile ?? auth.name,
      post.externalPostId,
      null,
      post.url,
      comments
    );

    return { comments, hasMore: false };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const thingId = req.parentExternalCommentId.startsWith('t1_') ||
      req.parentExternalCommentId.startsWith('t3_')
      ? req.parentExternalCommentId
      : `t1_${req.parentExternalCommentId}`;
    const body = new URLSearchParams({
      api_type: 'json',
      thing_id: thingId,
      text: req.text,
    });
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${REDDIT_OAUTH}/api/comment`,
      {
        method: 'POST',
        headers: {
          ...this.headers(auth.accessToken),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      }
    );
    const created = data?.json?.data?.things?.[0]?.data;
    return {
      externalReplyId: String(created?.name ?? created?.id ?? ''),
      externalReplyUrl: created?.permalink
        ? `https://www.reddit.com${created.permalink}`
        : req.postUrl ?? null,
    };
  }

  async editOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string; text: string }
  ): Promise<CommentMutationResult> {
    const thingId = params.externalCommentId.startsWith('t1_')
      ? params.externalCommentId
      : `t1_${params.externalCommentId}`;
    const body = new URLSearchParams({
      api_type: 'json',
      thing_id: thingId,
      text: params.text,
    });
    await safeJsonFetch(this.fetchImpl, this.identifier, `${REDDIT_OAUTH}/api/editusertext`, {
      method: 'POST',
      headers: {
        ...this.headers(auth.accessToken),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    return { ok: true };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    const thingId = params.externalCommentId.startsWith('t1_')
      ? params.externalCommentId
      : `t1_${params.externalCommentId}`;
    const body = new URLSearchParams({ id: thingId });
    await safeJsonFetch(this.fetchImpl, this.identifier, `${REDDIT_OAUTH}/api/del`, {
      method: 'POST',
      headers: {
        ...this.headers(auth.accessToken),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    return { ok: true };
  }
}
