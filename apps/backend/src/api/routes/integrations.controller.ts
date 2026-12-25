import { withIntegrationDisplayName } from '@contentfactory/helpers/utils/integration-name';
import { resolveChannelPublicProfileV1 } from '@contentfactory/nestjs-libraries/integrations/social/channel-public-profile.v1';
import { sanitizeTelegramAdditionalSettingsForClient } from '@contentfactory/nestjs-libraries/integrations/social/telegram-story-validation';
import { IntegrationDisplayNameDto, CustomerNameDto } from '@contentfactory/nestjs-libraries/dtos/integrations/integration.display.name.dto';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ioRedis } from '@contentfactory/nestjs-libraries/redis/redis.service';
import { IntegrationManager } from '@contentfactory/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { GetOrgFromRequest } from '@contentfactory/nestjs-libraries/user/org.from.request';
import { Organization, User } from '@prisma/client';
import { IntegrationFunctionDto } from '@contentfactory/nestjs-libraries/dtos/integrations/integration.function.dto';
import { CheckPolicies } from '@contentfactory/backend/services/auth/permissions/permissions.ability';
import { pricing } from '@contentfactory/nestjs-libraries/database/prisma/subscriptions/pricing';
import { ApiTags } from '@nestjs/swagger';
import { GetUserFromRequest } from '@contentfactory/nestjs-libraries/user/user.from.request';
import { PostsService } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.service';
import { DeleteIntegrationDto } from '@contentfactory/nestjs-libraries/dtos/integrations/delete.integration.dto';
import { deleteChannelWithPosts } from '@contentfactory/nestjs-libraries/database/prisma/integrations/delete-channel';
import { IntegrationTimeDto } from '@contentfactory/nestjs-libraries/dtos/integrations/integration.time.dto';
import { PlugDto } from '@contentfactory/nestjs-libraries/dtos/plugs/plug.dto';
import { RefreshToken } from '@contentfactory/nestjs-libraries/integrations/social.abstract';

import { timer } from '@contentfactory/helpers/utils/timer';
import { MoltbookProvider } from '@contentfactory/nestjs-libraries/integrations/social/moltbook.provider';
import { TelegramUpdatesService } from '@contentfactory/nestjs-libraries/integrations/telegram.updates.service';
import { TelegramUpdatesDto } from '@contentfactory/nestjs-libraries/dtos/integrations/telegram.updates.dto';
import {
  AuthorizationActions,
  Sections,
} from '@contentfactory/backend/services/auth/permissions/permission.exception.class';
import { uniqBy } from 'lodash';
import { RefreshIntegrationService } from '@contentfactory/nestjs-libraries/integrations/refresh.integration.service';
import { IntegrationContentLanguageDto } from '@contentfactory/nestjs-libraries/dtos/integrations/integration.content.language.dto';
import { IntegrationWritingProfileDto } from '@contentfactory/nestjs-libraries/dtos/integrations/integration.writing.profile.dto';
import { IntegrationPlanModeDto } from '@contentfactory/nestjs-libraries/dtos/integrations/integration.plan.mode.dto';
import { ChannelPostsQueryDto } from '@contentfactory/nestjs-libraries/dtos/integrations/channel.posts.query.dto';
import { resolveChannelWritingProfile } from '@contentfactory/nestjs-libraries/content-intelligence/channels/channel-writing-profile';
import {
  AdditionalSettingsBodyDto,
  BodyIdDto,
  StatusBodyDto,
} from '@contentfactory/nestjs-libraries/dtos/routes/single-field.dto';

@ApiTags('Integrations')
@Controller('/integrations')
export class IntegrationsController {
  constructor(
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _postService: PostsService,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _telegramUpdatesService: TelegramUpdatesService
  ) {}

  @Post('/provider/:id/connect')
  @CheckPolicies([AuthorizationActions.Create, Sections.CHANNEL])
  async saveProviderPage(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return this._integrationService.saveProviderPage(org.id, id, body);
  }

  @Get('/:identifier/internal-plugs')
  getInternalPlugs(@Param('identifier') identifier: string) {
    return this._integrationManager.getInternalPlugs(identifier);
  }

  @Get('/customers')
  getCustomers(@GetOrgFromRequest() org: Organization) {
    return this._integrationService.customers(org.id);
  }

