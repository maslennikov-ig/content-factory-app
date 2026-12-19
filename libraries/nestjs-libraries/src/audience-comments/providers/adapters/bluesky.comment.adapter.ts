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

const BSKY_DEFAULT_HOST = 'https://bsky.social';

export class BlueskyCommentAdapter implements CommentProviderAdapter {
  readonly identifier = 'bluesky';
  readonly matrix = COMMENT_PROVIDER_MATRIX.bluesky;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private host(auth: CommentAdapterAuthContext): string {
    return auth.customInstanceDetails?.startsWith('http')
      ? auth.customInstanceDetails.replace(/\/+$/, '')
      : BSKY_DEFAULT_HOST;
  }

  private flattenReplies(
    node: any,
    ownerDid: string,
    rootUri: string,
    rootCid: string,
    parentUri: string | null,
    topLevelThreadUri: string | null,
    out: RemoteCommentItem[]
  ) {
    for (const reply of node?.replies ?? []) {
      const post = reply?.post;
      if (!post?.uri) continue;
      const uri = String(post.uri);
      const cid = String(post.cid ?? '');
      const authorDid = String(post?.author?.did ?? '');
      const record = post?.record ?? {};
      const threadUri = topLevelThreadUri ?? uri;
      const handle = post?.author?.handle ?? null;
      const rkey = uri.split('/').pop();
      out.push({
        externalCommentId: uri,
        externalThreadId: threadUri,
        parentExternalCommentId: parentUri ?? rootUri,
        authorExternalId: authorDid,
        authorHandle: handle,
        authorName: post?.author?.displayName ?? handle,
        authorAvatarUrl: post?.author?.avatar ?? null,
        isChannelOwner: Boolean(ownerDid && authorDid === ownerDid),
        bodyText: String(record?.text ?? ''),
        remoteState: 'VISIBLE',
        likeCount: typeof post?.likeCount === 'number' ? post.likeCount : null,
        replyCount: typeof post?.replyCount === 'number' ? post.replyCount : null,
        externalUrl: handle && rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : null,
        publishedAt: record?.createdAt ? new Date(record.createdAt) : new Date(),
        editedAt: null,
        rawMetadata: { cid, rootUri, rootCid },
      });
      this.flattenReplies(reply, ownerDid, rootUri, rootCid, uri, threadUri, out);
    }
  }

  async listComments(
    auth: CommentAdapterAuthContext,
    post: RemotePostRef
  ): Promise<ListCommentsResult> {
    const url = new URL(`${this.host(auth)}/xrpc/app.bsky.feed.getPostThread`);
    url.searchParams.set('uri', post.externalPostId);
    url.searchParams.set('depth', '6');

    const data = await safeJsonFetch(this.fetchImpl, this.identifier, url.toString(), {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });

    const thread = data?.thread;
    const rootUri = String(thread?.post?.uri ?? post.externalPostId);
    const rootCid = String(thread?.post?.cid ?? '');
    const comments: RemoteCommentItem[] = [];
    this.flattenReplies(thread, auth.internalId, rootUri, rootCid, null, null, comments);
    return { comments, hasMore: false };
  }

  async replyToComment(
    auth: CommentAdapterAuthContext,
    req: ReplySendRequest
  ): Promise<ReplySendResult> {
    const rootUri = String(req.rawMetadata?.rootUri ?? req.externalPostId);
    const rootCid = String(req.rawMetadata?.rootCid ?? '');
    const parentCid = String(req.rawMetadata?.cid ?? rootCid);

    const data = await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${this.host(auth)}/xrpc/com.atproto.repo.createRecord`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          repo: auth.internalId,
          collection: 'app.bsky.feed.post',
          record: {
            $type: 'app.bsky.feed.post',
            text: req.text,
            createdAt: new Date().toISOString(),
            reply: {
              root: { uri: rootUri, cid: rootCid },
              parent: { uri: req.parentExternalCommentId, cid: parentCid },
            },
          },
        }),
      }
    );

    const uri = String(data?.uri ?? '');
    const rkey = uri.split('/').pop();
    return {
      externalReplyId: uri,
      externalReplyUrl:
        rkey && auth.profile
          ? `https://bsky.app/profile/${auth.profile}/post/${rkey}`
          : req.postUrl ?? null,
    };
  }

  async deleteOwnReply(
    auth: CommentAdapterAuthContext,
    params: { externalPostId: string; externalCommentId: string }
  ): Promise<CommentMutationResult> {
    const rkey = params.externalCommentId.split('/').pop() ?? '';
    await safeJsonFetch(
      this.fetchImpl,
      this.identifier,
      `${this.host(auth)}/xrpc/com.atproto.repo.deleteRecord`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          repo: auth.internalId,
          collection: 'app.bsky.feed.post',
          rkey,
        }),
      }
    );
    return { ok: true };
  }
}
