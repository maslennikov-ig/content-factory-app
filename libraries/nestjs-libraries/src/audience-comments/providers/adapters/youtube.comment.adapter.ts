import { COMMENT_PROVIDER_MATRIX } from '../comment-provider.matrix';
import {
  buildPlatformThreadUrl,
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

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';

export class YoutubeCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'youtube';
  readonly matrix = COMMENT_PROVIDER_MATRIX.youtube;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private authHeaders(accessToken: string) {
    return {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    };
  }

  private mapCommentResource(
    raw: any,
    externalPostId: string,
    externalThreadId: string,
    ownerChannelId: string,
    postUrl?: string | null,
    parentId?: string | null
  ): RemoteCommentItem {
    const snippet = raw?.snippet ?? {};
    const authorChannelId = snippet?.authorChannelId?.value ?? null;
    const isOwner = Boolean(ownerChannelId && authorChannelId === ownerChannelId);
    const publishedAt = snippet?.publishedAt
      ? new Date(snippet.publishedAt)
      : new Date();
    const updatedAt = snippet?.updatedAt ? new Date(snippet.updatedAt) : null;
    const isEdited =
      updatedAt && updatedAt.getTime() - publishedAt.getTime() > 2000;

    return {
      externalCommentId: String(raw?.id ?? ''),
      externalThreadId,
      parentExternalCommentId: parentId ?? snippet?.parentId ?? null,
      authorExternalId: authorChannelId,
      authorHandle: snippet?.authorDisplayName ?? null,
      authorName: snippet?.authorDisplayName ?? null,
      authorAvatarUrl: snippet?.authorProfileImageUrl ?? null,
      isChannelOwner: isOwner,
      bodyText: String(snippet?.textOriginal ?? snippet?.textDisplay ?? ''),
      remoteState: isEdited ? 'EDITED' : 'VISIBLE',
      likeCount:
        typeof snippet?.likeCount === 'number' ? snippet.likeCount : null,
      replyCount: null,
      externalUrl: buildPlatformThreadUrl(
        'youtube',
        postUrl,
        externalPostId,
        String(raw?.id ?? '')
      ),
      publishedAt,
      editedAt: isEdited ? updatedAt : null,
      rawMetadata: {
        videoId: externalPostId,
        moderationStatus: snippet?.moderationStatus ?? null,
      },
    };
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    const url = new URL(`${YOUTUBE_API_BASE}/commentThreads`);
    url.searchParams.set('part', 'snippet,replies');
    url.searchParams.set('videoId', post.externalPostId);
    url.searchParams.set('textFormat', 'plainText');
    url.searchParams.set('order', 'time');
    url.searchParams.set('maxResults', String(Math.min(100, params?.limit ?? 50)));
    if (params?.cursor) {
      url.searchParams.set('pageToken', params.cursor);
    }

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: this.authHeaders(auth.accessToken),
    });

    const comments: RemoteCommentItem[] = [];
    for (const thread of data?.items ?? []) {
      const threadId = String(thread?.id ?? '');
      const top = thread?.snippet?.topLevelComment;
      if (top) {
        const mapped = this.mapCommentResource(
          top,
          post.externalPostId,
          threadId,
          auth.internalId,
          post.url
        );
        mapped.replyCount =
          typeof thread?.snippet?.totalReplyCount === 'number'
            ? thread.snippet.totalReplyCount
            : null;
        comments.push(mapped);
      }
      for (const reply of thread?.replies?.comments ?? []) {
        comments.push(
          this.mapCommentResource(
            reply,
            post.externalPostId,
            threadId,
            auth.internalId,
            post.url,
            top?.id ? String(top.id) : threadId
          )
        );
      }
    }

    return {
      comments,
      nextCursor: data?.nextPageToken ?? null,
      hasMore: Boolean(data?.nextPageToken),
      quotaUnitsUsed: 1,
    };
  }

  async listThread(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    externalThreadId: string
  ): Promise<ListCommentsResult> {
    const url = new URL(`${YOUTUBE_API_BASE}/comments`);
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('parentId', externalThreadId);
    url.searchParams.set('textFormat', 'plainText');
    url.searchParams.set('maxResults', '100');

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: this.authHeaders(auth.accessToken),
    });

    const comments = (Array.isArray(data?.items) ? data.items : []).map((item: any) =>
      this.mapCommentResource(
        item,
        post.externalPostId,
        externalThreadId,
        auth.internalId,
        post.url,
        externalThreadId
      )
    );
    return {
      comments,
      nextCursor: data?.nextPageToken ?? null,
      hasMore: !Array.isArray(data?.items) || Boolean(data?.nextPageToken),
      quotaUnitsUsed: 1,
    };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const parentId = req.externalThreadId || req.parentExternalCommentId;
    if (!parentId) {
      throw new CommentProviderError(
        'temporary_failure',
        this.identifier,
        'Не указан parentId для ответа на комментарий YouTube.'
      );
    }

    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${YOUTUBE_API_BASE}/comments?part=snippet`,
      {
        method: 'POST',
        headers: this.authHeaders(auth.accessToken),
        body: JSON.stringify({
          snippet: {
            parentId,
            textOriginal: req.text,
          },
        }),
      }
    );

    const externalReplyId = String(data?.id ?? '');
    return {
      externalReplyId,
      externalReplyUrl: buildPlatformThreadUrl(
        'youtube',
        req.postUrl,
        req.externalPostId,
        externalReplyId
      ),
      quotaUnitsUsed: 50,
    };
  }

  async editOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string; text: string }
  ): Promise<CommentMutationResult> {
    await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${YOUTUBE_API_BASE}/comments?part=snippet`,
      {
        method: 'PUT',
        headers: this.authHeaders(auth.accessToken),
        body: JSON.stringify({
          id: params.externalCommentId,
          snippet: {
            textOriginal: params.text,
          },
        }),
      }
    );
    return { ok: true, quotaUnitsUsed: 50 };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    const url = new URL(`${YOUTUBE_API_BASE}/comments`);
    url.searchParams.set('id', params.externalCommentId);
    await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      method: 'DELETE',
      headers: this.authHeaders(auth.accessToken),
    });
    return { ok: true, quotaUnitsUsed: 50 };
  }

  async setHiddenState(
    auth: CommentAdapterAuthContext,
    params: { externalCommentId: string; hidden: boolean }
  ): Promise<CommentMutationResult> {
    const url = new URL(`${YOUTUBE_API_BASE}/comments/setModerationStatus`);
    url.searchParams.set('id', params.externalCommentId);
    url.searchParams.set(
      'moderationStatus',
      params.hidden ? 'rejected' : 'published'
    );
    await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      method: 'POST',
      headers: this.authHeaders(auth.accessToken),
    });
    return { ok: true, quotaUnitsUsed: 50 };
  }
}
