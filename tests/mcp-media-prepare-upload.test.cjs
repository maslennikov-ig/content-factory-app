'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const { loadRegistry, IDENTITY, permissionsService, exceptions } = require('./helpers/agent-capabilities.cjs');

const { MockRedis } = loadTypeScriptModule('libraries/nestjs-libraries/src/redis/redis.service.ts');
const { openDiskUploadV1 } = loadTypeScriptModule('libraries/nestjs-libraries/src/upload/disk.upload.v1.ts');
const { inspectUploadedMediaFileV1 } = loadTypeScriptModule('libraries/nestjs-libraries/src/chat/media/mcp-media-inspection.v1.ts');
const { MAX_AUDIO_UPLOAD_SIZE, MAX_IMAGE_UPLOAD_SIZE, MAX_SUBTITLE_UPLOAD_SIZE, MAX_VIDEO_UPLOAD_SIZE, maxUploadSizeForMimeType } =
  loadTypeScriptModule('libraries/nestjs-libraries/src/upload/upload.limits.ts');

function createUploadHarness() {
  const redis = new MockRedis();
  const rows = new Map();
  const storedBytes = new Map();
  const media = {
    async getMediaById(org, id) {
      const row = rows.get(id);
      return row && row.organizationId === org && !row.deletedAt ? row : null;
    },
    async saveFile(org, name, filePath, originalName) {
      const row = { id: randomUUID(), name, path: filePath, originalName, organizationId: org };
      rows.set(row.id, row);
      return row;
    },
  };
  const organizations = {
    async getOrgsByUserId() {
      return [{ id: IDENTITY.organizationId, createdAt: new Date(Date.now() - 86_400_000), users: [{ disabled: false, role: 'EDITOR' }] }];
    },
  };
  const users = { async getUserById() { return { activated: true }; } };
  const permissions = permissionsService();
  const serviceModule = loadTypeScriptModule('libraries/nestjs-libraries/src/chat/media/mcp-media-upload.service.v1.ts', {
    '@contentfactory/nestjs-libraries/database/prisma/media/media.service': { MediaService: class MediaService {} },
    '@contentfactory/nestjs-libraries/database/prisma/organizations/organization.service': { OrganizationService: class OrganizationService {} },
    '@contentfactory/nestjs-libraries/database/prisma/users/users.service': { UsersService: class UsersService {} },
    '@contentfactory/backend/services/auth/permissions/permissions.service': { PermissionsService: class PermissionsService {} },
    '@contentfactory/backend/services/auth/permissions/permission.exception.class': exceptions,
    '@contentfactory/nestjs-libraries/redis/redis.service': { ioRedis: redis },
    '@contentfactory/nestjs-libraries/upload/upload.factory': {
      UploadFactory: {
        createStorage: () => ({
          async uploadFileFromDiskV1(file) {
            const source = await openDiskUploadV1(file);
            try {
              const chunks = [];
              for await (const chunk of source.stream) chunks.push(chunk);
              const outPath = `/uploads/${randomUUID()}.${source.extension}`;
              storedBytes.set(outPath, Buffer.concat(chunks));
              return { path: outPath, originalname: file.originalname, mimetype: source.mimetype };
            } finally {
              await source.close();
            }
          },
        }),
      },
    },
  });
  const service = new serviceModule.McpMediaUploadServiceV1(media, organizations, users, permissions);
  return { service, storedBytes };
}

async function samplePayloads() {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM9sAAAAASUVORK5CYII=', 'base64');
  const jpeg = await sharp({ create: { width: 16, height: 9, channels: 3, background: { r: 10, g: 20, b: 30 } } }).jpeg().toBuffer();
  const webp = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 10, g: 20, b: 30 } } }).webp().toBuffer();
  const mp4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypisom'), Buffer.from([0, 0, 2, 0]), Buffer.from('isomiso2mp41')]);
  const mov = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x14]), Buffer.from('ftypqt  '), Buffer.from([0, 0, 0, 0]), Buffer.from('qt  ')]);
  const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]);
  const wav = Buffer.concat([
    Buffer.from('RIFF'), Buffer.from([36, 0, 0, 0]), Buffer.from('WAVEfmt '),
    Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x80, 0xbb, 0, 0, 0, 0xee, 2, 0, 2, 0, 16, 0]),
    Buffer.from('data'), Buffer.from([0, 0, 0, 0]),
  ]);
  const vtt = Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:03.250\nLine one\n', 'utf8');
  const srt = Buffer.from('1\n00:00:01,000 --> 00:00:04,500\nLine one\n', 'utf8');
  return [
    { kind: 'image', mimeType: 'image/png', name: 'a.png', bytes: png },
    { kind: 'image', mimeType: 'image/jpeg', name: 'a.jpg', bytes: jpeg },
    { kind: 'image', mimeType: 'image/webp', name: 'a.webp', bytes: webp },
    { kind: 'video', mimeType: 'video/mp4', name: 'a.mp4', bytes: mp4 },
    { kind: 'video', mimeType: 'video/quicktime', name: 'a.mov', bytes: mov },
    { kind: 'audio', mimeType: 'audio/mpeg', name: 'a.mp3', bytes: mp3 },
    { kind: 'audio', mimeType: 'audio/wav', name: 'a.wav', bytes: wav },
    { kind: 'subtitle', mimeType: 'text/vtt', name: 'a.vtt', bytes: vtt },
    { kind: 'subtitle', mimeType: 'application/x-subrip', name: 'a.srt', bytes: srt },
  ];
}

