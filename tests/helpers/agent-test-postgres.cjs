'use strict';

const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { disposableDocker } = require('./disposable-docker.cjs');

function isTcpPortReachable(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.setTimeout(500);
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function acquireTestPostgres(connectionString, producer, report = () => {}) {
  if (connectionString) {
    return { url: connectionString, cleanup: async () => undefined };
  }
  const fixture = disposableDocker(producer, { owner: process.env.CF_PROBE_OWNER });
  const containerName = `cf-on0i-pg-${randomUUID()}`;
  try {
    const containerId = fixture.start(containerName,
      '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_USER=postgres',
      '--env', 'POSTGRES_PASSWORD=postgres', '--env', 'POSTGRES_DB=postgres', 'postgres:17-alpine');
    const address = fixture.run('port', containerId, '5432/tcp');
    const port = Number(address.stdout?.trim().match(/^127\.0\.0\.1:(\d+)$/)?.[1]);
    if (address.status !== 0 || !(port > 0 && port <= 65535)) {
      throw new Error('Invalid PostgreSQL fixture port');
    }
    for (let i = 0; i < 60; i++) {
      const logs = fixture.run('logs', containerId);
      const initialized = `${logs.stdout || ''}${logs.stderr || ''}`.includes(
        'PostgreSQL init process complete; ready for start up.'
      );
      if (initialized && await isTcpPortReachable('127.0.0.1', port) &&
          fixture.run('exec', containerId, 'psql', '-h', '127.0.0.1', '-U', 'postgres',
            '-d', 'postgres', '-c', 'SELECT 1').status === 0) {
        report({ event: 'postgres-created', containerId, containerName, port });
        return {
          url: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`,
          containerId,
          cleanup() {
            fixture.cleanup();
            report({ event: 'postgres-removed', containerId, verifiedAbsent: true });
          },
        };
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error('Disposable PostgreSQL did not become ready');
  } catch (error) {
    fixture.cleanup();
    throw error;
  }
}

module.exports = { acquireTestPostgres };
