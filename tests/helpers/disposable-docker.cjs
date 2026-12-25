'use strict';

const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ownerLabel = 'ru.content-factory.test-owner';
const producerLabel = 'ru.content-factory.test-producer';
const exactId = /^[a-f0-9]{64}$/;
const exactOwner = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const startLabel = 'ru.content-factory.test-start';
const docker = (...args) =>
  spawnSync('docker', args, { encoding: 'utf8', timeout: args[0] === 'run' ? 60_000 : 30_000 });

function inspectOwned(id, owner, producer, image, run, token) {
  if (!exactId.test(id) || !exactOwner.test(owner)) {
    throw new Error('Exact fixture container ID and owner UUID required');
  }
  const inspected = run('inspect', id);
  if (inspected.status !== 0) {
    if (/No such (object|container)/i.test(inspected.stderr || '')) return false;
    throw new Error('Fixture inspection failed');
  }
  const [container] = JSON.parse(inspected.stdout);
  const labels = container.Config?.Labels || {};
  const destination = container.Config?.Image?.startsWith('postgres:') ? '/var/lib/postgresql/data' : '/data';
  const images = Array.isArray(image) ? image : [image];
  if (
    container.Id !== id ||
    labels[ownerLabel] !== owner ||
    labels[producerLabel] !== producer ||
    (token && labels[startLabel] !== token) ||
    !images.includes(container.Config.Image) ||
    container.HostConfig?.Binds?.length || container.HostConfig?.Mounts?.length ||
    container.HostConfig?.VolumesFrom?.length ||
    container.Mounts.some(mount => mount.Type !== 'volume' || mount.Destination !== destination ||
      !exactId.test(mount.Name))
  ) {
    throw new Error('Fixture ownership or mounts mismatch; preserved');
  }
  return true;
}

function cleanupOwned(id, owner, producer, image, run = docker, token) {
  if (!inspectOwned(id, owner, producer, image, run, token)) return;
  const result = run('rm', '--force', '--volumes', id);
  if (result.status !== 0 || inspectOwned(id, owner, producer, image, run, token)) {
    throw new Error('Fixture container/volume cleanup failed');
  }
}

function discover(owner, filter, run) {
  if (!exactOwner.test(owner)) throw new Error('Exact fixture owner UUID required');
  const result = run('container', 'ls', '--all', '--quiet', '--no-trunc',
    '--filter', `label=${ownerLabel}=${owner}`, '--filter', `label=${filter}`);
  if (result.status !== 0) throw new Error('Fixture discovery failed');
  const ids = result.stdout.trim().split(/\s+/).filter(Boolean);
  if (!ids.every(id => exactId.test(id))) throw new Error('Invalid discovered fixture ID');
  return ids;
}

// A parent can still recover a child killed before its exit handlers run.
function recoverProbe(owner, producer, images, run = docker) {
  const ids = discover(owner, `${producerLabel}=${producer}`, run);
  const errors = [];
  for (const id of ids) {
    try {
      cleanupOwned(id, owner, producer, images, run);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Probe recovery failed');
}

function disposableDocker(producer, { run = docker, signals = true, lifecycle = process, owner = randomUUID() } = {}) {
  if (!exactOwner.test(owner)) throw new Error('Exact fixture owner UUID required');
  const owned = new Map();
  const pending = new Map();

  function cleanup() {
    const errors = [];
    for (const [token, image] of pending) {
      try {
        const ids = discover(owner, `${startLabel}=${token}`, run);
        if (ids.length > 1) throw new Error('Ambiguous discovered fixture ID');
        for (const id of ids) owned.set(id, { image, token });
        pending.delete(token);
      } catch (error) {
        errors.push(error);
      }
    }
    for (const [id, { image, token }] of owned) {
      try {
        cleanupOwned(id, owner, producer, image, run, token);
        owned.delete(id);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Disposable fixture cleanup failed');
  }

  function start(name, ...args) {
    const image = args.at(-1);
    if (!['postgres:17-alpine', 'postgres:16-alpine', 'redis:7-alpine'].includes(image) ||
        args.some(arg => /^(?:-[a-zA-Z]*v|--volume|--mount|--tmpfs|--cidfile|--label)/.test(arg))) {
      throw new Error('Disposable fixtures require an approved image and anonymous volumes');
    }
    const token = randomUUID();
    pending.set(token, image);
    try {
      const result = run('run', '--detach', '--rm', '--name', name,
        '--label', `${ownerLabel}=${owner}`, '--label', `${producerLabel}=${producer}`,
        '--label', `${startLabel}=${token}`, ...args);
      const id = result.stdout?.trim();
      if (result.status !== 0) throw new Error('Disposable Docker startup failed');
      if (!exactId.test(id)) throw new Error('Docker did not return an exact fixture ID');
      owned.set(id, { image, token });
      pending.delete(token);
      if (!inspectOwned(id, owner, producer, image, run, token)) {
        throw new Error('Fixture disappeared during startup');
      }
      return id;
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  if (signals) {
    const interrupted = code => {
      try {
        cleanup();
      } catch (error) {
        console.error('Disposable fixture signal cleanup failed', error.message);
      } finally {
        lifecycle.exit(code);
      }
    };
    lifecycle.once('SIGINT', () => interrupted(130));
    lifecycle.once('SIGTERM', () => interrupted(143));
    lifecycle.once('exit', cleanup);
  }
  return { start, cleanup, owner, run };
}

module.exports = { disposableDocker, cleanupOwned, recoverProbe, ownerLabel, producerLabel };
