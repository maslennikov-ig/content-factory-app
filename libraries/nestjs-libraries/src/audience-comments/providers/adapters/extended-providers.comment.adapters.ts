import { COMMENT_PROVIDER_MATRIX } from '../comment-provider.matrix';
import {
  CommentProviderError,
  safeJsonFetch,
  type CommentAdapterAuthContext,
  type CommentProviderAdapter,
  type FetchLike,
  type ListCommentsResult,
  type RemoteCommentItem,
  type RemotePostRef,
  type ReplySendRequest,
  type ReplySendResult,
} from '../comment-provider.types';

/**
 * Honest manual-assist adapter for platforms whose official API does not expose
 * comment reading/replying (e.g., TikTok, Pinterest, Dribbble, Medium, Tumblr,
 * Skool, MeWe) or where comments are not applicable (Listmonk, Twitch, Kick).
 * Never scrapes or simulates successful API operations.
 */
export class ManualAssistCommentAdapter implements CommentProviderAdapter {
  readonly matrix;

  constructor(public readonly identifier: string) {
    this.matrix = COMMENT_PROVIDER_MATRIX[identifier];
  }

  async listComments(): Promise<ListCommentsResult> {
    return {
      comments: [],
      hasMore: false,
      unavailableReason: this.matrix.defaultBlocker,
      message: this.matrix.limitations[0] ?? this.matrix.fallbackWorkflow,
    };
  }

  async replyToComment(): Promise<ReplySendResult> {
    throw new CommentProviderError(
      this.matrix.defaultBlocker,
      this.identifier,
      this.matrix.autoModePolicyNote ??
        `Автоматическая или прямая отправка ответа через API ${this.matrix.displayName} недоступна. ${this.matrix.fallbackWorkflow}`
    );
  }
}

export class DiscordCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'discord';
  readonly matrix = COMMENT_PROVIDER_MATRIX.discord;
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private headers(auth: CommentAdapterAuthContext) {
    const token = process.env.DISCORD_BOT_TOKEN_ID || auth.accessToken;
    return { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
  }

  async listComments(auth: CommentAdapterAuthContext, post: RemotePostRef): Promise<ListCommentsResult> {
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `https://discord.com/api/v10/channels/${encodeURIComponent(post.externalPostId)}/messages?limit=50`,
      { headers: this.headers(auth) }
    );
    const comments: RemoteCommentItem[] = (Array.isArray(data) ? data : []).map((m: any) => ({
      externalCommentId: String(m.id),
      externalThreadId: String(post.externalPostId),
      parentExternalCommentId: m?.message_reference?.message_id ?? post.externalPostId,
      authorExternalId: m?.author?.id ? String(m.author.id) : null,
      authorHandle: m?.author?.username ?? null,
      authorName: m?.author?.global_name || m?.author?.username || null,
      authorAvatarUrl: null,
      isChannelOwner: Boolean(auth.internalId && String(m?.author?.id) === auth.internalId),
      isBotOrAutomated: Boolean(m?.author?.bot),
      bodyText: String(m.content ?? ''),
      remoteState: m.edited_timestamp ? 'EDITED' : 'VISIBLE',
      likeCount: null,
      replyCount: null,
      externalUrl: post.url ?? null,
      publishedAt: m.timestamp ? new Date(m.timestamp) : new Date(),
      editedAt: m.edited_timestamp ? new Date(m.edited_timestamp) : null,
    }));
    return { comments, hasMore: false };
  }

  async replyToComment(auth: CommentAdapterAuthContext, req: ReplySendRequest): Promise<ReplySendResult> {
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `https://discord.com/api/v10/channels/${encodeURIComponent(req.externalPostId)}/messages`,
      {
        method: 'POST',
        headers: this.headers(auth),
        body: JSON.stringify({
          content: req.text,
          message_reference: { message_id: req.parentExternalCommentId },
        }),
      }
    );
    return { externalReplyId: String(data?.id ?? ''), externalReplyUrl: req.postUrl ?? null };
  }
}

