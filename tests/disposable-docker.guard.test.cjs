'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const check = globalThis.test || require('node:test').test;
const { runProbeProcess } = require('./helpers/native-probe-process.cjs');
const { acquireTestPostgres } = require('./helpers/agent-test-postgres.cjs');
const { disposableDocker, ownerLabel } = require('./helpers/disposable-docker.cjs');

const pg = 'a'.repeat(64);
const redis = 'b'.repeat(64);

function fakeDocker() {
  const containers = new Map();
  const removals = [];
  const failures = new Set();
  const run = (...args) => {
    if (args[0] === 'run') {
      assert.ok(args.includes('--rm'));
      const image = args.at(-1);
      const id = image.startsWith('postgres:') ? pg : redis;
      const labels = Object.fromEntries(args.flatMap((arg, index) =>
        arg === '--label' ? [args[index + 1].split('=')] : []));
      containers.set(id, {
        Id: id,
        Config: { Image: image, Labels: labels },
        Mounts: [{ Type: 'volume', Name: 'e'.repeat(64), Destination: id === pg ? '/var/lib/postgresql/data' : '/data' }],
      });
      return { status: 0, stdout: id };
    }
    if (args[0] === 'container') {
      assert.ok(args.includes('--no-trunc'));
      const filters = args.filter(arg => arg.startsWith('label=')).map(arg => arg.slice(6).split('='));
      assert.equal(filters.length, 2);
      const ids = [...containers.values()].filter(c => filters.every(([key, value]) => c.Config.Labels[key] === value));
      return { status: 0, stdout: ids.map(c => c.Id).join('\n') };
    }
    const id = args.at(-1);
    if (args[0] === 'inspect') {
      return containers.has(id)
        ? { status: 0, stdout: JSON.stringify([containers.get(id)]) }
        : { status: 1, stderr: 'No such container' };
    }
    assert.deepEqual(args, ['rm', '--force', '--volumes', id]);
    removals.push(id);
    if (failures.has(id)) return { status: 1 };
    containers.delete(id);
    return { status: 0 };
  };
  return { run, containers, removals, failures };
}

