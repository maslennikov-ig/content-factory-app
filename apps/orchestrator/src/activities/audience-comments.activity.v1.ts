import { Injectable, Logger } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { AudienceCommentsSyncService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-sync.service';
import { AudienceCommentsTelegramService } from '@contentfactory/nestjs-libraries/audience-comments/telegram/audience-comments-telegram.service';

@Injectable()
@Activity()
export class AudienceCommentsActivityV1 {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: AudienceCommentsSyncService,
    private readonly telegram: AudienceCommentsTelegramService
  ) {}

  @ActivityMethod()
  async syncDueAudienceCommentsV1() {
    const orgs = await this.prisma.integration.findMany({
      where: { deletedAt: null, disabled: false },
      select: { organizationId: true },
      distinct: ['organizationId'],
    });
    const results = [];
    for (const { organizationId } of orgs) {
      results.push(await this.sync.syncWorkspaceChannels(organizationId, {
        onDraftReady: (payload) => this.telegram.notifyDraftReady(payload),
      }));
    }
    // The existing daily schedule fires at 09:00 UTC. Check again on the
    // regular sync cadence for custom digest hours and quiet-hours deferral.
    // sendDailyDigest owns the shared durable per-day delivery claim.
    try {
      await this.sendAudienceCommentsDigestsV1();
    } catch {
      new Logger(AudienceCommentsActivityV1.name).warn('Could not check due audience comment digests.');
    }
    return { organizations: orgs.length, results };
  }

  @ActivityMethod()
  async syncChannelAudienceCommentsV1(input: {
    organizationId: string;
    integrationId: string;
    isBackfill?: boolean;
  }) {
    return this.sync.syncChannel(input.organizationId, input.integrationId, {
      isBackfill: input.isBackfill,
      onDraftReady: (payload) => this.telegram.notifyDraftReady(payload),
    });
  }

  @ActivityMethod()
  async processDueAutoRepliesV1() {
    const activePolicies = await this.prisma.audienceCommentPolicy.findMany({
      where: { mode: 'AUTOMATIC', paused: false, enabledForAutoReply: true },
      select: { organizationId: true },
      distinct: ['organizationId'],
    });
    const results = [];
    for (const { organizationId } of activePolicies) {
      results.push({
        organizationId,
        ...(await this.sync.processDueAutoReplies(organizationId)),
      });
    }
    return { organizations: activePolicies.length, results };
  }

  @ActivityMethod()
  async sendAudienceCommentsDigestsV1() {
    const policies = await this.prisma.audienceCommentPolicy.findMany({
      where: { scopeType: 'WORKSPACE_DEFAULT' },
      select: { organizationId: true },
    });
    const digests = [];
    for (const { organizationId } of policies) {
      const digest = await this.telegram.sendDailyDigest(organizationId);
      if (digest.sent) {
        digests.push({ organizationId, prepared: true, length: digest.length });
      }
    }
    return { prepared: digests.length, digests };
  }
}