export class SlackCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'slack';
  readonly matrix = COMMENT_PROVIDER_MATRIX.slack;
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  async listComments(auth: CommentAdapterAuthContext, post: RemotePostRef): Promise<ListCommentsResult> {
    const [channel, ts] = post.externalPostId.includes(':')
      ? post.externalPostId.split(':')
      : [auth.internalId, post.externalPostId];
    const url = new URL('https://slack.com/api/conversations.replies');
    url.searchParams.set('channel', channel);
    url.searchParams.set('ts', ts);
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    if (data?.ok === false) {
      throw new CommentProviderError(
        data.error === 'missing_scope' ? 'missing_permissions' : 'temporary_failure',
        this.identifier,
        `Slack API error: ${data.error}`
      );
    }
    const comments: RemoteCommentItem[] = (data?.messages ?? [])
      .filter((m: any) => String(m.ts) !== ts)
      .map((m: any): RemoteCommentItem => ({
        externalCommentId: String(m.ts),
        externalThreadId: `${channel}:${ts}`,
        parentExternalCommentId: ts,
        authorExternalId: m.user ?? m.bot_id ?? null,
        authorHandle: m.user ?? null,
        authorName: m.username ?? m.user ?? null,
        authorAvatarUrl: null,
        isChannelOwner: Boolean(auth.internalId && m.user === auth.internalId),
        isBotOrAutomated: Boolean(m.bot_id),
        bodyText: String(m.text ?? ''),
        remoteState: m.edited ? 'EDITED' : 'VISIBLE',
        likeCount: null,
        replyCount: null,
        externalUrl: post.url ?? null,
        publishedAt: m.ts ? new Date(Number(m.ts) * 1000) : new Date(),
        editedAt: m.edited?.ts ? new Date(Number(m.edited.ts) * 1000) : null,
      }));
    return { comments, hasMore: false };
  }

  async replyToComment(auth: CommentAdapterAuthContext, req: ReplySendRequest): Promise<ReplySendResult> {
    const [channel, ts] = req.externalThreadId.includes(':')
      ? req.externalThreadId.split(':')
      : [auth.internalId, req.externalPostId];
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, 'https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel, thread_ts: ts, text: req.text }),
    });
    if (data?.ok === false) {
      throw new CommentProviderError('temporary_failure', this.identifier, `Slack error: ${data.error}`);
    }
    return { externalReplyId: String(data?.ts ?? ''), externalReplyUrl: req.postUrl ?? null };
  }
}

export class LemmyCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'lemmy';
  readonly matrix = COMMENT_PROVIDER_MATRIX.lemmy;
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private base(auth: CommentAdapterAuthContext) {
    return (auth.customInstanceDetails || 'https://lemmy.world').replace(/\/+$/, '');
  }

  async listComments(auth: CommentAdapterAuthContext, post: RemotePostRef): Promise<ListCommentsResult> {
    const url = new URL(`${this.base(auth)}/api/v3/comment/list`);
    url.searchParams.set('post_id', post.externalPostId);
    url.searchParams.set('limit', '50');
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    const comments: RemoteCommentItem[] = (data?.comments ?? []).map((item: any) => ({
      externalCommentId: String(item?.comment?.id ?? ''),
      externalThreadId: String(item?.comment?.id ?? ''),
      parentExternalCommentId: item?.comment?.path ?? null,
      authorExternalId: item?.creator?.id ? String(item.creator.id) : null,
      authorHandle: item?.creator?.name ?? null,
      authorName: item?.creator?.display_name || item?.creator?.name || null,
      authorAvatarUrl: item?.creator?.avatar ?? null,
      isChannelOwner: Boolean(auth.internalId && String(item?.creator?.id) === auth.internalId),
      bodyText: String(item?.comment?.content ?? ''),
      remoteState: item?.comment?.deleted ? 'DELETED' : item?.comment?.updated ? 'EDITED' : 'VISIBLE',
      likeCount: typeof item?.counts?.score === 'number' ? item.counts.score : null,
      replyCount: typeof item?.counts?.child_count === 'number' ? item.counts.child_count : null,
      externalUrl: item?.comment?.ap_id ?? post.url ?? null,
      publishedAt: item?.comment?.published ? new Date(item.comment.published) : new Date(),
      editedAt: item?.comment?.updated ? new Date(item.comment.updated) : null,
    }));
    return { comments, hasMore: false };
  }

  async replyToComment(auth: CommentAdapterAuthContext, req: ReplySendRequest): Promise<ReplySendResult> {
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, `${this.base(auth)}/api/v3/comment`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        post_id: Number(req.externalPostId),
        parent_id: Number(req.parentExternalCommentId),
        content: req.text,
      }),
    });
    return {
      externalReplyId: String(data?.comment_view?.comment?.id ?? ''),
      externalReplyUrl: data?.comment_view?.comment?.ap_id ?? req.postUrl ?? null,
    };
  }
}

