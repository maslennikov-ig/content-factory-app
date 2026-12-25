import {
  Body,
  Controller,
  Get,
  HttpException,
  Inject,
  Logger,
  Optional,
  Param,
  Post,
  UseFilters,
} from '@nestjs/common';
import { ResultsSyncService } from '@contentfactory/nestjs-libraries/analytics-results/results-sync.service';
import { ioRedis } from '@contentfactory/nestjs-libraries/redis/redis.service';
import { ConnectIntegrationDto } from '@contentfactory/nestjs-libraries/dtos/integrations/connect.integration.dto';
import { IntegrationManager } from '@contentfactory/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { CheckPolicies } from '@contentfactory/backend/services/auth/permissions/permissions.ability';
import { ApiTags } from '@nestjs/swagger';
import { NotEnoughScopesFilter } from '@contentfactory/nestjs-libraries/integrations/integration.missing.scopes';
import { AuthService } from '@contentfactory/helpers/auth/auth.service';
import { AuthTokenDetails } from '@contentfactory/nestjs-libraries/integrations/social/social.integrations.interface';
import { NotEnoughScopes } from '@contentfactory/nestjs-libraries/integrations/social.abstract';
import {
  AuthorizationActions,
  Sections,
} from '@contentfactory/backend/services/auth/permissions/permission.exception.class';
import { RefreshIntegrationService } from '@contentfactory/nestjs-libraries/integrations/refresh.integration.service';
import { OrganizationService } from '@contentfactory/nestjs-libraries/database/prisma/organizations/organization.service';
import { ProductEventsService } from '@contentfactory/nestjs-libraries/database/prisma/product-events/product-events.service';
import { PUBLIC_GROWTH_SERVICE } from '@contentfactory/backend/api/routes/public-growth.token';
import { randomUUID } from 'crypto';

const EXTENSION_GENERATION_KEY = '__cfExtensionConnection';

interface PublicGrowthRecorder {
  recordTrusted(
    name: 'workspace_activated',
    deduplicationKey: string
  ): Promise<{ recorded: boolean }>;
}

@ApiTags('Integrations')
@Controller('/integrations')
export class NoAuthIntegrationsController {
  constructor(
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _organizationService: OrganizationService,
    private _productEventsService: ProductEventsService,
    @Inject(PUBLIC_GROWTH_SERVICE)
    private _publicGrowthService: PublicGrowthRecorder,
    @Optional()
    private _resultsSyncService?: ResultsSyncService
  ) {}

  private readonly _logger = new Logger(NoAuthIntegrationsController.name);

  private encryptedExtensionCookies(code: string, generation: string) {
    try {
      const cookies = JSON.parse(Buffer.from(code, 'base64').toString());
      if (!cookies || typeof cookies !== 'object' || Array.isArray(cookies)) {
        throw new Error('Invalid cookie object');
      }
      return AuthService.fixedEncryption(
        JSON.stringify({
          ...cookies,
          [EXTENSION_GENERATION_KEY]: generation,
        })
      );
    } catch {
      throw new HttpException('Invalid cookie data', 400);
    }
  }

  private async recordChannelAdded(
    state: string,
    organizationId: string,
    integrationId: string
  ) {
    this._resultsSyncService
      ?.triggerInitialChannelBackfill(organizationId, integrationId)
      .catch((): undefined => undefined);
    try {
      // Reading Redis belongs inside the guard too: in `saveProviderPage` this
      // runs after the channel is already saved, so an unreachable Redis would
      // have failed a request whose product work had succeeded.
      const userId = await ioRedis.get(`product-event-user:${state}`);
      if (!userId) return;

      await this._productEventsService.recordTrusted({
        name: 'channel_added',
        properties: {},
        deduplicationKey: `channel_added:${integrationId}`,
        organizationId,
        userId,
      });
      await this._publicGrowthService?.recordTrusted(
        'workspace_activated',
        `workspace_activated:${organizationId}`
      );
      await ioRedis.del(`product-event-user:${state}`);
    } catch (error) {
      this._logger.error(
        `Failed to record channel_added for integration ${integrationId}`,
        error
      );
    }
  }

  @Get('/')
  getIntegrations() {
    return this._integrationManager.getAllIntegrations();
  }

