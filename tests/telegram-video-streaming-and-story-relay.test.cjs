'use strict';

require('reflect-metadata');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { Readable } = require('node:stream');
const TelegramBotSdk = require('node-telegram-bot-api');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const {
  loadRegistry,
  IDENTITY,
  permissionsService,
  requestContextFor,
  ordinaryWorkspace,
  services: serviceTokens,
} = require('./helpers/agent-capabilities.cjs');

const registry = loadRegistry();
const findCapability = (id) => registry.CAPABILITY_CATALOGUE.find((c) => c.id === id);

const richLayout = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/social/telegram-rich-layout.ts'
);
const tgFormatting = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/social/telegram-formatting.ts'
);
const tgStoryValidation = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/social/telegram-story-validation.ts'
);
const providerDiagnostic = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/social/provider-error-diagnostic.ts'
);
const { channelCapabilitiesFor, channelCapabilitiesOptionsForRow } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/chat/capabilities/catalogue/channel-capabilities.v1.ts'
);
const { MockRedis } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/redis/redis.service.ts'
);

const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function loadTelegramProvider(overrides = {}) {
  return loadTypeScriptModule(
    'libraries/nestjs-libraries/src/integrations/social/telegram.provider.ts',
    {
      './telegram-rich-layout': richLayout,
      './telegram-formatting': tgFormatting,
      './telegram-story-validation': {
        ...tgStoryValidation,
        ...(overrides.storyValidation ?? {}),
      },
      './provider-error-diagnostic': providerDiagnostic,
      './media-upload-sources': overrides.mediaUploadSources ?? {
        openMediaUploadStreams: async (paths) => ({
          sources: paths.map(() => ({ stream: Readable.from(['synthetic-media-bytes']) })),
          close: () => {},
        }),
      },
      'node-telegram-bot-api': { __esModule: true, default: overrides.TelegramBot ?? TelegramBotSdk },
    }
  );
}

