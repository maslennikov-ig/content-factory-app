import {
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  IntegrationRepository,
  type ExtensionIntegrationSnapshot,
  type ExtensionIntegrationUpdate,
} from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.repository';
import { IntegrationManager } from '@contentfactory/nestjs-libraries/integrations/integration.manager';
import {
  AnalyticsData,
  SocialProvider,
} from '@contentfactory/nestjs-libraries/integrations/social/social.integrations.interface';
import { Integration, Organization } from '@prisma/client';
import { NotificationService } from '@contentfactory/nestjs-libraries/database/prisma/notifications/notification.service';
import dayjs from 'dayjs';
import { timer } from '@contentfactory/helpers/utils/timer';
import { ioRedis } from '@contentfactory/nestjs-libraries/redis/redis.service';
import { purgeYouTubeAnalyticsCache } from './youtube-analytics-cache';
import { youtubeAvatarReference } from '../../../upload/youtube-avatar-reference';
import type { GoogleConnection } from './youtube-authorization';
import { isInvalidGoogleGrant } from '../../../integrations/social/youtube-revoke';
import { RefreshToken } from '@contentfactory/nestjs-libraries/integrations/social.abstract';
import { IntegrationTimeDto } from '@contentfactory/nestjs-libraries/dtos/integrations/integration.time.dto';
import { UploadFactory } from '@contentfactory/nestjs-libraries/upload/upload.factory';
import { PlugDto } from '@contentfactory/nestjs-libraries/dtos/plugs/plug.dto';
import { difference, uniq } from 'lodash';
import utc from 'dayjs/plugin/utc';
import { AutopostRepository } from '@contentfactory/nestjs-libraries/database/prisma/autopost/autopost.repository';
import {
  hasSeparateRefreshToken,
  isRefreshableOAuthProvider,
  needsPrePublishTokenRefresh,
} from '@contentfactory/nestjs-libraries/integrations/social/oauth-refresh-capability';
import { resolveChannelPublicProfileV1 } from '@contentfactory/nestjs-libraries/integrations/social/channel-public-profile.v1';
import { RefreshIntegrationService } from '@contentfactory/nestjs-libraries/integrations/refresh.integration.service';
import { TemporalService } from 'nestjs-temporal-core';
import type { ContentLanguage } from '@contentfactory/nestjs-libraries/dtos/content.language';
import {
  CHANNEL_MIN_IDEAL_LENGTH,
  CHANNEL_NOTES_LIMIT,
  resolveChannelWritingProfile,
} from '@contentfactory/nestjs-libraries/content-intelligence/channels/channel-writing-profile';
import type { ChannelWritingProfileResponseV2 as ChannelWritingProfileResponseV1, ChannelWritingProfileV2 as ChannelWritingProfileV1 } from '@contentfactory/nestjs-libraries/content-intelligence/channels/channel-writing-profile.v2.contract';
import type { IntegrationWritingProfileDto } from '@contentfactory/nestjs-libraries/dtos/integrations/integration.writing.profile.dto';
import { readEmojiLevel } from '@contentfactory/nestjs-libraries/content-intelligence/channels/emoji-ceiling';
import {
  isPlanMode,
  planModeOf,
  type PlanModeV1,
} from '@contentfactory/nestjs-libraries/content-intelligence/pieces/adaptation-plan';
import { AnalyticsSnapshotService } from '@contentfactory/nestjs-libraries/integrations/analytics.snapshot.service';
import {
  computeTokenStatusV1,
  type TokenStatusV1,
} from '@contentfactory/nestjs-libraries/chat/capabilities/catalogue/channel-capabilities.v1';

dayjs.extend(utc);

/**
 * A refusal of the non-refreshing analytics read (`checkAnalytics` with
 * `{ mayRefresh: false }`): a product code the chat shows in the person's
 * words, distinct from a platform that has nothing to report.
 */
export class AnalyticsReadRefusal extends Error {
  constructor(
    readonly code: 'ANALYTICS_CHANNEL_NEEDS_RECONNECT' | 'ANALYTICS_UNAVAILABLE',
    message: string
  ) {
    super(message);
  }
}

const analyticsNeedsReconnect = () =>
  new AnalyticsReadRefusal(
    'ANALYTICS_CHANNEL_NEEDS_RECONNECT',
    'The channel’s access to the platform has expired; it was not refreshed from here. Nothing was changed.'
  );

export type TokenRefreshBatchResult = {
  total: number;
  refreshed: number;
  reconnectRequired: number;
  failed: number;
  notificationFailures: number;
};

@Injectable()
export class IntegrationService {
  private storage = UploadFactory.createStorage();
  constructor(
    private _integrationRepository: IntegrationRepository,
    private _autopostsRepository: AutopostRepository,
    private _integrationManager: IntegrationManager,
    private _notificationService: NotificationService,
    @Inject(forwardRef(() => RefreshIntegrationService))
    private _refreshIntegrationService: RefreshIntegrationService,
    private _temporalService: TemporalService,
    private _analyticsSnapshotService: AnalyticsSnapshotService
  ) {}

  async changeActiveCron(orgId: string) {
    const data = await this._autopostsRepository.getAutoposts(orgId);

    for (const item of data.filter((f) => f.active)) {
      try {
        await this._temporalService.terminateWorkflow(`autopost-${item.id}`);
      } catch (err) {}
    }

    return true;
  }

  getMentions(platform: string, q: string) {
    return this._integrationRepository.getMentions(platform, q);
  }

