import { ExecutionContext, HttpException, Injectable, Logger } from '@nestjs/common';
import {
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerRequest,
} from '@nestjs/throttler';
import { createTransientClientTracker } from '@contentfactory/nestjs-libraries/throttler/transient-client-tracker';

/**
 * Ceilings on `/mcp` per connection (`content-factory-next-kcxz.26`,
 * premortem X2): bucketed per workspace, person and OAuth grant — the
 * pattern of `AgentChatThrottleGuard`, with the token's grant added so two
 * assistants of one person do not starve each other.
 *
 * Stateless Streamable HTTP sends one POST per JSON-RPC message. Protocol
 * handshake, read-only catalog discovery (`initialize`,
 * `notifications/initialized`, `tools/list`, etc.) and authenticated
 * Streamable HTTP `GET`/`DELETE` probes (answered 405 before touching tools)
 * have zero AI/DB-write cost and run in bursts when many chats open
 * concurrently, so they use a separate finite bucket (`MCP_PROTOCOL_THROTTLE`:
 * 300/min). Tool executions (`tools/call`), resource reads,
 * unknown/malformed/batch payloads and other non-POST requests stay in the
 * strict bucket (`MCP_TOOL_THROTTLE`: 60/min), keeping paid-call loop
 * protection intact without letting protocol bursts starve tools or tool
 * loops block discovery.
 *
 * A refused or unauthenticated request (no or a bad token) stays in its own
 * per-address bucket (`MCP_UNAUTH_THROTTLE`: 60/min, review W5-26 F4).
 */
export const MCP_TOOL_THROTTLE = { limit: 60, ttl: 60_000 } as const;
/** Backwards-compatible alias for the strict execution / fallback MCP bucket. */
export const MCP_THROTTLE = MCP_TOOL_THROTTLE;
/**
 * Finite ceiling for stateless Streamable HTTP lifecycle and read-only
 * catalog discovery per workspace, person and OAuth grant.
 *
 * Sized for concurrent multi-chat startups (e.g. 23–50 sessions × 3–6
 * protocol messages = 69–300 requests/min) with zero AI/DB-write cost,
 * while still stopping runaway reconnect loops.
 */
export const MCP_PROTOCOL_THROTTLE = { limit: 300, ttl: 60_000 } as const;
export const MCP_UNAUTH_THROTTLE = { limit: 60, ttl: 60_000 } as const;

export type McpThrottleCategory = 'protocol' | 'tools' | 'unauth';

const MCP_PROTOCOL_REQUEST_METHODS = new Set<string>([
  'initialize',
  'ping',
  'tools/list',
  'resources/list',
  'resources/templates/list',
  'prompts/list',
]);

const MCP_PROTOCOL_NOTIFICATION_METHODS = new Set<string>([
  'notifications/initialized',
  'notifications/cancelled',
  'notifications/roots/list_changed',
]);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isValidJsonRpcId = (value: unknown): boolean =>
  typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value));

/**
 * Classifies a parsed JSON-RPC body strictly against explicit protocol
 * lifecycle/catalog allowlists. Batches, malformed envelopes, unknown methods,
 * `tools/call`, and `resources/read` / `prompts/get` always return `false` so
 * they stay bounded by `MCP_TOOL_THROTTLE`.
 */
export const isMcpProtocolMessage = (body: unknown): boolean => {
  if (!isPlainObject(body)) return false;
  if (body.jsonrpc !== '2.0') return false;
  if (!Object.prototype.hasOwnProperty.call(body, 'method')) return false;
  const method = body.method;
  if (typeof method !== 'string') return false;
  if (
    Object.prototype.hasOwnProperty.call(body, 'params') &&
    body.params !== undefined &&
    !isPlainObject(body.params)
  ) {
    return false;
  }
  const hasId = Object.prototype.hasOwnProperty.call(body, 'id') && body.id !== undefined;
  if (MCP_PROTOCOL_REQUEST_METHODS.has(method)) {
    return hasId && isValidJsonRpcId(body.id);
  }
  if (MCP_PROTOCOL_NOTIFICATION_METHODS.has(method)) {
    return !hasId;
  }
  return false;
};

export const mcpThrottleCategory = (req: Record<string, any>): McpThrottleCategory => {
  const identity = req.mcpIdentity;
  if (req.mcpRefusal || !identity?.organizationId || !identity?.userId || !req.mcpGrantId) {
    return 'unauth';
  }
  if (req.method === 'GET' || req.method === 'DELETE') {
    return 'protocol';
  }
  if (req.method === 'POST' && isMcpProtocolMessage(req.body)) {
    return 'protocol';
  }
  return 'tools';
};

export const mcpThrottleForCategory = (category: McpThrottleCategory) => {
  if (category === 'protocol') return MCP_PROTOCOL_THROTTLE;
  if (category === 'unauth') return MCP_UNAUTH_THROTTLE;
  return MCP_TOOL_THROTTLE;
};

