import type { AuthCallbackContext } from '@contentfactory/backend/services/auth/providers.interface';
import { ioRedis } from '@contentfactory/nestjs-libraries/redis/redis.service';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const STATE_TTL_SECONDS = 300;
export type OAuthStatePurpose = 'login' | 'link';

function stateKey(provider: string, state: string) {
  return `auth:${provider.toLowerCase()}:state:${state}`;
}

function sameSecret(left: string, right: string) {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function issueOAuthState(
  provider: string,
  redirectUri: string,
  purpose?: OAuthStatePurpose
) {
  const state = randomBytes(32).toString('base64url');
  await ioRedis.set(
    stateKey(provider, state),
    JSON.stringify(purpose ? { redirectUri, purpose } : { redirectUri }),
    'EX',
    STATE_TTL_SECONDS
  );
  return state;
}

function parseStoredOAuthState(provider: string, stored: string | null) {
  if (!stored) throw new Error(`Invalid or expired ${provider} OAuth state`);

  let parsed: { redirectUri?: unknown; purpose?: unknown };
  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new Error(`Invalid or expired ${provider} OAuth state`);
  }

  const redirectUri = parsed?.redirectUri;
  if (typeof redirectUri !== 'string' || !redirectUri) {
    throw new Error(`Invalid or expired ${provider} OAuth state`);
  }

  if (
    parsed?.purpose !== undefined &&
    parsed.purpose !== 'login' &&
    parsed.purpose !== 'link'
  ) {
    throw new Error(`Invalid or expired ${provider} OAuth state`);
  }

  const purpose: OAuthStatePurpose =
    parsed?.purpose === 'link' ? 'link' : 'login';
  return { redirectUri, purpose };
}

export async function inspectOAuthStatePurpose(
  provider: string,
  callback?: AuthCallbackContext
): Promise<OAuthStatePurpose> {
  const state = callback?.state;
  const browserState = callback?.browserState;
  if (!state) throw new Error(`Invalid or expired ${provider} OAuth state`);
  if (!browserState || !sameSecret(browserState, state)) {
    throw new Error(`${provider} OAuth state does not belong to this browser`);
  }

  const stored = await ioRedis.get(stateKey(provider, state));
  return parseStoredOAuthState(provider, stored).purpose;
}

export async function consumeOAuthState(
  provider: string,
  requestedRedirectUri: string | undefined,
  callback?: AuthCallbackContext,
  expectedPurpose?: OAuthStatePurpose
) {
  const state = callback?.state;
  const browserState = callback?.browserState;
  if (!state) throw new Error(`Invalid or expired ${provider} OAuth state`);
  if (!browserState || !sameSecret(browserState, state)) {
    throw new Error(`${provider} OAuth state does not belong to this browser`);
  }

  const stored = await ioRedis.getdel(stateKey(provider, state));
  const { redirectUri, purpose } = parseStoredOAuthState(provider, stored);
  if (expectedPurpose && purpose !== expectedPurpose) {
    throw new Error(
      `${provider} OAuth state was issued for a different purpose`
    );
  }
  if (requestedRedirectUri && requestedRedirectUri !== redirectUri) {
    throw new Error(`Invalid ${provider} OAuth redirect URI`);
  }
  return redirectUri;
}
