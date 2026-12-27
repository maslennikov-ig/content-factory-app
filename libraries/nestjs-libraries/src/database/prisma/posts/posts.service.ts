import type { PublicationKeyV106 } from './publication-store.v106';
import type { PublicProviderDiagnosticV110 } from '../../../integrations/social/provider-error-diagnostic';
import type { PostResponse } from '@contentfactory/nestjs-libraries/integrations/social/social.integrations.interface';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ValidationPipe,
} from '@nestjs/common';
import { PostsRepository } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.repository';
import { CreatePostDto } from '@contentfactory/nestjs-libraries/dtos/posts/create.post.dto';
import dayjs from 'dayjs';
import { IntegrationManager } from '@contentfactory/nestjs-libraries/integrations/integration.manager';
import { isYouTubeDataRestricted } from '@contentfactory/nestjs-libraries/integrations/youtube-data-policy';
import {
  Integration,
  Post,
  Media,
  From,
  CreationMethod,
  State,
} from '@prisma/client';
import { GetPostsDto } from '@contentfactory/nestjs-libraries/dtos/posts/get.posts.dto';
import { GetPostsListDto } from '@contentfactory/nestjs-libraries/dtos/posts/get.posts.list.dto';
import { shuffle } from 'lodash';
import { CreateGeneratedPostsDto } from '@contentfactory/nestjs-libraries/dtos/generator/create.generated.posts.dto';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { makeId } from '@contentfactory/nestjs-libraries/services/make.is';
import utc from 'dayjs/plugin/utc';
import { MediaService } from '@contentfactory/nestjs-libraries/database/prisma/media/media.service';
import { ShortLinkService } from '@contentfactory/nestjs-libraries/short-linking/short.link.service';
import { CreateTagDto } from '@contentfactory/nestjs-libraries/dtos/posts/create.tag.dto';
import {
  minifyPostsList,
  minifyPosts,
} from '@contentfactory/helpers/utils/posts.list.minify';
import axios from 'axios';
import sharp from 'sharp';
import { UploadFactory } from '@contentfactory/nestjs-libraries/upload/upload.factory';
import { Readable } from 'stream';
import { OpenaiService } from '@contentfactory/nestjs-libraries/openai/openai.service';
dayjs.extend(utc);
import { TemporalService } from 'nestjs-temporal-core';
import { TypedSearchAttributes } from '@temporalio/common';
import {
  organizationId,
  postId as postIdSearchParam,
} from '@contentfactory/nestjs-libraries/temporal/temporal.search.attribute';
import { AnalyticsData } from '@contentfactory/nestjs-libraries/integrations/social/social.integrations.interface';
import { timer } from '@contentfactory/helpers/utils/timer';
import { ioRedis } from '@contentfactory/nestjs-libraries/redis/redis.service';
import { RefreshToken } from '@contentfactory/nestjs-libraries/integrations/social.abstract';
import { RefreshIntegrationService } from '@contentfactory/nestjs-libraries/integrations/refresh.integration.service';
import { hasExtension } from '@contentfactory/helpers/utils/has.extension';
import { stripLinks } from '@contentfactory/helpers/utils/strip.links';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { stripHtmlValidation } from '@contentfactory/helpers/utils/strip.html.validation';
import { weightedLength } from '@contentfactory/helpers/utils/count.length';
import { TelegramUpdatesService } from '@contentfactory/nestjs-libraries/integrations/telegram.updates.service';
/**
 * Только тип: значение приходит по имени.
 *
 * Этот сервис поднимается и там, где голосового модуля нет, а `import type`
 * исчезает при компиляции — то есть не тянет за собой ни одного файла раздела
 * «Контент». Имя объявлено в `voice-edit.repository.ts` как `VOICE_EDIT_PORT`,
 * и `tests/brand-voice.edits.test.cjs` следит, чтобы обе стороны звали его
 * одинаково.
 */
import type { VoiceEditRepository } from '@contentfactory/nestjs-libraries/content-intelligence/brand-voice/voice-edit.repository';
import {
  calculatePlanAhead,
  calculateProductionAnalytics,
  planAheadTimeZone,
  productionAnalyticsWindow,
} from '@contentfactory/nestjs-libraries/database/prisma/posts/production.analytics';
import {
  resolveBackendLocale,
  translateBackendString,
} from '@contentfactory/nestjs-libraries/locale/backend-strings';

type PostWithConditionals = Post & {
  integration?: Integration;
  childrenPost: Post[];
};

/** A closed or never-started workflow: the expected answer when stopping one. */
const isWorkflowNotFound = (err: unknown): boolean =>
  (err as { name?: string } | null)?.name === 'WorkflowNotFoundError';

const describeWorkflowError = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** Queue-gate refusals: nothing was written, so no workflow is re-synced. */
const REFUSED_QUEUE_WRITE: ReadonlySet<unknown> = new Set([
  'CF_QUEUE_BUSY',
  'POST_STATE_CHANGED',
]);

/** Today through day +366, matching the channel plan's existing horizon. */
const FREE_SLOT_HORIZON_DAYS = 366;

@Injectable()
export class PostsService {
  private storage = UploadFactory.createStorage();
  constructor(
    private _postRepository: PostsRepository,
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _mediaService: MediaService,
    private _shortLinkService: ShortLinkService,
    private _openaiService: OpenaiService,
    private _temporalService: TemporalService,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _telegramUpdatesService: TelegramUpdatesService,
    /**
     * Что человек исправил в черновике продукта.
     *
     * `@Optional()`, потому что этот сервис поднимается и там, где раздела
     * «Контент» нет — воркер публикации собирает его же. Отсутствие записи не
     * должно ломать публикацию: правка это материал для будущего замера, а не
     * часть отправки поста.
     */
    @Optional()
    @Inject('VOICE_EDIT_REPOSITORY')
    private _voiceEdits?: VoiceEditRepository
  ) {}

  searchForMissingThreeHoursPosts() {
    return this._postRepository.searchForMissingThreeHoursPosts();
  }

  claimPublicationV106(key: PublicationKeyV106) {
    return this._postRepository.claimPublicationV106(key);
  }

  inspectPublicationV106(key: PublicationKeyV106) {
    return this._postRepository.inspectPublicationV106(key);
  }

  confirmPublicationV106(key: PublicationKeyV106, receipts: PostResponse[]) {
    return this._postRepository.confirmPublicationV106(key, receipts);
  }

  markPublicationUncertainV106(key: PublicationKeyV106) {
    return this._postRepository.markPublicationUncertainV106(key);
  }

  markPublicationUncertainV110(key: PublicationKeyV106, diagnostic?: PublicProviderDiagnosticV110) {
    return this._postRepository.markPublicationUncertainV110(key, diagnostic);
  }

