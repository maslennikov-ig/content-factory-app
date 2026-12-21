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
  UploadedFile,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common';
import {
  CustomFileValidationPipe,
  getMaxSize,
} from '@contentfactory/nestjs-libraries/upload/custom.upload.validation';
import { ApiConflictResponse, ApiTags } from '@nestjs/swagger';
import { ReleaseIdBodyDto } from '@contentfactory/nestjs-libraries/dtos/routes/single-field.dto';
import { GetOrgFromRequest } from '@contentfactory/nestjs-libraries/user/org.from.request';
import { Organization } from '@prisma/client';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { CheckPolicies } from '@contentfactory/backend/services/auth/permissions/permissions.ability';
import { PostsService } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.service';
import { deleteChannelWithPosts } from '@contentfactory/nestjs-libraries/database/prisma/integrations/delete-channel';
import { FileInterceptor } from '@nestjs/platform-express';
import { UploadFactory } from '@contentfactory/nestjs-libraries/upload/upload.factory';
import { MediaService } from '@contentfactory/nestjs-libraries/database/prisma/media/media.service';
import { GetPostsDto } from '@contentfactory/nestjs-libraries/dtos/posts/get.posts.dto';
import { ChangePostStatusDto } from '@contentfactory/nestjs-libraries/dtos/posts/change.post.status.dto';
import {
  AuthorizationActions,
  Sections,
} from '@contentfactory/backend/services/auth/permissions/permission.exception.class';
import { VideoDto } from '@contentfactory/nestjs-libraries/dtos/videos/video.dto';
import { VideoFunctionDto } from '@contentfactory/nestjs-libraries/dtos/videos/video.function.dto';
import { UploadDto } from '@contentfactory/nestjs-libraries/dtos/media/upload.dto';
import { NotificationService } from '@contentfactory/nestjs-libraries/database/prisma/notifications/notification.service';
import { GetNotificationsDto } from '@contentfactory/nestjs-libraries/dtos/notifications/get.notifications.dto';
import { Readable } from 'stream';
import { ssrfSafeDispatcher } from '@contentfactory/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { fromBuffer } = require('file-type');

const PUBLIC_API_ALLOWED_MIME = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/tiff',
  'video/mp4',
]);
import {
  socialIntegrationList,
  IntegrationManager,
} from '@contentfactory/nestjs-libraries/integrations/integration.manager';
import { getValidationSchemas } from '@contentfactory/nestjs-libraries/chat/validation.schemas.helper';
import { RefreshIntegrationService } from '@contentfactory/nestjs-libraries/integrations/refresh.integration.service';
import { RefreshToken } from '@contentfactory/nestjs-libraries/integrations/social.abstract';
import { PostValidationException } from '@contentfactory/backend/api/routes/posts.validation.exception';
import { timer } from '@contentfactory/helpers/utils/timer';
import { ioRedis } from '@contentfactory/nestjs-libraries/redis/redis.service';
import { isYouTubeDataRestricted } from '@contentfactory/nestjs-libraries/integrations/youtube-data-policy';
import { CreatePostDto } from '@contentfactory/nestjs-libraries/dtos/posts/create.post.dto';

/**
 * A Content Factory variant refused by the one-queue rule of its piece
 * (`CF_QUEUE_BUSY`, `97dq.67`) answers 409 with its code; anything else is
 * rethrown untouched.
 */
function cfQueueRefusal(error: unknown): never {
  if ((error as any)?.code === 'CF_QUEUE_BUSY') {
    throw new HttpException(
      { code: 'CF_QUEUE_BUSY', message: (error as Error).message },
      409
    );
  }
  throw error;
}

@ApiTags('Public API')
@Controller('/public/v1')
export class PublicIntegrationsController {
  private storage = UploadFactory.createStorage();

  constructor(
    private _integrationService: IntegrationService,
    private _postsService: PostsService,
    private _mediaService: MediaService,
    private _notificationService: NotificationService,
    private _integrationManager: IntegrationManager,
    private _refreshIntegrationService: RefreshIntegrationService
  ) {}

