'use strict';

require('reflect-metadata');
const { Module, NotFoundException } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const {
  createMediaPullUrlV1,
  signMediaPullTokenV1,
  verifyMediaPullTokenV1,
} = loadTypeScriptModule('libraries/nestjs-libraries/src/chat/media/media-pull-url.v1.ts', {
  '@contentfactory/nestjs-libraries/database/prisma/media/media.service': { MediaService: class MediaService {} },
  '@contentfactory/nestjs-libraries/database/prisma/oauth/mcp-urls': {
    mcpUrls: () => (process.env.NEXT_PUBLIC_BACKEND_URL ? { issuer: process.env.NEXT_PUBLIC_BACKEND_URL } : null),
  },
});

describe('HMAC Pull-URL (/api/mcp-media/pull/:token/:filename)', () => {
  const prevEnv = { ...process.env };
  let tmpDir;
  let app;
  let baseUrl;
  const mediaRows = new Map();

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-pull-url-'));
    process.env.JWT_SECRET = 'test-jwt-secret-for-pull-url-0123456789';
    delete process.env.MEDIA_PULL_URL_SECRET;
    process.env.STORAGE_PROVIDER = 'local';
    process.env.UPLOAD_DIRECTORY = tmpDir;
    process.env.FRONTEND_URL = 'http://frontend.test';

    const { readMediaSource } = loadTypeScriptModule('libraries/helpers/src/utils/media.source.ts');
    const lookup = require('mime-types').lookup;

    const fakeMediaService = {
      async openOwnedMediaV1(organizationId, mediaId, options = {}) {
        const row = mediaRows.get(mediaId);
        if (!row || row.deletedAt || row.organizationId !== organizationId) {
          throw new NotFoundException();
        }
        const source = await readMediaSource(row.path, {
          signal: options.signal,
          range: options.range,
          localMetadataOnly: options.localMetadataOnly,
        });
        return {
          ...source,
          contentType: lookup(row.path) || 'application/octet-stream',
          filename: row.name,
        };
      },
    };

    const pullModule = loadTypeScriptModule('libraries/nestjs-libraries/src/chat/media/media-pull-url.v1.ts', {
      '@contentfactory/nestjs-libraries/database/prisma/oauth/mcp-urls': {
        mcpUrls: () => (process.env.NEXT_PUBLIC_BACKEND_URL ? { issuer: process.env.NEXT_PUBLIC_BACKEND_URL } : null),
      },
    });
    const pullServiceModule = loadTypeScriptModule('libraries/nestjs-libraries/src/chat/media/media-pull-url.service.v1.ts', {
      '@contentfactory/nestjs-libraries/database/prisma/media/media.service': { MediaService: class MediaService {} },
      './media-pull-url.v1': pullModule,
    });
    const mockUploadModule = { McpMediaUploadServiceV1: class McpMediaUploadServiceV1 {} };
    const controllerModule = loadTypeScriptModule('apps/backend/src/api/routes/mcp-media.controller.ts', {
      '@contentfactory/nestjs-libraries/chat/media/mcp-media-upload.service.v1': mockUploadModule,
      '@contentfactory/nestjs-libraries/chat/media/media-pull-url.service.v1': pullServiceModule,
    });

    const pullService = new pullServiceModule.MediaPullUrlServiceV1(fakeMediaService);
    class TestModule {}
    Module({
      controllers: [controllerModule.McpMediaControllerV1],
      providers: [
        { provide: mockUploadModule.McpMediaUploadServiceV1, useValue: {} },
        { provide: pullServiceModule.MediaPullUrlServiceV1, useValue: pullService },
        controllerModule.McpMediaTicketInterceptorV1,
      ],
    })(TestModule);

    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    process.env.NEXT_PUBLIC_BACKEND_URL = baseUrl;
  });

  afterAll(async () => {
    await app?.close().catch(() => {});
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    process.env = prevEnv;
  });

  test('signs clean path-based URLs without query parameters and verifies HMAC with timingSafeEqual', () => {
    const nowMs = Date.now();
    const url = createMediaPullUrlV1({
      organizationId: 'org-1',
      mediaId: 'media-1',
      filename: 'reel_master.mp4',
      baseUrl: 'https://factory.aidevteam.ru/api',
      nowMs,
    });
    const parsed = new URL(url);
    expect(parsed.search).toBe('');
    expect(parsed.hash).toBe('');
    expect(parsed.pathname).toMatch(/^\/api\/mcp-media\/pull\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}\/reel_master\.mp4$/);

    const token = parsed.pathname.split('/')[4];
    const verified = verifyMediaPullTokenV1(token, { nowMs: nowMs + 10_000 });
    expect(verified).toMatchObject({ organizationId: 'org-1', mediaId: 'media-1', purpose: 'provider_fetch' });

    // Expired after 30 minutes
    expect(verifyMediaPullTokenV1(token, { nowMs: nowMs + 31 * 60 * 1000 })).toBeNull();
    // Tampered token rejected
    const tampered = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a');
    expect(verifyMediaPullTokenV1(tampered, { nowMs })).toBeNull();
    // Wrong purpose rejected
    const [payloadB64] = token.split('.');
    const badPayload = Buffer.from(JSON.stringify({ organizationId: 'org-1', mediaId: 'media-1', purpose: 'admin', exp: Math.floor(nowMs / 1000) + 600 })).toString('base64url');
    expect(verifyMediaPullTokenV1(`${badPayload}.${token.split('.')[1]}`, { nowMs })).toBeNull();
    expect(payloadB64.length).toBeGreaterThan(10);
  });

  test('serves HEAD (200), GET (200), Range (206), 416, and 404 for expired/forged/foreign/deleted media', async () => {
    const mediaId = randomUUID();
    const payload = Buffer.from('0123456789ABCDEF');
    const relPath = '2026/12/test-video.mp4';
    await fs.mkdir(path.join(tmpDir, '2026', '12'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, relPath), payload);
    mediaRows.set(mediaId, { id: mediaId, organizationId: 'org-1', name: 'test-video.mp4', path: `/uploads/${relPath}`, deletedAt: null });

    const pullUrl = createMediaPullUrlV1({
      organizationId: 'org-1',
      mediaId,
      filename: 'test-video.mp4',
      baseUrl,
    });

    const headRes = await fetch(pullUrl, { method: 'HEAD', redirect: 'manual' });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('accept-ranges')).toBe('bytes');
    expect(headRes.headers.get('content-length')).toBe(String(payload.length));
    expect(headRes.headers.get('content-type')).toBe('video/mp4');
    expect(headRes.headers.get('cache-control')).toBe('private, no-store');
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    const getRes = await fetch(pullUrl, { redirect: 'manual' });
    expect(getRes.status).toBe(200);
    expect(Buffer.from(await getRes.arrayBuffer())).toEqual(payload);

    const rangeRes = await fetch(pullUrl, { headers: { Range: 'bytes=2-5' }, redirect: 'manual' });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 2-5/${payload.length}`);
    expect(Buffer.from(await rangeRes.arrayBuffer())).toEqual(Buffer.from('2345'));

    const badRangeRes = await fetch(pullUrl, { headers: { Range: 'bytes=999-1005' }, redirect: 'manual' });
    expect(badRangeRes.status).toBe(416);

    // Forged signature -> 404 (even if only a trailing base64url char is altered)
    const token = pullUrl.split('/pull/')[1].split('/')[0];
    const forgedTail = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    expect((await fetch(`${baseUrl}/mcp-media/pull/${forgedTail}/test-video.mp4`)).status).toBe(404);
    const [payloadPart, sigPart] = token.split('.');
    const forgedHead = `${payloadPart}.${(sigPart[0] === 'A' ? 'B' : 'A')}${sigPart.slice(1)}`;
    expect((await fetch(`${baseUrl}/mcp-media/pull/${forgedHead}/test-video.mp4`)).status).toBe(404);

    // Expired token -> 404
    const expiredToken = signMediaPullTokenV1({
      organizationId: 'org-1',
      mediaId,
      ttlSeconds: 1,
      nowMs: Date.now() - 60_000,
    });
    expect((await fetch(`${baseUrl}/mcp-media/pull/${expiredToken}/test-video.mp4`)).status).toBe(404);

    // Foreign org -> 404
    const foreignUrl = createMediaPullUrlV1({
      organizationId: 'org-foreign',
      mediaId,
      filename: 'test-video.mp4',
      baseUrl,
    });
    expect((await fetch(foreignUrl)).status).toBe(404);

    // Deleted media -> 404
    mediaRows.get(mediaId).deletedAt = new Date();
    expect((await fetch(pullUrl)).status).toBe(404);
  });
});
