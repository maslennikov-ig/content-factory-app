import { isYouTubeDataRestricted } from '../../../integrations/youtube-data-policy';
import { integrationIdsFilter } from '@contentfactory/nestjs-libraries/dtos/posts/integration-ids';
import {
  PrismaRepository,
  PrismaTransaction,
} from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Post as PostBody } from '@contentfactory/nestjs-libraries/dtos/posts/create.post.dto';
import {
  APPROVED_SUBMIT_FOR_ORDER,
  CreationMethod,
  Post,
  Prisma,
  State,
} from '@prisma/client';
import { GetPostsDto } from '@contentfactory/nestjs-libraries/dtos/posts/get.posts.dto';
import { GetPostsListDto } from '@contentfactory/nestjs-libraries/dtos/posts/get.posts.list.dto';
import dayjs from 'dayjs';
import isoWeek from 'dayjs/plugin/isoWeek';
import weekOfYear from 'dayjs/plugin/weekOfYear';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import utc from 'dayjs/plugin/utc';
import { v4 as uuidv4 } from 'uuid';
import { CreateTagDto } from '@contentfactory/nestjs-libraries/dtos/posts/create.tag.dto';
import { safeErrorLedgerPayload } from '@contentfactory/nestjs-libraries/database/prisma/errors/error-ledger.payload';
/**
 * Статический импорт, не `await import()`: компилятор бэкенда переписывает
 * псевдоним `@contentfactory/...` в относительный путь только у статических
 * импортов, а строку внутри динамического оставляет как есть, и в сборке
 * модуль не находится — любой пост с контекстом падал на сохранении с 500
 * (`content-factory-next-fn33.28.7`). Страж:
 * `tests/backend-no-dynamic-alias-import.guard.test.cjs`.
 */
import {
  validateContentContextForDraft,
  writeContentContextDraftProvenance,
  type ContentContextDraftBindingV1,
} from '@contentfactory/nestjs-libraries/content-intelligence/context/content-context.finalize';
/**
 * Черновики вытесненных версий адаптации в календарь не попадают
 * (`content-factory-next-97dq.57`, I1): у заготовки в канале один держатель
 * слота. Строки не удаляются — их просто не показывают.
 */
import {
  markPersonQueued,
  supersededDraftPostIds,
  withForeignQueueGate,
} from '@contentfactory/nestjs-libraries/content-intelligence/pieces/adaptation-plan';
/**
 * Поиск по словам в списке постов (`content-factory-next-odb8.4.1`): тот же
 * разбор запроса, что у материалов и фактов, — каждое слово обязано
 * встретиться в тексте поста, регистр не важен. Сравнивается видимый текст,
 * а не разметка (`POST_VISIBLE_TEXT`).
 */
