'use strict';

/**
 * Split MCP rate-limit tests (`apps/backend/src/api/routes/mcp.throttle.ts`):
 * - Explicit protocol lifecycle/discovery allowlist vs strict tool/fallback bucket
 * - Two-way independence between protocol (300/60s) and tools (60/60s)
 * - Unauthenticated/refused requests (60/60s per address) & OAuth guards unchanged
 * - Exact boundaries, concurrent bursts, grant/user/workspace isolation
 * - Controlled clock Retry-After countdown and window recovery
 * - Safe diagnostic logging without tokens, headers, args, post text or client methods
 */

const { Reflector } = require('@nestjs/core');
const { HttpException, Logger } = require('@nestjs/common');
const { ThrottlerStorageService } = require('@nestjs/throttler');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const mcpThrottle = loadTypeScriptModule(
  'apps/backend/src/api/routes/mcp.throttle.ts',
  {},
  {
    sources: {
      '@contentfactory/nestjs-libraries/throttler/transient-client-tracker':
        'libraries/nestjs-libraries/src/throttler/transient-client-tracker.ts',
    },
  }
);

const {
  MCP_PROTOCOL_THROTTLE,
  MCP_TOOL_THROTTLE,
  MCP_THROTTLE,
  MCP_UNAUTH_THROTTLE,
  MCP_REGISTRATION_THROTTLE,
  MCP_TOKEN_THROTTLE,
  MCP_CONSENT_THROTTLE,
  isMcpProtocolMessage,
  mcpThrottleCategory,
  mcpTracker,
  McpThrottleGuard,
  McpRegistrationThrottleGuard,
  McpTokenThrottleGuard,
  McpConsentThrottleGuard,
} = mcpThrottle;

/**
 * Clock-controlled storage matching `@nest-lab/throttler-storage-redis`'s Lua
 * script semantics (independent per-key `hits` & `blocked` TTLs, second-rounded
 * `timeToExpire` / `timeToBlockExpire` via `Math.ceil(ms / 1000)`).
 */
const createRedisSemanticsStorage = (nowFn) => {
  const hits = new Map();
  const blocked = new Map();

  return {
    async increment(key, ttl, limit, blockDuration, throttlerName) {
      const now = nowFn();
      const hitKey = `{${key}:${throttlerName}}:hits`;
      const blockKey = `{${key}:${throttlerName}}:blocked`;

      let hitEntry = hits.get(hitKey);
      if (!hitEntry || hitEntry.expiresAt <= now) {
        hitEntry = { count: 0, expiresAt: now + ttl };
        hits.set(hitKey, hitEntry);
      }
      hitEntry.count += 1;
      let totalHits = hitEntry.count;
      let timeToExpireMs = hitEntry.expiresAt - now;

      let blockEntry = blocked.get(blockKey);
      let isBlocked = false;
      let timeToBlockExpireMs = 0;

      if (blockEntry) {
        timeToBlockExpireMs = blockEntry.expiresAt - now;
        if (timeToBlockExpireMs <= 0) {
          blocked.delete(blockKey);
          hitEntry = { count: 1, expiresAt: now + ttl };
          hits.set(hitKey, hitEntry);
          totalHits = 1;
          timeToExpireMs = ttl;
          isBlocked = false;
          timeToBlockExpireMs = 0;
        } else {
          isBlocked = true;
        }
      } else if (totalHits > limit) {
        blockEntry = { expiresAt: now + blockDuration };
        blocked.set(blockKey, blockEntry);
        isBlocked = true;
        timeToBlockExpireMs = blockDuration;
      }

      return {
        totalHits,
        timeToExpire: Math.ceil(timeToExpireMs / 1000),
        isBlocked,
        timeToBlockExpire: Math.ceil(timeToBlockExpireMs / 1000),
      };
    },
  };
};

const mcpControllerClass = class McpController {};
const mcpHandler = function mcp() {};
const oauthControllerClass = class McpOAuthController {};
const oauthRegisterHandler = function register() {};
const oauthTokenHandler = function token() {};
const oauthConsentControllerClass = class McpOAuthConsentController {};
const oauthConsentHandler = function decide() {};

