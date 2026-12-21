import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { isYouTubeDataRestricted } from '../integrations/youtube-data-policy';
import { AudienceCommentsRepository } from './audience-comments.repository';
import { sha256Hex } from './audience-comments-security';
import type {
  CommentMessageDirection,
  CommentRemoteState,
  CommentThreadContextSnapshot,
} from './audience-comments.types';

@Injectable()
export class AudienceCommentsContextService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: AudienceCommentsRepository
  ) {}

  async buildThreadContext(
    organizationId: string,
    threadId: string,
    forceRefresh = false
  ): Promise<{ snapshot: CommentThreadContextSnapshot; digest: string }> {
    const thread = await this.repo.findThreadById(organizationId, threadId);
    if (!thread) {
      throw new Error(`Thread ${threadId} not found in organization ${organizationId}`);
    }

    const sourcesUsed: string[] = [];

    // A comment edit or deletion can leave the history length unchanged.
    // Profile, fact, publication and learning changes can leave every thread
    // field unchanged. Always resolve those sources before comparing digests.
    const [
      integration,
      trackedPost,
      nativePost,
      contentPiece,
      channelEditorialRecord,
      campaignRecord,
      defaultAvatar,
      facts,
      learningEvents,
    ] = await Promise.all([
      this.prisma.integration.findFirst({
        where: { id: thread.integrationId, organizationId },
      }),
      thread.trackedPostId
        ? this.prisma.analyticsTrackedPost.findFirst({
            where: { id: thread.trackedPostId, organizationId },
          })
        : Promise.resolve(null),
      thread.postId
        ? this.prisma.post.findFirst({
            where: { id: thread.postId, organizationId },
          })
        : Promise.resolve(null),
      thread.contentPieceId
        ? this.prisma.contentPiece.findFirst({
            where: { id: thread.contentPieceId, organizationId },
          })
        : Promise.resolve(null),
      this.prisma.socialFactoryRecord.findFirst({
        where: {
          organizationId,
          kind: 'channel_profile',
          id: thread.integrationId,
          deletedAt: null,
        },
      }),
      thread.campaignId
        ? this.prisma.socialFactoryRecord.findFirst({
            where: {
              organizationId,
              kind: 'campaign',
              id: thread.campaignId,
              deletedAt: null,
            },
          })
        : Promise.resolve(null),
      this.prisma.projectBrandProfile.findFirst({
        where: { organizationId, isDefault: true },
        include: {
          versions: {
            orderBy: { revision: 'desc' },
            take: 1,
          },
        },
      }),
      this.prisma.contentFact.findMany({
        where: {
          organizationId,
          status: 'ACTIVE',
        },
        orderBy: { updatedAt: 'desc' },
        take: 15,
        select: { id: true, statement: true },
      }),
      isYouTubeDataRestricted(thread.platform) ? Promise.resolve([]) : this.prisma.audienceCommentFeedbackEvent.findMany({
        where: {
          organizationId,
          integrationId: thread.integrationId,
          appliedToLearning: true,
          revertedAt: null,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        select: { appliedToLearning: true, learningRuleJson: true },
      }),
    ]);

    // Extract reused transcript/script/visual context from ContentPiece brief or campaign item.
    let transcript: string | null = null;
    let script: string | null = null;
    let visualContext: string | null = null;
    let reusedExistingTranscript = false;

    if (contentPiece?.brief && typeof contentPiece.brief === 'object') {
      const brief = contentPiece.brief as Record<string, any>;
      if (typeof brief.transcript === 'string' && brief.transcript.trim()) {
        transcript = brief.transcript.trim();
        reusedExistingTranscript = true;
        sourcesUsed.push(`piece_transcript:${contentPiece.id}`);
      }
      if (typeof brief.script === 'string' && brief.script.trim()) {
        script = brief.script.trim();
        sourcesUsed.push(`piece_script:${contentPiece.id}`);
      }
    }

    if (campaignRecord?.payload && typeof campaignRecord.payload === 'object') {
      const payload = campaignRecord.payload as Record<string, any>;
      sourcesUsed.push(`campaign:${campaignRecord.id}`);
      if (typeof payload.script === 'string' && !script) {
        script = payload.script;
      }
      if (typeof payload.visualIntent === 'string') {
        visualContext = payload.visualIntent;
      }
    }

    const publicationTitle =
      thread.postTitle ??
      trackedPost?.title ??
      contentPiece?.title ??
      null;
    const publicationCaption =
      thread.postCaptionExcerpt ??
      trackedPost?.excerpt ??
      nativePost?.content ??
      contentPiece?.body?.slice(0, 1000) ??
      null;

    if (publicationTitle || publicationCaption) {
      sourcesUsed.push(`publication:${thread.externalPostId}`);
    }

    const activeVersion = defaultAvatar?.versions?.[0] ?? null;
    const learnedRulesFromAvatar = Array.isArray(
      (defaultAvatar?.learnedRules as { rules?: unknown[] } | null)?.rules
    )
      ? ((defaultAvatar?.learnedRules as { rules: Array<{ instruction?: string } | string> }).rules)
          .map((r) => (typeof r === 'string' ? r : r?.instruction ?? ''))
          .filter(Boolean)
      : [];

    const appliedCommentRules = learningEvents
      .filter((e) => e.appliedToLearning && e.learningRuleJson)
      .map((e) => {
        const json = e.learningRuleJson as { instruction?: string } | null;
        return typeof json?.instruction === 'string' ? json.instruction : '';
      })
      .filter(Boolean);

    if (defaultAvatar) sourcesUsed.push(`avatar:${defaultAvatar.id}`);
    if (integration?.writingProfile) sourcesUsed.push(`writing_profile:${integration.id}`);
    if (channelEditorialRecord) sourcesUsed.push(`channel_profile:${channelEditorialRecord.id}`);
    if (facts.length) sourcesUsed.push(`verified_facts:${facts.length}`);

    const threadHistory = thread.messages.map((m) => ({
      externalCommentId: m.externalCommentId,
      direction: m.direction as CommentMessageDirection,
      author: m.authorName || m.authorHandle || (m.isChannelOwner ? 'Автор канала' : 'Зритель'),
      text: m.bodyText,
      publishedAt: m.publishedAt.toISOString(),
      remoteState: m.remoteState as CommentRemoteState,
    }));

    const previousOwnerReplies = thread.messages
      .filter(
        (m) =>
          m.direction === 'OUTBOUND_CF_MANUAL' ||
          m.direction === 'OUTBOUND_CF_ASSISTED' ||
          m.direction === 'OUTBOUND_CF_AUTO' ||
          m.direction === 'OUTBOUND_EXTERNAL_OWNER'
      )
      .map((m) => m.bodyText);

    const snapshot: CommentThreadContextSnapshot = {
      version: 1,
      capturedAt: new Date().toISOString(),
      publication: {
        externalPostId: thread.externalPostId,
        trackedPostId: thread.trackedPostId,
        postId: thread.postId,
        campaignId: thread.campaignId,
        contentPieceId: thread.contentPieceId,
        title: publicationTitle,
        caption: publicationCaption,
        transcript,
        script,
        visualContext,
        format: thread.postFormat ?? trackedPost?.format ?? null,
        url: thread.externalPostUrl ?? trackedPost?.externalUrl ?? null,
        reusedExistingTranscript,
      },
      campaign: campaignRecord
        ? {
            id: campaignRecord.id,
            name: (campaignRecord.payload as { name?: string })?.name ?? null,
            topic: (campaignRecord.payload as { topic?: string })?.topic ?? null,
            angle: (campaignRecord.payload as { angle?: string })?.angle ?? null,
            materialsSummary: null,
          }
        : null,
      voice: {
        avatarId: defaultAvatar?.id ?? null,
        avatarName: defaultAvatar?.name ?? null,
        styleSummary:
          (activeVersion as { summary?: string | null; voiceSummary?: string | null } | null)
            ?.summary ??
          (activeVersion as { voiceSummary?: string | null } | null)?.voiceSummary ??
          null,
        toneInstructions: null,
        channelWritingProfile:
          (integration?.writingProfile as Record<string, unknown> | null) ?? null,
        channelEditorialProfile:
          (channelEditorialRecord?.payload as Record<string, unknown> | null) ?? null,
        // The channel's explicitly approved corrections take precedence over
        // general avatar examples in the reply model's bounded rule list.
        learnedRules: isYouTubeDataRestricted(thread.platform) ? [] : [...new Set([...appliedCommentRules, ...learnedRulesFromAvatar])],
      },
      verifiedFacts: facts.map((f) => ({ id: f.id, statement: f.statement })),
      threadHistory,
      previousOwnerReplies,
      sourcesUsed,
    };

    const digest = sha256Hex(JSON.stringify({ ...snapshot, capturedAt: undefined }));

    if (forceRefresh || !thread.contextSnapshotJson || thread.contextDigest !== digest) {
      await this.repo.updateThread(organizationId, threadId, {
        contextSnapshotJson: snapshot as unknown as Prisma.InputJsonObject,
        contextDigest: digest,
      });
    }

    return { snapshot, digest };
  }
}
