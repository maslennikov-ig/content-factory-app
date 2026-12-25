const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function loadTypeScriptModule(relativePath, mocks = {}) {
  const filename = path.resolve(__dirname, '..', relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const compiled = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2021,
      esModuleInterop: true,
      experimentalDecorators: true,
    },
  }).outputText;
  const loaded = { exports: {} };
  const localRequire = (request) =>
    request === '@contentfactory/helpers/utils/html.extraction'
      ? loadTypeScriptModule('libraries/helpers/src/utils/html.extraction.ts')
      : Object.prototype.hasOwnProperty.call(mocks, request)
      ? mocks[request]
      : require(request);
  const evaluate = new Function(
    'exports',
    'require',
    'module',
    '__filename',
    '__dirname',
    compiled
  );
  evaluate(
    loaded.exports,
    localRequire,
    loaded,
    filename,
    path.dirname(filename)
  );
  return loaded.exports;
}

const contentLanguage = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/dtos/content.language.ts'
);
const safeUrlValidator = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/dtos/webhooks/webhook.url.validator.ts'
);
const ssrfSafeDispatcher = {};
const fetchSafePublicHttpsUrl = async () => {
  throw new Error('Unexpected URL fetch');
};

let promptTemplate = '';
let promptInput;

// Настоящий модуль правил: блок голоса берёт из него два потолка (сколько
// выученных правил уходит в промпт и какой длины каждое).
const voiceLearning = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/content-intelligence/brand-voice/voice-learning.ts',
  {
    // The learn prompt names the rules' language (`97dq.97`).
    '../../dtos/content.language': contentLanguage,
  }
);
const voiceDirectives = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/agent/voice-directives.ts',
  {
    '@contentfactory/nestjs-libraries/content-intelligence/brand-voice/voice-learning':
      voiceLearning,
  }
);
const { AutopostService } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/database/prisma/autopost/autopost.service.ts',
  {
    '@contentfactory/nestjs-libraries/agent/voice-directives': voiceDirectives,
    '../../../integrations/youtube-data-policy': loadTypeScriptModule(
      'libraries/nestjs-libraries/src/integrations/youtube-data-policy.ts'
    ),
    '@contentfactory/nestjs-libraries/database/prisma/autopost/autopost.repository': {
      AutopostRepository: class {},
    },
    '@contentfactory/nestjs-libraries/dtos/autopost/autopost.dto': {
      AutopostDto: class {},
    },
    '@langchain/langgraph': {
      END: 'END',
      START: 'START',
      StateGraph: class {},
    },
    '@langchain/core/messages': { BaseMessage: class {} },
    '@langchain/openai': {
      ChatOpenAI: class {},
      DallEAPIWrapper: class {},
    },
    '@langchain/core/prompts': {
      ChatPromptTemplate: {
        fromTemplate(template) {
          promptTemplate = template;
          return {
            pipe() {
              return {
                async invoke(input) {
                  promptInput = input;
                  return { socialMediaPostContent: 'Полный пост' };
                },
              };
            },
          };
        },
      },
    },
    '@contentfactory/nestjs-libraries/database/prisma/posts/posts.service': {
      PostsService: class {},
    },
    'rss-parser': {
      __esModule: true,
      default: class {},
    },
    '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service': {
      IntegrationService: class {},
    },
    '@contentfactory/nestjs-libraries/services/make.is': {
      makeId: () => 'id',
    },
    'nestjs-temporal-core': { TemporalService: class {} },
    '@temporalio/common': { TypedSearchAttributes: class {} },
    '@contentfactory/nestjs-libraries/temporal/temporal.search.attribute': {
      organizationId: 'organizationId',
    },
    '@contentfactory/nestjs-libraries/openai/ai.clients': {
      getChatModel: async () => ({
        withStructuredOutput: () => ({}),
      }),
      getImageModel: async () => ({}),
    },
    '@contentfactory/nestjs-libraries/openai/ai.usage.service': {
      executeAiOperation: async (_organizationId, _operation, callback) =>
        callback(),
    },
    '@contentfactory/nestjs-libraries/integrations/integration.manager': {
      IntegrationManager: class {},
    },
    '@contentfactory/nestjs-libraries/dtos/content.language': contentLanguage,
    '@contentfactory/nestjs-libraries/openai/web.research.service': {
      WebResearchService: class {},
      WebSearchNotConfigured: class extends Error {},
    },
    '@contentfactory/nestjs-libraries/dtos/webhooks/webhook.url.validator':
      safeUrlValidator,
    '@contentfactory/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher': {
      ssrfSafeDispatcher,
    },
    '@contentfactory/nestjs-libraries/dtos/webhooks/ssrf.safe.fetch': {
      fetchSafePublicHttpsUrl,
    },
  }
);