export const mcpTracker = (req: Record<string, any>): string => {
  const category = mcpThrottleCategory(req);
  if (category === 'unauth') {
    return `mcp:unauth:${createTransientClientTracker(req)}`;
  }
  const identity = req.mcpIdentity;
  return `mcp:${category}:${identity.organizationId}:${identity.userId}:${req.mcpGrantId}`;
};

const resolveRetryAfterSeconds = (detail: ThrottlerLimitDetail): number => {
  if (Number.isFinite(detail?.timeToBlockExpire) && detail.timeToBlockExpire > 0) {
    return Math.max(1, Math.ceil(detail.timeToBlockExpire));
  }
  return Math.max(1, Math.ceil((detail?.ttl ?? MCP_TOOL_THROTTLE.ttl) / 1000));
};

@Injectable()
export class McpThrottleGuard extends ThrottlerGuard {
  private readonly logger = new Logger(McpThrottleGuard.name);

  protected override async getTracker(req: Record<string, any>): Promise<string> {
    return mcpTracker(req);
  }

  protected override async handleRequest(request: ThrottlerRequest): Promise<boolean> {
    const req = request.context.switchToHttp().getRequest<Record<string, any>>();
    const throttle = mcpThrottleForCategory(mcpThrottleCategory(req));
    return super.handleRequest({
      ...request,
      limit: throttle.limit,
      ttl: throttle.ttl,
      blockDuration: throttle.ttl,
    });
  }

  protected override async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail
  ): Promise<void> {
    const http = context.switchToHttp();
    const request = http.getRequest<Record<string, any>>();
    const response = http.getResponse<Record<string, any>>();
    const category = mcpThrottleCategory(request);
    const retryAfterSeconds = resolveRetryAfterSeconds(detail);
    if (typeof response?.header === 'function') {
      response.header('Retry-After', String(retryAfterSeconds));
    } else if (typeof response?.setHeader === 'function') {
      response.setHeader('Retry-After', String(retryAfterSeconds));
    }
    this.logger.warn(
      `MCP throttle rejected category=${category} result=rate_limited retryAfterSec=${retryAfterSeconds} organization=${request?.mcpIdentity?.organizationId ?? 'unknown'}`
    );
    throw new HttpException(
      { code: 'mcp_rate_limited', message: 'Too many MCP requests; wait a minute.' },
      429
    );
  }
}

/**
 * The unauthenticated OAuth doors of MCP, per client address (review W5-26
 * F3). Registration is anonymous and writes a row: ten an hour is more than
 * any assistant needs (it registers once). Tokens are exchanged and refreshed
 * by Claude and ChatGPT from shared egress addresses, so their ceiling is
 * wider: 120 a minute.
 */
export const MCP_REGISTRATION_THROTTLE = { limit: 10, ttl: 3_600_000 } as const;
export const MCP_TOKEN_THROTTLE = { limit: 120, ttl: 60_000 } as const;

/**
 * The transient tracker is an address hash that changes every minute; stamped
 * with the start of the window instead of now, it stays one key for the
 * window, so a one-hour ceiling counts the whole hour.
 */
const perAddress = (prefix: string, req: Record<string, any>, windowMs = 60_000) =>
  `${prefix}:${createTransientClientTracker(req, Math.floor(Date.now() / windowMs) * windowMs)}`;

@Injectable()
export class McpRegistrationThrottleGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, any>): Promise<string> {
    return perAddress('mcp-register', req, MCP_REGISTRATION_THROTTLE.ttl);
  }

  protected override async handleRequest(request: ThrottlerRequest): Promise<boolean> {
    return super.handleRequest({
      ...request,
      limit: MCP_REGISTRATION_THROTTLE.limit,
      ttl: MCP_REGISTRATION_THROTTLE.ttl,
      blockDuration: MCP_REGISTRATION_THROTTLE.ttl,
    });
  }
}

@Injectable()
export class McpTokenThrottleGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, any>): Promise<string> {
    return perAddress('mcp-token', req);
  }

  protected override async handleRequest(request: ThrottlerRequest): Promise<boolean> {
    return super.handleRequest({
      ...request,
      limit: MCP_TOKEN_THROTTLE.limit,
      ttl: MCP_TOKEN_THROTTLE.ttl,
      blockDuration: MCP_TOKEN_THROTTLE.ttl,
    });
  }
}

/**
 * The consent decision writes a grant row (review W5-26 recheck): twenty a
 * minute per person in a workspace — a person clicks Allow once per
 * connection.
 */
export const MCP_CONSENT_THROTTLE = { limit: 20, ttl: 60_000 } as const;

@Injectable()
export class McpConsentThrottleGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, any>): Promise<string> {
    return req.org?.id && req.user?.id
      ? `mcp-consent:${req.org.id}:${req.user.id}`
      : perAddress('mcp-consent', req);
  }

  protected override async handleRequest(request: ThrottlerRequest): Promise<boolean> {
    return super.handleRequest({
      ...request,
      limit: MCP_CONSENT_THROTTLE.limit,
      ttl: MCP_CONSENT_THROTTLE.ttl,
      blockDuration: MCP_CONSENT_THROTTLE.ttl,
    });
  }
}