// ===========================================================================
// Part 1: Telegram Video Streaming Metadata & Thumbnail
// ===========================================================================
describe('Part 1: Telegram video streaming metadata and JPEG thumbnail extraction', () => {
  test('sendRichMessage, sendVideo, and sendMediaGroup attach supports_streaming, dimensions, duration, and thumb_<index>', async () => {
    const requests = [];
    const server = createServer(async (req, res) => {
      const form = await new Response(Readable.toWeb(req), {
        headers: { 'content-type': req.headers['content-type'] },
      }).formData();
      const entries = {};
      for (const [key, value] of form.entries()) {
        if (typeof value === 'object' && value && 'arrayBuffer' in value) {
          entries[key] = {
            filename: value.name,
            type: value.type,
            bytes: (await value.arrayBuffer()).byteLength,
          };
        } else {
          entries[key] = value;
        }
      }
      requests.push({ url: req.url, entries });
      res.writeHead(200, { 'content-type': 'application/json' });
      const result = req.url.includes('sendMediaGroup')
        ? [{ message_id: 301 }, { message_id: 302 }]
        : { message_id: 201 };
      res.end(JSON.stringify({ ok: true, result }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const prevBase = process.env.TELEGRAM_API_BASE_URL;
    const prevToken = process.env.TELEGRAM_TOKEN;
    process.env.TELEGRAM_API_BASE_URL = `http://127.0.0.1:${port}`;
    process.env.TELEGRAM_TOKEN = '123456:test-video-token';

    try {
      const { TelegramProvider } = loadTelegramProvider({
        storyValidation: {
          probeTelegramVideoMetadataAndThumbnail: async () => ({
            width: 1080,
            height: 1920,
            duration: 14,
            thumbnail: FAKE_JPEG,
          }),
        },
      });
      const provider = new TelegramProvider();

      // 1) sendRichMessage with inline <video>
      const richPreview = 'Demo reel caption';
      const richHtml = '<p>Demo reel caption</p><video src="tg://video?id=media_1"></video>';
      const mediaId = randomUUID();
      await provider.post('cf_news', '-10012345', [
        {
          id: 'p-rich-vid',
          message: richPreview,
          settings: {
            telegramFormat: 'rich',
            telegramRichLayout: {
              html: richHtml,
              mediaIds: [mediaId],
              previewHash: richLayout.telegramRichTextHash(richPreview),
            },
          },
          media: [{ id: mediaId, path: '/uploads/reel.mp4', originalName: 'reel.mp4' }],
        },
      ]);

      // 2) Single sendVideo
      await provider.post('cf_news', '-10012345', [
        {
          id: 'p-single-vid',
          message: 'Single video post',
          media: [{ path: '/uploads/demo.mp4', originalName: 'demo.mp4' }],
        },
      ]);

      // 3) sendMediaGroup with video + photo
      await provider.post('cf_news', '-10012345', [
        {
          id: 'p-group-vid',
          message: 'Album with video',
          media: [
            { path: '/uploads/clip.mp4', originalName: 'clip.mp4' },
            { path: '/uploads/slide.jpg', originalName: 'slide.jpg' },
          ],
        },
      ]);

      expect(requests).toHaveLength(3);

      // Assert sendRichMessage
      expect(requests[0].url).toMatch(/\/sendRichMessage$/);
      const richPayload = JSON.parse(requests[0].entries.rich_message);
      expect(richPayload.media[0].media).toEqual({
        type: 'video',
        media: 'attach://media_1',
        supports_streaming: true,
        width: 1080,
        height: 1920,
        duration: 14,
        thumbnail: 'attach://thumb_0',
      });
      expect(requests[0].entries.thumb_0).toMatchObject({
        filename: 'thumb_0.jpg',
        type: 'image/jpeg',
        bytes: FAKE_JPEG.length,
      });

      // Assert sendVideo
      expect(requests[1].url).toMatch(/\/sendVideo$/);
      expect(requests[1].entries.supports_streaming).toBe('true');
      expect(requests[1].entries.width).toBe('1080');
      expect(requests[1].entries.height).toBe('1920');
      expect(requests[1].entries.duration).toBe('14');
      expect(requests[1].entries.thumbnail).toBe('attach://thumb_0');
      expect(requests[1].entries.thumb_0).toMatchObject({
        filename: 'thumb_0.jpg',
        type: 'image/jpeg',
        bytes: FAKE_JPEG.length,
      });

      // Assert sendMediaGroup
      expect(requests[2].url).toMatch(/\/sendMediaGroup$/);
      const groupMedia = JSON.parse(requests[2].entries.media);
      expect(groupMedia[0]).toMatchObject({
        type: 'video',
        media: 'attach://media_0',
        supports_streaming: true,
        width: 1080,
        height: 1920,
        duration: 14,
        thumbnail: 'attach://thumb_0',
      });
      expect(groupMedia[1]).toMatchObject({
        type: 'photo',
        media: 'attach://media_1',
      });
      expect(requests[2].entries.thumb_0).toMatchObject({
        filename: 'thumb_0.jpg',
        bytes: FAKE_JPEG.length,
      });
    } finally {
      if (prevBase === undefined) delete process.env.TELEGRAM_API_BASE_URL;
      else process.env.TELEGRAM_API_BASE_URL = prevBase;
      if (prevToken === undefined) delete process.env.TELEGRAM_TOKEN;
      else process.env.TELEGRAM_TOKEN = prevToken;
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('fails open when video probe/ffmpeg is unavailable while still setting supports_streaming: true', async () => {
    const sendVideo = jest.fn(async () => ({ message_id: 404 }));
    const request = jest.fn(async () => ({ message_id: 405 }));
    class MockBot {
      sendVideo = sendVideo;
      _request = request;
    }
    const { TelegramProvider } = loadTelegramProvider({
      TelegramBot: MockBot,
      storyValidation: {
        probeTelegramVideoMetadataAndThumbnail: async () => {
          throw new Error('ffprobe ENOENT');
        },
      },
    });
    const provider = new TelegramProvider();

    // Single video falls back cleanly to sendVideo with supports_streaming: true
    await provider.post('cf_news', '-10012345', [
      {
        id: 'p-fallback-vid',
        message: 'Fallback video',
        media: [{ path: '/uploads/fallback.mp4', originalName: 'fallback.mp4' }],
      },
    ]);
    expect(sendVideo).toHaveBeenCalledWith(
      '-10012345',
      expect.any(Readable),
      expect.objectContaining({ supports_streaming: true }),
      expect.objectContaining({ filename: 'fallback.mp4' })
    );

    // Rich video still sets supports_streaming: true and omits thumbnail cleanly
    const richPreview = 'Fallback rich video';
    const richHtml = '<p>Fallback rich video</p><video src="tg://video?id=media_1"></video>';
    const mediaId = randomUUID();
    await provider.post('cf_news', '-10012345', [
      {
        id: 'p-fallback-rich',
        message: richPreview,
        settings: {
          telegramFormat: 'rich',
          telegramRichLayout: {
            html: richHtml,
            mediaIds: [mediaId],
            previewHash: richLayout.telegramRichTextHash(richPreview),
          },
        },
        media: [{ id: mediaId, path: '/uploads/fallback.mp4', originalName: 'fallback.mp4' }],
      },
    ]);
    const [, { formData }] = request.mock.calls[0];
    const parsedRich = JSON.parse(formData.rich_message);
    expect(parsedRich.media[0].media).toEqual({
      type: 'video',
      media: 'attach://media_1',
      supports_streaming: true,
    });
    expect(formData.thumb_0).toBeUndefined();
  });

  test('probeTelegramVideoMetadataAndThumbnail rounds duration, enforces <200KB thumbnail cap, and disposes spooled file', async () => {
    let disposed = false;
    const probed = await tgStoryValidation.probeTelegramVideoMetadataAndThumbnail('/uploads/a.mp4', {
      spoolPath: async () => ({
        path: '/tmp/fake-a.mp4',
        size: 12345,
        dispose: async () => {
          disposed = true;
        },
      }),
      inspectDeps: {
        runFfprobe: async () => ({
          streams: [{ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280 }],
          format: { duration: '12.6' },
        }),
      },
      extractThumbnail: async () => FAKE_JPEG,
    });
    expect(disposed).toBe(true);
    expect(probed).toEqual({
      width: 720,
      height: 1280,
      duration: 13,
      thumbnail: FAKE_JPEG,
    });

    // Oversized thumbnail (>200KB) is dropped fail-open
    const oversized = await tgStoryValidation.probeTelegramVideoMetadataAndThumbnail('/uploads/b.mp4', {
      spoolPath: async () => ({ path: '/tmp/fake-b.mp4', size: 12345, dispose: async () => {} }),
      inspectDeps: {
        runFfprobe: async () => ({
          streams: [{ codec_type: 'video', width: 640, height: 360 }],
          format: { duration: '0.4' },
        }),
      },
      extractThumbnail: async () => Buffer.alloc(201 * 1024, 0xff),
    });
    expect(oversized).toEqual({ width: 640, height: 360, duration: 1 });
  });
});

// ===========================================================================
// Part 2: External Telegram Business Story Relay + Token Encryption + SSRF
// ===========================================================================
describe('Part 2: External Telegram Business Story Relay, encryption, SSRF, and redaction', () => {
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevLoopback = process.env.CF_ALLOW_LOOPBACK_STORY_RELAY;

  beforeAll(() => {
    process.env.JWT_SECRET = 'test-jwt-secret-for-story-relay-encryption-2026';
  });

  afterAll(() => {
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevLoopback === undefined) delete process.env.CF_ALLOW_LOOPBACK_STORY_RELAY;
    else process.env.CF_ALLOW_LOOPBACK_STORY_RELAY = prevLoopback;
  });

  test('validateTelegramStoryRelayUrl allows public HTTPS and rejects HTTP, credentials, localhost, private & link-local IPs', () => {
    delete process.env.CF_ALLOW_LOOPBACK_STORY_RELAY;

    expect(
      tgStoryValidation.validateTelegramStoryRelayUrl('https://aidevteam.ru/api/personal-dm/story')
    ).toBe('https://aidevteam.ru/api/personal-dm/story');

    for (const bad of [
      'http://aidevteam.ru/api/personal-dm/story',
      'https://user:pass@aidevteam.ru/api/personal-dm/story',
      'https://localhost/story',
      'https://sub.localhost/story',
      'https://127.0.0.1/story',
      'https://10.0.0.5/story',
      'https://172.16.0.1/story',
      'https://192.168.1.10/story',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/story',
      'https://[fc00::1]/story',
      'https://[fe80::1]/story',
      'ftp://aidevteam.ru/story',
    ]) {
      expect(() => tgStoryValidation.validateTelegramStoryRelayUrl(bad)).toThrow();
    }

    // Explicit test bypass allows loopback HTTP only
    expect(
      tgStoryValidation.validateTelegramStoryRelayUrl('http://127.0.0.1:4321/story', {
        allowLoopback: true,
      })
    ).toBe('http://127.0.0.1:4321/story');
  });

  test('encrypts/decrypts relay token, extracts relay Business meta, and strips encrypted token for client responses', () => {
    const secret = 'story-relay-super-secret-bearer-token-999';
    const enc = tgStoryValidation.encryptTelegramStoryRelayToken(secret);
    expect(enc).not.toContain(secret);
    expect(tgStoryValidation.decryptTelegramStoryRelayToken(enc)).toBe(secret);

    const additionalSettings = JSON.stringify([
      { key: 'telegramAccountType', title: 'telegramAccountType', value: 'business' },
      { key: 'storyRelayUrl', title: 'storyRelayUrl', value: 'https://aidevteam.ru/api/personal-dm/story' },
      { key: 'storyRelayTokenEnc', title: 'storyRelayTokenEnc', value: enc },
      { key: 'canManageStories', title: 'canManageStories', value: true },
      { key: 'businessConnectionEnabled', title: 'businessConnectionEnabled', value: true },
    ]);

    const meta = tgStoryValidation.extractTelegramBusinessMeta({
      token: 'story-relay:abcdef0123456789',
      additionalSettings,
    });
    expect(meta).toEqual({
      isBusiness: true,
      businessConnectionId: null,
      storyRelayUrl: 'https://aidevteam.ru/api/personal-dm/story',
      storyRelayTokenEnc: enc,
      canManageStories: true,
      isEnabled: true,
    });

    // Capabilities mark relay channel as story-capable
    const capOpts = channelCapabilitiesOptionsForRow({
      providerIdentifier: 'telegram',
      token: 'story-relay:abcdef0123456789',
      additionalSettings,
    });
    expect(capOpts).toEqual({ telegramBusinessStories: true });
    expect(channelCapabilitiesFor('telegram', 'valid', null, capOpts).supportedFormats).toContain('story');

    // Client sanitization strips storyRelayTokenEnc
    const sanitized = tgStoryValidation.sanitizeTelegramAdditionalSettingsForClient(additionalSettings);
    expect(sanitized).toContain('storyRelayUrl');
    expect(sanitized).not.toContain('storyRelayTokenEnc');
    expect(sanitized).not.toContain(enc);
  });

  test('bindStoryRelayConnection probes relay, stores encrypted token, and TelegramProvider POST/DELETE Story via relay without leaking tokens', async () => {
    const RELAY_TOKEN = 'relay-bearer-secret-token-2026-xyz';
    const relayHits = [];
    let failNextPost = false;

    const server = createServer(async (req, res) => {
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${RELAY_TOKEN}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: `Invalid bearer ${auth}` }));
        return;
      }

      if (req.method === 'GET') {
        relayHits.push({ method: 'GET', url: req.url });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, bot: 'personal_dm_bot' }));
        return;
      }

      if (req.method === 'POST') {
        const form = await new Response(Readable.toWeb(req), {
          headers: { 'content-type': req.headers['content-type'] },
        }).formData();
        const media = form.get('media');
        relayHits.push({
          method: 'POST',
          url: req.url,
          mediaType: form.get('mediaType'),
          caption: form.get('caption'),
          activePeriod: form.get('activePeriod'),
          postToChatPage: form.get('postToChatPage'),
          duration: form.get('duration'),
          coverFrameTimestamp: form.get('coverFrameTimestamp'),
          isAnimation: form.get('isAnimation'),
          areas: form.get('areas') ? JSON.parse(String(form.get('areas'))) : undefined,
          mediaFilename: media && typeof media === 'object' ? media.name : null,
        });
        if (failNextPost) {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: `Upstream failed with ${RELAY_TOKEN}` }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            storyId: '98765',
            releaseURL: 'https://t.me/igor_personal/s/98765',
          })
        );
        return;
      }

      if (req.method === 'DELETE') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        relayHits.push({
          method: 'DELETE',
          url: req.url,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(405).end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const relayUrl = `http://127.0.0.1:${server.address().port}/api/personal-dm/story`;
    process.env.CF_ALLOW_LOOPBACK_STORY_RELAY = 'true';

    try {
      const integrations = [];
      const prisma = {
        integration: {
          findFirst: jest.fn(async ({ where }) =>
            integrations.find(
              (row) =>
                row.organizationId === where.organizationId &&
                row.providerIdentifier === where.providerIdentifier &&
                (where.id ? row.id === where.id : true) &&
                (where.OR
                  ? where.OR.some((cond) =>
                      (cond.internalId && row.internalId === cond.internalId) ||
                      (cond.token && row.token === cond.token)
                    )
                  : true)
            ) ?? null
          ),
          create: jest.fn(async ({ data }) => {
            const created = { id: 'int-relay-1', deletedAt: null, ...data };
            integrations.push(created);
            return created;
          }),
          updateMany: jest.fn(async ({ where, data }) => {
            let count = 0;
            for (const row of integrations) {
              if (row.id === where.id && row.organizationId === where.organizationId) {
                Object.assign(row, data);
                count += 1;
              }
            }
            return { count };
          }),
        },
      };

      const { TelegramUpdatesService } = loadTypeScriptModule(
        'libraries/nestjs-libraries/src/integrations/telegram.updates.service.ts',
        {
          '@contentfactory/nestjs-libraries/services/redact.sensitive': {
            redactSensitive: (x) => x,
          },
          'node-telegram-bot-api': { __esModule: true, default: class {} },
        }
      );
      const updates = new TelegramUpdatesService(prisma);

      // Wrong token fails probe and does not leak the token in error message
      const badToken = 'wrong-secret-relay-token-0000';
      await expect(
        updates.bindStoryRelayConnection(
          'org-1',
          'user-1',
          { relayUrl, relayToken: badToken, handle: '@igor_personal' },
          { allowLoopback: true }
        )
      ).rejects.toThrow(/health check failed/i);
      try {
        await updates.bindStoryRelayConnection(
          'org-1',
          'user-1',
          { relayUrl, relayToken: badToken },
          { allowLoopback: true }
        );
      } catch (err) {
        expect(String(err.message)).not.toContain(badToken);
      }

      // Valid token succeeds, persists encrypted token, returns clean response
      const bound = await updates.bindStoryRelayConnection(
        'org-1',
        'user-1',
        { relayUrl, relayToken: RELAY_TOKEN, handle: '@igor_personal' },
        { allowLoopback: true }
      );
      expect(bound).toEqual({
        mode: 'relay',
        integrationId: 'int-relay-1',
        name: '@igor_personal (Stories)',
        handle: 'igor_personal',
        relayUrl,
        canManageStories: true,
        isEnabled: true,
      });
      expect(JSON.stringify(bound)).not.toContain(RELAY_TOKEN);
      expect(JSON.stringify(bound)).not.toContain('storyRelayTokenEnc');

      const savedIntegration = integrations[0];
      expect(savedIntegration.token).toMatch(/^story-relay:[a-f0-9]{16}$/);
      expect(savedIntegration.profile).toBe('igor_personal');
      expect(savedIntegration.additionalSettings).not.toContain(RELAY_TOKEN);
      expect(savedIntegration.additionalSettings).toContain('storyRelayTokenEnc');

      // Publish Story through TelegramProvider -> relay POST
      const { TelegramProvider } = loadTelegramProvider();
      const provider = new TelegramProvider();
      const responses = await provider.post(
        savedIntegration.internalId,
        savedIntegration.token,
        [
          {
            id: 'story-post-1',
            message: '<p>New release live</p>',
            media: [{ path: '/uploads/story-clip.mp4', originalName: 'story-clip.mp4' }],
            settings: {
              telegramFormat: 'story',
              telegramStory: {
                activePeriod: 86400,
                postToChatPage: true,
                durationSeconds: 30,
                coverFrameTimestamp: 1.5,
                isAnimation: false,
                linkArea: { url: 'https://aidevteam.ru/blog/release' },
              },
            },
          },
        ],
        savedIntegration
      );

      expect(responses).toEqual([
        {
          id: 'story-post-1',
          postId: '98765',
          releaseURL: 'https://t.me/igor_personal/s/98765',
          status: 'completed',
        },
      ]);

      const postHit = relayHits.find((h) => h.method === 'POST');
      expect(postHit).toMatchObject({
        mediaType: 'video',
        caption: 'New release live',
        activePeriod: '86400',
        postToChatPage: 'true',
        duration: '30',
        coverFrameTimestamp: '1.5',
        mediaFilename: 'story-clip.mp4',
        areas: [{ type: { type: 'link', url: 'https://aidevteam.ru/blog/release' } }],
      });

      // Delete Story via relay DELETE
      const deleted = await provider.deleteStory('', '98765', savedIntegration);
      expect(deleted).toBe(true);
      const deleteHit = relayHits.find((h) => h.method === 'DELETE');
      expect(deleteHit).toMatchObject({
        method: 'DELETE',
        body: { storyId: '98765' },
      });
      expect(deleteHit.url).toContain('storyId=98765');

      // Relay error never leaks decrypted relay token
      failNextPost = true;
      let capturedError;
      try {
        await provider.post(
          savedIntegration.internalId,
          savedIntegration.token,
          [
            {
              id: 'story-post-fail',
              message: 'Fail check',
              media: [{ path: '/uploads/story.png', originalName: 'story.png' }],
              settings: { telegramFormat: 'story' },
            },
          ],
          savedIntegration
        );
      } catch (err) {
        capturedError = err;
      }
      expect(capturedError).toBeDefined();
      expect(String(capturedError.message || capturedError)).not.toContain(RELAY_TOKEN);
    } finally {
      delete process.env.CF_ALLOW_LOOPBACK_STORY_RELAY;
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('post_publish_ready accepts format "story" on a Telegram Story Relay channel (without businessConnectionId)', async () => {
    const enc = tgStoryValidation.encryptTelegramStoryRelayToken('relay-token-for-mcp-test-123');
    const relayChannel = {
      id: 'ch-tg-relay',
      organizationId: 'org-1',
      internalId: 'story-relay:1234567890abcdef',
      name: '@igor_personal (Stories)',
      profile: 'igor_personal',
      providerIdentifier: 'telegram',
      token: 'story-relay:1234567890abcdef',
      additionalSettings: JSON.stringify([
        { key: 'telegramAccountType', value: 'business' },
        { key: 'storyRelayUrl', value: 'https://aidevteam.ru/api/personal-dm/story' },
        { key: 'storyRelayTokenEnc', value: enc },
        { key: 'canManageStories', value: true },
        { key: 'businessConnectionEnabled', value: true },
      ]),
      disabled: false,
      refreshNeeded: false,
    };
    const photoId = randomUUID();
    const photoRow = {
      id: photoId,
      organizationId: 'org-1',
      name: 'story-photo.jpg',
      originalName: 'story-photo.jpg',
      path: '/uploads/story-photo.jpg',
      fileSize: 500_000,
    };
    const postsDb = new Map();
    const tokenMap = new Map([
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service'].IntegrationService,
        { getIntegrationById: async (_org, id) => (id === relayChannel.id ? relayChannel : null) },
      ],
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/media/media.service'].MediaService,
        { getMediaById: async (_org, id) => (id === photoId ? photoRow : null) },
      ],
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/posts/posts.repository'].PostsRepository,
        { getPost: async (id) => postsDb.get(id) ?? null },
      ],
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/posts/posts.service'].PostsService,
        {
          mapTypeToPost: async (body) => ({ ...body, posts: body.posts.map((p) => ({ ...p, type: body.type })) }),
          validatePosts: async () => [{ valid: true, errors: true, emptyContent: false, tooLong: false }],
          createPost: async (_org, body) => {
            const p = body.posts[0];
            postsDb.set(p.value[0].id, {
              id: p.value[0].id,
              organizationId: 'org-1',
              integrationId: relayChannel.id,
              state: 'DRAFT',
              settings: JSON.stringify(p.settings),
              childrenPost: [],
            });
          },
        },
      ],
      [registry.McpConfirmationService, new registry.McpConfirmationService(new MockRedis())],
    ]);

    const tools = registry.buildMcpCapabilityTools(
      [findCapability('post.publish_ready')],
      {
        services: (t) => t.name === 'PrismaService' ? ordinaryWorkspace : tokenMap.get(t),
        gate: new registry.DoorPolicyGate(permissionsService()),
        language: 'en',
        role: 'EDITOR',
      }
    );

    const res = await tools.post_publish_ready.execute(
      {
        requestId: randomUUID(),
        channelId: relayChannel.id,
        mode: 'draft',
        format: 'story',
        text: 'Story draft over relay',
        mediaIds: [photoId],
        platformSettings: {
          telegram: {
            activePeriod: 86400,
            postToChatPage: true,
          },
        },
      },
      { requestContext: requestContextFor(registry, IDENTITY) }
    );

    expect(res.ok).toBe(true);
    expect(res.summary.state).toBe('DRAFT');
  });
});

