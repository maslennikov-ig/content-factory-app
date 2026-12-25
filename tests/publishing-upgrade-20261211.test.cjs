'use strict';

require('reflect-metadata');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { spawnSync } = require('node:child_process');
const { Readable } = require('node:stream');
const TelegramBotSdk = require('node-telegram-bot-api');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const {
  loadRegistry,
  IDENTITY,
  permissionsService,
  exceptions,
  requestContextFor,
  ordinaryWorkspace,
  services: serviceTokens,
} = require('./helpers/agent-capabilities.cjs');

const ROOT = path.resolve(__dirname, '..');
const registry = loadRegistry();
const resolveToken = (map) => (token) => token.name === 'PrismaService' ? ordinaryWorkspace : map.get(token);
const findCapability = (id) => registry.CAPABILITY_CATALOGUE.find((c) => c.id === id);

// ---------------------------------------------------------------------------
// Shared module loaders
// ---------------------------------------------------------------------------
const uploadLimits = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/upload/upload.limits.ts'
);
const docSniff = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/upload/document-sniff.v1.ts'
);
const { openDiskUploadV1 } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/upload/disk.upload.v1.ts'
);
const { CustomFileValidationPipe } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/upload/custom.upload.validation.ts'
);
const { inspectUploadedMediaFileV1 } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/chat/media/mcp-media-inspection.v1.ts'
);
const { mediaPresentationKind } = loadTypeScriptModule(
  'libraries/helpers/src/utils/media-kind.ts'
);
const { ValidUrlExtension } = loadTypeScriptModule(
  'libraries/helpers/src/utils/valid.url.path.ts'
);
const richLayout = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/social/telegram-rich-layout.ts'
);
const tgFormatting = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/social/telegram-formatting.ts'
);
const tgStoryValidation = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/social/telegram-story-validation.ts'
);
const tgParser = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/telegram.update.parser.ts'
);
const providerDiagnostic = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/integrations/social/provider-error-diagnostic.ts'
);
const { channelCapabilitiesFor, telegramMaxVideoSizeBytes } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/chat/capabilities/catalogue/channel-capabilities.v1.ts'
);
const { MockRedis } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/redis/redis.service.ts'
);