const createMcpContext = ({
  method = 'POST',
  body,
  orgId = 'org-1',
  userId = 'user-1',
  grantId = 'grant-1',
  authenticated = true,
  refused = false,
  ip = '198.51.100.24',
  headers = {},
} = {}) => {
  const responseHeaders = new Map();
  const req = {
    method,
    url: '/mcp',
    path: '/mcp',
    body,
    headers: {
      'x-forwarded-for': ip,
      ...headers,
    },
    ip: '172.18.0.2',
    socket: { remoteAddress: '172.18.0.2' },
    ...(authenticated
      ? {
          mcpIdentity: {
            organizationId: orgId,
            userId,
            role: 'EDITOR',
          },
          mcpGrantId: grantId,
        }
      : {}),
    ...(refused
      ? {
          mcpRefusal: {
            challenge: 'Bearer resource_metadata="https://factory.example/.well-known/oauth-protected-resource/mcp"',
            body: { error: 'invalid_token', error_description: 'refused' },
          },
        }
      : {}),
  };
  const res = {
    header: jest.fn((name, value) => {
      responseHeaders.set(String(name).toLowerCase(), String(value));
    }),
    setHeader: jest.fn((name, value) => {
      responseHeaders.set(String(name).toLowerCase(), String(value));
    }),
    getHeader: (name) => responseHeaders.get(String(name).toLowerCase()),
  };
  return {
    req,
    res,
    context: {
      getClass: () => mcpControllerClass,
      getHandler: () => mcpHandler,
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
      }),
    },
  };
};

const createOAuthContext = ({
  controllerClass,
  handler,
  url,
  ip = '198.51.100.50',
  orgId,
  userId,
}) => {
  const req = {
    method: 'POST',
    url,
    path: url,
    headers: { 'x-forwarded-for': ip },
    ip: '172.18.0.2',
    socket: { remoteAddress: '172.18.0.2' },
    ...(orgId ? { org: { id: orgId } } : {}),
    ...(userId ? { user: { id: userId } } : {}),
  };
  const res = { header: jest.fn(), setHeader: jest.fn() };
  return {
    getClass: () => controllerClass,
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
  };
};

const createGuard = async (GuardClass, storage, { ttl = 3_600_000, limit = 90 } = {}) => {
  const guard = new GuardClass(
    { throttlers: [{ ttl, limit }] },
    storage,
    new Reflector()
  );
  await guard.onModuleInit();
  return guard;
};

const storagesToShutdown = [];