const telegramManager = {
  getSocialIntegration: (identifier) =>
    identifier === 'telegram'
      ? { maxLength: () => 4096, maxCaptionLength: () => 1024 }
      : undefined,
};

const sourceUrl = 'https://example.com/article';
const suffixLength = ('\n\n' + sourceUrl).length;

describe('AutoPost channel eligibility', () => {
  const youtube = {
    id: 'yt',
    providerIdentifier: 'YouTube',
    organizationId: 'org',
  };
  const telegram = {
    id: 'tg',
    providerIdentifier: 'telegram',
    organizationId: 'org',
  };
  const integrations = [youtube, telegram];

  test.each(['createAutopost', 'createAutopostDraftV2'])(
    '%s rejects a YouTube-only selection before saving',
    async (method) => {
      const save = jest.fn();
      const service = new AutopostService(
        { createAutopost: save, createAutopostDraftV2: save },
        {},
        { getIntegrationsList: async () => integrations },
        {},
        {},
        {},
        {},
        {},
        {},
        {
          withPinnedPublishedVersionWrite: async (_org, _version, write) =>
            write({}),
        }
      );
      await expect(
        service[method]('org', { integrations: [{ id: 'yt' }] })
      ).rejects.toMatchObject({ status: 400 });
      expect(save).not.toHaveBeenCalled();
    }
  );

  test.each([
    [[], ['tg']],
    [['yt'], []],
    [['yt', 'tg'], ['tg']],
    [['yt', 'removed'], []],
    [['removed'], []],
    [['tg'], ['tg']],
  ])('resolves saved RSS targets %j to %j', async (ids, expected) => {
    const invoke = jest.fn();
    const graph = {
      addNode: () => graph,
      addEdge: () => graph,
      addConditionalEdges: () => graph,
      compile: () => ({ invoke }),
    };
    const state = jest.spyOn(AutopostService, 'state').mockReturnValue(graph);
    const service = new AutopostService(
      {
        getAutopost: async () => ({
          active: true,
          organizationId: 'org',
          integrations: JSON.stringify(ids.map((id) => ({ id }))),
        }),
      },
      {},
      { getIntegrationsList: async () => integrations },
      {},
      {},
      {},
      { executeAiOperation: async (_org, _operation, callback) => callback() }
    );
    service.loadXML = async () => ({ success: true, url: sourceUrl });
    try {
      await service.startAutopost('feed');
      expect(invoke).toHaveBeenCalledTimes(expected.length ? 1 : 0);
      expect(
        invoke.mock.calls.flatMap(([input]) =>
          input.integrations.map((i) => i.id)
        )
      ).toEqual(expected);
    } finally {
      state.mockRestore();
    }
  });

  test('saves only eligible channels in a mixed RSS update', async () => {
    const save = jest.fn().mockResolvedValue({ id: 'feed' });
    const service = new AutopostService(
      { createAutopost: save },
      {},
      { getIntegrationsList: async () => integrations }
    );
    service.processCron = jest.fn();
    await service.createAutopost(
      'org',
      {
        integrations: [{ id: 'yt' }, { id: 'tg' }],
        active: true,
      },
      'feed'
    );
    expect(save).toHaveBeenCalledWith(
      'org',
      { integrations: [{ id: 'tg' }], active: true },
      'feed'
    );
  });

  test('excludes YouTube at the RSS draft write boundary', async () => {
    const createPost = jest.fn();
    const service = new AutopostService(
      {},
      {},
      {},
      {
        findFreeDateTime: async () => '2026-08-13T10:00:00',
        createPost,
      }
    );
    const state = { description: 'Post', load: { url: sourceUrl } };
    await service.schedulePost({ ...state, integrations: [youtube] });
    await service.schedulePost({ ...state, integrations });
    expect(createPost).toHaveBeenCalledTimes(1);
    expect(
      createPost.mock.calls[0][1].posts.map((post) => post.integration.id)
    ).toEqual(['tg']);
  });

  test.each([
    [[], []],
    [['yt'], []],
    [['yt', 'tg'], ['tg']],
  ])('resolves saved V2 targets %j to %j', async (ids, expected) => {
    const markDraftV2RequiresAttention = jest.fn();
    const createAutopostV2DraftAtomic = jest.fn();
    const service = new AutopostService(
      {
        getAutopostDraftV2: async () => ({
          organizationId: 'org',
          active: true,
          integrations: JSON.stringify(ids.map((id) => ({ id }))),
          contentSource: {
            organizationId: 'org',
            desiredState: 'ACTIVE',
            currentSnapshotId: 'snapshot',
          },
        }),
        markDraftV2RequiresAttention,
      },
      {},
      { getIntegrationsList: async () => integrations },
      { findFreeDateTime: async () => '2026-08-13T10:00:00' },
      {},
      {},
      {},
      {
        build: async () => ({
          facts: [],
          evidence: [],
          profile: { mode: 'none' },
        }),
      },
      { resolve: async () => ({}) },
      {},
      { createAutopostV2DraftAtomic }
    );
    await service.startAutopostDraftV2('org', 'feed');
    expect(markDraftV2RequiresAttention).toHaveBeenCalledTimes(
      expected.length ? 0 : 1
    );
    expect(
      createAutopostV2DraftAtomic.mock.calls.flatMap(([input]) =>
        input.posts.map((post) => post.integration.id)
      )
    ).toEqual(expected);
  });
});