check('each agent probe delegates Docker lifecycle to the shared fixture', () => {
  const helpers = path.join(__dirname, 'helpers');
  for (const file of fs.readdirSync(helpers).filter(name => /^agent-.*\.probe\.cjs$/.test(name))) {
    const source = fs.readFileSync(path.join(helpers, file), 'utf8');
    assert.doesNotMatch(source, /['"]docker['"]|docker\s+(?:run|rm)\b/, file);
    if (file === 'agent-research-efficiency.probe.cjs') assert.match(source, /disposableDocker\(/);
    if (/^agent-(durable-recovery|native-history-a25-a26|operation-postgres)\./.test(file)) {
      assert.match(source, /acquireTestPostgres\(/);
      assert.doesNotMatch(source, /5433|CF_TEST_PG_URL\s*\|\|/);
      if (!file.includes('history')) assert.match(source, /CF_TEST_PG_URL: connectionString/);
    }
  }
});

check('startup failure or invalid ID recovers only the uniquely labelled container', () => {
  for (const failure of [{ status: null, error: new Error('timeout') }, { status: 0, stdout: 'short' }]) {
    const fake = fakeDocker();
    const run = (...args) => {
      const result = fake.run(...args);
      return args[0] === 'run' ? failure : result;
    };
    const fixture = disposableDocker('probe', { run, signals: false });
    assert.throws(() => fixture.start('pg', 'postgres:17-alpine'));
    assert.deepEqual(fake.removals, [pg]);
  }
});

check('foreign labels and unexpected mounts block usage and removal', () => {
  for (const corrupt of [
    c => { c.Config.Labels[ownerLabel] = 'foreign'; },
    c => { c.Mounts[0].Type = 'bind'; },
    c => { c.Mounts[0].Name = 'owner-data'; },
    c => { c.HostConfig = { Binds: ['existing:/var/lib/postgresql/data'] }; },
    c => { c.Config.Labels['ru.content-factory.test-start'] = 'another-start'; },
  ]) {
    const fake = fakeDocker();
    const run = (...args) => {
      const result = fake.run(...args);
      if (args[0] === 'run') corrupt(fake.containers.get(pg));
      return result;
    };
    const fixture = disposableDocker('probe', { run, signals: false });
    assert.throws(() => fixture.start('pg', 'postgres:17-alpine'));
    assert.deepEqual(fake.removals, []);
  }
});

check('cleanup attempts every resource and retries only failed removals', () => {
  const fake = fakeDocker();
  const fixture = disposableDocker('probe', { run: fake.run, signals: false });
  assert.equal(fixture.start('pg', 'postgres:16-alpine'), pg);
  assert.equal(fixture.start('redis', 'redis:7-alpine'), redis);
  fake.failures.add(pg);
  assert.throws(() => fixture.cleanup(), AggregateError);
  assert.deepEqual(fake.removals, [pg, redis]);
  fake.failures.clear();
  fixture.cleanup();
  fixture.cleanup();
  assert.deepEqual(fake.removals, [pg, redis, pg]);
});

check('explicit mounts are refused before Docker is called', () => {
  const fixture = disposableDocker('probe', { run: assert.fail, signals: false });
  assert.throws(() => fixture.start('pg', '--volume', 'external:/var/lib/postgresql/data', 'postgres:17-alpine'),
    /anonymous volumes/);
});

check('SIGINT, SIGTERM and process exit clean exactly the owned service', () => {
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['exit', undefined]]) {
    const fake = fakeDocker();
    const events = {};
    let exited;
    const lifecycle = {
      once(event, listener) { events[event] = listener; },
      exit(status) { exited = status; },
    };
    const fixture = disposableDocker('probe', { run: fake.run, lifecycle });
    fixture.start('pg', 'postgres:17-alpine');
    events[signal]();
    assert.equal(exited, code);
    assert.deepEqual(fake.removals, [pg]);
  }
});

check('a failed second startup releases the first service and the partial second', () => {
  const fake = fakeDocker();
  const run = (...args) => {
    const result = fake.run(...args);
    return args[0] === 'run' && args.at(-1) === 'redis:7-alpine' ? { status: 1 } : result;
  };
  const fixture = disposableDocker('probe', { run, signals: false });
  fixture.start('pg', 'postgres:16-alpine');
  assert.throws(() => fixture.start('redis', 'redis:7-alpine'));
  assert.deepEqual(fake.removals, [pg, redis]);
});

check('a returned ID survives a failed inspection even if discovery is unavailable', () => {
  const fake = fakeDocker();
  let inspections = 0;
  const run = (...args) => {
    if (args[0] === 'container') assert.fail('known IDs need no discovery');
    if (args[0] === 'inspect' && ++inspections <= 2) return { status: 1, stderr: 'daemon unavailable' };
    return fake.run(...args);
  };
  const fixture = disposableDocker('probe', { run, signals: false });
  assert.throws(() => fixture.start('pg', 'postgres:17-alpine'), AggregateError);
  assert.deepEqual(fake.removals, []);
  fixture.cleanup();
  assert.deepEqual(fake.removals, [pg]);
});

check('parent recovers a killed child using fresh labels and leaves unrelated resources intact', () => {
  const owners = new Set();
  for (const producer of ['agent-operation-postgres', 'agent-durable-recovery',
    'agent-native-history-a25-a26', 'agent-research-efficiency']) {
    const fake = fakeDocker();
    const research = producer === 'agent-research-efficiency';
    const execute = (node, args, options) => {
      const owner = options.env.CF_PROBE_OWNER;
      assert.ok(owner);
      owners.add(owner);
      const child = disposableDocker(producer, { owner, run: fake.run, signals: false });
      child.start('pg', research ? 'postgres:16-alpine' : 'postgres:17-alpine');
      if (research) child.start('redis', 'redis:7-alpine');
      const foreign = structuredClone(fake.containers.get(pg));
      foreign.Id = 'c'.repeat(64);
      foreign.Config.Labels[ownerLabel] = 'foreign';
      fake.containers.set(foreign.Id, foreign);
      throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    };
    assert.throws(() => runProbeProcess(`${producer}.probe.cjs`, [], {
      execute, run: fake.run, env: { CF_TEST_PG_URL: '' },
    }), { code: 'ETIMEDOUT' });
    assert.deepEqual(fake.removals, research ? [pg, redis] : [pg]);
    assert.deepEqual([...fake.containers.keys()], ['c'.repeat(64)]);
  }
  assert.equal(owners.size, 4);
});

check('explicit test database is borrowed without Docker or network discovery', async () => {
  const url = 'postgresql://localhost:5433/explicit';
  const handle = await acquireTestPostgres(url, 'agent-operation-postgres');
  assert.equal(handle.url, url);
  await handle.cleanup();
  const execute = () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); };
  assert.throws(() => runProbeProcess('agent-operation-postgres.probe.cjs', [], {
    execute, run: assert.fail, env: { CF_TEST_PG_URL: url },
  }), error => error.code === 'ETIMEDOUT' && !error.message.includes('cleanup failed'));
});

check('parent checks image and mounts even when recovery labels match', () => {
  const fake = fakeDocker();
  const execute = (node, args, options) => {
    const fixture = disposableDocker('agent-research-efficiency', {
      owner: options.env.CF_PROBE_OWNER, run: fake.run, signals: false,
    });
    fixture.start('pg', 'postgres:16-alpine');
    fixture.start('redis', 'redis:7-alpine');
    fake.containers.get(pg).Config.Image = 'postgres:17-alpine';
    fake.containers.get(redis).Mounts[0].Type = 'bind';
    throw new Error('child failed');
  };
  assert.throws(() => runProbeProcess('agent-research-efficiency.probe.cjs', [], {
    execute, run: fake.run,
  }), /Fixture cleanup failed for owner/);
  assert.deepEqual(fake.removals, []);
});

check('parent does not discover containers after successful execution', () => {
  const output = runProbeProcess('agent-research-efficiency.probe.cjs', [], {
    execute: () => 'ok', run: assert.fail,
  });
  assert.equal(output, 'ok');
});