function buildZipWithEntry(entryName, content = 'hello') {
  const nameBuf = Buffer.from(entryName, 'utf8');
  const dataBuf = Buffer.from(content, 'utf8');
  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt32LE(dataBuf.length, 18);
  localHeader.writeUInt32LE(dataBuf.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(localHeader, 30);

  const centralHeader = Buffer.alloc(46 + nameBuf.length);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt32LE(dataBuf.length, 20);
  centralHeader.writeUInt32LE(dataBuf.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  nameBuf.copy(centralHeader, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralHeader.length, 12);
  eocd.writeUInt32LE(localHeader.length + dataBuf.length, 16);

  return Buffer.concat([localHeader, dataBuf, centralHeader, eocd]);
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ===========================================================================
// Area 1: PDF & Document Uploads (`honey-o1f81v`)
// ===========================================================================
describe('Area 1: PDF & Document uploads and Telegram sendDocument / <tg-document>', () => {
  let tmpDir;
  beforeEach(() => {
    tmpDir = makeTempDir('cf-doc-area1-');
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('validates PDF, .docx, .xlsx, .md, .txt, .zip and rejects oversized/bad MIME/NUL-byte Markdown', async () => {
    const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8');
    const docxBuf = buildZipWithEntry('word/document.xml', '<w:document/>');
    const xlsxBuf = buildZipWithEntry('xl/workbook.xml', '<workbook/>');
    const zipBuf = buildZipWithEntry('archive.txt', 'plain');
    const mdBuf = Buffer.from('# Релиз\n\nПривет **мир**!\n', 'utf8');
    const txtBuf = Buffer.from('Обычный текст на русском.\n', 'utf8');

    const cases = [
      { name: 'guide.pdf', mime: 'application/pdf', buf: pdfBuf, ext: 'pdf' },
      { name: 'brief.docx', mime: docSniff.DOCX_MIME, buf: docxBuf, ext: 'docx' },
      { name: 'sheet.xlsx', mime: docSniff.XLSX_MIME, buf: xlsxBuf, ext: 'xlsx' },
      { name: 'notes.md', mime: 'text/markdown', buf: mdBuf, ext: 'md' },
      { name: 'plain.txt', mime: 'text/plain', buf: txtBuf, ext: 'txt' },
      { name: 'bundle.zip', mime: 'application/zip', buf: zipBuf, ext: 'zip' },
    ];

    const pipe = new CustomFileValidationPipe('ru');
    for (const c of cases) {
      const f = path.join(tmpDir, c.name);
      fs.writeFileSync(f, c.buf);
      const opened = await openDiskUploadV1({
        path: f,
        size: c.buf.length,
        originalname: c.name,
        mimetype: c.mime,
      });
      try {
        expect(opened.mimetype).toBe(c.mime);
        expect(opened.extension).toBe(c.ext);
      } finally {
        await opened.close();
      }

      const transformed = await pipe.transform({
        buffer: c.buf,
        fieldname: 'file',
        mimetype: c.mime,
        originalname: c.name,
        size: c.buf.length,
      });
      expect(transformed.mimetype).toBe(c.mime);
      expect(mediaPresentationKind({ name: c.name })).toBe('document');
      expect(new ValidUrlExtension().validate(`https://cdn.example/${c.name}`)).toBe(true);
    }

    // > 50 MB document rejection
    await expect(
      pipe.transform({
        buffer: pdfBuf,
        fieldname: 'file',
        mimetype: 'application/pdf',
        originalname: 'huge.pdf',
        size: uploadLimits.MAX_DOCUMENT_UPLOAD_SIZE + 1,
      })
    ).rejects.toThrow(/50 МБ/);

    // HTML / SVG disguised as document or bad MIME rejected
    const htmlFile = path.join(tmpDir, 'bad.html');
    fs.writeFileSync(htmlFile, '<html><script>alert(1)</script></html>', 'utf8');
    await expect(
      openDiskUploadV1({
        path: htmlFile,
        size: fs.statSync(htmlFile).size,
        originalname: 'bad.html',
        mimetype: 'text/html',
      })
    ).rejects.toThrow(/Unsupported/);

    await expect(
      pipe.transform({
        buffer: Buffer.from('<svg></svg>', 'utf8'),
        fieldname: 'file',
        mimetype: 'image/svg+xml',
        originalname: 'icon.svg',
        size: 11,
      })
    ).rejects.toThrow();

    // NUL byte or invalid UTF-8 inside .md rejected
    const binMd = path.join(tmpDir, 'binary.md');
    fs.writeFileSync(binMd, Buffer.from([0x23, 0x20, 0x00, 0xff, 0xfe]));
    await expect(
      openDiskUploadV1({
        path: binMd,
        size: 5,
        originalname: 'binary.md',
        mimetype: 'text/markdown',
      })
    ).rejects.toThrow(/Unsupported/);
    await expect(
      pipe.transform({
        buffer: Buffer.from([0x23, 0x20, 0x00, 0xff, 0xfe]),
        fieldname: 'file',
        mimetype: 'text/markdown',
        originalname: 'binary.md',
        size: 5,
      })
    ).rejects.toThrow();

    // PDF header inspection check
    const brokenPdf = path.join(tmpDir, 'broken.pdf');
    fs.writeFileSync(brokenPdf, Buffer.from('NOT-A-PDF-HEADER', 'utf8'));
    const inspectedBroken = await inspectUploadedMediaFileV1(brokenPdf, 'application/pdf', 16);
    expect(inspectedBroken.warnings.some((w) => /PDF header/i.test(w))).toBe(true);
  });

  test('McpMediaUploadServiceV1 prepareUpload(kind: "document") + upload saves fileSize and mediaId', async () => {
    const pdfBuf = Buffer.from('%PDF-1.7\n%doc\n', 'utf8');
    const sha256 = createHash('sha256').update(pdfBuf).digest('hex');
    const preimage = randomBytes(32).toString('base64url');
    const proof = createHash('sha256').update(preimage).digest('hex');
    const redis = new MockRedis();
    const savedCalls = [];
    const pdfDiskPath = path.join(tmpDir, 'upload.pdf');
    fs.writeFileSync(pdfDiskPath, pdfBuf);

    const { McpMediaUploadServiceV1 } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/chat/media/mcp-media-upload.service.v1.ts',
      {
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
                  for await (const _chunk of source.stream) {
                    // consume
                  }
                  return { path: `/uploads/${randomUUID()}.${source.extension}`, originalname: file.originalname, mimetype: source.mimetype };
                } finally {
                  await source.close();
                }
              },
            }),
          },
        },
      }
    );

    const permissions = permissionsService();
    const savedRows = new Map();
    const service = new McpMediaUploadServiceV1(
      {
        saveFile: async (org, originalName, uploadedPath, type, fileSize) => {
          savedCalls.push({ org, originalName, uploadedPath, type, fileSize });
          const row = { id: 'doc-media-1', organizationId: org, name: originalName, originalName, path: uploadedPath, type, fileSize };
          savedRows.set(row.id, row);
          return row;
        },
        getMediaById: async (_org, id) => savedRows.get(id) ?? null,
      },
      {
        getOrgsByUserId: async () => [{ id: 'org-1', createdAt: new Date(), users: [{ role: 'EDITOR', disabled: false }] }],
      },
      {
        getUserById: async () => ({ id: 'user-1', activated: true, blockedAt: null }),
      },
      permissions
    );

    const prevMcp = process.env.MCP_ENABLED;
    const prevMcpUrl = process.env.MCP_URL;
    const prevNextBackend = process.env.NEXT_PUBLIC_BACKEND_URL;
    const prevFrontend = process.env.FRONTEND_URL;
    process.env.MCP_ENABLED = 'true';
    process.env.MCP_URL = 'http://localhost:3000/api';
    process.env.NEXT_PUBLIC_BACKEND_URL = 'http://localhost:3000/api';
    process.env.FRONTEND_URL = 'http://localhost:4200';
    let prepared;
    let bound;
    let uploaded;
    try {
      prepared = await service.prepareUpload(
        { organizationId: 'org-1', userId: 'user-1' },
        'document',
        {
          name: 'Памятка_выпуск_1.pdf',
          size: pdfBuf.length,
          mimeType: 'application/pdf',
          sha256,
          uploadProofSha256: proof,
        }
      );
      expect(prepared.limits.documentBytes).toBe(uploadLimits.MAX_DOCUMENT_UPLOAD_SIZE);
      expect(prepared.kind).toBe('document');

      bound = await service.claim(preimage);
      uploaded = await service.upload(bound, {
        path: pdfDiskPath,
        size: pdfBuf.length,
        originalname: 'Памятка_выпуск_1.pdf',
        mimetype: 'application/pdf',
      });
    } finally {
      if (prevMcp === undefined) delete process.env.MCP_ENABLED;
      else process.env.MCP_ENABLED = prevMcp;
      if (prevMcpUrl === undefined) delete process.env.MCP_URL;
      else process.env.MCP_URL = prevMcpUrl;
      if (prevNextBackend === undefined) delete process.env.NEXT_PUBLIC_BACKEND_URL;
      else process.env.NEXT_PUBLIC_BACKEND_URL = prevNextBackend;
      if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = prevFrontend;
    }
    expect(uploaded).toMatchObject({
      state: 'ready',
      media: expect.objectContaining({ mediaId: 'doc-media-1', kind: 'document' }),
    });
    expect(savedCalls[0]).toMatchObject({
      org: 'org-1',
      originalName: 'Памятка_выпуск_1.pdf',
      fileSize: pdfBuf.length,
    });
  });

  test('telegram_publish_ready and post_publish_ready support document mediaIds, reject mixed caption albums, and TelegramProvider preserves UTF-8 filename over sendDocument and sendRichMessage', async () => {
    const docId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const imgId = 'bbbbbbbb-2222-4222-8222-222222222222';
    const docRow = {
      id: docId,
      organizationId: 'org-1',
      name: 'stored-hash.pdf',
      originalName: 'Памятка_выпуск_1.pdf',
      path: '/uploads/stored-hash.pdf',
      fileSize: 2048,
    };
    const imgRow = {
      id: imgId,
      organizationId: 'org-1',
      name: 'cover.png',
      originalName: 'cover.png',
      path: '/uploads/cover.png',
      fileSize: 1024,
    };
    const tgChannel = {
      id: 'ch-tg-doc',
      organizationId: 'org-1',
      internalId: 'cf_news',
      name: 'CF News',
      providerIdentifier: 'telegram',
      token: 'bot-token',
      disabled: false,
      refreshNeeded: false,
    };

    const createdPosts = [];
    const postsDb = new Map();
    const confirmations = new registry.McpConfirmationService(new MockRedis());
    const tokenMap = new Map([
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service'].IntegrationService,
        { getIntegrationById: async (_org, id) => (id === tgChannel.id ? tgChannel : null) },
      ],
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/media/media.service'].MediaService,
        {
          getMediaById: async (_org, id) => (id === docId ? docRow : id === imgId ? imgRow : null),
        },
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
            createdPosts.push(body);
            const p = body.posts[0];
            postsDb.set(p.value[0].id, {
              id: p.value[0].id,
              organizationId: 'org-1',
              integrationId: tgChannel.id,
              state: body.type === 'draft' ? 'DRAFT' : 'QUEUE',
              settings: JSON.stringify(p.settings),
              childrenPost: [],
            });
          },
        },
      ],
      [registry.McpConfirmationService, confirmations],
    ]);

    const tools = registry.buildMcpCapabilityTools(
      [findCapability('telegram.publish_ready'), findCapability('post.publish_ready')],
      { services: resolveToken(tokenMap), gate: new registry.DoorPolicyGate(permissionsService()), language: 'en', role: 'EDITOR' }
    );
    const requestContext = requestContextFor(registry, IDENTITY);

    // Reject mixing document with image in caption media group
    const mixed = await tools.telegram_publish_ready.execute(
      {
        requestId: randomUUID(),
        channelId: tgChannel.id,
        mediaIds: [docId, imgId],
        html: '<p>Mixed album</p>',
        format: 'caption',
      },
      { requestContext }
    );
    expect(mixed.ok).toBe(false);
    expect(mixed.code).toBe('TELEGRAM_MEDIA_INVALID');

    // Accept rich post with <tg-document>
    const richReq = {
      requestId: randomUUID(),
      channelId: tgChannel.id,
      mediaIds: [docId],
      format: 'rich',
      html: '<p>Скачайте гайд:</p><tg-document src="tg://document?id=media_1"></tg-document>',
    };
    const preview = await tools.telegram_publish_ready.execute(richReq, { requestContext });
    expect(preview.ok).toBe(true);
    expect(preview.summary.needsConfirmation).toBe(true);

    const queued = await tools.telegram_publish_ready.execute(
      { ...richReq, confirmation: preview.summary.confirmation },
      { requestContext }
    );
    expect(queued.ok).toBe(true);
    expect(createdPosts[0].posts[0].value[0].image[0].originalName).toBe('Памятка_выпуск_1.pdf');

    // Standalone PDF draft via post_publish_ready
    const draftPdf = await tools.post_publish_ready.execute(
      {
        requestId: randomUUID(),
        channelId: tgChannel.id,
        mode: 'draft',
        format: 'caption',
        mediaIds: [docId],
        html: '<p>PDF памятка</p>',
      },
      { requestContext }
    );
    expect(draftPdf.ok).toBe(true);
    expect(draftPdf.summary.state).toBe('DRAFT');

    // Verify real loopback HTTP wire format with node-telegram-bot-api
    const capturedRequests = [];
    const server = createServer(async (req, res) => {
      const form = await new Response(Readable.toWeb(req), {
        headers: { 'content-type': req.headers['content-type'] },
      }).formData();
      const docPart = form.get('document') || form.get('media_1');
      capturedRequests.push({
        url: req.url,
        richMessage: form.get('rich_message'),
        filename: docPart && typeof docPart === 'object' ? docPart.name : null,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: 77 } }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const pdfDisk = path.join(tmpDir, 'stored-hash.pdf');
      fs.writeFileSync(pdfDisk, '%PDF-1.7\n', 'utf8');
      const prevApiBase = process.env.TELEGRAM_API_BASE_URL;
      const prevToken = process.env.TELEGRAM_TOKEN;
      process.env.TELEGRAM_API_BASE_URL = `http://127.0.0.1:${port}`;
      process.env.TELEGRAM_TOKEN = '123456:test-token';
      try {
        const { TelegramProvider } = loadTypeScriptModule(
          'libraries/nestjs-libraries/src/integrations/social/telegram.provider.ts',
          {
            './telegram-rich-layout': richLayout,
            './telegram-formatting': tgFormatting,
            './telegram-story-validation': tgStoryValidation,
            './provider-error-diagnostic': providerDiagnostic,
            './media-upload-sources': {
              openMediaUploadStreams: async (paths) => ({
                sources: paths.map(() => ({ stream: fs.createReadStream(pdfDisk) })),
                close: () => {},
              }),
            },
            'node-telegram-bot-api': { __esModule: true, default: TelegramBotSdk },
          }
        );

        const provider = new TelegramProvider();
        // 1) Standalone sendDocument with UTF-8 Cyrillic filename
        await provider.post('cf_news', '-10012345', [
          {
            id: 'p-doc',
            message: 'Памятка по запуску',
            media: [{ path: '/uploads/stored-hash.pdf', originalName: 'Памятка_выпуск_1.pdf' }],
          },
        ]);
        // 2) Rich message with <tg-document>
        const richHtmlText = 'Скачайте гайд:';
        const richHtmlLayout = '<p>Скачайте гайд:</p><tg-document src="tg://document?id=media_1"></tg-document>';
        await provider.post('cf_news', '-10012345', [
          {
            id: 'p-rich-doc',
            settings: {
              telegramFormat: 'rich',
              telegramRichLayout: {
                html: richHtmlLayout,
                mediaIds: [docId],
                previewHash: richLayout.telegramRichTextHash(richHtmlText),
              },
            },
            message: richHtmlText,
            media: [{ id: docId, path: '/uploads/stored-hash.pdf', originalName: 'Памятка_выпуск_1.pdf' }],
          },
        ]);

        expect(capturedRequests[0].url).toMatch(/\/sendDocument(?:\?|$)/);
        expect(capturedRequests[0].filename).toBe('Памятка_выпуск_1.pdf');
        expect(capturedRequests[1].url).toMatch(/\/sendRichMessage$/);
        const parsedRich = JSON.parse(capturedRequests[1].richMessage);
        expect(parsedRich.media[0].media).toMatchObject({ type: 'document', media: 'attach://media_1' });
        expect(capturedRequests[1].filename).toBe('Памятка_выпуск_1.pdf');
      } finally {
        if (prevApiBase === undefined) delete process.env.TELEGRAM_API_BASE_URL;
        else process.env.TELEGRAM_API_BASE_URL = prevApiBase;
        if (prevToken === undefined) delete process.env.TELEGRAM_TOKEN;
        else process.env.TELEGRAM_TOKEN = prevToken;
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

// ===========================================================================
// Area 2: Official Telegram Business Stories (`postStory` / `deleteStory`)
// ===========================================================================
describe('Area 2: Telegram Business Stories (Bot API postStory / deleteStory)', () => {
  test('parses and persists business_connection updates, handles revocation, and enforces workspace ownership on bind', async () => {
    const parsed = tgParser.parseTelegramUpdate({
      update_id: 901,
      business_connection: {
        id: 'bc-123',
        user: { id: 555001, first_name: 'Igor', username: 'igor_owner' },
        user_chat_id: 555001,
        date: 1765400000,
        rights: { can_manage_stories: true, can_reply: true },
        is_enabled: true,
      },
    });
    expect(parsed[0]).toMatchObject({
      kind: 'business-connection',
      businessConnectionId: 'bc-123',
      telegramUserId: '555001',
      canManageStories: true,
      isEnabled: true,
    });

    const bcRows = new Map();
    const integrations = [
      {
        id: 'int-biz-1',
        organizationId: 'org-1',
        providerIdentifier: 'telegram',
        token: 'business:bc-123',
        additionalSettings: JSON.stringify([
          { title: 'businessConnectionId', value: 'bc-123' },
          { title: 'telegramAccountType', value: 'business' },
          { title: 'canManageStories', value: true },
          { title: 'businessConnectionEnabled', value: true },
        ]),
        refreshNeeded: false,
      },
    ];
    const tx = {
      telegramUpdateConsumerLease: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      telegramUpdateReceipt: { create: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}) },
      telegramUpdateFailureState: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      telegramBusinessConnection: {
        upsert: jest.fn(async ({ where, create, update }) => {
          const prev = bcRows.get(where.businessConnectionId);
          const next = prev ? { ...prev, ...update } : { ...create };
          bcRows.set(where.businessConnectionId, next);
          return next;
        }),
      },
      integration: {
        findMany: jest.fn(async () => integrations.filter((i) => !i.deletedAt)),
        findFirst: jest.fn(async ({ where }) => integrations.find((i) => i.id === where?.id && !i.deletedAt) ?? null),
        updateMany: jest.fn(async ({ where, data }) => {
          let count = 0;
          for (const row of integrations) {
            if (!where?.id || row.id === where.id) {
              Object.assign(row, data);
              count += 1;
            }
          }
          return { count };
        }),
        update: jest.fn(async ({ where, data }) => {
          const row = integrations.find((i) => i.id === where.id);
          if (row) Object.assign(row, data);
          return row;
        }),
      },
    };
    const prisma = {
      $transaction: (cb) => cb(tx),
      telegramBusinessConnection: {
        findUnique: jest.fn(async ({ where }) => bcRows.get(where.businessConnectionId) ?? null),
        update: jest.fn(async ({ where, data }) => {
          const row = bcRows.get(where.businessConnectionId);
          if (row) Object.assign(row, data);
          return row;
        }),
      },
      user: {
        findFirst: jest.fn(async ({ where }) =>
          where.id === 'owner-1'
            ? { id: 'owner-1', telegramChatId: '555001', providerId: null, organization: [{ organizationId: 'org-1', disabled: false }], identities: [] }
            : { id: 'stranger-1', telegramChatId: '999999', providerId: null, organization: [{ organizationId: 'org-other', disabled: false }], identities: [] }
        ),
      },
      integration: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }) => {
          const created = { id: 'created-int-bc-123', deletedAt: null, ...data };
          integrations.push(created);
          return created;
        }),
      },
    };

    const { TelegramUpdatesService } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/integrations/telegram.updates.service.ts',
      {
        '@contentfactory/nestjs-libraries/services/redact.sensitive': { redactSensitive: (x) => x },
        'node-telegram-bot-api': { __esModule: true, default: class {} },
      }
    );
    const updates = new TelegramUpdatesService(prisma);

    // 1) Connected & enabled
    await updates.processLeasedUpdate({
      update_id: 901,
      business_connection: {
        id: 'bc-123',
        user: { id: 555001, first_name: 'Igor', username: 'igor_owner' },
        user_chat_id: 555001,
        date: 1765400000,
        rights: { can_manage_stories: true, can_reply: true },
        is_enabled: true,
      },
    });
    expect(bcRows.get('bc-123')).toMatchObject({
      businessConnectionId: 'bc-123',
      canManageStories: true,
      isEnabled: true,
    });

    // 2) Foreign/mismatched user cannot hijack business connection
    await expect(
      updates.bindBusinessConnection('org-1', 'stranger-1', {
        businessConnectionId: 'bc-123',
      })
    ).rejects.toThrow();

    // 3) Matching owner can bind to workspace
    const bound = await updates.bindBusinessConnection('org-1', 'owner-1', {
      businessConnectionId: 'bc-123',
    });
    expect(bound).toMatchObject({
      businessConnectionId: 'bc-123',
      canManageStories: true,
      isEnabled: true,
    });
    expect(bcRows.get('bc-123').organizationId).toBe('org-1');

    // 4) Revocation (`is_enabled: false`) flags linked Integration as refreshNeeded
    await updates.processLeasedUpdate({
      update_id: 902,
      business_connection: {
        id: 'bc-123',
        user: { id: 555001, first_name: 'Igor', username: 'igor_owner' },
        user_chat_id: 555001,
        date: 1765400010,
        rights: { can_manage_stories: false },
        is_enabled: false,
      },
    });
    expect(integrations.find((i) => i.id === bound.integrationId).refreshNeeded).toBe(true);
  });

  test('validates Story media/specs (720x1280, <=60s, <=30MB, activePeriod, caption, StoryAreaTypeLink)', async () => {
    expect(
      tgStoryValidation.validateTelegramStoryInput({
        captionHtml: '<p>Смотрите разбор</p>',
        storySettings: { activePeriod: 43200, postToChatPage: false, linkArea: { url: 'https://t.me/cf_news/12' } },
      })
    ).toMatchObject({
      activePeriod: 43200,
      postToChatPage: false,
      areas: [{ type: { type: 'link', url: 'https://t.me/cf_news/12' } }],
    });

    expect(() =>
      tgStoryValidation.validateTelegramStoryInput({ storySettings: { activePeriod: 999 } })
    ).toThrow(/activePeriod/);

    expect(() =>
      tgStoryValidation.validateTelegramStoryInput({ captionHtml: 'x'.repeat(2049) })
    ).toThrow(/2048/);

    await expect(
      tgStoryValidation.validateTelegramStoryMedia(
        { media: [{ path: '/uploads/vertical.mp4', fileSize: 5_000_000 }] },
        {
          inspectMedia: async () => ({
            width: 720,
            height: 1280,
            durationSeconds: 45,
            fileSizeBytes: 5_000_000,
            videoCodec: 'hevc',
            warnings: [],
          }),
        }
      )
    ).resolves.toMatchObject({ kind: 'video', durationSeconds: 45 });

    // Wrong resolution 1080x1920 fails fast
    await expect(
      tgStoryValidation.validateTelegramStoryMedia(
        { media: [{ path: '/uploads/fhd.mp4', fileSize: 5_000_000 }] },
        { inspectMedia: async () => ({ width: 1080, height: 1920, durationSeconds: 20, fileSizeBytes: 5_000_000, videoCodec: 'h264', warnings: [] }) }
      )
    ).rejects.toThrow(/720x1280/);

    // > 60s fails fast
    await expect(
      tgStoryValidation.validateTelegramStoryMedia(
        { media: [{ path: '/uploads/long.mp4', fileSize: 5_000_000 }] },
        { inspectMedia: async () => ({ width: 720, height: 1280, durationSeconds: 65, fileSizeBytes: 5_000_000, videoCodec: 'h264', warnings: [] }) }
      )
    ).rejects.toThrow(/60s/);

    // > 30 MB fails fast
    await expect(
      tgStoryValidation.validateTelegramStoryMedia(
        { media: [{ path: '/uploads/heavy.mp4', fileSize: 31 * 1024 * 1024 }] }
      )
    ).rejects.toThrow(/30 MB/);
  });

  test('TelegramProvider sends postStory (photo/video + linkArea) & deleteStory, and post_publish_ready supports format "story" across modes', async () => {
    const tmpDir = makeTempDir('cf-story-wire-');
    const storyPng = path.join(tmpDir, 'story.png');
    fs.writeFileSync(storyPng, Buffer.from('png-bytes'));

    const calls = [];
    const server = createServer(async (req, res) => {
      const contentType = req.headers['content-type'] || '';
      if (contentType.includes('multipart/form-data')) {
        const form = await new Response(Readable.toWeb(req), { headers: { 'content-type': contentType } }).formData();
        calls.push({
          url: req.url,
          business_connection_id: form.get('business_connection_id'),
          content: JSON.parse(String(form.get('content'))),
          active_period: form.get('active_period'),
          post_to_chat_page: form.get('post_to_chat_page'),
          caption: form.get('caption'),
          parse_mode: form.get('parse_mode'),
          areas: form.get('areas') ? JSON.parse(String(form.get('areas'))) : undefined,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result: { id: 888, chat: { id: 555001, username: 'igor_owner' } } }));
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bodyText = Buffer.concat(chunks).toString('utf8');
      calls.push({ url: req.url, rawBody: bodyText });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: true }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const prevBase = process.env.TELEGRAM_API_BASE_URL;
    const prevToken = process.env.TELEGRAM_TOKEN;
    process.env.TELEGRAM_API_BASE_URL = `http://127.0.0.1:${port}`;
    process.env.TELEGRAM_TOKEN = '123456:test-token';

    try {
      const { TelegramProvider } = loadTypeScriptModule(
        'libraries/nestjs-libraries/src/integrations/social/telegram.provider.ts',
        {
          './telegram-rich-layout': richLayout,
          './telegram-formatting': tgFormatting,
          './telegram-story-validation': tgStoryValidation,
          './provider-error-diagnostic': providerDiagnostic,
          './media-upload-sources': {
            openMediaUploadStreams: async (paths) => ({
              sources: paths.map(() => ({ stream: fs.createReadStream(storyPng) })),
              close: () => {},
            }),
          },
          'node-telegram-bot-api': { __esModule: true, default: TelegramBotSdk },
        }
      );

      const provider = new TelegramProvider();
      const integration = {
        internalId: 'igor_owner',
        token: 'business:bc-123',
        additionalSettings: JSON.stringify([
          { title: 'businessConnectionId', value: 'bc-123' },
          { title: 'telegramAccountType', value: 'business' },
          { title: 'canManageStories', value: true },
          { title: 'businessConnectionEnabled', value: true },
        ]),
      };
      const result = await provider.post(
        'igor_owner',
        'business:bc-123',
        [
          {
            id: 'story-post-1',
            message: '<p>Новый выпуск</p>',
            media: [{ path: '/uploads/story.png', originalName: 'story.png' }],
            settings: {
              __type: 'telegram',
              telegramFormat: 'story',
              telegramStory: {
                activePeriod: 86400,
                postToChatPage: true,
                linkArea: { url: 'https://t.me/cf_news/42' },
              },
            },
          },
        ],
        integration
      );
      expect(result[0]).toMatchObject({
        postId: '888',
        releaseURL: 'https://t.me/igor_owner/s/888',
      });
      expect(calls[0]).toMatchObject({
        business_connection_id: 'bc-123',
        content: { type: 'photo', photo: 'attach://story_media' },
        active_period: '86400',
        post_to_chat_page: 'true',
        parse_mode: 'HTML',
        areas: [{ type: { type: 'link', url: 'https://t.me/cf_news/42' } }],
      });
      expect(calls[0].url).toMatch(/\/postStory$/);

      const deleted = await provider.deleteStory('bc-123', 888);
      expect(deleted).toBe(true);
      expect(calls[1].url).toMatch(/\/deleteStory$/);
    } finally {
      if (prevBase === undefined) delete process.env.TELEGRAM_API_BASE_URL;
      else process.env.TELEGRAM_API_BASE_URL = prevBase;
      if (prevToken === undefined) delete process.env.TELEGRAM_TOKEN;
      else process.env.TELEGRAM_TOKEN = prevToken;
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // post_publish_ready format: "story" across draft, reserve, schedule, publish_now
    const storyPhotoId = 'cccccccc-3333-4333-8333-333333333333';
    const bizChannel = {
      id: 'ch-tg-biz',
      organizationId: 'org-1',
      internalId: 'igor_owner',
      name: 'Igor Business',
      providerIdentifier: 'telegram',
      token: 'business:bc-123',
      additionalSettings: JSON.stringify([
        { title: 'businessConnectionId', value: 'bc-123' },
        { title: 'telegramAccountType', value: 'business' },
        { title: 'canManageStories', value: true },
        { title: 'businessConnectionEnabled', value: true },
      ]),
      disabled: false,
      refreshNeeded: false,
    };
    const postsDb = new Map();
    const confirmations = new registry.McpConfirmationService(new MockRedis());
    const tokenMap = new Map([
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service'].IntegrationService,
        { getIntegrationById: async (_org, id) => (id === bizChannel.id ? bizChannel : null) },
      ],
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/media/media.service'].MediaService,
        {
          getMediaById: async (_org, id) =>
            id === storyPhotoId
              ? { id: storyPhotoId, organizationId: 'org-1', name: 'story.png', originalName: 'story.png', path: '/uploads/story.png', fileSize: 512_000 }
              : null,
        },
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
              integrationId: bizChannel.id,
              state: body.type === 'draft' ? 'DRAFT' : 'QUEUE',
              editorialStage: p.editorialStage ?? null,
              settings: JSON.stringify(p.settings),
              childrenPost: [],
            });
          },
        },
      ],
      [registry.McpConfirmationService, confirmations],
    ]);
    const tools = registry.buildMcpCapabilityTools(
      [findCapability('post.publish_ready')],
      { services: resolveToken(tokenMap), gate: new registry.DoorPolicyGate(permissionsService()), language: 'en', role: 'EDITOR' }
    );
    const requestContext = requestContextFor(registry, IDENTITY);

    for (const mode of ['draft', 'reserve', 'schedule', 'publish_now']) {
      const req = {
        requestId: randomUUID(),
        channelId: bizChannel.id,
        mode,
        format: 'story',
        text: 'Новая сторис',
        mediaIds: [storyPhotoId],
        releaseKey: 'rel-story-2026',
        ...(mode === 'schedule' ? { scheduledAt: new Date(Date.now() + 3600_000).toISOString(), timeZone: 'UTC' } : {}),
        platformSettings: { telegram: { activePeriod: 86400, linkArea: { url: 'https://t.me/cf_news/1' } } },
      };
      const first = await tools.post_publish_ready.execute(req, { requestContext });
      expect(first.ok).toBe(true);
      if (mode === 'draft' || mode === 'reserve') {
        expect(first.summary.state).toBe(mode === 'draft' ? 'DRAFT' : 'RESERVED');
      } else {
        expect(first.summary.needsConfirmation).toBe(true);
        const second = await tools.post_publish_ready.execute(
          { ...req, confirmation: first.summary.confirmation },
          { requestContext }
        );
        expect(second.ok).toBe(true);
        expect(['SCHEDULED', 'PROCESSING']).toContain(second.summary.state);
      }
    }
  });

  test('additive TelegramBusinessConnection Prisma migration passes validate-prisma-migration-sql.cjs with zero DROP DDL', () => {
    const schemaPath = path.join(ROOT, 'libraries/nestjs-libraries/src/database/prisma/schema.prisma');
    const guardScript = path.join(ROOT, 'scripts/operations/validate-prisma-migration-sql.cjs');
    const prismaCli = require.resolve('prisma/build/index.js');
    const currentSchema = fs.readFileSync(schemaPath, 'utf8');

    const block = /^model TelegramBusinessConnection \{[\s\S]*?^\}\r?\n?/m;
    expect(block.test(currentSchema)).toBe(true);
    const baselineSchema = currentSchema.replace(block, '');

    const tmpDir = makeTempDir('cf-tg-biz-ddl-');
    try {
      const baseFile = path.join(tmpDir, 'base.prisma');
      const diffFile = path.join(tmpDir, 'diff.sql');
      fs.writeFileSync(baseFile, baselineSchema, 'utf8');

      const diffRes = spawnSync(
        process.execPath,
        [prismaCli, 'migrate', 'diff', '--from-schema-datamodel', baseFile, '--to-schema-datamodel', schemaPath, '--script', '--exit-code'],
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
      );
      expect(diffRes.status).toBe(2);
      expect(diffRes.stdout).not.toMatch(/\bDROP\b/i);
      expect(diffRes.stdout).toContain('CREATE TABLE "TelegramBusinessConnection"');
      fs.writeFileSync(diffFile, diffRes.stdout, 'utf8');

      const guardRes = spawnSync(
        process.execPath,
        [guardScript, '--diff', diffFile, '--selected', diffFile, '--allow-table', 'TelegramBusinessConnection'],
        { cwd: ROOT, encoding: 'utf8' }
      );
      expect(guardRes.status).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// Area 3: Telegram Native Video Guardrails (50 MB Bot API Limit)
// ===========================================================================
describe('Area 3: Telegram 50 MB Bot API video guardrail and scheduled <video> rich posts', () => {
  test('channels_list advertises 52428800 by default and 1 GB with local Bot API URL', () => {
    const prevA = process.env.TELEGRAM_API_BASE_URL;
    const prevB = process.env.TELEGRAM_LOCAL_BOT_API_URL;
    delete process.env.TELEGRAM_API_BASE_URL;
    delete process.env.TELEGRAM_LOCAL_BOT_API_URL;
    try {
      expect(telegramMaxVideoSizeBytes()).toBe(52_428_800);
      expect(channelCapabilitiesFor('telegram', 'valid').maxVideoSizeBytes).toBe(52_428_800);

      process.env.TELEGRAM_API_BASE_URL = 'http://127.0.0.1:8081';
      expect(telegramMaxVideoSizeBytes()).toBe(1_073_741_824);
      expect(channelCapabilitiesFor('telegram', 'valid').maxVideoSizeBytes).toBe(1_073_741_824);
    } finally {
      if (prevA === undefined) delete process.env.TELEGRAM_API_BASE_URL;
      else process.env.TELEGRAM_API_BASE_URL = prevA;
      if (prevB === undefined) delete process.env.TELEGRAM_LOCAL_BOT_API_URL;
      else process.env.TELEGRAM_LOCAL_BOT_API_URL = prevB;
    }
  });

  test('refuses >50 MB video pre-flight in telegram_publish_ready and post_publish_ready; schedules rich <video> + <img> post', async () => {
    const bigVidId = 'dddddddd-4444-4444-8444-444444444444';
    const okVidId = 'eeeeeeee-5555-4555-8555-555555555555';
    const photoId = 'ffffffff-6666-4666-8666-666666666666';
    const tgChannel = {
      id: 'ch-tg-vid',
      organizationId: 'org-1',
      internalId: 'cf_vid',
      name: 'CF Video',
      providerIdentifier: 'telegram',
      token: 'bot-tok',
      disabled: false,
      refreshNeeded: false,
    };
    const mediaMap = new Map([
      [bigVidId, { id: bigVidId, organizationId: 'org-1', name: 'heavy.mp4', originalName: 'heavy.mp4', path: '/uploads/heavy.mp4', fileSize: 55 * 1024 * 1024 }],
      [okVidId, { id: okVidId, organizationId: 'org-1', name: 'clip.mp4', originalName: 'clip.mp4', path: '/uploads/clip.mp4', fileSize: 12 * 1024 * 1024 }],
      [photoId, { id: photoId, organizationId: 'org-1', name: 'frame.png', originalName: 'frame.png', path: '/uploads/frame.png', fileSize: 300_000 }],
    ]);
    const postsDb = new Map();
    const createdPayloads = [];
    const confirmations = new registry.McpConfirmationService(new MockRedis());
    const tokenMap = new Map([
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service'].IntegrationService,
        { getIntegrationById: async (_org, id) => (id === tgChannel.id ? tgChannel : null) },
      ],
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/media/media.service'].MediaService,
        { getMediaById: async (_org, id) => mediaMap.get(id) ?? null },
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
            createdPayloads.push(body);
            const p = body.posts[0];
            postsDb.set(p.value[0].id, {
              id: p.value[0].id,
              organizationId: 'org-1',
              integrationId: tgChannel.id,
              state: 'QUEUE',
              publishDate: body.date,
              settings: JSON.stringify(p.settings),
              childrenPost: [],
            });
          },
        },
      ],
      [registry.McpConfirmationService, confirmations],
    ]);

    const tools = registry.buildMcpCapabilityTools(
      [findCapability('telegram.publish_ready'), findCapability('post.publish_ready')],
      { services: resolveToken(tokenMap), gate: new registry.DoorPolicyGate(permissionsService()), language: 'en', role: 'EDITOR' }
    );
    const requestContext = requestContextFor(registry, IDENTITY);

    const refusedDirect = await tools.telegram_publish_ready.execute(
      { requestId: randomUUID(), channelId: tgChannel.id, mediaIds: [bigVidId], html: '<p>Too big</p>' },
      { requestContext }
    );
    expect(refusedDirect.ok).toBe(false);
    expect(refusedDirect.code).toBe('TELEGRAM_VIDEO_TOO_LARGE');

    const refusedUniversal = await tools.post_publish_ready.execute(
      { requestId: randomUUID(), channelId: tgChannel.id, mode: 'schedule', format: 'caption', mediaIds: [bigVidId], html: '<p>Too big</p>', scheduledAt: new Date(Date.now() + 3600_000).toISOString(), timeZone: 'UTC' },
      { requestContext }
    );
    expect(refusedUniversal.ok).toBe(false);
    expect(refusedUniversal.code).toBe('TELEGRAM_VIDEO_TOO_LARGE');

    // Scheduled rich post with <video> + <img>
    const schedReq = {
      requestId: randomUUID(),
      channelId: tgChannel.id,
      mode: 'schedule',
      format: 'rich',
      mediaIds: [okVidId, photoId],
      html: '<p><strong>Демо</strong></p><video src="tg://video?id=media_1"></video><img src="tg://photo?id=media_2"/>',
      scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
      timeZone: 'UTC',
    };
    const preview = await tools.post_publish_ready.execute(schedReq, { requestContext });
    expect(preview.ok).toBe(true);
    expect(preview.summary.needsConfirmation).toBe(true);

    const confirmed = await tools.post_publish_ready.execute(
      { ...schedReq, confirmation: preview.summary.confirmation },
      { requestContext }
    );
    expect(confirmed.ok).toBe(true);
    expect(confirmed.summary.state).toBe('SCHEDULED');
    expect(createdPayloads[0].posts[0].settings.telegramRichLayout).toMatchObject({
      mediaIds: [okVidId, photoId],
      previewHash: expect.any(String),
    });
  });
});

