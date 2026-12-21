import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { isYouTubeDataRestricted } from '../integrations/youtube-data-policy';
import { AudienceCommentsRepository } from './audience-comments.repository';
import { YOUTUBE_COMMENT_RESTRICTION_REASON } from './providers/comment-provider.matrix';
import {
  computeWordEditShare,
  sha256Hex,
  summarizeEditDiff,
} from './audience-comments-security';
import type { CommentCalibrationReport } from './audience-comments.types';

@Injectable()
export class AudienceCommentsLearningService {
  constructor(
    private readonly repo: AudienceCommentsRepository,
    private readonly prisma: PrismaService
  ) {}

  async recordDraftDecision(params: {
    organizationId: string;
    integrationId: string;
    threadId: string;
    draftId: string;
    eventType:
      | 'APPROVED_UNCHANGED'
      | 'APPROVED_EDITED'
      | 'DISMISSED'
      | 'ESCALATED'
      | 'STYLE_CORRECTION'
      | 'FACT_CORRECTION';
    suggestedText?: string | null;
    finalText?: string | null;
    reason?: string | null;
    actorUserId?: string | null;
  }) {
    if (isYouTubeDataRestricted('youtube')) {
      const channel = await this.prisma.integration.findFirst({
        where: { id: params.integrationId, organizationId: params.organizationId },
        select: { providerIdentifier: true },
      });
      if (!channel || isYouTubeDataRestricted(channel.providerIdentifier)) return null;
    }
    const suggested = params.suggestedText ?? '';
    const finalText = params.finalText ?? '';
    const editShare =
      params.eventType === 'APPROVED_EDITED' && suggested && finalText
        ? computeWordEditShare(suggested, finalText)
        : params.eventType === 'APPROVED_UNCHANGED'
        ? 0
        : null;
    const editDiffSummary =
      params.eventType === 'APPROVED_EDITED' && suggested && finalText
        ? summarizeEditDiff(suggested, finalText)
        : null;

    const event = await this.repo.createFeedbackEvent({
      organizationId: params.organizationId,
      integrationId: params.integrationId,
      threadId: params.threadId,
      draftId: params.draftId,
      eventType: params.eventType,
      suggestedText: params.suggestedText ?? null,
      finalText: params.finalText ?? null,
      editDiffSummary,
      editShare,
      reason: params.reason ?? null,
      appliedToLearning: false,
      actorUserId: params.actorUserId ?? null,
    });

    // Mirror substantive owner edits into the existing BrandVoiceEdit table
    // so `avatar.learn` can consume them without duplicating voice storage.
    if (
      params.eventType === 'APPROVED_EDITED' &&
      suggested &&
      finalText &&
      editShare !== null &&
      editShare >= 0.1
    ) {
      const channel = await this.prisma.integration.findFirst({
        where: { id: params.integrationId, organizationId: params.organizationId },
        select: { providerIdentifier: true },
      });
      // Keep YouTube feedback channel-scoped. The brand-voice learning store
      // has no provider lineage and can outlive the authorization.
      if (channel?.providerIdentifier === 'youtube') return event;
      const pairHash = sha256Hex(`${params.organizationId}:${params.draftId}:${finalText}`);
      const defaultAvatar = await this.prisma.projectBrandProfile.findFirst({
        where: { organizationId: params.organizationId, isDefault: true },
        select: { id: true },
      });
      if (defaultAvatar) {
        await this.prisma.brandVoiceEdit
          .create({
            data: {
              organizationId: params.organizationId,
              avatarId: defaultAvatar.id,
              proposedText: suggested,
              sentText: finalText,
              pairHash,
              changed: true,
            } as any,
          })
          .catch(() => {
            // Keep comment approval non-blocking if optional voice edit mirror schema differs.
            return undefined;
          });
      }
    }

    return event;
  }