  /*
   * A channel is the workspace's property, and so are its settings: the
   * customer it belongs to, its group, its display name, posting times,
   * preferences and automation plugs. Until 2026-09-05 these doors carried no
   * policy at all while connecting and removing a channel were the
   * administrator's; the matrix now says the same for all of them
   * (`content-factory-next-fn33.90.1`).
   */
  @Put('/:id/display-name')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  updateDisplayName(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: IntegrationDisplayNameDto
  ) {
    return this._integrationService.updateDisplayName(org.id, id, body.name);
  }

  @Put('/customers/:id')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  updateCustomerName(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: CustomerNameDto
  ) {
    return this._integrationService.updateCustomerName(org.id, id, body.name);
  }

  @Put('/:id/group')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async updateIntegrationGroup(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: { group: string }
  ) {
    return this._integrationService.updateIntegrationGroup(
      org.id,
      id,
      body.group
    );
  }

  @Put('/:id/customer-name')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async updateOnCustomerName(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: { name: string }
  ) {
    return this._integrationService.updateOnCustomerName(org.id, id, body.name);
  }

  /**
   * Список каналов рабочей области — то, из чего экраны собирают выбор канала.
   *
   * `writingProfileStored` — булев флаг, а не сама карточка «Как пишем сюда»:
   * экрану входа нужен один значок «настроено» / «по умолчанию» у каждого
   * канала, а карточка целиком — шесть настроек и заметки — поехала бы в
   * ответе, который читают все экраны, ради подписи в два слова.
   */
  @Get('/list')
  async getIntegrationList(@GetOrgFromRequest() org: Organization) {
    return {
      integrations: await Promise.all(
        (
          await this._integrationService.getIntegrationsForChannelList(org.id)
        ).map(async (p) => {
          const findIntegration = this._integrationManager.getSocialIntegration(
            p.providerIdentifier
          );
          const { profile: writingProfile, stored: writingProfileStored } =
            resolveChannelWritingProfile(
              p.writingProfile,
              p.providerIdentifier,
              p.contentLanguage
            );
          const publicProfile = resolveChannelPublicProfileV1({
            providerIdentifier: p.providerIdentifier,
            profile: p.profile,
            internalId: p.internalId,
          });
          return {
            ...withIntegrationDisplayName({ name: p.name, displayName: p.displayName }),
            id: p.id,
            internalId: p.internalId,
            disabled: p.disabled,
            editor: findIntegration.editor,
            stripLinks: !!findIntegration?.stripLinks?.(),
            picture: p.picture || '/no-picture.jpg',
            identifier: p.providerIdentifier,
            inBetweenSteps: p.inBetweenSteps,
            refreshNeeded: p.refreshNeeded,
            isCustomFields: !!findIntegration.customFields,
            ...(findIntegration.customFields
              ? { customFields: await findIntegration.customFields() }
              : {}),
            display: p.profile,
            handle: publicProfile.handle,
            profileUrl: publicProfile.profileUrl,
            ...(publicProfile.profileUrl ? { publicUrl: publicProfile.profileUrl } : {}),
            type: p.type,
            time: JSON.parse(p.postingTimes),
            changeProfilePicture: !!findIntegration?.changeProfilePicture,
            changeNickName: !!findIntegration?.changeNickname,
            customer: p.customer,
            additionalSettings: sanitizeTelegramAdditionalSettingsForClient(
              p.additionalSettings
            ),
            contentLanguage: p.contentLanguage,
            createdAt: p.createdAt,
            writingProfile,
            writingProfileStored,
            postsSummary: {
              total: p._count?.posts ?? 0,
              lastPostAt: p.posts?.[0]?.publishDate ?? null,
            },
          };
        })
      ),
    };
  }

  @Post('/:id/refresh-profile')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async refreshChannelProfile(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._integrationService.refreshChannelProfile(org.id, id);
  }

  @Post('/:id/settings')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async updateProviderSettings(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() input: AdditionalSettingsBodyDto
  ) {
    const body = input.additionalSettings;
    if (typeof body !== 'string') {
      throw new Error('Invalid body');
    }

    await this._integrationService.updateProviderSettings(org.id, id, body);
  }

  @Put('/:id/content-language')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  updateContentLanguage(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: IntegrationContentLanguageDto
  ) {
    return this._integrationService.updateContentLanguage(
      org.id,
      id,
      body.contentLanguage
    );
  }

