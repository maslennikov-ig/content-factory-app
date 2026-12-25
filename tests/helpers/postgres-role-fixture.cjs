const { disposableDocker, cleanupOwned, ownerLabel, producerLabel } = require('./disposable-docker.cjs');

const producer = 'postgres-role-isolation.execution.test.cjs';

function cleanupOwnedContainer(id, owner, run) {
  cleanupOwned(id, owner, producer, 'postgres:17-alpine', run);
}

function createRoleFixtureDocker(names, options = {}) {
  const fixture = disposableDocker(producer, options);
  const ids = new Map();
  function docker(...args) {
    if (args[0] !== 'run') return fixture.run(...args.map(arg => ids.get(arg) || arg));
    const [, detach, flag, name, ...rest] = args;
    if (detach !== '--detach' || flag !== '--name' || !names.includes(name) || rest.at(-1) !== 'postgres:17-alpine') {
      throw new Error('Fixture may only start declared owned names');
    }
    const id = fixture.start(name, ...rest);
    ids.set(name, id);
    return { status: 0, stdout: id };
  }
  return { docker, cleanup: fixture.cleanup, owner: fixture.owner };
}

module.exports = {
  createRoleFixtureDocker,
  cleanupOwnedContainer,
  ownerLabel,
  producerLabel,
  producer,
};
if (require.main === module) {
  try {
    const [id, owner, ...extra] = process.argv.slice(2);
    if (extra.length)
      throw new Error('Expected exact fixture ID and owner UUID only');
    cleanupOwnedContainer(id, owner);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