  insertMentions(
    platform: string,
    mentions: { name: string; username: string; image: string }[]
  ) {
    return this._integrationRepository.insertMentions(platform, mentions);
  }

  async setTimes(
    orgId: string,
    integrationId: string,
    times: IntegrationTimeDto
  ) {
    return this._integrationRepository.setTimes(orgId, integrationId, times);
  }

  updateProviderSettings(org: string, id: string, additionalSettings: string) {
    return this._integrationRepository.updateProviderSettings(
      org,
      id,
      additionalSettings
    );
  }

  updateContentLanguage(
    org: string,
    id: string,
    contentLanguage: ContentLanguage
  ) {
    return this._integrationRepository.updateContentLanguage(
      org,
      id,
      contentLanguage
    );
  }

  /**
   * Карточка канала «Как пишем сюда» — вместе с тем, что о площадке знает
   * провайдер.
   *
   * Лимиты знаков и вид редактора спрашиваются у провайдера, а не хранятся:
   * `content-factory-next-tu3k.2` завёл одну колонку под решения человека, и
   * второе место для числа 4096 сделало бы их два, расходящихся при первом же
   * изменении у площадки.
   */
  async getWritingProfile(
    org: string,
    id: string
  ): Promise<ChannelWritingProfileResponseV1> {
    const integration = await this._integrationRepository.getWritingProfile(
      org,
      id
    );
    if (!integration) {
      throw new HttpException(
        { code: 'INTEGRATION_NOT_FOUND' },
        HttpStatus.NOT_FOUND
      );
    }
    const response = this.writingProfileResponse(integration);
    if (!response.stored && !response.profile.brandProfileId) {
      const defaultBrandProfileId =
        await this._integrationRepository.getDefaultBrandProfileId?.(org);
      if (defaultBrandProfileId) {
        return {
          ...response,
          profile: {
            ...response.profile,
            brandProfileId: defaultBrandProfileId,
          },
        };
      }
    }
    return response;
  }

  /**
   * Режим плана канала (`content-factory-next-97dq.57`): «Без плана»,
   * «Бронь» (умолчание, в том числе для `NULL`) или «Автопилот». Своя колонка
   * `Integration.planMode`, а не `additionalSettings` — те рисует экран
   * провайдера.
   *
   * `chosen` — режим записан человеком, а не прочитан из `NULL` по умолчанию:
   * только записанный закрывает шаг «План» (`OnboardingRepository.progress`),
   * и чат по нему решает, выбирать ли режим новому каналу (review W3-21 P2-1).
   */
  async getPlanMode(
    org: string,
    id: string
  ): Promise<{ integrationId: string; planMode: PlanModeV1; chosen: boolean }> {
    const integration = await this._integrationRepository.getPlanMode(org, id);
    if (!integration) {
      throw new HttpException(
        { code: 'INTEGRATION_NOT_FOUND' },
        HttpStatus.NOT_FOUND
      );
    }
    return {
      integrationId: integration.id,
      planMode: planModeOf(integration.planMode),
      chosen: integration.planMode != null,
    };
  }

  async updatePlanMode(
    org: string,
    id: string,
    planMode: string
  ): Promise<{ integrationId: string; planMode: PlanModeV1 }> {
    if (!isPlanMode(planMode)) {
      throw new HttpException(
        { code: 'CHANNEL_PLAN_MODE_INVALID' },
        HttpStatus.UNPROCESSABLE_ENTITY
      );
    }
    const saved = await this._integrationRepository.updatePlanMode(org, id, planMode);
    if (!saved) {
      throw new HttpException(
        { code: 'INTEGRATION_NOT_FOUND' },
        HttpStatus.NOT_FOUND
      );
    }
    return { integrationId: id, planMode };
  }

  /**
   * Сохранить карточку или (при `null`) вернуть канал к умолчаниям.
   *
   * Три проверки, и все три про то, что карточка не может обещать больше, чем
   * площадка принимает: пост короче `CHANNEL_MIN_IDEAL_LENGTH` — не пост, а
   * диапазон или потолок выше лимита площадки — обещание, которое кончится
   * отказом при публикации, а не при сохранении.
   */
  async updateWritingProfile(
    org: string,
    id: string,
    body: IntegrationWritingProfileDto | null
  ): Promise<ChannelWritingProfileResponseV1> {
    const integration = await this._integrationRepository.getWritingProfile(
      org,
      id
    );
    if (!integration) {
      throw new HttpException(
        { code: 'INTEGRATION_NOT_FOUND' },
        HttpStatus.NOT_FOUND
      );
    }

    const stored = body
      ? {
          ...this.validatedWritingProfile(body, integration.providerIdentifier),
          ...(await this.writingProfileLayers(org, body, integration.writingProfile)),
        }
      : null;
    const saved = await this._integrationRepository.updateWritingProfile(
      org,
      id,
      stored
    );
    return this.writingProfileResponse(saved);
  }