describe('MCP split throttle policy', () => {
  let warnSpy;

  beforeEach(() => {
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    warnSpy.mockRestore();
    jest.useRealTimers();
    while (storagesToShutdown.length) {
      storagesToShutdown.pop().onApplicationShutdown();
    }
  });

  test('constants preserve tool limit and define finite 60s protocol and unauth ceilings', () => {
    expect(MCP_TOOL_THROTTLE).toEqual({ limit: 60, ttl: 60_000 });
    expect(MCP_THROTTLE).toEqual(MCP_TOOL_THROTTLE);
    expect(MCP_PROTOCOL_THROTTLE).toEqual({ limit: 300, ttl: 60_000 });
    expect(MCP_UNAUTH_THROTTLE).toEqual({ limit: 60, ttl: 60_000 });
    expect(MCP_REGISTRATION_THROTTLE).toEqual({ limit: 10, ttl: 3_600_000 });
    expect(MCP_TOKEN_THROTTLE).toEqual({ limit: 120, ttl: 60_000 });
    expect(MCP_CONSENT_THROTTLE).toEqual({ limit: 20, ttl: 60_000 });
  });

  test('classifies explicit protocol requests and notifications strictly, keeping tools/unknown/malformed/batch in tools', () => {
    for (const method of [
      'initialize',
      'ping',
      'tools/list',
      'resources/list',
      'resources/templates/list',
      'prompts/list',
    ]) {
      expect(isMcpProtocolMessage({ jsonrpc: '2.0', id: 1, method, params: {} })).toBe(true);
      expect(isMcpProtocolMessage({ jsonrpc: '2.0', id: 'req-1', method })).toBe(true);
      // Requests without valid id fall back to strict tools bucket.
      expect(isMcpProtocolMessage({ jsonrpc: '2.0', method, params: {} })).toBe(false);
      expect(isMcpProtocolMessage({ jsonrpc: '2.0', id: null, method })).toBe(false);
      expect(isMcpProtocolMessage({ jsonrpc: '2.0', id: 1.5, method })).toBe(false);
    }

    for (const method of [
      'notifications/initialized',
      'notifications/cancelled',
      'notifications/roots/list_changed',
    ]) {
      expect(isMcpProtocolMessage({ jsonrpc: '2.0', method })).toBe(true);
      expect(isMcpProtocolMessage({ jsonrpc: '2.0', method, params: {} })).toBe(true);
      // Notifications must not carry id.
      expect(isMcpProtocolMessage({ jsonrpc: '2.0', id: 1, method })).toBe(false);
    }

    // Tools, resource reads, prompts/get, unknown methods, batches, malformed bodies -> false (strict tools bucket).
    for (const payload of [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'channels_list', arguments: {} } },
      { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'ui://media-upload/v1' } },
      { jsonrpc: '2.0', id: 1, method: 'prompts/get', params: { name: 'x' } },
      { jsonrpc: '2.0', id: 1, method: 'logging/setLevel', params: { level: 'debug' } },
      { jsonrpc: '2.0', id: 1, method: 'custom/arbitrary_method_xyz' },
      { jsonrpc: '1.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: ['not-an-object'] },
      [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }],
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'channels_list', arguments: {} } },
      ],
      {},
      null,
      undefined,
      '{"jsonrpc":"2.0","id":1,"method":"initialize"}',
      42,
    ]) {
      expect(isMcpProtocolMessage(payload)).toBe(false);
    }
  });

  test('tracker keys use closed categories only and never embed client method names', () => {
    const { req: protoReq } = createMcpContext({
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    });
    const { req: toolReq } = createMcpContext({
      body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'channels_list' } },
    });
    const { req: customReq } = createMcpContext({
      body: { jsonrpc: '2.0', id: 3, method: 'evil/custom:key:injection' },
    });
    const { req: getReq } = createMcpContext({
      method: 'GET',
      body: undefined,
    });
    const { req: deleteReq } = createMcpContext({
      method: 'DELETE',
      body: undefined,
    });
    const { req: putReq } = createMcpContext({
      method: 'PUT',
      body: { jsonrpc: '2.0', id: 4, method: 'initialize' },
    });
    const { req: unauthInitReq } = createMcpContext({
      authenticated: false,
      refused: true,
      body: { jsonrpc: '2.0', id: 5, method: 'initialize' },
    });
    const { req: unauthGetReq } = createMcpContext({
      method: 'GET',
      authenticated: false,
      refused: true,
      body: undefined,
    });

    expect(mcpThrottleCategory(protoReq)).toBe('protocol');
    expect(mcpTracker(protoReq)).toBe('mcp:protocol:org-1:user-1:grant-1');

    expect(mcpThrottleCategory(toolReq)).toBe('tools');
    expect(mcpTracker(toolReq)).toBe('mcp:tools:org-1:user-1:grant-1');

    expect(mcpThrottleCategory(customReq)).toBe('tools');
    expect(mcpTracker(customReq)).toBe('mcp:tools:org-1:user-1:grant-1');
    expect(mcpTracker(customReq)).not.toContain('evil');

    expect(mcpThrottleCategory(getReq)).toBe('protocol');
    expect(mcpTracker(getReq)).toBe('mcp:protocol:org-1:user-1:grant-1');

    expect(mcpThrottleCategory(deleteReq)).toBe('protocol');
    expect(mcpTracker(deleteReq)).toBe('mcp:protocol:org-1:user-1:grant-1');

    expect(mcpThrottleCategory(putReq)).toBe('tools');
    expect(mcpTracker(putReq)).toBe('mcp:tools:org-1:user-1:grant-1');

    expect(mcpThrottleCategory(unauthInitReq)).toBe('unauth');
    expect(mcpTracker(unauthInitReq)).toMatch(/^mcp:unauth:[0-9a-f]{64}$/);

    expect(mcpThrottleCategory(unauthGetReq)).toBe('unauth');
    expect(mcpTracker(unauthGetReq)).toMatch(/^mcp:unauth:[0-9a-f]{64}$/);
  });

  test('tools bucket allows 60 calls and rejects 61st with 429 mcp_rate_limited and Retry-After', async () => {
    let now = Date.UTC(2026, 11, 17, 9, 37, 0);
    const guard = await createGuard(McpThrottleGuard, createRedisSemanticsStorage(() => now));

    for (let i = 0; i < 60; i += 1) {
      const { context } = createMcpContext({
        body: { jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'channels_list', arguments: {} } },
      });
      await expect(guard.canActivate(context)).resolves.toBe(true);
    }

    const blocked = createMcpContext({
      body: { jsonrpc: '2.0', id: 61, method: 'tools/call', params: { name: 'channels_list', arguments: {} } },
    });
    const error = await guard.canActivate(blocked.context).then(
      () => null,
      (err) => err
    );
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(429);
    expect(error.getResponse()).toEqual({
      code: 'mcp_rate_limited',
      message: 'Too many MCP requests; wait a minute.',
    });
    expect(blocked.res.getHeader('retry-after')).toBe('60');
  });

  test('protocol bucket allows 300 messages and rejects 301st with 429 mcp_rate_limited and Retry-After', async () => {
    let now = Date.UTC(2026, 11, 17, 9, 37, 0);
    const guard = await createGuard(McpThrottleGuard, createRedisSemanticsStorage(() => now));

    for (let i = 0; i < 300; i += 1) {
      const body =
        i % 3 === 0
          ? { jsonrpc: '2.0', id: i + 1, method: 'initialize', params: {} }
          : i % 3 === 1
            ? { jsonrpc: '2.0', method: 'notifications/initialized' }
            : { jsonrpc: '2.0', id: i + 1, method: 'tools/list', params: {} };
      await expect(guard.canActivate(createMcpContext({ body }).context)).resolves.toBe(true);
    }

    const blocked = createMcpContext({
      body: { jsonrpc: '2.0', id: 301, method: 'initialize', params: {} },
    });
    const error = await guard.canActivate(blocked.context).then(
      () => null,
      (err) => err
    );
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(429);
    expect(error.getResponse()).toEqual({
      code: 'mcp_rate_limited',
      message: 'Too many MCP requests; wait a minute.',
    });
    expect(blocked.res.getHeader('retry-after')).toBe('60');
  });

  test('quotas are independent in both directions and malformed/batch/unknown stay in tools bucket', async () => {
    let now = Date.UTC(2026, 11, 17, 9, 37, 0);
    const guard = await createGuard(McpThrottleGuard, createRedisSemanticsStorage(() => now));

    // Grant 1: exhaust protocol (301 hits), then verify full 60 tools quota remains intact.
    for (let i = 0; i < 300; i += 1) {
      await expect(
        guard.canActivate(
          createMcpContext({
            grantId: 'grant-proto-full',
            body: { jsonrpc: '2.0', id: i, method: 'tools/list', params: {} },
          }).context
        )
      ).resolves.toBe(true);
    }
    await expect(
      guard.canActivate(
        createMcpContext({
          grantId: 'grant-proto-full',
          body: { jsonrpc: '2.0', id: 999, method: 'initialize', params: {} },
        }).context
      )
    ).rejects.toMatchObject({ status: 429 });

    for (let i = 0; i < 60; i += 1) {
      await expect(
        guard.canActivate(
          createMcpContext({
            grantId: 'grant-proto-full',
            body: { jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'channels_list' } },
          }).context
        )
      ).resolves.toBe(true);
    }
    await expect(
      guard.canActivate(
        createMcpContext({
          grantId: 'grant-proto-full',
          body: { jsonrpc: '2.0', id: 61, method: 'tools/call', params: { name: 'channels_list' } },
        }).context
      )
    ).rejects.toMatchObject({ status: 429 });

    // Grant 2: exhaust tools (61 hits), verify batch/unknown/empty are blocked too, while all 300 protocol messages pass.
    for (let i = 0; i < 60; i += 1) {
      await expect(
        guard.canActivate(
          createMcpContext({
            grantId: 'grant-tools-full',
            body: { jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'channels_list' } },
          }).context
        )
      ).resolves.toBe(true);
    }
    for (const blockedBody of [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'channels_list' } },
      { jsonrpc: '2.0', id: 2, method: 'unknown/method' },
      [
        { jsonrpc: '2.0', id: 3, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'channels_list' } },
      ],
      {},
      null,
    ]) {
      await expect(
        guard.canActivate(
          createMcpContext({ grantId: 'grant-tools-full', body: blockedBody }).context
        )
      ).rejects.toMatchObject({ status: 429 });
    }

    for (let i = 0; i < 300; i += 1) {
      await expect(
        guard.canActivate(
          createMcpContext({
            grantId: 'grant-tools-full',
            body: { jsonrpc: '2.0', id: i, method: 'initialize', params: {} },
          }).context
        )
      ).resolves.toBe(true);
    }
    await expect(
      guard.canActivate(
        createMcpContext({
          grantId: 'grant-tools-full',
          body: { jsonrpc: '2.0', id: 301, method: 'tools/list', params: {} },
        }).context
      )
    ).rejects.toMatchObject({ status: 429 });
  });

  test('controlled clock: Retry-After counts down remaining block seconds and both buckets recover after 60s', async () => {
    let now = Date.UTC(2026, 11, 17, 9, 37, 0);
    const guard = await createGuard(McpThrottleGuard, createRedisSemanticsStorage(() => now));

    // Exhaust tools on grant-1 and protocol on grant-2.
    for (let i = 0; i < 60; i += 1) {
      await guard.canActivate(
        createMcpContext({
          grantId: 'grant-1',
          body: { jsonrpc: '2.0', id: i, method: 'tools/call' },
        }).context
      );
    }
    const toolBlockedAt0 = createMcpContext({
      grantId: 'grant-1',
      body: { jsonrpc: '2.0', id: 61, method: 'tools/call' },
    });
    await expect(guard.canActivate(toolBlockedAt0.context)).rejects.toMatchObject({ status: 429 });
    expect(toolBlockedAt0.res.getHeader('retry-after')).toBe('60');

    for (let i = 0; i < 300; i += 1) {
      await guard.canActivate(
        createMcpContext({
          grantId: 'grant-2',
          body: { jsonrpc: '2.0', id: i, method: 'initialize' },
        }).context
      );
    }
    const protoBlockedAt0 = createMcpContext({
      grantId: 'grant-2',
      body: { jsonrpc: '2.0', id: 301, method: 'initialize' },
    });
    await expect(guard.canActivate(protoBlockedAt0.context)).rejects.toMatchObject({ status: 429 });
    expect(protoBlockedAt0.res.getHeader('retry-after')).toBe('60');

    // Advance 25 seconds: remaining block should be 35s.
    now += 25_000;
    const toolBlockedAt25 = createMcpContext({
      grantId: 'grant-1',
      body: { jsonrpc: '2.0', id: 62, method: 'tools/call' },
    });
    await expect(guard.canActivate(toolBlockedAt25.context)).rejects.toMatchObject({ status: 429 });
    expect(toolBlockedAt25.res.getHeader('retry-after')).toBe('35');

    const protoBlockedAt25 = createMcpContext({
      grantId: 'grant-2',
      body: { jsonrpc: '2.0', id: 302, method: 'tools/list' },
    });
    await expect(guard.canActivate(protoBlockedAt25.context)).rejects.toMatchObject({ status: 429 });
    expect(protoBlockedAt25.res.getHeader('retry-after')).toBe('35');

    // Advance 20 more seconds (45s total): remaining block should be 15s.
    now += 20_000;
    const toolBlockedAt45 = createMcpContext({
      grantId: 'grant-1',
      body: { jsonrpc: '2.0', id: 63, method: 'tools/call' },
    });
    await expect(guard.canActivate(toolBlockedAt45.context)).rejects.toMatchObject({ status: 429 });
    expect(toolBlockedAt45.res.getHeader('retry-after')).toBe('15');

    // Advance 16 more seconds (61s total): both windows have expired and recover cleanly.
    now += 16_000;
    await expect(
      guard.canActivate(
        createMcpContext({
          grantId: 'grant-1',
          body: { jsonrpc: '2.0', id: 64, method: 'tools/call' },
        }).context
      )
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(
        createMcpContext({
          grantId: 'grant-2',
          body: { jsonrpc: '2.0', id: 303, method: 'initialize' },
        }).context
      )
    ).resolves.toBe(true);
  });

  test('in-memory ThrottlerStorageService under fake timers recovers after window expiry', async () => {
    jest.useFakeTimers({ now: Date.UTC(2026, 11, 17, 9, 37, 0) });
    const storage = new ThrottlerStorageService();
    storagesToShutdown.push(storage);
    const guard = await createGuard(McpThrottleGuard, storage);

    for (let i = 0; i < 60; i += 1) {
      await expect(
        guard.canActivate(
          createMcpContext({ body: { jsonrpc: '2.0', id: i, method: 'tools/call' } }).context
        )
      ).resolves.toBe(true);
    }
    await expect(
      guard.canActivate(
        createMcpContext({ body: { jsonrpc: '2.0', id: 61, method: 'tools/call' } }).context
      )
    ).rejects.toMatchObject({ status: 429 });

    jest.advanceTimersByTime(61_000);
    await expect(
      guard.canActivate(
        createMcpContext({ body: { jsonrpc: '2.0', id: 62, method: 'tools/call' } }).context
      )
    ).resolves.toBe(true);
  });

  test('concurrent bursts obey exact ceilings and isolate second grant, user and workspace', async () => {
    let now = Date.UTC(2026, 11, 17, 9, 37, 0);
    const guard = await createGuard(McpThrottleGuard, createRedisSemanticsStorage(() => now));

    const toolBurst = await Promise.all(
      Array.from({ length: 65 }, (_, i) =>
        guard
          .canActivate(
            createMcpContext({
              grantId: 'grant-1',
              body: { jsonrpc: '2.0', id: i, method: 'tools/call' },
            }).context
          )
          .then(
            () => 200,
            (err) => err.getStatus()
          )
      )
    );
    expect(toolBurst.filter((s) => s === 200)).toHaveLength(60);
    expect(toolBurst.filter((s) => s === 429)).toHaveLength(5);

    const protoBurst = await Promise.all(
      Array.from({ length: 305 }, (_, i) =>
        guard
          .canActivate(
            createMcpContext({
              grantId: 'grant-1',
              body: { jsonrpc: '2.0', id: i, method: 'initialize' },
            }).context
          )
          .then(
            () => 200,
            (err) => err.getStatus()
          )
      )
    );
    expect(protoBurst.filter((s) => s === 200)).toHaveLength(300);
    expect(protoBurst.filter((s) => s === 429)).toHaveLength(5);

    // Second grant, second user, and second workspace remain unblocked in both buckets.
    for (const override of [
      { grantId: 'grant-2' },
      { userId: 'user-2' },
      { orgId: 'org-2' },
    ]) {
      await expect(
        guard.canActivate(
          createMcpContext({
            ...override,
            body: { jsonrpc: '2.0', id: 1, method: 'tools/call' },
          }).context
        )
      ).resolves.toBe(true);
      await expect(
        guard.canActivate(
          createMcpContext({
            ...override,
            body: { jsonrpc: '2.0', id: 2, method: 'initialize' },
          }).context
        )
      ).resolves.toBe(true);
    }
  });

  test('unauthenticated requests keep 60/60s per-address limit even for initialize, and OAuth doors keep existing ceilings', async () => {
    let now = Date.UTC(2026, 11, 17, 9, 37, 0);
    const storage = createRedisSemanticsStorage(() => now);
    const mcpGuard = await createGuard(McpThrottleGuard, storage);

    for (let i = 0; i < 60; i += 1) {
      await expect(
        mcpGuard.canActivate(
          createMcpContext({
            authenticated: false,
            refused: true,
            body: { jsonrpc: '2.0', id: i, method: 'initialize', params: {} },
          }).context
        )
      ).resolves.toBe(true);
    }
    await expect(
      mcpGuard.canActivate(
        createMcpContext({
          authenticated: false,
          refused: true,
          body: { jsonrpc: '2.0', id: 61, method: 'initialize', params: {} },
        }).context
      )
    ).rejects.toMatchObject({ status: 429 });
    // Different client address is isolated.
    await expect(
      mcpGuard.canActivate(
        createMcpContext({
          authenticated: false,
          refused: true,
          ip: '198.51.100.99',
          body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        }).context
      )
    ).resolves.toBe(true);

    const regGuard = await createGuard(McpRegistrationThrottleGuard, storage);
    for (let i = 0; i < 10; i += 1) {
      await expect(
        regGuard.canActivate(
          createOAuthContext({
            controllerClass: oauthControllerClass,
            handler: oauthRegisterHandler,
            url: '/oauth/mcp/register',
          })
        )
      ).resolves.toBe(true);
    }
    await expect(
      regGuard.canActivate(
        createOAuthContext({
          controllerClass: oauthControllerClass,
          handler: oauthRegisterHandler,
          url: '/oauth/mcp/register',
        })
      )
    ).rejects.toMatchObject({ status: 429 });

    const tokenGuard = await createGuard(McpTokenThrottleGuard, storage);
    for (let i = 0; i < 120; i += 1) {
      await expect(
        tokenGuard.canActivate(
          createOAuthContext({
            controllerClass: oauthControllerClass,
            handler: oauthTokenHandler,
            url: '/oauth/mcp/token',
          })
        )
      ).resolves.toBe(true);
    }
    await expect(
      tokenGuard.canActivate(
        createOAuthContext({
          controllerClass: oauthControllerClass,
          handler: oauthTokenHandler,
          url: '/oauth/mcp/token',
        })
      )
    ).rejects.toMatchObject({ status: 429 });

    const consentGuard = await createGuard(McpConsentThrottleGuard, storage);
    for (let i = 0; i < 20; i += 1) {
      await expect(
        consentGuard.canActivate(
          createOAuthContext({
            controllerClass: oauthConsentControllerClass,
            handler: oauthConsentHandler,
            url: '/oauth/mcp/authorize',
            orgId: 'org-1',
            userId: 'user-1',
          })
        )
      ).resolves.toBe(true);
    }
    await expect(
      consentGuard.canActivate(
        createOAuthContext({
          controllerClass: oauthConsentControllerClass,
          handler: oauthConsentHandler,
          url: '/oauth/mcp/authorize',
          orgId: 'org-1',
          userId: 'user-1',
        })
      )
    ).rejects.toMatchObject({ status: 429 });
  });

  test('diagnostics log only category, outcome, retryAfterSec and organization — never tokens, headers, args, post text or client methods', async () => {
    let now = Date.UTC(2026, 11, 17, 9, 37, 0);
    const guard = await createGuard(McpThrottleGuard, createRedisSemanticsStorage(() => now));

    const sensitivePayload = {
      jsonrpc: '2.0',
      id: 99,
      method: 'custom/secret_method_marker',
      params: {
        name: 'telegram_publish_ready',
        arguments: {
          html: '<p>Confidential post body XYZ_POST_MARKER</p>',
          secretKey: 'sk-proj-SECRET_ARG_MARKER',
        },
      },
    };
    const sensitiveHeaders = {
      authorization: 'Bearer mcpa_SECRET_BEARER_TOKEN_VALUE',
    };

    for (let i = 0; i < 60; i += 1) {
      await guard.canActivate(
        createMcpContext({ body: sensitivePayload, headers: sensitiveHeaders }).context
      );
    }
    await expect(
      guard.canActivate(
        createMcpContext({ body: sensitivePayload, headers: sensitiveHeaders }).context
      )
    ).rejects.toMatchObject({ status: 429 });

    now += 15_000;
    await expect(
      guard.canActivate(
        createMcpContext({ body: sensitivePayload, headers: sensitiveHeaders }).context
      )
    ).rejects.toMatchObject({ status: 429 });

    expect(warnSpy).toHaveBeenCalledTimes(2);
    const loggedMessage = warnSpy.mock.calls[1][0];
    expect(loggedMessage).toContain('category=tools');
    expect(loggedMessage).toContain('result=rate_limited');
    expect(loggedMessage).toContain('retryAfterSec=45');
    expect(loggedMessage).toContain('organization=org-1');
    expect(loggedMessage).not.toContain('mcpa_SECRET_BEARER_TOKEN_VALUE');
    expect(loggedMessage).not.toContain('Bearer');
    expect(loggedMessage).not.toContain('sk-proj-SECRET_ARG_MARKER');
    expect(loggedMessage).not.toContain('XYZ_POST_MARKER');
    expect(loggedMessage).not.toContain('secret_method_marker');
  });
});
