/**
 * Provider-level OAuth refresh capabilities.
 *
 * Kept free of NestJS / Prisma dependencies so orchestrator activities,
 * MCP capabilities, and pure unit tests can share the same classification.
 */

/**
 * Providers that issue a separate, long-lived OAuth refresh token alongside a
 * short-lived access token. Their `refreshToken()` performs a real exchange
 * and an expired `tokenExpiration` is routinely recoverable without user input.
 */
export const SEPARATE_REFRESH_TOKEN_PROVIDERS: ReadonlySet<string> = new Set([
  'youtube',
  'tiktok',
  'vk',
  'linkedin',
  'linkedin-page',
  'pinterest',
  'reddit',
  'discord',
  'kick',
  'twitch',
  'tumblr',
  'whop',
  'gmb',
]);

/**
 * Meta long-lived token providers (`refreshCron = true`) whose `refreshToken`
 * column stores the access token itself and supports proactive renewal before
 * hard expiry.
 */
export const SELF_REFRESHING_TOKEN_PROVIDERS: ReadonlySet<string> = new Set([
  'instagram-standalone',
  'threads',
]);

/**
 * Union of all providers whose `refreshToken()` performs a real token renewal.
 * Providers outside this set (e.g. `facebook`, `instagram` via FB Page, `x`,
 * `telegram`, `dribbble`, API-key/app-password providers) either use long-lived
 * non-expiring grants or have stub `refreshToken()` methods returning empty
 * credentials, and must NEVER be auto-refreshed.
 */
export const REFRESHABLE_OAUTH_PROVIDERS: ReadonlySet<string> = new Set([
  ...SEPARATE_REFRESH_TOKEN_PROVIDERS,
  ...SELF_REFRESHING_TOKEN_PROVIDERS,
]);

export const PRE_PUBLISH_REFRESH_BUFFER_MS = 5 * 60 * 1000;

export function isRefreshableOAuthProvider(
  providerIdentifier: string | null | undefined
): boolean {
  return (
    typeof providerIdentifier === 'string' &&
    REFRESHABLE_OAUTH_PROVIDERS.has(providerIdentifier)
  );
}

export function hasSeparateRefreshToken(
  providerIdentifier: string | null | undefined
): boolean {
  return (
    typeof providerIdentifier === 'string' &&
    SEPARATE_REFRESH_TOKEN_PROVIDERS.has(providerIdentifier)
  );
}

export function needsPrePublishTokenRefresh(
  integration: {
    providerIdentifier?: string | null;
    refreshToken?: string | null;
    tokenExpiration?: Date | string | null;
    refreshNeeded?: boolean | null;
    disabled?: boolean | null;
  },
  nowMs = Date.now(),
  bufferMs = PRE_PUBLISH_REFRESH_BUFFER_MS
): boolean {
  if (
    integration.refreshNeeded ||
    integration.disabled ||
    !integration.refreshToken ||
    !isRefreshableOAuthProvider(integration.providerIdentifier) ||
    !integration.tokenExpiration
  ) {
    return false;
  }

  const expMs =
    integration.tokenExpiration instanceof Date
      ? integration.tokenExpiration.getTime()
      : Date.parse(String(integration.tokenExpiration));

  if (!Number.isFinite(expMs)) {
    return false;
  }

  return expMs <= nowMs + bufferMs;
}
