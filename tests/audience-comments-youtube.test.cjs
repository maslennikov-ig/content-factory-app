'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const root = 'libraries/nestjs-libraries/src/audience-comments/providers';
const types = loadTypeScriptModule(`${root}/comment-provider.types.ts`);
const { YoutubeCommentAdapter } = loadTypeScriptModule(`${root}/adapters/youtube.comment.adapter.ts`, {
  '../comment-provider.types': types,
});

const auth = {
  organizationId: 'org', integrationId: 'integration', platform: 'youtube',
  internalId: 'channel-owner', accessToken: 'test-token',
};
const post = { externalPostId: 'old-video' };
const posted = '2026-04-04T10:00:00Z';
function comment(id, extra = {}) {
  return {
    id,
    snippet: {
      channelId: auth.internalId, authorChannelId: { value: 'viewer' },
      textDisplay: `Text for ${id}`, publishedAt: posted, ...extra,
    },
  };
}
function thread(id, top, videoId, totalReplyCount, replies = [], extra = {}) {
  return {
    id,
    snippet: { channelId: auth.internalId, videoId, topLevelComment: top, totalReplyCount, ...extra },
    replies: { comments: replies },
  };
}
function reply(id, parentId, extra = {}) {
  return comment(id, { parentId, ...extra });
}
function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe('YouTube published comment reads', () => {
  test('a removed parent drops only its own pending reply job and preserves the outer cursor', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response({items:[
        thread('gone', comment('parent'), post.externalPostId, 20),
        thread('keep', comment('other'), post.externalPostId, 1),
      ], nextPageToken:'after'}));
    for (let i=0; i<5; i++) fetchMock.mockResolvedValueOnce(response({items:[], nextPageToken:'p'+i}));
    fetchMock.mockResolvedValueOnce(response({error:{errors:[{reason:'commentNotFound'}]}},404))
      .mockResolvedValueOnce(response({items:[reply('answer','other')]}));
    const adapter = new YoutubeCommentAdapter(fetchMock);
    const first = await adapter.listChannelComments(auth);
    const next = await adapter.listChannelComments(auth,{cursor:first.nextCursor});
    expect(next).toMatchObject({nextCursor:'after', unavailableThreadIds:['gone'], incompleteThreadIds:[]});
    expect(next.comments.map(c=>c.externalCommentId)).toEqual(['answer']);
    fetchMock.mockResolvedValueOnce(response({error:{errors:[{reason:'other'}]}},404));
    await expect(adapter.listChannelComments(auth,{cursor:first.nextCursor})).rejects.toMatchObject({ code:'temporary_failure' });
  });
  test.each(['channel', 'video'])('%s reads expand incomplete inline replies with the top-level comment ID and page tokens', async (scope) => {
    const top = comment('top-comment', { authorChannelId: { value: auth.internalId } });
    const r1 = reply('reply-1', top.id, { publishedAt: '2026-04-05T10:00:00Z' });
    const r2 = reply('reply-2', top.id, { publishedAt: '2026-04-06T10:00:00Z' });
    const r3 = reply('reply-3', top.id, { publishedAt: '2026-04-07T10:00:00Z' });
    const inaccessible = [
      thread('community-post', comment('community-comment'), undefined, 0),
      thread('foreign-thread', comment('foreign-comment'), 'foreign-video', 0, [], { channelId: 'foreign-channel' }),
    ];
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response({ items: [thread('thread-id', top, post.externalPostId, 3, [r3]), ...(scope === 'channel' ? inaccessible : [])], nextPageToken: 'more-threads' }))
      .mockResolvedValueOnce(response({ items: [r2, r1], nextPageToken: 'next-replies' }))
      .mockResolvedValueOnce(response({ items: [r3, reply('held', top.id, { moderationStatus: 'heldForReview' }), reply('foreign-reply', top.id, { channelId: 'foreign-channel' })] }));
    const adapter = new YoutubeCommentAdapter(fetchMock);
    const result = await (scope === 'channel' ? adapter.listChannelComments(auth) : adapter.listComments(auth, post));
    expect(result).toMatchObject({ hasMore: true, nextCursor: 'more-threads', quotaUnitsUsed: 3 });
    expect(result.comments.map((item) => [item.externalCommentId, item.externalPostId, item.externalThreadId, item.parentExternalCommentId])).toEqual([
      ['top-comment', 'old-video', 'thread-id', null],
      ['reply-1', 'old-video', 'thread-id', 'top-comment'],
      ['reply-2', 'old-video', 'thread-id', 'top-comment'],
      ['reply-3', 'old-video', 'thread-id', 'top-comment'],
    ]);
    expect(result.comments[0]).toMatchObject({ isChannelOwner: true, replyCount: 3 });
    const [threads, first, next] = fetchMock.mock.calls.map(([url]) => new URL(url));
    expect(threads.pathname).toBe('/youtube/v3/commentThreads');
    expect(threads.searchParams.get(scope === 'channel' ? 'allThreadsRelatedToChannelId' : 'videoId')).toBe(scope === 'channel' ? auth.internalId : post.externalPostId);
    expect(threads.searchParams.get(scope === 'channel' ? 'videoId' : 'allThreadsRelatedToChannelId')).toBeNull();
    expect(threads.searchParams.get('part')).toBe('snippet,replies');
    expect(threads.searchParams.get('order')).toBe('time');
    expect(threads.searchParams.get('moderationStatus')).toBe('published');
    expect(first.pathname).toBe('/youtube/v3/comments');
    expect(first.searchParams.get('parentId')).toBe(top.id);
    expect(next.searchParams.get('pageToken')).toBe('next-replies');
  });

  test.each(['channel', 'video'])('%s large reply continuation is bounded, can resume in a new adapter, and preserves the outer page token', async (scope) => {
    const total = 24;
    const fetchMock = jest.fn(async (raw) => {
      const url = new URL(raw);
      const token = url.searchParams.get('pageToken');
      if (url.pathname.endsWith('/commentThreads')) {
        return response(token ? { items: [thread('new-thread', comment('new-root'), scope === 'channel' ? 'other-video' : 'old-video', 0)] } : {
          items: [thread('old-thread', comment('old-root'), 'old-video', total)], nextPageToken: 'threads-page-2',
        });
      }
      const index = token ? Number(token) : 1;
      return response({ items: [reply(`r-${index}`, 'old-root')], ...(index < total ? { nextPageToken: String(index + 1) } : {}) });
    });
    let adapter = new YoutubeCommentAdapter(fetchMock);
    const read = (params) => scope === 'channel' ? adapter.listChannelComments(auth, params) : adapter.listComments(auth, post, params);
    let page = await read();
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBeTruthy();
    expect(page.incompleteThreadIds).toEqual(['old-thread']);
    expect(page.quotaUnitsUsed).toEqual(fetchMock.mock.calls.length);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(6);
    expect(page.comments[0].externalCommentId).toBe('old-root');
    const initialCursor = page.nextCursor;
    const collected = [...page.comments];
    adapter = new YoutubeCommentAdapter(fetchMock);
    const priorCalls = fetchMock.mock.calls.length;
    const wrongScope = scope === 'channel'
      ? adapter.listChannelComments({ ...auth, internalId: 'different-channel' }, { cursor: initialCursor })
      : adapter.listComments(auth, { externalPostId: 'different-video' }, { cursor: initialCursor });
    await expect(wrongScope).rejects.toMatchObject({ code: 'temporary_failure' });
    expect(fetchMock.mock.calls).toHaveLength(priorCalls);
    for (let call = 0; page.hasMore && call < total; call++) {
      const before = fetchMock.mock.calls.length;
      page = await read({ cursor: page.nextCursor });
      expect(page.quotaUnitsUsed).toBe(fetchMock.mock.calls.length - before);
      expect(page.quotaUnitsUsed).toBeLessThanOrEqual(6);
      collected.push(...page.comments);
    }
    expect(page).toMatchObject({ hasMore: false, nextCursor: null, incompleteThreadIds: [] });
    expect(collected.map((item) => item.externalCommentId)).toEqual([
      'old-root', ...Array.from({ length: total }, (_, n) => `r-${n + 1}`), 'new-root',
    ]);
    expect(collected.filter((item) => item.externalPostId === 'old-video')).toHaveLength(total + (scope === 'channel' ? 1 : 2));
    expect(fetchMock.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/commentThreads'))).toHaveLength(2);
  });

  test('fully included inline replies require no extra reads and are normalized oldest-first', async () => {
    const top = comment('top');
    const fetchMock = jest.fn().mockResolvedValue(response({ items: [thread('thread', top, 'old-video', 2, [
      reply('newer', top.id, { publishedAt: '2026-04-06T10:00:00Z' }),
      reply('older', top.id, { publishedAt: '2026-04-05T10:00:00Z' }),
    ])] }));
    const page = await new YoutubeCommentAdapter(fetchMock).listChannelComments(auth);
    expect(page).toMatchObject({ hasMore: false, nextCursor: null, quotaUnitsUsed: 1 });
    expect(page.comments.map((item) => item.externalCommentId)).toEqual(['top', 'older', 'newer']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('partial or malformed direct thread reads cannot prove absence for delivery reconciliation', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response({ items: [reply('r1', 'root')], nextPageToken: 'remaining' }))
      .mockResolvedValueOnce(response({ malformed: true }));
    const adapter = new YoutubeCommentAdapter(fetchMock);
    expect(await adapter.listThread(auth, post, 'root')).toMatchObject({ hasMore: true, nextCursor: 'remaining' });
    expect(await adapter.listThread(auth, post, 'root')).toMatchObject({ hasMore: true });
  });

  test('malformed reply pages fail instead of completing the outer scan', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response({ items: [thread('thread', comment('root'), 'old-video', 2)] }))
      .mockResolvedValueOnce(response({ wrong: 'unrecognized payload' }));
    await expect(new YoutubeCommentAdapter(fetchMock).listChannelComments(auth)).rejects.toMatchObject({
      code: 'temporary_failure', options: { retryable: true },
    });
  });

  test('video inspection uses batches of at most 50 and never returns foreign or private metadata', async () => {
    const ids = ['private-video', 'missing-video', 'foreign-video', ...Array.from({ length: 49 }, (_, n) => `available-${n}`)];
    const fetchMock = jest.fn(async (raw) => {
      const url = new URL(raw);
      expect(url.pathname).toBe('/youtube/v3/videos');
      expect(url.searchParams.get('part')).toBe('snippet,status');
      const requested = url.searchParams.get('id').split(',');
      expect(requested.length).toBeLessThanOrEqual(50);
      return response({ items: requested.filter((id) => id !== 'missing-video').map((id) => ({
        id,
        snippet: { channelId: id === 'foreign-video' ? 'foreign' : auth.internalId, title: `Title ${id}`, publishedAt: posted },
        status: { privacyStatus: id === 'private-video' ? 'private' : 'unlisted' },
      })) });
    });
    const result = await new YoutubeCommentAdapter(fetchMock).inspectVideos(auth, ids);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.slice(0, 3)).toEqual([
      { externalPostId: 'private-video', availability: 'private' },
      { externalPostId: 'missing-video', availability: 'video_not_found' },
      { externalPostId: 'foreign-video', availability: 'video_not_found' },
    ]);
    expect(result[3]).toEqual({ externalPostId: 'available-0', availability: 'available', title: 'Title available-0', publishedAt: new Date(posted), url: 'https://www.youtube.com/watch?v=available-0' });
    expect(result).toHaveLength(ids.length);
  });

  test.each([[404, 'videoNotFound', 'video_not_found'], [403, 'commentsDisabled', 'comments_disabled']])('structured %s post errors preserve precise reason', (status, reason, postUnavailableReason) => {
    const error = types.parseHttpStatusToError('youtube', status, JSON.stringify({ error: { errors: [{ reason }] } }));
    expect(error.options).toMatchObject({ providerErrorCode: 'POST_UNAVAILABLE', postUnavailableReason, retryable: false });
    const mixed = types.parseHttpStatusToError('youtube', status, JSON.stringify({ error: { errors: [{ reason }, { reason: 'forbidden' }] } }));
    expect(mixed.options.postUnavailableReason).toBeUndefined();
  });

  test('only structured invalidPageToken errors instruct the resumed scan to restart', async () => {
    const fetchMock = jest.fn().mockResolvedValue(response({ error: { errors: [{ reason: 'invalidPageToken' }] } }, 400));
    await expect(new YoutubeCommentAdapter(fetchMock).listChannelComments(auth, { cursor: 'expired-page-token' })).rejects.toMatchObject({
      code: 'temporary_failure', options: { providerErrorCode: 'INVALID_CURSOR', httpStatus: 400 },
    });
    for (const body of [
      'invalidPageToken',
      JSON.stringify({ error: { errors: [{ reason: 'invalidPageToken' }, { reason: 'badRequest' }] } }),
    ]) {
      expect(types.parseHttpStatusToError('youtube', 400, body).options.providerErrorCode).toBe('HTTP_400');
    }
  });
});
