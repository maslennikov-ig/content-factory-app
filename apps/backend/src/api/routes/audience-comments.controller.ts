import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization, User } from '@prisma/client';
import { GetOrgFromRequest } from '@contentfactory/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@contentfactory/nestjs-libraries/user/user.from.request';
import { CheckPolicies } from '@contentfactory/backend/services/auth/permissions/permissions.ability';
import {
  AuthorizationActions,
  Sections,
} from '@contentfactory/backend/services/auth/permissions/permission.exception.class';
import { AudienceCommentsRepository } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments.repository';
import { AudienceCommentsPolicyService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-policy.service';
import { AudienceCommentsContextService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-context.service';
import { AudienceCommentsSyncService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-sync.service';
import { AudienceCommentsDeliveryService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-delivery.service';
import { AudienceCommentsLearningService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-learning.service';
import { AudienceCommentsInsightsService } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments-insights.service';
import { CommentProviderRegistry } from '@contentfactory/nestjs-libraries/audience-comments/providers/comment-provider.registry';
import type {
  CommentPriority,
  CommentThreadStatus,
} from '@contentfactory/nestjs-libraries/audience-comments/audience-comments.types';
import {
  ApplyCommentLearningRuleDto,
  ArchiveThreadsDto,
  ApproveCommentDraftDto,
  BulkApproveCommentDraftsDto,
  ConvertCommentsToIdeaDto,
  DismissCommentDraftDto,
  EditCommentDraftDto,
  EscalateCommentThreadDto,
  GenerateCommentDraftDto,
  ManualReplyCommentDto,
  MarkCommentThreadReadDto,
  PauseCommentAutomationDto,
  ResumeCommentAutomationDto,
  SendCommentDraftDto,
  SkipCommentThreadDto,
  SyncCommentsDto,
  UpdateCommentSettingsDto,
  UpdateCommentSourceDto,
  YouTubeConsentDecisionDto,
} from '@contentfactory/nestjs-libraries/dtos/audience-comments/audience-comments.dto';

@ApiTags('Audience Comments')
@Controller('/audience-comments')
export class AudienceCommentsController {
  constructor(
    private readonly repo: AudienceCommentsRepository,
    private readonly policy: AudienceCommentsPolicyService,
    private readonly context: AudienceCommentsContextService,
    private readonly sync: AudienceCommentsSyncService,
    private readonly delivery: AudienceCommentsDeliveryService,
    private readonly learning: AudienceCommentsLearningService,
    private readonly insights: AudienceCommentsInsightsService,
    private readonly registry: CommentProviderRegistry
  ) {}

  @Get('/channels/:integrationId/data-consent')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  youtubeConsent(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('integrationId') integrationId: string
  ) {
    return this.repo.youtubeConsentView(org.id, integrationId, user.id);
  }

  @Put('/channels/:integrationId/data-consent')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  decideYoutubeConsent(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('integrationId') integrationId: string,
    @Body() input: YouTubeConsentDecisionDto
  ) {
    return this.repo.updateYouTubeConsent(org.id, integrationId, user.id, input);
  }

  @Get('/threads')
  async listThreads(
    @GetOrgFromRequest() org: Organization,
    @Query('platform') platform?: string,
    @Query('integrationId') integrationId?: string,
    @Query('externalPostId') externalPostId?: string,
    @Query('trackedPostId') trackedPostId?: string,
    @Query('campaignId') campaignId?: string,
    @Query('status') status?: CommentThreadStatus,
    @Query('category') category?: string,
    @Query('priority') priority?: CommentPriority,
    @Query('unread') unread?: string,
    @Query('unanswered') unanswered?: string,
    @Query('isPotentialLead') isPotentialLead?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('search') search?: string,
    @Query('sort') sort?: 'newest' | 'oldest' | 'priority' | 'unanswered',
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('archiveBefore') archiveBefore?: string
  ) {
    return this.repo.listThreads(org.id, {
      platform,
      integrationId,
      externalPostId,
      trackedPostId,
      campaignId,
      status,
      category,
      priority,
      unread: unread === 'true' ? true : unread === 'false' ? false : undefined,
      unanswered:
        unanswered === 'true'
          ? true
          : unanswered === 'false'
          ? false
          : undefined,
      isPotentialLead:
        isPotentialLead === 'true'
          ? true
          : isPotentialLead === 'false'
          ? false
          : undefined,
      dateFrom: dateFrom ? new Date(dateFrom) : undefined,
      dateTo: dateTo ? new Date(dateTo) : undefined,
      archiveBefore: archiveBefore !== undefined ? new Date(archiveBefore) : undefined,
      search,
      sort,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Get('/summary')
  async getSummary(@GetOrgFromRequest() org: Organization) {
    const [summary, settings] = await Promise.all([
      this.repo.getInboxSummary(org.id),
      this.policy.listSettingsOverview(org.id),
    ]);
    return {
      ...summary,
      globalPaused: settings.globalPaused,
      channelsCount: settings.channels.length,
    };
  }

  @Get('/capabilities')
  async getCapabilities(@GetOrgFromRequest() org: Organization) {
    const overview = await this.policy.listSettingsOverview(org.id);
    return {
      matrix: this.registry.getMatrix(),
      channels: overview.channels.map((ch) => ({
        integrationId: ch.integrationId,
        name: ch.name,
        provider: ch.provider,
        mode: ch.mode,
        paused: ch.paused,
        intakeEnabled: ch.intakeEnabled,
        capabilities: ch.capabilities,
        syncHealth: ch.syncHealth,
      })),
    };
  }

  @Get('/insights')
  async getInsights(
    @GetOrgFromRequest() org: Organization,
    @Query('integrationId') integrationId?: string,
    @Query('days') days?: string
  ) {
    return this.insights.getInsights(org.id, {
      integrationId,
      days: days ? Number(days) : undefined,
    });
  }

  @Get('/leads')
  async listLeads(
    @GetOrgFromRequest() org: Organization,
    @Query('integrationId') integrationId?: string,
    @Query('days') days?: string
  ) {
    const report = await this.insights.getInsights(org.id, {
      integrationId,
      days: days ? Number(days) : undefined,
    });
    return {
      total: report.potentialCustomers.length,
      leads: report.potentialCustomers,
    };
  }

  @Get('/calibration')
  async getCalibration(
    @GetOrgFromRequest() org: Organization,
    @Query('integrationId') integrationId?: string
  ) {
    return this.learning.getCalibrationReport(org.id, integrationId);
  }

  @Get('/settings')
  async getSettings(@GetOrgFromRequest() org: Organization) {
    return this.policy.listSettingsOverview(org.id);
  }

  @Get('/history')
  async getHistory(
    @GetOrgFromRequest() org: Organization,
    @Query('threadId') threadId?: string,
    @Query('integrationId') integrationId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ) {
    const items = await this.repo.listAuditLogs(org.id, {
      threadId,
      integrationId,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
    return { items };
  }

  @Get('/threads/:id')
  async getThread(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    const thread = await this.repo.findThreadById(org.id, id);
    if (!thread) {
      throw new NotFoundException('Ветка комментария не найдена.');
    }
    const effectivePolicy = await this.policy.resolveEffectivePolicy(org.id, {
      integrationId: thread.integrationId,
      trackedPostId: thread.trackedPostId,
      platform: thread.platform,
    });
    const ctx = await this.context.buildThreadContext(org.id, id);
    return { thread, context: ctx.snapshot, policy: effectivePolicy };
  }

  @Post('/sync')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async syncComments(
    @GetOrgFromRequest() org: Organization,
    @Body() body: SyncCommentsDto
  ) {
    if (body.integrationId) {
      return this.sync.syncChannel(org.id, body.integrationId, {
        isBackfill: body.isBackfill,
        limitPosts: body.limitPosts,
      });
    }
    return this.sync.syncWorkspaceChannels(org.id, {
      isBackfill: body.isBackfill,
      limitPosts: body.limitPosts,
    });
  }

  @Post('/threads/:id/draft')
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.AI],
    [AuthorizationActions.Create, Sections.EDITOR]
  )
  async generateDraft(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: GenerateCommentDraftDto
  ) {
    return this.sync.generateDraftForThread(org.id, id, {
      source: 'AI_ON_DEMAND',
      extraInstruction: body.extraInstruction,
      forceDraft: body.forceDraft ?? true,
    });
  }

  @Patch('/drafts/:draftId')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async editDraft(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('draftId') draftId: string,
    @Body() body: EditCommentDraftDto
  ) {
    return this.delivery.editDraft(
      org.id,
      user?.id ?? null,
      draftId,
      body.text,
      body.expectedRevision
    );
  }

  @Post('/drafts/:draftId/approve')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async approveDraft(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('draftId') draftId: string,
    @Body() body: ApproveCommentDraftDto
  ) {
    return this.delivery.approveDraft(
      org.id,
      user?.id ?? null,
      'WEB_UI',
      draftId,
      body.expectedRevision
    );
  }

  @Post('/drafts/:draftId/send')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async sendDraft(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('draftId') draftId: string,
    @Body() body: SendCommentDraftDto
  ) {
    return this.delivery.sendApprovedDraft(org.id, user?.id ?? null, 'WEB_UI', {
      draftId,
      expectedDigest: body.expectedDigest,
      idempotencyKey: body.idempotencyKey,
    });
  }

  @Post('/drafts/bulk-approve')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async bulkApproveDrafts(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: BulkApproveCommentDraftsDto
  ) {
    return this.delivery.bulkApproveDrafts(
      org.id,
      user?.id ?? null,
      'WEB_UI',
      body.draftIds
    );
  }

  @Post('/drafts/:draftId/dismiss')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async dismissDraft(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('draftId') draftId: string,
    @Body() body: DismissCommentDraftDto
  ) {
    return this.delivery.dismissDraft(
      org.id,
      user?.id ?? null,
      'WEB_UI',
      draftId,
      body.reason
    );
  }

  @Post('/deliveries/:deliveryId/reconcile')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async reconcileDelivery(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('deliveryId') deliveryId: string
  ) {
    return this.delivery.reconcileDelivery(
      org.id,
      user?.id ?? null,
      deliveryId
    );
  }

  @Post('/threads/:id/reply')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  async sendManualReply(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('id') id: string,
    @Body() body: ManualReplyCommentDto
  ) {
    return this.delivery.sendManualReply(org.id, user?.id ?? null, 'WEB_UI', {
      threadId: id,
      text: body.text,
      expectedCommentHash: body.expectedCommentHash,
      idempotencyKey: body.idempotencyKey,
    });
  }

  @Post('/threads/archive')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  archiveThreads(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: ArchiveThreadsDto
  ) {
    return this.repo.archiveThreads(org.id, user.id, body);
  }

  @Post('/threads/:id/restore')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async restoreThread(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('id') id: string
  ) {
    const thread = await this.repo.findThreadById(org.id, id);
    if (!thread) throw new NotFoundException('Ветка не найдена.');
    return this.repo.restoreThread(org.id, user.id, thread.integrationId, id);
  }

  @Post('/threads/:id/skip')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async skipThread(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('id') id: string,
    @Body() body: SkipCommentThreadDto
  ) {
    const thread = await this.repo.findThreadById(org.id, id);
    if (!thread) throw new NotFoundException('Ветка не найдена.');
    await this.repo.updateThread(org.id, id, {
      status: 'SKIPPED',
      unread: false,
    });
    await this.repo.invalidatePendingDrafts(
      org.id,
      id,
      'Комментарий пропущен.'
    );
    await this.repo.writeAuditLog({
      organizationId: org.id,
      integrationId: thread.integrationId,
      threadId: id,
      action: 'THREAD_SKIPPED',
      actorType: 'USER',
      actorUserId: user?.id ?? null,
      detailsJson: { reason: body.reason ?? null },
    });
    return { ok: true, threadId: id, status: 'SKIPPED' };
  }

  @Post('/threads/:id/escalate')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async escalateThread(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('id') id: string,
    @Body() body: EscalateCommentThreadDto
  ) {
    const thread = await this.repo.findThreadById(org.id, id);
    if (!thread) throw new NotFoundException('Ветка не найдена.');
    await this.repo.updateThread(org.id, id, {
      status: 'ESCALATED',
      priority: 'HIGH',
      escalationReason:
        body.reason ?? 'Эскалировано вручную для проверки владельцем.',
    });
    await this.repo.invalidatePendingDrafts(
      org.id,
      id,
      'Требуется проверка владельцем.'
    );
    await this.repo.writeAuditLog({
      organizationId: org.id,
      integrationId: thread.integrationId,
      threadId: id,
      action: 'THREAD_ESCALATED',
      actorType: 'USER',
      actorUserId: user?.id ?? null,
      detailsJson: { reason: body.reason ?? null },
    });
    return { ok: true, threadId: id, status: 'ESCALATED' };
  }

  @Post('/threads/:id/read')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async markRead(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: MarkCommentThreadReadDto
  ) {
    await this.repo.updateThread(org.id, id, {
      unread: body.unread ?? false,
    });
    return { ok: true, threadId: id, unread: body.unread ?? false };
  }

  @Post('/ideas')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  async convertToIdea(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: ConvertCommentsToIdeaDto
  ) {
    return this.insights.convertThreadsToIdea(org.id, user?.id ?? null, body);
  }

  @Post('/learning/rules')
  @CheckPolicies([AuthorizationActions.Update, Sections.EDITOR])
  async applyLearningRule(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: ApplyCommentLearningRuleDto
  ) {
    return this.learning.applyLearningRule(org.id, user?.id ?? null, body);
  }

  @Patch('/sources')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async updateSource(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: UpdateCommentSourceDto
  ) {
    return this.policy.setIntake(org.id, user.id, body.integrationId, body.enabled);
  }

  @Patch('/settings')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async updateSettings(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: UpdateCommentSettingsDto
  ) {
    return this.policy.updatePolicy(org.id, user?.id ?? null, 'USER', body);
  }

  @Post('/automation/pause')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async pauseAutomation(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: PauseCommentAutomationDto
  ) {
    return this.policy.pauseAutomation(org.id, user?.id ?? null, 'USER', body);
  }

  @Post('/automation/resume')
  @CheckPolicies([AuthorizationActions.Update, Sections.ADMIN])
  async resumeAutomation(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: ResumeCommentAutomationDto
  ) {
    return this.policy.resumeAutomation(org.id, user?.id ?? null, 'USER', body);
  }
}
