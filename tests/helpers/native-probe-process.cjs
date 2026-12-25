'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { recoverProbe } = require('./disposable-docker.cjs');

const fixtures = new Map([
  ['agent-operation-postgres', ['postgres:17-alpine']],
  ['agent-durable-recovery', ['postgres:17-alpine']],
  ['agent-native-history-a25-a26', ['postgres:17-alpine']],
  ['agent-research-efficiency', ['postgres:16-alpine', 'redis:7-alpine']],
]);

/** Keep native child failures readable by Jest's worker JSON transport. */
const runProbeProcess = (file, args = [], { timeout = 200_000, env = {}, execute = execFileSync, run } = {}) => {
  const producer = path.basename(file, '.probe.cjs');
  const images = fixtures.get(producer);
  const childEnv = { ...process.env, ...env };
  const ownsFixtures = images && (images.length > 1 || !childEnv.CF_TEST_PG_URL);
  const owner = ownsFixtures ? randomUUID() : null;
  if (owner) childEnv.CF_PROBE_OWNER = owner;
  try {
    return execute(process.execPath, [file, ...args], {
      cwd: path.resolve(__dirname, '../..'),
      encoding: 'utf8', timeout, env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    // spawnSync attaches its result to the original error; on a timeout that
    // result.error is the error itself. Passing it to a Jest worker hides the
    // actual ETIMEDOUT behind "Converting circular structure to JSON".
    const failure = new Error([
      `Native probe ${path.basename(file)} ${args.join(' ')} failed: ${error.code ?? 'exit'}; timeout=${timeout}ms; status=${error.status}; signal=${error.signal}.`,
      String(error.stderr ?? '').slice(-6000),
      String(error.stdout ?? '').slice(-1000),
    ].filter(Boolean).join('\n'));
    failure.name = 'NativeProbeError';
    failure.code = error.code ?? 'PROBE_EXIT_FAILED';
    failure.status = error.status ?? null;
    failure.signal = error.signal ?? null;
    if (owner) {
      try {
        recoverProbe(owner, producer, images, run);
      } catch (cleanupError) {
        failure.message += `\nFixture cleanup failed for owner ${owner}: ${cleanupError.message}`;
      }
    }
    throw failure;
  }
};

module.exports = { runProbeProcess };
