'use strict';

require('reflect-metadata');
const { validate } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const { randomUUID } = require('node:crypto');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const { loadRegistry, IDENTITY, permissionsService, requestContextFor, services: serviceTokens } = require('./helpers/agent-capabilities.cjs');

const registry = loadRegistry();
const { InstagramDto } = loadTypeScriptModule('libraries/nestjs-libraries/src/dtos/posts/providers-settings/instagram.dto.ts');
const { YoutubeSettingsDto } = loadTypeScriptModule('libraries/nestjs-libraries/src/dtos/posts/providers-settings/youtube.settings.dto.ts');
const { TikTokDto } = loadTypeScriptModule('libraries/nestjs-libraries/src/dtos/posts/providers-settings/tiktok.dto.ts');
const { MockRedis } = loadTypeScriptModule('libraries/nestjs-libraries/src/redis/redis.service.ts');

const findCapability = (id) => registry.CAPABILITY_CATALOGUE.find((c) => c.id === id);

function buildMcpHarness(overrides = {}) {
  const postsDb = new Map();
  const createdPayloads = [];
  const channels = new Map([
    ['ch-ig', { id: 'ch-ig', organizationId: 'org-1', internalId: 'ig_1', name: 'IG Channel', providerIdentifier: 'instagram', token: 'ig-tok', disabled: false, refreshNeeded: false }],
    ['ch-yt', { id: 'ch-yt', organizationId: 'org-1', internalId: 'yt_1', name: 'YT Channel', providerIdentifier: 'youtube', token: 'yt-tok', disabled: false, refreshNeeded: false }],
    ['ch-tt', { id: 'ch-tt', organizationId: 'org-1', internalId: 'tt_1', name: 'TT Channel', providerIdentifier: 'tiktok', token: 'tt-tok', disabled: false, refreshNeeded: false, ...overrides.tiktokChannel }],
    ['ch-tg', { id: 'ch-tg', organizationId: 'org-1', internalId: 'tg_chan', name: 'TG Channel', providerIdentifier: 'telegram', token: 'tg-tok', disabled: false, refreshNeeded: false }],
  ]);
  const mediaDb = new Map([
    ['11111111-1111-4111-8111-111111111111', { id: '11111111-1111-4111-8111-111111111111', organizationId: 'org-1', name: 'video.mp4', originalName: 'video.mp4', path: '/uploads/video.mp4' }],
    ['22222222-2222-4222-8222-222222222222', { id: '22222222-2222-4222-8222-222222222222', organizationId: 'org-1', name: 'cover.jpg', originalName: 'cover.jpg', path: '/uploads/cover.jpg' }],
    ['33333333-3333-4333-8333-333333333333', { id: '33333333-3333-4333-8333-333333333333', organizationId: 'org-1', name: 'slide.webp', originalName: 'slide.webp', path: '/uploads/slide.webp' }],
    ['44444444-4444-4444-8444-444444444444', { id: '44444444-4444-4444-8444-444444444444', organizationId: 'org-1', name: 'bad.png', originalName: 'bad.png', path: '/uploads/bad.png' }],
  ]);

  const tiktokCreatorInfo = overrides.creatorInfo || (async () => ({
    creatorNickname: 'Creator',
    privacyLevelOptions: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'],
    commentDisabled: false,
    duetDisabled: false,
    stitchDisabled: true,
    maxVideoDurationSeconds: 180,
  }));

  const confirmations = new registry.McpConfirmationService(new MockRedis());

  const tokenMap = new Map([
    [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service'].IntegrationService, {
      getIntegrationById: async (org, id) => {
        const ch = channels.get(id);
        return ch && ch.organizationId === org ? ch : null;
      },
    }],
    [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/media/media.service'].MediaService, {
      getMediaById: async (org, id) => {
        const m = mediaDb.get(id);
        return m && m.organizationId === org ? m : null;
      },
    }],
    [serviceTokens['@contentfactory/nestjs-libraries/integrations/integration.manager'].IntegrationManager, {
      getSocialIntegration: (provider) => provider === 'tiktok' ? { creatorInfo: tiktokCreatorInfo } : {},
    }],
    ...(overrides.refreshService
      ? [[serviceTokens['@contentfactory/nestjs-libraries/integrations/refresh.integration.service'].RefreshIntegrationService, overrides.refreshService]]
      : []),
    [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/posts/posts.repository'].PostsRepository, {
      getPost: async (id, _inc, org) => {
        const row = postsDb.get(id);
        return row && row.organizationId === org ? row : null;
      },
    }],
    [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/posts/posts.service'].PostsService, {
      mapTypeToPost: async (body) => ({
        ...body,
        posts: body.posts.map((p) => ({ ...p, type: body.type })),
      }),
      validatePosts: async () => [{ valid: true, errors: true, emptyContent: false, tooLong: false }],
      createPost: async (org, body, source, options) => {
        createdPayloads.push({ org, body, source, options });
        const item = body.posts[0];
        const [root, child] = item.value;
        postsDb.set(root.id, {
          id: root.id,
          organizationId: org,
          integrationId: item.integration.id,
          state: body.type === 'draft' ? 'DRAFT' : 'QUEUE',
          editorialStage: item.editorialStage ?? null,
          publishDate: body.date,
          settings: JSON.stringify(item.settings),
          releaseId: null,
          releaseURL: null,
          childrenPost: child
            ? [{ id: child.id, state: body.type === 'draft' ? 'DRAFT' : 'QUEUE', releaseId: null, error: null }]
            : [],
        });
        return [{ postId: root.id, integration: item.integration.id }];
      },
    }],
    [registry.McpConfirmationService, confirmations],
  ]);

  const services = (token) => tokenMap.get(token);
  const gate = new registry.DoorPolicyGate(permissionsService());
  const tools = registry.buildMcpCapabilityTools(
    [findCapability('post.publish_ready'), findCapability('post.publication_status')],
    { services, gate, language: 'en', role: 'EDITOR' }
  );

  const call = (toolName, args) => {
    const requestContext = requestContextFor(registry, IDENTITY);
    return tools[toolName].execute(args, { requestContext });
  };

  return { call, postsDb, createdPayloads, confirmations };
}

