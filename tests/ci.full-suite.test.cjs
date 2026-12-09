const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const YAML = require('yaml');

const root = path.resolve(__dirname, '..');
const workflowPath = path.join(root, '.github/workflows/build.yml');
const calendarWorkflowPath = path.join(root, '.github/workflows/time-travel.yml');
const guardPath = path.join(root, 'scripts/ci/assert-suite-halves.cjs');

/**
 * CI has to run the suite, and the log has to show it ran all of it.
 *
 * Between 25.08.2026 and 30.08.2026 fourteen tests were red through five
 * releases. Even a paid, working CI would not have caught them: `build.yml` ran
 * `pnpm run build` and the Docker-backed proofs, and the fourteen live in suites
 * neither job executes. So the job below is the fix — and these tests hold it to
 * the two things that make it worth having: it runs the whole command, and it
 * refuses when a half of that command never reported.
 */

const workflow = YAML.parse(fs.readFileSync(workflowPath, 'utf8'));
const calendarWorkflow = YAML.parse(fs.readFileSync(calendarWorkflowPath, 'utf8'));
const job = workflow.jobs['full-suite'];
const runSteps = (job?.steps ?? []).filter((step) => typeof step.run === 'string');
const runText = runSteps.map((step) => step.run).join('\n');

describe('hosted CI ownership', () => {
  test('every Build and Calendar Time-Travel job runs only on the published tree, before runner allocation', () => {
    for (const current of [
      ...Object.values(workflow.jobs),
      ...Object.values(calendarWorkflow.jobs),
    ]) {
      expect([
        "github.repository == 'maslennikov-ig/content-factory-app'",
        "always() && github.repository == 'maslennikov-ig/content-factory-app'",
      ]).toContain(current.if);
    }
  });

  test('branch updates use PR checks once, main and merge queue remain covered, and 8 shards run in parallel', () => {
    expect(workflow.on.push.branches).toEqual(['main']);
    expect(workflow.on).toHaveProperty('pull_request');
    expect(workflow.on).toHaveProperty('merge_group');
    expect(workflow.jobs['full-suite-shards'].strategy.matrix.shard).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(workflow.concurrency).toEqual({
      group: '${{ github.workflow }}-${{ github.ref }}',
      'cancel-in-progress': true,
    });
  });

  test('scheduled full calendar execution has the same bounded job budget as the full suite', () => {
    expect(Array.isArray(calendarWorkflow.on.schedule)).toBe(true);
    expect(calendarWorkflow.on).toHaveProperty('workflow_dispatch');
    expect(calendarWorkflow.jobs['time-travel-shards'].strategy.matrix.shard).toEqual([
      1, 2, 3, 4,
    ]);
    expect(calendarWorkflow.jobs['time-travel-suite']['timeout-minutes'])
      .toBe(workflow.jobs['full-suite']['timeout-minutes']);
  });
});