  /**
   * Аватар и обращение канала (`content-factory-next-97dq.38`).
   *
   * Отсутствующее в теле поле оставляет записанное: карточку «Как пишем»
   * сохраняет и диалог канала, и «Запомнить для канала» на экране адаптации,
   * и первый не должен молча стирать то, что запомнил второй. `null` или
   * пустая строка снимают аватар канала. Чужой или удалённый аватар — отказ
   * тем же кодом, что у остальных пунктов карточки.
   */
  private async writingProfileLayers(
    org: string,
    body: IntegrationWritingProfileDto,
    previous: unknown
  ): Promise<Pick<ChannelWritingProfileV1, 'brandProfileId' | 'addressForm'>> {
    const before =
      previous && typeof previous === 'object' && !Array.isArray(previous)
        ? (previous as Record<string, unknown>)
        : {};
    const layers: Pick<ChannelWritingProfileV1, 'brandProfileId' | 'addressForm'> = {};

    const avatarId =
      body.brandProfileId === undefined
        ? typeof before.brandProfileId === 'string'
          ? before.brandProfileId
          : ''
        : (body.brandProfileId ?? '').trim();
    if (avatarId) {
      if (
        body.brandProfileId !== undefined &&
        !(await this._integrationRepository.hasAvatar(org, avatarId))
      ) {
        throw new HttpException(
          { code: 'CHANNEL_WRITING_PROFILE_INVALID', reason: 'BRAND_PROFILE_UNKNOWN' },
          HttpStatus.UNPROCESSABLE_ENTITY
        );
      }
      layers.brandProfileId = avatarId;
    }

    const addressForm = body.addressForm ?? before.addressForm;
    if (addressForm === 'avatar' || addressForm === 'ty' || addressForm === 'vy') {
      layers.addressForm = addressForm;
    }
    return layers;
  }

  private providerLimits(providerIdentifier: string) {
    const provider = this._integrationManager.getSocialIntegration(
      providerIdentifier
    );
    if (!provider) {
      throw new HttpException(
        { code: 'INTEGRATION_PROVIDER_UNKNOWN' },
        HttpStatus.BAD_REQUEST
      );
    }
    return {
      name: provider.name,
      maxLength: provider.maxLength([]),
      maxCaptionLength: provider.maxCaptionLength?.() ?? null,
      editor: provider.editor,
    };
  }

  private writingProfileResponse(integration: {
    id: string;
    providerIdentifier: string;
    contentLanguage: string;
    writingProfile: unknown;
  }): ChannelWritingProfileResponseV1 {
    const { profile, stored } = resolveChannelWritingProfile(
      integration.writingProfile,
      integration.providerIdentifier,
      integration.contentLanguage
    );
    return {
      integrationId: integration.id,
      providerIdentifier: integration.providerIdentifier,
      provider: this.providerLimits(integration.providerIdentifier),
      profile,
      stored,
    };
  }

  private validatedWritingProfile(
    body: IntegrationWritingProfileDto,
    providerIdentifier: string
  ): ChannelWritingProfileV1 {
    const limits = this.providerLimits(providerIdentifier);
    const refuse = (reason: string) => {
      throw new HttpException(
        { code: 'CHANNEL_WRITING_PROFILE_INVALID', reason },
        HttpStatus.UNPROCESSABLE_ENTITY
      );
    };

    let lengthPolicy: ChannelWritingProfileV1['lengthPolicy'] = body.lengthPolicy === 'auto' ? 'auto' : 'provider_max';
    if (body.lengthPolicy === 'range') {
      const range = body.length;
      if (!range) refuse('LENGTH_RANGE_REQUIRED');
      const { idealMax, hardMax } = range!;
      // Минимум необязателен: «до N знаков» — один потолок (разбор W3, F5).
      const idealMin = range!.idealMin ?? null;
      if (idealMin !== null && idealMin < CHANNEL_MIN_IDEAL_LENGTH) refuse('IDEAL_MIN_TOO_SMALL');
      // Порог поста держится и без минимума: верх короче — уже не пост.
      if (idealMax < CHANNEL_MIN_IDEAL_LENGTH) refuse('IDEAL_MAX_TOO_SMALL');
      if (idealMin !== null && idealMax < idealMin) refuse('IDEAL_MAX_BELOW_MIN');
      // Потолок площадки — тот, который она примет без картинки: карточка
      // описывает канал целиком, а подпись под картинкой короче у всех.
      if (idealMax > limits.maxLength) refuse('IDEAL_MAX_ABOVE_PROVIDER');
      if (hardMax !== undefined && hardMax !== null) {
        if (hardMax < idealMax) refuse('HARD_MAX_BELOW_IDEAL_MAX');
        if (hardMax > limits.maxLength) refuse('HARD_MAX_ABOVE_PROVIDER');
      }
      lengthPolicy = {
        idealMin,
        idealMax,
        hardMax: hardMax === undefined ? null : hardMax,
      };
    }

    const notes = (body.notes ?? '').trim();
    if (notes.length > CHANNEL_NOTES_LIMIT) refuse('NOTES_TOO_LONG');

    return {
      version: 'channel-writing-profile/v2',
      lengthPolicy,
      // `free` and an old «до N» are saved as the density they mean (`97dq.96`).
      emojiLevel: readEmojiLevel(body.emojiLevel, 'auto' as const),
      linkPolicy: body.linkPolicy,
      hashtagPolicy: body.hashtagPolicy,
      ctaKind: body.ctaKind,
      formatPreference: body.formatPreference,
      notes: notes || null,
    };
  }

  checkPreviousConnections(org: string, id: string) {
    return this._integrationRepository.checkPreviousConnections(org, id);
  }