describe('post_publish_ready and post_publication_status', () => {
  test('draft and reserve execute without confirmation and expose DRAFT / RESERVED status', async () => {
    const h = buildMcpHarness();
    const draftReq = {
      requestId: randomUUID(),
      channelId: 'ch-ig',
      mode: 'draft',
      format: 'reel',
      text: 'Exact caption verbatim',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      coverMediaId: '22222222-2222-4222-8222-222222222222',
      firstComment: 'First IG comment',
      platformSettings: { instagram: { shareToFeed: true, collaborators: ['@partner'] } },
    };
    const draftRes = await h.call('post_publish_ready', draftReq);
    expect(draftRes.ok).toBe(true);
    expect(draftRes.summary).toMatchObject({ state: 'DRAFT', firstCommentState: 'PENDING' });
    // Draft has child post created too
    expect(h.postsDb.get(draftRes.summary.postId).childrenPost).toHaveLength(1);

    const reserveReq = {
      requestId: randomUUID(),
      channelId: 'ch-yt',
      mode: 'reserve',
      format: 'short',
      text: 'YT Shorts description verbatim',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      coverMediaId: '22222222-2222-4222-8222-222222222222',
      platformSettings: {
        youtube: { title: 'Short Title', visibility: 'unlisted', madeForKids: false, tags: ['ai'], categoryId: '28' },
      },
    };
    const reserveRes = await h.call('post_publish_ready', reserveReq);
    expect(reserveRes.ok).toBe(true);
    expect(reserveRes.summary).toMatchObject({ state: 'RESERVED' });
    const status = await h.call('post_publication_status', { requestId: reserveReq.requestId });
    expect(status.summary).toMatchObject({ state: 'RESERVED', postId: reserveRes.summary.postId });
  });

  test('schedule and publish_now require 24h SHA-256 confirmation, reject tampering/replay, and preserve requestId idempotency', async () => {
    const h = buildMcpHarness();
    const futureIso = new Date(Date.now() + 2 * 3600_000).toISOString();
    const schedReq = {
      requestId: randomUUID(),
      channelId: 'ch-ig',
      mode: 'schedule',
      format: 'reel',
      text: 'Scheduled verbatim text',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      scheduledAt: futureIso,
      timeZone: 'Europe/Moscow',
    };

    const preview = await h.call('post_publish_ready', schedReq);
    expect(preview.ok).toBe(true);
    expect(preview.summary.needsConfirmation).toBe(true);
    expect(preview.summary.confirmation).toMatch(/^cf-/);
    expect(preview.summary.next).toContain('24 hours');
    expect(h.createdPayloads).toHaveLength(0);

    // Tampered text is rejected
    const tampered = await h.call('post_publish_ready', {
      ...schedReq,
      text: 'Changed text',
      confirmation: preview.summary.confirmation,
    });
    expect(tampered).toMatchObject({ ok: false, code: 'CONFIRMATION_INVALID' });
    expect(h.createdPayloads).toHaveLength(0);

    // Valid confirmation schedules post
    const scheduled = await h.call('post_publish_ready', {
      ...schedReq,
      confirmation: preview.summary.confirmation,
    });
    expect(scheduled.ok).toBe(true);
    expect(scheduled.summary.state).toBe('SCHEDULED');
    expect(h.createdPayloads).toHaveLength(1);

    // Replay of confirmation or same requestId never creates a second post
    const idempotent = await h.call('post_publish_ready', {
      ...schedReq,
      confirmation: preview.summary.confirmation,
    });
    expect(idempotent).toMatchObject({ ok: false, code: 'CONFIRMATION_INVALID' });
    expect(h.createdPayloads).toHaveLength(1);

    const byDraftIdempotent = await h.call('post_publish_ready', { ...schedReq, mode: 'draft' });
    expect(byDraftIdempotent.ok).toBe(true);
    expect(byDraftIdempotent.summary.postId).toBe(scheduled.summary.postId);
    expect(h.createdPayloads).toHaveLength(1);
  });

  test('isolated firstComment failure preserves root PUBLISHED status and reports firstCommentState=FAILED', async () => {
    const h = buildMcpHarness();
    const req = {
      requestId: randomUUID(),
      channelId: 'ch-yt',
      mode: 'publish_now',
      format: 'long_video',
      text: 'Full YT description',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      firstComment: 'Pinned links here',
      platformSettings: {
        youtube: { title: 'Deep Dive', visibility: 'public', madeForKids: false },
      },
    };
    const preview = await h.call('post_publish_ready', req);
    const queued = await h.call('post_publish_ready', { ...req, confirmation: preview.summary.confirmation });
    expect(queued.summary.state).toBe('PROCESSING');

    // Simulate worker publishing root successfully, then failing on isolated child comment
    const stored = h.postsDb.get(queued.summary.postId);
    stored.state = 'PUBLISHED';
    stored.releaseId = 'yt-video-99';
    stored.releaseURL = 'https://www.youtube.com/watch?v=yt-video-99';
    stored.childrenPost[0].state = 'ERROR';
    stored.childrenPost[0].error = 'Comments disabled on video';

    const status = await h.call('post_publication_status', { requestId: req.requestId });
    expect(status.summary).toEqual({
      postId: queued.summary.postId,
      channelId: 'ch-yt',
      state: 'PUBLISHED',
      providerPostId: 'yt-video-99',
      publishedUrl: 'https://www.youtube.com/watch?v=yt-video-99',
      firstCommentState: 'FAILED',
      firstCommentId: null,
      firstCommentError: 'Comments disabled on video',
      manualFollowUps: [],
    });
  });

  test('maps settings with 100% UI DTO parity and returns honest manualFollowUps', async () => {
    const h = buildMcpHarness();

    const igReq = {
      requestId: randomUUID(),
      channelId: 'ch-ig',
      mode: 'draft',
      format: 'reel',
      text: 'IG Reel text',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      coverMediaId: '22222222-2222-4222-8222-222222222222',
      firstComment: 'Comment!',
      platformSettings: {
        instagram: {
          shareToFeed: true,
          collaborators: ['@alice'],
          pinToProfileRequested: true,
          pinFirstCommentRequested: true,
        },
      },
    };
    const igRes = await h.call('post_publish_ready', igReq);
    expect(igRes.summary.manualFollowUps).toHaveLength(2);
    const igDto = plainToInstance(InstagramDto, h.createdPayloads[0].body.posts[0].settings);
    expect(await validate(igDto)).toHaveLength(0);
    expect(igDto).toMatchObject({ post_type: 'post', share_to_feed: true, collaborators: [{ label: 'alice' }] });

    const ytReq = {
      requestId: randomUUID(),
      channelId: 'ch-yt',
      mode: 'draft',
      format: 'short',
      text: 'YT text',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      coverMediaId: '22222222-2222-4222-8222-222222222222',
      platformSettings: {
        youtube: { title: 'YT Title', visibility: 'public', madeForKids: true, tags: ['tag1'], categoryId: '22', playlistId: 'PL-1' },
      },
    };
    const ytRes = await h.call('post_publish_ready', ytReq);
    expect(ytRes.summary.manualFollowUps[0]).toContain('PL-1');
    const ytDto = plainToInstance(YoutubeSettingsDto, h.createdPayloads[1].body.posts[0].settings);
    expect(await validate(ytDto)).toHaveLength(0);
    expect(ytDto).toMatchObject({
      title: 'YT Title',
      type: 'public',
      selfDeclaredMadeForKids: 'yes',
      categoryId: '22',
      tags: [{ value: 'tag1', label: 'tag1' }],
      thumbnail: { id: '22222222-2222-4222-8222-222222222222', path: '/uploads/cover.jpg' },
    });
  });

  test('TikTok DIRECT_POST requires live creatorInfo privacyLevel, shows disclosures in preview, and passes TikTokDto', async () => {
    const h = buildMcpHarness();

    // Missing privacyLevel refused
    const missingPrivacy = await h.call('post_publish_ready', {
      requestId: randomUUID(),
      channelId: 'ch-tt',
      mode: 'publish_now',
      format: 'short',
      text: 'TikTok caption',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      platformSettings: { tiktok: { contentPostingMethod: 'DIRECT_POST' } },
    });
    expect(missingPrivacy).toMatchObject({ ok: false, code: 'POST_PUBLISH_SETTINGS_INVALID' });

    // Privacy option not in live creatorInfo refused
    const disallowedPrivacy = await h.call('post_publish_ready', {
      requestId: randomUUID(),
      channelId: 'ch-tt',
      mode: 'publish_now',
      format: 'short',
      text: 'TikTok caption',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      platformSettings: { tiktok: { contentPostingMethod: 'DIRECT_POST', privacyLevel: 'MUTUAL_FOLLOW_FRIENDS' } },
    });
    expect(disallowedPrivacy).toMatchObject({ ok: false, code: 'POST_PUBLISH_SETTINGS_INVALID' });

    // PNG photo rejected for TikTok
    const pngPhoto = await h.call('post_publish_ready', {
      requestId: randomUUID(),
      channelId: 'ch-tt',
      mode: 'draft',
      format: 'carousel',
      text: 'TikTok photo',
      mediaIds: ['44444444-4444-4444-8444-444444444444'],
      platformSettings: { tiktok: { contentPostingMethod: 'UPLOAD' } },
    });
    expect(pngPhoto).toMatchObject({ ok: false, code: 'POST_PUBLISH_FORMAT_INVALID' });

    // Valid DIRECT_POST with branded content shows both disclosure URLs in confirmation question
    const ttReq = {
      requestId: randomUUID(),
      channelId: 'ch-tt',
      mode: 'publish_now',
      format: 'short',
      text: 'TikTok branded caption',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      firstComment: 'Link in bio',
      platformSettings: {
        tiktok: {
          contentPostingMethod: 'DIRECT_POST',
          privacyLevel: 'PUBLIC_TO_EVERYONE',
          allowComment: true,
          allowDuet: true,
          allowStitch: false,
          isAigc: true,
          disclose: true,
          brandContentToggle: true,
        },
      },
    };
    const preview = await h.call('post_publish_ready', ttReq);
    expect(preview.ok).toBe(true);
    expect(preview.summary.needsConfirmation).toBe(true);
    expect(preview.summary.question.untrustedData.value).toContain('music-usage-confirmation');
    expect(preview.summary.question.untrustedData.value).toContain('bc-policy');

    const published = await h.call('post_publish_ready', { ...ttReq, confirmation: preview.summary.confirmation });
    expect(published.ok).toBe(true);
    expect(published.summary.manualFollowUps[0]).toContain('first comment manually');
    const ttDto = plainToInstance(TikTokDto, h.createdPayloads[0].body.posts[0].settings);
    expect(await validate(ttDto)).toHaveLength(0);
  });

  test('TikTok DIRECT_POST refreshes an expired token before creatorInfo and retries once on RefreshToken error', async () => {
    const refresh = jest.fn(async (integ) => {
      integ.token = 'fresh-tt-token';
      integ.refreshToken = 'fresh-tt-refresh';
      integ.tokenExpiration = new Date(Date.now() + 82800_000);
      return {
        id: 'tt_1',
        name: 'TT Channel',
        accessToken: 'fresh-tt-token',
        refreshToken: 'fresh-tt-refresh',
        expiresIn: 82800,
        picture: '',
        username: 'creator',
      };
    });
    const creatorInfo = jest.fn(async (token) => {
      expect(token).toBe('fresh-tt-token');
      return {
        creatorNickname: 'Creator',
        privacyLevelOptions: ['SELF_ONLY'],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoDurationSeconds: 180,
      };
    });
    const h = buildMcpHarness({
      tiktokChannel: {
        token: 'expired-tt-token',
        refreshToken: 'tt-refresh-secret',
        tokenExpiration: new Date(Date.now() - 60_000),
      },
      refreshService: { refresh },
      creatorInfo,
    });
    const preview = await h.call('post_publish_ready', {
      requestId: randomUUID(),
      channelId: 'ch-tt',
      mode: 'publish_now',
      format: 'short',
      text: 'TikTok refreshed',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      platformSettings: { tiktok: { contentPostingMethod: 'DIRECT_POST', privacyLevel: 'SELF_ONLY' } },
    });
    expect(preview.ok).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(creatorInfo).toHaveBeenCalledWith('fresh-tt-token');

    // Retry path when tokenExpiration looks valid but TikTok rejects with RefreshToken
    const { RefreshToken } = loadTypeScriptModule('libraries/nestjs-libraries/src/integrations/social.abstract.ts');
    const retryCreatorInfo = jest
      .fn()
      .mockRejectedValueOnce(new RefreshToken('tiktok', '{}', '{}', 'expired'))
      .mockResolvedValue({
        creatorNickname: 'Creator',
        privacyLevelOptions: ['SELF_ONLY'],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoDurationSeconds: 180,
      });
    const hRetry = buildMcpHarness({
      tiktokChannel: {
        token: 'revoked-tt-token',
        refreshToken: 'tt-refresh-secret',
        tokenExpiration: new Date(Date.now() + 3600_000),
      },
      refreshService: { refresh },
      creatorInfo: retryCreatorInfo,
    });
    const retryPreview = await hRetry.call('post_publish_ready', {
      requestId: randomUUID(),
      channelId: 'ch-tt',
      mode: 'publish_now',
      format: 'short',
      text: 'TikTok retried',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      platformSettings: { tiktok: { contentPostingMethod: 'DIRECT_POST', privacyLevel: 'SELF_ONLY' } },
    });
    expect(retryPreview.ok).toBe(true);
    expect(retryCreatorInfo).toHaveBeenNthCalledWith(1, 'revoked-tt-token');
    expect(retryCreatorInfo).toHaveBeenCalledWith('fresh-tt-token');

    // Clean coded failure without leaking secrets when refresh fails
    const hFail = buildMcpHarness({
      tiktokChannel: {
        token: 'expired-tt-token',
        refreshToken: 'secret-refresh-should-not-leak',
        tokenExpiration: new Date(Date.now() - 60_000),
      },
      refreshService: { refresh: async () => false },
    });
    const failed = await hFail.call('post_publish_ready', {
      requestId: randomUUID(),
      channelId: 'ch-tt',
      mode: 'publish_now',
      format: 'short',
      text: 'TikTok failed',
      mediaIds: ['11111111-1111-4111-8111-111111111111'],
      platformSettings: { tiktok: { contentPostingMethod: 'DIRECT_POST', privacyLevel: 'SELF_ONLY' } },
    });
    expect(failed).toMatchObject({ ok: false, code: 'POST_PUBLISH_TIKTOK_CREATOR_UNAVAILABLE' });
    expect(JSON.stringify(failed)).not.toContain('secret-refresh-should-not-leak');
  });
});