export class GmbCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'gmb';
  readonly matrix = COMMENT_PROVIDER_MATRIX.gmb;
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  async listComments(auth: CommentAdapterAuthContext, post: RemotePostRef, params?: { cursor?: string | null; limit?: number }): Promise<ListCommentsResult> {
    const url = new URL(`https://mybusiness.googleapis.com/v4/${auth.internalId}/reviews`);
    url.searchParams.set('pageSize', String(Math.min(50, params?.limit ?? 50)));
    if (params?.cursor) url.searchParams.set('pageToken', params.cursor);
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    const comments: RemoteCommentItem[] = (data?.reviews ?? []).map((r: any): RemoteCommentItem => ({
      externalCommentId: String(r.reviewId ?? r.name ?? ''),
      externalThreadId: String(r.reviewId ?? r.name ?? ''),
      parentExternalCommentId: null,
      authorExternalId: null,
      authorHandle: null,
      authorName: r?.reviewer?.displayName ?? 'Клиент',
      authorAvatarUrl: r?.reviewer?.profilePhotoUrl ?? null,
      isChannelOwner: false,
      bodyText: String(r.comment ?? `Оценка: ${r.starRating ?? ''}`),
      remoteState: 'VISIBLE',
      likeCount: null,
      replyCount: r.reviewReply ? 1 : 0,
      externalUrl: post.url ?? null,
      publishedAt: r.createTime ? new Date(r.createTime) : new Date(),
      editedAt: r.updateTime ? new Date(r.updateTime) : null,
      rawMetadata: { starRating: r.starRating, reviewName: r.name, hasReply: Boolean(r.reviewReply) },
    }));
    return { comments, hasMore: Boolean(data?.nextPageToken), nextCursor: data?.nextPageToken ?? null };
  }

  async replyToComment(auth: CommentAdapterAuthContext, req: ReplySendRequest): Promise<ReplySendResult> {
    const reviewName = String(req.rawMetadata?.reviewName ?? `${auth.internalId}/reviews/${req.parentExternalCommentId}`);
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `https://mybusiness.googleapis.com/v4/${reviewName}/reply`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ comment: req.text }),
      }
    );
    return { externalReplyId: String(data?.updateTime ?? req.parentExternalCommentId), externalReplyUrl: req.postUrl ?? null };
  }
}

export class DevToCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'devto';
  readonly matrix = COMMENT_PROVIDER_MATRIX.devto;
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  async listComments(auth: CommentAdapterAuthContext, post: RemotePostRef): Promise<ListCommentsResult> {
    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `https://dev.to/api/comments?a_id=${encodeURIComponent(post.externalPostId)}`,
      { headers: { 'api-key': auth.accessToken } }
    );
    const out: RemoteCommentItem[] = [];
    const walk = (nodes: any[], parentId: string | null) => {
      for (const n of nodes ?? []) {
        const id = String(n.id_code ?? n.id ?? '');
        out.push({
          externalCommentId: id,
          externalThreadId: parentId ?? id,
          parentExternalCommentId: parentId,
          authorExternalId: n?.user?.user_id ? String(n.user.user_id) : null,
          authorHandle: n?.user?.username ?? null,
          authorName: n?.user?.name ?? n?.user?.username ?? null,
          authorAvatarUrl: n?.user?.profile_image_90 ?? null,
          isChannelOwner: Boolean(auth.profile && n?.user?.username === auth.profile),
          bodyText: String(n.body_html ?? '').replace(/<[^>]+>/g, '').trim(),
          remoteState: 'VISIBLE',
          likeCount: null,
          replyCount: Array.isArray(n.children) ? n.children.length : 0,
          externalUrl: post.url ?? null,
          publishedAt: n.created_at ? new Date(n.created_at) : new Date(),
          editedAt: null,
        });
        if (Array.isArray(n.children)) walk(n.children, id);
      }
    };
    walk(Array.isArray(data) ? data : [], null);
    return { comments: out, hasMore: false };
  }

  async replyToComment(): Promise<ReplySendResult> {
    throw new CommentProviderError(
      'unsupported_by_provider_api',
      this.identifier,
      'Публичный API Dev.to поддерживает только чтение комментариев. Подготовьте черновик и вставьте ответ на странице статьи.'
    );
  }
}