  confirmPublicationV110(key: PublicationKeyV106, receipts: PostResponse[]) {
    return this._postRepository.confirmPublicationV110(key, receipts);
  }

  markPublicationPreparationFailureV106(key: PublicationKeyV106) {
    return this._postRepository.markPublicationPreparationFailureV106(key);
  }

  recordPublicationStreakFailureV106(key: PublicationKeyV106) {
    return this._postRepository.recordPublicationStreakFailureV106(key);
  }

  updatePost(id: string, postId: string, releaseURL: string) {
    return this._postRepository.updatePost(id, postId, releaseURL);
  }

  async getMissingContent(
    orgId: string,
    postId: string,
    forceRefresh = false,
    publicApi = false
  ): Promise<{ id: string; url: string }[]> {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (publicApi && isYouTubeDataRestricted(post?.integration.providerIdentifier)) {
      throw new NotFoundException('Post not found');
    }
    if (!post || post.releaseId !== 'missing') {
      return [];
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );

    if (!integrationProvider.missing) {
      return [];
    }

    const getIntegration = post.integration!;

    if (
      dayjs(getIntegration?.tokenExpiration).isBefore(dayjs()) ||
      forceRefresh
    ) {
      const data = await this._refreshIntegrationService.refresh(
        getIntegration
      );
      if (!data) {
        return [];
      }

      const { accessToken } = data;

      if (accessToken) {
        getIntegration.token = accessToken;

        if (integrationProvider.refreshWait) {
          await timer(10000);
        }
      } else {
        await this._integrationService.disconnectChannel(orgId, getIntegration);
        return [];
      }
    }

    try {
      return await integrationProvider.missing(
        getIntegration.internalId,
        getIntegration.token
      );
    } catch (e) {
      console.log(e);
      if (e instanceof RefreshToken) {
        return this.getMissingContent(orgId, postId, true, publicApi);
      }
    }

    return [];
  }

  async getPostById(postId: string, orgId: string) {
    return this._postRepository.getPostById(postId, orgId);
  }

  async updateReleaseId(orgId: string, postId: string, releaseId: string, publicApi = false) {
    return this._postRepository.updateReleaseId(postId, orgId, releaseId, publicApi);
  }

  async checkPostAnalytics(
    orgId: string,
    postId: string,
    date: number,
    forceRefresh = false,
    publicApi = false
  ): Promise<AnalyticsData[] | { missing: true }> {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (publicApi && isYouTubeDataRestricted(post?.integration.providerIdentifier)) {
      throw new NotFoundException('Post not found');
    }
    if (!post || !post.releaseId) {
      return [];
    }

    if (post.releaseId === 'missing') {
      return { missing: true };
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );

    if (!integrationProvider.postAnalytics) {
      return [];
    }

    const getIntegration = post.integration!;

    if (
      dayjs(getIntegration?.tokenExpiration).isBefore(dayjs()) ||
      forceRefresh
    ) {
      const data = await this._refreshIntegrationService.refresh(
        getIntegration
      );
      if (!data) {
        return [];
      }

      const { accessToken } = data;

      if (accessToken) {
        getIntegration.token = accessToken;

        if (integrationProvider.refreshWait) {
          await timer(10000);
        }
      } else {
        await this._integrationService.disconnectChannel(orgId, getIntegration);
        return [];
      }
    }

    // const getIntegrationData = await ioRedis.get(
    //   `integration:${orgId}:${post.id}:${date}`
    // );
    // if (getIntegrationData) {
    //   return JSON.parse(getIntegrationData);
    // }

    try {
      const loadAnalytics = await integrationProvider.postAnalytics(
        getIntegration.internalId,
        getIntegration.token,
        post.releaseId,
        date
      );
      await ioRedis.set(
        `integration:${orgId}:${post.id}:${date}`,
        JSON.stringify(loadAnalytics),
        'EX',
        !process.env.NODE_ENV || process.env.NODE_ENV === 'development'
          ? 1
          : 3600
      );
      return loadAnalytics;
    } catch (e) {
      console.log(e);
      if (e instanceof RefreshToken) {
        return this.checkPostAnalytics(orgId, postId, date, true, publicApi);
      }
    }

    return [];
  }

  async getStatistics(orgId: string, id: string) {
    const getPost = await this.getPostsRecursively(id, true, orgId, true);
    const content = getPost.map((p) => p.content);
    const shortLinksTracking = await this._shortLinkService.getStatistics(
      content,
      orgId
    );
    const providerIdentifier = getPost[0]?.integration?.providerIdentifier;
    // A provider that is no longer registered — a retired network, a stored
    // identifier from an older release — means "no analytics", not a crash on
    // the statistics screen.
    const hasPostAnalytics = providerIdentifier
      ? !!this._integrationManager.getSocialIntegration(providerIdentifier)
          ?.postAnalytics
      : false;
    const telegramPost = getPost.find(
      (post) =>
        post.integration?.providerIdentifier === 'telegram' && post.releaseId
    );
    const telegram = telegramPost
      ? (await this._telegramUpdatesService.getPostMetrics(
          telegramPost.integration!.token,
          telegramPost.releaseId!
        )) || {
          reactions: 0,
          comments: 0,
          collectedAt: null,
        }
      : undefined;

    return {
      clicks: shortLinksTracking,
      hasPostAnalytics,
      telegram,
    };
  }

  async mapTypeToPost(
    body: CreatePostDto,
    organization: string,
    replaceDraft: boolean = false
  ): Promise<CreatePostDto> {
    if (!body?.posts?.every((p) => p?.integration?.id)) {
      throw new BadRequestException('All posts must have an integration id');
    }

    const mappedValues = {
      ...body,
      type: replaceDraft ? 'schedule' : body?.type,
      posts: await Promise.all(
        body?.posts?.map(async (post) => {
          const integration = await this._integrationService.getIntegrationById(
            organization,
            post.integration.id
          );

          if (!integration) {
            throw new BadRequestException(
              `Integration with id ${post.integration.id} not found`
            );
          }

          // This payload is populated only by the confirmed Telegram MCP
          // publication route, after the general post DTO has been prepared.
          const settings: Record<string, unknown> = { ...post.settings };
          if (integration.providerIdentifier === 'telegram') {
            delete settings.telegramRichLayout;
          }
          return {
            type: replaceDraft ? 'schedule' : body?.type,
            ...post,
            settings: {
              ...settings,
              __type: integration.providerIdentifier,
            },
          };
        }) || []
      ),
    };

    const validationPipe = new ValidationPipe({
      skipMissingProperties: false,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    });

    return await validationPipe.transform(mappedValues, {
      type: 'body',
      metatype: CreatePostDto,
    });
  }

