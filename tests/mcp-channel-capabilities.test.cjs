'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const { loadRegistry, IDENTITY, permissionsService, requestContextFor, services: serviceTokens } = require('./helpers/agent-capabilities.cjs');

const registry = loadRegistry();
const { computeTokenStatusV1, channelCapabilitiesFor } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/chat/capabilities/catalogue/channel-capabilities.v1.ts'
);

const channelsListCap = registry.CAPABILITY_CATALOGUE.find((c) => c.id === 'channels.list');
const channelOpenCap = registry.CAPABILITY_CATALOGUE.find((c) => c.id === 'channel.open');

describe('channels_list and channel_open capabilities + safe tokenStatus', () => {
  test('computeTokenStatusV1 returns bounded enum values relative to nowMs', () => {
    const now = Date.now();
    expect(computeTokenStatusV1({ refreshNeeded: false, disabled: false, tokenExpiration: new Date(now + 30 * 86400_000) }, now)).toBe('valid');
    expect(computeTokenStatusV1({ refreshNeeded: false, disabled: false, tokenExpiration: new Date(now + 3 * 86400_000) }, now)).toBe('expiring_soon');
    expect(computeTokenStatusV1({ refreshNeeded: false, disabled: false, tokenExpiration: new Date(now - 1000) }, now)).toBe('needs_reconnect');
    expect(computeTokenStatusV1({ refreshNeeded: true, disabled: false, tokenExpiration: new Date(now + 30 * 86400_000) }, now)).toBe('needs_reconnect');
    expect(computeTokenStatusV1({ refreshNeeded: false, disabled: true, tokenExpiration: null }, now)).toBe('needs_reconnect');
    expect(computeTokenStatusV1({ refreshNeeded: false, disabled: false, tokenExpiration: null }, now)).toBe('valid');

    // Refreshable separate-refresh-token OAuth providers stay 'valid' across short access-token expiry
    for (const providerIdentifier of ['youtube', 'tiktok', 'vk']) {
      expect(computeTokenStatusV1({
        providerIdentifier,
        hasRefreshToken: true,
        refreshNeeded: false,
        disabled: false,
        tokenExpiration: new Date(now - 3600_000),
      }, now)).toBe('valid');
      expect(computeTokenStatusV1({
        providerIdentifier,
        hasRefreshToken: true,
        refreshNeeded: true,
        disabled: false,
        tokenExpiration: new Date(now + 30 * 86400_000),
      }, now)).toBe('needs_reconnect');
    }

    // Non-separate-refresh-token & self-refreshing providers still reflect tokenExpiration window
    for (const providerIdentifier of ['facebook', 'instagram', 'instagram-standalone', 'threads']) {
      expect(computeTokenStatusV1({
        providerIdentifier,
        hasRefreshToken: true,
        refreshNeeded: false,
        disabled: false,
        tokenExpiration: new Date(now - 1000),
      }, now)).toBe('needs_reconnect');
      expect(computeTokenStatusV1({
        providerIdentifier,
        hasRefreshToken: true,
        refreshNeeded: false,
        disabled: false,
        tokenExpiration: new Date(now + 3 * 86400_000),
      }, now)).toBe('expiring_soon');
    }
  });

  test('channelCapabilitiesFor describes IG, IG standalone, YouTube, TikTok, Telegram, and fallback', () => {
    expect(channelCapabilitiesFor('instagram', 'valid')).toMatchObject({
      supportedFormats: ['reel', 'story', 'post', 'carousel'],
      supportsCustomCover: true,
      supportsFirstComment: true,
      tokenStatus: 'valid',
    });
    expect(channelCapabilitiesFor('instagram-standalone', 'expiring_soon')).toMatchObject({
      supportedFormats: ['reel', 'story', 'post', 'carousel'],
      supportsCustomCover: true,
      supportsFirstComment: true,
      tokenStatus: 'expiring_soon',
    });
    expect(channelCapabilitiesFor('youtube', 'valid')).toMatchObject({
      supportedFormats: ['short', 'long_video'],
      supportsCustomCover: true,
      supportsFirstComment: true,
      maxVideoDurationSeconds: 180,
      maxCaptionLength: 5000,
    });
    expect(channelCapabilitiesFor('tiktok', 'valid')).toMatchObject({
      supportedFormats: ['post', 'reel', 'short', 'carousel'],
      supportsCustomCover: false,
      supportsFirstComment: false,
      acceptedVideoMimeTypes: ['video/mp4'],
    });
    expect(channelCapabilitiesFor('telegram', 'valid')).toMatchObject({
      supportedFormats: ['rich', 'caption'],
      supportsFirstComment: false,
      maxVideoSizeBytes: 52_428_800,
    });
    expect(
      channelCapabilitiesFor('telegram', 'valid', null, { telegramBusinessStories: true })
    ).toMatchObject({
      supportedFormats: ['rich', 'caption', 'story'],
      supportsFirstComment: false,
      maxVideoSizeBytes: 52_428_800,
    });
    expect(channelCapabilitiesFor('threads', 'needs_reconnect')).toMatchObject({
      supportedFormats: ['post', 'carousel'],
      maxCaptionLength: 500,
      tokenStatus: 'needs_reconnect',
    });
    expect(channelCapabilitiesFor('vk', 'valid')).toMatchObject({
      supportedFormats: ['post', 'carousel', 'clip'],
      maxCaptionLength: 2048,
      supportsFirstComment: true,
    });
    expect(channelCapabilitiesFor('linkedin', 'valid')).toMatchObject({
      supportedFormats: ['post', 'carousel'],
      maxCaptionLength: 3000,
    });
    expect(channelCapabilitiesFor('linkedin-page', 'valid')).toMatchObject({
      supportedFormats: ['post', 'carousel'],
      maxCaptionLength: 3000,
    });
  });

  test('channels_list and channel_open expose capabilities and tokenStatus without leaking tokens or expiration dates', async () => {
    const now = Date.now();
    const soonIso = new Date(now + 2 * 86400_000).toISOString();
    const rows = [
      { id: 'c-ig', name: 'IG Main', providerIdentifier: 'instagram', disabled: false, refreshNeeded: false, _count: { posts: 4 } },
      { id: 'c-yt', name: 'YT Main', providerIdentifier: 'youtube', disabled: false, refreshNeeded: false, _count: { posts: 1 } },
      { id: 'c-tt', name: 'TT Main', providerIdentifier: 'tiktok', disabled: false, refreshNeeded: true, _count: { posts: 0 } },
    ];
    const tokenStatuses = {
      'c-ig': computeTokenStatusV1({ tokenExpiration: soonIso }, now),
      'c-yt': 'valid',
      'c-tt': 'needs_reconnect',
    };

    const integrationServiceMock = {
      getIntegrationsForChannelList: async () => rows,
      getChannelTokenStatuses: async () => tokenStatuses,
      getWritingProfile: async () => ({ stored: false, profile: {}, provider: { maxLength: 2200 } }),
      getPlanMode: async () => ({ integrationId: 'c-ig', planMode: 'reserve', chosen: false }),
    };
    const postsServiceMock = {
      channelPostIds: async () => ['p1', 'p2'],
    };

    const tokens = new Map([
      [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service'].IntegrationService, integrationServiceMock],
      [serviceTokens['@contentfactory/nestjs-libraries/database/prisma/posts/posts.service'].PostsService, postsServiceMock],
    ]);
    const prisma = {integration: {findFirst: async ({where}) => rows.find(row => row.id === where.id)}};
    const services = (t) => t.name === 'PrismaService' ? prisma : tokens.get(t);
    const gate = new registry.DoorPolicyGate(permissionsService());
    const tools = registry.buildMcpCapabilityTools([channelsListCap, channelOpenCap], {
      services,
      gate,
      language: 'en',
      role: 'USER',
    });
    const requestContext = requestContextFor(registry, { ...IDENTITY, role: 'USER' });

    const listResult = await tools.channels_list.execute({}, { requestContext });
    expect(listResult.ok).toBe(true);
    const listed = listResult.summary.untrustedData.value.channels;
    expect(listed.find((c) => c.id === 'c-ig').capabilities).toMatchObject({
      supportedFormats: ['reel', 'story', 'post', 'carousel'],
      tokenStatus: 'expiring_soon',
    });
    expect(listed.find((c) => c.id === 'c-yt')).toBeUndefined();
    expect(await tools.channel_open.execute({ channelId: 'c-yt' }, { requestContext }))
      .toMatchObject({ok: false, code: 'YOUTUBE_DATA_RESTRICTED'});
    expect(listed.find((c) => c.id === 'c-tt').capabilities.tokenStatus).toBe('needs_reconnect');
    expect(JSON.stringify(listResult)).not.toContain(soonIso);
    expect(JSON.stringify(listResult)).not.toContain('tokenExpiration');
    expect(JSON.stringify(listResult)).not.toContain('refreshToken');

    const openResult = await tools.channel_open.execute({ channelId: 'c-ig' }, { requestContext });
    expect(openResult.ok).toBe(true);
    expect(openResult.summary.untrustedData.value.capabilities).toMatchObject({
      supportedFormats: ['reel', 'story', 'post', 'carousel'],
      supportsCustomCover: true,
      supportsFirstComment: true,
      tokenStatus: 'expiring_soon',
    });
    expect(JSON.stringify(openResult)).not.toContain(soonIso);
  });
});
