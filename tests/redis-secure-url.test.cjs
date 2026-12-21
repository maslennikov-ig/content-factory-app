const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const { ConfigurationChecker } = loadTypeScriptModule('libraries/helpers/src/configuration/configuration.checker.ts');

test.each([['redis://localhost:6379', true], ['rediss://cf-redis:6379', true], ['https://cf-redis', false], ['redis+tls://cf-redis:6379', false]])('Redis protocol gate for %s', (url, allowed) => {
  const checker = new ConfigurationChecker();
  checker.cfg = { REDIS_URL: url };
  checker.checkRedis();
  expect(checker.issues.length === 0).toBe(allowed);
});