  /**
   * Карточка канала «Как пишем сюда»: читает любой участник, правит редактор.
   *
   * Единственная дверь под `/integrations/…`, которая не админская, и это не
   * недосмотр. Граница ролей 05.09.2026 проведена по имуществу: канал — общий
   * актив, поэтому подключение, удаление, группа и настройки площадки
   * администраторские. Здесь же настраивается не канал, а **письмо в него** —
   * длина, эмодзи, призыв, — то есть та самая работа, ради которой роль
   * редактора и заведена. Владелец подтвердил это 06.09.2026: карточку правят
   * редактор и администратор.
   *
   * Чтение без политик, как и `GET /integrations/:id`: пользователь видит, по
   * каким правилам пишут в канал, и не может их изменить.
   */
  @Get('/:id/writing-profile')
  getWritingProfile(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._integrationService.getWritingProfile(org.id, id);
  }

  @Put('/:id/writing-profile')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  updateWritingProfile(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: IntegrationWritingProfileDto
  ) {
    return this._integrationService.updateWritingProfile(org.id, id, body);
  }

  /**
   * Режим плана канала (`content-factory-next-97dq.57`): «Без плана» /
   * «Бронь» / «Автопилот». Та же граница ролей, что у карточки «Как пишем»:
   * это настройка письма в канал, её правит редактор.
   */
  @Get('/:id/plan-mode')
  getPlanMode(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._integrationService.getPlanMode(org.id, id);
  }

  @Put('/:id/plan-mode')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  updatePlanMode(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: IntegrationPlanModeDto
  ) {
    return this._integrationService.updatePlanMode(org.id, id, body.planMode);
  }

  /** Убрать карточку: канал возвращается к умолчаниям своей площадки. */
  @Delete('/:id/writing-profile')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  deleteWritingProfile(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._integrationService.updateWritingProfile(org.id, id, null);
  }

  /** Recent published, scheduled, or failed root posts for the channel page. */
  @Get('/:id/posts')
  getChannelPosts(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Query() query: ChannelPostsQueryDto
  ) {
    return this._integrationService.getChannelPosts(
      org.id,
      id,
      query.limit ?? 3
    );
  }

  @Post('/:id/nickname')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async setNickname(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: { name: string; picture: string }
  ) {
    // The screen always sends a picture; the chat's `channel.bot.rename`
    // calls the same service step with a name only (kcxz.19).
    return this._integrationService.changeNameOnPlatform(org.id, id, {
      name: body.name,
      picture: body.picture,
    });
  }

  @Get('/:id')
  getSingleIntegration(
    @Param('id') id: string,
    @Query('order') order: string,
    @GetUserFromRequest() user: User,
    @GetOrgFromRequest() org: Organization
  ) {
    return this._integrationService.getIntegrationForOrder(
      id,
      order,
      user.id,
      org.id
    );
  }