  private async assertPublicIntegration(orgId: string, id?: string) {
    if (!isYouTubeDataRestricted('youtube') || !id) return;
    const integration = await this._integrationService.getIntegrationById(orgId, id);
    if (isYouTubeDataRestricted(integration?.providerIdentifier)) {
      throw new HttpException({ msg: 'Integration not found' }, 404);
    }
  }

  private async assertPublicPost(orgId: string, id: string) {
    if (!isYouTubeDataRestricted('youtube')) return;
    const post = await this._postsService.getPostById(id, orgId);
    if (isYouTubeDataRestricted(post?.integration.providerIdentifier)) {
      throw new HttpException({ msg: 'Post not found' }, 404);
    }
    return post;
  }

  private async assertPublicGroup(orgId: string, group: string) {
    if (!isYouTubeDataRestricted('youtube')) return;
    const providers = await this._postsService.getPostGroupProviderIdentifiers(orgId, group);
    if (providers.some(isYouTubeDataRestricted)) {
      throw new HttpException({ msg: 'Post group not found' }, 404);
    }
  }

  private async assertPublicPostCreation(orgId: string, body: CreatePostDto) {
    if (!isYouTubeDataRestricted('youtube')) return;
    // Validate the entire batch before any post or workflow can be written.
    for (const post of body.posts) {
      await this.assertPublicIntegration(orgId, post.integration.id);
      if (post.group) await this.assertPublicGroup(orgId, post.group);
      if (post.duplicateOfPostId) await this.assertPublicPost(orgId, post.duplicateOfPostId);
      for (const item of post.value) {
        if (item.id) await this.assertPublicPost(orgId, item.id);
      }
    }
  }

  @Post('/upload')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  @UseInterceptors(FileInterceptor('file'))
  @UsePipes(new CustomFileValidationPipe())
  async uploadSimple(
    @GetOrgFromRequest() org: Organization,
    @UploadedFile('file') file: Express.Multer.File
  ) {
    if (!file) {
      throw new HttpException({ msg: 'No file provided' }, 400);
    }

    const getFile = await this.storage.uploadFile(file);
    return this._mediaService.saveFile(
      org.id,
      getFile.originalname,
      getFile.path
    );
  }

