// The Markdown ecosystem is ESM-only. Use the same module-syntax conversion
// as the SDK dependencies so UI tests exercise the real renderer and plugins.
const markdownEsm =
  '(?:react-markdown|markdown-table|remark-[^/]+|micromark[^/]*|mdast-util-[^/]+|hast-util-[^/]+|unist-util-[^/]+|vfile[^/]*|unified|bail|trough|devlop|decode-named-character-reference|character-entities[^/]*|character-reference-invalid|property-information|space-separated-tokens|comma-separated-tokens|html-url-attributes|is-(?:plain-obj|alphabetical|alphanumerical|decimal|hexadecimal)|longest-streak|parse-entities|stringify-entities|estree-util-is-identifier-name|trim-lines|html-void-elements|ccount|escape-string-regexp|zwitch)';

/** @type {import('jest').Config} */
module.exports = {
  clearMocks: true,
  // Long native/UI runs retain modules across suites. Recycle idle workers
  // before their retained heap reaches Node's 4 GiB CI ceiling.
  workerIdleMemoryLimit: 1024 ** 3,
  roots: ['<rootDir>/tests'],
  testEnvironment: 'node',
  // A suite that writes into apps/** or libraries/** breaks a `next dev` or
  // `nest start --watch` running beside it. Refused where it happens, so the
  // failure names the test rather than surfacing later as a dead stand.
  setupFiles: ['<rootDir>/tests/helpers/source-tree-guard.cjs'],
  // Mastra's CJS entry imports these ESM-only SDK dependencies. Compile their
  // real sources for Jest's CJS runtime; native SDK subprocess probes keep
  // using Node's unchanged loader. Include nested/pnpm package locations.
  transform: {
    [`[/\\\\]node_modules[/\\\\](?:.*[/\\\\]node_modules[/\\\\])?${markdownEsm}[/\\\\].+\\.js$`]:
      '<rootDir>/tests/helpers/esm-dependencies.transform.cjs',
    '[/\\\\]node_modules[/\\\\](?:.*[/\\\\]node_modules[/\\\\])?(?:@ai-sdk[/\\\\]provider(?:-utils)?(?:-v7)?|@workflow[/\\\\]serde)[/\\\\].+\\.js$':
      '<rootDir>/tests/helpers/esm-dependencies.transform.cjs',
    '^.+\\.[jt]sx?$': 'babel-jest',
  },
  transformIgnorePatterns: [
    `node_modules/(?!(?:\\.pnpm/|@ai-sdk/provider(?:-utils)?(?:-v7)?/|@workflow/serde/|${markdownEsm}/))`,
  ],
  // One ESM-only package sits behind the compose modal, which several suites
  // now reach through the Content section. Stubbed here so no suite has to
  // know about it.
  moduleNameMapper: {
    '^@contentfactory/nestjs-libraries/openai/research-event-material$':
      '<rootDir>/tests/helpers/research-event-material.cjs',
    '^@contentfactory/nestjs-libraries/openai/search-publication-period$':
      '<rootDir>/tests/helpers/search-publication-period.cjs',
    '^@contentfactory/nestjs-libraries/content-intelligence/research/reader-summary$':
      '<rootDir>/tests/helpers/reader-summary.cjs',
    '^@contentfactory/nestjs-libraries/openai/reader-source-review$':
      '<rootDir>/tests/helpers/reader-source-review.cjs',
    '^@contentfactory/nestjs-libraries/openai/reader-subject-review$':
      '<rootDir>/tests/helpers/reader-subject-review.cjs',
    '^react-hotkeys-hook$': '<rootDir>/tests/helpers/react-hotkeys-hook.stub.cjs',
    // The role ranking is imported by controllers, repositories and screens
    // that a dozen suites load through their own module loaders. Mapped here
    // to the real compiled module — see the helper for why it is not a stub —
    // so a suite does not have to name it to keep working.
    '^@contentfactory/nestjs-libraries/user/organization\\.roles$':
      '<rootDir>/tests/helpers/organization-roles.cjs',
    // The research egress policy is imported by the web research service,
    // which twenty suites load through their own loaders. Same reason as
    // above: the real module, so no suite tests a private copy of the policy.
    '^@contentfactory/nestjs-libraries/content-intelligence/research/competitive-intelligence-egress$':
      '<rootDir>/tests/helpers/research-egress.cjs',
    // The search task routing, imported by the provider configuration, the
    // client factories and the research service — which between them are
    // loaded by most suites here. Same reason as above: the real module.
    '^@contentfactory/nestjs-libraries/openai/ai\\.search-tasks$':
      '<rootDir>/tests/helpers/ai-search-tasks.cjs',
    // The shared text transport and usage ledger, imported by the client
    // factories, the usage service and the review call sites. Same reason as
    // above: the real module.
    '^@contentfactory/nestjs-libraries/openai/ai\\.text-chain$':
      '<rootDir>/tests/helpers/ai-text-chain.cjs',
    // The keyless encyclopedic lane, imported by the same service for the same
    // reason. Also the real module — see the helper.
    '^@contentfactory/nestjs-libraries/content-intelligence/research/encyclopedic-reference$':
      '<rootDir>/tests/helpers/encyclopedic-reference.cjs',
    // The discovery judge, called by the same service inside a discovery
    // sweep. Also the real module — it imports its model client lazily, so a
    // suite that never runs discovery never loads one.
    '^@contentfactory/nestjs-libraries/content-intelligence/leads/lead-discovery-judge$':
      '<rootDir>/tests/helpers/lead-discovery-judge.cjs',
  },
  testMatch: ['**/*.test.cjs'],
  // These suites deliberately use Node's native test runner. Jest cannot
  // safely execute node:test inside its own lifecycle (especially async TLS
  // and transpiled module fixtures), so the root test script runs them in a
  // separate, explicit zero-concurrency step.
  testPathIgnorePatterns: [
    '/tests/local-reel-renderer.test.cjs$',
    '/tests/live-release-improvements-20261207.test.cjs$',
    '/tests/local-composition-upload-v2.test.cjs$',
    '/tests/local-composition-import-v2.test.cjs$',
    '/tests/local-composition-operation-v2.test.cjs$',
    '/tests/social-factory-campaign-autonomy.test.cjs$',
    '/tests/social-factory-editorial-assets.test.cjs$',
    '/tests/social-factory-editorial-production.test.cjs$',
    '/tests/social-factory-profile.test.cjs$',
    '/tests/social-factory-local-reel-import.test.cjs$',
    '/tests/social-factory-source-lifecycle.postgres.test.cjs$',
    '/tests/social-factory-profile-brand-fence.postgres.test.cjs$',
    '/tests/social-factory-source-permission.postgres.test.cjs$',
    '/tests/video-composition-providers.test.cjs$',
    '/tests/video-higgsfield-recovery.test.cjs$',
    '/tests/video-production.postgres.test.cjs$',
    '/tests/video-provider-v1.contract.test.cjs$',
    '/tests/video-higgsfield-subscription.contract.test.cjs$',
    '/tests/video-heygen-subscription.contract.test.cjs$',
    '/tests/brand-profile.contract.test.cjs$',
    '/tests/content-context.builder.test.cjs$',
    '/tests/content-intelligence.consumer-backend.test.cjs$',
    '/tests/content-intelligence.persistence.test.cjs$',
    '/tests/content-search-evidence.test.cjs$',
    '/tests/content-source-fetch-gateway.test.cjs$',
    '/tests/content-source-registry.postgres.test.cjs$',
    '/tests/content-source-registry.test.cjs$',
    '/tests/disposable-docker.guard.test.cjs$',
    '/tests/editorial-stage.tag-migration.test.cjs$',
    '/tests/post.content-context.test.cjs$',
    '/tests/elevenlabs-integration.test.cjs$',
  ],
};
