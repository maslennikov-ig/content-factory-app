import { COMMENT_PROVIDER_MATRIX } from '../comment-provider.matrix';
import {
  CommentProviderError,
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

function stripWpHtml(html: string): string {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .trim();
}

export class WordpressCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'wordpress';
  readonly matrix = COMMENT_PROVIDER_MATRIX.wordpress;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private resolveBaseUrl(auth: CommentAdapterAuthContext): string {
    const raw = auth.customInstanceDetails || auth.profile || '';
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      return raw.replace(/\/+$/, '');
    }
    throw new CommentProviderError(
      'disconnected',
      this.identifier,
      'Не указан URL сайта WordPress для чтения комментариев.'
    );
  }

  private headers(auth: CommentAdapterAuthContext) {
    return {
      Authorization: auth.accessToken.includes(':')
        ? `Basic ${Buffer.from(auth.accessToken).toString('base64')}`
        : `Bearer ${auth.accessToken}`,
      'Content-Type': 'application/json',
    };
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    const page = params?.cursor ? Number(params.cursor) : 1;
    const perPage = Math.min(100, params?.limit ?? 50);
    const url = new URL(`${this.resolveBaseUrl(auth)}/wp-json/wp/v2/comments`);
    url.searchParams.set('post', post.externalPostId);
    url.searchParams.set('page', String(page));
    url.searchParams.set('per_page', String(perPage));
    url.searchParams.set('status', 'any');

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: this.headers(auth),
    });

    const items = Array.isArray(data) ? data : [];
    const comments: RemoteCommentItem[] = items.map((c: any) => ({
      externalCommentId: String(c.id),
      externalThreadId: String(c.parent || c.id),
      parentExternalCommentId: c.parent ? String(c.parent) : null,
      authorExternalId: c.author ? String(c.author) : null,
      authorHandle: null,
      authorName: c.author_name ?? null,
      authorAvatarUrl: c.author_avatar_urls?.['48'] ?? null,
      isChannelOwner: Boolean(auth.internalId && String(c.author) === auth.internalId),
      bodyText: stripWpHtml(c?.content?.rendered ?? c?.content?.raw ?? ''),
      remoteState:
        c.status === 'trash'
          ? 'DELETED'
          : c.status === 'hold' || c.status === 'spam'
          ? 'HIDDEN'
          : 'VISIBLE',
      likeCount: null,
      replyCount: null,
      externalUrl: c.link ?? post.url ?? null,
      publishedAt: c.date_gmt ? new Date(`${c.date_gmt}Z`) : new Date(),
      editedAt: null,
      rawMetadata: { status: c.status },
    }));

    return {
      comments,
      nextCursor: items.length === perPage ? String(page + 1) : null,
      hasMore: items.length === perPage,
    };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${this.resolveBaseUrl(auth)}/wp-json/wp/v2/comments`,
      {
        method: 'POST',
        headers: this.headers(auth),
        body: JSON.stringify({
          post: Number(req.externalPostId),
          parent: Number(req.parentExternalCommentId) || 0,
          content: req.text,
        }),
      }
    );
    return {
      externalReplyId: String(data?.id ?? ''),
      externalReplyUrl: data?.link ?? req.postUrl ?? null,
    };
  }

  async editOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string; text: string }
  ): Promise<CommentMutationResult> {
    await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${this.resolveBaseUrl(auth)}/wp-json/wp/v2/comments/${encodeURIComponent(params.externalCommentId)}`,
      {
        method: 'POST',
        headers: this.headers(auth),
        body: JSON.stringify({ content: params.text }),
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
      `${this.resolveBaseUrl(auth)}/wp-json/wp/v2/comments/${encodeURIComponent(params.externalCommentId)}`,
      {
        method: 'DELETE',
        headers: this.headers(auth),
      }
    );
    return { ok: true };
  }

  async setHiddenState(
    auth: CommentAdapterAuthContext,
    params: { externalCommentId: string; hidden: boolean }
  ): Promise<CommentMutationResult> {
    await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${this.resolveBaseUrl(auth)}/wp-json/wp/v2/comments/${encodeURIComponent(params.externalCommentId)}`,
      {
        method: 'POST',
        headers: this.headers(auth),
        body: JSON.stringify({ status: params.hidden ? 'hold' : 'approved' }),
      }
    );
    return { ok: true };
  }
}
