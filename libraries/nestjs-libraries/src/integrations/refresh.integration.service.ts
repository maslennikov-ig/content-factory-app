import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { Integration } from '@prisma/client';
import { IntegrationManager } from '@contentfactory/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import {
  AuthTokenDetails,
  SocialProvider,
} from '@contentfactory/nestjs-libraries/integrations/social/social.integrations.interface';
import { TemporalService } from 'nestjs-temporal-core';
import { UploadFactory } from '@contentfactory/nestjs-libraries/upload/upload.factory';

@Injectable()
export class RefreshIntegrationService {
  constructor(
    private _integrationManager: IntegrationManager,
    @Inject(forwardRef(() => IntegrationService))
    private _integrationService: IntegrationService,
    private _temporalService: TemporalService
  ) {}
  async refresh(
    integration: Integration,
    cause = '',
    options?: { silent?: boolean }
  ): Promise<false | AuthTokenDetails> {
    const socialProvider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    const refresh = await this.refreshProcess(
      integration,
      socialProvider,
      cause,
      options
    );

    if (!refresh) {
      return false as const;
    }

    if (integration.providerIdentifier === 'youtube') {
      return (await this._integrationService.saveYouTubeRefresh(integration, refresh)) ? refresh : false;
    }

    let picture = integration.picture!;
    if (
      refresh.picture &&
      !refresh.picture.startsWith('/') &&
      refresh.picture !== integration.picture
    ) {
      try {
        const uploaded = await UploadFactory.createStorage().uploadSimple(
          refresh.picture
        );
        if (uploaded) {
          picture = uploaded;
        }
      } catch {
        // Keep existing stored picture rather than persisting a raw/expiring CDN URL.
      }
    }

    await this._integrationService.createOrUpdateIntegration(
      undefined,
      !!socialProvider.oneTimeToken,
      integration.organizationId,
      refresh.name || integration.name,
      picture,
      'social',
      integration.internalId,
      integration.providerIdentifier,
      refresh.accessToken,
      refresh.refreshToken,
      refresh.expiresIn,
      refresh.username || integration.profile || undefined
    );

    return {
      ...refresh,
      ...(picture ? { picture } : {}),
    };
  }

  public async setBetweenSteps(integration: Integration, cause = '') {
    await this._integrationService.setBetweenRefreshSteps(integration.id);
    await this._integrationService.informAboutRefreshError(
      integration.organizationId,
      integration,
      cause
    );
  }

  public async startRefreshWorkflow(orgId: string, id: string, integration: SocialProvider) {
    if (!integration.refreshCron) {
      return false;
    }

    return this._temporalService.client
      .getRawClient()
      ?.workflow.start(`refreshTokenWorkflow`, {
        workflowId: `refresh_${id}`,
        args: [{integrationId: id, organizationId: orgId}],
        taskQueue: 'main',
        workflowIdConflictPolicy: 'TERMINATE_EXISTING',
      });
  }

  private async refreshProcess(
    integration: Integration,
    socialProvider: SocialProvider,
    cause = '',
    options?: { silent?: boolean }
  ): Promise<AuthTokenDetails | false> {
    const refresh: false | AuthTokenDetails = await socialProvider
      .refreshToken(integration.refreshToken)
      .catch((err) => false);

    if (!refresh || !refresh.accessToken) {
      if (options?.silent) {
        return false;
      }

      await this._integrationService.refreshNeeded(
        integration.organizationId,
        integration.id
      );

      await this._integrationService.informAboutRefreshError(
        integration.organizationId,
        integration,
        cause
      );

      await this._integrationService.disconnectChannel(
        integration.organizationId,
        integration
      );

      return false;
    }

    if (
      !socialProvider.reConnect ||
      integration.rootInternalId === integration.internalId
    ) {
      if (
        integration.providerIdentifier === 'youtube' &&
        typeof (socialProvider as SocialProvider & {
          fetchPageInformation?: (
            accessToken: string,
            data: { id: string }
          ) => Promise<{ name?: string; picture?: string; username?: string }>;
        }).fetchPageInformation === 'function'
      ) {
        const channelMeta = await (
          socialProvider as SocialProvider & {
            fetchPageInformation: (
              accessToken: string,
              data: { id: string }
            ) => Promise<{ name?: string; picture?: string; username?: string }>;
          }
        )
          .fetchPageInformation(refresh.accessToken, {
            id: integration.internalId,
          })
          .catch(() => null);
        if (channelMeta) {
          return {
            ...refresh,
            ...(channelMeta.name ? { name: channelMeta.name } : {}),
            ...(channelMeta.picture ? { picture: channelMeta.picture } : {}),
            ...(channelMeta.username ? { username: channelMeta.username } : {}),
          };
        }
      }
      return refresh;
    }

    const reConnect = await socialProvider.reConnect(
      integration.rootInternalId,
      integration.internalId,
      refresh.accessToken
    );

    return {
      ...refresh,
      ...reConnect,
    };
  }
}