// ===========================================================================
// Area 4: Wave-1 Social Providers (`threads`, `vk` communities + Clips, `linkedin`)
// ===========================================================================
describe('Area 4: post_publish_ready Wave-1 providers & VkProvider community + VK Clips', () => {
  test('post_publish_ready validates and confirms Threads, VK community/Clips, and LinkedIn', async () => {
    const vidId = '11111111-aaaa-4111-8111-111111111111';
    const img1Id = '22222222-bbbb-4222-8222-222222222222';
    const img2Id = '33333333-cccc-4333-8333-333333333333';
    const pdfId = '44444444-dddd-4444-8444-444444444444';

    const channels = new Map([
      ['ch-th', { id: 'ch-th', organizationId: 'org-1', internalId: 'th_1', name: 'Threads', providerIdentifier: 'threads', disabled: false, refreshNeeded: false }],
      ['ch-vk', { id: 'ch-vk', organizationId: 'org-1', internalId: 'vk_1', name: 'VK Group', providerIdentifier: 'vk', disabled: false, refreshNeeded: false }],
      ['ch-li', { id: 'ch-li', organizationId: 'org-1', internalId: 'li_1', name: 'LinkedIn Co', providerIdentifier: 'linkedin-page', disabled: false, refreshNeeded: false }],
    ]);
    const media = new Map([
      [vidId, { id: vidId, organizationId: 'org-1', name: 'clip.mp4', originalName: 'clip.mp4', path: '/uploads/clip.mp4' }],
      [img1Id, { id: img1Id, organizationId: 'org-1', name: 'p1.png', originalName: 'p1.png', path: '/uploads/p1.png' }],
      [img2Id, { id: img2Id, organizationId: 'org-1', name: 'p2.png', originalName: 'p2.png', path: '/uploads/p2.png' }],
      [pdfId, { id: pdfId, organizationId: 'org-1', name: 'deck.pdf', originalName: 'deck.pdf', path: '/uploads/deck.pdf' }],
    ]);

    const created = [];
    const postsDb = new Map();
    const confirmations = new registry.McpConfirmationService(new MockRedis());
    const tokenMap = new Map([
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service'].IntegrationService,
        { getIntegrationById: async (_org, id) => channels.get(id) ?? null },
      ],
      [
        serviceTokens['@contentfactory/nestjs-libraries/database/prisma/media/media.service'].MediaService,
        { getMediaById: async (_org, id) => media.get(id) ?? null },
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
            created.push(body);
            const p = body.posts[0];
            postsDb.set(p.value[0].id, {
              id: p.value[0].id,
              organizationId: 'org-1',
              integrationId: p.integration.id,
              state: body.type === 'draft' ? 'DRAFT' : 'QUEUE',
              settings: JSON.stringify(p.settings),
              childrenPost: [],
            });
          },
        },
      ],
      [registry.McpConfirmationService, confirmations],
    ]);

    const tools = registry.buildMcpCapabilityTools(
      [findCapability('post.publish_ready')],
      { services: resolveToken(tokenMap), gate: new registry.DoorPolicyGate(permissionsService()), language: 'en', role: 'EDITOR' }
    );
    const requestContext = requestContextFor(registry, IDENTITY);

    // Threads >500 chars refused
    const thLong = await tools.post_publish_ready.execute(
      { requestId: randomUUID(), channelId: 'ch-th', mode: 'publish_now', format: 'post', text: 'A'.repeat(501) },
      { requestContext }
    );
    expect(thLong.ok).toBe(false);
    expect(thLong.code).toBe('POST_PUBLISH_SETTINGS_INVALID');

    // Threads valid publish_now confirm
    const thReq = { requestId: randomUUID(), channelId: 'ch-th', mode: 'publish_now', format: 'post', text: 'Короткий анонс в Threads', mediaIds: [img1Id], releaseKey: 'wave1-rel' };
    const thPreview = await tools.post_publish_ready.execute(thReq, { requestContext });
    expect(thPreview.ok).toBe(true);
    expect(thPreview.summary.needsConfirmation).toBe(true);
    const thDone = await tools.post_publish_ready.execute({ ...thReq, confirmation: thPreview.summary.confirmation }, { requestContext });
    expect(thDone.ok).toBe(true);

    // VK Clip requires mp4
    const vkBadClip = await tools.post_publish_ready.execute(
      { requestId: randomUUID(), channelId: 'ch-vk', mode: 'draft', format: 'clip', text: 'Clip', mediaIds: [img1Id] },
      { requestContext }
    );
    expect(vkBadClip.ok).toBe(false);
    expect(vkBadClip.code).toBe('POST_PUBLISH_FORMAT_INVALID');

    // VK Community Clip + 24h confirmation
    const vkClipReq = {
      requestId: randomUUID(),
      channelId: 'ch-vk',
      mode: 'publish_now',
      format: 'clip',
      text: 'Вертикальный VK Клип',
      mediaIds: [vidId],
      releaseKey: 'wave1-rel',
      platformSettings: { vk: { groupId: 22334455, wallpost: true, description: 'VK Clip desc' } },
    };
    const vkPrev = await tools.post_publish_ready.execute(vkClipReq, { requestContext });
    expect(vkPrev.ok).toBe(true);
    expect(vkPrev.summary.needsConfirmation).toBe(true);
    expect(vkPrev.summary.question.untrustedData.value).toContain('22334455');
    await tools.post_publish_ready.execute({ ...vkClipReq, confirmation: vkPrev.summary.confirmation }, { requestContext });

    // LinkedIn carousel + PDF draft
    const liCarousel = await tools.post_publish_ready.execute(
      {
        requestId: randomUUID(),
        channelId: 'ch-li',
        mode: 'draft',
        format: 'carousel',
        text: 'LinkedIn slides',
        mediaIds: [img1Id, img2Id],
        platformSettings: { linkedin: { carouselName: 'Q4 Slides' } },
      },
      { requestContext }
    );
    expect(liCarousel.ok).toBe(true);

    const liPdf = await tools.post_publish_ready.execute(
      {
        requestId: randomUUID(),
        channelId: 'ch-li',
        mode: 'draft',
        format: 'post',
        text: 'LinkedIn PDF document',
        mediaIds: [pdfId],
      },
      { requestContext }
    );
    expect(liPdf.ok).toBe(true);

    const vkSettings = created.find((c) => c.posts[0].integration.id === 'ch-vk').posts[0].settings;
    expect(vkSettings).toMatchObject({
      __type: 'vk',
      post_type: 'clip',
      group_id: 22334455,
      wallpost: true,
      description: 'VK Clip desc',
    });
  });

  test('VkProvider preserves personal wall and supports community group_id and shortVideo.create Clips', async () => {
    const fetchCalls = [];
    const mockFetch = async (url, init = {}) => {
      fetchCalls.push({ url, method: init.method || 'GET', body: init.body });
      if (url.includes('photos.getWallUploadServer')) {
        return { json: async () => ({ response: { upload_url: 'https://upload.vk.ru/photo' } }) };
      }
      if (url === 'https://upload.vk.ru/photo') {
        return { json: async () => ({ photo: 'p_blob', server: 1, hash: 'h_1' }) };
      }
      if (url.includes('photos.saveWallPhoto')) {
        return { json: async () => ({ response: [{ id: 501, owner_id: init.body?.get('group_id') ? -223344 : 1001 }] }) };
      }
      if (url.includes('shortVideo.create')) {
        return { json: async () => ({ response: { upload_url: 'https://upload.vk.ru/clip', video_id: 456, owner_id: -223344 } }) };
      }
      if (url === 'https://upload.vk.ru/clip') {
        return { json: async () => ({ video_id: 456, owner_id: -223344 }) };
      }
      if (url.includes('wall.post')) {
        return { json: async () => ({ response: { post_id: 789 } }) };
      }
      if (url.includes('wall.createComment')) {
        return { json: async () => ({ response: { comment_id: 900 } }) };
      }
      throw new Error(`Unexpected VK fetch URL: ${url}`);
    };

    const { VkProvider } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/integrations/social/vk.provider.ts',
      {
        './provider-error-diagnostic': providerDiagnostic,
        './media-upload-sources': {
          openMediaUploadBlobs: async () => ({
            files: [{ blob: new Blob(['binary']), size: 6 }],
            close: async () => {},
          }),
        },
        '@contentfactory/nestjs-libraries/integrations/social.abstract': {
          SocialAbstract: class {
            async fetch(url, init) {
              return mockFetch(url, init);
            }
          },
          BadBody: class extends Error {},
          RefreshToken: class extends Error {},
        },
      }
    );

    const vk = new VkProvider();

    // 1) Personal wall (backward compatible)
    fetchCalls.length = 0;
    const personal = await vk.post('1001', 'tok-1', [
      { id: 'p-1', message: 'Personal wall', media: [{ path: '/uploads/a.jpg' }], settings: { __type: 'vk' } },
    ]);
    expect(personal[0]).toMatchObject({ postId: '789', releaseURL: 'https://vk.com/feed?w=wall1001_789' });
    const personalWallCall = fetchCalls.find((c) => c.url.includes('wall.post'));
    expect(personalWallCall.body.get('owner_id')).toBeNull();

    // 2) Community wall + comment
    fetchCalls.length = 0;
    const communityPostSettings = { __type: 'vk', post_type: 'post', group_id: 223344, from_group: true };
    const community = await vk.post('1001', 'tok-1', [
      {
        id: 'p-2',
        message: 'Community announcement',
        media: [{ path: '/uploads/b.jpg' }],
        settings: communityPostSettings,
      },
    ]);
    await vk.comment('1001', community[0].postId, undefined, 'tok-1', [
      { id: 'c-2', message: 'First comment!', media: [], settings: communityPostSettings },
    ]);
    expect(community[0]).toMatchObject({ postId: '789', releaseURL: 'https://vk.com/wall-223344_789' });
    const groupUpload = fetchCalls.find((c) => c.url.includes('photos.getWallUploadServer'));
    expect(groupUpload.url).toContain('group_id=223344');
    const groupWallCall = fetchCalls.find((c) => c.url.includes('wall.post'));
    expect(groupWallCall.body.get('owner_id')).toBe('-223344');
    expect(groupWallCall.body.get('from_group')).toBe('1');
    const groupCommentCall = fetchCalls.find((c) => c.url.includes('wall.createComment'));
    expect(groupCommentCall.body.get('owner_id')).toBe('-223344');

    // 3) VK Clips in community
    fetchCalls.length = 0;
    const clip = await vk.post('1001', 'tok-1', [
      {
        id: 'p-3',
        message: 'Clip text',
        media: [{ path: '/uploads/reel.mp4' }],
        settings: { __type: 'vk', post_type: 'clip', group_id: 223344, wallpost: true, description: 'Custom clip desc' },
      },
    ]);
    expect(clip[0]).toMatchObject({ postId: '-223344_456', releaseURL: 'https://vk.com/clip-223344_456' });
    const clipCreate = fetchCalls.find((c) => c.url.includes('shortVideo.create'));
    expect(clipCreate.body.get('group_id')).toBe('223344');
    expect(clipCreate.body.get('description')).toBe('Custom clip desc');
  });
});