  @Post('/social-connect/:integration')
  @CheckPolicies([AuthorizationActions.Create, Sections.CHANNEL])
  @UseFilters(new NotEnoughScopesFilter())
  async connectSocialMedia(
    @Param('integration') integration: string,
    @Body() body: ConnectIntegrationDto
  ) {
    if (
      !this._integrationManager
        .getAllowedSocialsIntegrations()
        .includes(integration)
    ) {
      throw new Error('Integration not allowed');
    }

    const integrationProvider =
      this._integrationManager.getSocialIntegration(integration);

    const getCodeVerifier = integrationProvider.customFields
      ? 'none'
      : await ioRedis.get(`login:${body.state}`);
    if (!getCodeVerifier) {
      throw new HttpException('Invalid state', 400);
    }

    // Account-first logins resolve the real channel before writing anything.
    // A one-use selection is a continuation of the original workspace grant.
    const flow = integrationProvider.accountLogin;
    const prefix = `account:${integration}:`;
    const selecting = getCodeVerifier.startsWith(prefix + 'pick:');
    const accountLogin = getCodeVerifier.startsWith('account:');
    if ((accountLogin && (!flow || !getCodeVerifier.startsWith(prefix))) ||
        (!accountLogin && integrationProvider.loginVariant)) {
      throw new HttpException('Invalid login provider', 400);
    }
    if (accountLogin && (await ioRedis.del(`login:${body.state}`)) !== 1) {
      throw new HttpException('Expired login. Please reconnect.', 400);
    }
    const selection = selecting
      ? JSON.parse(AuthService.fixedDecryption(getCodeVerifier.slice((prefix + 'pick:').length)))
      : undefined;
    const state: string = selection?.state ?? body.state;
    const organization = await ioRedis.get(`organization:${state}`);
    if (!organization) {
      throw new HttpException('Organization not found', 400);
    }

    // Only the signed-in web flow binds its initiating user to the OAuth state.
    // Previously issued public and enterprise states must fail before exchange.
    const youtubeActor = integration === 'youtube'
      ? await ioRedis.get(`product-event-user:${body.state}`)
      : null;
    if (integration === 'youtube' && !youtubeActor) {
      throw new Error('Integration not allowed');
    }
    const org = await this._organizationService.getOrgById(organization);

    if (!integrationProvider.customFields && !accountLogin) {
      await ioRedis.del(`login:${body.state}`);
    }

    const refresh = await ioRedis.get(`refresh:${state}`);
    const onboarding = await ioRedis.get(`onboarding:${state}`);
    const returnURL = await ioRedis.get(`redirect:${state}`);
    let resolvedAccount: AuthTokenDetails | undefined;
    if (accountLogin && flow) {
      if (selection && selection.organization !== organization) {
        throw new HttpException('Expired login. Please reconnect.', 400);
      }
      const result = await (async () => {
        try {
          return selection
            ? flow.select(selection.pending, body.code)
            : await flow.exchange(body.code, getCodeVerifier, refresh || undefined);
        } catch (error) {
          throw new NotEnoughScopes(
            error instanceof Error ? error.message : 'Account login failed',
            returnURL || undefined
          );
        }
      })();
      if ('pending' in result) {
        const selectionState = randomUUID();
        const encrypted = AuthService.fixedEncryption(
          JSON.stringify({ state, organization, pending: result.pending })
        );
        await ioRedis.set(`login:${selectionState}`, prefix + 'pick:' + encrypted, 'EX', 300);
        return {
          inBetweenSteps: true, pages: result.pages, selectionState,
          onboarding: onboarding === 'true', ...(returnURL ? {returnURL} : {}),
        };
      }
      resolvedAccount = result;
    }
    const betweenSteps = !resolvedAccount && integrationProvider.isBetweenSteps;
    const details = integrationProvider.externalUrl
      ? await ioRedis.get(`external:${body.state}`)
      : undefined;

    if (details) {
      await ioRedis.del(`external:${body.state}`);
    }

    if (refresh) {
      await ioRedis.del(`refresh:${state}`);
    }

    if (onboarding) {
      await ioRedis.del(`onboarding:${state}`);
    }

    if (returnURL) {
      await ioRedis.del(`redirect:${state}`);
    }

    const isGoogle = integration === 'youtube' || integration === 'gmb';
    const startedAt = new Date();
    let googleSubject: string | undefined;
    const {
      error,
      accessToken,
      expiresIn,
      refreshToken,
      id,
      name,
      picture,
      username,
      additionalSettings,
      // eslint-disable-next-line no-async-promise-executor
    } = resolvedAccount ?? await new Promise<AuthTokenDetails>(async (res) => {
      try {
        const auth = await integrationProvider.authenticate(
          {
            code: body.code,
            codeVerifier: getCodeVerifier,
            refresh: body.refresh,
          },
          details ? JSON.parse(details) : undefined
        );

        if (typeof auth === 'string') {
          return res({
            error: auth,
            accessToken: '',
            id: '',
            name: '',
            picture: '',
            username: '',
            additionalSettings: [],
          });
        }

        if (isGoogle && auth.id) googleSubject = String(auth.id);
        if (refresh && integrationProvider.reConnect) {
          console.log('reconnect');
          try {
            const newAuth = await integrationProvider.reConnect(
              auth.id,
              refresh,
              auth.accessToken
            );
            return res({
              ...newAuth,
              refreshToken: auth.refreshToken,
              expiresIn: auth.expiresIn,
            });
          } catch (err: any) {
            return res({
              error: err.message,
              accessToken: '',
              id: '',
              name: '',
              picture: '',
              username: '',
              additionalSettings: [],
            });
          }
        }

        return res(auth);
      } catch (err) {
        if (err instanceof NotEnoughScopes) {
          return res({
            error: err.message,
            accessToken: '',
            id: '',
            name: '',
            picture: '',
            username: '',
            additionalSettings: [],
          });
        }

        return res({
          error: 'Authentication failed',
          accessToken: '',
          id: '',
          name: '',
          picture: '',
          username: '',
          additionalSettings: [],
        });
      }
    });

    if (error) {
      const isYoutubeBrandChannelMismatch =
        integration === 'youtube' &&
        Boolean(refresh) &&
        error === 'Channel not found';
      throw new NotEnoughScopes(
        error,
        returnURL || undefined,
        isYoutubeBrandChannelMismatch ? 'youtube_channel_mismatch' : undefined
      );
    }

    if (!id) {
      throw new NotEnoughScopes('Invalid API key', returnURL || undefined);
    }

    if (refresh && String(id) !== String(refresh)) {
      throw new NotEnoughScopes(
        'Please refresh the channel that needs to be refreshed',
        returnURL || undefined
      );
    }

    let validName = name;
    if (!validName) {
      if (username) {
        validName = username.split('.')[0] ?? username;
      } else {
        validName = `Channel_${String(id).slice(0, 8)}`;
      }
    }

    if (
      process.env.STRIPE_PUBLISHABLE_KEY &&
      org.isTrailing &&
      (await this._integrationService.checkPreviousConnections(
        org.id,
        String(id)
      ))
    ) {
      throw new HttpException(returnURL ? { returnURL } : '', 412);
    }

    const connectionGeneration = integrationProvider.isChromeExtension
      ? randomUUID()
      : undefined;
    const createUpdate =
      await this._integrationService.createOrUpdateIntegration(
        additionalSettings,
        !!integrationProvider.oneTimeToken,
        org.id,
        validName.trim(),
        picture,
        'social',
        String(id),
        integration,
        accessToken,
        refreshToken,
        expiresIn,
        username,
        refresh ? false : betweenSteps,
        isGoogle || resolvedAccount ? refresh ?? undefined : body.refresh,
        +body.timezone,
        resolvedAccount?.connectionContext
          ? AuthService.fixedEncryption(JSON.stringify(resolvedAccount.connectionContext))
          : integrationProvider.isChromeExtension
          ? this.encryptedExtensionCookies(body.code, connectionGeneration!)
          : details
          ? AuthService.fixedEncryption(details)
          : integrationProvider.customFields
          ? AuthService.fixedEncryption(
              Buffer.from(body.code, 'base64').toString()
            )
          : undefined,
        ...(googleSubject ? [{
          subject: googleSubject,
          startedAt,
          actor: youtubeActor || (await ioRedis.get(`product-event-user:${body.state}`)) || undefined,
        }] as const : [])
      );

    if (youtubeActor && betweenSteps && !refresh) {
      await ioRedis.set(`youtube-web-channel:${body.state}`, createUpdate.id, 'EX', 3600);
    }
    if (!betweenSteps && !refresh) {
      await this.recordChannelAdded(state, org.id, createUpdate.id);
    } else if (!betweenSteps && refresh) {
      this._resultsSyncService
        ?.triggerInitialChannelBackfill(org.id, createUpdate.id)
        .catch((): undefined => undefined);
    }

    this._refreshIntegrationService
      .startRefreshWorkflow(org.id, createUpdate.id, integrationProvider)
      .catch((err) => {
        console.log(err);
      });

    // Fetch pages if this is a two-step provider and not a refresh
    let pages: any[] = [];
    if (betweenSteps && !refresh) {
      try {
        // Check which method the provider uses (pages or companies)
        const fetchMethod =
          'pages' in integrationProvider
            ? 'pages'
            : 'companies' in integrationProvider
            ? 'companies'
            : null;

        if (fetchMethod) {
          // @ts-ignore - dynamic method call
          pages = await integrationProvider[fetchMethod](accessToken);
        }
      } catch (err) {
        console.log('Failed to fetch pages:', err);
      }
    }

    const webhookUrl = youtubeActor ? null : await ioRedis.get(`webhookUrl:${state}`);
    if (webhookUrl) {
      try {
        await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            params: AuthService.signJWT({
              apiKey: org.apiKey,
            }),
          }),
        });
      } catch (err) {}

      await ioRedis.del(`webhookUrl:${state}`);
    }

    const extensionToken = integrationProvider.isChromeExtension
      ? AuthService.signJWT({
          purpose: 'extension_refresh',
          integrationId: createUpdate.id,
          organizationId: org.id,
          internalId: String(id),
          provider: integration,
          connectionGeneration,
        })
      : undefined;

    // Never leak stored credentials (signed/encrypted secrets) back to the
    // caller. These columns hold the integration access token, refresh token
    // and encrypted custom instance details and must stay server-side.
    const {
      token: _token,
      refreshToken: _refreshToken,
      customInstanceDetails: _customInstanceDetails,
      ...safeIntegration
    } = createUpdate as any;

    return {
      ...safeIntegration,
      onboarding: onboarding === 'true',
      pages,
      ...(returnURL ? { returnURL } : {}),
      ...(extensionToken ? { extensionToken } : {}),
    };
  }

  @Post('/public/provider/:id/connect')
  async saveProviderPage(@Param('id') id: string, @Body() body: any) {
    if (!body.state) {
      throw new Error('Invalid state');
    }

    const organization = await ioRedis.get(`organization:${body.state}`);
    if (!organization) {
      throw new Error('Organization not found');
    }

    const org = await this._organizationService.getOrgById(organization);

    const webChannel = await ioRedis.get(`youtube-web-channel:${body.state}`);
    const result = await this._integrationService.saveProviderPage(
      org.id,
      id,
      body,
      webChannel === id ? 'web' : 'external'
    );
    if (webChannel === id) await ioRedis.del(`youtube-web-channel:${body.state}`);
    await this.recordChannelAdded(
      body.state,
      org.id,
      (result as { id?: string })?.id || id
    );
    return result;
  }

  @Post('/extension-refresh')
  async extensionRefreshCookies(
    @Body() body: { jwt: string; cookies: string }
  ) {
    let payload: any;
    try {
      payload = AuthService.verifyJWT(body.jwt);
    } catch {
      throw new HttpException('Invalid token', 401);
    }

    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.purpose !== 'extension_refresh' ||
      ![
        'integrationId',
        'organizationId',
        'internalId',
        'provider',
        'connectionGeneration',
      ].every(
        (key) => typeof payload[key] === 'string' && payload[key].length > 0
      )
    ) {
      throw new HttpException('Invalid token', 401);
    }
    const {
      integrationId,
      organizationId,
      internalId,
      provider,
      connectionGeneration,
    } = payload;

    const integration = await this._integrationService.getIntegrationById(
      organizationId,
      integrationId
    );
    if (
      !integration ||
      integration.deletedAt ||
      integration.disabled ||
      integration.internalId !== internalId ||
      integration.providerIdentifier !== provider
    ) {
      throw new HttpException('Invalid token', 401);
    }
    let storedGeneration: unknown;
    try {
      storedGeneration = JSON.parse(
        AuthService.fixedDecryption(integration.customInstanceDetails ?? '')
      )[EXTENSION_GENERATION_KEY];
    } catch {
      throw new HttpException('Invalid token', 401);
    }
    if (storedGeneration !== connectionGeneration) {
      throw new HttpException('Invalid token', 401);
    }

    const integrationProvider =
      this._integrationManager.getSocialIntegration(provider);
    if (!integrationProvider?.isChromeExtension) {
      throw new HttpException('Not a Chrome extension integration', 400);
    }

    const encryptedCookies = this.encryptedExtensionCookies(
      body.cookies,
      connectionGeneration
    );

    const authResult = await integrationProvider.authenticate({
      code: body.cookies,
      codeVerifier: '',
    });

    if (typeof authResult === 'string') {
      throw new HttpException(authResult, 400);
    }

    if (String(authResult.id) !== String(integration.internalId)) {
      if (
        !(await this._integrationService.updateExtensionIntegration(
          integration,
          { refreshNeeded: true }
        ))
      )
        throw new HttpException('Connection changed; retry refresh', 409);
      return { success: false, reason: 'account_mismatch' };
    }

    if (
      !(await this._integrationService.updateExtensionIntegration(integration, {
        token: authResult.accessToken,
        refreshToken: '',
        ...(authResult.expiresIn
          ? {
              tokenExpiration: new Date(
                Date.now() + authResult.expiresIn * 1000
              ),
            }
          : {}),
        customInstanceDetails: encryptedCookies,
        refreshNeeded: false,
      }))
    )
      throw new HttpException('Connection changed; retry refresh', 409);

    return { success: true };
  }
}