  /**
   * A channel is a shared asset: it publishes in the organization's name and
   * feeds the brand voice. Connecting one starts here — this is the door that
   * hands out the provider's OAuth address — so it is an administrator's act,
   * and the same holds for re-authorizing an existing channel through
   * `?refresh=`, which mints the same address for the same channel.
   *
   * Two policies, and they are read with AND (`permissions.guard.ts`): the
   * plan limit still answers first, so a workspace out of channel slots keeps
   * hearing about the limit rather than about a role.
   */
  @Get('/social/:integration')
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.CHANNEL],
    [AuthorizationActions.Create, Sections.ADMIN]
  )
  async getIntegrationUrl(
    @Param('integration') integration: string,
    @Query('refresh') refresh: string,
    @Query('externalUrl') externalUrl: string,
    @Query('redirectUrl') redirectUrl: string,
    @Query('onboarding') onboarding: string,
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User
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

    if (integrationProvider.externalUrl && !externalUrl) {
      throw new Error('Missing external url');
    }

    try {
      const getExternalUrl = integrationProvider.externalUrl
        ? {
            ...(await integrationProvider.externalUrl(externalUrl)),
            instanceUrl: externalUrl,
          }
        : undefined;

      const { codeVerifier, state, url } =
        await integrationProvider.generateAuthUrl(getExternalUrl);

      if (refresh) {
        await ioRedis.set(`refresh:${state}`, refresh, 'EX', 3600);
      }

      if (onboarding === 'true') {
        await ioRedis.set(`onboarding:${state}`, 'true', 'EX', 3600);
      }

      if (redirectUrl) {
        const trimmedRedirect = redirectUrl.trim();
        const frontendOrigin = (() => {
          try {
            return process.env.FRONTEND_URL
              ? new URL(process.env.FRONTEND_URL).origin
              : null;
          } catch {
            return null;
          }
        })();
        const isSafeRelative =
          trimmedRedirect.startsWith('/') && !trimmedRedirect.startsWith('//');
        const isMobileDeepLink = trimmedRedirect.startsWith('contentfactory://');
        const isFrontendOrigin = (() => {
          if (!frontendOrigin) return false;
          try {
            return new URL(trimmedRedirect).origin === frontendOrigin;
          } catch {
            return false;
          }
        })();
        if (isSafeRelative || isMobileDeepLink || isFrontendOrigin) {
          await ioRedis.set(`redirect:${state}`, trimmedRedirect, 'EX', 3600);
        }
      }

      await ioRedis.set(`organization:${state}`, org.id, 'EX', 3600);
      await ioRedis.set(`product-event-user:${state}`, user.id, 'EX', 3600);
      await ioRedis.set(`login:${state}`, codeVerifier, 'EX', 3600);
      await ioRedis.set(
        `external:${state}`,
        JSON.stringify(getExternalUrl),
        'EX',
        3600
      );

      return { url };
    } catch (err) {
      return { err: true };
    }
  }

  @Post('/:id/time')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async setTime(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: IntegrationTimeDto
  ) {
    return this._integrationService.setTimes(org.id, id, body);
  }

  @Post('/mentions')
  async mentions(
    @GetOrgFromRequest() org: Organization,
    @Body() body: IntegrationFunctionDto
  ) {
    const getIntegration = await this._integrationService.getIntegrationById(
      org.id,
      body.id
    );
    if (!getIntegration) {
      throw new Error('Invalid integration');
    }

    let newList: any[] | { none: true } = [];
    try {
      newList = (await this.functionIntegration(org, body)) || [];
    } catch (err) {
      console.log(err);
    }

    if (!Array.isArray(newList) && newList?.none) {
      return newList;
    }

    const list = await this._integrationService.getMentions(
      getIntegration.providerIdentifier,
      body?.data?.query
    );

    if (Array.isArray(newList) && newList.length) {
      await this._integrationService.insertMentions(
        getIntegration.providerIdentifier,
        newList
          .map((p: any) => ({
            name: p.label || '',
            username: p.id || '',
            image: p.image || '',
            doNotCache: p.doNotCache || false,
          }))
          .filter((f: any) => f.name && !f.doNotCache)
      );
    }

    return uniqBy(
      [
        ...list.map((p) => ({
          id: p.username,
          image: p.image,
          label: p.name,
        })),
        ...(newList as any[]),
      ],
      (p) => p.id
    ).filter((f) => f.label && f.id);
  }

  @Post('/function')
  async functionIntegration(
    @GetOrgFromRequest() org: Organization,
    @Body() body: IntegrationFunctionDto
  ): Promise<any> {
    const getIntegration = await this._integrationService.getIntegrationById(
      org.id,
      body.id
    );
    if (!getIntegration) {
      throw new Error('Invalid integration');
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );
    if (!integrationProvider) {
      throw new Error('Invalid provider');
    }

    // Account discovery and credential exchange belong to OAuth, never to
    // the browser's dynamic provider-function endpoint.
    if (integrationProvider.accountLogin &&
        !(body.name === 'pages' && getIntegration.inBetweenSteps) &&
        !integrationProvider.accountLogin.browserMethods.includes(body.name)) {
      throw new HttpException('Unsupported channel action', 400);
    }

    // @ts-ignore
    if (integrationProvider[body.name]) {
      try {
        // @ts-ignore
        const load = await integrationProvider[body.name](
          getIntegration.token,
          body.data,
          getIntegration.internalId,
          getIntegration
        );

        return load;
      } catch (err) {
        if (err instanceof RefreshToken) {
          const data = await this._refreshIntegrationService.refresh(
            getIntegration
          );

          if (!data) {
            return;
          }

          const { accessToken } = data;

          if (accessToken) {
            if (integrationProvider.refreshWait) {
              await timer(10000);
            }
            return this.functionIntegration(org, body);
          }

          return false;
        }

        return false;
      }
    }
    throw new Error('Function not found');
  }

  // Since the 03.09 audit the whole life of a channel is an administrator's:
  // connecting it went under `ADMIN` in `saas.2.1`, and removing it — with
  // every post on it — or switching it off had stayed open to any member.
  @Post('/disable')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  disableChannel(
    @GetOrgFromRequest() org: Organization,
    @Body() { id }: BodyIdDto
  ) {
    return this._integrationService.disableChannel(org.id, id);
  }

  @Post('/enable')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  enableChannel(
    @GetOrgFromRequest() org: Organization,
    @Body() { id }: BodyIdDto
  ) {
    return this._integrationService.enableChannel(
      org.id,
      // @ts-ignore
      org?.subscription?.totalChannels || pricing.FREE.channel,
      id
    );
  }

  @Delete('/')
  @CheckPolicies([AuthorizationActions.Delete, Sections.ADMIN])
  async deleteChannel(
    @GetOrgFromRequest() org: Organization,
    @Body() body: DeleteIntegrationDto
  ) {
    // The channel is looked up before a single post is touched
    // (`content-factory-next-fn33.90.3`); the step is shared with the chat's
    // `channel.delete` (kcxz.19), so the fence lives in one place.
    const deleted = await deleteChannelWithPosts(
      { integrations: this._integrationService, posts: this._postService },
      org.id,
      body.id
    );
    if (!deleted) {
      throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);
    }
    return deleted.channel;
  }

  @Get('/plug/list')
  async getPlugList() {
    return { plugs: this._integrationManager.getAllPlugs() };
  }

  @Get('/:id/plugs')
  async getPlugsByIntegrationId(
    @Param('id') id: string,
    @GetOrgFromRequest() org: Organization
  ) {
    return this._integrationService.getPlugsByIntegrationId(org.id, id);
  }

  @Post('/:id/plugs')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async postPlugsByIntegrationId(
    @Param('id') id: string,
    @GetOrgFromRequest() org: Organization,
    @Body() body: PlugDto
  ) {
    return this._integrationService.createOrUpdatePlug(org.id, id, body);
  }

  @Put('/plugs/:id/activate')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async changePlugActivation(
    @Param('id') id: string,
    @GetOrgFromRequest() org: Organization,
    @Body() { status }: StatusBodyDto
  ) {
    return this._integrationService.changePlugActivation(org.id, id, status);
  }

  @Get('/telegram/updates')
  async getUpdates(@Query() query: TelegramUpdatesDto) {
    return this._telegramUpdatesService.getConnection(query.word);
  }

  @Get('/telegram/business-connections')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async getTelegramBusinessConnections(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User
  ) {
    return {
      connections: await this._telegramUpdatesService.listBusinessConnectionsForWorkspace(
        org.id,
        user.id
      ),
    };
  }

  @Post('/telegram/business-connections/connect')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async connectTelegramBusinessConnection(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: { businessConnectionId: string; integrationId?: string }
  ) {
    return this._telegramUpdatesService.bindBusinessConnection(org.id, user.id, body);
  }

  @Post('/telegram/business-connections/connect-relay')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async connectTelegramStoryRelay(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body()
    body: {
      relayUrl: string;
      relayToken: string;
      handle?: string;
      displayName?: string;
      integrationId?: string;
    }
  ) {
    return this._telegramUpdatesService.bindStoryRelayConnection(
      org.id,
      user.id,
      body
    );
  }

  @Post('/moltbook/register')
  async moltbookRegister(@Body() body: { name: string; description: string }) {
    try {
      const provider = new MoltbookProvider();
      const result = await provider.registerAgent(body.name, body.description);
      return {
        apiKey: result.api_key,
        claimUrl: result.claim_url,
        verificationCode: result.verification_code,
      };
    } catch (err: any) {
      return { error: err.message || 'Registration failed' };
    }
  }

  @Get('/moltbook/status')
  async moltbookStatus(@Query('apiKey') apiKey: string) {
    try {
      const provider = new MoltbookProvider();
      const result = await provider.checkAgentStatus(apiKey);
      return { claimed: result?.status === 'claimed' };
    } catch (err) {
      return { claimed: false };
    }
  }
}