// ===========================================================================
// Area 5: Attach EXTERNAL Publications to Unified Releases (`honey-lqf6nb`)
// ===========================================================================
describe('Area 5: Link EXTERNAL posts (e.g. TikTok Studio Web) into unified Releases', () => {
  test('linkPostToRelease + analytics_release_link attach EXTERNAL posts, enforce tenant & manualLocked fences, and aggregate in getReleases', async () => {
    const recentDate = new Date(Date.now() - 2 * 86_400_000);
    const releaseGroups = new Map();
    const trackedPosts = new Map([
      [
        'tp-ig-1',
        {
          id: 'tp-ig-1',
          organizationId: 'org-1',
          integrationId: 'int-ig',
          source: 'NATIVE',
          platform: 'instagram',
          externalPostId: 'ig-vid-1',
          postId: 'post-ig-1',
          format: 'short_video',
          title: 'Launch Episode 1 (Instagram)',
          excerpt: 'Instagram release',
          publishedAt: recentDate,
          releaseGroupId: 'rg-existing',
          customTags: [],
        },
      ],
      [
        'tp-tt-ext-1',
        {
          id: 'tp-tt-ext-1',
          organizationId: 'org-1',
          integrationId: 'int-tt',
          source: 'EXTERNAL',
          platform: 'tiktok',
          externalPostId: 'tt-ext-999',
          postId: null,
          format: 'short_video',
          title: 'Launch Episode 1 (TikTok Studio)',
          excerpt: 'Imported external TikTok upload',
          publishedAt: recentDate,
          releaseGroupId: null,
          customTags: [],
        },
      ],
      [
        'tp-foreign',
        {
          id: 'tp-foreign',
          organizationId: 'org-other',
          integrationId: 'int-tt-other',
          source: 'EXTERNAL',
          platform: 'tiktok',
          externalPostId: 'tt-ext-other',
          postId: null,
          format: 'short_video',
          title: 'Foreign post',
          excerpt: 'Other org',
          publishedAt: recentDate,
          releaseGroupId: null,
          customTags: [],
        },
      ],
    ]);
    releaseGroups.set('rg-existing', {
      id: 'rg-existing',
      organizationId: 'org-1',
      title: 'Episode 1 Launch',
      releaseKey: 'launch-ep-1',
      origin: 'RELEASE_KEY',
      manualLocked: false,
      contentPieceId: null,
      campaignId: null,
    });
    releaseGroups.set('rg-locked', {
      id: 'rg-locked',
      organizationId: 'org-1',
      title: 'Locked Release',
      releaseKey: 'locked-rel',
      origin: 'MANUAL',
      manualLocked: true,
      contentPieceId: null,
      campaignId: null,
    });

    const repoMock = {
      findTrackedPostById: async (org, id) => {
        const row = trackedPosts.get(id);
        return row && row.organizationId === org ? { ...row } : null;
      },
      findReleaseGroupById: async (org, id) => {
        const rg = releaseGroups.get(id);
        return rg && rg.organizationId === org ? { ...rg } : null;
      },
      findReleaseGroupByKey: async (org, releaseKey) => {
        for (const rg of releaseGroups.values()) {
          if (rg.organizationId === org && rg.releaseKey === releaseKey) return { ...rg };
        }
        return null;
      },
      upsertReleaseGroupByKey: async (org, data) => {
        const id = `rg-${data.releaseKey}`;
        const row = {
          id,
          organizationId: org,
          releaseKey: data.releaseKey,
          title: data.title,
          origin: data.origin || 'MANUAL',
          manualLocked: true,
        };
        releaseGroups.set(id, row);
        return { ...row };
      },
      findReleaseGroupLockState: async (org, id) => {
        const rg = releaseGroups.get(id);
        return rg && rg.organizationId === org ? { id: rg.id, manualLocked: Boolean(rg.manualLocked) } : null;
      },
      lockAndRenameReleaseGroup: async (org, id, title) => {
        const rg = releaseGroups.get(id);
        if (rg && rg.organizationId === org) {
          rg.manualLocked = true;
          if (title) rg.title = title;
        }
      },
      attachTrackedPostsToReleaseMany: async (org, postIds, releaseGroupId) => {
        for (const id of postIds) {
          const tp = trackedPosts.get(id);
          if (tp && tp.organizationId === org) {
            tp.releaseGroupId = releaseGroupId;
          }
        }
      },
      listOrganizationIntegrations: async (org) =>
        org === 'org-1'
          ? [
              { id: 'int-ig', providerIdentifier: 'instagram', name: 'IG', displayName: 'IG', disabled: false, inBetweenSteps: false, refreshNeeded: false },
              { id: 'int-tt', providerIdentifier: 'tiktok', name: 'TT', displayName: 'TT', disabled: false, inBetweenSteps: false, refreshNeeded: false },
            ]
          : [],
      listNativePublishedPostsForChannels: async () => [],
      listTrackedPostsByNativeIds: async () => [],
      findYoutubeAnalyticsGrants: async () => [],
      loadActiveEvaluationRecords: async (org) => ({
        rawTrackedPosts: [...trackedPosts.values()]
          .filter((p) => p.organizationId === org)
          .map((p) => ({
            ...p,
            releaseGroup: p.releaseGroupId ? releaseGroups.get(p.releaseGroupId) : null,
            snapshots: [
              {
                ageBucket: 'latest',
                views: p.platform === 'tiktok' ? 4200 : 1800,
                reach: p.platform === 'tiktok' ? 4200 : 1800,
                likes: p.platform === 'tiktok' ? 310 : 120,
                comments: 0,
                shares: 0,
                saves: 0,
                reactions: 0,
                clicks: 0,
              },
            ],
          })),
        releaseGroupRows: [...releaseGroups.values()].filter((g) => g.organizationId === org),
        trackedLinks: [],
      }),
      loadNativeTagsAndDerivations: async () => ({ nativePostsWithTags: [], derivations: [] }),
      findTelegramMetricsForTokens: async () => [],
    };

    const { AnalyticsResultsRepository: RealRepoStub, inferNativePostFormat } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/analytics-results/results.repository.ts',
      {
        '@contentfactory/nestjs-libraries/database/prisma/prisma.service': { PrismaRepository: class {} },
      }
    );
    const { ResultsDashboardService } = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/analytics-results/results-dashboard.service.ts',
      {
        './results.repository': {
          AnalyticsResultsRepository: RealRepoStub,
          inferNativePostFormat,
          extractCampaignIdFromSettings: () => null,
          extractPieceIdFromSettings: () => null,
          extractReleaseKeyFromSettings: () => null,
        },
        './results-sync.service': { ResultsSyncService: class {} },
        './tracked-links.service': { TrackedLinksService: class {} },
      }
    );
    const dashboard = new ResultsDashboardService(repoMock, { reconcileAutoReleaseGroups: async () => {} });

    const tokenMap = new Map([
      [serviceTokens['@contentfactory/nestjs-libraries/analytics-results/results-dashboard.service'].ResultsDashboardService, dashboard],
    ]);
    const tools = registry.buildMcpCapabilityTools(
      [findCapability('analytics.release_link'), findCapability('analytics.posts')],
      { services: resolveToken(tokenMap), gate: new registry.DoorPolicyGate(permissionsService()), language: 'en', role: 'EDITOR' }
    );
    const requestContext = requestContextFor(registry, IDENTITY);

    // 1) Cross-tenant EXTERNAL post rejected
    const foreign = await tools.analytics_release_link.execute(
      { trackedPostId: 'tp-foreign', releaseKey: 'launch-ep-1' },
      { requestContext }
    );
    expect(foreign.ok).toBe(false);

    // 2) Attach workspace EXTERNAL TikTok post to existing releaseKey "launch-ep-1"
    const attached = await tools.analytics_release_link.execute(
      { trackedPostId: 'tp-tt-ext-1', releaseKey: 'launch-ep-1' },
      { requestContext }
    );
    expect(attached.ok).toBe(true);
    expect(attached.summary.untrustedData.value).toMatchObject({
      trackedPostId: 'tp-tt-ext-1',
      source: 'EXTERNAL',
      releaseGroupId: 'rg-existing',
      releaseKey: 'launch-ep-1',
      manualLocked: true,
    });

    // 3) Reassigning out of a manually locked release requires force: true
    const blockedMove = await tools.analytics_release_link.execute(
      { trackedPostId: 'tp-tt-ext-1', releaseGroupId: 'rg-locked' },
      { requestContext }
    );
    expect(blockedMove.ok).toBe(false);

    // Move to new releaseKey with force: true, then back to launch-ep-1
    const forcedMove = await tools.analytics_release_link.execute(
      { trackedPostId: 'tp-tt-ext-1', releaseKey: 'brand-new-rel-2026', title: 'Unified Brand New Release', force: true },
      { requestContext }
    );
    expect(forcedMove.ok).toBe(true);
    expect(forcedMove.summary.untrustedData.value).toMatchObject({
      releaseKey: 'brand-new-rel-2026',
      title: 'Unified Brand New Release',
    });

    const movedBack = await tools.analytics_release_link.execute(
      { trackedPostId: 'tp-tt-ext-1', releaseKey: 'launch-ep-1', force: true },
      { requestContext }
    );
    expect(movedBack.ok).toBe(true);

    const releases = await tools.analytics_posts.execute(
      { mode: 'releases', days: 30 },
      { requestContext }
    );
    expect(releases.ok).toBe(true);
    const unified = releases.summary.untrustedData.value.releases.find((r) => r.id === 'rg-existing');
    expect(unified).toBeDefined();
    expect([...unified.platforms].sort()).toEqual(['instagram', 'tiktok']);
    expect(unified.totalViewsOrReach).toBe(6000);
  });
});
