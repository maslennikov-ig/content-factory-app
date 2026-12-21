import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { IntegrationManager } from '@contentfactory/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@contentfactory/nestjs-libraries/database/prisma/posts/posts.service';
import { purgeExpiredYouTubeAudienceData } from '@contentfactory/nestjs-libraries/audience-comments/youtube-audience-retention';
import { inspectYouTubeGrant } from '@contentfactory/nestjs-libraries/database/prisma/integrations/youtube-retention';
import { processYouTubeRemoval } from '@contentfactory/nestjs-libraries/database/prisma/integrations/youtube-channel-revocation';
import { lockGoogleChanges } from '@contentfactory/nestjs-libraries/database/prisma/integrations/youtube-grant-barrier';

@Injectable()
export class YouTubeRetentionScheduler implements OnModuleInit {
  private readonly logger = new Logger(YouTubeRetentionScheduler.name);
  private running = false;

  constructor(
    private readonly db: PrismaService,
    private readonly manager: IntegrationManager,
    private readonly integrations: IntegrationService,
    private readonly posts: PostsService,
  ) {}

  onModuleInit() {
    void this.reconcile();
  }

  private async inspectGrants() {
    const now = new Date();
    const due = await this.db.$transaction(async tx => {
      const barrier = await lockGoogleChanges(tx);
      if (barrier.lastCheckAt && now.getTime() - barrier.lastCheckAt.getTime() < 12 * 60 * 60_000) return false;
      await tx.youTubeGrantBarrier.update({ where: { id: 'google' }, data: { lastCheckAt: now } });
      return true;
    });
    if (!due) return;
    const channels = await this.db.integration.findMany({
      where: { providerIdentifier: 'youtube', NOT: { internalId: { startsWith: 'removed:' } } },
      select: { id: true, organizationId: true },
    });
    for (const { id, organizationId } of channels) {
      try {
        const channel = await this.db.integration.findFirst({ where: { id, organizationId, providerIdentifier: 'youtube' } });
        if (channel) await inspectYouTubeGrant(this.db, channel, this.manager.getSocialIntegration('youtube'), now);
      } catch {
        this.logger.warn('YouTube authorization check deferred.');
      }
    }
    await purgeExpiredYouTubeAudienceData(this.db, now);
  }

  private async drain() {
    const jobs = await this.db.youTubeRemoval.findMany({
      where: { state: { in: ['REVOKE', 'PURGE', 'CACHE'] }, nextAttemptAt: { lte: new Date() } },
      orderBy: { nextAttemptAt: 'asc' }, take: 100,
    });
    const actions = this.integrations.youtubeCleanupActions((org, id) => this.posts.deleteChannelPosts(org, id));
    for (const job of jobs) {
      try {
        await processYouTubeRemoval(this.db, job, actions);
      } catch {
        this.logger.warn('YouTube data removal pending retry.');
      }
    }
  }

  @Interval(60_000)
  async reconcile() {
    if (this.running) return;
    this.running = true;
    try {
      await this.drain();
      await this.inspectGrants();
      await this.drain();
    } catch {
      this.logger.error('YouTube removal reconciliation needs attention.');
    } finally {
      this.running = false;
    }
  }
}