  async applyLearningRule(
    organizationId: string,
    actorUserId: string | null,
    params: {
      integrationId: string;
      eventId?: string;
      instruction: string;
      kind: 'STYLE' | 'FACT';
      revert?: boolean;
    }
  ) {
    if (isYouTubeDataRestricted('youtube')) {
      const channel = await this.prisma.integration.findFirst({
        where: { id: params.integrationId, organizationId },
        select: { providerIdentifier: true },
      });
      if (!channel) throw new NotFoundException('Канал не найден.');
      if (params.eventId && !await this.prisma.audienceCommentFeedbackEvent.findFirst({
        where: { id: params.eventId, organizationId, integrationId: params.integrationId },
        select: { id: true },
      })) throw new NotFoundException('Правило не найдено в канале.');
      if (!(params.revert && params.eventId) && isYouTubeDataRestricted(channel.providerIdentifier)) {
        throw new ConflictException(YOUTUBE_COMMENT_RESTRICTION_REASON);
      }
    }
    if (params.revert && params.eventId) {
      await this.repo.revertFeedbackEvent(organizationId, params.eventId);
      await this.repo.writeAuditLog({
        organizationId,
        integrationId: params.integrationId,
        action: 'LEARNING_RULE_REVERTED',
        actorType: 'USER',
        actorUserId,
        detailsJson: { eventId: params.eventId },
      });
      return { reverted: true, eventId: params.eventId };
    }

    const rule = {
      kind: params.kind,
      instruction: params.instruction.trim(),
      approvedByUserId: actorUserId,
      approvedAt: new Date().toISOString(),
    };

    const created = await this.repo.createFeedbackEvent({
      organizationId,
      integrationId: params.integrationId,
      threadId: params.eventId ?? 'manual-rule',
      eventType:
        params.kind === 'FACT' ? 'FACT_CORRECTION' : 'STYLE_CORRECTION',
      reason: params.instruction.trim(),
      appliedToLearning: true,
      learningRuleJson: rule,
      actorUserId,
    });

    await this.repo.writeAuditLog({
      organizationId,
      integrationId: params.integrationId,
      action: 'LEARNING_RULE_APPLIED',
      actorType: 'USER',
      actorUserId,
      detailsJson: rule,
    });

    return { applied: true, ruleEvent: created };
  }

  async getCalibrationReport(
    organizationId: string,
    integrationId?: string
  ): Promise<CommentCalibrationReport> {
    const events = await this.repo.listFeedbackEvents(organizationId, {
      integrationId,
      limit: 100,
      excludeRestricted: true,
    });

    let approvedUnchanged = 0;
    let approvedWithEdits = 0;
    let dismissed = 0;
    let escalated = 0;
    const editShares: number[] = [];
    const patternCounts = new Map<string, number>();

    for (const e of events) {
      if (e.eventType === 'APPROVED_UNCHANGED') approvedUnchanged += 1;
      if (e.eventType === 'APPROVED_EDITED') {
        approvedWithEdits += 1;
        if (typeof e.editShare === 'number') editShares.push(e.editShare);
        if (e.editDiffSummary) {
          patternCounts.set(
            e.editDiffSummary,
            (patternCounts.get(e.editDiffSummary) ?? 0) + 1
          );
        }
      }
      if (e.eventType === 'DISMISSED') dismissed += 1;
      if (e.eventType === 'ESCALATED') escalated += 1;
    }

    const totalEvaluated =
      approvedUnchanged + approvedWithEdits + dismissed + escalated;
    const averageEditShare = editShares.length
      ? Number(
          (
            editShares.reduce((acc, v) => acc + v, 0) / editShares.length
          ).toFixed(3)
        )
      : null;

    const approvalRate =
      totalEvaluated > 0
        ? (approvedUnchanged + approvedWithEdits) / totalEvaluated
        : 0;
    const readyForBroaderAutomation =
      totalEvaluated >= 30 &&
      approvalRate >= 0.8 &&
      (averageEditShare === null || averageEditShare <= 0.25);

    return {
      totalEvaluated,
      targetWindow: { min: 30, max: 50 },
      readyForBroaderAutomation,
      approvedUnchanged,
      approvedWithEdits,
      dismissed,
      escalated,
      averageEditShare,
      topCorrectionPatterns: [...patternCounts.entries()]
        .map(([pattern, count]) => ({ pattern, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6),
      pendingLearningSuggestions: events
        .filter((e) => !e.appliedToLearning && e.eventType === 'APPROVED_EDITED')
        .slice(0, 15)
        .map((e) => ({
          id: e.id,
          integrationId: e.integrationId,
          eventType: e.eventType,
          suggestedText: e.suggestedText,
          finalText: e.finalText,
          editShare: e.editShare,
          reason: e.reason,
          createdAt: e.createdAt.toISOString(),
        })),
      appliedRules: events
        .filter((e) => e.appliedToLearning && e.learningRuleJson)
        .map((e) => ({
          id: e.id,
          integrationId: e.integrationId,
          rule: e.learningRuleJson as Record<string, unknown>,
          createdAt: e.createdAt.toISOString(),
        })),
    };
  }
}