import { searchWords } from '@contentfactory/nestjs-libraries/content-intelligence/search-terms';
import type { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';

import { PublicationStoreV106, PublicationKeyV106 } from './publication-store.v106';
import { markPublicationUncertainV110, confirmPublicationV110, publicPublicationErrorV110 } from './publication-diagnostic.v110';
import type { PublicProviderDiagnosticV110 } from '../../../integrations/social/provider-error-diagnostic';
import type { PostResponse } from '@contentfactory/nestjs-libraries/integrations/social/social.integrations.interface';

dayjs.extend(isoWeek);
dayjs.extend(weekOfYear);
dayjs.extend(isSameOrAfter);
dayjs.extend(utc);

/**
 * Видимый текст поста из HTML редактора — для поиска по словам (ревью
 * пятнадцатого захода, F3). `content` хранится разметкой: `<p>`, `<strong>`,
 * `&nbsp;`. Искать по ней — значит находить почти всё по словам `p`,
 * `strong`, `nbsp` и не находить слово, разрезанное тегом
 * (`кан<strong>бан</strong>`).
 *
 * Три шага, в том же порядке в базе (`regexp_replace`) и в тесте (`RegExp`),
 * поэтому выражения записаны так, что читаются одинаково обоими движками:
 * - блочный тег или перенос строки — пробел: слова двух абзацев не слипаются;
 * - любой другой тег — пусто: слово, разрезанное строчным тегом, срастается;
 * - сущность (`&nbsp;`, `&amp;`, `&#171;`) — пробел: в словах запроса нет
 *   ничего, кроме букв и цифр, так что раскрывать сущности незачем.
 * Имена тегов и сущностей словами поста так не становятся никогда.
 */
export const POST_VISIBLE_TEXT = {
  blockTag:
    '</?(p|div|br|li|ul|ol|h[1-6]|blockquote|pre|tr|td|th|hr)(\\s[^>]*)?/?>',
  anyTag: '<[^>]*>',
  entity: '&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);',
} as const;

function repositoryError(code: string, status: number, message: string): never {
  const error: any = new Error(message);
  error.code = code;
  error.status = status;
  throw error;
}

export function parsePublicationJournalState(journal: unknown): {
  hasPending: boolean;
  hasConfirmed: boolean;
} {
  if (!journal || typeof journal !== 'object') {
    return { hasPending: false, hasConfirmed: false };
  }
  const attempts = (journal as { attempts?: unknown }).attempts;
  if (!Array.isArray(attempts)) {
    return { hasPending: false, hasConfirmed: false };
  }
  let hasPending = false;
  let hasConfirmed = false;
  for (const attempt of attempts) {
    const status = (attempt as { status?: unknown } | null)?.status;
    if (status === 'pending') hasPending = true;
    if (status === 'confirmed') hasConfirmed = true;
  }
  return { hasPending, hasConfirmed };
}

function parseSettingsObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export type StandaloneMutablePost = {
  id: string;
  state: string;
  parentPostId?: string | null;
  releaseId?: string | null;
  publishDate?: Date | string | null;
  deletedAt?: Date | string | null;
  settings?: string | null;
  publicationJournal?: unknown;
  contentDerivations?: Array<{ id?: string; contentPieceId?: string | null }>;
};

export function assertStandalonePostMutable<T extends StandaloneMutablePost>(
  post: T | null | undefined,
  options: { allowDeleted?: boolean; nowMs?: number } = {}
): asserts post is T {
  if (!post || post.parentPostId != null) {
    repositoryError('POST_NOT_FOUND', 404, 'Post was not found.');
  }
  if (Array.isArray(post.contentDerivations) && post.contentDerivations.length > 0) {
    repositoryError(
      'POST_MANAGED_BY_PIECE',
      409,
      'This post belongs to a content piece. Use the plan_* or adaptation_* tools instead.'
    );
  }
  const { hasPending, hasConfirmed } = parsePublicationJournalState(post.publicationJournal);
  if (post.state === 'PUBLISHED' || post.releaseId != null || hasConfirmed) {
    repositoryError(
      'POST_ALREADY_PUBLISHED',
      409,
      'This post has already been published and cannot be modified or cancelled.'
    );
  }
  if (hasPending) {
    repositoryError(
      'POST_IN_FLIGHT',
      409,
      'This post is currently publishing or has an uncertain delivery state; check status first.'
    );
  }
  if (post.deletedAt != null && !options.allowDeleted) {
    repositoryError(
      'POST_ALREADY_CANCELLED',
      409,
      'This post has already been cancelled and cannot be edited or rescheduled.'
    );
  }
  if (!post.deletedAt && post.state === 'QUEUE') {
    const settings = parseSettingsObject(post.settings);
    const meta = settings._cfMcpMeta as { mode?: unknown } | undefined;
    const nowMs = options.nowMs ?? Date.now();
    const publishMs = post.publishDate ? new Date(post.publishDate).getTime() : NaN;
    if (meta?.mode === 'publish_now' || (Number.isFinite(publishMs) && publishMs <= nowMs)) {
      repositoryError(
        'POST_IN_FLIGHT',
        409,
        'This post is already due or dispatching and cannot be modified or cancelled.'
      );
    }
  }
}

export type StandalonePostEditInput = {
  rootContent: string;
  rootImages: unknown[];
  settings: Record<string, unknown>;
  /** `undefined` preserves existing child comment, `null` removes it, object upserts it. */
  firstComment?: { id: string; content: string } | null;
};

@Injectable()
export class PostsRepository {
  private readonly _logger = new Logger(PostsRepository.name);

  constructor(
    private _post: PrismaRepository<'post'>,
    private _popularPosts: PrismaRepository<'popularPosts'>,
    private _comments: PrismaRepository<'comments'>,
    private _tags: PrismaRepository<'tags'>,
    private _tagsPosts: PrismaRepository<'tagsPosts'>,
    private _errors: PrismaRepository<'errors'>,
    private _transaction?: PrismaTransaction
  ) {}

  async isSocialFactoryPublication(organizationId: string, postId: string): Promise<boolean> {
    return !!await (this._post.model as any).socialFactoryRecord.findFirst({ where: { organizationId, kind: 'publication_binding', id: postId } });
  }

  /** Stable Content codes for provenance shown by authenticated calendar reads. */
  private async pieceOrigins(organizationId: string) {
    const rows = await (this._post.model as any).contentPiece.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, title: true },
    });
    return new Map<string, { id: string; code: string; title: string }>(
      rows.map((row: { id: string; title: string }, index: number) => [
        row.id,
        {
          id: row.id,
          code: `cnt-${String(index + 1).padStart(2, '0')}`,
          title: row.title,
        },
      ])
    );
  }

  private withPieceOrigin(
    post: any,
    origins: Map<string, { id: string; code: string; title: string }>,
    preserveId = false
  ) {
    const { contentDerivations, ...rest } = post;
    const derivation = contentDerivations?.[0];
    const contentPieceId = derivation?.contentPieceId ?? null;
    return {
      ...(preserveId ? { contentPieceId } : {}),
      ...rest,
      piece: (contentPieceId && origins.get(contentPieceId)) || null,
      // The channel plan mode the version was placed with (`97dq.57`). The
      // calendar reads a DRAFT with `reserve`/`autopilot` as «в плане»
      // (`97dq.59`); only the reads that select it carry it.
      ...(derivation && 'plan' in derivation
        ? { plan: derivation.plan ?? null }
        : {}),
    };
  }

  searchForMissingThreeHoursPosts() {
    return this._post.model.post.findMany({
      where: {
        integration: {
          refreshNeeded: false,
          inBetweenSteps: false,
          disabled: false,
          deletedAt: null,
        },
        publishDate: {
          gte: dayjs.utc().subtract(2, 'day').toDate(),
          lt: dayjs.utc().toDate(),
        },
        state: 'QUEUE',
        deletedAt: null,
        parentPostId: null,
      },
      select: {
        id: true,
        organizationId: true,
        integration: {
          select: {
            providerIdentifier: true,
          },
        },
        publishDate: true,
      },
    });
  }

  getOldPosts(orgId: string, date: string) {
    return this._post.model.post.findMany({
      where: {
        integration: {
          refreshNeeded: false,
          inBetweenSteps: false,
          disabled: false,
        },
        organizationId: orgId,
        publishDate: {
          lte: dayjs(date).toDate(),
        },
        deletedAt: null,
        parentPostId: null,
      },
      orderBy: {
        publishDate: 'desc',
      },
      select: {
        id: true,
        content: true,
        publishDate: true,
        releaseURL: true,
        state: true,
        integration: {
          select: {
            id: true,
            name: true,
            providerIdentifier: true,
            picture: true,
            type: true,
          },
        },
      },
    });
  }

  updateImages(id: string, images: string) {
    return this._post.model.post.update({
      where: {
        id,
      },
      data: {
        image: images,
      },
    });
  }

  getPostUrls(orgId: string, ids: string[]) {
    return this._post.model.post.findMany({
      where: {
        organizationId: orgId,
        id: {
          in: ids,
        },
      },
      select: {
        id: true,
        releaseURL: true,
      },
    });
  }

  async getPosts(orgId: string, query: GetPostsDto) {
    // Use the provided start and end dates directly
    const startDate = dayjs.utc(query.startDate).toDate();
    const endDate = dayjs.utc(query.endDate).toDate();
    // Only drafts this window can show are candidates (`97dq.65`, F12).
    const superseded = await supersededDraftPostIds(
      this._post.model,
      orgId,
      query.integrationId || null,
      {
        parentPostId: null,
        OR: [
          { publishDate: { gte: startDate, lte: endDate } },
          { intervalInDays: { not: null } },
        ],
      }
    );

    const [list, origins] = await Promise.all([
      this._post.model.post.findMany({
      where: {
        AND: [
          {
            OR: [
              {
                organizationId: orgId,
              },
            ],
          },
          {
            OR: [
              {
                publishDate: {
                  gte: startDate,
                  lte: endDate,
                },
              },
              {
                intervalInDays: {
                  not: null,
                },
              },
            ],
          },
        ],
        deletedAt: null,
        parentPostId: null,
        ...(superseded.length ? { id: { notIn: superseded } } : {}),
        integration: {
          deletedAt: null,
          organizationId: orgId,
          ...(query.customer ? { customerId: query.customer } : {}),
          ...integrationIdsFilter(query),
        },
        ...(query.editorialStage
          ? { editorialStage: query.editorialStage }
          : {}),
      },
      select: {
        id: true,
        content: true,
        publishDate: true,
        releaseURL: true,
        releaseId: true,
        state: true,
        error: true,
        editorialStage: true,
        intervalInDays: true,
        group: true,
        creationMethod: true,
        contentDerivations: {
          where: { organizationId: orgId },
          select: { contentPieceId: true, plan: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        tags: {
          select: {
            tag: true,
          },
        },
        integration: {
          select: {
            id: true,
            providerIdentifier: true,
            name: true,
            displayName: true,
            picture: true,
          },
        },
      },
      }),
      this.pieceOrigins(orgId),
    ]);

    const withOrigins = list.map((post) =>
      this.withPieceOrigin({...post,error:publicPublicationErrorV110(post.error,post.integration?.providerIdentifier)}, origins)
    );

    return withOrigins.reduce((all, post) => {
      if (!post.intervalInDays) {
        return [...all, post];
      }

      const addMorePosts = [];
      let startingDate = dayjs.utc(post.publishDate);
      while (dayjs.utc(endDate).isSameOrAfter(startingDate)) {
        if (dayjs(startingDate).isSameOrAfter(dayjs.utc(post.publishDate))) {
          addMorePosts.push({
            ...post,
            publishDate: startingDate.toDate(),
            actualDate: post.publishDate,
          });
        }

        startingDate = startingDate.add(post.intervalInDays, 'days');
      }

      return [...all, ...addMorePosts];
    }, [] as any[]);
  }

  /**
   * Посты пространства, в видимом тексте которых есть каждое слово
   * (`POST_VISIBLE_TEXT`). Сравнение — `ILIKE`, как у Prisma `contains` с
   * `mode: 'insensitive'`; в словах только буквы и цифры (`searchWords`),
   * так что знаков шаблона `%` и `_` в них нет.
   *
   * Сырой SQL здесь потому, что Prisma не умеет сравнивать с выражением над
   * колонкой, а видимый текст — выражение; отдельная колонка означала бы
   * миграцию. Запрос — шаблон `$queryRaw`: слова, id пространства и
   * выражения уходят параметрами, в текст запроса ничего не вклеивается.
   * Граница пространства и `deletedAt` стоят в самом запросе, а не только в
   * `where` списка, который получит эти id.
   */
  private async postIdsWithVisibleWords(
    orgId: string,
    words: readonly string[]
  ): Promise<string[]> {
    const db = this._post.model as unknown as Pick<PrismaService, '$queryRaw'>;
    const { blockTag, anyTag, entity } = POST_VISIBLE_TEXT;
    const rows: Array<{ id: string }> = await db.$queryRaw`
      SELECT p."id" FROM (
        SELECT "id",
          regexp_replace(
            regexp_replace(
              regexp_replace("content", ${blockTag}, ' ', 'gi'),
              ${anyTag}, '', 'g'
            ),
            ${entity}, ' ', 'g'
          ) AS "visible"
        FROM "Post"
        WHERE "organizationId" = ${orgId}
          AND "deletedAt" IS NULL
          AND "parentPostId" IS NULL
      ) AS p
      WHERE NOT EXISTS (
        SELECT 1 FROM unnest(${[...words]}::text[]) AS w("word")
        WHERE p."visible" NOT ILIKE '%' || w."word" || '%'
      )`;
    return rows.map((row) => row.id);
  }

  async getPostsList(orgId: string, query: GetPostsListDto) {
    const page = query.page || 0;
    const limit = query.limit || 20;
    const skip = page * limit;

    const stateFilter = query.state || 'all';
    const stateAndDate =
      stateFilter === 'scheduled'
        ? {
            state: State.QUEUE,
          }
        : stateFilter === 'draft'
        ? { state: State.DRAFT }
        : stateFilter === 'published'
        ? { state: State.PUBLISHED }
        : {
            state: {
              in: [State.QUEUE, State.DRAFT, State.PUBLISHED, State.ERROR],
            },
          };

    const orderDirection: 'asc' | 'desc' =
      stateFilter === 'published' ? 'desc' : 'asc';
    // Superseded drafts are DRAFT posts: the queued and published tabs have
    // none, and the rest look only at upcoming drafts (`97dq.65`, F12).
    const superseded =
      stateFilter === 'scheduled' || stateFilter === 'published'
        ? []
        : await supersededDraftPostIds(
            this._post.model,
            orgId,
            query.integrationId || null,
            {
              parentPostId: null,
              intervalInDays: null,
              publishDate: { gte: dayjs.utc().toDate() },
            }
          );

    // Слова лежат внутри `AND` рядом с границей пространства, а не вместо
    // неё: никаким набором слов чужой пост не достаётся. Отбор по словам —
    // список id постов этого пространства, чей видимый текст их содержит.
    const words = searchWords(query.q);
    const matched = words.length
      ? await this.postIdsWithVisibleWords(orgId, words)
      : null;
    const where = {
      AND: [
        {
          OR: [
            {
              organizationId: orgId,
            },
          ],
        },
        ...(matched ? [{ id: { in: matched } }] : []),
      ],
      ...stateAndDate,
      // Published posts were already posted (publishDate in the past), so fetch
      // all of them; everything else stays upcoming. Ordering handles the rest.
      ...(stateFilter === 'published'
        ? {}
        : { publishDate: { gte: dayjs.utc().toDate() } }),
      deletedAt: null as Date | null,
      parentPostId: null as string | null,
      intervalInDays: null as number | null,
      ...(superseded.length ? { id: { notIn: superseded } } : {}),
      ...(query.editorialStage
        ? { editorialStage: query.editorialStage }
        : {}),

      integration: {
        deletedAt: null as any,
        organizationId: orgId,
        ...(query.customer
          ? {
              customerId: query.customer,
            }
          : {}),
        ...integrationIdsFilter(query),
      },
    };

    const [posts, total, origins] = await Promise.all([
      this._post.model.post.findMany({
        where,
        skip,
        take: limit,
        orderBy: {
          publishDate: orderDirection,
        },
        select: {
          id: true,
          content: true,
          publishDate: true,
          releaseURL: true,
          releaseId: true,
          state: true,
          error: true,
          editorialStage: true,
          intervalInDays: true,
          group: true,
          creationMethod: true,
          contentDerivations: {
            where: { organizationId: orgId },
            select: { contentPieceId: true, plan: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          tags: {
            select: {
              tag: true,
            },
          },
          integration: {
            select: {
              id: true,
              providerIdentifier: true,
              name: true,
              displayName: true,
              picture: true,
            },
          },
        },
      }),
      this._post.model.post.count({ where }),
      this.pieceOrigins(orgId),
    ]);

    return {
      posts: posts.map((post) => this.withPieceOrigin({...post,error:publicPublicationErrorV110(post.error,post.integration?.providerIdentifier)}, origins)),
      total,
      page,
      limit,
      hasMore: skip + posts.length < total,
    };
  }

  async getPostGroupProviderIdentifiers(orgId: string, group: string, client = this._post.model) {
    const rows = await client.post.findMany({
      where: { organizationId: orgId, group },
      select: { integration: { select: { providerIdentifier: true } } },
    });
    return rows.map((row) => row.integration.providerIdentifier);
  }

  async deletePost(orgId: string, group: string, publicApi = false) {
    const restricted = publicApi && isYouTubeDataRestricted('youtube');
    if (restricted && (await this.getPostGroupProviderIdentifiers(orgId, group)).some(isYouTubeDataRestricted)) {
      repositoryError('POST_NOT_FOUND', 404, 'Post group was not found');
    }
    const allowedIntegration = restricted
      ? { integration: { providerIdentifier: { not: 'youtube', mode: 'insensitive' as const } } }
      : {};
    await this._post.model.post.updateMany({
      where: {
        organizationId: orgId,
        group,
        ...allowedIntegration,
      },
      data: {
        deletedAt: new Date(),
      },
    });

    return this._post.model.post.findFirst({
      where: {
        organizationId: orgId,
        group,
        parentPostId: null,
        ...allowedIntegration,
      },
      select: {
        id: true,
      },
    });
  }

  /**
   * The root posts of one channel that are not deleted — what deleting the
   * channel removes, and the one count the chat says for it (`channel.open`,
   * the delete card; review W3-19 P3-8). Sorted by id, so the delete card can
   * bind «Да» to exactly this set (P3-1).
   */
  channelRootPosts(orgId: string, integrationId: string) {
    // `integrationId: undefined` is «any channel» to Prisma (`fn33.90.3`).
    if (!integrationId) {
      throw new Error('channelRootPosts requires a channel id');
    }
    return this._post.model.post.findMany({
      where: {
        organizationId: orgId,
        integrationId,
        deletedAt: null,
        parentPostId: null,
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
  }

  /**
   * Deletes every post of one channel, and only that channel's
   * (review W3-19 P2-1). A post group spans every channel the composer
   * wrote it for (`manage.modal.tsx`: one `group` for all selected
   * channels), so deleting by group — `deletePost` — would take the other
   * channels' posts with it. Narrowed by `integrationId`, the way
   * `dropDraftPosts` narrows (`2q28.39`): the thread items of this channel
   * go with their root; the other channels' rows in the same group stay live
   * and keep their own workflows. Returns the root ids it deleted, whose
   * publishing workflows the caller stops.
   */
  async deleteChannelPosts(orgId: string, integrationId: string) {
    if (!integrationId) {
      throw new Error('deleteChannelPosts requires a channel id');
    }
    const roots = await this.channelRootPosts(orgId, integrationId);
    await this._post.model.post.updateMany({
      where: {
        organizationId: orgId,
        integrationId,
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(),
      },
    });
    return roots.map((root: { id: string }) => root.id);
  }

  async getPostsByGroup(orgId: string, group: string) {
    const [posts, origins] = await Promise.all([
      this._post.model.post.findMany({
      where: {
        group,
        organizationId: orgId,
        deletedAt: null,
      },
      include: {
        contentDerivations: {
          where: { organizationId: orgId },
          select: { contentPieceId: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        integration: true,
        tags: {
          select: {
            tag: true,
          },
        },
        contentOutputContexts: {
          where: { organizationId: orgId },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            contentContextSnapshotId: true,
            brandProfileVersionId: true,
            usedCitationIds: true,
            validationStatus: true,
            snapshot: {
              select: {
                id: true,
                status: true,
                builtAt: true,
                expiresAt: true,
              },
            },
            brandProfileVersion: {
              select: {
                id: true,
                label: true,
                versionNumber: true,
                lifecycle: true,
              },
            },
          },
        },
      },
      }),
      this.pieceOrigins(orgId),
    ]);
    return posts.map(({ contentOutputContexts, ...post }: any) => ({
      ...this.withPieceOrigin(post, origins, true),
      contentOutputContext: contentOutputContexts[0]
        ? {
            contentContextSnapshotId:
              contentOutputContexts[0].contentContextSnapshotId,
            brandProfileVersionId:
              contentOutputContexts[0].brandProfileVersionId,
            usedCitationIds: Array.isArray(
              contentOutputContexts[0].usedCitationIds
            )
              ? contentOutputContexts[0].usedCitationIds
              : [],
            validationStatus: contentOutputContexts[0].validationStatus,
            context: contentOutputContexts[0].snapshot,
            profile: contentOutputContexts[0].brandProfileVersion,
          }
        : null,
    }));
  }

  getPost(
    id: string,
    includeIntegration = false,
    orgId?: string,
    isFirst?: boolean
  ) {
    return this._post.model.post.findUnique({
      where: {
        id,
        ...(orgId ? { organizationId: orgId } : {}),
        deletedAt: null,
      },
      include: {
        ...(includeIntegration
          ? {
              integration: true,
              tags: {
                select: {
                  tag: true,
                },
              },
            }
          : {}),
        childrenPost: true,
      },
    });
  }

  claimPublicationV106(key: PublicationKeyV106) {
    return new PublicationStoreV106(this._post.model).claim(key);
  }

  inspectPublicationV106(key: PublicationKeyV106) {
    return new PublicationStoreV106(this._post.model).inspect(key);
  }

  confirmPublicationV106(key: PublicationKeyV106, receipts: PostResponse[]) {
    return new PublicationStoreV106(this._post.model).confirm(key, receipts);
  }

  markPublicationUncertainV106(key: PublicationKeyV106) {
    return new PublicationStoreV106(this._post.model).markUncertain(key);
  }

  markPublicationUncertainV110(key: PublicationKeyV106, diagnostic?: PublicProviderDiagnosticV110) {
    return markPublicationUncertainV110(this._post.model, key, diagnostic);
  }

  confirmPublicationV110(key: PublicationKeyV106, receipts: PostResponse[]) {
    return confirmPublicationV110(this._post.model, key, receipts);
  }

  markPublicationPreparationFailureV106(key: PublicationKeyV106) {
    return new PublicationStoreV106(this._post.model).markPreparationFailure(key);
  }

  recordPublicationStreakFailureV106(key: PublicationKeyV106) {
    return new PublicationStoreV106(this._post.model).recordStreakFailure(key);
  }

  updatePost(id: string, postId: string, releaseURL: string) {
    return this._post.model.post.update({
      where: {
        id,
      },
      data: {
        state: 'PUBLISHED',
        releaseURL,
        releaseId: postId,
      },
    });
  }

  updateReleaseId(id: string, orgId: string, releaseId: string, publicApi = false) {
    return this._post.model.post.update({
      where: {
        id,
        organizationId: orgId,
        releaseId: 'missing',
        ...(publicApi && isYouTubeDataRestricted('youtube')
          ? { integration: { providerIdentifier: { not: 'youtube', mode: 'insensitive' as const } } }
          : {}),
      },
      data: {
        releaseId: String(releaseId),
      },
    });
  }

  /**
   * A queue write from outside Content Factory's own paths (`97dq.67`): when a
   * named post is a CF variant, `work` runs under its channel lock and only if
   * no other variant of the piece is queued there; else `CF_QUEUE_BUSY` (409).
   * `work` gets the gate's transaction client (undefined when nothing is gated)
   * and passes it on to the write, so lock and write share one connection.
   */
  withCfQueueGate<T>(
    orgId: string,
    postIds: string[],
    work: (tx?: any) => Promise<T>
  ) {
    return withForeignQueueGate(this._post.model as any, orgId, postIds, work);
  }

  /**
   * A person moved this CF variant in the queue (`kcxz.56`): the queue is
   * theirs now, so a later autopilot adaptation of the piece keeps it. Runs on
   * the gate's transaction client, so it commits or rolls back with the move.
   */
  personQueued(orgId: string, postId: string, client: any) {
    return markPersonQueued(client, orgId, postId);
  }

  async changeState(
    id: string,
    state: State,
    err?: any,
    body?: any,
    client?: any,
    publicApi = false
  ) {
    const safeError = err ? safeErrorLedgerPayload(err) : undefined;
    const update = await (client || this._post.model).post.update({
      where: {
        id,
        ...(publicApi && isYouTubeDataRestricted('youtube')
          ? { integration: { providerIdentifier: { not: 'youtube', mode: 'insensitive' } } }
          : {}),
      },
      data: {
        state,
        ...(safeError ? { error: safeError.message } : {}),
      },
      include: {
        integration: {
          select: {
            providerIdentifier: true,
          },
        },
      },
    });

    if (state === 'ERROR' && err && body) {
      try {
        await this._errors.model.errors.create({
          data: {
            message: safeError!.message,
            organizationId: update.organizationId,
            platform: update.integration.providerIdentifier,
            postId: update.id,
            body: safeError!.body,
          },
        });
      } catch {
        this._logger.warn(
          `Failed to persist publishing error metadata for post ${update.id}`
        );
      }
    }

    return update;
  }

  getErrorsByPostIds(postIds: string[]) {
    return this._errors.model.errors.findMany({
      where: {
        postId: { in: postIds },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * `expectedState` makes the write conditional (`kcxz.30`, review F11): the
   * row is changed only while it is still in the state the caller decided on,
   * so a post published (or otherwise moved on) between that read and this
   * write is refused with `POST_STATE_CHANGED` (409) instead of being put back
   * into the queue. Without it the write is the plain upstream update.
   */
  async changeDate(
    orgId: string,
    id: string,
    date: string,
    isDraft: boolean,
    action: 'schedule' | 'update' = 'schedule',
    client?: any,
    expectedState?: State
  ) {
    const db = client || this._post.model;
    const data = {
      publishDate: dayjs(date).toDate(),
      // schedule: set state to QUEUE (or DRAFT if it was a draft)
      // update: don't change the state
      ...(action === 'schedule'
        ? {
            state: (isDraft ? 'DRAFT' : 'QUEUE') as State,
            releaseId: null,
            releaseURL: null,
          }
        : {}),
    };
    if (!expectedState) {
      return db.post.update({
        where: {
          organizationId: orgId,
          id,
        },
        data,
      });
    }
    const { count } = await db.post.updateMany({
      where: {
        organizationId: orgId,
        id,
        state: expectedState,
      },
      data,
    });
    if (!count) {
      const error: any = new Error(
        'This post is no longer scheduled or a draft (it may have just been published). Nothing was moved.'
      );
      error.code = 'POST_STATE_CHANGED';
      error.status = 409;
      throw error;
    }
    return db.post.findFirst({
      where: {
        organizationId: orgId,
        id,
      },
    });
  }

  countPostsFromDay(orgId: string, date: Date) {
    return this._post.model.post.count({
      where: {
        organizationId: orgId,
        publishDate: {
          gte: date,
        },
        OR: [
          {
            deletedAt: null,
            state: {
              in: ['QUEUE'],
            },
          },
          {
            state: 'PUBLISHED',
          },
        ],
      },
    });
  }

  async createOrUpdatePost(
    state: 'draft' | 'schedule' | 'now' | 'update',
    orgId: string,
    date: string,
    body: PostBody,
    tags: { value: string; label: string }[],
    creationMethod: CreationMethod,
    inter?: number,
    client?: any,
    options?: { createOnly?: true; publicApi?: true }
  ) {
    const hasPerItemCitations = body.value.some(
      (item) => item.usedCitationIds !== undefined
    );
    if (
      !body.contentContextSnapshotId &&
      (body.brandProfileVersionId ||
        body.usedCitationIds !== undefined ||
        hasPerItemCitations)
    ) {
      repositoryError(
        'CONTENT_CONTEXT_INPUT_INVALID',
        422,
        'Profile and citations require a server-issued content context'
      );
    }
    if (body.contentContextSnapshotId) {
      if (body.value.length > 1 && body.usedCitationIds !== undefined) {
        repositoryError(
          'CONTENT_CONTEXT_INPUT_INVALID',
          422,
          'Thread drafts require citations on each content item'
        );
      }
    }
    const requiresTenantTransaction = Boolean(
      body.contentContextSnapshotId ||
        body.duplicateOfPostId ||
        body.group ||
        body.value.some((item) => item.id) ||
        (options?.publicApi && isYouTubeDataRestricted('youtube'))
    );
    if (requiresTenantTransaction) {
      const scoped = async (tx: any) => {
        let bindings: ContentContextDraftBindingV1[] | undefined;
        if (body.contentContextSnapshotId) {
          bindings = [];
          for (const value of body.value) {
            bindings.push(
              await validateContentContextForDraft(tx, {
                organizationId: orgId,
                contentContextSnapshotId: body.contentContextSnapshotId,
                requestedBrandProfileVersionId: body.brandProfileVersionId,
                usedCitationIds:
                  value.usedCitationIds ??
                  (body.value.length === 1 ? body.usedCitationIds : undefined),
              })
            );
          }
        }
        return this.createOrUpdatePostWithClient(
          tx,
          state,
          orgId,
          date,
          body,
          tags,
          creationMethod,
          inter,
          bindings,
          options
        );
      };
      // Inside the queue gate (`97dq.67`, review F1) the write joins the
      // gate's transaction: an interactive transaction client cannot open a
      // nested one, and a second pooled connection is what starved the pool.
      if (client) {
        return scoped(client);
      }
      if (!this._transaction) {
        throw new Error(
          'Prisma transaction is required for scoped post writes'
        );
      }
      return (this._transaction.model as any).$transaction(scoped, {
        isolationLevel: 'RepeatableRead',
        maxWait: 5_000,
        timeout: 10_000,
      });
    }
    return this.createOrUpdatePostWithClient(
      client
        ? { post: client.post, tags: client.tags, tagsPosts: client.tagsPosts }
        : {
            post: (this._post.model as any).post,
            tags: (this._tags.model as any).tags,
            tagsPosts: (this._tagsPosts.model as any).tagsPosts,
          },
      state,
      orgId,
      date,
      body,
      tags,
      creationMethod,
      inter,
      undefined,
      options
    );
  }

  /**
   * Creates every per-channel AutoPost V2 draft and advances the source
   * snapshot marker in one transaction. Temporal retries therefore observe
   * either no draft/no marker or the complete draft set/marker.
   */
  async createAutopostV2DraftAtomic(input: {
    organizationId: string;
    autoPostId: string;
    sourceSnapshotId: string;
    date: string;
    posts: PostBody[];
  }) {
    if (!this._transaction) {
      throw new Error('Prisma transaction is required for AutoPost V2');
    }
    return (this._transaction.model as any).$transaction(
      async (client: any) => {
        const autoPost = await client.autoPost.findFirst({
          where: {
            organizationId: input.organizationId,
            id: input.autoPostId,
            workflowVersion: 2,
            active: true,
            requiresAttention: false,
            deletedAt: null,
          },
          select: { id: true, lastUrl: true },
        });
        if (!autoPost || autoPost.lastUrl === input.sourceSnapshotId) {
          return { created: false, posts: [] as Post[] };
        }
        const created: Post[] = [];
        for (const body of input.posts) {
          const bindings: ContentContextDraftBindingV1[] = [];
          for (const value of body.value) {
            bindings.push(
              await validateContentContextForDraft(client, {
                organizationId: input.organizationId,
                contentContextSnapshotId: body.contentContextSnapshotId!,
                requestedBrandProfileVersionId: body.brandProfileVersionId,
                usedCitationIds: value.usedCitationIds || [],
              })
            );
          }
          const result = await this.createOrUpdatePostWithClient(
            client,
            'draft',
            input.organizationId,
            input.date,
            body,
            [],
            'AUTOPOST' as CreationMethod,
            undefined,
            bindings
          );
          created.push(...result.posts);
        }
        const advanced = await client.autoPost.updateMany({
          where: {
            organizationId: input.organizationId,
            id: input.autoPostId,
            workflowVersion: 2,
            lastUrl: autoPost.lastUrl,
            active: true,
            requiresAttention: false,
            deletedAt: null,
          },
          data: { lastUrl: input.sourceSnapshotId },
        });
        if (advanced.count !== 1) {
          repositoryError(
            'AUTOPOST_V2_CONFLICT',
            409,
            'AutoPost V2 state changed while creating its draft'
          );
        }
        return { created: true, posts: created };
      },
      { isolationLevel: 'Serializable', maxWait: 5_000, timeout: 10_000 }
    );
  }

  /**
   * «Подтверждения проверены»: человек снимает с поста границу черновика.
   *
   * Пост, собранный из проверенного контекста, до 04.09.2026 не мог выйти из
   * черновика вовсе. Спецификации раздела «Контент» требуют явного решения
   * человека перед публикацией — это оно и есть, а не отмена требования.
   *
   * Отметка ставится на всю связку поста (`group`), потому что человек
   * подтверждает пост, а не отдельное сообщение ветки. Повторный вызов ничего
   * не переписывает и отвечает той же датой: кнопку нажимают дважды чаще, чем
   * кажется, и второе нажатие не должно двигать след первого решения.
   */
  async markContentContextReviewed(orgId: string, id: string, userId: string) {
    const post = await this._post.model.post.findFirst({
      where: { id, organizationId: orgId, deletedAt: null },
      select: {
        id: true,
        group: true,
        contentContextSnapshotId: true,
        contentContextReviewedAt: true,
        contentContextReviewedById: true,
      },
    });
    // Чужой пост и удалённый отвечают одинаково: «не найден», без намёка на
    // то, что он существует у кого-то ещё.
    if (!post) {
      repositoryError('POST_NOT_FOUND', 404, 'Post was not found');
    }
    if (!post.contentContextSnapshotId) {
      repositoryError(
        'CONTENT_CONTEXT_NOT_FOUND',
        409,
        'This post carries no checked context, so there is nothing to confirm'
      );
    }
    if (post.contentContextReviewedAt) {
      return {
        contentContextReviewedAt: post.contentContextReviewedAt,
        contentContextReviewedById: post.contentContextReviewedById,
      };
    }
    /**
     * Идемпотентность держится на данных, а не на чтении перед записью.
     *
     * Раньше здесь стояли `findFirst` и следом `updateMany` двумя запросами, и
     * обещание «повторный вызов не двигает след первого решения» это не
     * выполняло: при двух одновременных нажатиях оба чтения видели пусто, оба
     * писали, и два ответа несли разные даты — то есть след первого решения
     * как раз сдвигался (`content-factory-next-fn33.28.6`).
     *
     * Условие `contentContextReviewedAt: null` перенесено в сам `where`, и
     * решает его база. Ноль затронутых строк означает, что кто-то успел
     * раньше; тогда мы перечитываем строку и отвечаем ЕГО датой и ЕГО именем,
     * а не своими. Проверка на пусто выше остаётся: она отвечает без записи в
     * обычном случае повторного нажатия.
     */
    const reviewedAt = new Date();
    // Связка, а если её нет — сам пост. `organizationId` в оба запроса ниже
    // вписан отдельно, а не приезжает спредом: страж межарендных запросов
    // (`tests/tenant-isolation.guard.test.cjs`) читает `where` статически и
    // сквозь спред область не видит. Запрос, у которого нельзя прочитать
    // аренду, для стража неотличим от запроса без неё — и правильно.
    const reach = post.group ? { group: post.group } : { id: post.id };
    const claimed = await this._post.model.post.updateMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
        ...reach,
        contentContextReviewedAt: null,
      },
      data: {
        contentContextReviewedAt: reviewedAt,
        contentContextReviewedById: userId,
      },
    });
    if (claimed.count === 0) {
      const winner = await this._post.model.post.findFirst({
        where: {
          organizationId: orgId,
          deletedAt: null,
          ...reach,
          contentContextReviewedAt: { not: null },
        },
        select: {
          contentContextReviewedAt: true,
          contentContextReviewedById: true,
        },
      });
      // Строка могла исчезнуть между двумя запросами — удалённый пост отвечает
      // так же, как чужой, и здесь тоже.
      if (!winner) {
        repositoryError('POST_NOT_FOUND', 404, 'Post was not found');
      }
      return {
        contentContextReviewedAt: winner.contentContextReviewedAt,
        contentContextReviewedById: winner.contentContextReviewedById,
      };
    }
    return {
      contentContextReviewedAt: reviewedAt,
      contentContextReviewedById: userId,
    };
  }

  private async createOrUpdatePostWithClient(
    client: any,
    state: 'draft' | 'schedule' | 'now' | 'update',
    orgId: string,
    date: string,
    body: PostBody,
    tags: { value: string; label: string }[],
    creationMethod: CreationMethod,
    inter?: number,
    contextBindings?: ContentContextDraftBindingV1[],
    options?: { createOnly?: true; publicApi?: true }
  ) {
    const posts: Post[] = [];
    const uuid = uuidv4();
    const restricted = options?.publicApi && isYouTubeDataRestricted('youtube');
    if (restricted) {
      const integration = await client.integration.findFirst({
        where: { id: body.integration.id, organizationId: orgId },
        select: { providerIdentifier: true },
      });
      if (!integration || isYouTubeDataRestricted(integration.providerIdentifier)) {
        repositoryError('POST_NOT_FOUND', 404, 'Integration not found');
      }
      if (body.group && (await this.getPostGroupProviderIdentifiers(orgId, body.group, client)).some(isYouTubeDataRestricted)) {
        repositoryError('POST_NOT_FOUND', 404, 'Post group was not found');
      }
    }
    // Which of the requested ids already existed under this organization:
    // read once by the ownership check below, and used again after the
    // `upsert` to know whether a row is being updated or was just created.
    const existingPostIds = new Set<string>();
    const storedSnapshotIds = new Map<string, string | null>();
    const requestedPostIds = [
      ...new Set(body.value.map((item) => item.id).filter(Boolean)),
    ] as string[];
    if (requestedPostIds.length) {
      // The composer mints its own id for a post that does not exist yet and
      // sends it here, so an id nobody holds is a create, not an attack: the
      // `upsert` below writes it under this organization. What must never
      // pass is an id that already belongs to a post this organization cannot
      // see — another tenant's, or one deleted here. The lookup is therefore
      // unscoped (a tenant-scoped one cannot tell "free" from "taken by
      // someone else"), and both cases answer the same 404 with the same
      // text, so the reply never says "it exists, but it is not yours".
      //
      // `content-factory-next-fn33.101`: this is now written into the ledger
      // of `tests/tenant-isolation.guard.test.cjs` rather than hidden by it.
      // The guard used to skip every `findMany`, on the reasoning that a
      // listing without a filter is useless and obvious — true of a listing,
      // untrue of a lookup by ids the client sent, which is what this is. It
      // scans `findMany` whose `where` names a row now, so the next unscoped
      // one is a decision somebody has to write down.
      const existingPosts = await client.post.findMany({
        where: { id: { in: requestedPostIds } },
        select: {
          id: true,
          organizationId: true,
          deletedAt: true,
          contentContextSnapshotId: true,
          ...(restricted ? { integration: { select: { providerIdentifier: true } } } : {}),
        },
      });
      if (
        existingPosts.some(
          (post: any) => post.organizationId !== orgId || post.deletedAt ||
            (restricted && isYouTubeDataRestricted(post.integration.providerIdentifier))
        )
      ) {
        repositoryError('POST_NOT_FOUND', 404, 'Post was not found');
      }
      for (const post of existingPosts) {
        existingPostIds.add(post.id);
        storedSnapshotIds.set(post.id, post.contentContextSnapshotId);
      }
    }
    const previousPost = body.group
      ? await client.post.findFirst({
          where: {
            organizationId: orgId,
            group: body.group,
            deletedAt: null,
            parentPostId: null,
          },
          select: { id: true },
        })
      : null;
    if (body.group && !previousPost) {
      // Same reading as the id above. The composer also mints the group for a
      // brand new post, so a group nothing carries yet is a create. A group
      // that exists outside what this organization can see is refused, with
      // the same text as before so nothing new is disclosed.
      const foreignGroupPost = await client.post.findFirst({
        where: { group: body.group, deletedAt: null },
        select: { id: true },
      });
      if (foreignGroupPost) {
        repositoryError('POST_NOT_FOUND', 404, 'Post group was not found');
      }
    }

    const duplicateSource = body.duplicateOfPostId
      ? await client.post.findFirst({
          where: { id: body.duplicateOfPostId, organizationId: orgId, deletedAt: null },
          select: {
            id: true, integrationId: true, state: true,
            ...(restricted ? { integration: { select: { providerIdentifier: true } } } : {}),
          },
        })
      : null;
    if (body.duplicateOfPostId && (!duplicateSource || (restricted && isYouTubeDataRestricted(duplicateSource.integration.providerIdentifier)))) {
      repositoryError('POST_NOT_FOUND', 404, 'Post was not found');
    }

    for (const [index, value] of body.value.entries()) {
      const contextBinding = contextBindings?.[index];
      const postId = value.id || uuidv4();
      const updateData = (type: 'create' | 'update') => ({
        publishDate: dayjs(date).toDate(),
        integration: {
          connect: {
            id: body.integration.id,
            organizationId: orgId,
          },
        },
        ...(posts?.[posts.length - 1]?.id
          ? {
              parentPost: {
                connect: {
                  id: posts[posts.length - 1]?.id,
                },
              },
            }
          : type === 'update'
          ? {
              parentPost: {
                disconnect: true,
              },
            }
          : {}),
        content: value.content,
        delay: value.delay || 0,
        group: uuid,
        intervalInDays: inter ? +inter : null,
        approvedSubmitForOrder: APPROVED_SUBMIT_FOR_ORDER.NO,
        ...(type === 'create' ? { creationMethod } : {}),
        ...(state === 'update'
          ? {}
          : {
              state:
                state === 'draft' ? ('DRAFT' as const) : ('QUEUE' as const),
            }),
        image: JSON.stringify(value.image),
        settings: JSON.stringify(body.settings),
        researchSources: JSON.stringify(body.researchSources || []),
        // Editorial stage, NOT delivery `state` above. Only written when the
        // caller sent it: omitting the field on an update must leave whatever
        // stage the post already had alone, not silently clear it.
        ...('editorialStage' in body
          ? { editorialStage: body.editorialStage ?? null }
          : {}),
        ...(contextBinding
          ? {
              contentContextSnapshot: {
                connect: {
                  organizationId_id: {
                    organizationId: orgId,
                    id: contextBinding.contentContextSnapshotId,
                  },
                },
              },
              ...(contextBinding.brandProfileVersionId
                ? {
                    brandProfileVersion: {
                      connect: {
                        organizationId_id: {
                          organizationId: orgId,
                          id: contextBinding.brandProfileVersionId,
                        },
                      },
                    },
                  }
                : {}),
            }
          : {}),
        organization: {
          connect: {
            id: orgId,
          },
        },
      });

      const create = { id: postId, ...updateData('create') };
      // The ready-post caller uses an ID derived from its request. A retry must
      // hit the primary key instead of resetting a queued or published post.
      const stored = options?.createOnly
        ? await client.post.create({ data: create })
        : await client.post.upsert({
          where: {
            organizationId_id: { organizationId: orgId, id: postId },
            ...(restricted ? { integration: { providerIdentifier: { not: 'youtube', mode: 'insensitive' } } } : {}),
          },
          create,
          update: {
            ...updateData('update'),
            lastMessage: {
              disconnect: true,
            },
            submittedForOrder: {
              disconnect: true,
            },
          },
        });
      posts.push(stored);

      /**
       * Снятая привязка к проверенному контексту — скаляром, не `disconnect`.
       *
       * Обе связи составные и первым полем берут собственный обязательный
       * `organizationId` поста, поэтому `disconnect` обнуляет заодно и его:
       * запись падает с P2011 «Null constraint violation on the fields:
       * (organizationId)», а это обычное сохранение поста без контекста
       * (`content-factory-next-fn33.88`). Внешние ключи снимаются отдельным
       * оператором, потому что в проверяемый ввод `upsert` их не положить:
       * там связи, а не скаляры. Он ограничен областью и одним постом, и
       * нужен только там, где строка уже существовала — у новой они и так
       * пусты.
       */
      const clearedProvenance: Record<string, null> = contextBinding
        ? contextBinding.brandProfileVersionId
          ? {}
          : { brandProfileVersionId: null }
        : { contentContextSnapshotId: null, brandProfileVersionId: null };
      /**
       * Снимок подменили — отметка о проверке относилась к прежнему и
       * снимается вместе с ним. Снятие контекста целиком отметку не трогает:
       * без контекста граница к посту не относится, а след решения остаётся
       * (карта §9.6).
       */
      if (
        contextBinding &&
        existingPostIds.has(postId) &&
        storedSnapshotIds.get(postId) !== contextBinding.contentContextSnapshotId
      ) {
        clearedProvenance.contentContextReviewedAt = null;
        clearedProvenance.contentContextReviewedById = null;
      }
      if (
        existingPostIds.has(postId) &&
        Object.keys(clearedProvenance).length
      ) {
        await client.post.updateMany({
          where: { organizationId: orgId, id: postId },
          data: clearedProvenance,
        });
      }

      if (contextBinding) {
        await writeContentContextDraftProvenance(client, {
          organizationId: orgId,
          postId: posts[posts.length - 1].id,
          content: value.content,
          binding: contextBinding,
        });
      } else if (value.id) {
        await Promise.all([
          client.contentOutputContext.deleteMany({
            where: { organizationId: orgId, postId: value.id },
          }),
          client.draftEvidence.deleteMany({
            where: { organizationId: orgId, postId: value.id },
          }),
        ]);
      }

      // Carry a draft's same-channel adaptation to its replacement copy.
      // A cross-channel copy is a separate adaptation.
      if (index === 0 && duplicateSource?.state === 'DRAFT' &&
          !existingPostIds.has(posts[0].id) &&
          duplicateSource.integrationId === body.integration.id) {
        await client.contentDerivation.updateMany({
          where: { organizationId: orgId, postId: duplicateSource.id },
          data: { postId: posts[0].id },
        });
      }

      if (posts.length === 1) {
        await client.tagsPosts.deleteMany({
          where: {
            post: {
              id: posts[0].id,
              organizationId: orgId,
            },
          },
        });

        if (tags.length) {
          const tagsList = await client.tags.findMany({
            where: {
              orgId: orgId,
              name: {
                in: tags.map((tag) => tag.label).filter((f) => f),
              },
            },
          });

          if (tagsList.length) {
            await client.post.update({
              where: {
                organizationId_id: {
                  organizationId: orgId,
                  id: posts[posts.length - 1].id,
                },
              },
              data: {
                tags: {
                  createMany: {
                    data: tagsList.map((tag: any) => ({
                      tagId: tag.id,
                    })),
                  },
                },
              },
            });
          }
        }
      }
    }

    if (body.group) {
      await client.post.updateMany({
        where: {
          organizationId: orgId,
          group: body.group,
          deletedAt: null,
          ...(restricted ? { integration: { providerIdentifier: { not: 'youtube', mode: 'insensitive' } } } : {}),
        },
        data: {
          parentPostId: null,
          deletedAt: new Date(),
        },
      });
    }

    return { previousPost: previousPost?.id, posts };
  }

  async submit(id: string, order: string, buyerOrganizationId: string) {
    return this._post.model.post.update({
      where: {
        id,
      },
      data: {
        submittedForOrderId: order,
        approvedSubmitForOrder: 'WAITING_CONFIRMATION',
        submittedForOrganizationId: buyerOrganizationId,
      },
      select: {
        id: true,
        description: true,
        submittedForOrder: {
          select: {
            messageGroupId: true,
          },
        },
      },
    });
  }

  updateMessage(id: string, messageId: string) {
    return this._post.model.post.update({
      where: {
        id,
      },
      data: {
        lastMessageId: messageId,
      },
    });
  }

  getPostById(id: string, org?: string) {
    return this._post.model.post.findUnique({
      where: {
        id,
        ...(org ? { organizationId: org } : {}),
      },
      include: {
        integration: true,
        submittedForOrder: {
          include: {
            posts: {
              where: {
                state: 'PUBLISHED',
              },
            },
            ordersItems: true,
            seller: {
              select: {
                id: true,
                account: true,
              },
            },
          },
        },
      },
    });
  }

  findAllExistingCategories() {
    return this._popularPosts.model.popularPosts.findMany({
      select: {
        category: true,
      },
      distinct: ['category'],
    });
  }

  findAllExistingTopicsOfCategory(category: string) {
    return this._popularPosts.model.popularPosts.findMany({
      where: {
        category,
      },
      select: {
        topic: true,
      },
      distinct: ['topic'],
    });
  }

  findPopularPosts(category: string, topic?: string) {
    return this._popularPosts.model.popularPosts.findMany({
      where: {
        category,
        ...(topic ? { topic } : {}),
      },
      select: {
        content: true,
        hook: true,
      },
    });
  }

  createPopularPosts(post: {
    category: string;
    topic: string;
    content: string;
    hook: string;
  }) {
    return this._popularPosts.model.popularPosts.create({
      data: {
        category: 'category',
        topic: 'topic',
        content: 'content',
        hook: 'hook',
      },
    });
  }

  async getPostsCountsByDates(
    orgId: string,
    times: number[],
    date: dayjs.Dayjs
  ) {
    const dates = await this._post.model.post.findMany({
      where: {
        deletedAt: null,
        organizationId: orgId,
        publishDate: {
          in: times.map((time) => {
            return date.clone().add(time, 'minutes').toDate();
          }),
        },
      },
    });

    return times.filter(
      (time) =>
        date.clone().add(time, 'minutes').isAfter(dayjs.utc()) &&
        !dates.find((dateFind) => {
          return (
            dayjs
              .utc(dateFind.publishDate)
              .diff(date.clone().startOf('day'), 'minutes') == time
          );
        })
    );
  }

  async getComments(postId: string) {
    return this._comments.model.comments.findMany({
      where: {
        postId,
        // The public preview stops showing a deleted post; its comments
        // stop with it (`content-factory-next-jjvz`).
        post: { deletedAt: null },
      },
      orderBy: {
        createdAt: 'asc',
      },
    });
  }

  async getTags(orgId: string) {
    return this._tags.model.tags.findMany({
      where: {
        orgId,
        deletedAt: null,
      },
    });
  }

  createTag(orgId: string, body: CreateTagDto) {
    return this._tags.model.tags.create({
      data: {
        orgId,
        name: body.name,
        color: body.color,
      },
    });
  }

  editTag(id: string, orgId: string, body: CreateTagDto) {
    return this._tags.model.tags.update({
      where: {
        id,
        // `orgId` was taken as a parameter and dropped: the tag was found by
        // id alone, so a signed-in person could rename and recolour another
        // workspace's tag if they knew its id. `deleteTag`, two methods down,
        // always filtered correctly — this was the odd one out.
        // Found 03.09.2026 by `tests/tenant-isolation.guard.test.cjs`.
        orgId,
      },
      data: {
        name: body.name,
        color: body.color,
      },
    });
  }

  deleteTag(id: string, orgId: string) {
    return this._tags.model.tags.update({
      where: {
        id,
        orgId,
      },
      data: {
        deletedAt: new Date(),
      },
    });
  }

  async createComment(
    orgId: string,
    userId: string,
    postId: string,
    content: string
  ) {
    // The comment carried the caller's organisation and any post id, so a
    // signed-in person could attach comments to another workspace's post.
    // The post has to be the caller's own — the same shape as `editTag`
    // above, closed the same day (`content-factory-next-jjvz`).
    const post = await this._post.model.post.findFirst({
      where: {
        id: postId,
        organizationId: orgId,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    return this._comments.model.comments.create({
      data: {
        organizationId: orgId,
        userId,
        postId,
        content,
      },
    });
  }

  async getPostByForWebhookId(postId: string) {
    return this._post.model.post.findMany({
      where: {
        id: postId,
        deletedAt: null,
        parentPostId: null,
      },
      select: {
        id: true,
        content: true,
        publishDate: true,
        releaseURL: true,
        state: true,
        integration: {
          select: {
            id: true,
            name: true,
            providerIdentifier: true,
            picture: true,
            type: true,
          },
        },
      },
    });
  }

  async getPostForWebhookV108(postId: string, orgId: string, integrationId: string) {
    return this._post.model.post.findFirst({
      where: {
        id: postId,
        organizationId: orgId,
        integrationId,
        deletedAt: null,
        parentPostId: null,
        integration: { organizationId: orgId },
      },
      select: {
        id: true,
        content: true,
        publishDate: true,
        releaseId: true,
        releaseURL: true,
        state: true,
        integration: {
          select: {
            id: true,
            name: true,
            providerIdentifier: true,
            picture: true,
            type: true,
          },
        },
      },
    });
  }

  async getPostsSince(orgId: string, since: string) {
    return this._post.model.post.findMany({
      where: {
        organizationId: orgId,
        publishDate: {
          gte: new Date(since),
        },
        deletedAt: null,
        parentPostId: null,
      },
      select: {
        id: true,
        content: true,
        publishDate: true,
        releaseURL: true,
        state: true,
        integration: {
          select: {
            id: true,
            name: true,
            providerIdentifier: true,
            picture: true,
            type: true,
          },
        },
      },
    });
  }

  /**
   * Posts that can hold a day of the plan ahead (`97dq.59`): from `from`
   * (and up to `to` when given — `null` reads the whole future, so «План до»
   * is not capped by the streak horizon), live, top-level, in a live and
   * enabled channel of this organisation — the same channels the per-channel
   * table lists, so the totals and the table agree (second review, item 2).
   *
   * Superseded variant drafts are left out by the same holder rule the
   * calendar uses. The rule is asked only when a draft is in the answer, and
   * only for the channels those drafts are in (item 11): the chip reloads on
   * every calendar change, and an organisation-wide read each time was waste.
   */
  async getPlanAheadPosts(
    orgId: string,
    from: Date,
    to: Date | null,
    integrationIds?: string[]
  ) {
    const rows = await this._post.model.post.findMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
        parentPostId: null,
        publishDate: to ? { gte: from, lte: to } : { gte: from },
        state: { in: ['QUEUE', 'DRAFT', 'PUBLISHED'] },
        integration: {
          deletedAt: null,
          disabled: false,
          organizationId: orgId,
          ...(integrationIds?.length ? { id: { in: integrationIds } } : {}),
        },
      },
      select: {
        id: true,
        integrationId: true,
        publishDate: true,
        state: true,
        contentDerivations: {
          where: { organizationId: orgId },
          select: { plan: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });
    const draftChannels = [
      ...new Set(
        rows
          .filter((row) => String(row.state) === 'DRAFT')
          .map((row) => row.integrationId)
      ),
    ].sort();
    const superseded = new Set(
      draftChannels.length
        ? await supersededDraftPostIds(this._post.model, orgId, draftChannels, {
            id: {
              in: rows
                .filter((row) => String(row.state) === 'DRAFT')
                .map((row) => row.id),
            },
          })
        : []
    );
    return rows
      .filter((row) => !superseded.has(row.id))
      .map((row) => ({
        integrationId: row.integrationId,
        publishDate: row.publishDate,
        state: String(row.state),
        plan: row.contentDerivations?.[0]?.plan ?? null,
      }));
  }

  /** The live channels the plan-ahead count is reported for, in menu order. */
  getPlanAheadChannels(orgId: string, integrationIds?: string[]) {
    return (this._post.model as any).integration.findMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
        disabled: false,
        ...(integrationIds?.length ? { id: { in: integrationIds } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true },
    }) as Promise<Array<{ id: string; name: string }>>;
  }

  getProductionAnalyticsPosts(
    orgId: string,
    from: Date,
    to: Date,
    integrationId?: string,
    excludeRestricted = false
  ) {
    return this._post.model.post.findMany({
      where: {
        organizationId: orgId,
        ...(excludeRestricted && isYouTubeDataRestricted('youtube')
          ? { integration: { organizationId: orgId, providerIdentifier: { not: 'youtube' } } }
          : {}),
        deletedAt: null,
        parentPostId: null,
        publishDate: { gte: from, lte: to },
        state: { in: ['PUBLISHED', 'ERROR'] },
        ...(integrationId ? { integrationId } : {}),
      },
      select: {
        state: true,
        creationMethod: true,
        createdAt: true,
        publishDate: true,
        error: true,
        errors: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { message: true },
        },
      },
    });
  }

  private async runStandaloneTransaction<T>(work: (client: any) => Promise<T>): Promise<T> {
    if (this._transaction?.model && typeof (this._transaction.model as any).$transaction === 'function') {
      return (this._transaction.model as any).$transaction(work, {
        isolationLevel: 'RepeatableRead',
        maxWait: 5_000,
        timeout: 10_000,
      });
    }
    return work(this._post.model);
  }

  getPostByIdIncludingDeleted(id: string, orgId: string) {
    return this._post.model.post.findFirst({
      where: {
        id,
        organizationId: orgId,
      },
      include: {
        integration: true,
        childrenPost: {
          orderBy: { createdAt: 'asc' },
        },
        contentDerivations: {
          where: { organizationId: orgId },
          select: { id: true, contentPieceId: true },
          take: 1,
        },
      },
    });
  }

  private loadStandaloneForMutation(client: any, id: string, orgId: string) {
    return client.post.findFirst({
      where: {
        id,
        organizationId: orgId,
      },
      include: {
        integration: true,
        childrenPost: {
          orderBy: { createdAt: 'asc' },
        },
        contentDerivations: {
          where: { organizationId: orgId },
          select: { id: true, contentPieceId: true },
          take: 1,
        },
      },
    });
  }

  async cancelStandalonePost(
    orgId: string,
    postId: string,
    options: { keepAsDraft?: boolean; now?: Date } = {}
  ): Promise<{
    post: any;
    alreadyCancelled: boolean;
    alreadyUnscheduled: boolean;
  }> {
    const keepAsDraft = Boolean(options.keepAsDraft);
    const now = options.now ?? new Date();
    return this.runStandaloneTransaction(async (client) => {
      const post = await this.loadStandaloneForMutation(client, postId, orgId);
      assertStandalonePostMutable(post, {
        allowDeleted: !keepAsDraft,
        nowMs: now.getTime(),
      });

      if (post.deletedAt != null) {
        return {
          post,
          alreadyCancelled: true,
          alreadyUnscheduled: false,
        };
      }

      if (keepAsDraft && post.state === 'DRAFT') {
        return {
          post,
          alreadyCancelled: false,
          alreadyUnscheduled: true,
        };
      }

      const settingsObj = parseSettingsObject(post.settings);
      const prevMeta =
        settingsObj._cfMcpMeta && typeof settingsObj._cfMcpMeta === 'object'
          ? (settingsObj._cfMcpMeta as Record<string, unknown>)
          : {};
      const nextSettings = keepAsDraft
        ? {
            ...settingsObj,
            _cfMcpMeta: {
              ...prevMeta,
              ...(prevMeta.mode === 'schedule' || prevMeta.mode === 'publish_now'
                ? { mode: 'draft' }
                : {}),
            },
          }
        : {
            ...settingsObj,
            _cfMcpMeta: {
              ...prevMeta,
              cancelledAt: now.toISOString(),
            },
          };

      const journalMatch = post.publicationJournal == null ? Prisma.DbNull : post.publicationJournal;
      const updateData = keepAsDraft
        ? {
            state: 'DRAFT' as State,
            error: null as string | null,
            settings: JSON.stringify(nextSettings),
          }
        : {
            deletedAt: now,
            settings: JSON.stringify(nextSettings),
          };

      const claimed = await client.post.updateMany({
        where: {
          id: postId,
          organizationId: orgId,
          deletedAt: null,
          state: post.state,
          releaseId: null,
          publicationJournal: { equals: journalMatch },
        },
        data: updateData,
      });

      if (claimed.count !== 1) {
        const current = await this.loadStandaloneForMutation(client, postId, orgId);
        assertStandalonePostMutable(current, {
          allowDeleted: !keepAsDraft,
          nowMs: now.getTime(),
        });
        if (!keepAsDraft && current.deletedAt != null) {
          return {
            post: current,
            alreadyCancelled: true,
            alreadyUnscheduled: false,
          };
        }
        if (keepAsDraft && current.state === 'DRAFT') {
          return {
            post: current,
            alreadyCancelled: false,
            alreadyUnscheduled: true,
          };
        }
        repositoryError(
          'POST_STATE_CHANGED',
          409,
          'This post changed state concurrently. Check its status and try again.'
        );
      }

      if (keepAsDraft) {
        await client.post.updateMany({
          where: {
            organizationId: orgId,
            parentPostId: postId,
            deletedAt: null,
          },
          data: {
            state: 'DRAFT' as State,
            error: null,
          },
        });
      } else {
        await client.post.updateMany({
          where: {
            organizationId: orgId,
            parentPostId: postId,
            deletedAt: null,
          },
          data: {
            deletedAt: now,
          },
        });
      }

      const updated = await this.loadStandaloneForMutation(client, postId, orgId);
      return {
        post: updated,
        alreadyCancelled: false,
        alreadyUnscheduled: false,
      };
    });
  }

  async rescheduleStandalonePost(
    orgId: string,
    postId: string,
    publishDateIso: string,
    now = new Date()
  ): Promise<{
    post: any;
    unchanged: boolean;
  }> {
    const nextDate = new Date(publishDateIso);
    if (Number.isNaN(nextDate.getTime())) {
      repositoryError('POST_PUBLISH_SCHEDULE_INVALID', 400, 'scheduledAt must be a valid ISO date-time.');
    }
    return this.runStandaloneTransaction(async (client) => {
      const post = await this.loadStandaloneForMutation(client, postId, orgId);
      assertStandalonePostMutable(post, { allowDeleted: false, nowMs: now.getTime() });

      // Never promote an unconfirmed DRAFT/RESERVED post into QUEUE via reschedule.
      const nextState: State = post.state === 'DRAFT' ? 'DRAFT' : 'QUEUE';
      const currentDateMs = post.publishDate ? new Date(post.publishDate).getTime() : NaN;
      if (post.state === nextState && currentDateMs === nextDate.getTime()) {
        return { post, unchanged: true };
      }

      const settingsObj = parseSettingsObject(post.settings);
      const prevMeta =
        settingsObj._cfMcpMeta && typeof settingsObj._cfMcpMeta === 'object'
          ? (settingsObj._cfMcpMeta as Record<string, unknown>)
          : {};
      const nextSettings =
        post.state === 'ERROR'
          ? {
              ...settingsObj,
              _cfMcpMeta: { ...prevMeta, mode: 'schedule' },
            }
          : settingsObj;

      const journalMatch = post.publicationJournal == null ? Prisma.DbNull : post.publicationJournal;
      const claimed = await client.post.updateMany({
        where: {
          id: postId,
          organizationId: orgId,
          deletedAt: null,
          state: post.state,
          releaseId: null,
          publicationJournal: { equals: journalMatch },
        },
        data: {
          publishDate: nextDate,
          state: nextState,
          ...(post.state === 'ERROR' ? { error: null, settings: JSON.stringify(nextSettings) } : {}),
        },
      });

      if (claimed.count !== 1) {
        const current = await this.loadStandaloneForMutation(client, postId, orgId);
        assertStandalonePostMutable(current, { allowDeleted: false, nowMs: now.getTime() });
        repositoryError(
          'POST_STATE_CHANGED',
          409,
          'This post changed state concurrently. Check its status and try again.'
        );
      }

      await client.post.updateMany({
        where: {
          organizationId: orgId,
          parentPostId: postId,
          deletedAt: null,
        },
        data: {
          publishDate: nextDate,
          ...(post.state === 'ERROR' ? { state: nextState, error: null } : {}),
        },
      });

      const updated = await this.loadStandaloneForMutation(client, postId, orgId);
      return { post: updated, unchanged: false };
    });
  }

  async editStandalonePost(
    orgId: string,
    postId: string,
    update: StandalonePostEditInput,
    now = new Date()
  ): Promise<{
    post: any;
    unchanged: boolean;
  }> {
    return this.runStandaloneTransaction(async (client) => {
      const post = await this.loadStandaloneForMutation(client, postId, orgId);
      assertStandalonePostMutable(post, { allowDeleted: false, nowMs: now.getTime() });

      const nextImageJson = JSON.stringify(update.rootImages);
      const nextSettingsJson = JSON.stringify(update.settings);
      const liveChildren = Array.isArray(post.childrenPost)
        ? post.childrenPost.filter((child: any) => !child.deletedAt)
        : [];
      const currentChild = liveChildren[0] ?? null;

      const rootUnchanged =
        post.content === update.rootContent &&
        (post.image ?? '[]') === nextImageJson &&
        (post.settings ?? '{}') === nextSettingsJson;
      const commentUnchanged =
        update.firstComment === undefined
          ? true
          : update.firstComment === null
            ? liveChildren.length === 0
            : liveChildren.length === 1 && currentChild.content === update.firstComment.content;

      if (rootUnchanged && commentUnchanged) {
        return { post, unchanged: true };
      }

      const journalMatch = post.publicationJournal == null ? Prisma.DbNull : post.publicationJournal;
      const claimed = await client.post.updateMany({
        where: {
          id: postId,
          organizationId: orgId,
          deletedAt: null,
          state: post.state,
          releaseId: null,
          publicationJournal: { equals: journalMatch },
        },
        data: {
          content: update.rootContent,
          image: nextImageJson,
          settings: nextSettingsJson,
        },
      });

      if (claimed.count !== 1) {
        const current = await this.loadStandaloneForMutation(client, postId, orgId);
        assertStandalonePostMutable(current, { allowDeleted: false, nowMs: now.getTime() });
        repositoryError(
          'POST_STATE_CHANGED',
          409,
          'This post changed state concurrently. Check its status and try again.'
        );
      }

      if (update.firstComment === null) {
        await client.post.updateMany({
          where: {
            organizationId: orgId,
            parentPostId: postId,
            deletedAt: null,
          },
          data: {
            deletedAt: now,
            parentPostId: null,
          },
        });
      } else if (update.firstComment !== undefined) {
        if (currentChild) {
          await client.post.updateMany({
            where: {
              id: currentChild.id,
              organizationId: orgId,
              parentPostId: postId,
              deletedAt: null,
            },
            data: {
              content: update.firstComment.content,
              settings: nextSettingsJson,
              publishDate: post.publishDate,
            },
          });
          if (liveChildren.length > 1) {
            await client.post.updateMany({
              where: {
                organizationId: orgId,
                parentPostId: postId,
                deletedAt: null,
                id: { not: currentChild.id },
              },
              data: {
                deletedAt: now,
                parentPostId: null,
              },
            });
          }
        } else {
          const existingDeletedChild = await client.post.findFirst({
            where: {
              id: update.firstComment.id,
              organizationId: orgId,
            },
            select: { id: true },
          });
          if (existingDeletedChild) {
            await client.post.updateMany({
              where: {
                id: update.firstComment.id,
                organizationId: orgId,
                deletedAt: { not: null },
              },
              data: {
                deletedAt: null,
                parentPostId: postId,
                group: post.group,
                state: post.state as State,
                publishDate: post.publishDate,
                content: update.firstComment.content,
                image: '[]',
                settings: nextSettingsJson,
                error: null,
              },
            });
          } else {
            await client.post.create({
              data: {
                id: update.firstComment.id,
                organizationId: orgId,
                integrationId: post.integrationId,
                parentPostId: postId,
                group: post.group,
                state: post.state as State,
                publishDate: post.publishDate,
                content: update.firstComment.content,
                delay: 0,
                image: '[]',
                settings: nextSettingsJson,
                researchSources: '[]',
                approvedSubmitForOrder: APPROVED_SUBMIT_FOR_ORDER.NO,
                creationMethod: post.creationMethod,
              },
            });
          }
        }
      }

      const updated = await this.loadStandaloneForMutation(client, postId, orgId);
      return { post: updated, unchanged: false };
    });
  }
}