  async createOrUpdateIntegration(
    additionalSettings:
      | {
          title: string;
          description: string;
          type: 'checkbox' | 'text' | 'textarea';
          value: any;
          regex?: string;
        }[]
      | undefined,
    oneTimeToken: boolean,
    org: string,
    name: string,
    picture: string | undefined,
    type: 'article' | 'social',
    internalId: string,
    provider: string,
    token: string,
    refreshToken = '',
    expiresIn?: number,
    username?: string,
    isBetweenSteps = false,
    refresh?: string,
    timezone?: number,
    customInstanceDetails?: string,
    google?: GoogleConnection
  ) {
    const uploadedPicture = provider === 'youtube'
      ? youtubeAvatarReference(picture) ?? undefined
      : picture
      ? picture?.indexOf('imagedelivery.net') > -1
        ? picture
        : await this.storage.uploadSimple(picture).catch((err) => {
            console.log('Failed to upload profile picture:', picture, err);
            return undefined;
          })
      : undefined;

    return this._integrationRepository.createOrUpdateIntegration(
      additionalSettings,
      oneTimeToken,
      org,
      name,
      uploadedPicture,
      type,
      internalId,
      provider,
      token,
      refreshToken,
      expiresIn,
      username,
      isBetweenSteps,
      refresh,
      timezone,
      customInstanceDetails,
      google
    );
  }

  updateIntegrationGroup(org: string, id: string, group: string) {
    return this._integrationRepository.updateIntegrationGroup(org, id, group);
  }

  updateExtensionIntegration(
    snapshot: ExtensionIntegrationSnapshot,
    data: ExtensionIntegrationUpdate
  ) {
    return this._integrationRepository.updateExtensionIntegration(snapshot, data);
  }

  updateDisplayName(org: string, id: string, name: string) {
    return this._integrationRepository.updateDisplayName(org, id, name);
  }

  async updateCustomerName(orgId: string, id: string, input: string) {
    const name = input.trim();
    if (!name || name.length > 100) {
      throw new HttpException('Invalid group name', HttpStatus.BAD_REQUEST);
    }
    const customer = await this._integrationRepository.getCustomerById(orgId, id);
    if (!customer) throw new HttpException('Group not found', HttpStatus.NOT_FOUND);
    const exists = await this._integrationRepository.getCustomerByName(orgId, name);
    if (exists && exists.id !== id) {
      throw new HttpException('A group with this name already exists', HttpStatus.BAD_REQUEST);
    }
    return this._integrationRepository.updateCustomerName(orgId, id, name);
  }

  updateOnCustomerName(org: string, id: string, name: string) {
    return this._integrationRepository.updateOnCustomerName(org, id, name);
  }

  getIntegrationsList(org: string) {
    return this._integrationRepository.getIntegrationsList(org);
  }

  getIntegrationsForChannelList(org: string) {
    return this._integrationRepository.getIntegrationsForChannelList(org);
  }

  async getChannelTokenStatuses(org: string): Promise<Record<string, TokenStatusV1>> {
    const rows = await this._integrationRepository.getIntegrationTokenHealth(org);
    const nowMs = Date.now();
    return Object.fromEntries(
      rows.map((row) => [
        row.id,
        computeTokenStatusV1(
          {
            refreshNeeded: row.refreshNeeded,
            disabled: row.disabled,
            tokenExpiration: row.tokenExpiration,
            providerIdentifier: row.providerIdentifier,
            hasRefreshToken: Boolean(row.refreshToken),
          },
          nowMs
        ),
      ])
    );
  }

  async getChannelPosts(org: string, id: string, limit: number) {
    const integration = await this._integrationRepository.getChannelPosts(
      org,
      id,
      limit
    );
    if (!integration) {
      throw new HttpException(
        { code: 'INTEGRATION_NOT_FOUND' },
        HttpStatus.NOT_FOUND
      );
    }
    return {
      total: integration._count.posts,
      posts: integration.posts,
    };
  }

  getIntegrationForOrder(id: string, order: string, user: string, org: string) {
    return this._integrationRepository.getIntegrationForOrder(
      id,
      order,
      user,
      org
    );
  }

  updateNameAndUrl(id: string, name: string, url: string) {
    return this._integrationRepository.updateNameAndUrl(id, name, url);
  }

  /**
   * «Изменить бота» — the bot's name and picture on the platform itself
   * (`POST /integrations/:id/nickname`), then in the channel row. Moved here
   * from the door unchanged (`content-factory-next-kcxz.19`) so the chat's
   * `channel.bot.rename` calls the same step. `picture` absent — the picture
   * is left as it is (the chat renames only); the screen always sends one.
   */
  async changeNameOnPlatform(
    org: string,
    id: string,
    body: { name: string; picture?: string }
  ) {
    const integration = await this.getIntegrationById(org, id);
    if (!integration) {
      throw new Error('Invalid integration');
    }

    const manager = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );
    if (!manager.changeProfilePicture && !manager.changeNickname) {
      throw new Error('Invalid integration');
    }

    const { url } =
      manager.changeProfilePicture && body.picture !== undefined
        ? await manager.changeProfilePicture(
            integration.internalId,
            integration.token,
            body.picture
          )
        : { url: '' };

    const { name } = manager.changeNickname
      ? await manager.changeNickname(
          integration.internalId,
          integration.token,
          body.name
        )
      : { name: '' };