describe('media_prepare_upload + ffprobe/sharp/subtitle inspection', () => {
  let tmpDir;
  let prevMcpEnabled;
  let prevBackendUrl;
  let prevFrontendUrl;
  beforeAll(() => {
    prevMcpEnabled = process.env.MCP_ENABLED;
    prevBackendUrl = process.env.NEXT_PUBLIC_BACKEND_URL;
    prevFrontendUrl = process.env.FRONTEND_URL;
    process.env.MCP_ENABLED = 'true';
    process.env.NEXT_PUBLIC_BACKEND_URL = 'https://factory.example/api';
    process.env.FRONTEND_URL = 'https://factory.example';
  });
  afterAll(() => {
    if (prevMcpEnabled === undefined) delete process.env.MCP_ENABLED;
    else process.env.MCP_ENABLED = prevMcpEnabled;
    if (prevBackendUrl === undefined) delete process.env.NEXT_PUBLIC_BACKEND_URL;
    else process.env.NEXT_PUBLIC_BACKEND_URL = prevBackendUrl;
    if (prevFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontendUrl;
  });
  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-prep-upload-'));
  });
  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  test('upload size limits support >=512MB video, 100MB audio, 2MB subtitle, 10MB image', () => {
    expect(MAX_VIDEO_UPLOAD_SIZE).toBeGreaterThanOrEqual(512 * 1024 * 1024);
    expect(maxUploadSizeForMimeType('video/mp4')).toBe(MAX_VIDEO_UPLOAD_SIZE);
    expect(maxUploadSizeForMimeType('video/quicktime')).toBe(MAX_VIDEO_UPLOAD_SIZE);
    expect(maxUploadSizeForMimeType('audio/mpeg')).toBe(MAX_AUDIO_UPLOAD_SIZE);
    expect(maxUploadSizeForMimeType('audio/wav')).toBe(MAX_AUDIO_UPLOAD_SIZE);
    expect(maxUploadSizeForMimeType('text/vtt')).toBe(MAX_SUBTITLE_UPLOAD_SIZE);
    expect(maxUploadSizeForMimeType('application/x-subrip')).toBe(MAX_SUBTITLE_UPLOAD_SIZE);
    expect(maxUploadSizeForMimeType('image/png')).toBe(MAX_IMAGE_UPLOAD_SIZE);
  });

  test('supports all 9 MIME types via streaming prepareUpload, SHA-256 verification, and status inspection', async () => {
    const { service, storedBytes } = createUploadHarness();
    const cases = await samplePayloads();
    for (const item of cases) {
      const proof = randomBytes(32).toString('base64url');
      const proofDigest = createHash('sha256').update(proof).digest('hex');
      const fileDigest = createHash('sha256').update(item.bytes).digest('hex');
      const prepared = await service.prepareUpload(IDENTITY, item.kind, {
        name: item.name,
        size: item.bytes.length,
        mimeType: item.mimeType,
        sha256: fileDigest,
        uploadProofSha256: proofDigest,
      });
      expect(prepared.kind).toBe(item.kind);
      expect(prepared.mimeType).toBe(item.mimeType);

      const bound = await service.claim(proof);
      const spoolPath = path.join(tmpDir, item.name);
      await fs.writeFile(spoolPath, item.bytes);
      const result = await service.upload(bound, {
        originalname: item.name,
        size: item.bytes.length,
        path: spoolPath,
        mimetype: item.mimeType,
      });
      expect(result.state).toBe('ready');
      expect(result.sha256).toBe(fileDigest);
      expect(result.media.mediaId).toBeTruthy();
      expect(result.inspection).toBeDefined();
      expect(result.inspection.fileSizeBytes).toBe(item.bytes.length);
      expect(storedBytes.size).toBeGreaterThan(0);

      // Replay of same proof fails
      await expect(service.claim(proof)).rejects.toThrow();
    }
  });

  test('rejects invalid subtitles, kind/MIME mismatches, and digest mismatches', async () => {
    const { service } = createUploadHarness();
    await expect(service.prepareUpload(IDENTITY, 'image', {
      name: 'clip.mp4',
      size: 100,
      mimeType: 'video/mp4',
      sha256: 'a'.repeat(64),
      uploadProofSha256: 'b'.repeat(64),
    })).rejects.toThrow();

    // Corrupt VTT missing WEBVTT header
    const badVtt = Buffer.from('00:00:00.000 --> 00:00:01.000\nmissing header\n', 'utf8');
    const badPath = path.join(tmpDir, 'bad.vtt');
    await fs.writeFile(badPath, badVtt);
    await expect(openDiskUploadV1({
      path: badPath,
      size: badVtt.length,
      originalname: 'bad.vtt',
      mimetype: 'text/vtt',
    })).rejects.toThrow('Unsupported file type.');

    // Invalid UTF-8 in SRT
    const invalidUtf8 = Buffer.from([0x80, 0x81, 0x82, 0x31]);
    const badSrtPath = path.join(tmpDir, 'bad.srt');
    await fs.writeFile(badSrtPath, invalidUtf8);
    await expect(openDiskUploadV1({
      path: badSrtPath,
      size: invalidUtf8.length,
      originalname: 'bad.srt',
      mimetype: 'application/x-subrip',
    })).rejects.toThrow('Unsupported file type.');

    // Digest mismatch fails upload
    const proof = randomBytes(32).toString('base64url');
    const mp4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypisom'), Buffer.from([0, 0, 2, 0]), Buffer.from('isomiso2mp41')]);
    await service.prepareUpload(IDENTITY, 'video', {
      name: 'bad-digest.mp4',
      size: mp4.length,
      mimeType: 'video/mp4',
      sha256: '0'.repeat(64),
      uploadProofSha256: createHash('sha256').update(proof).digest('hex'),
    });
    const bound = await service.claim(proof);
    const mp4Path = path.join(tmpDir, 'bad-digest.mp4');
    await fs.writeFile(mp4Path, mp4);
    await expect(service.upload(bound, {
      originalname: 'bad-digest.mp4',
      size: mp4.length,
      path: mp4Path,
      mimetype: 'video/mp4',
    })).rejects.toThrow(/digest/);
  });

  test('ffprobe inspection returns measured facts and all compatibility warnings', async () => {
    const clean = await inspectUploadedMediaFileV1('/fake/clip.mp4', 'video/mp4', 12_345_678, {
      runFfprobe: async () => ({
        streams: [
          { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1080, height: 1920, avg_frame_rate: '30000/1001', bit_rate: '8000000' },
          { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000' },
        ],
        format: { duration: '45.5', bit_rate: '8200000' },
      }),
    });
    expect(clean).toEqual({
      width: 1080,
      height: 1920,
      fps: 29.97,
      durationSeconds: 45.5,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioSampleRate: 48000,
      pixelFormat: 'yuv420p',
      bitRate: 8200000,
      hasAudio: true,
      fileSizeBytes: 12_345_678,
      aspectRatio: '9:16',
      warnings: [],
    });

    const problematic = await inspectUploadedMediaFileV1('/fake/bad.mov', 'video/quicktime', 99_000_000, {
      runFfprobe: async () => ({
        streams: [
          { codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p10le', width: 3840, height: 2160, avg_frame_rate: '60/1' },
          { codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100' },
        ],
        format: { duration: '195', bit_rate: '25000000' },
      }),
    });
    expect(problematic.warnings).toHaveLength(7);
    expect(problematic.warnings.join('\n')).toMatch(/h264/i);
    expect(problematic.warnings.join('\n')).toMatch(/yuv420p/i);
    expect(problematic.warnings.join('\n')).toMatch(/aac/i);
    expect(problematic.warnings.join('\n')).toMatch(/48000/i);
    expect(problematic.warnings.join('\n')).toMatch(/20 Mbps/i);
    expect(problematic.warnings.join('\n')).toMatch(/90s/i);
    expect(problematic.warnings.join('\n')).toMatch(/180s/i);

    const unavailable = await inspectUploadedMediaFileV1('/fake/missing.mp4', 'video/mp4', 1000, {
      runFfprobe: async () => { throw new Error('ENOENT'); },
    });
    expect(unavailable.fileSizeBytes).toBe(1000);
    expect(unavailable.warnings[0]).toContain('ffprobe unavailable');
  });

  test('media_prepare_photo capability remains backward compatible', async () => {
    const { service } = createUploadHarness();
    const registry = loadRegistry();
    const cap = registry.CAPABILITY_CATALOGUE.find((c) => c.id === 'media.prepare_photo');
    expect(cap).toBeDefined();
    const proof = randomBytes(32).toString('base64url');
    const out = await cap.run(
      { ...IDENTITY, entrance: 'mcp', service: () => service },
      { photo: { name: 'legacy.png', size: 68, sha256: 'a'.repeat(64), uploadProofSha256: createHash('sha256').update(proof).digest('hex') } }
    );
    expect(out.transport).toBe('multipart');
    expect(out.uploadUrl).toContain('/mcp-media/upload');
  });
});
