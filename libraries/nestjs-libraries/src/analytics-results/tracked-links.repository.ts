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
    totalClicks: number
  ): Promise<void> {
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
   * to `postId` and `integrationId` (plus `trackedPostId` and `releaseGroupId` if already indexed),
   * without touching links already attached to a different `postId`.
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
    const trackedPost = await this.findTrackedPostByNativePostId(
      organizationId,
      params.postId
    );
    const matchingLinks = await this.db.analyticsTrackedLink.findMany({
      where: {
        organizationId,
        shortUrl: { in: [...params.shortUrls] },
        OR: [{ postId: null }, { postId: params.postId }],
      },
      select: { id: true },
    });
    if (!matchingLinks.length) return 0;

    const updated = await this.db.analyticsTrackedLink.updateMany({
      where: {
        organizationId,
        id: { in: matchingLinks.map((l: any) => l.id) },
      },
      data: {
        postId: params.postId,
        integrationId: params.integrationId,
        ...(trackedPost ? { trackedPostId: trackedPost.id } : {}),
        ...(trackedPost?.releaseGroupId
          ? { releaseGroupId: trackedPost.releaseGroupId }
          : {}),
      },
    });
    return updated?.count ?? matchingLinks.length;
  }
}