  async getPostsRecursively(
    id: string,
    includeIntegration = false,
    orgId?: string,
    isFirst?: boolean
  ): Promise<PostWithConditionals[]> {
    const post = await this._postRepository.getPost(
      id,
      includeIntegration,
      orgId,
      isFirst
    );

    if (!post) {
      return [];
    }

    return [
      post!,
      ...(post?.childrenPost?.length
        ? await this.getPostsRecursively(
            post?.childrenPost?.[0]?.id,
            false,
            orgId,
            false
          )
        : []),
    ];
  }

  async getPosts(orgId: string, query: GetPostsDto) {
    return this._postRepository.getPosts(orgId, query);
  }

  async getPostsMinified(orgId: string, query: GetPostsDto) {
    return minifyPosts({
      posts: await this._postRepository.getPosts(orgId, query),
    });
  }

  async getPostsList(orgId: string, query: GetPostsListDto) {
    return minifyPostsList(
      await this._postRepository.getPostsList(orgId, query)
    );
  }

  async updateMedia(
    orgId: string,
    id: string,
    imagesList: any[],
    convertToJPEG = false
  ) {
    try {
      const resolved = await this._mediaService.resolvePostMediaV1(orgId, imagesList || []);
      let imageUpdateNeeded = resolved.changed;
      const getImageList = await Promise.all(
        resolved.items
          .map((m) => {
            return {
              ...m,
              url:
                m.path.indexOf('http') === -1
                  ? process.env.FRONTEND_URL +
                    '/' +
                    process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY +
                    m.path
                  : m.path,
              type: 'image',
              path:
                m.path.indexOf('http') === -1
                  ? process.env.UPLOAD_DIRECTORY + m.path
                  : m.path,
            };
          })
          .map(async (m) => {
            if (!convertToJPEG) {
              return m;
            }

            if (hasExtension(m.path, 'png')) {
              imageUpdateNeeded = true;
              const imageBuffer = await this._mediaService.readPostImageV1(m.path);

              // Use sharp to get the metadata of the image
              const buffer = await sharp(imageBuffer)
                .jpeg({ quality: 100 })
                .toBuffer();

              const { path, originalname } = await this.storage.uploadFile({
                buffer,
                mimetype: 'image/jpeg',
                size: buffer.length,
                path: '',
                fieldname: '',
                destination: '',
                stream: new Readable(),
                filename: '',
                originalname: '',
                encoding: '',
              });

              return {
                ...m,
                name: originalname,
                url:
                  path.indexOf('http') === -1
                    ? process.env.FRONTEND_URL +
                      '/' +
                      process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY +
                      path
                    : path,
                type: 'image',
                path:
                  path.indexOf('http') === -1
                    ? process.env.UPLOAD_DIRECTORY + path
                    : path,
              };
            }

            return m;
          })
      );

      if (imageUpdateNeeded) {
        await this._postRepository.updateImages(
          id,
          JSON.stringify(getImageList)
        );
      }

      return getImageList;
    } catch (err: any) {
      throw new BadRequestException('Media is unavailable or does not belong to this workspace');
    }
  }

  async getPostGroupDebugExport(orgId: string, group: string) {
    const loadAll = await this._postRepository.getPostsByGroup(orgId, group);
    const errors = await this._postRepository.getErrorsByPostIds(
      loadAll.map((p) => p.id)
    );
    const posts = this.arrangePostsByGroup(loadAll, undefined);
    const rootPost = posts[0] as any;

    return {
      type: 'draft' as const,
      shortLink: false,
      date: rootPost.publishDate.toISOString(),
      tags:
        rootPost.tags?.map((t: any) => ({
          value: t.tag.id,
          label: t.tag.name,
        })) || [],
      posts: [
        {
          integration: { id: 'REPLACE_WITH_LOCAL_INTEGRATION_ID' },
          group: rootPost.group,
          settings: JSON.parse(rootPost.settings || '{}'),
          value: posts.map((post) => ({
            content: post.content,
            image: JSON.parse(post.image || '[]'),
            delay: post.delay || 0,
          })),
        },
      ],
      _debug: {
        providerIdentifier: rootPost.integration?.providerIdentifier,
        providerName: rootPost.integration?.name,
        state: rootPost.state,
        error: rootPost.error,
        errors: errors.map((e) => ({
          message: e.message,
          platform: e.platform,
          body: e.body,
          createdAt: e.createdAt,
        })),
        originalGroup: group,
        originalPublishDate: rootPost.publishDate,
        exportedAt: new Date().toISOString(),
      },
    };
  }

  async getPostsByGroup(orgId: string, group: string) {
    const convertToJPEG = false;
    const loadAll = await this._postRepository.getPostsByGroup(orgId, group);
    const posts = this.arrangePostsByGroup(loadAll, undefined);

    return {
      group: posts?.[0]?.group,
      posts: await Promise.all(
        (posts || []).map(async (post) => ({
          ...post,
          image: await this.updateMedia(
            orgId,
            post.id,
            JSON.parse(post.image || '[]'),
            convertToJPEG
          ),
        }))
      ),
      integrationPicture: posts[0]?.integration?.picture,
      integration: posts[0].integrationId,
      settings: JSON.parse(posts[0].settings || '{}'),
    };
  }

  getPostGroupProviderIdentifiers(orgId: string, group: string) {
    return this._postRepository.getPostGroupProviderIdentifiers(orgId, group);
  }

  arrangePostsByGroup(all: any, parent?: string): PostWithConditionals[] {
    const findAll = all
      .filter((p: any) =>
        !parent ? !p.parentPostId : p.parentPostId === parent
      )
      .map(({ integration, ...all }: any) => ({
        ...all,
        ...(!parent ? { integration } : {}),
      }));

    return [
      ...findAll,
      ...(findAll.length
        ? findAll.flatMap((p: any) => this.arrangePostsByGroup(all, p.id))
        : []),
    ];
  }

  async getPost(orgId: string, id: string, convertToJPEG = false) {
    const posts = await this.getPostsRecursively(id, true, orgId, true);
    const list = {
      group: posts?.[0]?.group,
      posts: await Promise.all(
        (posts || []).map(async (post) => ({
          ...post,
          image: await this.updateMedia(
            orgId,
            post.id,
            JSON.parse(post.image || '[]'),
            convertToJPEG
          ),
        }))
      ),
      integrationPicture: posts[0]?.integration?.picture,
      integration: posts[0].integrationId,
      settings: JSON.parse(posts[0].settings || '{}'),
      /**
       * Состояние проверки подтверждений — рядом с постом, а не только внутри
       * его строк: окно поста читает его при открытии, чтобы знать, показывать
       * ли кнопку «Подтверждения проверены» или уже дату решения
       * (`content-factory-next-fn33.28.1`).
       */
      contentContextReviewedAt:
        (posts[0] as any)?.contentContextReviewedAt ?? null,
      contentContextReviewedById:
        (posts[0] as any)?.contentContextReviewedById ?? null,
    };

    return list;
  }

