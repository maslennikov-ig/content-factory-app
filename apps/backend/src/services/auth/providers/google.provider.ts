import {
  AuthProvider,
  AuthProviderAbstract,
} from '@contentfactory/backend/services/auth/providers.interface';
import type { AuthCallbackContext } from '@contentfactory/backend/services/auth/providers.interface';
import {
  consumeOAuthState,
  inspectOAuthStatePurpose,
  issueOAuthState,
  type OAuthStatePurpose,
} from '@contentfactory/backend/services/auth/providers/oauth.state';
import { loadGoogleApis } from '@contentfactory/nestjs-libraries/integrations/social/google.sdk';

const defaultRedirect = () =>
  `${process.env.FRONTEND_URL}/integrations/social/youtube`;

const settingsRedirect = () =>
  new URL('/settings', process.env.FRONTEND_URL).toString();

/**
 * Google login shares the YouTube OAuth client, whose only registered redirect
 * URI in Google Cloud Console is `${FRONTEND_URL}/integrations/social/youtube`.
 * Settings account-linking asks for `${FRONTEND_URL}/settings` to express its
 * intent, while Google itself always receives `defaultRedirect()` and the
 * stored state binds which flow (`login` vs `link`) may spend the returned code.
 */
const purposeOf = (requested?: string): OAuthStatePurpose => {
  if (!requested || requested === defaultRedirect()) return 'login';
  if (
    requested === settingsRedirect() &&
    new URL(requested).origin === new URL(defaultRedirect()).origin
  ) {
    return 'link';
  }

  throw new Error('Invalid GOOGLE OAuth redirect URI');
};

// The SDK comes back alongside the client because `getUser` needs both, and
// asking for it twice reads as two loads even though it is one memoized promise.
const makeClient = async (redirectUri: string) => {
  const { google } = await loadGoogleApis();
  return {
    google,
    client: new google.auth.OAuth2({
      clientId: process.env.YOUTUBE_CLIENT_ID,
      clientSecret: process.env.YOUTUBE_CLIENT_SECRET,
      redirectUri,
    }),
  };
};

@AuthProvider({ provider: 'GOOGLE' })
export class GoogleProvider extends AuthProviderAbstract {
  async generateLink(query?: { redirect_uri?: string }) {
    const purpose = purposeOf(query?.redirect_uri);
    const redirectUri = defaultRedirect();
    const state = await issueOAuthState('GOOGLE', redirectUri, purpose);
    const { client } = await makeClient(redirectUri);
    return client.generateAuthUrl({
      access_type: 'online',
      prompt: 'consent',
      state,
      redirect_uri: redirectUri,
      scope: [
        'https://www.googleapis.com/auth/userinfo.profile',
        'https://www.googleapis.com/auth/userinfo.email',
      ],
    });
  }

  async getStatePurpose(
    callback?: AuthCallbackContext
  ): Promise<OAuthStatePurpose> {
    return inspectOAuthStatePurpose('GOOGLE', callback);
  }

  async getToken(
    code: string,
    redirectUri?: string,
    callback?: AuthCallbackContext
  ) {
    const expectedPurpose = purposeOf(redirectUri);
    const storedRedirectUri = await consumeOAuthState(
      'GOOGLE',
      expectedPurpose === 'login' ? redirectUri : undefined,
      callback,
      expectedPurpose
    );
    const { client } = await makeClient(storedRedirectUri);
    const { tokens } = await client.getToken(code);
    return tokens.access_token!;
  }

  async getUser(providerToken: string) {
    const { google, client } = await makeClient(defaultRedirect());
    client.setCredentials({ access_token: providerToken });
    const { data } = await google
      .oauth2({ version: 'v2', auth: client })
      .userinfo.get();

    return {
      id: data.id!,
      email: data.email!,
    };
  }
}
