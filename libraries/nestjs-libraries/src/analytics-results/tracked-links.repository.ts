import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';

@Injectable()
export class TrackedLinksRepository {
  constructor(private readonly prisma: PrismaRepository<any>) {}

  private get db(): Record<string, any> {
    return this.prisma.model as Record<string, any>;
  }

  async findWorkspaceSettings(organizationId: string): Promise<any | null> {
    if (!this.db.analyticsWorkspaceLinkSettings) return null;
    return this.db.analyticsWorkspaceLinkSettings.findUnique({
      where: { organizationId },
    });
  }

  async upsertWorkspaceSettings(
    organizationId: string,
    data: {
      provider: 'BUILTIN' | 'KUTT';
      kuttEndpoint: string | null;
      kuttDomain: string | null;
      encryptedKuttApiKey: string | null;
    }
  ): Promise<any> {
    return this.db.analyticsWorkspaceLinkSettings.upsert({
      where: { organizationId },
      create: {
        organizationId,
        ...data,
      },
      update: data,
    });
  }

  async hasOwnedIntegration(
    organizationId: string,
    integrationId: string
  ): Promise<boolean> {
    const ch = await this.db.integration.findFirst({
      where: { id: integrationId, organizationId, deletedAt: null },
      select: { id: true },
    });
    return Boolean(ch);
  }

  async hasOwnedPost(organizationId: string, postId: string): Promise<boolean> {
    const p = await this.db.post.findFirst({
      where: { id: postId, organizationId, deletedAt: null },
      select: { id: true },
    });
    return Boolean(p);
  }

  async findOwnedTrackedPost(
    organizationId: string,
    trackedPostId: string
  ): Promise<{ id: string; postId: string | null; releaseGroupId: string | null } | null> {
    if (!this.db.analyticsTrackedPost) return null;
    return this.db.analyticsTrackedPost.findFirst({
      where: { id: trackedPostId, organizationId },
      select: { id: true, postId: true, releaseGroupId: true },
    });
  }

  async findTrackedPostByNativePostId(
    organizationId: string,
    postId: string
  ): Promise<{ id: string; releaseGroupId: string | null } | null> {
    if (!this.db.analyticsTrackedPost) return null;
    return this.db.analyticsTrackedPost.findFirst({
      where: { organizationId, postId },
      select: { id: true, releaseGroupId: true },
    });
  }

  async hasOwnedReleaseGroup(
    organizationId: string,
    releaseGroupId: string
  ): Promise<boolean> {
    if (!this.db.analyticsReleaseGroup) return false;
    const rg = await this.db.analyticsReleaseGroup.findFirst({
      where: { id: releaseGroupId, organizationId },
      select: { id: true },
    });
    return Boolean(rg);
  }

  async createTrackedLink(data: {
    organizationId: string;
    code: string;
    targetUrl: string;
    shortUrl: string;
    provider: string;
    externalLinkId: string | null;
    integrationId: string | null;
    postId: string | null;
    trackedPostId: string | null;
    releaseGroupId: string | null;
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    utmContent: string | null;
  }): Promise<any> {
    return this.db.analyticsTrackedLink.create({ data });
  }

  /**
   * Public short-link lookup + atomic aggregate UTC-day click increment (`GET /r/:code`).
   * Stores zero IP, User-Agent, cookies, or visitor identifiers.
   */
  async resolveAndIncrementRedirectClick(
    code: string,
    dayBucket: Date,
    now: Date
  ): Promise<{ targetUrl: string } | null> {
    const link = await this.db.analyticsTrackedLink.findUnique({
      where: { code },
      select: {
        id: true,
        organizationId: true,
        targetUrl: true,
      },
    });
    if (!link) return null;

    let safeTarget: URL;
    try {
      safeTarget = new URL(link.targetUrl);
    } catch {
      return null;
    }
    if (safeTarget.protocol !== 'https:' && safeTarget.protocol !== 'http:') {
      return null;
    }

    await this.db.$transaction([
      this.db.analyticsTrackedLink.update({
        where: {
          organizationId_id: {
            organizationId: link.organizationId,
            id: link.id,
          },
        },
        data: {
          totalClicks: { increment: 1 },
          lastClickedAt: now,
        },
      }),
      this.db.analyticsTrackedLinkDailyClick.upsert({
        where: {
          organizationId_linkId_dayBucket: {
            organizationId: link.organizationId,
            linkId: link.id,
            dayBucket,
          },
        },
        create: {
          organizationId: link.organizationId,
          linkId: link.id,
          dayBucket,
          clicks: 1,
        },
        update: {
          clicks: { increment: 1 },
        },
      }),
    ]);

    return { targetUrl: safeTarget.toString() };
  }

  async updateTotalClicks(
    organizationId: string,
    linkId: string,
    totalClicks: number,
    dailyDelta?: { dayBucket: Date; delta: number; now: Date }
  ): Promise<void> {
    if (dailyDelta && dailyDelta.delta > 0 && this.db.analyticsTrackedLinkDailyClick) {
      await this.db.$transaction([
        this.db.analyticsTrackedLink.update({
          where: {
            organizationId_id: {
              organizationId,
              id: linkId,
            },
          },
          data: {
            totalClicks,
            lastClickedAt: dailyDelta.now,
          },
        }),
        this.db.analyticsTrackedLinkDailyClick.upsert({
          where: {
            organizationId_linkId_dayBucket: {
              organizationId,
              linkId,
              dayBucket: dailyDelta.dayBucket,
            },
          },
          create: {
            organizationId,
            linkId,
            dayBucket: dailyDelta.dayBucket,
            clicks: dailyDelta.delta,
          },
          update: {
            clicks: { increment: dailyDelta.delta },
          },
        }),
      ]);
      return;
    }
    await this.db.analyticsTrackedLink.update({
      where: {
        organizationId_id: {
          organizationId,
          id: linkId,
        },
      },
      data: { totalClicks },
    });
  }

