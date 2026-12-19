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

const X_API_BASE = 'https://api.x.com/2';

export class XCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'x';
  readonly matrix = COMMENT_PROVIDER_MATRIX.x;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private headers(accessToken: string) {
    return {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    };
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    const url = new URL(`${X_API_BASE}/tweets/search/recent`);
    url.searchParams.set('query', `conversation_id:${post.externalPostId}`);
    url.searchParams.set('max_results', String(Math.min(100, Math.max(10, params?.limit ?? 30))));
    url.searchParams.set('tweet.fields', 'author_id,created_at,conversation_id,in_reply_to_user_id,referenced_tweets,public_metrics');
    url.searchParams.set('expansions', 'author_id');
    url.searchParams.set('user.fields', 'username,name,profile_image_url');
    if (params?.cursor) url.searchParams.set('next_token', params.cursor);

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: this.headers(auth.accessToken),
    });

    const users = new Map<string, any>();
    for (const u of data?.includes?.users ?? []) {
      users.set(String(u.id), u);
    }

    const comments: RemoteCommentItem[] = (data?.data ?? [])
      .filter((t: any) => String(t.id) !== post.externalPostId)
      .map((t: any): RemoteCommentItem => {
        const user = users.get(String(t.author_id));
        const repliedTo = (t?.referenced_tweets ?? []).find(
          (r: any) => r.type === 'replied_to'
        );
        return {
          externalCommentId: String(t.id),
          externalThreadId: String(t.conversation_id ?? post.externalPostId),
          parentExternalCommentId: repliedTo?.id ? String(repliedTo.id) : post.externalPostId,
          authorExternalId: t.author_id ? String(t.author_id) : null,
          authorHandle: user?.username ?? null,
          authorName: user?.name ?? user?.username ?? null,
          authorAvatarUrl: user?.profile_image_url ?? null,
          isChannelOwner: Boolean(auth.internalId && String(t.author_id) === auth.internalId),
          bodyText: String(t.text ?? ''),
          remoteState: 'VISIBLE',
          likeCount:
            typeof t?.public_metrics?.like_count === 'number'
              ? t.public_metrics.like_count
              : null,
          replyCount:
            typeof t?.public_metrics?.reply_count === 'number'
              ? t.public_metrics.reply_count
              : null,
          externalUrl: user?.username
            ? `https://x.com/${user.username}/status/${t.id}`
            : post.url ?? null,
          publishedAt: t.created_at ? new Date(t.created_at) : new Date(),
          editedAt: null,
        };
      });

    return {
      comments,
      nextCursor: data?.meta?.next_token ?? null,
      hasMore: Boolean(data?.meta?.next_token),
    };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, `${X_API_BASE}/tweets`, {
      method: 'POST',
      headers: this.headers(auth.accessToken),
      body: JSON.stringify({
        text: req.text,
        reply: {
          in_reply_to_tweet_id: req.parentExternalCommentId,
        },
      }),
    });
    const id = String(data?.data?.id ?? '');
    return {
      externalReplyId: id,
      externalReplyUrl: id && auth.profile ? `https://x.com/${auth.profile}/status/${id}` : req.postUrl ?? null,
    };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${X_API_BASE}/tweets/${encodeURIComponent(params.externalCommentId)}`,
      {
        method: 'DELETE',
        headers: this.headers(auth.accessToken),
      }
    );
    return { ok: Boolean(data?.data?.deleted !== false) };
  }
}
