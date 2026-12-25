import { ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { AudienceCommentThread, Prisma } from '@prisma/client';
import { assertYouTubeWriteFence } from '../database/prisma/integrations/youtube-write-fence';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { isYouTubeDataRestricted } from '../integrations/youtube-data-policy';
import {
  safeLeadUrl,
  SOURCE_REF_CAP,
  type LeadSourceRefsV1,
} from '../content-intelligence/leads/lead-source-refs';
import { AudienceCommentsRepository } from './audience-comments.repository';
import { sha256Hex } from './audience-comments-security';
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

function commentSourceUrl(thread: {
  id: string;
  integrationId: string;
  externalThreadUrl: string | null;
  externalPostUrl: string | null;
}): string | null {
  if (safeLeadUrl(thread.externalThreadUrl)) return thread.externalThreadUrl;
  if (safeLeadUrl(thread.externalPostUrl)) return thread.externalPostUrl;
  const frontend = process.env.FRONTEND_URL;
  if (!safeLeadUrl(frontend)) return null;
  const url = new URL('/comments', frontend);
  url.searchParams.set('integrationId', thread.integrationId);
  url.searchParams.set('thread', thread.id);
  return safeLeadUrl(url.href) ? url.href : null;
}

function isUniqueConflict(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'P2002';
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
      this.repo.getInboxSummary(organizationId, {
        excludeRestricted: true,
        ...(isYouTubeDataRestricted('youtube') ? { integrationId: params.integrationId } : {}),
      }),
      this.repo.listThreads(organizationId, {
        excludeRestricted: true,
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
    if (!actorUserId) {
      throw new UnauthorizedException('Для сохранения идеи требуется пользователь.');
    }

    const threadIds = [...new Set(params.threadIds)].sort();
    if (!threadIds.length) {
      throw new NotFoundException('Выберите хотя бы один комментарий.');
    }

    const threads = await this.prisma.audienceCommentThread.findMany({
      where: {
        organizationId,
        id: { in: threadIds },
      },
      orderBy: [{ latestCommentAt: 'desc' }, { id: 'asc' }],
    });

    if (threads.length !== threadIds.length) {
      throw new NotFoundException('Указанные комментарии не найдены.');
    }
    if (threads.some(t => isYouTubeDataRestricted(t.platform))) {
      throw new ConflictException('Комментарии YouTube нельзя переносить в идеи.');
    }
    const channelIds = [...new Set(threads.map(t => t.integrationId))];
    const channels = await this.prisma.integration.findMany({
      where: { organizationId, id: { in: channelIds } },
      select: { id: true, providerIdentifier: true },
    });
    const eligibleIds = new Set(channels.filter(c => !isYouTubeDataRestricted(c.providerIdentifier)).map(c => c.id));
    if (channelIds.some(id => !eligibleIds.has(id))) {
      throw new ConflictException('Проверьте подключение выбранных каналов. Комментарии YouTube нельзя переносить в идеи.');
    }

    const youtubeIds = [...new Set(threads.filter(t => t.platform === 'youtube').map(t => t.integrationId))].sort();
    const persist = async (tx: Prisma.TransactionClient, threads: AudienceCommentThread[]) => {
      const primary = threads[0];
      const title =
        params.title?.trim() ||
        shortTopicLabel(primary.latestCommentText, 120);
      const sourceRefs = threads.map((t) => ({
        threadId: t.id,
        platform: t.platform,
        integrationId: t.integrationId,
        url: commentSourceUrl(t),
        excerpt: shortTopicLabel(t.latestCommentText, 240),
      }));
      const excerpt =
        params.note?.trim() ||
        threads
          .map((t) => `${t.externalAuthorName || t.platform}: ${t.latestCommentText ?? ''}`)
          .join('\n')
          .slice(0, 600);

      // Ideas captured by hand have no scheduled external feed. Give them an
      // internal, archived subscription so the existing idea queue can retain
      // its source name without adding a fake feed or taking a subscription slot.
      // Archived subscriptions keep their ideas; listLeads reads those independently.
      const subKey = `cf://audience-comments/${organizationId}`;
      const subscriptionWhere = { kind: 'URL', canonicalUrl: subKey };
      let subscription = await tx.contentLeadSubscription.findFirst({
        where: { organizationId, ...subscriptionWhere },
      });
      if (!subscription && youtubeIds.length) {
        subscription = await tx.contentLeadSubscription.upsert({
          where: { organizationId_kind_canonicalUrl: { organizationId, ...subscriptionWhere } },
          create: {
            organizationId,
            ...subscriptionWhere,
            displayName: 'Комментарии аудитории',
            createdByUserId: actorUserId,
            state: 'PAUSED',
            deletedAt: new Date(),
          },
          update: {},
        });
      }
      if (!subscription) {
        try {
          subscription = await tx.contentLeadSubscription.create({
            data: {
              organizationId,
              ...subscriptionWhere,
              displayName: 'Комментарии аудитории',
              createdByUserId: actorUserId,
              state: 'PAUSED',
              deletedAt: new Date(),
            },
          });
        } catch (error) {
          if (!isUniqueConflict(error)) throw error;
          subscription = await tx.contentLeadSubscription.findFirst({
            where: { organizationId, ...subscriptionWhere },
          });
          if (!subscription) throw error;
        }
      }

      const externalId = `comments:${sha256Hex(JSON.stringify(threadIds))}`;
      // The Ideas UI consumes URL-only, versioned refs. Detailed thread ids are
      // private audit/response data and must not be stored in that URL contract.
      const sourceUrls = [...new Set(sourceRefs.flatMap(({ url }) => url ? [url] : []))];
      const sourceRefsJson: LeadSourceRefsV1 = {
        version: 1,
        sources: sourceUrls.slice(0, SOURCE_REF_CAP).map(url => ({
          url,
          canonicalUrl: null,
          primaryStatus: 'UNKNOWN',
        })),
        attributions: [],
        truncated: sourceUrls.length > SOURCE_REF_CAP,
      };
      const leadWhere = { subscriptionId: subscription.id, externalId };
      let lead = await tx.contentLead.findFirst({ where: { organizationId, ...leadWhere } });
      if (!lead) {
        const create = {
          organizationId,
          ...leadWhere,
          title,
          excerpt,
          sourceUrl: sourceUrls[0] ?? '',
          ...(sourceUrls.length ? { sourceRefsJson } : {}),
          reasonRu: `Создано из ${threads.length} коммент. аудитории (${primary.platform}).`,
          reasonEn: `Created from ${threads.length} audience comment(s) (${primary.platform}).`,
          status: 'NEW',
          publishedAt: primary.latestCommentAt,
          observedAt: new Date(),
        };
        if (youtubeIds.length) {
          lead = await tx.contentLead.upsert({
            where: { organizationId_subscriptionId_externalId: { organizationId, ...leadWhere } },
            create,
            update: {},
          });
        } else try {
          lead = await tx.contentLead.create({
            data: create,
          });
        } catch (error) {
          if (!isUniqueConflict(error)) throw error;
          lead = await tx.contentLead.findFirst({ where: { organizationId, ...leadWhere } });
          if (!lead) throw error;
        }
      }

      const audit = {
        organizationId,
        integrationId: primary.integrationId,
        threadId: primary.id,
        action: 'CONVERTED_TO_IDEA',
        actorType: 'USER' as const,
        actorUserId,
      };
      if (youtubeIds.length) {
        // Preserve source lineage even if YouTube is not the first selected thread.
        // On an idempotent retry, keep original authored/generated flags.
        const existing = await tx.audienceCommentAuditLog.findFirst({
          where: { organizationId, action: audit.action, detailsJson: { path: ['leadId'], equals: lead.id } },
          select: { id: true },
        });
        if (!existing) await tx.audienceCommentAuditLog.create({
          data: {
            ...audit,
            detailsJson: {
              leadId: lead.id,
              threadIds,
              youtubeIntegrationIds: youtubeIds,
              youtubeUrls: sourceRefs.filter(ref => ref.platform === 'youtube').flatMap(ref => ref.url ? [ref.url] : []),
              generatedTitle: !params.title?.trim(),
              generatedExcerpt: !params.note?.trim(),
            },
          },
        });
      } else await this.repo.writeAuditLog({
        organizationId,
        integrationId: primary.integrationId,
        threadId: primary.id,
        action: 'CONVERTED_TO_IDEA',
        actorType: 'USER',
        actorUserId,
        detailsJson: { leadId: lead.id, threadIds },
      });

      return {
        leadId: lead.id,
        title: lead.title,
        status: lead.status,
        sourceRefs,
      };
    };
    if (!youtubeIds.length) return persist(this.prisma, threads);

    return this.prisma.$transaction(async tx => {
      for (const id of youtubeIds) await assertYouTubeWriteFence(tx, organizationId, id);
      const current = await tx.audienceCommentThread.findMany({
        where: { organizationId, id: { in: threadIds } },
        orderBy: [{ latestCommentAt: 'desc' }, { id: 'asc' }],
      });
      if (current.length !== threadIds.length) {
        throw new ConflictException('Comment data has expired or been removed.');
      }
      return persist(tx, current);
    });
  }
}