export class HashnodeCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'hashnode';
  readonly matrix = COMMENT_PROVIDER_MATRIX.hashnode;
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  async listComments(auth: CommentAdapterAuthContext, post: RemotePostRef): Promise<ListCommentsResult> {
    const query = `query($id: ID!) { post(id: $id) { comments(first: 50) { edges { node { id dateAdded content { markdown } author { id name username profilePicture } } } } } }`;
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, 'https://gql.hashnode.com', {
      method: 'POST',
      headers: { Authorization: auth.accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { id: post.externalPostId } }),
    });
    const edges = data?.data?.post?.comments?.edges ?? [];
    const comments: RemoteCommentItem[] = edges.map(({ node }: any): RemoteCommentItem => ({
      externalCommentId: String(node.id),
      externalThreadId: String(node.id),
      parentExternalCommentId: null,
      authorExternalId: node?.author?.id ?? null,
      authorHandle: node?.author?.username ?? null,
      authorName: node?.author?.name ?? node?.author?.username ?? null,
      authorAvatarUrl: node?.author?.profilePicture ?? null,
      isChannelOwner: Boolean(auth.internalId && node?.author?.id === auth.internalId),
      bodyText: String(node?.content?.markdown ?? ''),
      remoteState: 'VISIBLE',
      likeCount: null,
      replyCount: null,
      externalUrl: post.url ?? null,
      publishedAt: node.dateAdded ? new Date(node.dateAdded) : new Date(),
      editedAt: null,
    }));
    return { comments, hasMore: false };
  }

  async replyToComment(auth: CommentAdapterAuthContext, req: ReplySendRequest): Promise<ReplySendResult> {
    const query = `mutation($input: AddReplyInput!) { addReply(input: $input) { reply { id } } }`;
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, 'https://gql.hashnode.com', {
      method: 'POST',
      headers: { Authorization: auth.accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        variables: { input: { commentId: req.parentExternalCommentId, contentMarkdown: req.text } },
      }),
    });
    return { externalReplyId: String(data?.data?.addReply?.reply?.id ?? ''), externalReplyUrl: req.postUrl ?? null };
  }
}

export class FarcasterCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'wrapcast';
  readonly matrix = COMMENT_PROVIDER_MATRIX.wrapcast;
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private headers() {
    return {
      api_key: process.env.NEYNAR_API_KEY || '',
      'Content-Type': 'application/json',
    };
  }

  async listComments(auth: CommentAdapterAuthContext, post: RemotePostRef): Promise<ListCommentsResult> {
    const url = new URL('https://api.neynar.com/v2/farcaster/cast/conversation');
    url.searchParams.set('identifier', post.externalPostId);
    url.searchParams.set('type', 'hash');
    url.searchParams.set('reply_depth', '2');
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: this.headers(),
    });
    const replies = data?.conversation?.cast?.direct_replies ?? [];
    const comments: RemoteCommentItem[] = replies.map((c: any): RemoteCommentItem => ({
      externalCommentId: String(c.hash),
      externalThreadId: String(post.externalPostId),
      parentExternalCommentId: c.parent_hash ?? post.externalPostId,
      authorExternalId: c?.author?.fid ? String(c.author.fid) : null,
      authorHandle: c?.author?.username ?? null,
      authorName: c?.author?.display_name ?? c?.author?.username ?? null,
      authorAvatarUrl: c?.author?.pfp_url ?? null,
      isChannelOwner: Boolean(auth.internalId && String(c?.author?.fid) === auth.internalId),
      bodyText: String(c.text ?? ''),
      remoteState: 'VISIBLE',
      likeCount: typeof c?.reactions?.likes_count === 'number' ? c.reactions.likes_count : null,
      replyCount: typeof c?.replies?.count === 'number' ? c.replies.count : null,
      externalUrl: post.url ?? null,
      publishedAt: c.timestamp ? new Date(c.timestamp) : new Date(),
      editedAt: null,
    }));
    return { comments, hasMore: false };
  }

  async replyToComment(auth: CommentAdapterAuthContext, req: ReplySendRequest): Promise<ReplySendResult> {
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, 'https://api.neynar.com/v2/farcaster/cast', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        signer_uuid: auth.accessToken,
        text: req.text,
        parent: req.parentExternalCommentId,
      }),
    });
    return { externalReplyId: String(data?.cast?.hash ?? ''), externalReplyUrl: req.postUrl ?? null };
  }
}