  /**
   * «Подтверждения проверены» для поста с контекстом: явное решение человека,
   * после которого пост можно ставить в план и публиковать.
   */
  async markContentContextReviewed(orgId: string, id: string, userId: string) {
    const reviewed = await this._postRepository.markContentContextReviewed(
      orgId,
      id,
      userId
    );
    return {
      contentContextReviewedAt:
        reviewed.contentContextReviewedAt?.toISOString?.() ??
        reviewed.contentContextReviewedAt,
      contentContextReviewedById: reviewed.contentContextReviewedById,
    };
  }

  async getOldPosts(orgId: string, date: string) {
    return this._postRepository.getOldPosts(orgId, date);
  }

  public async updateTags<T extends Pick<Post, 'id' | 'content'>>(orgId: string, post: T[]): Promise<T[]> {
    const plainText = JSON.stringify(post);
    const extract = Array.from(
      plainText.match(/\(post:[a-zA-Z0-9-_]+\)/g) || []
    );
    if (!extract.length) {
      return post;
    }

    const ids = (extract || []).map((e) =>
      e.replace('(post:', '').replace(')', '')
    );
    const urls = await this._postRepository.getPostUrls(orgId, ids);
    const newPlainText = ids.reduce((acc, value) => {
      const findUrl = urls?.find?.((u) => u.id === value)?.releaseURL || '';
      return acc.replace(
        new RegExp(`\\(post:${value}\\)`, 'g'),
        findUrl.split(',')[0]
      );
    }, plainText);

    return this.updateTags(orgId, JSON.parse(newPlainText) as T[]);
  }

  public async checkInternalPlug(
    integration: Integration,
    orgId: string,
    id: string,
    settings: any
  ) {
    const plugs = Object.entries(settings).filter(([key]) => {
      return key.indexOf('plug-') > -1;
    });

    if (plugs.length === 0) {
      return [];
    }

    const parsePlugs = plugs.reduce((all, [key, value]) => {
      const [_, name, identifier] = key.split('--');
      all[name] = all[name] || { name };
      all[name][identifier] = value;
      return all;
    }, {} as any);

    const list: {
      name: string;
      integrations: { id: string }[];
      delay: string;
      active: boolean;
    }[] = Object.values(parsePlugs);

    return (list || []).flatMap((trigger) => {
      return (trigger?.integrations || []).flatMap((int) => ({
        type: 'internal-plug',
        post: id,
        originalIntegration: integration.id,
        integration: int.id,
        plugName: trigger.name,
        orgId: orgId,
        delay: +trigger.delay,
        information: trigger,
      }));
    });
  }

  public async checkPlugs(
    orgId: string,
    providerName: string,
    integrationId: string
  ) {
    const loadAllPlugs = this._integrationManager.getAllPlugs();
    const getPlugs = await this._integrationService.getPlugs(
      orgId,
      integrationId
    );

    const currentPlug = loadAllPlugs.find((p) => p.identifier === providerName);

    return getPlugs
      .filter((plug) => {
        return currentPlug?.plugs?.some(
          (p: any) => p.methodName === plug.plugFunction
        );
      })
      .map((plug) => {
        const runPlug = currentPlug?.plugs?.find(
          (p: any) => p.methodName === plug.plugFunction
        )!;
        return {
          type: 'global',
          plugId: plug.id,
          delay: runPlug.runEveryMilliseconds,
          totalRuns: runPlug.totalRuns,
        };
      });
  }

  async deletePost(orgId: string, group: string, publicApi = false) {
    const post = await this._postRepository.deletePost(orgId, group, publicApi);

    if (post?.id) {
      try {
        const workflows = this._temporalService.client
          .getRawClient()
          ?.workflow.list({
            query: `postId="${post.id}" AND ExecutionStatus="Running"`,
          });

        for await (const executionInfo of workflows) {
          try {
            const workflow =
              await this._temporalService.client.getWorkflowHandle(
                executionInfo.workflowId
              );
            if (
              workflow &&
              (await workflow.describe()).status.name !== 'TERMINATED'
            ) {
              await workflow.terminate();
            }
          } catch (err) {}
        }
      } catch (err) {}
    }

    return { error: true };
  }

  /** Root post ids of one channel, not deleted (review W3-19 P3-1, P3-8). */
  async channelPostIds(orgId: string, integrationId: string): Promise<string[]> {
    const roots = await this._postRepository.channelRootPosts(orgId, integrationId);
    return roots.map((root: { id: string }) => root.id);
  }

  /**
   * Deletes one channel's posts, only that channel's (review W3-19 P2-1),
   * then stops the publishing workflow of each deleted root post. The rows
   * are marked first, so a workflow that fires before it is stopped finds
   * its post deleted (`post-fire-guard.ts`). Stopping is not awaited, as
   * the door never waited for it: the channel goes at once.
   */
  async deleteChannelPosts(orgId: string, integrationId: string): Promise<string[]> {
    const roots = await this._postRepository.deleteChannelPosts(orgId, integrationId);
    void (async () => {
      for (const postId of roots) {
        await this.stopPostWorkflows(postId);
      }
    })();
    return roots;
  }

  async countPostsFromDay(orgId: string, date: Date) {
    return this._postRepository.countPostsFromDay(orgId, date);
  }

  async getPostByForWebhookId(id: string) {
    const posts = await this._postRepository.getPostByForWebhookId(id);
    // Recorded legacy activities retain their array contract. Restricted
    // provider rows cannot enter their outgoing payload, even by a known ID.
    return posts.filter((post) => !isYouTubeDataRestricted(post.integration.providerIdentifier));
  }

  async getPostForWebhookV108(id: string, orgId: string, integrationId: string) {
    const post = await this._postRepository.getPostForWebhookV108(id, orgId, integrationId);
    // The pinned activity already treats an unavailable post as skipped and
    // does not deliver any request. Preserve that existing contract.
    return isYouTubeDataRestricted(post?.integration.providerIdentifier) ? null : post;
  }

  async startWorkflow(
    taskQueue: string,
    postId: string,
    orgId: string,
    state: State
  ): Promise<boolean> {
    await this.stopPostWorkflows(postId);

    if (state === 'DRAFT') {
      return true;
    }

    try {
      await this._temporalService.client
        .getRawClient()
        ?.workflow.start('postWorkflowV110', {
          workflowId: `post_${postId}`,
          taskQueue: 'main',
          workflowIdConflictPolicy: 'TERMINATE_EXISTING',
          args: [
            {
              taskQueue: taskQueue,
              postId: postId,
              organizationId: orgId,
            },
          ],
          typedSearchAttributes: new TypedSearchAttributes([
            {
              key: postIdSearchParam,
              value: postId,
            },
            {
              key: organizationId,
              value: orgId,
            },
          ]),
        });
      return true;
    } catch (err) {
      console.error(
        `Post workflow did not start for post ${postId}: ${describeWorkflowError(err)}`
      );
      return false;
    }
  }

