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

const LINKEDIN_API = 'https://api.linkedin.com/v2';

export class LinkedinCommentAdapter implements CommentProviderAdapter {
  readonly matrix;

  constructor(
    public readonly identifier: 'linkedin' | 'linkedin-page',
    private readonly fetchImpl: FetchLike = fetch
  ) {
    this.matrix = COMMENT_PROVIDER_MATRIX[identifier];
  }

  private headers(accessToken: string) {
    return {
      Authorization: `Bearer ${accessToken}`,
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
    };
  }

  private actorUrn(auth: CommentAdapterAuthContext): string {
    const clean = auth.internalId.trim();
    if (clean.startsWith('urn:li:')) return clean;
    return this.identifier === 'linkedin-page'
      ? `urn:li:organization:${clean}`
      : `urn:li:person:${clean}`;
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    if (this.identifier === 'linkedin') {
      return {
        comments: [],
        hasMore: false,
        unavailableReason: 'pending_provider_approval',
        message:
          'LinkedIn закрыл scope r_member_social для чтения комментариев личных профилей. Доступен ручной переход к посту и подготовка черновика.',
      };
    }

    const start = params?.cursor ? Number(params.cursor) : 0;
    const count = Math.min(50, params?.limit ?? 30);
    const url = new URL(
      `${LINKEDIN_API}/socialActions/${encodeURIComponent(post.externalPostId)}/comments`
    );
    url.searchParams.set('start', String(start));
    url.searchParams.set('count', String(count));

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: this.headers(auth.accessToken),
    });

    const ownerUrn = this.actorUrn(auth);
    const comments: RemoteCommentItem[] = (data?.elements ?? []).map((el: any): RemoteCommentItem => {
      const id = String(el?.$URN ?? el?.id ?? '');
      const actor = String(el?.actor ?? '');
      const created = el?.created?.time ? new Date(Number(el.created.time)) : new Date();
      return {
        externalCommentId: id,
        externalThreadId: String(el?.parentComment ?? id),
        parentExternalCommentId: el?.parentComment ? String(el.parentComment) : null,
        authorExternalId: actor,
        authorHandle: null,
        authorName: el?.actorName ?? actor,
        authorAvatarUrl: null,
        isChannelOwner: actor === ownerUrn,
        bodyText: String(el?.message?.text ?? ''),
        remoteState: 'VISIBLE',
        likeCount:
          typeof el?.likesSummary?.totalLikes === 'number'
            ? el.likesSummary.totalLikes
            : null,
        replyCount:
          typeof el?.commentsSummary?.totalFirstLevelComments === 'number'
            ? el.commentsSummary.totalFirstLevelComments
            : null,
        externalUrl: post.url ?? null,
        publishedAt: created,
        editedAt: null,
      };
    });

    const total = Number(data?.paging?.total ?? comments.length);
    const nextStart = start + comments.length;
    return {
      comments,
      nextCursor: nextStart < total ? String(nextStart) : null,
      hasMore: nextStart < total,
    };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    if (!req.externalPostId) {
      throw new CommentProviderError(
        'temporary_failure',
        this.identifier,
        'Не указан URN публикации LinkedIn.'
      );
    }

    const actor = this.actorUrn(auth);
    const url = `${LINKEDIN_API}/socialActions/${encodeURIComponent(req.externalPostId)}/comments`;
    const body: Record<string, unknown> = {
      actor,
      object: req.externalPostId,
      message: { text: req.text },
    };
    if (req.parentExternalCommentId && req.parentExternalCommentId !== req.externalPostId) {
      body.parentComment = req.parentExternalCommentId;
    }

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      method: 'POST',
      headers: this.headers(auth.accessToken),
      body: JSON.stringify(body),
    });

    return {
      externalReplyId: String(data?.$URN ?? data?.id ?? ''),
      externalReplyUrl: req.postUrl ?? null,
    };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    if (this.identifier === 'linkedin') {
      return { ok: false };
    }
    const actor = this.actorUrn(auth);
    const commentId = params.externalCommentId.split(':').pop() ?? params.externalCommentId;
    const url = new URL(
      `${LINKEDIN_API}/socialActions/${encodeURIComponent(params.externalPostId)}/comments/${encodeURIComponent(commentId)}`
    );
    url.searchParams.set('actor', actor);
    await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      method: 'DELETE',
      headers: this.headers(auth.accessToken),
    });
    return { ok: true };
  }
}
