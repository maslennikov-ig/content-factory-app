import type { RemotePostRef } from './providers/comment-provider.types';

export type SkippedPost = {
  externalPostId: string;
  title?: string;
  reason: 'video_not_found' | 'comments_disabled' | 'private';
};

export function skippedPost(post: RemotePostRef, reason: SkippedPost['reason']): SkippedPost {
  return {
    externalPostId: post.externalPostId,
    ...(post.title ? { title: post.title.slice(0, 250) } : {}),
    reason,
  };
}

// Keep provider pagination tokens and internal thread IDs out of the web API.
export function syncDetails(value: unknown) {
  const saved = value as { skippedPosts?: unknown; historyPending?: unknown; botUsername?: unknown } | null;
  const skippedPosts: SkippedPost[] = [];
  if (Array.isArray(saved?.skippedPosts)) {
    for (const post of saved.skippedPosts.slice(0, 100)) {
      if (typeof post?.externalPostId !== 'string' ||
          !['video_not_found', 'comments_disabled', 'private'].includes(post.reason)) continue;
      skippedPosts.push(skippedPost({
        externalPostId: post.externalPostId,
        title: typeof post.title === 'string' ? post.title : null,
      }, post.reason));
    }
  }
  const botUsername = saved?.botUsername;
  return {
    ...(skippedPosts.length ? { skippedPosts } : {}),
    ...(saved?.historyPending === true ? { historyPending: true } : {}),
    ...(typeof botUsername === 'string' && /^[A-Za-z0-9_]{5,32}$/.test(botUsername)
      ? { botUsername } : {}),
  };
}
