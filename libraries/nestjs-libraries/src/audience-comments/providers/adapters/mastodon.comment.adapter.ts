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

function stripHtml(html: string): string {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .trim();
}

export class MastodonCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'mastodon';
  readonly matrix = COMMENT_PROVIDER_MATRIX.mastodon;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private instanceUrl(auth: CommentAdapterAuthContext): string {
    const raw = auth.customInstanceDetails || process.env.MASTODON_URL || 'https://mastodon.social';
    return raw.replace(/\/+$/, '');
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef
  ): Promise<ListCommentsResult> {
    const url = `${this.instanceUrl(auth)}/api/v1/statuses/${encodeURIComponent(post.externalPostId)}/context`;
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });

    const comments: RemoteCommentItem[] = (data?.descendants ?? []).map((s: any) => ({
      externalCommentId: String(s.id),
      externalThreadId: String(s.in_reply_to_id ?? s.id),
      parentExternalCommentId: s.in_reply_to_id ? String(s.in_reply_to_id) : post.externalPostId,
      authorExternalId: s?.account?.id ? String(s.account.id) : null,
      authorHandle: s?.account?.acct ?? null,
      authorName: s?.account?.display_name || s?.account?.username || null,
      authorAvatarUrl: s?.account?.avatar ?? null,
      isChannelOwner: Boolean(auth.internalId && String(s?.account?.id) === auth.internalId),
      isBotOrAutomated: Boolean(s?.account?.bot),
      bodyText: stripHtml(s.content ?? ''),
      remoteState: s.edited_at ? 'EDITED' : 'VISIBLE',
      likeCount: typeof s.favourites_count === 'number' ? s.favourites_count : null,
      replyCount: typeof s.replies_count === 'number' ? s.replies_count : null,
      externalUrl: s.url ?? post.url ?? null,
      publishedAt: s.created_at ? new Date(s.created_at) : new Date(),
      editedAt: s.edited_at ? new Date(s.edited_at) : null,
    }));

    return { comments, hasMore: false };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${this.instanceUrl(auth)}/api/v1/statuses`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': req.idempotencyKey,
        },
        body: JSON.stringify({
          status: req.text,
          in_reply_to_id: req.parentExternalCommentId,
        }),
      }
    );
    return {
      externalReplyId: String(data?.id ?? ''),
      externalReplyUrl: data?.url ?? req.postUrl ?? null,
    };
  }

  async editOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string; text: string }
  ): Promise<CommentMutationResult> {
    await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${this.instanceUrl(auth)}/api/v1/statuses/${encodeURIComponent(params.externalCommentId)}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: params.text }),
      }
    );
    return { ok: true };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${this.instanceUrl(auth)}/api/v1/statuses/${encodeURIComponent(params.externalCommentId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${auth.accessToken}` },
      }
    );
    return { ok: true };
  }
}