    return this.updateNameAndUrl(id, name, url);
  }

  getIntegrationById(org: string, id: string) {
    return this._integrationRepository.getIntegrationById(org, id);
  }

  async refreshToken(provider: SocialProvider, refresh: string) {
    try {
      const { refreshToken, accessToken, expiresIn } =
        await provider.refreshToken(refresh);

      if (!refreshToken || !accessToken || !expiresIn) {
        return false;
      }

      return { refreshToken, accessToken, expiresIn };
    } catch (e) {
      return false;
    }
  }

  async disconnectChannel(orgId: string, integration: Integration) {
    await this._integrationRepository.disconnectChannel(orgId, integration.id);
    await this.informAboutRefreshError(orgId, integration);
  }

  async informAboutRefreshError(
    orgId: string,
    integration: Integration,
    err = ''
  ) {
    await this._notificationService.inAppNotification(
      orgId,
      `Could not refresh your ${integration.providerIdentifier} channel ${err}`,
      `Could not refresh your ${integration.providerIdentifier} channel ${err}. Please go back to the system and connect it again ${process.env.FRONTEND_URL}/launches`,
      true,
      false,
      'info'
    );
  }

  async refreshNeeded(org: string, id: string) {
    return this._integrationRepository.refreshNeeded(org, id);
  }

  async setBetweenRefreshSteps(id: string) {
    return this._integrationRepository.setBetweenRefreshSteps(id);
  }

  async refreshTokens(): Promise<TokenRefreshBatchResult> {
    const integrations = await this._integrationRepository.needsToBeRefreshed();
    const result: TokenRefreshBatchResult = {
      total: integrations.length,
      refreshed: 0,
      reconnectRequired: 0,
      failed: 0,
      notificationFailures: 0,
    };
    for (const integration of integrations) {
      try {
        const provider = this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        );

        const data = await this.refreshToken(provider, integration.refreshToken!);

        if (!data) {
          // Persist the reconnect marker before the ancillary notification.
          // Failed refreshes never write replacement credentials.
          await this._integrationRepository.refreshNeeded(
            integration.organizationId,
            integration.id
          );
          result.reconnectRequired++;
          try {
            await this.informAboutRefreshError(
              integration.organizationId,
              integration
            );
          } catch {
            result.notificationFailures++;
          }
          continue;
        }

        const { refreshToken, accessToken, expiresIn } = data;
        if (integration.providerIdentifier === 'youtube') {
          if (await this.saveYouTubeRefresh(integration, data)) result.refreshed++;
          else result.failed++;
          continue;
        }
        await this.createOrUpdateIntegration(
          undefined,
          !!provider.oneTimeToken,
          integration.organizationId,
          integration.name,
          undefined,
          'social',
          integration.internalId,
          integration.providerIdentifier,
          accessToken,
          refreshToken,
          expiresIn
        );
        result.refreshed++;
      } catch {
        // Lookup/marker/save failure belongs to this row, not later channels.
        // Count it without retaining raw provider or persistence error text.
        result.failed++;
      }
    }
    return result;
  }

  async disableChannel(org: string, id: string) {
    return this._integrationRepository.disableChannel(org, id);
  }

  async enableChannel(org: string, totalChannels: number, id: string) {
    const integrations = (
      await this._integrationRepository.getIntegrationsList(org)
    ).filter((f) => !f.disabled);
    if (
      !!process.env.STRIPE_PUBLISHABLE_KEY &&
      integrations.length >= totalChannels
    ) {
      throw new Error('You have reached the maximum number of channels');
    }

    return this._integrationRepository.enableChannel(org, id);
  }

  async getPostsForChannel(org: string, id: string) {
    return this._integrationRepository.getPostsForChannel(org, id);
  }

  async deleteChannel(org: string, id: string) {
    return this._integrationRepository.deleteChannel(org, id);
  }

  saveYouTubeRefresh(snapshot: Integration, auth: Parameters<IntegrationRepository['saveYouTubeRefresh']>[1]) {
    return this._integrationRepository.saveYouTubeRefresh(snapshot, auth);
  }

  youtubeCleanupActions(removePosts: (org: string, id: string) => Promise<string[]>) {
    return {
      removePosts,
      clearCache: (org: string, id: string) => purgeYouTubeAnalyticsCache(ioRedis, org, id),
      invalidGrant: async (refresh: string) => {
        try {
          await this._integrationManager.getSocialIntegration('youtube').refreshToken(refresh);
          return false;
        } catch (error) {
          return isInvalidGoogleGrant(error);
        }
      },
    };
  }

  deleteYoutubeChannel(org: string, id: string, removePosts: (org: string, id: string) => Promise<string[]>) {
    return this._integrationRepository.deleteYoutubeChannel(org, id, this.youtubeCleanupActions(removePosts));
  }

  async disableIntegrations(org: string, totalChannels: number) {
    return this._integrationRepository.disableIntegrations(org, totalChannels);
  }

  async checkForDeletedOnceAndUpdate(org: string, page: string) {
    return this._integrationRepository.checkForDeletedOnceAndUpdate(org, page);
  }

  async saveProviderPage(
    org: string,
    id: string,
    data: any,
    source: 'web' | 'external' = 'web'
  ) {
    const startedAt = new Date();
    const getIntegration = await this._integrationRepository.getIntegrationById(
      org,
      id
    );
    if (!getIntegration || (source === 'external' && getIntegration.providerIdentifier === 'youtube')) {
      throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);
    }
    if (!getIntegration.inBetweenSteps) {
      throw new HttpException('Invalid request', HttpStatus.BAD_REQUEST);
    }

    const provider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );

    if (!provider.fetchPageInformation) {
      throw new HttpException(
        'Provider does not support page selection',
        HttpStatus.BAD_REQUEST
      );
    }

    const getIntegrationInformation = await provider.fetchPageInformation(
      getIntegration.token,
      data
    );

    await this.checkForDeletedOnceAndUpdate(
      org,
      String(getIntegrationInformation.id)
    );
    const saved = await this._integrationRepository.updateIntegration(id, {
      picture: getIntegrationInformation.picture,
      internalId: String(getIntegrationInformation.id),
      organizationId: org,
      name: getIntegrationInformation.name,
      inBetweenSteps: false,
      token: getIntegrationInformation.access_token,
      profile: getIntegrationInformation.username,
    }, getIntegration.token, startedAt);

    const resolvedId = saved?.id || id;
    try {
      const rawClient = this._temporalService?.client?.getRawClient?.();
      if (rawClient?.workflow) {
        await rawClient.workflow.start('channelInitialBackfillWorkflowV1', {
          workflowId: `post-metrics-backfill-v1-${org}-${resolvedId}`,
          taskQueue: 'main',
          args: [{ organizationId: org, integrationId: resolvedId }],
        });
      }
    } catch {
      // The page is already saved. A failed metrics backfill must not undo it.
    }

    return { success: true, id: resolvedId };
  }

  /**
   * A channel's audience analytics, asked of the platform.
   *
   * The analytics page calls it as it always has: an expired token is
   * refreshed (which may rotate it, mark the channel for reconnection and
   * notify the workspace) and a platform failure reads as no data.
   *
   * `{ mayRefresh: false }` is the chat's and MCP's read (`kcxz.24` review F3,
   * owner decision: decided for the person): nothing about the channel
   * changes. An expired token, or a platform that asks for a new one, is
   * refused with `ANALYTICS_CHANNEL_NEEDS_RECONNECT` without refreshing,
   * retrying or notifying; any other platform failure is
   * `ANALYTICS_UNAVAILABLE`, never an empty answer.
   */
  async checkAnalytics(
    org: Organization,
    integration: string,
    date: string,
    forceRefresh = false,
    {
      mayRefresh = true,
      strictRefusal = false,
    }: { mayRefresh?: boolean; strictRefusal?: boolean } = {}
  ): Promise<AnalyticsData[]> {
    const getIntegration = await this.getIntegrationById(org.id, integration);

    if (!getIntegration) {
      throw new Error('Invalid integration');
    }

    if (getIntegration.providerIdentifier === 'youtube' && (getIntegration.deletedAt || !getIntegration.token || (getIntegration.disabled && getIntegration.refreshNeeded))) {
      if (strictRefusal) throw analyticsNeedsReconnect();
      return [];
    }

    if (getIntegration.type !== 'social') {
      return [];
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );

    const isExpired = Boolean(
      getIntegration?.tokenExpiration &&
        dayjs(getIntegration.tokenExpiration).isBefore(dayjs())
    );
    const canAutoRefreshOnExpiry = Boolean(
      getIntegration.refreshToken &&
        hasSeparateRefreshToken(getIntegration.providerIdentifier)
    );
    const canProactiveRefresh = Boolean(
      getIntegration.refreshToken &&
        isRefreshableOAuthProvider(getIntegration.providerIdentifier)
    );
    const canRefreshNow = isExpired ? canAutoRefreshOnExpiry : canProactiveRefresh;
    const shouldRefresh =
      forceRefresh ||
      isExpired ||
      (mayRefresh && needsPrePublishTokenRefresh(getIntegration));

    let didRefresh = false;

    if (shouldRefresh) {
      if (!mayRefresh) throw analyticsNeedsReconnect();
      if (strictRefusal && !canRefreshNow) throw analyticsNeedsReconnect();
      let data: false | { accessToken?: string } = false;
      try {
        data = await this._refreshIntegrationService.refresh(
          getIntegration,
          '',
          { silent: strictRefusal }
        );
      } catch {
        if (strictRefusal) throw analyticsNeedsReconnect();
        return [];
      }
      if (!data) {
        if (strictRefusal) throw analyticsNeedsReconnect();
        return [];
      }

      const { accessToken } = data;

      if (accessToken) {
        didRefresh = true;
        getIntegration.token = accessToken;

        if (integrationProvider.refreshWait) {
          await timer(10000);
        }
      } else {
        if (strictRefusal) throw analyticsNeedsReconnect();
        await this.disconnectChannel(org.id, getIntegration);
        return [];
      }
    }

    const cacheable = getIntegration.providerIdentifier !== 'youtube';
    const getIntegrationData = cacheable && await ioRedis.get(
      `integration:${org.id}:${integration}:${date}`
    );
    if (getIntegrationData) {
      return JSON.parse(getIntegrationData);
    }

    if (integrationProvider.analytics) {
      try {
        const liveAnalytics = await integrationProvider.analytics(
          getIntegration.internalId,
          getIntegration.token,
          +date
        );
        const loadAnalytics = await this._analyticsSnapshotService.merge(
          getIntegration.id,
          +date,
          liveAnalytics
        );
        if (cacheable) await ioRedis.set(
          `integration:${org.id}:${integration}:${date}`,
          JSON.stringify(loadAnalytics),
          'EX',
          !process.env.NODE_ENV || process.env.NODE_ENV === 'development'
            ? 1
            : 3600
        );
        return loadAnalytics;
      } catch (e) {
        if (!mayRefresh) {
          throw e instanceof RefreshToken
            ? analyticsNeedsReconnect()
            : new AnalyticsReadRefusal(
                'ANALYTICS_UNAVAILABLE',
                'The platform did not answer for this channel; this is not an empty result. Nothing was changed.'
              );
        }
        if (e instanceof RefreshToken) {
          if (
            !forceRefresh &&
            !didRefresh &&
            (!strictRefusal || canAutoRefreshOnExpiry)
          ) {
            return this.checkAnalytics(org, integration, date, true, {
              mayRefresh,
              strictRefusal,
            });
          }
          if (strictRefusal) {
            throw analyticsNeedsReconnect();
          }
        }
        if (strictRefusal) {
          throw new AnalyticsReadRefusal(
            'ANALYTICS_UNAVAILABLE',
            'The platform did not answer for this channel; this is not an empty result. Nothing was changed.'
          );
        }
      }
    }

    return [];
  }

  customers(orgId: string) {
    return this._integrationRepository.customers(orgId);
  }

  getPlugsByIntegrationId(org: string, integrationId: string) {
    return this._integrationRepository.getPlugsByIntegrationId(
      org,
      integrationId
    );
  }

  private skipAutomation(kind: 'global' | 'internal', reason: string) {
    console.info(JSON.stringify({ event: 'automation_skipped', kind, reason }));
    return true;
  }

  async processInternalPlug(
    data: {
      post: string;
      originalIntegration: string;
      integration: string;
      plugName: string;
      orgId: string;
      delay: number;
      information: any;
    },
    forceRefresh = false
  ): Promise<any> {
    const originalIntegration =
      await this._integrationRepository.getIntegrationById(
        data.orgId,
        data.originalIntegration
      );

    const getIntegration = await this._integrationRepository.getIntegrationById(
      data.orgId,
      data.integration
    );

    if (
      !originalIntegration ||
      originalIntegration.disabled ||
      originalIntegration.deletedAt
    ) {
      this.skipAutomation('internal', 'source_channel_unavailable');
      return;
    }
    if (
      !getIntegration ||
      getIntegration.disabled ||
      getIntegration.deletedAt
    ) {
      this.skipAutomation('internal', 'destination_channel_unavailable');
      return;
    }

    const getSocialIntegration = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );
    if (!getSocialIntegration) {
      this.skipAutomation('internal', 'capability_unavailable');
      return;
    }

    const getAllInternalPlugs = this._integrationManager
      .getInternalPlugs(getIntegration.providerIdentifier)
      .internalPlugs.find(
        (p: any) => p.identifier === data.plugName && !p.disabled
      );

    const action =
      getAllInternalPlugs &&
      (getSocialIntegration as unknown as Record<string, unknown>)[
        getAllInternalPlugs.methodName
      ];
    if (typeof action !== 'function') {
      this.skipAutomation('internal', 'capability_unavailable');
      return;
    }

    await action.call(
      getSocialIntegration,
      getIntegration,
      originalIntegration,
      data.post,
      data.information
    );

    return;
  }

  async processPlugs(data: {
    plugId: string;
    postId: string;
    delay: number;
    totalRuns: number;
    currentRun: number;
  }) {
    const getPlugById = await this._integrationRepository.getPlug(data.plugId);
    if (!getPlugById) {
      return this.skipAutomation('global', 'plug_missing');
    }
    if (!getPlugById.activated) {
      return this.skipAutomation('global', 'plug_inactive');
    }
    if (
      !getPlugById.integration ||
      getPlugById.integration.disabled ||
      getPlugById.integration.deletedAt
    ) {
      return this.skipAutomation('global', 'channel_unavailable');
    }
    if (getPlugById.organizationId !== getPlugById.integration.organizationId) {
      return this.skipAutomation('global', 'organization_mismatch');
    }

    const capability = this._integrationManager
      .getAllPlugs()
      .find(
        (provider) =>
          provider.identifier === getPlugById.integration.providerIdentifier
      )
      ?.plugs.find(
        (plug: any) =>
          plug.methodName === getPlugById.plugFunction && !plug.disabled
      );
    if (!capability) {
      return this.skipAutomation('global', 'capability_unavailable');
    }

    const integration = this._integrationManager.getSocialIntegration(
      getPlugById.integration.providerIdentifier
    );
    const action =
      integration &&
      (integration as unknown as Record<string, unknown>)[capability.methodName];
    if (typeof action !== 'function') {
      return this.skipAutomation('global', 'capability_unavailable');
    }

    const process = await action.call(
      integration,
      getPlugById.integration,
      data.postId,
      JSON.parse(getPlugById.data).reduce((all: any, current: any) => {
        all[current.name] = current.value;
        return all;
      }, {})
    );

    if (process) {
      return true;
    }

    if (data.totalRuns === data.currentRun) {
      return true;
    }

    return false;
  }

  async createOrUpdatePlug(
    orgId: string,
    integrationId: string,
    body: PlugDto
  ) {
    const { activated } = await this._integrationRepository.createOrUpdatePlug(
      orgId,
      integrationId,
      body
    );

    return {
      activated,
    };
  }

  async changePlugActivation(orgId: string, plugId: string, status: boolean) {
    const { id, integrationId, plugFunction } =
      await this._integrationRepository.changePlugActivation(
        orgId,
        plugId,
        status
      );

    return { id };
  }

  async getPlugs(orgId: string, integrationId: string) {
    return this._integrationRepository.getPlugs(orgId, integrationId);
  }

  async loadExisingData(
    methodName: string,
    integrationId: string,
    id: string[]
  ) {
    const exisingData = await this._integrationRepository.loadExisingData(
      methodName,
      integrationId,
      id
    );
    const loadOnlyIds = exisingData.map((p) => p.value);
    return difference(id, loadOnlyIds);
  }

  async refreshChannelProfile(orgId: string, integrationId: string) {
    const integration = await this.getIntegrationById(orgId, integrationId);
    if (!integration || integration.deletedAt) {
      throw new HttpException('Channel not found', HttpStatus.NOT_FOUND);
    }
    if (integration.type !== 'social') {
      const publicProfile = resolveChannelPublicProfileV1({
        providerIdentifier: integration.providerIdentifier,
        profile: integration.profile,
        internalId: integration.internalId,
      });
      return {
        id: integration.id,
        name: integration.name,
        displayName: integration.displayName,
        picture: integration.picture,
        handle: publicProfile.handle,
        profileUrl: publicProfile.profileUrl,
        synced: false,
      };
    }

    const socialProvider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    ) as SocialProvider & {
      fetchPageInformation?: (
        accessToken: string,
        data: { id: string }
      ) => Promise<{ name?: string; picture?: string; username?: string }>;
      fetchProfile?: (
        accessToken: string
      ) => Promise<{ name?: string; picture?: string; username?: string }>;
    };

    let accessToken = integration.token;
    let syncedMeta: {
      name?: string;
      picture?: string;
      username?: string;
    } | null = null;

    const canRefresh = Boolean(
      integration.refreshToken &&
        hasSeparateRefreshToken(integration.providerIdentifier)
    );
    const isExpired = Boolean(
      integration.tokenExpiration &&
        dayjs(integration.tokenExpiration).isBefore(dayjs())
    );

    if (
      canRefresh &&
      (isExpired || needsPrePublishTokenRefresh(integration))
    ) {
      const refreshed = await this._refreshIntegrationService
        .refresh(integration, '', { silent: true })
        .catch(() => false as const);
      if (refreshed && refreshed.accessToken) {
        accessToken = refreshed.accessToken;
        syncedMeta = {
          ...(refreshed.name ? { name: refreshed.name } : {}),
          ...(refreshed.picture ? { picture: refreshed.picture } : {}),
          ...(refreshed.username ? { username: refreshed.username } : {}),
        };
      }
    }

    const fetchProviderMetadata = async (token: string) => {
      if (
        integration.providerIdentifier === 'youtube' &&
        typeof socialProvider.fetchPageInformation === 'function'
      ) {
        return socialProvider.fetchPageInformation(token, {
          id: integration.internalId,
        });
      }
      if (
        integration.providerIdentifier === 'tiktok' &&
        typeof socialProvider.fetchProfile === 'function'
      ) {
        return socialProvider.fetchProfile(token);
      }
      return null;
    };

    if (!syncedMeta?.name && !syncedMeta?.picture && !syncedMeta?.username) {
      try {
        syncedMeta = await fetchProviderMetadata(accessToken);
      } catch (err) {
        if (err instanceof RefreshToken && canRefresh) {
          const refreshed = await this._refreshIntegrationService
            .refresh(integration, '', { silent: true })
            .catch(() => false as const);
          if (refreshed && refreshed.accessToken) {
            accessToken = refreshed.accessToken;
            syncedMeta = {
              ...(refreshed.name ? { name: refreshed.name } : {}),
              ...(refreshed.picture ? { picture: refreshed.picture } : {}),
              ...(refreshed.username ? { username: refreshed.username } : {}),
            };
            if (!syncedMeta.name && !syncedMeta.picture && !syncedMeta.username) {
              syncedMeta = await fetchProviderMetadata(accessToken).catch(() => null);
            }
          }
        }
      }
    }

    let picture: string | undefined;
    if (syncedMeta?.picture) {
      if (integration.providerIdentifier === 'youtube') {
        picture = youtubeAvatarReference(syncedMeta.picture) ?? undefined;
      } else if (syncedMeta.picture.startsWith('/')) {
        picture = syncedMeta.picture;
      } else {
        const uploaded = await UploadFactory.createStorage()
          .uploadSimple(syncedMeta.picture)
          .catch(() => null);
        if (uploaded) {
          picture = uploaded;
        }
      }
    }

    const updated = syncedMeta
      ? await this._integrationRepository.updateChannelProfileMetadata(
          orgId,
          integrationId,
          {
            ...(syncedMeta.name ? { name: syncedMeta.name } : {}),
            ...(picture ? { picture } : {}),
            ...(syncedMeta.username ? { profile: syncedMeta.username } : {}),
          }
        )
      : await this.getIntegrationById(orgId, integrationId);

    const row = updated || integration;
    const publicProfile = resolveChannelPublicProfileV1({
      providerIdentifier: row.providerIdentifier,
      profile: row.profile,
      internalId: row.internalId,
    });

    return {
      id: row.id,
      name: row.name,
      displayName: row.displayName,
      picture: row.picture,
      handle: publicProfile.handle,
      profileUrl: publicProfile.profileUrl,
      synced: Boolean(
        syncedMeta?.name || syncedMeta?.picture || syncedMeta?.username
      ),
    };
  }

  async findFreeDateTime(
    orgId: string,
    integrationsId?: string
  ): Promise<number[]> {
    const findTimes = await this._integrationRepository.getPostingTimes(
      orgId,
      integrationsId
    );
    return uniq(
      findTimes.reduce((all: any, current: any) => {
        return [
          ...all,
          ...JSON.parse(current.postingTimes).map(
            (p: { time: number }) => p.time
          ),
        ];
      }, [] as number[])
    );
  }
}