  async listWorkspaceKuttLinksForRefresh(
    organizationId: string,
    staleBefore: Date,
    take = 50
  ): Promise<any[]> {
    if (!this.db.analyticsTrackedLink) return [];
    return this.db.analyticsTrackedLink.findMany({
      where: {
        organizationId,
        provider: 'KUTT',
        externalLinkId: { not: null },
        updatedAt: { lte: staleBefore },
      },
      orderBy: { updatedAt: 'asc' },
      take,
    });
  }

  async listOrganizationLinks(
    organizationId: string,
    shortUrls?: readonly string[]
  ): Promise<any[]> {
    if (!this.db.analyticsTrackedLink) return [];
    return this.db.analyticsTrackedLink.findMany({
      where: {
        organizationId,
        ...(shortUrls ? { shortUrl: { in: [...shortUrls] } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  /**
   * Binds workspace-owned tracked short links appearing in a saved post's body
   * to `postId` and `integrationId` (plus `trackedPostId` and `releaseGroupId` if already indexed).
   * If a pre-created link was already bound to an errored/draft sibling post in the same workspace,
   * re-binds it to the active post and propagates any resolved `releaseGroupId`.
   */
  async bindShortUrlsToPost(
    organizationId: string,
    params: {
      shortUrls: readonly string[];
      postId: string;
      integrationId: string;
    }
  ): Promise<number> {
    if (!this.db.analyticsTrackedLink || !params.shortUrls.length) return 0;
    const [trackedPost, currentPost] = await Promise.all([
      this.findTrackedPostByNativePostId(organizationId, params.postId),
      this.db.post?.findFirst
        ? this.db.post.findFirst({
            where: { id: params.postId, organizationId, deletedAt: null },
            select: { id: true, group: true, state: true },
          })
        : Promise.resolve(null),
    ]);

    const candidates = await this.db.analyticsTrackedLink.findMany({
      where: {
        organizationId,
        shortUrl: { in: [...params.shortUrls] },
      },
      select: {
        id: true,
        postId: true,
        trackedPostId: true,
        releaseGroupId: true,
      },
    });
    if (!candidates.length) return 0;

    const otherPostIds = [
      ...new Set(
        candidates
          .map((c: any) => c.postId)
          .filter(
            (pid: unknown): pid is string =>
              typeof pid === 'string' && pid !== params.postId
          )
      ),
    ];
    const otherPostsById = new Map<
      string,
      { id: string; group: string | null; state: string }
    >();
    const siblingReleaseByPostId = new Map<string, string>();
    if (otherPostIds.length) {
      const [otherPosts, otherTracked] = await Promise.all([
        this.db.post?.findMany
          ? this.db.post.findMany({
              where: {
                organizationId,
                id: { in: otherPostIds },
                deletedAt: null,
              },
              select: { id: true, group: true, state: true },
            })
          : Promise.resolve([]),
        this.db.analyticsTrackedPost?.findMany
          ? this.db.analyticsTrackedPost.findMany({
              where: {
                organizationId,
                postId: { in: otherPostIds },
              },
              select: { postId: true, releaseGroupId: true },
            })
          : Promise.resolve([]),
      ]);
      for (const p of otherPosts) {
        otherPostsById.set(p.id, p);
      }
      for (const tp of otherTracked) {
        if (tp.postId && tp.releaseGroupId) {
          siblingReleaseByPostId.set(tp.postId, tp.releaseGroupId);
        }
      }
    }

    let boundCount = 0;
    for (const link of candidates) {
      const existingOwner = link.postId
        ? otherPostsById.get(link.postId) ?? null
        : null;
      const sameMultiChannelGroup =
        Boolean(currentPost?.group) &&
        Boolean(existingOwner?.group) &&
        currentPost.group === existingOwner?.group;
      const previousOwnerInactive =
        Boolean(link.postId) &&
        link.postId !== params.postId &&
        (!existingOwner ||
          existingOwner.state === 'ERROR' ||
          existingOwner.state === 'DRAFT');

      const resolvedReleaseGroupId =
        trackedPost?.releaseGroupId ??
        (link.postId ? siblingReleaseByPostId.get(link.postId) ?? null : null) ??
        link.releaseGroupId ??
        null;

      if (
        !link.postId ||
        link.postId === params.postId ||
        previousOwnerInactive
      ) {
        await this.db.analyticsTrackedLink.updateMany({
          where: { organizationId, id: link.id },
          data: {
            postId: params.postId,
            integrationId: params.integrationId,
            ...(trackedPost ? { trackedPostId: trackedPost.id } : {}),
            ...(resolvedReleaseGroupId
              ? { releaseGroupId: resolvedReleaseGroupId }
              : {}),
          },
        });
        boundCount += 1;
      } else if (
        sameMultiChannelGroup &&
        resolvedReleaseGroupId &&
        link.releaseGroupId !== resolvedReleaseGroupId
      ) {
        await this.db.analyticsTrackedLink.updateMany({
          where: { organizationId, id: link.id },
          data: { releaseGroupId: resolvedReleaseGroupId },
        });
        boundCount += 1;
      }
    }
    return boundCount;
  }
}
