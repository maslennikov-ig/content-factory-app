/**
 * Telegram knows one address to send a person back to, `/auth?provider=TELEGRAM`,
 * because BotFather holds one Allowed URL and a second one is a setting nobody
 * can see is missing until somebody tries to use it. Connecting Telegram to an
 * existing account starts in Settings, so its callback now lands on the sign-in
 * page and has to be walked the rest of the way home.
 *
 * The tab that started the connection left a note in `sessionStorage`; this is
 * what reads it. Settings still owns writing that note and spending it.
 */
export const IDENTITY_LINK_INTENT_KEY = 'content-factory:identity-link-intent';

/** Fixed, never taken from the stored note: a callback cannot choose a target. */
export const IDENTITY_LINK_RETURN_PATH = '/settings';

type StoredIntent = {
  provider?: string;
  state?: string;
  expiresAt?: number;
};

/**
 * Where a Telegram callback with a usable tab note can continue. A missing
 * target does not imply login: the caller must first read the server purpose.
 */
export function identityLinkReturnUrl({
  search,
  rawIntent,
  now = Date.now(),
}: {
  search: string;
  rawIntent: string | null;
  now?: number;
}): string | null {
  const query = new URLSearchParams(search);
  const code = query.get('code');
  const state = query.get('state');
  if (!code || !state || !rawIntent) return null;

  let intent: StoredIntent;
  try {
    intent = JSON.parse(rawIntent) as StoredIntent;
  } catch {
    return null;
  }

  // Telegram and Google share their sign-in callback URI with Settings
  // account-linking because only one redirect URI is registered upstream.
  const callbackProvider = (query.get('provider') || 'TELEGRAM').toUpperCase();
  if (callbackProvider !== 'TELEGRAM' && callbackProvider !== 'GOOGLE') {
    return null;
  }
  if (!intent || intent.provider !== callbackProvider) return null;
  if (typeof intent.expiresAt !== 'number' || intent.expiresAt <= now) {
    return null;
  }
  // A note from a different attempt must not carry this callback anywhere.
  if (intent.state !== state) return null;

  return `${IDENTITY_LINK_RETURN_PATH}?${new URLSearchParams({
    code,
    state,
  }).toString()}`;
}
