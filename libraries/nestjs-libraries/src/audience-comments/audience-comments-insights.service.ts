import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { AudienceCommentsRepository } from './audience-comments.repository';
import type {
  AudienceInsightsReport,
  CommentCategory,
} from './audience-comments.types';

function shortTopicLabel(text: string | null | undefined, max = 90): string {
  const cleaned = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Без текста';
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

@Injectable()
export class AudienceCommentsInsightsService {
  constructor(
    private readonly repo: AudienceCommentsRepository,
    private readonly prisma: PrismaService
  ) {}

  async getInsights(
    organizationId: string,
    params: { integrationId?: string; days?: number } = {}
  ): Promise<AudienceInsightsReport> {
    const days = Math.max(1, Math.min(365, params.days ?? 30));
    const dateFrom = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const [summary, { items }] = await Promise.all([
      this.repo.getInboxSummary(organizationId),
      this.repo.listThreads(organizationId, {
        integrationId: params.integrationId,
        dateFrom,
        limit: 100,
        offset: 0,
      }),
    ]);

    const groupByTopic = (filterFn: (t: (typeof items)[number]) => boolean) => {
      const buckets = new Map<
        string,
        { topic: string; count: number; sampleThreadIds: string[]; sampleUrls: string[] }
      >();
      for (const t of items) {
        if (!filterFn(t)) continue;
        const topic = shortTopicLabel(t.latestCommentText);
        const key = topic.toLowerCase().slice(0, 48);
        const existing = buckets.get(key) ?? {
          topic,
          count: 0,
          sampleThreadIds: [],
          sampleUrls: [],
        };
        existing.count += 1;
        if (existing.sampleThreadIds.length < 5) existing.sampleThreadIds.push(t.id);
        const url = t.externalThreadUrl ?? t.externalPostUrl;
        if (url && !existing.sampleUrls.includes(url)) existing.sampleUrls.push(url);
        buckets.set(key, existing);
      }
      return [...buckets.values()].sort((a, b) => b.count - a.count).slice(0, 10);
    };

    const confusingMap = new Map<
      string,
      { externalPostId: string; postTitle: string | null; postUrl: string | null; count: number; threadIds: string[] }
    >();
    for (const t of items) {
      if (
        !['CLARIFICATION_REQUEST', 'GENUINE_QUESTION', 'AMBIGUOUS'].includes(
          t.category ?? ''
        )
      ) {
        continue;
      }
      const existing = confusingMap.get(t.externalPostId) ?? {
        externalPostId: t.externalPostId,
        postTitle: t.postTitle,
        postUrl: t.externalPostUrl,
        count: 0,
        threadIds: [],
      };
      existing.count += 1;
      existing.threadIds.push(t.id);
      confusingMap.set(t.externalPostId, existing);
    }

    const potentialCustomers = items
      .filter((t) => t.isPotentialLead || t.category === 'POTENTIAL_CUSTOMER')
      .sort((a, b) => (b.leadScore ?? 0) - (a.leadScore ?? 0))
      .slice(0, 25)
      .map((t) => ({
        threadId: t.id,
        integrationId: t.integrationId,
        platform: t.platform,
        author: t.externalAuthorName || t.externalAuthorHandle || 'Зритель',
        excerpt: shortTopicLabel(t.latestCommentText, 180),
        leadScore: t.leadScore ?? 0.8,
        reason: t.leadReason ?? null,
        url: t.externalThreadUrl ?? t.externalPostUrl ?? null,
      }));

    const suggestedContentSubjects = items
      .filter((t) =>
        ['CONTENT_SUGGESTION', 'RESOURCE_REQUEST', 'GENUINE_QUESTION'].includes(
          t.category ?? ''
        )
      )
      .slice(0, 12)
      .map((t) => ({
        title: shortTopicLabel(t.latestCommentText, 100),
        reason:
          t.category === 'CONTENT_SUGGESTION'
            ? 'Прямой запрос аудитории на тему'
            : t.category === 'RESOURCE_REQUEST'
            ? 'Запрос инструкции/шаблона от зрителя'
            : 'Частый вопрос в комментариях',
        sourceThreadIds: [t.id],
        category: (t.category as CommentCategory) ?? 'GENUINE_QUESTION',
      }));

    return {
      generatedAt: new Date().toISOString(),
      totalThreads: summary.total,
      unreadCount: summary.unread,
      unansweredCount: summary.unanswered,
      waitingApprovalCount: summary.waitingApproval,
      escalatedCount: summary.escalated,
      leadCount: summary.leads,
      errorCount: summary.errors,
      frequentlyAskedQuestions: groupByTopic(
        (t) => t.category === 'GENUINE_QUESTION'
      ),
      recurringProblems: groupByTopic((t) =>
        ['COMPLAINT_REPUTATION', 'CLARIFICATION_REQUEST'].includes(
          t.category ?? ''
        )
      ),
      tutorialRequests: groupByTopic((t) =>
        ['RESOURCE_REQUEST', 'CONTENT_SUGGESTION'].includes(t.category ?? '')
      ),
      discussionTopics: groupByTopic(
        (t) => t.category === 'DISAGREEMENT' || t.ownerReplyCount > 0
      ),
      confusingPublications: [...confusingMap.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 10),
      objectionsAndCriticism: groupByTopic((t) =>
        ['CONSTRUCTIVE_CRITICISM', 'DISAGREEMENT'].includes(t.category ?? '')
      ),
      potentialCustomers,
      suggestedContentSubjects,
    };
  }

  async convertThreadsToIdea(
    organizationId: string,
    actorUserId: string | null,
    params: {
      threadIds: string[];
      title?: string;
      note?: string;
    }
  ) {
    if (!params.threadIds.length) {
      throw new NotFoundException('Выберите хотя бы один комментарий.');
    }

    const threads = await this.prisma.audienceCommentThread.findMany({
      where: {
        organizationId,
        id: { in: params.threadIds },
      },
      orderBy: { latestCommentAt: 'desc' },
    });

    if (!threads.length) {
      throw new NotFoundException('Указанные комментарии не найдены.');
    }

    const primary = threads[0];
    const title =
      params.title?.trim() ||
      shortTopicLabel(primary.latestCommentText, 120);
    const sourceRefs = threads.map((t) => ({
      threadId: t.id,
      platform: t.platform,
      integrationId: t.integrationId,
      url: t.externalThreadUrl ?? t.externalPostUrl ?? null,
      excerpt: shortTopicLabel(t.latestCommentText, 240),
    }));
    const excerpt =
      params.note?.trim() ||
      threads
        .map((t) => `${t.externalAuthorName || t.platform}: ${t.latestCommentText ?? ''}`)
        .join('\n')
        .slice(0, 600);

    // Ensure a dedicated workspace subscription exists for audience-comment ideas.
    const subKey = `cf://audience-comments/${organizationId}`;
    let subscription = await this.prisma.contentLeadSubscription.findFirst({
      where: { organizationId, canonicalUrl: subKey },
    });
    if (!subscription) {
      subscription = await this.prisma.contentLeadSubscription.create({
        data: {
          organizationId,
          kind: 'URL',
          label: 'Комментарии аудитории',
          url: subKey,
          canonicalUrl: subKey,
          checkIntervalMinutes: 1440,
        } as any,
      });
    }

    const externalId = `comments:${threads
      .map((t) => t.id)
      .sort()
      .join(',')
      .slice(0, 180)}`;

    const existingLead = await this.prisma.contentLead.findFirst({
      where: { organizationId, subscriptionId: subscription.id, externalId },
    });

    const lead =
      existingLead ??
      (await this.prisma.contentLead.create({
        data: {
          organizationId,
          subscriptionId: subscription.id,
          externalId,
          title,
          excerpt,
          sourceUrl: primary.externalThreadUrl ?? primary.externalPostUrl ?? null,
          sourceRefsJson: sourceRefs as any,
          reasonRu: `Создано из ${threads.length} коммент. аудитории (${primary.platform}).`,
          reasonEn: `Created from ${threads.length} audience comment(s) (${primary.platform}).`,
          status: 'NEW',
          discoveredAt: new Date(),
        } as any,
      }));

    await this.repo.writeAuditLog({
      organizationId,
      integrationId: primary.integrationId,
      threadId: primary.id,
      action: 'CONVERTED_TO_IDEA',
      actorType: 'USER',
      actorUserId,
      detailsJson: { leadId: lead.id, threadIds: params.threadIds },
    });

    return {
      leadId: lead.id,
      title: lead.title,
      status: lead.status,
      sourceRefs,
    };
  }
}