  /**
   * Stop every publishing workflow of this post (`97dq.57`, correctness
   * review F2).
   *
   * First by its fixed id `post_<id>`: that does not depend on the visibility
   * store, which lags right after a start, so a post taken off the queue a
   * second after it was queued is still stopped. Then by the search attribute,
   * which also finds the repeat-post children (`post_<id>_<suffix>`). A
   * workflow that is already closed answers «not found» — the expected case,
   * not logged. Every other failure is logged, never silently dropped; the
   * publish activity re-checks the post's state at fire time anyway
   * (`post-fire-guard.ts`).
   */
  private async stopPostWorkflows(postId: string) {
    try {
      await this._temporalService.client
        .getRawClient()
        ?.workflow.getHandle(`post_${postId}`)
        .terminate('post left the queue');
    } catch (err) {
      if (!isWorkflowNotFound(err)) {
        console.error(
          `Post workflow post_${postId} was not terminated: ${describeWorkflowError(err)}`
        );
      }
    }
    try {
      const workflows = this._temporalService.client
        .getRawClient()
        ?.workflow.list({
          query: `postId="${postId}" AND ExecutionStatus="Running"`,
        });
      if (!workflows) return;
      for await (const executionInfo of workflows) {
        try {
          const workflow = await this._temporalService.client.getWorkflowHandle(
            executionInfo.workflowId
          );
          if (
            workflow &&
            (await workflow.describe()).status.name !== 'TERMINATED'
          ) {
            await workflow.terminate();
          }
        } catch (err) {
          if (!isWorkflowNotFound(err)) {
            console.error(
              `Post workflow ${executionInfo.workflowId} was not terminated: ${describeWorkflowError(err)}`
            );
          }
        }
      }
    } catch (err) {
      console.error(
        `Post workflows of ${postId} could not be listed: ${describeWorkflowError(err)}`
      );
    }
  }

