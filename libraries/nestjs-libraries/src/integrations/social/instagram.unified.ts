import { createHash, randomBytes } from 'node:crypto';
import type {
  AccountLogin,
  AuthTokenDetails,
} from './social.integrations.interface';

// Meta's Unified Login uses a business integration system user. /me is not
// the channel. The post, comments and insights adapters use the normal
// Instagram Graph identifier and the selected IG professional account ID.
const graph = 'https://graph.facebook.com/v27.0';
const callback = '/integrations/social/instagram-standalone';
const loopback = (url: URL) =>
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
const numericId = (id: unknown): id is string =>
  typeof id === 'string' && /^\d{1,32}$/.test(id);

export function unifiedRequested() {
  return Boolean(process.env.INSTAGRAM_UNIFIED_CONFIG_ID?.trim());
}

function configuration() {
  const app = process.env.INSTAGRAM_UNIFIED_APP_ID?.trim();
  const secret = process.env.INSTAGRAM_UNIFIED_APP_SECRET?.trim();
  const config = process.env.INSTAGRAM_UNIFIED_CONFIG_ID?.trim();
  if (!numericId(app) || !numericId(config) || !secret) return null;
  try {
    const frontend = new URL(process.env.FRONTEND_URL!);
    const redirect = new URL(
      process.env.INSTAGRAM_UNIFIED_REDIRECT_URI || frontend.origin + callback
    );
    const tunnel = process.env.INSTAGRAM_UNIFIED_LOCAL_TUNNEL_HOST;
    const pinnedTunnel =
      frontend.origin === 'http://127.0.0.1:4457' &&
      !!tunnel &&
      /^[a-z0-9-]+\.trycloudflare\.com$/.test(tunnel) &&
      redirect.host === tunnel;
    const local =
      process.env.NODE_ENV === 'development' &&
      loopback(frontend) &&
      (loopback(redirect) || pinnedTunnel);
    if (
      redirect.protocol !== 'https:' ||
      redirect.href !== redirect.origin + callback ||
      (!local && (loopback(redirect) || redirect.origin !== frontend.origin))
    )
      return null;
    const digest = createHash('sha256')
      .update([app, config, redirect.href].join('|'))
      .digest('hex');
    return {
      app,
      secret,
      config,
      redirect: redirect.href,
      verifier: 'account:instagram:' + digest,
    };
  } catch {
    return null;
  }
}

type Profile = { id: string; username: string };
type Pending = {
  token: string;
  expiresAt: number | null;
  clientBusinessId: string;
  verifier: string;
  profiles: Profile[];
};

async function request(path: string, options: RequestInit) {
  try {
    const response = await fetch(graph + path, {
      ...options,
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    if (response.ok) {
      const result = await response.json();
      if (result && !result.error) return result;
    }
  } catch {
    // Network and provider messages can include grant material.
  }
  throw new Error(
    'Meta could not verify this Instagram connection. Please reconnect.'
  );
}

async function assignedAccounts(headers: Record<string, string>) {
  const accounts = new Map<string, Profile>();
  const cursors = new Set<string>();
  const params = new URLSearchParams({ fields: 'id,username', limit: '100' });
  for (;;) {
    const page = await request('/me/assigned_instagram_accounts?' + params, {
      headers,
    });
    if (!Array.isArray(page.data))
      throw new Error('Invalid Instagram account list.');
    for (const row of page.data) {
      if (
        numericId(row?.id) &&
        typeof row.username === 'string' &&
        row.username.trim()
      ) {
        accounts.set(row.id, { id: row.id, username: row.username });
      }
    }
    if (!page.paging?.next) break;
    // Never follow a provider-supplied URL with a bearer header.
    const cursor = page.paging?.cursors?.after;
    if (
      typeof cursor !== 'string' ||
      !cursor ||
      cursors.has(cursor) ||
      cursors.size >= 49
    ) {
      throw new Error('Could not load all assigned Instagram accounts.');
    }
    cursors.add(cursor);
    params.set('after', cursor);
  }
  if (!accounts.size)
    throw new Error(
      'No professional Instagram account was shared. Check the business portfolio and permissions.'
    );
  return [...accounts.values()];
}

function select(pending: Pending, id: string): AuthTokenDetails {
  const settings = configuration();
  const profile = pending.profiles.find((row) => row.id === id);
  if (!settings || settings.verifier !== pending.verifier || !profile) {
    throw new Error(
      'The selected Instagram account was not shared. Please reconnect.'
    );
  }
  const expiresIn =
    pending.expiresAt === null
      ? 0
      : Math.floor((pending.expiresAt - Date.now()) / 1000);
  if (pending.expiresAt !== null && expiresIn < 1)
    throw new Error('Instagram access expired. Please reconnect.');
  return {
    id: profile.id,
    name: profile.username,
    username: profile.username,
    accessToken: pending.token,
    expiresIn,
    connectionContext: {
      configId: settings.config,
      clientBusinessId: pending.clientBusinessId,
      appId: settings.app,
      login: 'unified',
    },
  };
}

export const instagramUnifiedLogin = {
  browserMethods: ['audioSearch', 'music'],
  enabled: () => Boolean(configuration()),
  start() {
    const settings = configuration();
    if (!settings)
      throw new Error('Instagram Unified Login is not configured.');
    const state = 'igul_' + randomBytes(32).toString('base64url');
    const params = new URLSearchParams({
      client_id: settings.app,
      config_id: settings.config,
      display: 'popup',
      override_default_response_type: 'true',
      redirect_uri: settings.redirect,
      response_type: 'code',
      state,
      prompt: 'login',
    });
    return {
      url: 'https://www.facebook.com/dialog/oauth?' + params,
      state,
      codeVerifier: settings.verifier,
    };
  },
  async exchange(code: string, verifier: string, refresh?: string) {
    const settings = configuration();
    if (!code || !settings || settings.verifier !== verifier)
      throw new Error('Restart Instagram login.');
    const grant = await request('/oauth/access_token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: settings.app,
        client_secret: settings.secret,
        code,
        redirect_uri: settings.redirect,
      }),
    });
    const token = grant.access_token;
    const seconds = Number(grant.expires_in ?? 0);
    if (
      typeof token !== 'string' ||
      !token.trim() ||
      !Number.isSafeInteger(seconds) ||
      seconds < 0
    ) {
      throw new Error('Meta did not return valid Instagram access.');
    }
    const expiresAt = seconds ? Date.now() + seconds * 1000 : null;
    const headers = { Authorization: 'Bearer ' + token };
    const client = await request('/me?fields=client_business_id', { headers });
    if (!numericId(client.client_business_id))
      throw new Error('Missing Meta business portfolio. Please reconnect.');
    const profiles = await assignedAccounts(headers);
    const pending = {
      token,
      profiles,
      expiresAt,
      verifier,
      clientBusinessId: client.client_business_id,
    };
    if (refresh || profiles.length === 1)
      return select(pending, refresh || profiles[0].id);
    return {
      pending,
      pages: profiles.map(({ id, username }) => ({
        id,
        username,
        name: '@' + username,
        picture: { data: { url: '' } },
      })),
    };
  },
  select,
} satisfies AccountLogin;