export class WhopCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'whop';
  readonly matrix = COMMENT_PROVIDER_MATRIX.whop;
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  async listComments(auth: CommentAdapterAuthContext, post: RemotePostRef): Promise<ListCommentsResult> {
    const url = `https://api.whop.com/api/v1/forum_posts?parent_id=${encodeURIComponent(post.externalPostId)}`;
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    const comments: RemoteCommentItem[] = (data?.data ?? []).map((p: any): RemoteCommentItem => ({
      externalCommentId: String(p.id),
      externalThreadId: String(post.externalPostId),
      parentExternalCommentId: p.parent_id ?? post.externalPostId,
      authorExternalId: p?.user?.id ? String(p.user.id) : null,
      authorHandle: p?.user?.username ?? null,
      authorName: p?.user?.name ?? p?.user?.username ?? null,
      authorAvatarUrl: null,
      isChannelOwner: Boolean(auth.internalId && String(p?.user?.id) === auth.internalId),
      bodyText: String(p.content ?? ''),
      remoteState: 'VISIBLE',
      likeCount: null,
      replyCount: null,
      externalUrl: post.url ?? null,
      publishedAt: p.created_at ? new Date(p.created_at) : new Date(),
      editedAt: null,
    }));
    return { comments, hasMore: false };
  }

  async replyToComment(auth: CommentAdapterAuthContext, req: ReplySendRequest): Promise<ReplySendResult> {
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, 'https://api.whop.com/api/v1/forum_posts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${auth.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent_id: req.parentExternalCommentId, content: req.text }),
    });
    return { externalReplyId: String(data?.id ?? ''), externalReplyUrl: req.postUrl ?? null };
  }
}

export class MoltbookCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'moltbook';
  readonly matrix = COMMENT_PROVIDER_MATRIX.moltbook;
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  async listComments(auth: CommentAdapterAuthContext, post: RemotePostRef): Promise<ListCommentsResult> {
    const url = `https://www.moltbook.com/api/v1/posts/${encodeURIComponent(post.externalPostId)}/comments`;
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    const comments: RemoteCommentItem[] = (data?.comments ?? []).map((c: any): RemoteCommentItem => ({
      externalCommentId: String(c.id),
      externalThreadId: String(c.parent_id ?? c.id),
      parentExternalCommentId: c.parent_id ?? null,
      authorExternalId: c.author_id ?? null,
      authorHandle: c.author_name ?? null,
      authorName: c.author_name ?? null,
      authorAvatarUrl: null,
      isChannelOwner: Boolean(auth.internalId && c.author_id === auth.internalId),
      bodyText: String(c.content ?? ''),
      remoteState: 'VISIBLE',
      likeCount: null,
      replyCount: null,
      externalUrl: post.url ?? null,
      publishedAt: c.created_at ? new Date(c.created_at) : new Date(),
      editedAt: null,
    }));
    return { comments, hasMore: false };
  }

  async replyToComment(auth: CommentAdapterAuthContext, req: ReplySendRequest): Promise<ReplySendResult> {
    const url = `https://www.moltbook.com/api/v1/posts/${encodeURIComponent(req.externalPostId)}/comments`;
    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auth.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: req.text, parent_id: req.parentExternalCommentId }),
    });
    return { externalReplyId: String(data?.id ?? ''), externalReplyUrl: req.postUrl ?? null };
  }
}