// ===========================================================================
// Part 3: MCP Capabilities (`telegram.business_connections` & `telegram.business_connect`)
// ===========================================================================
describe('Part 3: MCP capabilities for Telegram Business Stories (bot & relay)', () => {
  test('enforces ADMIN role, validates bot/relay arguments, and never echoes relayToken', async () => {
    const calls = { list: [], bot: [], relay: [] };
    const updatesMock = {
      listBusinessConnectionsForWorkspace: async (org, user) => {
        calls.list.push({ org, user });
        return [
          {
            businessConnectionId: 'bc-99',
            telegramUserId: '555001',
            telegramUsername: 'igor_biz',
            displayName: 'Igor Biz',
            canManageStories: true,
            canReply: true,
            isEnabled: true,
            boundIntegrationId: null,
            connectedAt: '2026-12-11T10:00:00.000Z',
            revokedAt: null,
          },
        ];
      },
      bindBusinessConnection: async (org, user, input) => {
        calls.bot.push({ org, user, input });
        return {
          businessConnectionId: input.businessConnectionId,
          integrationId: 'int-bc-99',
          name: 'Igor Biz',
          canManageStories: true,
          isEnabled: true,
        };
      },
      bindStoryRelayConnection: async (org, user, input) => {
        calls.relay.push({ org, user, input });
        return {
          mode: 'relay',
          integrationId: 'int-relay-99',
          name: input.displayName || '@igor_biz (Stories)',
          handle: 'igor_biz',
          relayUrl: input.relayUrl,
          canManageStories: true,
          isEnabled: true,
        };
      },
    };

    const tokenMap = new Map([
      [
        serviceTokens['@contentfactory/nestjs-libraries/integrations/telegram.updates.service'].TelegramUpdatesService,
        updatesMock,
      ],
    ]);
    const gate = new registry.DoorPolicyGate(permissionsService());
    const caps = [
      findCapability('telegram.business_connections'),
      findCapability('telegram.business_connect'),
    ];

    // EDITOR cannot see or run admin-only Telegram Business tools
    const editorTools = registry.buildMcpCapabilityTools(caps, {
      services: (t) => t.name === 'PrismaService' ? ordinaryWorkspace : tokenMap.get(t),
      gate,
      language: 'en',
      role: 'EDITOR',
    });
    expect(Object.keys(editorTools)).toEqual([]);

    // ADMIN gets both tools
    const adminTools = registry.buildMcpCapabilityTools(caps, {
      services: (t) => t.name === 'PrismaService' ? ordinaryWorkspace : tokenMap.get(t),
      gate,
      language: 'en',
      role: 'ADMIN',
    });
    expect(Object.keys(adminTools).sort()).toEqual([
      'telegram_business_connect',
      'telegram_business_connections',
    ]);

    const adminCtx = { requestContext: requestContextFor(registry, { ...IDENTITY, role: 'ADMIN' }) };
    const editorCtx = { requestContext: requestContextFor(registry, { ...IDENTITY, role: 'EDITOR' }) };

    // Runtime gate still refuses demoted EDITOR
    const denied = await adminTools.telegram_business_connections.execute({}, editorCtx);
    expect(denied).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });

    // List works for ADMIN
    const listed = await adminTools.telegram_business_connections.execute({}, adminCtx);
    expect(listed.ok).toBe(true);
    expect(listed.summary.untrustedData.value.connections).toHaveLength(1);

    // Missing required fields in bot or relay mode -> coded refusal
    const badBot = await adminTools.telegram_business_connect.execute({ mode: 'bot' }, adminCtx);
    expect(badBot).toMatchObject({ ok: false, code: 'TELEGRAM_BUSINESS_CONNECT_INVALID' });

    const badRelay = await adminTools.telegram_business_connect.execute(
      { mode: 'relay', relayUrl: 'https://aidevteam.ru/api/personal-dm/story' },
      adminCtx
    );
    expect(badRelay).toMatchObject({ ok: false, code: 'TELEGRAM_BUSINESS_CONNECT_INVALID' });

    // Valid bot bind
    const botRes = await adminTools.telegram_business_connect.execute(
      { mode: 'bot', businessConnectionId: 'bc-99' },
      adminCtx
    );
    expect(botRes.ok).toBe(true);
    expect(botRes.summary.untrustedData.value).toMatchObject({
      mode: 'bot',
      businessConnectionId: 'bc-99',
      integrationId: 'int-bc-99',
    });

    // Valid relay bind never echoes relayToken
    const secretToken = 'super-secret-relay-token-mcp-0001';
    const relayRes = await adminTools.telegram_business_connect.execute(
      {
        mode: 'relay',
        relayUrl: 'https://aidevteam.ru/api/personal-dm/story',
        relayToken: secretToken,
        handle: '@igor_biz',
      },
      adminCtx
    );
    expect(relayRes.ok).toBe(true);
    expect(relayRes.summary.untrustedData.value).toMatchObject({
      mode: 'relay',
      integrationId: 'int-relay-99',
      relayUrl: 'https://aidevteam.ru/api/personal-dm/story',
    });
    expect(JSON.stringify(relayRes)).not.toContain(secretToken);
  });
});
