import { PrismaRepository } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import dayjs from 'dayjs';
import { Integration, Prisma, State } from '@prisma/client';
import { makeId } from '@contentfactory/nestjs-libraries/services/make.is';
import { IntegrationTimeDto } from '@contentfactory/nestjs-libraries/dtos/integrations/integration.time.dto';
import { UploadFactory } from '@contentfactory/nestjs-libraries/upload/upload.factory';
import { PlugDto } from '@contentfactory/nestjs-libraries/dtos/plugs/plug.dto';
import type { ContentLanguage } from '@contentfactory/nestjs-libraries/dtos/content.language';
import { credentialProviderFamily } from '@contentfactory/nestjs-libraries/integrations/social/credential-families';
import { deleteYoutubeChannel, type YouTubeCleanup } from './youtube-channel-revocation';
import { admitGoogleConnection } from './youtube-grant-barrier';
import { recordAuthorization, saveYouTubeRefresh, selectYouTubeChannel, type GoogleConnection } from './youtube-authorization';
import { youtubeAvatarReference } from '../../../upload/youtube-avatar-reference';

export type ExtensionIntegrationSnapshot = Pick<Integration,
  'id' | 'organizationId' | 'internalId' | 'providerIdentifier' | 'token' | 'customInstanceDetails'>;
export type ExtensionIntegrationUpdate = Pick<Prisma.IntegrationUpdateManyMutationInput,
  'token' | 'refreshToken' | 'tokenExpiration' | 'customInstanceDetails' | 'refreshNeeded'>;

/**
 * The posting slots a newly connected channel starts with
 * (`content-factory-next-2q28.21`).
 *
 * `Integration.postingTimes` stores minutes after midnight UTC. The schema
 * default (`120, 400, 700`) reads as 05:00, 09:40 and 14:40 in Moscow, so a
 * channel with «Бронь» on booked its first post at five in the morning. The
 * schema default stays — changing it is a migration and it would not touch
 * existing channels anyway — and every new channel gets these times at
 * creation instead.
 *
 * 09:00, 13:00 and 19:00 in the person's own time. The connect request carries
 * the offset the calendar shows (`dayjs.tz().utcOffset()`, minutes east of
 * UTC); when it is missing or unreadable the times are Moscow's, which is where
 * this product's people are.
 */

/** 09:00, 13:00, 19:00 as minutes after local midnight. */
export const DEFAULT_LOCAL_POSTING_MINUTES = [540, 780, 1140] as const;

/** Moscow is UTC+3 all year. */
export const MOSCOW_UTC_OFFSET_MINUTES = 180;

const DAY_MINUTES = 24 * 60;

