import { COMMENT_PROVIDER_MATRIX } from '../comment-provider.matrix';
import { getSsrfSafeDispatcher } from '@contentfactory/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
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

  private connection(auth: CommentAdapterAuthContext) {
    // WordpressProvider stores the original base64 JSON connection form and
    // an internal ID consisting of the domain and numeric WordPress user ID.
    try {
      const credentials = JSON.parse(Buffer.from(auth.accessToken, 'base64').toString('utf8')) as {
        domain?: unknown;
        username?: unknown;
        password?: unknown;
      } | null;
      if (
        typeof credentials?.domain !== 'string' ||
        typeof credentials.username !== 'string' ||
        !credentials.username.trim() ||
        credentials.username.includes(':') ||
        typeof credentials.password !== 'string' ||
        !credentials.password.trim()
      ) throw new Error('Invalid credentials');
      const domain = credentials.domain.trim().replace(/\/+$/, '');
      const url = new URL(domain);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error('Invalid site URL');
      }
      const ownerId = /(?:^|_)(\d+)$/.exec(auth.internalId)?.[1];
      if (!ownerId) throw new Error('Invalid WordPress user ID');
      const options: RequestInit & { dispatcher: ReturnType<typeof getSsrfSafeDispatcher> } = {
        headers: {
          Authorization: `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`,
          'Content-Type': 'application/json',
        },
        dispatcher: getSsrfSafeDispatcher(),
      };
      return { domain, ownerId, options };
    } catch {
      throw new CommentProviderError(
        'disconnected',
        this.identifier,
        'Некорректное подключение WordPress. Переподключите сайт и пароль приложения.'
      );
    }
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    const page = params?.cursor ? Number(params.cursor) : 1;
    const perPage = Math.min(100, params?.limit ?? 50);
    const connection = this.connection(auth);
    const url = new URL(`${connection.domain}/wp-json/wp/v2/comments`);
    url.searchParams.set('post', post.externalPostId);
    url.searchParams.set('page', String(page));
    url.searchParams.set('per_page', String(perPage));
    url.searchParams.set('status', 'any');

    let totalPages: number | null = null;
    const fetchWithPagination: FetchLike = async (input, init) => {
      const response = await this.fetchImpl(input, init);
      const count = response.headers.get('x-wp-totalpages');
      if (count !== null && /^\d+$/.test(count) && Number.isSafeInteger(Number(count))) {
        totalPages = Number(count);
      }
      return response;
    };
    const data = await safeJsonFetch(fetchWithPagination, this.identifier, url.toString(), connection.options);

    const items = Array.isArray(data) ? data : [];
    const comments: RemoteCommentItem[] = items.map((c: any) => ({
      externalCommentId: String(c.id),
      externalThreadId: String(c.parent || c.id),
      parentExternalCommentId: c.parent ? String(c.parent) : null,
      authorExternalId: c.author ? String(c.author) : null,
      authorHandle: null,
      authorName: c.author_name ?? null,
      authorAvatarUrl: c.author_avatar_urls?.['48'] ?? null,
      isChannelOwner: String(c.author) === connection.ownerId,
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

    const hasMore = totalPages !== null ? page < totalPages : items.length === perPage;
    return {
      comments,
      nextCursor: hasMore ? String(page + 1) : null,
      hasMore,
    };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const connection = this.connection(auth);
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${connection.domain}/wp-json/wp/v2/comments`,
      {
        ...connection.options,
        method: 'POST',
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
    const connection = this.connection(auth);
    await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${connection.domain}/wp-json/wp/v2/comments/${encodeURIComponent(params.externalCommentId)}`,
      {
        ...connection.options,
        method: 'POST',
        body: JSON.stringify({ content: params.text }),
      }
    );
    return { ok: true };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    const connection = this.connection(auth);
    await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${connection.domain}/wp-json/wp/v2/comments/${encodeURIComponent(params.externalCommentId)}`,
      {
        ...connection.options,
        method: 'DELETE',
      }
    );
    return { ok: true };
  }

  async setHiddenState(
    auth: CommentAdapterAuthContext,
    params: { externalCommentId: string; hidden: boolean }
  ): Promise<CommentMutationResult> {
    const connection = this.connection(auth);
    await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${connection.domain}/wp-json/wp/v2/comments/${encodeURIComponent(params.externalCommentId)}`,
      {
        ...connection.options,
        method: 'POST',
        body: JSON.stringify({ status: params.hidden ? 'hold' : 'approved' }),
      }
    );
    return { ok: true };
  }
}