describe('the full-suite CI job', () => {
  test('exists and is named as required', () => {
    expect(job).toBeDefined();
    expect(job.name).toBe('Full test suite (required)');
  });

  test('keeps the canonical three halves and native whole-population discovery', () => {
    const scripts = require('../package.json').scripts;
    expect(scripts.test).toBe('pnpm run test:jest && pnpm run test:node && pnpm run test:python');
    expect(scripts['test:jest']).toBe('NODE_OPTIONS=--max-old-space-size=12288 node scripts/ci/jest-shards.cjs run --coverage --detectOpenHandles --reporters=default --reporters=jest-junit');
    expect(runText).not.toContain('CF_RELEASE_JEST_MODE');
    expect(scripts['test:node']).toMatch(/^node --test --test-concurrency=1 /);
    expect(scripts['test:python']).toMatch(/^python3 -m unittest /);
    expect(runText).toContain('jest --listTests --json');
    expect(runText).toContain('pnpm run test:time-travel 400 --coverage=false --runTestsByPath');
    expect(runText).toContain('jest-shards.cjs aggregate --full-only');
    expect(runText).toContain('&& pnpm run test:node && pnpm run test:python');
    expect(job.needs).toEqual(['full-suite-shards']);
    expect(job.if).toMatch(/^always\(\) && /);
    expect(runText).toContain('test "$FULL_RESULT" = success');
  });

  test('pipes into tee under pipefail, so tee cannot swallow a red run', () => {
    // `pnpm test | tee suite.log` reports tee's exit status. Without pipefail a
    // failing suite would leave the job green — the exact shape of blindness
    // this job exists to remove.
    const piping = runSteps.find((step) => step.run.includes('| tee'));
    expect(piping).toBeDefined();
    expect(piping.run).toMatch(/set -o pipefail/);
  });

  test('pins Node to .nvmrc, because the shell version changes the verdict', () => {
    const nvmrc = fs.readFileSync(path.join(root, '.nvmrc'), 'utf8').trim();
    const setup = job.steps.find(
      (step) => typeof step.uses === 'string' && step.uses.startsWith('actions/setup-node')
    );

    expect(setup).toBeDefined();
    expect(String(setup.with['node-version'])).toBe(nvmrc);
  });

  test('checks the halves even when the suite failed', () => {
    // On a red run this is the step that says which half never got to speak.
    // Without `always()` it is skipped exactly when it is needed.
    const check = job.steps.find(
      (step) => typeof step.run === 'string' && step.run.includes('assert-suite-halves.cjs')
    );

    expect(check).toBeDefined();
    expect(check.if).toBe('always()');
  });

  test.each(['failure', 'cancelled', 'skipped'])('a %s shard makes the required gate fail', (status) => {
    const gate = job.steps.find((step) => step.name === 'Require every shard to pass');
    const fullResult = spawnSync('bash', ['-e', '-c', gate.run], {
      env: { ...process.env, FULL_RESULT: status },
    });
    expect(fullResult.status).not.toBe(0);

    const calendarGate = calendarWorkflow.jobs['time-travel-suite'].steps.find(
      (step) => step.name === 'Require verified calendar membership and all shards'
    );
    const calendarResult = spawnSync('bash', ['-e', '-c', calendarGate.run], {
      env: { ...process.env, CALENDAR_RESULT: status },
    });
    expect(calendarResult.status).not.toBe(0);
  });
});

describe.each([
  ['full-suite-shards', workflow.jobs['full-suite-shards']],
  ['time-travel-shards', calendarWorkflow.jobs['time-travel-shards']],
])('%s browser execution prerequisites', (_jobName, targetJob) => {
  test('prepares every image used by the offline research restart probe', () => {
    const probe = fs.readFileSync(path.join(root, 'tests/helpers/agent-research-efficiency.probe.cjs'), 'utf8');
    const images = [...probe.matchAll(/'--pull=never',\s*'([^']+)'/g)].map((match) => match[1]);
    expect(images.length).toBeGreaterThan(0);
    const steps = targetJob.steps;
    const execute = steps.findIndex((step) => /pnpm run test:jest|pnpm run test:time-travel 400/.test(step.run ?? ''));
    const prepared = steps.slice(0, execute).filter((step) => !step.if && !step['continue-on-error'])
      .flatMap((step) => [...(step.run ?? '').matchAll(/^\s*docker pull\s+(\S+)\s*$/gm)].map((match) => match[1]));
    expect(prepared).toEqual(expect.arrayContaining(images));
  });

  test('installs locked Chromium after dependencies and before the complete Jest run', () => {
    const current = targetJob;
    const steps = current.steps;
    const dependencies = steps.findIndex((step) => /pnpm install --frozen-lockfile/.test(step.run ?? ''));
    const browser = steps.findIndex((step) => /^pnpm exec playwright install --with-deps chromium$/.test(step.run ?? ''));
    const execute = steps.findIndex((step) => /pnpm run test:jest|pnpm run test:time-travel 400/.test(step.run ?? ''));

    expect(dependencies).toBeGreaterThanOrEqual(0);
    expect(browser).toBeGreaterThan(dependencies);
    expect(execute).toBeGreaterThan(browser);
    expect(steps[browser].if).toBeUndefined();
    expect(steps[browser]['continue-on-error']).toBeUndefined();
    expect(current['continue-on-error']).toBeUndefined();
    expect(current.strategy['fail-fast']).toBe(false);
    expect(current.env.CF_JEST_SHARD).toBe('${{ matrix.shard }}/${{ strategy.job-total }}');
    const executeText = steps[execute].run;
    expect(executeText).toContain('--shard="$CF_JEST_SHARD"');
    expect(executeText).not.toMatch(/testPathIgnorePatterns|testNamePattern|runTestsByPath|forceExit/);
    const artifact = steps.find((step) => step.uses === 'actions/upload-artifact@v4');
    expect(artifact.if).toBe('always()');
    expect(artifact.with['if-no-files-found']).toBe('error');
  });
});