const generateFor = async (body) => {
  const service = new AutopostService({}, {}, {}, {}, telegramManager);
  return service.generateDescription({
    integrations: [{ providerIdentifier: 'telegram', additionalSettings: '[]' }],
    body: { organizationId: 'org', generateContent: true, ...body },
    load: { description: 'Исходный материал', url: sourceUrl },
  });
};

describe('autopost generation contract', () => {
  test('uses Telegram length and the explicitly selected Russian language', async () => {
    const integrationManager = {
      getSocialIntegration: (identifier) => {
        if (identifier !== 'telegram') {
          throw new Error('Unexpected provider');
        }
        return { maxLength: () => 4096 };
      },
    };
    const service = new AutopostService(
      {},
      {},
      {},
      {},
      integrationManager
    );

    await service.generateDescription({
      integrations: [
        {
          providerIdentifier: 'telegram',
          additionalSettings: '[]',
        },
      ],
      body: {
        organizationId: 'org',
        generateContent: true,
        language: 'ru',
      },
      load: {
        description: 'Исходный материал',
        url: 'https://example.com/article',
      },
    });

    expect(promptTemplate).toContain(
      'Final post maximum: 4096 characters including the source URL'
    );
    expect(promptTemplate).toContain(
      'Write every human-readable part of the post in Russian.'
    );
    expect(promptTemplate).not.toMatch(/Maximum 1(?:00|20) chars/);
    expect(promptInput).toEqual({ content: 'Исходный материал' });
  });

  test('spends the whole message budget when the post carries no picture', async () => {
    await generateFor({ language: 'en' });

    expect(promptTemplate).toContain(
      'Final post maximum: 4096 characters including the source URL'
    );
    expect(promptTemplate).toContain(
      `Generated content maximum: ${4096 - suffixLength} characters`
    );
  });

  test('drops to the caption budget when the post carries a picture', async () => {
    await generateFor({ language: 'en', addPicture: true });

    expect(promptTemplate).toContain(
      'Final post maximum: 1024 characters including the source URL'
    );
    expect(promptTemplate).toContain(
      `Generated content maximum: ${1024 - suffixLength} characters`
    );
  });

  test('asks for paragraph breaks that survive scheduling unchanged', async () => {
    await generateFor({ language: 'en' });
    expect(promptTemplate).toContain('\\n\\n');
    expect(promptTemplate).not.toContain('between sentences (\\n)');

    const createPost = jest.fn().mockResolvedValue({});
    const service = new AutopostService(
      {},
      {},
      {},
      {
        findFreeDateTime: async () => '2026-08-13T10:00:00',
        createPost,
      },
      telegramManager
    );
    const description = 'Первый абзац.\n\nВторой абзац.';

    await service.schedulePost({
      description,
      load: { url: sourceUrl },
      image: '',
      integrations: [
        {
          id: 'integration-a',
          organizationId: 'org',
          providerIdentifier: 'telegram',
        },
      ],
      body: {},
    });

    const [[, post]] = createPost.mock.calls;
    const content = post.posts[0].value[0].content;
    expect(content).toBe(`${description}\n\n${sourceUrl}`);
    expect(content.length).toBe(description.length + suffixLength);
  });

  test('ignores a channel whose provider is unknown instead of crashing', async () => {
    const service = new AutopostService({}, {}, {}, {}, telegramManager);

    await expect(
      service.generateDescription({
        integrations: [
          { providerIdentifier: 'telegram', additionalSettings: '[]' },
          { providerIdentifier: 'retired-network', additionalSettings: '[]' },
        ],
        body: { organizationId: 'org', generateContent: true, language: 'en' },
        load: { description: 'Исходный материал', url: sourceUrl },
      })
    ).resolves.toMatchObject({ description: 'Полный пост' });

    expect(promptTemplate).toContain(
      'Final post maximum: 4096 characters including the source URL'
    );
  });
});
