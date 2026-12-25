'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHmac } = require('node:crypto');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const ROOT = 'libraries/nestjs-libraries/src/audience-comments';

function loadMatrix() {
  return loadTypeScriptModule(`${ROOT}/providers/comment-provider.matrix.ts`);
}

function loadProviderTypes() {
  return loadTypeScriptModule(`${ROOT}/providers/comment-provider.types.ts`);
}

function loadAdapters() {
  const matrixMod = loadMatrix();
  const typesMod = loadProviderTypes();
  const metaConst = { META_GRAPH_API_VERSION: 'v25.0' };
  const mocks = {
    '../comment-provider.matrix': matrixMod,
    '../comment-provider.types': typesMod,
    '@contentfactory/nestjs-libraries/integrations/social/meta.constants': metaConst,
  };
  return {
    matrixMod,
    typesMod,
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/youtube.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/instagram.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/facebook.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/threads.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/telegram.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/vk.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/linkedin.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/x.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/reddit.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/bluesky.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/mastodon.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/wordpress.comment.adapter.ts`, mocks),
    ...loadTypeScriptModule(`${ROOT}/providers/adapters/extended-providers.comment.adapters.ts`, mocks),
  };
}

function extractLiveProviderIds() {
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'libraries/nestjs-libraries/src/integrations/integration.manager.ts'),
    'utf8'
  );
  const blockMatch = /export const socialIntegrationList[\s\S]*?=\s*\[([\s\S]*?)\];/.exec(src);
  if (!blockMatch) throw new Error('socialIntegrationList not found');
  const activeLines = blockMatch[1]
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('new '));
  const ids = [];
  const socialDir = path.resolve(__dirname, '..', 'libraries/nestjs-libraries/src/integrations/social');
  const providerFiles = fs.readdirSync(socialDir).filter((f) => f.endsWith('.provider.ts'));
  const classToId = new Map();
  for (const file of providerFiles) {
    const content = fs.readFileSync(path.join(socialDir, file), 'utf8');
    const cls = /export class (\w+)/.exec(content)?.[1];
    const id = /identifier\s*=\s*'([^']+)'/.exec(content)?.[1];
    if (cls && id) classToId.set(cls, id);
  }
  for (const line of activeLines) {
    const cls = /^new\s+(\w+)\(\)/.exec(line)?.[1];
    if (!cls || !classToId.has(cls)) throw new Error(`Cannot resolve identifier for ${line}`);
    ids.push(classToId.get(cls));
  }
  return ids;
}

const mockJsonResponse = (body, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers(headers),
  text: async () => JSON.stringify(body),
});

function loadRegistry(adapters) {
  const mocks = {
    './comment-provider.matrix': loadMatrix(),
    './comment-provider.types': loadProviderTypes(),
    './adapters/youtube.comment.adapter': { YoutubeCommentAdapter: adapters.YoutubeCommentAdapter },
    './adapters/instagram.comment.adapter': { InstagramCommentAdapter: adapters.InstagramCommentAdapter },
    './adapters/facebook.comment.adapter': { FacebookCommentAdapter: adapters.FacebookCommentAdapter },
    './adapters/threads.comment.adapter': { ThreadsCommentAdapter: adapters.ThreadsCommentAdapter },
    './adapters/telegram.comment.adapter': { TelegramCommentAdapter: adapters.TelegramCommentAdapter },
    './adapters/vk.comment.adapter': { VkCommentAdapter: adapters.VkCommentAdapter },
    './adapters/linkedin.comment.adapter': { LinkedinCommentAdapter: adapters.LinkedinCommentAdapter },
    './adapters/x.comment.adapter': { XCommentAdapter: adapters.XCommentAdapter },
    './adapters/reddit.comment.adapter': { RedditCommentAdapter: adapters.RedditCommentAdapter },
    './adapters/bluesky.comment.adapter': { BlueskyCommentAdapter: adapters.BlueskyCommentAdapter },
    './adapters/mastodon.comment.adapter': { MastodonCommentAdapter: adapters.MastodonCommentAdapter },
    './adapters/wordpress.comment.adapter': { WordpressCommentAdapter: adapters.WordpressCommentAdapter },
    './adapters/extended-providers.comment.adapters': {
      DevToCommentAdapter: adapters.DevToCommentAdapter,
      DiscordCommentAdapter: adapters.DiscordCommentAdapter,
      FarcasterCommentAdapter: adapters.FarcasterCommentAdapter,
      GmbCommentAdapter: adapters.GmbCommentAdapter,
      HashnodeCommentAdapter: adapters.HashnodeCommentAdapter,
      LemmyCommentAdapter: adapters.LemmyCommentAdapter,
      ManualAssistCommentAdapter: adapters.ManualAssistCommentAdapter,
      MoltbookCommentAdapter: adapters.MoltbookCommentAdapter,
      SlackCommentAdapter: adapters.SlackCommentAdapter,
      WhopCommentAdapter: adapters.WhopCommentAdapter,
    },
  };
  return loadTypeScriptModule(`${ROOT}/providers/comment-provider.registry.ts`, mocks);
}

const providerGroups = {
  automatic: {
    youtube: 'YouTube', instagram: 'Instagram (Facebook Login)',
    'instagram-standalone': 'Instagram (Instagram Login)', facebook: 'Facebook Pages',
    threads: 'Threads', telegram: 'Telegram (группа обсуждений)', vk: 'VK (стена, видео, Клипы)',
    'linkedin-page': 'LinkedIn (страница компании)', bluesky: 'Bluesky (AT Protocol)',
    mastodon: 'Mastodon', wordpress: 'WordPress', discord: 'Discord', slack: 'Slack',
    lemmy: 'Lemmy', wrapcast: 'Farcaster (Warpcast)',
  },
  semiAutomatic: {
    x: 'X (Twitter)', reddit: 'Reddit', gmb: 'Google Business Profile (отзывы)',
    hashnode: 'Hashnode', whop: 'Whop', moltbook: 'Moltbook',
  },
  readOnly: { devto: 'Dev.to' },
  manualOnly: {
    linkedin: 'LinkedIn (личный профиль)', tiktok: 'TikTok', pinterest: 'Pinterest',
    nostr: 'Nostr', dribbble: 'Dribbble', medium: 'Medium', tumblr: 'Tumblr', skool: 'Skool', mewe: 'MeWe',
  },
  notApplicable: { listmonk: 'Listmonk (Email-рассылки)', twitch: 'Twitch (лайв-чат)', kick: 'Kick (лайв-чат)' },
};

const providerContracts = Object.entries(providerGroups).flatMap(([group, entries]) =>
  Object.entries(entries).map(([id, name]) => ({ id, name, group }))
);

const defaultAuth = {
  organizationId: 'org-1', integrationId: 'integration-1', platform: 'mock',
  internalId: 'owner', accessToken: 'test-token',
};
const defaultReply = {
  externalPostId: 'p-1', externalThreadId: 'thread-1', parentExternalCommentId: 'c-1',
  text: 'Спасибо!', idempotencyKey: 'key-1',
};

describe('34-provider audience comment matrix & official API adapters', () => {
  const { COMMENT_PROVIDER_MATRIX } = loadMatrix();
  const adapters = loadAdapters();
  const liveIds = extractLiveProviderIds();
  const { buildCommentProviderAdapters, CommentProviderRegistry } = loadRegistry(adapters);
  const fetchMock = jest.fn(() => { throw new Error('Unmocked provider request'); });
  const map = buildCommentProviderAdapters(fetchMock);
  const reg = new CommentProviderRegistry();

  test('live provider registry, expected groups, matrix, and adapter map contain exactly the same 34 providers', () => {
    const expected = providerContracts.map(({ id }) => id).sort();
    expect(expected).toHaveLength(34);
    expect([...new Set(expected)]).toHaveLength(34);
    expect([...liveIds].sort()).toEqual(expected);
    expect(Object.keys(COMMENT_PROVIDER_MATRIX).sort()).toEqual(expected);
    expect([...map.keys()].sort()).toEqual(expected);
    expect(reg.getMatrix().map(({ provider }) => provider).sort()).toEqual(expected);
  });

  test.each(providerContracts)('$id: connected and disconnected readiness and permitted modes ($group)', ({ id, name, group }) => {
    const isAuto = group === 'automatic';
    const isSemi = isAuto || group === 'semiAutomatic';
    const canRead = isSemi || group === 'readOnly';
    const canReply = isSemi || id === 'linkedin';
    const applicable = group !== 'notApplicable';
    const readiness = !applicable ? 'not_applicable_channel_type'
      : id === 'linkedin' ? 'pending_provider_approval'
      : group === 'manualOnly' ? 'unsupported_by_provider_api'
      : id === 'x' || id === 'reddit' ? 'policy_restricted_auto_reply'
      : 'supported';
    const channel = { id: 'test-channel', name: 'Тестовый канал', providerIdentifier: id, token: 'test-token' };
    const caps = reg.resolveChannelCapabilities(channel);
    const adapter = map.get(id);
    expect(reg.getAdapter(id).constructor.name).toBe(adapter.constructor.name);
    expect(adapter.identifier).toBe(id);
    if (id === 'youtube') {
      expect(caps).toMatchObject({
        dataRestricted: true, telegramAllowed: false, agentsAllowed: false,
        availableModes: { MANUAL: { available: true }, SEMI_AUTOMATIC: { available: false }, AUTOMATIC: { available: false } },
      });
      expect(reg.resolveChannelCapabilities(channel, { ai: true, telegram: true, agents: true })).toMatchObject({
        telegramAllowed: false, agentsAllowed: false,
        availableModes: { SEMI_AUTOMATIC: { available: true }, AUTOMATIC: { available: false } },
      });
    }
    expect(adapter.matrix).toEqual(id === 'youtube' ? COMMENT_PROVIDER_MATRIX.youtube : caps.matrix);
    expect(caps).toMatchObject({
      integrationId: channel.id, provider: id, displayName: name, channelName: channel.name,
      connected: true, readiness,
      availableModes: {
        MANUAL: { available: applicable },
        SEMI_AUTOMATIC: { available: isSemi && id !== 'youtube' },
        AUTOMATIC: { available: isAuto && id !== 'youtube' },
      },
      matrix: {
        provider: id, displayName: name, applicable, supportsRead: canRead, supportsReply: canReply,
        defaultBlocker: readiness, supportsManualMode: applicable,
        supportsSemiAutoMode: isSemi && id !== 'youtube', supportsAutoMode: isAuto && id !== 'youtube',
      },
    });
    expect(caps.readinessReasonRu).toEqual(expect.any(String));
    expect(caps.matrix.fallbackWorkflow.length).toBeGreaterThan(0);
    for (const mode of Object.values(caps.availableModes)) {
      if (!mode.available) expect(mode.reasonRu).toEqual(expect.any(String));
    }
    // A disconnected or expired channel cannot send an assisted or automatic
    // response even when the provider normally supports these modes.
    for (const [override, expected] of [
      [{ disabled: true }, 'disconnected'], [{ token: null }, 'disconnected'],
      [{ refreshNeeded: true }, 'token_expired'],
    ]) {
      const state = reg.resolveChannelCapabilities({ ...channel, ...override });
      expect(state.connected).toBe(false);
      expect(state.readiness).toBe(applicable ? expected : 'not_applicable_channel_type');
      expect(state.availableModes.MANUAL.available).toBe(applicable);
      expect(state.availableModes.SEMI_AUTOMATIC.available).toBe(false);
      expect(state.availableModes.AUTOMATIC.available).toBe(false);
      expect(state.readinessReasonRu).toEqual(expect.any(String));
    }
  });

  test('matrix only declares edit, deletion and moderation operations implemented by the adapters', () => {
    const edits = new Set(['youtube', 'facebook', 'telegram', 'vk', 'reddit', 'mastodon', 'wordpress']);
    const deletes = new Set(['youtube', 'instagram', 'instagram-standalone', 'facebook', 'telegram', 'vk', 'linkedin-page', 'x', 'reddit', 'bluesky', 'mastodon', 'wordpress']);
    const hides = new Set(['youtube', 'instagram', 'instagram-standalone', 'facebook', 'threads', 'wordpress']);
    for (const { id } of providerContracts) {
      const adapter = map.get(id);
      expect(adapter.matrix.supportsEditOwn).toBe(edits.has(id));
      expect(adapter.matrix.supportsDeleteOwn).toBe(deletes.has(id));
      expect(adapter.matrix.supportsHideOrModerate).toBe(hides.has(id));
      expect(typeof adapter.editOwnReply === 'function').toBe(edits.has(id));
      // LinkedIn personal shares a class, but its delete operation returns false.
      expect(typeof adapter.deleteOwnReply === 'function' && id !== 'linkedin').toBe(deletes.has(id));
      expect(typeof adapter.setHiddenState === 'function').toBe(hides.has(id));
    }
  });

  test.each(['x', 'reddit'])('%s: the policy service refuses enabling automatic replies before persisting a policy', async (id) => {
    const { AudienceCommentsPolicyService } = loadTypeScriptModule(`${ROOT}/audience-comments-policy.service.ts`, {
      './providers/comment-provider.registry': { CommentProviderRegistry },
    });
    const repo = { findPolicyByScope: async () => null, upsertPolicy: jest.fn(), writeAuditLog: jest.fn() };
    const prisma = { integration: { findFirst: async () => ({ id: 'channel', providerIdentifier: id, name: id, token: 'test-token' }) } };
    const policy = new AudienceCommentsPolicyService(repo, prisma, reg);
    await expect(policy.updatePolicy('org-1', 'user-1', 'USER', {
      scopeType: 'CHANNEL', integrationId: 'channel', mode: 'AUTOMATIC',
    })).rejects.toMatchObject({ status: 400 });
    expect(repo.upsertPolicy).not.toHaveBeenCalled();
    expect(repo.writeAuditLog).not.toHaveBeenCalled();
  });

  test.each(providerContracts.filter(({ id, group }) => group === 'notApplicable' || (group === 'manualOnly' && id !== 'linkedin')))(
    '$id: explicit manual-assist fallback cannot claim success or call the API', async ({ id, group }) => {
      const adapter = map.get(id);
      const blocker = group === 'notApplicable' ? 'not_applicable_channel_type' : 'unsupported_by_provider_api';
      const auth = { ...defaultAuth, platform: id };
      expect(await adapter.listComments(auth, { externalPostId: 'p-1' })).toMatchObject({
        comments: [], hasMore: false, unavailableReason: blocker, message: expect.any(String),
      });
      await expect(adapter.replyToComment(auth, defaultReply)).rejects.toMatchObject({ code: blocker, provider: id });
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  test('LinkedIn personal profile reports approval restriction, does not support deleting and can reply to a known URN', async () => {
    const request = jest.fn().mockResolvedValue(mockJsonResponse({ id: 'r-1' }));
    const personal = new adapters.LinkedinCommentAdapter('linkedin', request);
    const auth = { ...defaultAuth, platform: 'linkedin', internalId: 'person-1' };
    expect(await personal.listComments(auth, { externalPostId: 'urn:li:share:1' })).toMatchObject({
      comments: [], unavailableReason: 'pending_provider_approval', hasMore: false,
    });
    expect(await personal.deleteOwnReply(auth, { externalPostId: 'urn:li:share:1', externalCommentId: 'c-1' })).toEqual({ ok: false });
    expect(request).not.toHaveBeenCalled();
    expect(await personal.replyToComment(auth, { ...defaultReply, externalPostId: 'urn:li:share:1' })).toMatchObject({ externalReplyId: 'r-1' });
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ actor: 'urn:li:person:person-1', object: 'urn:li:share:1', parentComment: 'c-1' });
  });

  test('YouTube adapter reads threads, tracks quota units (1 read / 50 write), replies, edits, and deletes', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          items: [
            {
              id: 'th-1',
              snippet: {
                totalReplyCount: 1,
                topLevelComment: {
                  id: 'c-1',
                  snippet: {
                    authorChannelId: { value: 'viewer-1' },
                    authorDisplayName: 'Иван',
                    textOriginal: 'Как это настроить?',
                    publishedAt: '2026-12-10T10:00:00Z',
                    updatedAt: '2026-12-10T10:00:00Z',
                    likeCount: 3,
                  },
                },
              },
              replies: {
                comments: [
                  {
                    id: 'r-1',
                    snippet: {
                      authorChannelId: { value: 'ch-owner' },
                      authorDisplayName: 'Мой канал',
                      textOriginal: 'Ответил здесь',
                      publishedAt: '2026-12-10T11:00:00Z',
                      updatedAt: '2026-12-10T11:00:00Z',
                    },
                  },
                ],
              },
            },
          ],
        })
      )
      .mockResolvedValueOnce(mockJsonResponse({ id: 'r-2' }))
      .mockResolvedValueOnce(mockJsonResponse({ id: 'r-2' }))
      .mockResolvedValueOnce(mockJsonResponse({}));

    const yt = new adapters.YoutubeCommentAdapter(fetchMock);
    const auth = { organizationId: 'o1', integrationId: 'i1', platform: 'youtube', internalId: 'ch-owner', accessToken: 'tok' };
    const list = await yt.listComments(auth, { externalPostId: 'vid123' });
    expect(list.quotaUnitsUsed).toBe(1);
    expect(list.comments).toHaveLength(2);
    expect(list.comments[0].isChannelOwner).toBe(false);
    expect(list.comments[1].isChannelOwner).toBe(true);

    const sent = await yt.replyToComment(auth, {
      externalPostId: 'vid123',
      externalThreadId: 'th-1',
      parentExternalCommentId: 'c-1',
      text: 'Вот инструкция',
      idempotencyKey: 'k1',
    });
    expect(sent.externalReplyId).toBe('r-2');
    expect(sent.quotaUnitsUsed).toBe(50);
    expect((await yt.editOwnReply(auth, { externalPostId: 'vid123', externalCommentId: 'r-2', text: 'Updated' })).ok).toBe(true);
    expect((await yt.deleteOwnReply(auth, { externalPostId: 'vid123', externalCommentId: 'r-2' })).ok).toBe(true);
  });

  test('Instagram FB & Standalone adapters target distinct official hosts', async () => {
    for (const [platform, host] of [['instagram', 'graph.facebook.com'], ['instagram-standalone', 'graph.instagram.com']]) {
      const request = jest.fn()
        .mockResolvedValueOnce(mockJsonResponse({ data: [{ id: 'c1', text: 'Вопрос', username: 'viewer', replies: { data: [{ id: 'owner-reply', text: 'Ответ', from: { id: 'ig1' } }] } }] }))
        .mockResolvedValueOnce(mockJsonResponse({ id: 'ig-reply-1' }));
      const adapter = new adapters.InstagramCommentAdapter(platform, request);
      const auth = { ...defaultAuth, platform, internalId: 'ig1' };
      const list = await adapter.listComments(auth, { externalPostId: 'm1' });
      expect(list.comments.map((item) => [item.externalCommentId, item.externalThreadId, item.isChannelOwner])).toEqual([['c1', 'c1', false], ['owner-reply', 'c1', true]]);
      expect(await adapter.replyToComment(auth, { ...defaultReply, externalPostId: 'm1', externalThreadId: 'c1', parentExternalCommentId: 'c1' })).toMatchObject({ externalReplyId: 'ig-reply-1' });
      expect(new URL(request.mock.calls[0][0]).host).toBe(host);
      expect(new URL(request.mock.calls[0][0]).pathname).toBe('/v25.0/m1/comments');
      for (const [url, options] of request.mock.calls) {
        expect(url).not.toContain(auth.accessToken);
        expect(options.headers.Authorization).toBe('Bearer ' + auth.accessToken);
      }
      expect(new URL(request.mock.calls[1][0]).host).toBe(host);
      expect(new URL(request.mock.calls[1][0]).pathname).toBe('/v25.0/c1/replies');
      expect(new URL(request.mock.calls[1][0]).searchParams.get('message')).toBe(defaultReply.text);
    }
  });

  test('VK adapter handles wall posts AND VK Clips using guid idempotency', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockJsonResponse({ response: { count: 1, items: [{ id: 10, from_id: 99, text: 'Классный клип!', date: 1700000000 }], profiles: [{ id: 99, first_name: 'Анна', last_name: 'К.' }] } }))
      .mockResolvedValueOnce(mockJsonResponse({ response: { comment_id: 22 } }))
      .mockResolvedValueOnce(mockJsonResponse({ response: { count: 1, items: [{ id: 12, from_id: 99, text: 'Вопрос к посту' }] } }))
      .mockResolvedValueOnce(mockJsonResponse({ response: { comment_id: 23 } }));
    const vk = new adapters.VkCommentAdapter(fetchMock);
    const auth = { organizationId: 'o1', integrationId: 'i1', platform: 'vk', internalId: '-12345', accessToken: 'tok' };

    const list = await vk.listComments(auth, { externalPostId: 'clip-12345_777' });
    expect(fetchMock.mock.calls[0][0]).toContain('video.getComments');
    expect(list.comments[0].authorName).toBe('Анна К.');

    const reply = await vk.replyToComment(auth, {
      externalPostId: 'clip-12345_777',
      externalThreadId: '10',
      parentExternalCommentId: '10',
      text: 'Спасибо!',
      idempotencyKey: 'vk-guid-1',
    });
    expect(fetchMock.mock.calls[1][0]).toContain('video.createComment');
    expect(fetchMock.mock.calls[1][1].body).toContain('guid=vk-guid-1');
    expect(reply.externalReplyId).toBe('22');

    const wall = await vk.listComments(auth, { externalPostId: 'wall-12345_777' });
    expect(wall.comments[0]).toMatchObject({ externalCommentId: '12', bodyText: 'Вопрос к посту' });
    expect(fetchMock.mock.calls[2][0]).toContain('wall.getComments');
    expect(await vk.replyToComment(auth, { ...defaultReply, externalPostId: 'wall-12345_777', parentExternalCommentId: '12' })).toMatchObject({ externalReplyId: '23' });
    expect(fetchMock.mock.calls[3][0]).toContain('wall.createComment');
    expect(Object.fromEntries(new URLSearchParams(fetchMock.mock.calls[3][1].body))).toMatchObject({ owner_id: '-12345', post_id: '777', reply_to_comment: '12', guid: defaultReply.idempotencyKey });
  });

  test('Threads reads the conversation and sends a two-step reply; X/Reddit auto-mode is forbidden', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockJsonResponse({ data: [{ id: 'c1', text: 'Вопрос', username: 'viewer', root_post: { id: 'p1' }, replied_to: { id: 'p1' } }] }))
      .mockResolvedValueOnce(mockJsonResponse({ id: 'cont-1' }))
      .mockResolvedValueOnce(mockJsonResponse({ id: 'pub-1' }));
    const threads = new adapters.ThreadsCommentAdapter(fetchMock);
    const tAuth = { ...defaultAuth, platform: 'threads', internalId: 'u1' };
    expect((await threads.listComments(tAuth, { externalPostId: 'p1' })).comments[0]).toMatchObject({ externalCommentId: 'c1', parentExternalCommentId: 'p1', bodyText: 'Вопрос', isChannelOwner: false });
    const tRes = await threads.replyToComment(tAuth, { externalPostId: 'p1', externalThreadId: 'p1', parentExternalCommentId: 'c1', text: 'hi', idempotencyKey: 'k' });
    expect(tRes.externalReplyId).toBe('pub-1');
    expect(new URL(fetchMock.mock.calls[0][0]).pathname).toBe('/v1.0/p1/conversation');
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get('reply_to_id')).toBe('c1');
    expect(new URL(fetchMock.mock.calls[2][0]).pathname).toContain('threads_publish');
    expect(new URL(fetchMock.mock.calls[2][0]).searchParams.get('creation_id')).toBe('cont-1');

    expect(COMMENT_PROVIDER_MATRIX.x.supportsAutoMode).toBe(false);
    expect(COMMENT_PROVIDER_MATRIX.reddit.supportsAutoMode).toBe(false);
    expect(COMMENT_PROVIDER_MATRIX.telegram.supportsHistoricalBackfill).toBe(false);
    expect(COMMENT_PROVIDER_MATRIX.tiktok.supportsRead).toBe(false);
    expect(COMMENT_PROVIDER_MATRIX.pinterest.supportsRead).toBe(false);
    expect(COMMENT_PROVIDER_MATRIX.listmonk.applicable).toBe(false);
  });

  test('Telegram Bot API cannot backfill, and a reply targets its discussion group and original message', async () => {
    const env = jest.replaceProperty(process, 'env', { TELEGRAM_TOKEN: '12345:TEST' });
    try {
      const request = jest.fn()
        .mockResolvedValueOnce(mockJsonResponse({ ok: true, result: { message_id: 99 } }))
        .mockResolvedValueOnce(mockJsonResponse({ ok: true }))
        .mockResolvedValueOnce(mockJsonResponse({ ok: true }));
      const adapter = new adapters.TelegramCommentAdapter(request);
      const auth = { ...defaultAuth, platform: 'telegram' };
      const reply = { ...defaultReply, parentExternalCommentId: '17', rawMetadata: { discussionChatId: '-100123' } };
      expect(await adapter.listComments(auth, { externalPostId: 'p1' })).toMatchObject({ comments: [], hasMore: false, unavailableReason: 'supported' });
      expect(request).not.toHaveBeenCalled();
      await expect(adapter.replyToComment(auth, defaultReply)).rejects.toMatchObject({ code: 'missing_permissions' });
      expect(request).not.toHaveBeenCalled();
      expect(await adapter.replyToComment(auth, reply)).toMatchObject({ externalReplyId: '99', rawMetadata: { discussionChatId: '-100123' } });
      expect(await adapter.editOwnReply(auth, { externalPostId: '-100123', externalCommentId: '99', text: 'Правка' })).toEqual({ ok: true });
      expect(await adapter.deleteOwnReply(auth, { externalPostId: '-100123', externalCommentId: '99' })).toEqual({ ok: true });
      expect(request.mock.calls.map(([url]) => new URL(url).pathname.split('/').pop())).toEqual(['sendMessage', 'editMessageText', 'deleteMessage']);
      expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ chat_id: '-100123', text: defaultReply.text, reply_parameters: { message_id: 17 } });
      expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({ chat_id: '-100123', message_id: 99, text: 'Правка' });
      expect(JSON.parse(request.mock.calls[2][1].body)).toMatchObject({ chat_id: '-100123', message_id: 99 });
      request.mockResolvedValueOnce(mockJsonResponse({ok: true, result: {message_id: 100}}));
      const composite = {...reply, parentExternalCommentId: '-100123:18'};
      await expect(adapter.replyToComment(auth,composite)).resolves.toMatchObject({externalReplyId:'-100123:100'});
      expect(JSON.parse(request.mock.calls[3][1].body)).toMatchObject({chat_id:'-100123',reply_parameters:{message_id:18}});
      await expect(adapter.replyToComment(auth, {...composite,parentExternalCommentId:'-100321:18'})).rejects.toMatchObject({code:'missing_permissions'});
      await expect(adapter.replyToComment(auth, {...composite,parentExternalCommentId:'bad-id'})).rejects.toMatchObject({code:'missing_permissions'});
      expect(request).toHaveBeenCalledTimes(4);
    } finally { env.restore(); }
  });

  const publishedAt = '2026-12-10T10:00:00Z';
  const commentText = 'Как это работает?';
  const replyId = 'r-1';
  const wordpressCredentials = { domain: 'https://wp.example', username: 'owner', password: 'application-password' };
  const wordpressToken = Buffer.from(JSON.stringify(wordpressCredentials)).toString('base64');
  const pollCases = [
    {
      id: 'facebook', post: 'p-1', comment: 'c-1', read: 'https://graph.facebook.com/v25.0/p-1/comments', write: 'https://graph.facebook.com/v25.0/c-1/comments',
      response: { data: [{ id: 'c-1', message: commentText, from: { id: 'viewer' }, created_time: publishedAt }] },
      receipt: { id: replyId }, form: { message: defaultReply.text },
    },
    {
      id: 'linkedin-page', post: 'urn:li:share:1', comment: 'c-1', read: 'https://api.linkedin.com/v2/socialActions/urn%3Ali%3Ashare%3A1/comments', write: 'https://api.linkedin.com/v2/socialActions/urn%3Ali%3Ashare%3A1/comments',
      response: { elements: [{ id: 'c-1', actor: 'urn:li:person:viewer', message: { text: commentText } }] },
      receipt: { id: replyId }, json: { actor: 'urn:li:organization:owner', parentComment: 'c-1', message: { text: defaultReply.text } },
    },
    {
      id: 'x', post: 'p-1', comment: 'c-1', read: 'https://api.x.com/2/tweets/search/recent', write: 'https://api.x.com/2/tweets',
      response: { data: [{ id: 'c-1', text: commentText, conversation_id: 'p-1', author_id: 'viewer', created_at: publishedAt }] },
      receipt: { data: { id: replyId } }, json: { text: defaultReply.text, reply: { in_reply_to_tweet_id: 'c-1' } },
    },
    {
      id: 'reddit', post: 't3_p1', comment: 't1_c1', read: 'https://oauth.reddit.com/comments/p1.json', write: 'https://oauth.reddit.com/api/comment',
      response: [{}, { data: { children: [{ kind: 't1', data: { name: 't1_c1', author: 'viewer', parent_id: 't3_p1', body: commentText } }] } }],
      receipt: { json: { data: { things: [{ data: { name: replyId } }] } } }, form: { thing_id: 't1_c1', text: defaultReply.text },
    },
    {
      id: 'bluesky', post: 'at://did:plc:owner/app.bsky.feed.post/1', comment: 'at://did:plc:viewer/app.bsky.feed.post/2',
      auth: { internalId: 'did:plc:owner' }, read: 'https://bsky.social/xrpc/app.bsky.feed.getPostThread', write: 'https://bsky.social/xrpc/com.atproto.repo.createRecord',
      response: { thread: { post: { uri: 'at://did:plc:owner/app.bsky.feed.post/1', cid: 'root-cid' }, replies: [{ post: { uri: 'at://did:plc:viewer/app.bsky.feed.post/2', cid: 'comment-cid', author: { did: 'did:plc:viewer' }, record: { text: commentText } } }] } },
      receipt: { uri: replyId }, json: { repo: 'did:plc:owner', record: { text: defaultReply.text, reply: { root: { cid: 'root-cid' }, parent: { uri: 'at://did:plc:viewer/app.bsky.feed.post/2', cid: 'comment-cid' } } } },
    },
    {
      id: 'mastodon', post: 'p-1', comment: 'c-1', auth: { customInstanceDetails: 'https://mastodon.example' }, read: 'https://mastodon.example/api/v1/statuses/p-1/context', write: 'https://mastodon.example/api/v1/statuses',
      response: { descendants: [{ id: 'c-1', content: `<p>${commentText}</p>`, account: { id: 'viewer' }, in_reply_to_id: 'p-1' }] },
      receipt: { id: replyId }, json: { status: defaultReply.text, in_reply_to_id: 'c-1' },
      headers: { 'Idempotency-Key': defaultReply.idempotencyKey },
    },
    {
      id: 'wordpress', post: '10', comment: '11', auth: { internalId: 'https://wp.example_42', profile: 'owner', accessToken: wordpressToken }, read: 'https://wp.example/wp-json/wp/v2/comments', write: 'https://wp.example/wp-json/wp/v2/comments',
      response: [{ id: 11, author: 2, content: { rendered: `<p>${commentText}</p>` }, status: 'approved' }],
      receipt: { id: replyId }, json: { post: 10, parent: 11, content: defaultReply.text },
      headers: { Authorization: `Basic ${Buffer.from('owner:application-password').toString('base64')}` },
    },
    {
      id: 'discord', post: 'p-1', comment: 'c-1', read: 'https://discord.com/api/v10/channels/p-1/messages', write: 'https://discord.com/api/v10/channels/p-1/messages',
      response: [{ id: 'c-1', author: { id: 'viewer', username: 'viewer' }, content: commentText, timestamp: publishedAt }],
      receipt: { id: replyId }, json: { content: defaultReply.text, message_reference: { message_id: 'c-1' } },
      headers: { Authorization: 'Bot mock-discord-token' },
    },
    {
      id: 'slack', post: 'C1:1765303200.0001', comment: '1765303200.0002', read: 'https://slack.com/api/conversations.replies', write: 'https://slack.com/api/chat.postMessage',
      response: { ok: true, messages: [{ ts: '1765303200.0001', text: 'Root' }, { ts: '1765303200.0002', text: commentText, user: 'viewer' }] },
      receipt: { ok: true, ts: replyId }, json: { channel: 'C1', thread_ts: '1765303200.0001', text: defaultReply.text },
    },
    {
      id: 'lemmy', post: '10', comment: '11', auth: { customInstanceDetails: 'https://lemmy.example' }, read: 'https://lemmy.example/api/v3/comment/list', write: 'https://lemmy.example/api/v3/comment',
      response: { comments: [{ comment: { id: 11, content: commentText }, creator: { id: 'viewer' } }] },
      receipt: { comment_view: { comment: { id: replyId } } }, json: { post_id: 10, parent_id: 11, content: defaultReply.text },
    },
    {
      id: 'gmb', post: 'p-1', comment: 'c-1', auth: { internalId: 'accounts/a/locations/l' }, read: 'https://mybusiness.googleapis.com/v4/accounts/a/locations/l/reviews', write: 'https://mybusiness.googleapis.com/v4/accounts/a/locations/l/reviews/c-1/reply', method: 'PUT',
      response: { reviews: [{ reviewId: 'c-1', name: 'accounts/a/locations/l/reviews/c-1', comment: commentText, reviewer: { displayName: 'Клиент' } }] },
      receipt: { updateTime: replyId }, json: { comment: defaultReply.text },
    },
    {
      id: 'hashnode', post: 'p-1', comment: 'c-1', read: 'https://gql.hashnode.com', write: 'https://gql.hashnode.com',
      response: { data: { post: { comments: { edges: [{ node: { id: 'c-1', content: { markdown: commentText }, author: { id: 'viewer' } } }] } } } },
      receipt: { data: { addReply: { reply: { id: replyId } } } }, json: { variables: { input: { commentId: 'c-1', contentMarkdown: defaultReply.text } } },
    },
    {
      id: 'wrapcast', post: 'p-1', comment: 'c-1', read: 'https://api.neynar.com/v2/farcaster/cast/conversation', write: 'https://api.neynar.com/v2/farcaster/cast',
      response: { conversation: { cast: { direct_replies: [{ hash: 'c-1', text: commentText, author: { fid: 'viewer' }, parent_hash: 'p-1' }] } } },
      receipt: { cast: { hash: replyId } }, json: { signer_uuid: defaultAuth.accessToken, parent: 'c-1', text: defaultReply.text },
      headers: { api_key: 'mock-neynar-key' },
    },
    {
      id: 'whop', post: 'p-1', comment: 'c-1', read: 'https://api.whop.com/api/v1/forum_posts', write: 'https://api.whop.com/api/v1/forum_posts',
      response: { data: [{ id: 'c-1', content: commentText, user: { id: 'viewer' }, parent_id: 'p-1' }] },
      receipt: { id: replyId }, json: { parent_id: 'c-1', content: defaultReply.text },
    },
    {
      id: 'moltbook', post: 'p-1', comment: 'c-1', read: 'https://www.moltbook.com/api/v1/posts/p-1/comments', write: 'https://www.moltbook.com/api/v1/posts/p-1/comments',
      response: { comments: [{ id: 'c-1', content: commentText, author_id: 'viewer' }] },
      receipt: { id: replyId }, json: { content: defaultReply.text, parent_id: 'c-1' },
    },
  ];

  test.each(pollCases)('$id: mock HTTP returns an inbound comment and accepts a targeted reply', async (fixture) => {
    const env = jest.replaceProperty(process, 'env', { DISCORD_BOT_TOKEN_ID: 'mock-discord-token', NEYNAR_API_KEY: 'mock-neynar-key' });
    try {
      const request = jest.fn()
        .mockResolvedValueOnce(mockJsonResponse(fixture.response))
        .mockResolvedValueOnce(mockJsonResponse(fixture.receipt));
      const adapter = buildCommentProviderAdapters(request).get(fixture.id);
      const auth = { ...defaultAuth, platform: fixture.id, ...fixture.auth };
      const result = await adapter.listComments(auth, { externalPostId: fixture.post });
      expect(result.comments).toHaveLength(1);
      const [inbound] = result.comments;
      expect(inbound).toMatchObject({ externalCommentId: fixture.comment, bodyText: commentText, remoteState: 'VISIBLE', isChannelOwner: false });
      expect(inbound.externalThreadId).toBeTruthy();
      expect(await adapter.replyToComment(auth, {
        ...defaultReply, externalPostId: fixture.post, externalThreadId: inbound.externalThreadId,
        parentExternalCommentId: inbound.externalCommentId, rawMetadata: inbound.rawMetadata,
      })).toMatchObject({ externalReplyId: replyId });
      expect(request).toHaveBeenCalledTimes(2);
      expect(request.mock.calls[0][0]).toContain(fixture.read);
      expect(request.mock.calls[1][0]).toContain(fixture.write);
      const options = request.mock.calls[1][1];
      expect(options.method).toBe(fixture.method ?? 'POST');
      if (fixture.json) expect(JSON.parse(options.body)).toMatchObject(fixture.json);
      if (fixture.form) expect(Object.fromEntries(new URLSearchParams(options.body))).toMatchObject(fixture.form);
      if (fixture.headers) expect(options.headers).toMatchObject(fixture.headers);
    } finally { env.restore(); }
  });

  test('Dev.to normalizes comments from its read API but rejects sends without calling the API', async () => {
    const request = jest.fn().mockResolvedValue(mockJsonResponse([{ id_code: 'c-1', body_html: `<p>${commentText}</p>`, user: { username: 'viewer' } }]));
    const adapter = new adapters.DevToCommentAdapter(request);
    const auth = { ...defaultAuth, platform: 'devto' };
    expect((await adapter.listComments(auth, { externalPostId: 'p-1' })).comments[0]).toMatchObject({ externalCommentId: 'c-1', bodyText: commentText, isChannelOwner: false });
    expect(request.mock.calls[0][0]).toBe('https://dev.to/api/comments?a_id=p-1');
    await expect(adapter.replyToComment(auth, defaultReply)).rejects.toMatchObject({ code: 'unsupported_by_provider_api' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  test('WordPress decodes saved credentials, recognizes the numeric owner ID and uses the pagination header', async () => {
    const request = jest.fn()
      .mockResolvedValueOnce(mockJsonResponse([
        { id: 10, author: 42, content: { rendered: '<p>Owner reply</p>' } },
      ], 200, { 'x-wp-totalpages': '2' }))
      .mockResolvedValueOnce(mockJsonResponse([
        { id: 11, author: 7, content: { rendered: '<p>Viewer</p>' } },
      ], 200, { 'x-wp-totalpages': '2' }))
      .mockResolvedValueOnce(mockJsonResponse({ id: 12 }));
    const wordpress = new adapters.WordpressCommentAdapter(request);
    const auth = { ...defaultAuth, platform: 'wordpress', internalId: 'https://wp.example_42', profile: 'owner', accessToken: wordpressToken, customInstanceDetails: 'https://ignored.example' };
    const first = await wordpress.listComments(auth, { externalPostId: '10' }, { limit: 1 });
    expect(first).toMatchObject({ comments: [{ isChannelOwner: true, externalCommentId: '10' }], hasMore: true, nextCursor: '2' });
    const second = await wordpress.listComments(auth, { externalPostId: '10' }, { limit: 1, cursor: first.nextCursor });
    expect(second).toMatchObject({ comments: [{ isChannelOwner: false, externalCommentId: '11' }], hasMore: false, nextCursor: null });
    expect(new URL(request.mock.calls[0][0]).host).toBe('wp.example');
    expect(new URL(request.mock.calls[1][0]).searchParams.get('page')).toBe('2');
    expect(await wordpress.replyToComment(auth, { ...defaultReply, externalPostId: '10', parentExternalCommentId: '11' })).toMatchObject({ externalReplyId: '12' });
    const basic = `Basic ${Buffer.from('owner:application-password').toString('base64')}`;
    expect(request.mock.calls.every(([, options]) => options.headers.Authorization === basic)).toBe(true);
  });

  test.each([
    'not-valid-base64-json',
    Buffer.from(JSON.stringify({ domain: 'https://wp.example', username: 'owner' })).toString('base64'),
    Buffer.from(JSON.stringify({ domain: 'ftp://wp.example', username: 'owner', password: 'secret' })).toString('base64'),
    Buffer.from(JSON.stringify({ domain: 'https://user:secret@wp.example', username: 'owner', password: 'secret' })).toString('base64'),
  ])('WordPress refuses malformed stored credentials before any HTTP request', async (accessToken) => {
    const request = jest.fn();
    const wordpress = new adapters.WordpressCommentAdapter(request);
    const auth = { ...defaultAuth, platform: 'wordpress', accessToken, internalId: 'https://wp.example_42' };
    await expect(wordpress.listComments(auth, { externalPostId: '10' })).rejects.toMatchObject({ code: 'disconnected', message: expect.not.stringContaining('secret') });
    await expect(wordpress.replyToComment(auth, defaultReply)).rejects.toMatchObject({ code: 'disconnected' });
    expect(request).not.toHaveBeenCalled();
  });

  test('Bluesky keeps each first-level reply conversation separate through nested replies', async () => {
    const rootUri = 'at://owner/post/root';
    const node = (uri, cid, replies = []) => ({ post: { uri, cid, author: { did: 'viewer' }, record: { text: uri } }, replies });
    const first = node('at://viewer/post/a', 'cid-a', [node('at://viewer/post/a-child', 'cid-child', [node('at://viewer/post/deep', 'cid-deep')])]);
    const second = node('at://viewer/post/b', 'cid-b', [node('at://viewer/post/b-child', 'cid-other')]);
    const request = jest.fn().mockResolvedValue(mockJsonResponse({ thread: { post: { uri: rootUri, cid: 'root-cid' }, replies: [first, second] } }));
    const bluesky = new adapters.BlueskyCommentAdapter(request);
    const result = await bluesky.listComments({ ...defaultAuth, platform: 'bluesky' }, { externalPostId: rootUri });
    expect(result.comments.map((item) => [item.externalCommentId, item.externalThreadId, item.parentExternalCommentId])).toEqual([
      ['at://viewer/post/a', 'at://viewer/post/a', rootUri],
      ['at://viewer/post/a-child', 'at://viewer/post/a', 'at://viewer/post/a'],
      ['at://viewer/post/deep', 'at://viewer/post/a', 'at://viewer/post/a-child'],
      ['at://viewer/post/b', 'at://viewer/post/b', rootUri],
      ['at://viewer/post/b-child', 'at://viewer/post/b', 'at://viewer/post/b'],
    ]);
    expect(result.comments[2].rawMetadata).toEqual({ cid: 'cid-deep', rootUri, rootCid: 'root-cid' });
  });

  test('Google Business Profile forwards the provider page token', async () => {
    const request = jest.fn()
      .mockResolvedValueOnce(mockJsonResponse({ reviews: [], nextPageToken: 'next-page' }))
      .mockResolvedValueOnce(mockJsonResponse({ reviews: [] }));
    const gmb = new adapters.GmbCommentAdapter(request);
    const auth = { ...defaultAuth, platform: 'gmb', internalId: 'accounts/a/locations/l' };
    const first = await gmb.listComments(auth, { externalPostId: 'p-1' }, { limit: 10 });
    expect(first).toMatchObject({ hasMore: true, nextCursor: 'next-page' });
    expect(await gmb.listComments(auth, { externalPostId: 'p-1' }, { limit: 10, cursor: first.nextCursor })).toMatchObject({ hasMore: false });
    expect(new URL(request.mock.calls[1][0]).searchParams.get('pageToken')).toBe('next-page');
    expect(new URL(request.mock.calls[0][0]).searchParams.get('pageSize')).toBe('10');
  });

  test('Meta HMAC-SHA256 & VK Callback secret webhook verification reject invalid signatures', () => {
    const { verifyMetaWebhookSignature, verifyVkWebhookSecret } = loadTypeScriptModule(
      'apps/backend/src/api/routes/audience-comments-webhook.controller.ts'
    );
    const payload = Buffer.from(JSON.stringify({ entry: [] }));
    const sig = `sha256=${createHmac('sha256', 'my-secret').update(payload).digest('hex')}`;
    expect(verifyMetaWebhookSignature(payload, sig, 'my-secret')).toBe(true);
    expect(verifyMetaWebhookSignature(payload, 'sha256=bad', 'my-secret')).toBe(false);
    expect(verifyMetaWebhookSignature(payload, sig, undefined)).toBe(false);

    expect(verifyVkWebhookSecret('vk-sec', 'vk-sec')).toBe(true);
    expect(verifyVkWebhookSecret('wrong', 'vk-sec')).toBe(false);
  });
});