describe('exact-head public CodeQL coverage', () => {
  test('every main push starts analysis, including CI-only releases', () => {
    const quality = YAML.parse(fs.readFileSync(path.join(root, '.github/workflows/codeql.yml'), 'utf8'));
    expect(quality.on.push.branches).toContain('main');
    expect(quality.on.push.paths).toBeUndefined();
    expect(quality.on.push['paths-ignore']).toBeUndefined();
    expect(quality.jobs.analyze.if).toBe("github.repository == 'maslennikov-ig/content-factory-app'");
  });
});

describe('the suite-halves guard', () => {
  const JEST = 'Test Suites: 222 passed, 222 total\nTests:       1 skipped, 3049 passed, 3050 total\n';
  const NODE = '# pass 93\n# fail 0\n';
  const PYTHON = 'Ran 12 tests in 0.412s\n\nOK\n';

  let workspace;

  beforeAll(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-suite-halves-'));
  });

  afterAll(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  let counter = 0;
  const check = (contents) => {
    counter += 1;
    const logPath = path.join(workspace, `suite-${counter}.log`);
    fs.writeFileSync(logPath, contents);
    return spawnSync(process.execPath, [guardPath, logPath], {
      cwd: root,
      encoding: 'utf8',
    });
  };

  test('accepts a log where all three halves reported', () => {
    const result = check(`${JEST}${NODE}${PYTHON}`);

    expect(result).toMatchObject({ status: 0, stderr: '' });
    expect(result.stdout).toContain('All 3 suite halves reported.');
    expect(result.stdout).toContain('222 passed');
    expect(result.stdout).toContain('# pass 93');
    expect(result.stdout).toContain('OK');
  });

  test('accepts the Unicode spec reporter the same as plain TAP', () => {
    // Node prints `ℹ pass 93` on a TTY and `# pass 93` when piped. The guard
    // reads logs from both, and a reader that knew only one would call a
    // complete run incomplete.
    const result = check(`${JEST}ℹ pass 93\nℹ fail 0\n${PYTHON}`);

    expect(result.status).toBe(0);
  });

  test('refuses a log missing the python half, and names it', () => {
    const result = check(`${JEST}${NODE}`);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('python unittest');
    expect(result.stderr).toContain('1 of 3 suite halves did not report');
  });

  test('refuses a log missing the node --test half, and names it', () => {
    const result = check(`${JEST}${PYTHON}`);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('node --test');
    expect(result.stderr).not.toContain('python unittest (');
  });

  test('refuses the jest-only log — the exact mistake being closed', () => {
    // 221 green jest suites while fourteen `node --test` tests were failing.
    const result = check(JEST);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('2 of 3 suite halves did not report');
  });

  test('refuses an empty log rather than reading silence as success', () => {
    expect(check('').status).toBe(1);
  });

  test('judges reporting, not results: a red-but-complete log passes', () => {
    // The exit status of `pnpm test` already judges results, and duplicating
    // that judgement here would make the two disagree eventually.
    const result = check(
      'Test Suites: 3 failed, 219 passed, 222 total\nTests:       14 failed, 3035 passed, 3049 total\n' +
        '# pass 79\n# fail 14\n' +
        'Ran 12 tests in 0.402s\n\nFAILED (failures=2)\n'
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('# fail 14');
    expect(result.stdout).toContain('FAILED (failures=2)');
  });

  test('a bare "OK" is not a python verdict without its run count', () => {
    // "OK" appears in ordinary test output. Requiring `Ran N tests in` next to
    // it keeps an unrelated line from standing in for a half that never ran.
    const result = check(`${JEST}${NODE}OK\n`);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('python unittest');
  });

  test('refuses a missing log path instead of assuming an empty one', () => {
    const result = spawnSync(process.execPath, [guardPath], {
      cwd: root,
      encoding: 'utf8',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('was not provided');
  });
});
