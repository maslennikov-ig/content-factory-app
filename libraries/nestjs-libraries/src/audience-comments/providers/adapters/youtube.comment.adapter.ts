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
  type RemoteVideoInspection,
  type ReplySendRequest,
  type ReplySendResult,
} from '../comment-provider.types';

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const REPLY_CURSOR_PREFIX = 'youtube-replies-v1:';
// Cap work even for a viral thread. The remaining reply page tokens travel
// with the ordinary list continuation and survive worker restarts.
const MAX_REPLY_PAGES_PER_READ = 5;

interface ReplyPageRef {
  externalPostId: string;
  threadId: string;
  parentId: string;
  cursor: string | null;
}

interface ReplyContinuation {
  channelId: string;
  postId: string | null;
  nextThreadPage: string | null;
  pending: ReplyPageRef[];
}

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
      externalPostId,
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
    return this.listPublishedComments(auth, post, params);
  }

  async listChannelComments(
    auth: CommentAdapterAuthContext,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    return this.listPublishedComments(auth, null, params);
  }

  private parseReplyContinuation(
    cursor: string,
    auth: CommentAdapterAuthContext,
    post: RemotePostRef | null
  ): ReplyContinuation {
    try {
      const state = JSON.parse(cursor.slice(REPLY_CURSOR_PREFIX.length)) as ReplyContinuation;
      const validToken = (token: unknown) => token === null || (typeof token === 'string' && token.length > 0);
      if (
        state.channelId === auth.internalId &&
        state.postId === (post?.externalPostId ?? null) &&
        validToken(state.nextThreadPage) &&
        Array.isArray(state.pending) && state.pending.length > 0 && state.pending.length <= 100 &&
        state.pending.every((job) =>
          typeof job.externalPostId === 'string' && !!job.externalPostId &&
          (!post || job.externalPostId === post.externalPostId) &&
          typeof job.threadId === 'string' && !!job.threadId &&
          typeof job.parentId === 'string' && !!job.parentId && validToken(job.cursor)
        )
      ) {
        return state;
      }
    } catch {
      // An invalid continuation must never become a request for another channel.
    }
    throw new CommentProviderError(
      'temporary_failure', this.identifier, 'Недопустимый курсор комментариев YouTube.',
      { retryable: false, providerErrorCode: 'INVALID_CURSOR' }
    );
  }

  private matchesCommentScope(
    raw: any,
    channelId: string,
    videoId: string,
    parentId?: string
  ): boolean {
    const snippet = raw?.snippet;
    return Boolean(
      raw?.id && snippet && !snippet.postId &&
      (!snippet.channelId || snippet.channelId === channelId) &&
      (!snippet.videoId || snippet.videoId === videoId) &&
      (!snippet.parentId || snippet.parentId === parentId)
    );
  }

  private isPublished(raw: any): boolean {
    const moderation = raw?.snippet?.moderationStatus;
    return !moderation || moderation === 'published';
  }

  private mapPublishedReplies(
    items: any[],
    auth: CommentAdapterAuthContext,
    job: ReplyPageRef,
    postUrl?: string | null
  ): RemoteCommentItem[] {
    return items
      .filter((item) => this.matchesCommentScope(item, auth.internalId, job.externalPostId, job.parentId) && this.isPublished(item))
      .map((item) => this.mapCommentResource(item, job.externalPostId, job.threadId, auth.internalId, postUrl, job.parentId));
  }

  private replyListUrl(parentId: string, cursor?: string | null): URL {
    const url = new URL(`${YOUTUBE_API_BASE}/comments`);
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('parentId', parentId);
    url.searchParams.set('textFormat', 'plainText');
    url.searchParams.set('maxResults', '100');
    if (cursor) url.searchParams.set('pageToken', cursor);
    return url;
  }

  private async listPublishedComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef | null,
    params?: { cursor?: string | null; limit?: number }
  ): Promise<ListCommentsResult> {
    const comments: RemoteCommentItem[] = [];
    const replies = new Map<string, RemoteCommentItem>();
    let quotaUnitsUsed = 0;
    let state: ReplyContinuation;
    if (params?.cursor?.startsWith(REPLY_CURSOR_PREFIX)) {
      state = this.parseReplyContinuation(params.cursor, auth, post);
    } else {
      const url = new URL(`${YOUTUBE_API_BASE}/commentThreads`);
      url.searchParams.set('part', 'snippet,replies');
      if (post) url.searchParams.set('videoId', post.externalPostId);
      else url.searchParams.set('allThreadsRelatedToChannelId', auth.internalId);
      url.searchParams.set('textFormat', 'plainText');
      url.searchParams.set('moderationStatus', 'published');
      url.searchParams.set('order', 'time');
      url.searchParams.set('maxResults', String(Math.max(1, Math.min(100, params?.limit ?? 50))));
      if (params?.cursor) url.searchParams.set('pageToken', params.cursor);
      const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
        headers: this.authHeaders(auth.accessToken),
      });
      quotaUnitsUsed += 1;
      if (!Array.isArray(data?.items)) {
        throw new CommentProviderError('temporary_failure', this.identifier, 'YouTube не вернул список веток комментариев.', { retryable: true });
      }
      state = {
        channelId: auth.internalId,
        postId: post?.externalPostId ?? null,
        nextThreadPage: data.nextPageToken ?? null,
        pending: [],
      };
      for (const thread of data.items) {
        const snippet = thread?.snippet;
        const top = snippet?.topLevelComment;
        const videoId = snippet?.videoId ?? post?.externalPostId;
        if (
          !thread?.id || !top?.id || !videoId || snippet?.postId || snippet?.isPublic === false ||
          (post ? videoId !== post.externalPostId : snippet?.channelId !== auth.internalId) ||
          (snippet?.channelId && snippet.channelId !== auth.internalId) ||
          !this.matchesCommentScope(top, auth.internalId, videoId) || !this.isPublished(top)
        ) continue;

        const mapped = this.mapCommentResource(top, videoId, thread.id, auth.internalId, post?.url);
        mapped.replyCount = typeof snippet.totalReplyCount === 'number' ? snippet.totalReplyCount : null;
        comments.push(mapped);

        const job: ReplyPageRef = { externalPostId: videoId, threadId: thread.id, parentId: top.id, cursor: null };
        const inline = Array.isArray(thread?.replies?.comments) ? thread.replies.comments : [];
        const mappedInline = this.mapPublishedReplies(inline, auth, job, post?.url);
        // The inline API returns at most five replies. If it contains only a
        // subset, read from comments.list from the beginning instead.
        if (mapped.replyCount === new Set(mappedInline.map((item) => item.externalCommentId)).size) {
          for (const item of mappedInline) replies.set(item.externalCommentId, item);
        } else {
          state.pending.push(job);
        }
      }
    }

    const unavailable = new Set<string>();
    for (let page = 0; state.pending.length && page < MAX_REPLY_PAGES_PER_READ; page += 1) {
      const job = state.pending[0];
      const url = this.replyListUrl(job.parentId, job.cursor);
      quotaUnitsUsed += 1;
      let data;
      try {
        data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
          headers: this.authHeaders(auth.accessToken),
        });
      } catch (error) {
        if (!(error instanceof CommentProviderError) ||
            error.options?.providerErrorCode !== 'COMMENT_NOT_FOUND') throw error;
        // The parent disappeared while its replies were being paged.
        // Keep the remaining jobs as well as the outer thread-page token.
        unavailable.add(job.threadId);
        state.pending.shift();
        continue;
      }
      if (!Array.isArray(data?.items) || (job.cursor && data.nextPageToken === job.cursor)) {
        throw new CommentProviderError('temporary_failure', this.identifier, 'YouTube не вернул следующую страницу ответов.', { retryable: true });
      }
      for (const item of this.mapPublishedReplies(data.items, auth, job, post?.url)) {
        replies.set(item.externalCommentId, item);
      }
      if (data.nextPageToken) job.cursor = data.nextPageToken;
      else state.pending.shift();
    }

    const nextCursor = state.pending.length
      ? `${REPLY_CURSOR_PREFIX}${JSON.stringify(state)}`
      : state.nextThreadPage;
    const orderedReplies = [...replies.values()].sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime());
    return {
      comments: comments.concat(orderedReplies).filter(item => !unavailable.has(item.externalThreadId)),
      ...(unavailable.size ? { unavailableThreadIds: [...unavailable] } : {}),
      nextCursor,
      hasMore: Boolean(nextCursor),
      incompleteThreadIds: state.pending.map((job) => job.threadId),
      quotaUnitsUsed,
    };
  }

  async inspectVideos(auth: CommentAdapterAuthContext, ids: string[]): Promise<RemoteVideoInspection[]> {
    const uniqueIds = [...new Set(ids)];
    const result: RemoteVideoInspection[] = [];
    for (let start = 0; start < uniqueIds.length; start += 50) {
      const batch = uniqueIds.slice(start, start + 50);
      const url = new URL(`${YOUTUBE_API_BASE}/videos`);
      url.searchParams.set('part', 'snippet,status');
      url.searchParams.set('id', batch.join(','));
      url.searchParams.set('fields', 'items(id,snippet(channelId,title,publishedAt),status(privacyStatus))');
      const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
        headers: this.authHeaders(auth.accessToken),
      });
      if (!Array.isArray(data?.items)) {
        throw new CommentProviderError('temporary_failure', this.identifier, 'YouTube не вернул список видео.', { retryable: true });
      }
      const videos = new Map<string, any>(data.items.map((video: any) => [video.id, video]));
      for (const externalPostId of batch) {
        const video = videos.get(externalPostId);
        if (!video || video.snippet?.channelId !== auth.internalId) {
          result.push({ externalPostId, availability: 'video_not_found' });
          continue;
        }
        const privacy = video.status?.privacyStatus;
        if (privacy === 'private') {
          result.push({ externalPostId, availability: 'private' });
          continue;
        }
        if (privacy !== 'public' && privacy !== 'unlisted') {
          throw new CommentProviderError('temporary_failure', this.identifier, 'YouTube не вернул статус доступности видео.', { retryable: true });
        }
        const publishedAt = new Date(video.snippet?.publishedAt);
        const videoUrl = buildPlatformThreadUrl(this.identifier, null, externalPostId);
        result.push({
          externalPostId, availability: 'available',
          ...(typeof video.snippet?.title === 'string' ? { title: video.snippet.title } : {}),
          ...(Number.isFinite(publishedAt.getTime()) ? { publishedAt } : {}),
          ...(videoUrl ? { url: videoUrl } : {}),
        });
      }
    }
    return result;
  }

  async listThread(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef,
    externalThreadId: string
  ): Promise<ListCommentsResult> {
    const url = this.replyListUrl(externalThreadId);

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: this.authHeaders(auth.accessToken),
    });

    const items = Array.isArray(data?.items) ? data.items : [];
    const matchingItems = items.filter((item: any) => this.matchesCommentScope(item, auth.internalId, post.externalPostId, externalThreadId));
    const comments = matchingItems.map((item: any) =>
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
      hasMore: !Array.isArray(data?.items) || matchingItems.length !== items.length || Boolean(data?.nextPageToken),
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