export function defaultPostingTimes(
  utcOffsetMinutes?: number | null
): { time: number }[] {
  const offset =
    typeof utcOffsetMinutes === 'number' &&
    Number.isFinite(utcOffsetMinutes) &&
    Math.abs(utcOffsetMinutes) <= 14 * 60
      ? utcOffsetMinutes
      : MOSCOW_UTC_OFFSET_MINUTES;
  return DEFAULT_LOCAL_POSTING_MINUTES.map((local) => ({
    time: (((local - offset) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES,
  }));
}

const channelVisiblePostsWhere = (org: string): Prisma.PostWhereInput => ({
  organizationId: org,
  deletedAt: null,
  parentPostId: null,
  state: { in: [State.PUBLISHED, State.QUEUE, State.ERROR] },
});

@Injectable()
export class IntegrationRepository {
  private storage = UploadFactory.createStorage();
  constructor(
    private _integration: PrismaRepository<'integration' | 'projectBrandProfile' | '$transaction'>,
    private _posts: PrismaRepository<'post'>,
    private _plugs: PrismaRepository<'plugs'>,
    private _exisingPlugData: PrismaRepository<'exisingPlugData'>,
    private _customers: PrismaRepository<'customer'>,
    private _mentions: PrismaRepository<'mentions'>
  ) {}

  getMentions(platform: string, q: string) {
    return this._mentions.model.mentions.findMany({
      where: {
        platform,
        OR: [
          {
            name: {
              contains: q,
              mode: 'insensitive',
            },
          },
          {
            username: {
              contains: q,
              mode: 'insensitive',
            },
          },
        ],
      },
      orderBy: {
        name: 'asc',
      },
      take: 100,
      select: {
        name: true,
        username: true,
        image: true,
      },
    });
  }

  insertMentions(
    platform: string,
    mentions: { name: string; username: string; image: string }[]
  ) {
    if (mentions.length === 0) {
      return [] as any[];
    }
    return this._mentions.model.mentions.createMany({
      data: mentions.map((mention) => ({
        platform,
        name: mention.name,
        username: mention.username,
        image: mention.image,
      })),
      skipDuplicates: true,
    });
  }

  async checkPreviousConnections(org: string, id: string) {
    const findIt = await this._integration.model.integration.findMany({
      where: {
        rootInternalId: id,
      },
      select: {
        organizationId: true,
        id: true,
      },
    });

    if (findIt.some((f) => f.organizationId === org)) {
      return false;
    }

    return findIt.length > 0;
  }

  updateProviderSettings(org: string, id: string, settings: string) {
    return this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        additionalSettings: settings,
      },
    });
  }

  updateContentLanguage(
    org: string,
    id: string,
    contentLanguage: ContentLanguage
  ) {
    return this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        contentLanguage,
      },
      select: {
        id: true,
        contentLanguage: true,
      },
    });
  }

  /**
   * Карточка канала и то немногое, что нужно, чтобы её прочесть.
   *
   * Колонок пять, а не вся строка: в строке канала лежит токен доступа, и
   * тащить его ради шести настроек письма — значит носить секрет туда, где он
   * не нужен. Язык здесь потому, что от него зависят умолчания (в русском
   * Telegram эмодзи есть, в английском нет), имя и площадка — потому, что их
   * показывает экран.
   */
  getWritingProfile(org: string, id: string) {
    return this._integration.model.integration.findFirst({
      where: {
        id,
        organizationId: org,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        providerIdentifier: true,
        contentLanguage: true,
        writingProfile: true,
      },
    });
  }

  /**
   * Есть ли у области такой аватар (`content-factory-next-97dq.38`): карточка
   * канала может назвать только свой, и удалённый уже не свой.
   */
  async hasAvatar(org: string, avatarId: string): Promise<boolean> {
    const found = await this._integration.model.projectBrandProfile.findFirst({
      where: { id: avatarId, organizationId: org, deletedAt: null },
      select: { id: true },
    });
    return Boolean(found);
  }

  /**
   * Сохранить карточку или вернуть канал к умолчаниям.
   *
   * `null` — не пустая карточка, а её отсутствие: умолчания провайдера. Это
   * ровно то, что делает `DELETE` на той же двери.
   */
  updateWritingProfile(org: string, id: string, profile: unknown | null) {
    return this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        writingProfile: profile === null ? Prisma.DbNull : (profile as any),
      },
      select: {
        id: true,
        name: true,
        providerIdentifier: true,
        contentLanguage: true,
        writingProfile: true,
      },
    });
  }

  /** Режим плана канала (`97dq.57`); `NULL` читается как «Бронь». */
  getPlanMode(org: string, id: string) {
    return this._integration.model.integration.findFirst({
      where: { id, organizationId: org, deletedAt: null },
      select: { id: true, planMode: true },
    });
  }

  async updatePlanMode(org: string, id: string, planMode: string) {
    const saved = await this._integration.model.integration.updateMany({
      where: { id, organizationId: org, deletedAt: null },
      data: { planMode },
    });
    return saved.count;
  }

  async setTimes(org: string, id: string, times: IntegrationTimeDto) {
    return this._integration.model.integration.update({
      select: {
        id: true,
      },
      where: {
        id,
        organizationId: org,
      },
      data: {
        postingTimes: JSON.stringify(times.time),
      },
    });
  }

  getPlug(plugId: string) {
    return this._plugs.model.plugs.findFirst({
      where: {
        id: plugId,
      },
      include: {
        integration: true,
      },
    });
  }

  async getPlugs(orgId: string, integrationId: string) {
    return this._plugs.model.plugs.findMany({
      where: {
        integrationId,
        organizationId: orgId,
        activated: true,
      },
      include: {
        integration: {
          select: {
            id: true,
            providerIdentifier: true,
          },
        },
      },
    });
  }

  async updateIntegration(id: string, params: Partial<Integration>, expectedToken?: string, startedAt = new Date()) {
    const organizationId = params.organizationId;
    if (!organizationId) {
      throw new NotFoundException('Integration not found');
    }

    const fresh = await this._integration.model.integration.findUnique({
      where: { id, organizationId },
      select: {
        rootInternalId: true,
        refreshToken: true,
        tokenExpiration: true,
        providerIdentifier: true,
      },
    });
    if (!fresh) {
      throw new NotFoundException('Integration not found');
    }

    if (fresh.providerIdentifier === 'youtube') {
      const updated = await this._integration.model.$transaction(tx =>
        selectYouTubeChannel(tx, organizationId, id, params, expectedToken || '', startedAt)
      );
      await this.restoreChannelAnalyticsOnReconnect(organizationId, updated.id);
      return updated;
    }

    const existing = await this._integration.model.integration.findUnique({
      where: {
        organizationId_internalId: {
          organizationId,
          internalId: params.internalId,
        },
      },
    });

    if (existing && existing.providerIdentifier !== fresh.providerIdentifier) {
      throw new ConflictException({
        code: 'CF_CHANNEL_PROVIDER_COLLISION',
        message: 'This connection conflicts with another channel in this workspace. Your existing channel has not been changed.',
      });
    }

    if (
      params.picture &&
      (params.picture.indexOf(process.env.CLOUDFLARE_BUCKET_URL!) === -1 ||
        params.picture.indexOf(process.env.FRONTEND_URL!) === -1)
    ) {
      params.picture = await this.storage.uploadSimple(params.picture);
    }

    if (existing && existing.id !== id) {
      await this._posts.model.post.updateMany({
        where: {
          integrationId: id,
        },
        data: {
          deletedAt: new Date(),
        },
      });

      await this._integration.model.integration.update({
        where: {
          id,
          organizationId,
          providerIdentifier: fresh.providerIdentifier,
        },
        data: {
          internalId: `deleted_${params.internalId}_${makeId(10)}`,
          deletedAt: new Date(),
        },
      });
    }

    const updated = await this._integration.model.integration.update({
      where: {
        ...(existing ? { id: existing.id } : { id }),
        organizationId,
        providerIdentifier: fresh.providerIdentifier,
      },
      data: {
        ...params,
        ...(fresh.rootInternalId ? { rootInternalId: fresh.rootInternalId } : {}),
        ...(fresh.refreshToken ? { refreshToken: fresh.refreshToken } : {}),
        ...(fresh.tokenExpiration ? { tokenExpiration: fresh.tokenExpiration } : {}),
        disabled: false,
        deletedAt: null,
        refreshNeeded: false,
      },
    });
    await this.restoreChannelAnalyticsOnReconnect(organizationId, updated.id);
    return updated;
  }

  async disconnectChannel(org: string, id: string) {
    const updated = await this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        refreshNeeded: true,
      },
    });
    await this.scrubChannelAnalyticsOnRevoke(org, id, 'hide');
    return updated;
  }

  async getDefaultBrandProfileId(org: string): Promise<string | null> {
    const defaults = await this.resolveNewChannelWorkspaceDefaults(org);
    return defaults.brandProfileId ?? null;
  }

  private async resolveNewChannelWorkspaceDefaults(
    org: string
  ): Promise<{ contentLanguage?: string; brandProfileId?: string }> {
    try {
      const model = (
        this._integration.model as unknown as {
          projectBrandProfile?: {
            findFirst(args: unknown): Promise<{
              id: string;
              activeVersion?: { content?: unknown } | null;
            } | null>;
          };
        }
      ).projectBrandProfile;
      if (!model?.findFirst) return {};
      const profile = await model.findFirst({
        where: { organizationId: org, deletedAt: null },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          activeVersion: { select: { content: true } },
        },
      });
      if (!profile) return {};
      const rawLang = (
        profile.activeVersion?.content as
          | { voice?: { defaultLanguage?: unknown } }
          | undefined
      )?.voice?.defaultLanguage;
      const contentLanguage =
        typeof rawLang === 'string' && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(rawLang.trim())
          ? rawLang.trim().toLowerCase()
          : undefined;
      return {
        brandProfileId: profile.id,
        ...(contentLanguage ? { contentLanguage } : {}),
      };
    } catch {
      return {};
    }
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
    refreshToken: string | null = '',
    expiresIn = 999999999,
    username?: string,
    isBetweenSteps = false,
    refresh?: string,
    timezone?: number,
    customInstanceDetails?: string,
    google?: GoogleConnection
  ) {
    // Only `create` reads this: a reconnected channel keeps its own times.
    const postTimes = {
      postingTimes: JSON.stringify(defaultPostingTimes(timezone)),
    };
    const workspaceDefaults = !refresh
      ? await this.resolveNewChannelWorkspaceDefaults(org)
      : {};
    const isYT = provider === 'youtube';
    // A replacement system-user grant has its own lifecycle. An absent expiry
    // means no scheduled expiration, including on an existing Page channel.
    const systemGrant = provider === 'instagram' && Boolean(customInstanceDetails);
    const avatar = isYT ? { picture: youtubeAvatarReference(picture) } : picture ? { picture } : {};
    const write = (target: Pick<Prisma.TransactionClient,'integration'>) => target.integration.upsert({
      where: {
        organizationId_internalId: {
          internalId,
          organizationId: org,
        },
        // The legacy unique key has no provider. Keep the provider in the
        // write predicate so a coincident external ID cannot replace a channel,
        // including when two different connections race to create that key.
        providerIdentifier: provider,
      },
      create: {
        type: type as any,
        name,
        providerIdentifier: provider,
        token,
        profile: username,
        ...avatar,
        inBetweenSteps: isBetweenSteps,
        refreshToken: refreshToken || '',
        ...(expiresIn
          ? { tokenExpiration: new Date(Date.now() + expiresIn * 1000) }
          : {}),
        internalId,
        ...postTimes,
        organizationId: org,
        refreshNeeded: false,
        rootInternalId: google?.subject || internalId,
        ...(workspaceDefaults.contentLanguage
          ? { contentLanguage: workspaceDefaults.contentLanguage }
          : {}),
        ...(customInstanceDetails ? { customInstanceDetails } : {}),
        additionalSettings: additionalSettings
          ? JSON.stringify(additionalSettings)
          : '[]',
      },
      update: {
        ...(additionalSettings
          ? { additionalSettings: JSON.stringify(additionalSettings) }
          : {}),
        ...(customInstanceDetails ? { customInstanceDetails } : {}),
        type: type as any,
        ...(!refresh
          ? {
              inBetweenSteps: isBetweenSteps,
            }
          : {}),
        ...(name ? { name } : {}),
        ...avatar,
        ...(google?.subject ? { rootInternalId: google.subject } : {}),
        ...(username ? { profile: username } : {}),
        providerIdentifier: provider,
        token,
        // Other providers may omit a still-valid refresh token on reconnect.
        ...(systemGrant ? { refreshToken: '' } : refreshToken ? { refreshToken } : {}),
        ...(expiresIn
          ? { tokenExpiration: new Date(Date.now() + expiresIn * 1000) }
          : systemGrant ? {tokenExpiration: null} : {}),
        internalId,
        organizationId: org,
        deletedAt: null,
        refreshNeeded: false,
      },
    });
    const upsert = await (isYT || (provider === 'gmb' && google)
      ? this._integration.model.$transaction(async tx => {
          if (!google?.subject) throw new ConflictException('Please restart Google authorization.');
          await admitGoogleConnection(tx, google.subject, google.startedAt);
          const current = await tx.integration.findUnique({
            where: { organizationId_internalId: { organizationId: org, internalId } },
          });
          if (current?.deletedAt || (isYT && refresh && !current) ||
              (isYT && !refreshToken && current && current.rootInternalId !== google.subject)) {
            throw new ConflictException('This authorization changed. Please start a new connection.');
          }
          const saved = await write(tx);
          if (isYT) await recordAuthorization(tx, saved, google.actor);
          return saved;
        })
      : write(this._integration.model)
    ).catch(async (error: unknown) => {
      const code = (error as { code?: string })?.code;
      if (code === 'P2002' || code === 'P2025') {
        const existing = await this._integration.model.integration.findUnique({
          where: { organizationId_internalId: { organizationId: org, internalId } },
          select: { providerIdentifier: true },
        });
        if (existing && existing.providerIdentifier !== provider) {
          throw new ConflictException({
            code: 'CF_CHANNEL_PROVIDER_COLLISION',
            message: 'This connection conflicts with another channel in this workspace. Your existing channel has not been changed.',
          });
        }
      }
      throw error;
    });

    if (oneTimeToken && !isYT) {
      const rootId =
        (
          await this._integration.model.integration.findFirst({
            where: {
              organizationId: org,
              internalId: internalId,
            },
          })
        )?.rootInternalId || internalId;

      await this._integration.model.integration.updateMany({
        where: {
          id: {
            not: upsert.id,
          },
          rootInternalId: rootId,
          organizationId: org,
          providerIdentifier: { in: credentialProviderFamily(provider) },
        },
        data: {
          token,
          ...(refreshToken ? { refreshToken } : {}),
          refreshNeeded: false,
          ...(expiresIn
            ? { tokenExpiration: new Date(Date.now() + expiresIn * 1000) }
            : {}),
        },
      });
    }

    await this.restoreChannelAnalyticsOnReconnect(org, upsert.id);
    return upsert;
  }

  needsToBeRefreshed() {
    return this._integration.model.integration.findMany({
      where: {
        tokenExpiration: {
          lte: dayjs().add(1, 'day').toDate(),
        },
        inBetweenSteps: false,
        deletedAt: null,
        refreshNeeded: false,
      },
    });
  }

  async setBetweenRefreshSteps(id: string) {
    return this._integration.model.integration.update({
      where: {
        id,
      },
      data: {
        inBetweenSteps: true,
      },
    });
  }
  refreshNeeded(org: string, id: string) {
    return this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        refreshNeeded: true,
      },
    });
  }

  updateNameAndUrl(id: string, name: string, url: string) {
    return this._integration.model.integration.update({
      where: {
        id,
        deletedAt: null,
      },
      data: {
        ...(name ? { name } : {}),
        ...(url ? { picture: url } : {}),
      },
    });
  }

  getIntegrationById(org: string, id: string) {
    return this._integration.model.integration.findFirst({
      where: {
        organizationId: org,
        id,
      },
    });
  }

  async updateExtensionIntegration(
    snapshot: ExtensionIntegrationSnapshot,
    data: ExtensionIntegrationUpdate
  ) {
    const { count } = await this._integration.model.integration.updateMany({
      where: {
        id: snapshot.id,
        organizationId: snapshot.organizationId,
        internalId: snapshot.internalId,
        providerIdentifier: snapshot.providerIdentifier,
        token: snapshot.token,
        customInstanceDetails: snapshot.customInstanceDetails,
        deletedAt: null,
        disabled: false,
      },
      data,
    });
    return count === 1;
  }

  async getIntegrationForOrder(
    id: string,
    order: string,
    user: string,
    org: string
  ) {
    const integration = await this._posts.model.post.findFirst({
      where: {
        integrationId: id,
        submittedForOrder: {
          id: order,
          messageGroup: {
            OR: [
              { sellerId: user },
              { buyerId: user },
              { buyerOrganizationId: org },
            ],
          },
        },
      },
      select: {
        integration: {
          select: {
            id: true,
            name: true,
            picture: true,
            inBetweenSteps: true,
            providerIdentifier: true,
          },
        },
      },
    });

    return integration?.integration;
  }

  updateDisplayName(org: string, id: string, name: string) {
    return this._integration.model.integration.update({
      where: { id, organizationId: org, deletedAt: null },
      data: { displayName: name.trim() || null },
      select: { id: true, name: true, displayName: true },
    });
  }

  getCustomerById(orgId: string, id: string) {
    return this._customers.model.customer.findFirst({ where: { id, orgId, deletedAt: null } });
  }

  getCustomerByName(orgId: string, name: string) {
    return this._customers.model.customer.findFirst({ where: { orgId, name, deletedAt: null } });
  }

  updateCustomerName(orgId: string, id: string, name: string) {
    return this._customers.model.customer.update({
      where: { id, orgId, deletedAt: null },
      data: { name },
      select: { id: true, name: true },
    });
  }

  async updateOnCustomerName(org: string, id: string, name: string) {
    const customer = !name
      ? undefined
      : (await this._customers.model.customer.findFirst({
          where: {
            orgId: org,
            name,
          },
        })) ||
        (await this._customers.model.customer.create({
          data: {
            name,
            orgId: org,
          },
        }));

    return this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        customer: !customer
          ? { disconnect: true }
          : {
              connect: {
                id: customer.id,
              },
            },
      },
    });
  }

  updateIntegrationGroup(org: string, id: string, group: string) {
    return this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
      },
      data: !group
        ? {
            customer: {
              disconnect: true,
            },
          }
        : {
            customer: {
              connect: {
                id: group,
              },
            },
          },
    });
  }

  customers(orgId: string) {
    return this._customers.model.customer.findMany({
      where: {
        orgId,
        deletedAt: null,
      },
    });
  }

  getIntegrationsList(org: string) {
    return this._integration.model.integration.findMany({
      where: {
        organizationId: org,
        deletedAt: null,
      },
      include: {
        customer: true,
      },
    });
  }

  /**
   * Список каналов для дверей, которые его печатают.
   *
   * Отдельный метод, а не `select` внутри `getIntegrationsList`, потому что у
   * общего списка восемь вызывающих, и часть из них читает строку иначе:
   * `intake.service` смотрит на `deletedAt`, чтобы отсеять удалённый канал.
   * Сузить общий метод — тихо отдать таким читателям `undefined` там, где
   * раньше было значение; узкая дверь такой цены не стоит.
   *
   * Поля здесь — ровно те, которые печатает `GET /integrations/list` (и
   * подмножество которых печатает `GET /public/v1/integrations`). Секретов
   * среди них нет: `token`, `refreshToken`, `tokenExpiration` и
   * `customInstanceDetails` в ответ не попадали никогда, а до этого метода
   * всё равно ехали в память сервиса и контроллера. `customer` берётся
   * целиком — ответ двери отдаёт его как есть, и форма не меняется.
   */
  getIntegrationsForChannelList(org: string) {
    const visiblePosts = channelVisiblePostsWhere(org);
    return this._integration.model.integration.findMany({
      where: {
        organizationId: org,
        deletedAt: null,
      },
      select: {
        id: true,
        internalId: true,
        name: true,
        displayName: true,
        picture: true,
        providerIdentifier: true,
        type: true,
        disabled: true,
        inBetweenSteps: true,
        refreshNeeded: true,
        profile: true,
        postingTimes: true,
        additionalSettings: true,
        contentLanguage: true,
        writingProfile: true,
        createdAt: true,
        customer: true,
        _count: {
          select: {
            posts: { where: visiblePosts },
          },
        },
        posts: {
          where: visiblePosts,
          orderBy: { publishDate: 'desc' },
          take: 1,
          select: { publishDate: true },
        },
      },
    });
  }

  getIntegrationTokenHealth(org: string) {
    return this._integration.model.integration.findMany({
      where: {
        organizationId: org,
        deletedAt: null,
      },
      select: {
        id: true,
        providerIdentifier: true,
        refreshNeeded: true,
        disabled: true,
        tokenExpiration: true,
        refreshToken: true,
      },
    });
  }

  /** Short cards for the assistant picker, bounded before rows leave Prisma. */
  browseChannels(organizationId: string, query: { q?: string; cursor?: string; ids?: string[]; limit: number }) {
    return this._integration.model.integration.findMany({
      where: {
        organizationId,
        deletedAt: null,
        ...(query.ids ? { id: { in: query.ids } } : query.cursor ? { id: { gt: query.cursor } } : {}),
        ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
      },
      take: Math.min(50, Math.max(1, query.limit)) + 1,
      orderBy: { id: 'asc' },
      select: { id: true, name: true, disabled: true, refreshNeeded: true, inBetweenSteps: true },
    });
  }

  /** The recent root posts shown on a channel page, with no provider secrets. */
  getChannelPosts(org: string, id: string, limit: number) {
    const visiblePosts = channelVisiblePostsWhere(org);
    return this._integration.model.integration.findFirst({
      where: {
        id,
        organizationId: org,
        deletedAt: null,
      },
      select: {
        id: true,
        _count: {
          select: {
            posts: { where: visiblePosts },
          },
        },
        posts: {
          where: visiblePosts,
          orderBy: { publishDate: 'desc' },
          take: limit,
          select: {
            id: true,
            content: true,
            publishDate: true,
            state: true,
          },
        },
      },
    });
  }

  async disableChannel(org: string, id: string) {
    await this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        disabled: true,
      },
    });
    await this.scrubChannelAnalyticsOnRevoke(org, id, 'hide');
  }

  async enableChannel(org: string, id: string) {
    await this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
        deletedAt: null,
      },
      data: {
        disabled: false,
      },
    });
    const trackedModel = (this._integration.model as any)?.analyticsTrackedPost;
    if (trackedModel?.updateMany) {
      await trackedModel
        .updateMany({
          where: { organizationId: org, integrationId: id },
          data: { visibilityState: 'ACTIVE' },
        })
        .catch((): undefined => undefined);
    }
  }

  getPostsForChannel(org: string, id: string) {
    // `integrationId: undefined` is not «no channel» to Prisma, it is «any
    // channel»; an empty id would group every post of the workspace
    // (`content-factory-next-fn33.90.3`).
    if (!id) {
      throw new Error('getPostsForChannel requires a channel id');
    }
    return this._posts.model.post.groupBy({
      by: ['group'],
      where: {
        organizationId: org,
        integrationId: id,
        deletedAt: null,
      },
    });
  }

  async deleteChannel(org: string, id: string) {
    const updated = await this._integration.model.integration.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        deletedAt: new Date(),
      },
    });
    await this.scrubChannelAnalyticsOnRevoke(org, id, 'purge');
    return updated;
  }

  async deleteYoutubeChannel(org: string, id: string, actions: YouTubeCleanup) {
    return deleteYoutubeChannel(this._integration.model, org, id, actions);
  }

  saveYouTubeRefresh(snapshot: Integration, auth: Parameters<typeof saveYouTubeRefresh>[2]) {
    return saveYouTubeRefresh(this._integration.model, snapshot, auth);
  }

  private async restoreChannelAnalyticsOnReconnect(org: string, id: string) {
    if (!org || !id) return;
    const db = this._integration.model as any;
    if (!db?.analyticsTrackedPost?.updateMany) return;
    try {
      await db.analyticsTrackedPost.updateMany({
        where: {
          organizationId: org,
          integrationId: id,
          visibilityState: 'HIDDEN_DISCONNECTED',
        },
        data: { visibilityState: 'ACTIVE' },
      });
    } catch {
      // Safe fallback when mock Prisma clients in unit tests omit analytics tables
    }
  }

  private async scrubChannelAnalyticsOnRevoke(
    org: string,
    id: string,
    mode: 'hide' | 'purge'
  ) {
    if (!org || !id) return;
    const db = this._integration.model as any;
    if (!db?.analyticsTrackedPost) return;
    try {
      if (mode === 'purge') {
        const rows = await db.analyticsTrackedPost.findMany({
          where: { organizationId: org, integrationId: id },
          select: { id: true, source: true },
        });
        const allIds = (rows ?? []).map((r: any) => r.id);
        const externalIds = (rows ?? [])
          .filter((r: any) => r.source === 'EXTERNAL')
          .map((r: any) => r.id);
        if (allIds.length && db.analyticsPostMetricSnapshot?.deleteMany) {
          await db.analyticsPostMetricSnapshot.deleteMany({
            where: {
              organizationId: org,
              trackedPostId: { in: allIds },
            },
          });
        }
        if (externalIds.length && db.analyticsTrackedLink?.updateMany) {
          await db.analyticsTrackedLink.updateMany({
            where: {
              organizationId: org,
              trackedPostId: { in: externalIds },
            },
            data: { trackedPostId: null },
          });
        }
        await db.analyticsTrackedPost.deleteMany({
          where: {
            organizationId: org,
            integrationId: id,
            source: 'EXTERNAL',
          },
        });
        await db.analyticsTrackedPost.updateMany({
          where: { organizationId: org, integrationId: id, source: 'NATIVE' },
          data: { visibilityState: 'HIDDEN_DISCONNECTED' },
        });
      } else {
        // Temporary disconnect / token refreshNeeded hides externally cached platform posts while keeping workspace-owned NATIVE posts intact.
        await db.analyticsTrackedPost.updateMany({
          where: {
            organizationId: org,
            integrationId: id,
            source: 'EXTERNAL',
          },
          data: { visibilityState: 'HIDDEN_DISCONNECTED' },
        });
      }
    } catch {
      // Safe fallback when mock Prisma clients in unit tests omit analytics tables
    }
  }

  async checkForDeletedOnceAndUpdate(org: string, page: string) {
    return this._integration.model.integration.updateMany({
      where: {
        organizationId: org,
        internalId: page,
        deletedAt: {
          not: null,
        },
      },
      data: {
        internalId: makeId(10),
      },
    });
  }

  async disableIntegrations(org: string, totalChannels: number) {
    const getChannels = await this._integration.model.integration.findMany({
      where: {
        organizationId: org,
        disabled: false,
        deletedAt: null,
      },
      take: totalChannels,
      select: {
        id: true,
      },
    });

    for (const channel of getChannels) {
      await this._integration.model.integration.update({
        where: {
          id: channel.id,
        },
        data: {
          disabled: true,
        },
      });
    }
  }

  getPlugsByIntegrationId(org: string, id: string) {
    return this._plugs.model.plugs.findMany({
      where: {
        organizationId: org,
        integrationId: id,
      },
    });
  }

  createOrUpdatePlug(org: string, integrationId: string, body: PlugDto) {
    return this._plugs.model.plugs.upsert({
      where: {
        organizationId: org,
        plugFunction_integrationId: {
          integrationId,
          plugFunction: body.func,
        },
      },
      create: {
        integrationId,
        organizationId: org,
        plugFunction: body.func,
        data: JSON.stringify(body.fields),
        activated: true,
      },
      update: {
        data: JSON.stringify(body.fields),
      },
      select: {
        activated: true,
      },
    });
  }

  changePlugActivation(orgId: string, plugId: string, status: boolean) {
    return this._plugs.model.plugs.update({
      where: {
        organizationId: orgId,
        id: plugId,
      },
      data: {
        activated: !!status,
      },
    });
  }

  async loadExisingData(
    methodName: string,
    integrationId: string,
    id: string[]
  ) {
    return this._exisingPlugData.model.exisingPlugData.findMany({
      where: {
        integrationId,
        methodName,
        value: {
          in: id,
        },
      },
    });
  }

  async saveExisingData(
    methodName: string,
    integrationId: string,
    value: string[]
  ) {
    return this._exisingPlugData.model.exisingPlugData.createMany({
      data: value.map((p) => ({
        integrationId,
        methodName,
        value: p,
      })),
    });
  }

  async updateChannelProfileMetadata(
    org: string,
    id: string,
    metadata: { name?: string; picture?: string; profile?: string }
  ) {
    const data: Prisma.IntegrationUpdateManyMutationInput = {
      ...(metadata.name ? { name: metadata.name } : {}),
      ...(metadata.picture ? { picture: metadata.picture } : {}),
      ...(metadata.profile ? { profile: metadata.profile } : {}),
    };
    if (Object.keys(data).length === 0) {
      return this.getIntegrationById(org, id);
    }
    await this._integration.model.integration.updateMany({
      where: {
        id,
        organizationId: org,
        deletedAt: null,
      },
      data,
    });
    return this.getIntegrationById(org, id);
  }

  async getPostingTimes(orgId: string, integrationsId?: string) {
    return this._integration.model.integration.findMany({
      where: {
        ...(integrationsId ? { id: integrationsId } : {}),
        organizationId: orgId,
        disabled: false,
        deletedAt: null,
      },
      select: {
        postingTimes: true,
      },
    });
  }
}