  /**
   * Server-side validation that used to live on the client (`checkValidity` +
   * the manage modal loop). Runs the provider's settings DTO validation, the
   * provider `checkValidity` (media rules) and the empty-content / too-long
   * character checks. Returns one result per post so the frontend can show the
   * same toasts it did before — and so `/posts` can refuse to create invalid
   * posts.
   */
  async validatePosts(
    orgId: string,
    posts: Array<{
      integration: { id: string };
      value: Array<{
        content?: string;
        image?: Array<{ path: string; thumbnail?: string }>;
      }>;
      settings?: any;
    }>
  ) {
    return Promise.all(
      (posts || []).map(async (post) => {
        const integration = await this._integrationService.getIntegrationById(
          orgId,
          post?.integration?.id
        );

        if (!integration) {
          throw new BadRequestException(
            `Integration with id ${post?.integration?.id} not found`
          );
        }

        const provider = this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        );

        let additionalSettings: any[] = [];
        try {
          additionalSettings = JSON.parse(
            integration.additionalSettings || '[]'
          );
        } catch {
          additionalSettings = [];
        }

        const settings = post.settings || {};
        const media = (post.value || []).map((p) => p.image || []);

        // Settings DTO validation — mirrors the client `form.trigger()`.
        let valid = true;
        let settingsError = '';
        if (provider?.dto) {
          const instance = plainToInstance(provider.dto, settings, {
            enableImplicitConversion: false,
          });
          const validationErrors = await validate(instance as object, {
            skipMissingProperties: false,
          });
          settingsError = this.firstValidationError(validationErrors);
          valid = validationErrors.length === 0;
        }

        // Provider-specific media validation (the old client `checkValidity`).
        let errors: string | true = true;
        try {
          errors = await provider.checkValidity(
            media,
            settings,
            additionalSettings
          );
        } catch (err: any) {
          errors = err?.message || 'Invalid media';
        }

        const maximumCharacters = provider.maxLength(additionalSettings);
        const isX = integration.providerIdentifier === 'x';

        const emptyContent = (post.value || []).some((a) => {
          const strip = stripHtmlValidation('normal', a.content || '', true);
          const length = isX ? weightedLength(strip) : strip.length;
          return length === 0 && (a.image || []).length === 0;
        });

        const tooLong = (post.value || []).some((a) => {
          const strip = stripHtmlValidation('normal', a.content || '', true);
          const weighted = isX ? weightedLength(strip) : strip.length;
          const totalCharacters =
            weighted > strip.length ? weighted : strip.length;
          return totalCharacters > (maximumCharacters || 1000000);
        });

        return {
          id: integration.id,
          identifier: integration.providerIdentifier,
          name: integration.name,
          valid,
          settingsError,
          errors,
          emptyContent,
          tooLong,
          maximumCharacters,
        };
      })
    );
  }

  /** Returns the first class-validator message (incl. nested children), or ''. */
  private firstValidationError(errors: any[]): string {
    for (const e of errors || []) {
      if (e?.constraints) {
        return Object.values(e.constraints as Record<string, string>)[0] || '';
      }
      const child = e?.children?.length
        ? this.firstValidationError(e.children)
        : '';
      if (child) {
        return child;
      }
    }
    return '';
  }

  async createPost(
    orgId: string,
    body: CreatePostDto,
    creationMethod: CreationMethod,
    options?: { createOnly?: true; publicApi?: true }
  ): Promise<any[]> {
    const postList = [];
    for (const post of body.posts) {
      const provider = this._integrationManager.getSocialIntegration(
        (post.settings as any)?.__type
      );
      const removeLinks = !!provider?.stripLinks?.();

      const messages = (post.value || []).map((p) => p.content);
      // Preserve editable raw URLs on uncommitted drafts; only shorten when scheduling or publishing,
      // and never shorten on platforms that strip links out anyway.
      const shouldShortenNow =
        Boolean(body.shortLink) && body.type !== 'draft' && !removeLinks;
      const updateContent = !shouldShortenNow
        ? messages
        : await this._shortLinkService.convertTextToShortLinks(
            orgId,
            messages,
            { integrationId: post.integration.id }
          );

      post.value = (post.value || []).map((p, i) => ({
        ...p,
        content: removeLinks ? stripLinks(updateContent[i]) : updateContent[i],
      }));

      const write = (tx?: any) =>
        this._postRepository.createOrUpdatePost(
          body.type,
          orgId,
          body.type === 'now' ? dayjs().format('YYYY-MM-DDTHH:mm:00') : body.date,
          post,
          body.tags,
          creationMethod,
          body.inter,
          tx,
          options
        );
      // The editor saving an existing Content Factory variant into the queue
      // goes through the one-queue rule of its piece (`97dq.67`).
      const queues = body.type === 'schedule' || body.type === 'now';
      const existing = (post.value || [])
        .map((item) => item.id)
        .filter((id): id is string => !!id);
      const { posts } =
        queues && existing.length && !options?.createOnly
          ? await this.gatedQueueWrite(orgId, existing, write, options?.publicApi)
          : await write();

      if (!posts?.length) {
        return [] as any[];
      }

      if (body.type !== 'update') {
        this.startWorkflow(
          post.settings.__type.split('-')[0].toLowerCase(),
          posts[0].id,
          orgId,
          posts[0].state
        ).catch((err) => {});
      }

      /**
       * Что человек исправил в том, что предложил продукт.
       *
       * После сохранения и в стороне от него: правка это материал для будущего
       * замера порога, и пост, который не удалось записать в эту таблицу,
       * обязан быть отправлен как ни в чём не бывало. Ни на генерацию, ни на
       * порог она пока не влияет — `content-factory-next-pl1.32` держит этот
       * порядок намеренно.
       */
      this.recordVoiceEdit(orgId, posts[0].id, post.value).catch(() => {});

      const richTelegramHtml = (post.settings as any)?.telegramRichLayout?.html;
      await Promise.resolve(
        this._shortLinkService?.bindTrackedLinksInPostTexts?.(orgId, {
          postId: posts[0].id,
          integrationId: post.integration.id,
          texts: [
            ...(post.value || []).map((item) => item.content),
            ...(typeof richTelegramHtml === 'string' ? [richTelegramHtml] : []),
          ],
        })
      ).catch(() => {});

      postList.push({
        postId: posts[0].id,
        integration: post.integration.id,
      });
    }

    return postList;
  }

  /**
   * Пара «что предложили — что отправили», одной строкой на сохранение.
   *
   * Ветка склеивается так же, как её меряет проверка текста над формой: один
   * черновик, один отправленный текст, одно наблюдение. Разложив ветку на
   * куски, продукт посчитал бы длинный пост за пять коротких.
   */
  private async recordVoiceEdit(
    orgId: string,
    postId: string,
    value: CreatePostDto['posts'][number]['value']
  ): Promise<void> {
    if (!this._voiceEdits) return;
    const sent = (value || [])
      .map((one) => (one.content || '').trim())
      .filter(Boolean)
      .join('\n\n');
    if (!sent) return;
    await this._voiceEdits.recordFromPost(orgId, postId, sent);
  }

  async separatePosts(orgId: string, content: string, len: number) {
    return this._openaiService.separatePosts(orgId, content, len);
  }

  async changeState(id: string, state: State, err?: any, body?: any) {
    return this._postRepository.changeState(id, state, err, body);
  }

  /**
   * Bring the publishing workflow in line with the post as the database has
   * it now (`97dq.57`, review N2): a live `QUEUE` post gets its workflow
   * (re)started under `post_<id>`, anything else has its workflows stopped.
   * Callers write the state first — under their own short lock — and call
   * this after committing, so no database lock is held across Temporal.
   */
  async syncPostWorkflow(
    orgId: string,
    id: string
  ): Promise<'started' | 'stopped' | 'failed'> {
    let result = await this.syncPostWorkflowOnce(orgId, id);
    // The state may have changed while Temporal answered (a person unscheduled
    // or queued the post). One more pass, bounded, brings the workflow in line
    // with what the database says now.
    const after = await this._postRepository.getPostById(id, orgId);
    const queuedNow = !!after && !after.deletedAt && after.state === 'QUEUE';
    if (queuedNow !== (result !== 'stopped')) {
      result = await this.syncPostWorkflowOnce(orgId, id);
    }
    return result;
  }

  private async syncPostWorkflowOnce(
    orgId: string,
    id: string
  ): Promise<'started' | 'stopped' | 'failed'> {
    const post = await this._postRepository.getPostById(id, orgId);
    const queued = !!post && !post.deletedAt && post.state === 'QUEUE';
    try {
      const ok = await this.startWorkflow(
        (post?.integration?.providerIdentifier || '').split('-')[0].toLowerCase(),
        id,
        orgId,
        queued ? 'QUEUE' : 'DRAFT'
      );
      return queued ? (ok ? 'started' : 'failed') : 'stopped';
    } catch (err) {
      console.error(
        `Post ${id} workflow sync failed: ${describeWorkflowError(err)}`
      );
      return queued ? 'failed' : 'stopped';
    }
  }

  /** The state a workflow activity reads before it writes its own (`97dq.57`). */
  async getPostStateForWorkflow(id: string) {
    const post = await this._postRepository.getPostById(id);
    return post ? { state: post.state as string } : null;
  }

  /**
   * A queue write under the CF one-queue gate. The lock, the check and the
   * write share one transaction, so a gate timeout rolls the write back. Any
   * failure other than the refusal itself still brings the workflows in line
   * with the database (review F1): a QUEUE post never stays without one.
   * A refused write (`CF_QUEUE_BUSY`, or `POST_STATE_CHANGED` from the
   * conditional write) changed nothing, so it touches no workflow (`kcxz.38`,
   * review P3-1): re-syncing a post published in the window would stop the
   * workflow that is still finishing its publish.
   */
  private async gatedQueueWrite<T>(
    orgId: string,
    ids: string[],
    write: (tx?: any) => Promise<T>,
    publicApi = false
  ): Promise<T> {
    try {
      return await this._postRepository.withCfQueueGate(orgId, ids, write);
    } catch (err: any) {
      if (!REFUSED_QUEUE_WRITE.has(err?.code)) {
        await Promise.all(
          ids.map(async (one) => {
            if (publicApi && isYouTubeDataRestricted('youtube')) {
              const post = await this._postRepository.getPostById(one, orgId).catch(() => null);
              if (!post || isYouTubeDataRestricted(post.integration.providerIdentifier)) return;
            }
            await this.syncPostWorkflow(orgId, one).catch(() => undefined);
          })
        );
      }
      throw err;
    }
  }

  async changePostStatus(
    orgId: string,
    id: string,
    status: 'draft' | 'schedule',
    publicApi = false
  ) {
    const getPostById = await this._postRepository.getPostById(id, orgId);
    if (!getPostById) {
      throw new BadRequestException('Post not found');
    }
    if (publicApi && isYouTubeDataRestricted(getPostById.integration.providerIdentifier)) {
      throw new NotFoundException('Post not found');
    }

    const state: State = status === 'draft' ? 'DRAFT' : 'QUEUE';
    // Into the queue only by the one-queue rule of a CF piece (`97dq.67`): the
    // public `PUT /posts/:id/status` and any other caller alike. The decision
    // is taken under the channel lock, not from the state read above (review
    // F2): a post read as QUEUE may have been unqueued by a pieces path since.
    if (state === 'QUEUE') {
      await this.gatedQueueWrite(orgId, [id], (tx) =>
        this._postRepository.changeState(id, state, undefined, undefined, tx, publicApi), publicApi
      );
    } else {
      await this._postRepository.changeState(id, state, undefined, undefined, undefined, publicApi);
    }

    // Whether the publishing workflow really started: a queue the calendar
    // shows but Temporal never runs would say «в очереди» and publish nothing
    // (`97dq.57`, review F7). Callers that care read `workflow`.
    let workflow: 'started' | 'stopped' | 'failed' = 'failed';
    try {
      const started = await this.startWorkflow(
        getPostById.integration.providerIdentifier.split('-')[0].toLowerCase(),
        getPostById.id,
        orgId,
        state
      );
      workflow = state === 'DRAFT' ? 'stopped' : started ? 'started' : 'failed';
    } catch (err) {
      console.error(
        `Post ${id} workflow update failed after state ${state}: ${describeWorkflowError(err)}`
      );
    }

    return { id, state, workflow };
  }

  /**
   * `movableFrom` is the set of states a `schedule` move may start from
   * (`kcxz.30`, review F11). By default only a queued post or a draft moves:
   * `schedule` writes QUEUE, and a post that was published or failed must not
   * be put back into the queue by a caller that thought it was still queued.
   * The calendar route widens it to the upstream «Reschedule the post» choice
   * the person makes on a published or failed card. Either way the write is
   * conditional on the state read here, so a post that moved on between this
   * read and the write is refused with `POST_STATE_CHANGED` (409).
   */
  async changeDate(
    orgId: string,
    id: string,
    date: string,
    action: 'schedule' | 'update' = 'schedule',
    movableFrom: readonly State[] = ['QUEUE', 'DRAFT']
  ) {
    const getPostById = await this._postRepository.getPostById(id, orgId);
    if (!getPostById) {
      const error: any = new Error(
        'This post was not found. It may have already been deleted.'
      );
      error.code = 'POST_NOT_FOUND';
      error.status = 404;
      throw error;
    }

    const readState = getPostById.state as State;
    if (action === 'schedule' && !movableFrom.includes(readState)) {
      const error: any = new Error(
        'This post is no longer scheduled or a draft (it may have just been published). Nothing was moved.'
      );
      error.code = 'POST_STATE_CHANGED';
      error.status = 409;
      throw error;
    }

    // schedule: Set status to QUEUE and change date (reschedule the post)
    // update: Just change the date without changing the status
    // A person's move of a queued CF variant is the person's choice
    // (`kcxz.56`): the gate hands `tx` only for a CF variant, and on it the
    // autopilot label comes off together with the move.
    const write = async (tx?: any) => {
      const saved = await this._postRepository.changeDate(
        orgId,
        id,
        date,
        readState === 'DRAFT',
        action,
        tx,
        action === 'schedule' ? readState : undefined
      );
      if (tx) await this._postRepository.personQueued(orgId, id, tx);
      return saved;
    };
    // `schedule` writes QUEUE for anything that is not a draft; for a CF
    // variant that goes through its piece's one-queue rule (`97dq.67`). A post
    // read as QUEUE is gated too (review F2): whether a sibling took the queue
    // meanwhile is decided under the lock.
    const queues = action === 'schedule' && readState !== 'DRAFT';
    const newDate = queues
      ? await this.gatedQueueWrite(orgId, [id], write)
      : await write();

    if (action === 'schedule') {
      try {
        await this.startWorkflow(
          getPostById.integration.providerIdentifier
            .split('-')[0]
            .toLowerCase(),
          getPostById.id,
          orgId,
          getPostById.state === 'DRAFT' ? 'DRAFT' : 'QUEUE'
        );
      } catch (err) {}
    }

    return newDate;
  }

  async generatePostsDraft(orgId: string, body: CreateGeneratedPostsDto) {
    const getAllIntegrations = (
      await this._integrationService.getIntegrationsList(orgId)
    ).filter((f) => !f.disabled && f.providerIdentifier !== 'reddit');

    // const posts = chunk(body.posts, getAllIntegrations.length);
    const allDates = dayjs()
      .isoWeek(body.week)
      .year(body.year)
      .startOf('isoWeek');

    const dates = [...new Array(7)].map((_, i) => {
      return allDates.add(i, 'day').format('YYYY-MM-DD');
    });

    const findTime = (): string => {
      const totalMinutes = Math.floor(Math.random() * 144) * 10;

      // Convert total minutes to hours and minutes
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;

      // Format hours and minutes to always be two digits
      const formattedHours = hours.toString().padStart(2, '0');
      const formattedMinutes = minutes.toString().padStart(2, '0');
      const randomDate =
        shuffle(dates)[0] + 'T' + `${formattedHours}:${formattedMinutes}:00`;

      if (dayjs(randomDate).isBefore(dayjs())) {
        return findTime();
      }

      return randomDate;
    };

    /**
     * Ссылка на источник, если она вообще есть.
     *
     * `content-factory-next-fn33.137`: хвостовая коробка со ссылкой
     * дописывалась всегда, и у черновика без источника рядом с русским текстом
     * оказывался второй пост «Check out the full story here:» с пустой
     * строкой вместо адреса — по посту на тему лишним. Пустая ссылка это не
     * ссылка, поэтому и хвоста тогда нет.
     */
    const sourceLink = String(body.postId || body.url || '').trim();

    for (const integration of getAllIntegrations) {
      /**
       * Язык хвоста — язык канала, а не языка того, кто нажал кнопку.
       *
       * Эту строку читают подписчики канала, и она стоит внутри его же ветки
       * поста. `contentLanguage` — то самое поле, которым канал отвечает на
       * вопрос «на каком языке здесь пишут».
       */
      const linkLead = translateBackendString(
        'generated_draft_source_link',
        resolveBackendLocale(integration.contentLanguage)
      );
      for (const toPost of body.posts) {
        const group = makeId(10);
        const randomDate = findTime();

        await this.createPost(
          orgId,
          {
            type: 'draft',
            date: randomDate,
            order: '',
            shortLink: false,
            tags: [],
            posts: [
              {
                group,
                integration: {
                  id: integration.id,
                },
                settings: {
                  __type: integration.providerIdentifier as any,
                  title: '',
                  tags: [],
                  subreddit: [],
                },
                value: [
                  ...toPost.list.map((l) => ({
                    id: '',
                    content: l.post,
                    delay: 0,
                    image: [],
                  })),
                  ...(sourceLink
                    ? [
                        {
                          id: '',
                          delay: 0,
                          content: `${linkLead}\n${sourceLink}`,
                          image: [],
                        },
                      ]
                    : []),
                ],
              },
            ],
          },
          'WEB'
        );
      }
    }
  }

  findAllExistingCategories() {
    return this._postRepository.findAllExistingCategories();
  }

  findAllExistingTopicsOfCategory(category: string) {
    return this._postRepository.findAllExistingTopicsOfCategory(category);
  }

  findPopularPosts(category: string, topic?: string) {
    return this._postRepository.findPopularPosts(category, topic);
  }

  async findFreeDateTime(orgId: string, integrationId?: string) {
    let findTimes: number[];
    try {
      findTimes = await this._integrationService.findFreeDateTime(
        orgId,
        integrationId
      );
    } catch (error) {
      // The existing integration reader parses stored JSON and maps its rows.
      // Broken JSON/list shapes are validation refusals, not endless scans.
      if (error instanceof SyntaxError || error instanceof TypeError) {
        throw new BadRequestException('Invalid posting times.');
      }
      throw error;
    }
    if (
      !Array.isArray(findTimes) ||
      !findTimes.length ||
      !Array.from(findTimes).every(
        (time) => Number.isInteger(time) && time >= 0 && time < 24 * 60
      )
    ) {
      throw new BadRequestException(
        'Posting times must contain whole UTC-day minutes between 0 and 1439.'
      );
    }
    return this.findFreeDateTimeRecursive(
      orgId,
      findTimes,
      dayjs.utc().startOf('day')
    );
  }

  async createPopularPosts(post: {
    category: string;
    topic: string;
    content: string;
    hook: string;
  }) {
    return this._postRepository.createPopularPosts(post);
  }

  private async findFreeDateTimeRecursive(
    orgId: string,
    times: number[],
    date: dayjs.Dayjs,
    dayOffset = 0
  ): Promise<string> {
    const list = await this._postRepository.getPostsCountsByDates(
      orgId,
      times,
      date
    );

    if (!list.length) {
      if (dayOffset >= FREE_SLOT_HORIZON_DAYS) {
        throw new BadRequestException(
          'No free posting time is available within the next 366 UTC days.'
        );
      }
      return this.findFreeDateTimeRecursive(
        orgId,
        times,
        date.add(1, 'day'),
        dayOffset + 1
      );
    }

    const num = list.reduce<null | number>((prev, curr) => {
      if (prev === null || prev > curr) {
        return curr;
      }
      return prev;
    }, null) as number;

    return date.clone().add(num, 'minutes').format('YYYY-MM-DDTHH:mm:00');
  }

  getComments(postId: string) {
    return this._postRepository.getComments(postId);
  }

  getTags(orgId: string) {
    return this._postRepository.getTags(orgId);
  }

  createTag(orgId: string, body: CreateTagDto) {
    return this._postRepository.createTag(orgId, body);
  }

  editTag(id: string, orgId: string, body: CreateTagDto) {
    return this._postRepository.editTag(id, orgId, body);
  }

  deleteTag(id: string, orgId: string) {
    return this._postRepository.deleteTag(id, orgId);
  }

  createComment(
    orgId: string,
    userId: string,
    postId: string,
    comment: string
  ) {
    return this._postRepository.createComment(orgId, userId, postId, comment);
  }

  async getProductionAnalytics(
    orgId: string,
    days: number,
    integrationId?: string,
    now = new Date(),
    excludeRestricted = false
  ) {
    const { from, to } = productionAnalyticsWindow(days, now);
    const posts = await this._postRepository.getProductionAnalyticsPosts(
      orgId,
      from,
      to,
      integrationId,
      ...(excludeRestricted ? [true] as const : [])
    );

    return {
      period: {
        days,
        from: from.toISOString(),
        to: to.toISOString(),
      },
      integrationId: integrationId || null,
      ...calculateProductionAnalytics(posts),
    };
  }

  /**
   * The plan ahead (`97dq.59`, counts since `97dq.73`): read-only, this
   * organisation only. The window reaches 8 days back for «вышло за 7 дней»
   * and has no end: «Постов впереди» and «План до» count the whole future,
   * not the 60-day streak horizon (second review, item 3). The rows are four
   * small columns of this organisation's live future posts.
   */
  async getPlanAhead(
    orgId: string,
    query: { integrationIds?: string; timeZone?: string },
    now = new Date()
  ) {
    const ids = (query.integrationIds || '')
      .split(',')
      .map((one) => one.trim())
      .filter(Boolean)
      .slice(0, 200);
    const day = 24 * 60 * 60 * 1000;
    const from = new Date(now.getTime() - 8 * day);
    const [posts, channels] = await Promise.all([
      this._postRepository.getPlanAheadPosts(orgId, from, null, ids),
      this._postRepository.getPlanAheadChannels(orgId, ids),
    ]);
    return calculatePlanAhead({
      posts,
      channels,
      now,
      timeZone: planAheadTimeZone(query.timeZone),
    });
  }

  async cancelStandalonePost(
    orgId: string,
    postId: string,
    options: { keepAsDraft?: boolean; now?: Date } = {}
  ) {
    const result = await this._postRepository.cancelStandalonePost(orgId, postId, options);
    await this.stopPostWorkflows(postId);
    return result;
  }

  async rescheduleStandalonePost(
    orgId: string,
    postId: string,
    publishDateIso: string
  ) {
    const result = await this._postRepository.rescheduleStandalonePost(orgId, postId, publishDateIso);
    if (result.post?.state === 'QUEUE') {
      const synced = await this.syncPostWorkflow(orgId, postId);
      if (synced === 'failed') {
        const error: any = new Error(
          'Post schedule was updated in the database, but the scheduler job failed to sync. Check status and retry reschedule.'
        );
        error.code = 'POST_SCHEDULER_SYNC_FAILED';
        error.status = 503;
        throw error;
      }
    } else {
      await this.stopPostWorkflows(postId);
    }
    return result;
  }

  async editStandalonePost(
    orgId: string,
    postId: string,
    update: {
      rootContent: string;
      rootImages: unknown[];
      settings: Record<string, unknown>;
      firstComment?: { id: string; content: string } | null;
    }
  ) {
    const result = await this._postRepository.editStandalonePost(orgId, postId, update);
    const richTelegramHtml = (update.settings as any)?.telegramRichLayout?.html;
    await Promise.resolve(
      this._shortLinkService?.bindTrackedLinksInPostTexts?.(orgId, {
        postId,
        integrationId: result.post.integrationId,
        texts: [
          update.rootContent,
          ...(update.firstComment?.content ? [update.firstComment.content] : []),
          ...(typeof richTelegramHtml === 'string' ? [richTelegramHtml] : []),
        ],
      })
    ).catch(() => {});
    if (result.post?.state === 'QUEUE') {
      const synced = await this.syncPostWorkflow(orgId, postId);
      if (synced === 'failed') {
        const error: any = new Error(
          'Post changes were saved, but the scheduler job failed to sync. Check status and retry edit or reschedule.'
        );
        error.code = 'POST_SCHEDULER_SYNC_FAILED';
        error.status = 503;
        throw error;
      }
    }
    return result;
  }
}