  @Post('/upload-from-url')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  async uploadsFromUrl(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UploadDto
  ) {
    let response: globalThis.Response;
    try {
      response = await fetch(body.url, {
        // @ts-ignore — undici option, not in lib.dom fetch types
        dispatcher: ssrfSafeDispatcher,
      });
    } catch {
      // Network-level failure (DNS, connection refused, SSRF block, etc.) —
      // fetch rejects rather than returning a non-ok response.
      throw new HttpException({ msg: 'Failed to fetch URL' }, 400);
    }
    if (!response.ok) {
      throw new HttpException({ msg: 'Failed to fetch URL' }, 400);
    }

    // Guard against OOM: bail out before buffering the whole body into memory.
    // Content-Length may be absent or wrong, so we re-check the real size after
    // download too. The type isn't known yet (sniffed below), so the pre-check
    // uses the largest allowed cap (video).
    const maxDownloadSize = getMaxSize('video/mp4');
    const declaredSize = Number(response.headers.get('content-length'));
    if (declaredSize && declaredSize > maxDownloadSize) {
      throw new HttpException({ msg: 'File is too large.' }, 400);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    const detected = await fromBuffer(buffer);
    if (!detected || !PUBLIC_API_ALLOWED_MIME.has(detected.mime)) {
      throw new HttpException({ msg: 'Unsupported file type.' }, 400);
    }

    if (buffer.length > getMaxSize(detected.mime)) {
      throw new HttpException({ msg: 'File is too large.' }, 400);
    }

    const mimetype = detected.mime;
    const ext = detected.ext;

    const getFile = await this.storage.uploadFile({
      buffer,
      mimetype,
      size: buffer.length,
      path: '',
      fieldname: '',
      destination: '',
      stream: new Readable(),
      filename: '',
      originalname: `upload.${ext}`,
      encoding: '',
    });

    return this._mediaService.saveFile(
      org.id,
      getFile.originalname,
      getFile.path
    );
  }

  @Get('/find-slot/:id')
  async findSlotIntegration(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id?: string
  ) {
    await this.assertPublicIntegration(org.id, id);
    return { date: await this._postsService.findFreeDateTime(org.id, id) };
  }

  @Get('/posts')
  async getPosts(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetPostsDto
  ) {
    const posts = await this._postsService.getPosts(org.id, query);
    return {
      posts: posts.filter((post: { integration: { providerIdentifier: string } }) =>
        !isYouTubeDataRestricted(post.integration.providerIdentifier)
      ),
      // comments,
    };
  }

  @Post('/posts')
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.POSTS_PER_MONTH],
    [AuthorizationActions.Create, Sections.EDITOR]
  )
  @ApiConflictResponse({
    description:
      '`{ code: "CF_QUEUE_BUSY", message }`: the post is a Content Factory variant and another variant of the same piece is already scheduled in this channel. Unschedule that one first; nothing was written.',
  })
  async createPost(
    @GetOrgFromRequest() org: Organization,
    @Body() rawBody: any
  ) {
    // Refuse the provider before its settings DTO runs, so validation cannot
    // reveal information about a hidden channel.
    if (isYouTubeDataRestricted('youtube') && Array.isArray(rawBody?.posts)) {
      for (const post of rawBody.posts) {
        if (typeof post?.integration?.id === 'string') {
          await this.assertPublicIntegration(org.id, post.integration.id);
        }
      }
    }
    const body = await this._postsService.mapTypeToPost(
      rawBody,
      org.id,
      rawBody?.type === 'draft' || true
    );
    body.type = rawBody.type;
    await this.assertPublicPostCreation(org.id, body);

    if (
      process.env.RESTRICT_UPLOAD_DOMAINS &&
      body.posts.some((p) =>
        p.value.some((a) =>
          a.image.some(
            (i) => i.path.indexOf(process.env.RESTRICT_UPLOAD_DOMAINS) === -1
          )
        )
      )
    ) {
      throw new HttpException(
        {
          msg: `All media must be uploaded through our upload API route and contain the domain: ${process.env.RESTRICT_UPLOAD_DOMAINS}`,
        },
        400
      );
    }

    // Server-side validation — same rules as the dashboard, surfaced as a
    // readable 400 (see PostValidationExceptionFilter).
    const validation = await this._postsService.validatePosts(
      org.id,
      body.posts
    );

    const fail = (item: (typeof validation)[number], error: string) => {
      throw new PostValidationException({
        provider: item.identifier,
        name: item.name,
        error,
      });
    };

    for (const item of validation) {
      if (item.emptyContent) {
        fail(
          item,
          'Your post should have at least one character or one image.'
        );
      }
    }

    if (body.type !== 'draft') {
      for (const item of validation) {
        if (!item.valid) {
          fail(item, item.settingsError || 'Please fix your settings');
        }
        if (item.errors !== true) {
          fail(item, item.errors as string);
        }
        if (item.tooLong) {
          fail(item, 'post is too long, please fix it');
        }
      }
    }

    const allowedCreationMethods = ['CLI', 'API'] as const;
    const creationMethod = allowedCreationMethods.includes(
      rawBody.creationMethod
    )
      ? (rawBody.creationMethod as 'CLI' | 'API')
      : 'API';

    return this._postsService
      .createPost(org.id, body, creationMethod, { publicApi: true })
      .catch((error) => cfQueueRefusal(error));
  }

  @Delete('/posts/:id')
  @CheckPolicies([AuthorizationActions.Delete, Sections.EDITOR])
  async deletePost(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    if (isYouTubeDataRestricted('youtube')) {
      const post = await this.assertPublicPost(org.id, id);
      if (!post || post.deletedAt) {
        throw new HttpException({ msg: 'Post not found' }, 404);
      }
      await this.assertPublicGroup(org.id, post.group);
      return this._postsService.deletePost(org.id, post.group, true);
    }
    const getPostById = await this._postsService.getPost(org.id, id);
    return this._postsService.deletePost(org.id, getPostById.group);
  }

  @Delete('/posts/group/:group')
  @CheckPolicies([AuthorizationActions.Delete, Sections.EDITOR])
  async deletePostByGroup(
    @GetOrgFromRequest() org: Organization,
    @Param('group') group: string
  ) {
    await this.assertPublicGroup(org.id, group);
    return this._postsService.deletePost(org.id, group, true);
  }

  @Get('/is-connected')
  async getActiveIntegrations(@GetOrgFromRequest() org: Organization) {
    return { connected: true };
  }

  @Get('/groups')
  async listGroups(@GetOrgFromRequest() org: Organization) {
    return (await this._integrationService.customers(org.id)).map(
      (customer) => ({
        id: customer.id,
        name: customer.name,
      })
    );
  }

  @Get('/integrations')
  async listIntegration(
    @GetOrgFromRequest() org: Organization,
    @Query('group') group?: string
  ) {
    return (
      await this._integrationService.getIntegrationsForChannelList(org.id)
    )
      .filter((integration) => !isYouTubeDataRestricted(integration.providerIdentifier))
      .filter((integration) => !group || integration.customer?.id === group)
      .map((integration) => ({
        id: integration.id,
        name: integration.name,
        identifier: integration.providerIdentifier,
        picture: integration.picture,
        disabled: integration.disabled,
        profile: integration.profile,
        customer: integration.customer
          ? {
              id: integration.customer.id,
              name: integration.customer.name,
            }
          : undefined,
      }));
  }

  @Get('/social/:integration')
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.CHANNEL],
    [AuthorizationActions.Create, Sections.ADMIN]
  )
  async getIntegrationUrl(
    @Param('integration') integration: string,
    @Query('refresh') refresh: string,
    @GetOrgFromRequest() org: Organization
  ) {
    if (
      isYouTubeDataRestricted(integration) ||
      !this._integrationManager
        .getAllowedSocialsIntegrations()
        .includes(integration)
    ) {
      throw new HttpException({ msg: 'Integration not allowed' }, 400);
    }

    const integrationProvider =
      this._integrationManager.getSocialIntegration(integration);

    if (integrationProvider.externalUrl) {
      throw new HttpException(
        {
          msg: 'This integration requires an external URL and is not supported via the public API',
        },
        400
      );
    }

    try {
      const { codeVerifier, state, url } =
        await integrationProvider.generateAuthUrl();

      if (refresh) {
        await ioRedis.set(`refresh:${state}`, refresh, 'EX', 3600);
      }

      await ioRedis.set(`organization:${state}`, org.id, 'EX', 3600);
      await ioRedis.set(`login:${state}`, codeVerifier, 'EX', 3600);

      return { url };
    } catch (err) {
      throw new HttpException({ msg: 'Failed to generate auth URL' }, 500);
    }
  }

  @Get('/notifications')
  async getNotifications(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetNotificationsDto
  ) {
    return this._notificationService.getNotificationsPaginated(
      org.id,
      query.page ?? 0,
      isYouTubeDataRestricted('youtube')
    );
  }

  @Post('/generate-video')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  generateVideo(
    @GetOrgFromRequest() org: Organization,
    @Body() body: VideoDto
  ) {
    return this._mediaService.generateVideo(org, body);
  }

  @Post('/video/function')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  videoFunction(@Body() body: VideoFunctionDto) {
    return this._mediaService.videoFunction(
      body.identifier,
      body.functionName,
      body.params
    );
  }

  @Delete('/integrations/:id')
  @CheckPolicies([AuthorizationActions.Delete, Sections.ADMIN])
  async deleteChannel(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    await this.assertPublicIntegration(org.id, id);
    // The step the screen and the chat share (`content-factory-next-kcxz.41`):
    // the channel is looked up first, and only its own posts go — a post
    // group spans every channel it was written for, so deleting by group
    // took the copies on other channels with it.
    const deleted = await deleteChannelWithPosts(
      { integrations: this._integrationService, posts: this._postsService },
      org.id,
      id
    );
    if (!deleted) {
      throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);
    }
    return deleted.channel;
  }

  @Get('/integration-settings/:id')
  async getIntegrationSettings(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    const loadIntegration = await this._integrationService.getIntegrationById(
      org.id,
      id
    );

    if (!loadIntegration || isYouTubeDataRestricted(loadIntegration.providerIdentifier)) {
      throw new HttpException({ msg: 'Integration not found' }, 404);
    }

    const verified =
      JSON.parse(loadIntegration.additionalSettings || '[]')?.find(
        (p: any) => p?.title === 'Verified'
      )?.value || false;

    const integration = socialIntegrationList.find(
      (p) => p.identifier === loadIntegration.providerIdentifier
    )!;

    if (!integration) {
      return {
        output: { rules: '', maxLength: 0, settings: {}, tools: [] as any[] },
      };
    }

    const maxLength = integration.maxLength(verified);
    const schemas = !integration.dto
      ? false
      : getValidationSchemas()[integration.dto.name];
    const tools = this._integrationManager.getAllTools();
    const rules = this._integrationManager.getAllRulesDescription();

    return {
      output: {
        rules: rules[integration.identifier],
        maxLength,
        settings: !schemas ? 'No additional settings required' : schemas,
        tools: tools[integration.identifier],
      },
    };
  }

  @Get('/posts/:id/missing')
  async getMissingContent(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    await this.assertPublicPost(org.id, id);
    return this._postsService.getMissingContent(org.id, id, false, true);
  }

  @Put('/posts/:id/status')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  @ApiConflictResponse({
    description:
      '`{ code: "CF_QUEUE_BUSY", message }`: the post is a Content Factory variant and another variant of the same piece is already scheduled in this channel. Unschedule that one first; nothing was written.',
  })
  async changePostStatus(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ChangePostStatusDto
  ) {
    await this.assertPublicPost(org.id, id);
    return this._postsService
      .changePostStatus(org.id, id, body.status, true)
      .catch((error) => cfQueueRefusal(error));
  }

  @Put('/posts/:id/release-id')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async updateReleaseId(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() { releaseId }: ReleaseIdBodyDto
  ) {
    await this.assertPublicPost(org.id, id);
    return this._postsService.updateReleaseId(org.id, id, releaseId, true);
  }

  @Get('/analytics/:integration')
  async getAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query('date') date: string
  ) {
    await this.assertPublicIntegration(org.id, integration);
    return this._integrationService.checkAnalytics(org, integration, date);
  }

  @Get('/analytics/post/:postId')
  async getPostAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string,
    @Query('date') date: string
  ) {
    await this.assertPublicPost(org.id, postId);
    return this._postsService.checkPostAnalytics(org.id, postId, +date, false, true);
  }

  @Post('/integration-trigger/:id')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async triggerIntegrationTool(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: { methodName: string; data: Record<string, string> }
  ) {
    const getIntegration = await this._integrationService.getIntegrationById(
      org.id,
      id
    );

    if (!getIntegration || isYouTubeDataRestricted(getIntegration.providerIdentifier)) {
      throw new HttpException({ msg: 'Integration not found' }, 404);
    }

    const integrationProvider = socialIntegrationList.find(
      (p) => p.identifier === getIntegration.providerIdentifier
    )!;

    if (!integrationProvider) {
      throw new HttpException({ msg: 'Integration provider not found' }, 404);
    }

    const tools = this._integrationManager.getAllTools();
    if (
      // @ts-ignore
      !tools[integrationProvider.identifier]?.some(
        (p: any) => p.methodName === body.methodName
      ) ||
      // @ts-ignore
      !integrationProvider[body.methodName]
    ) {
      throw new HttpException({ msg: 'Tool not found' }, 404);
    }

    while (true) {
      try {
        // @ts-ignore
        const result = await integrationProvider[body.methodName](
          getIntegration.token,
          body.data || {},
          getIntegration.internalId,
          getIntegration
        );

        return { output: result };
      } catch (err) {
        if (err instanceof RefreshToken) {
          const data = await this._refreshIntegrationService.refresh(
            getIntegration
          );

          if (!data) {
            await this._integrationService.disconnectChannel(
              org.id,
              getIntegration
            );
            throw new HttpException(
              { msg: 'Channel disconnected due to expired token' },
              401
            );
          }

          const { accessToken } = data;

          if (accessToken) {
            getIntegration.token = accessToken;

            if (integrationProvider.refreshWait) {
              await timer(10000);
            }

            continue;
          }
        }
        throw new HttpException({ msg: 'Unexpected error' }, 500);
      }
    }
  }
}
