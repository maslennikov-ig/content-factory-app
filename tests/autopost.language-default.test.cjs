const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');

describe('channel selection for RSS and webhooks', () => {
  const { automationTargets } = loadWithMocks(
    'apps/frontend/src/components/launches/helpers/automation-targets.ts',
    {}
  );
  const youtube = { id: 'one', identifier: 'youtube' };
  const telegram = { id: 'two', identifier: 'telegram' };

  test('excludes YouTube from all channels and never widens a saved selection', () => {
    const channels = [youtube, telegram];
    expect(automationTargets(channels, [], 'all')).toMatchObject({
      available: [telegram], valid: true,
    });
    expect(automationTargets(channels, [{ id: youtube.id }], 'specific')).toMatchObject({
      selected: [], valid: false,
    });
    expect(automationTargets(channels, [youtube, telegram], 'specific')).toMatchObject({
      selected: [telegram], valid: false,
    });
    expect(automationTargets(channels, [telegram], 'specific').valid).toBe(true);
    expect(automationTargets(channels, [], 'specific').valid).toBe(false);
    expect(automationTargets(undefined, [telegram], 'specific').valid).toBe(false);
  });
});

function loadContentLanguage() {
  const filename = path.resolve(
    __dirname,
    '../libraries/nestjs-libraries/src/dtos/content.language.ts'
  );
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2021,
    },
  }).outputText;
  const loaded = { exports: {} };
  new Function('exports', 'require', 'module', compiled)(
    loaded.exports,
    require,
    loaded
  );
  return loaded.exports;
}

describe('autopost channel language default', () => {
  const { defaultContentLanguageForIntegrations } = loadContentLanguage();

  test('a Russian channel seeds a new autopost with Russian', () => {
    const actual = defaultContentLanguageForIntegrations(
      [{ id: 'telegram', contentLanguage: 'ru' }],
      'en'
    );

    expect(actual).toBe('ru');
  });

  test('mixed channel languages preserve the explicit current choice', () => {
    const actual = defaultContentLanguageForIntegrations(
      [
        { id: 'telegram-ru', contentLanguage: 'ru' },
        { id: 'telegram-en', contentLanguage: 'en' },
      ],
      'ru'
    );

    expect(actual).toBe('ru');
  });
});
