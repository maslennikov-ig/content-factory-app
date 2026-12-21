import { PrismaService } from '../../database/prisma/prisma.service';
import { isYouTubeDataRestricted } from '../../integrations/youtube-data-policy';
import { readYouTubeConsent } from '../../integrations/youtube-data-consent';
import type { CapabilityEntrance, CapabilityIdentity, CapabilityRunContext } from './capability.types';

type Context = Pick<CapabilityIdentity, 'organizationId'> & Pick<CapabilityRunContext, 'service'>;

export const restrictedYoutubeEgress = () => isYouTubeDataRestricted('youtube');

export const youtubeEgressFailure = (spentNothing = true) => Object.assign(
  new Error(spentNothing
    ? 'YouTube data is unavailable to agents. Use the product screen to work with this data.'
    : 'YouTube data is unavailable to agents. Check the product screen for the outcome of an action already started.'),
  { code: 'YOUTUBE_DATA_RESTRICTED', ...(spentNothing ? {spentNothing: true as const} : {}) }
);

/** No chat transcript is eligible. A comment read must name one authorized channel or thread. */
export async function allowedYoutubeCommentRead(
  ctx: Context, capabilityId: string, rawInput: unknown, entrance?: CapabilityEntrance
): Promise<string | null> {
  if (!restrictedYoutubeEgress() || entrance !== 'mcp' || !rawInput || typeof rawInput !== 'object') return null;
  const input = rawInput as Record<string, unknown>;
  const prisma = ctx.service(PrismaService);
  const organizationId = ctx.organizationId;
  let integrationId: string | undefined;
  if (capabilityId === 'comments.list' && typeof input.integrationId === 'string') {
    integrationId = input.integrationId;
  } else if (['comments.get', 'comments.thread'].includes(capabilityId) && typeof input.threadId === 'string') {
    const thread = await prisma.audienceCommentThread.findFirst({where: {organizationId, id: input.threadId}, select: {platform: true, integrationId: true}});
    if (isYouTubeDataRestricted(thread?.platform)) integrationId = thread?.integrationId;
  }
  if (!integrationId) return null;
  const channel = await prisma.integration.findFirst({where: {organizationId, id: integrationId}, select: {providerIdentifier: true}});
  if (!isYouTubeDataRestricted(channel?.providerIdentifier)) return null;
  return (await readYouTubeConsent(prisma, organizationId, integrationId)).agents ? integrationId : null;
}

// Catch provider links in old records that predate source metadata, including
// links embedded in excerpts. The provider check is separate from this fallback.
const youtubeLink = /(?:^|[^\w.-])(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|youtube-nocookie\.com|ytimg\.com|googlevideo\.com|yt3\.ggpht\.com|youtubei?\.googleapis\.com)(?:[\/:?#]|$)|(?:https?:\/\/)?(?:www\.)?googleapis\.com\/youtube(?:\/|$)/i;

export function containsRestrictedYoutubeData(value: unknown): boolean {
  if (!restrictedYoutubeEgress()) return false;
  if (typeof value === 'string') return youtubeLink.test(value);
  if (Array.isArray(value)) return value.some(containsRestrictedYoutubeData);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) =>
    (['platform', 'provider', 'providerIdentifier'].includes(key) && typeof item === 'string' && isYouTubeDataRestricted(item)) ||
    (key === 'youtubeIntegrationIds' && Array.isArray(item) && item.length > 0) ||
    containsRestrictedYoutubeData(item)
  );
}

export async function assertAgentChannel(ctx: Context, channelId: string) {
  if (!restrictedYoutubeEgress()) return;
  const channel = await ctx.service(PrismaService).integration.findFirst({
    where: { organizationId: ctx.organizationId, id: channelId },
    select: { providerIdentifier: true },
  });
  if (isYouTubeDataRestricted(channel?.providerIdentifier)) throw youtubeEgressFailure();
}

export async function hasRestrictedWorkspaceData(ctx: Context): Promise<boolean> {
  if (!restrictedYoutubeEgress()) return false;
  const prisma = ctx.service(PrismaService);
  const organizationId = ctx.organizationId;
  // Historical data can survive a disconnected integration.
  const [channel, thread, tracked, campaignItem] = await Promise.all([
    prisma.integration.findFirst({where: {organizationId, providerIdentifier: 'youtube'}, select: {id: true}}),
    prisma.audienceCommentThread.findFirst({where: {organizationId, platform: 'youtube'}, select: {id: true}}),
    prisma.analyticsTrackedPost.findFirst({where: {organizationId, platform: 'youtube'}, select: {id: true}}),
    prisma.socialFactoryRecord.findFirst({where: {organizationId, kind: 'campaign_item', payload: {path: ['platform'], equals: 'youtube'}}, select: {id: true}}),
  ]);
  return Boolean(channel || thread || tracked || campaignItem);
}

export async function isRestrictedAgentLead(ctx: Context, id: string): Promise<boolean> {
  if (!restrictedYoutubeEgress()) return false;
  const prisma = ctx.service(PrismaService);
  const row = await prisma.contentLead.findFirst({
    where: { organizationId: ctx.organizationId, id },
    select: { sourceUrl: true, sourceRefsJson: true, reasonEn: true, externalId: true },
  });
  if (!row) return false;
  if (containsRestrictedYoutubeData(row) || /\(youtube\)/i.test(row.reasonEn)) return true;
  if (!row.externalId.startsWith('comments:')) return false;
  const audit = await prisma.audienceCommentAuditLog.findFirst({
    where: { organizationId: ctx.organizationId, action: 'CONVERTED_TO_IDEA', detailsJson: {path: ['leadId'], equals: id} },
    select: { detailsJson: true },
  });
  const details = audit?.detailsJson as {threadIds?: unknown; youtubeIntegrationIds?: unknown} | null;
  if (containsRestrictedYoutubeData(details)) return true;
  const ids = details?.threadIds;
  if (!Array.isArray(ids) || !ids.length || !ids.every((one): one is string => typeof one === 'string')) {
    // Unknown mixed legacy lineage cannot be proven safe.
    return true;
  }
  const threads = await prisma.audienceCommentThread.findMany({
    where: { organizationId: ctx.organizationId, id: {in: ids} },
    select: { platform: true },
  });
  return threads.length !== new Set(ids).size || threads.some(thread => isYouTubeDataRestricted(thread.platform));
}

export async function assertAgentLead(ctx: Context, id: string) {
  if (await isRestrictedAgentLead(ctx, id)) throw youtubeEgressFailure();
}

export async function isRestrictedAgentPiece(ctx: Context, id: string): Promise<boolean> {
  if (!restrictedYoutubeEgress()) return false;
  const piece = await ctx.service(PrismaService).contentPiece.findFirst({
    where: { organizationId: ctx.organizationId, id },
    select: { brief: true, title: true, body: true, derivations: {select: {platform: true}} },
  });
  if (!piece) return false;
  if (containsRestrictedYoutubeData(piece) || piece.derivations.some(row => isYouTubeDataRestricted(row.platform))) return true;
  const brief = piece.brief as {leadSource?: {leadId?: string}} | null;
  return typeof brief?.leadSource?.leadId === 'string' && await isRestrictedAgentLead(ctx, brief.leadSource.leadId);
}

export async function assertAgentPiece(ctx: Context, id: string) {
  if (await isRestrictedAgentPiece(ctx, id)) throw youtubeEgressFailure();
}

function valueIds(input: Record<string, unknown>, keys: string[]) {
  return keys.flatMap(key => {
    const value = input[key];
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : typeof value === 'string' ? [value] : [];
  });
}

/** A server-resolved input fence shared by both model entrances and approvals. */
export async function assertYoutubeToolInput(ctx: Context, capabilityId: string, rawInput: unknown, entrance: CapabilityEntrance = 'chat') {
  if (!restrictedYoutubeEgress() || !rawInput || typeof rawInput !== 'object') return;
  const input = rawInput as Record<string, unknown>;
  const prisma = ctx.service(PrismaService);
  const organizationId = ctx.organizationId;
  const consentedChannel = await allowedYoutubeCommentRead(ctx, capabilityId, input, entrance);
  const sources = [input, ...['sourceArtifact', 'source', 'ref'].flatMap(key => {
    const value = input[key];
    return value && typeof value === 'object' && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
  })];
  const channelIds = sources.flatMap(source => valueIds(source, ['channelId', 'channelIds', 'integrationId', 'integrationIds', 'targetChannelId']));
  for (const allocation of Array.isArray(input.allocations) ? input.allocations : []) {
    if (allocation && typeof allocation === 'object') channelIds.push(...valueIds(allocation, ['channelId']));
  }
  for (const id of new Set(channelIds)) if (id !== consentedChannel) await assertAgentChannel(ctx, id);
  if (!consentedChannel && (capabilityId.startsWith('comments.') || capabilityId.startsWith('analytics.')) && isYouTubeDataRestricted(typeof input.platform === 'string' ? input.platform : undefined)) {
    throw youtubeEgressFailure();
  }

  if (capabilityId.startsWith('comments.')) {
    const threadIds = valueIds(input, ['threadId', 'threadIds']);
    if (typeof input.draftId === 'string') {
      const draft = await prisma.audienceCommentDraft.findFirst({where: {organizationId, id: input.draftId}, select: {threadId: true, integrationId: true}});
      if (draft) {
        threadIds.push(draft.threadId);
        await assertAgentChannel(ctx, draft.integrationId);
      }
    }
    if (threadIds.length) {
      const found = await prisma.audienceCommentThread.findMany({where: {organizationId, id: {in: threadIds}}, select: {platform: true, integrationId: true}});
      if (found.some(row => isYouTubeDataRestricted(row.platform) && row.integrationId !== consentedChannel)) throw youtubeEgressFailure();
    }
    if (['comments.history', 'comments.sync', 'comments.automation_resume'].includes(capabilityId) && !channelIds.length && !threadIds.length && await hasRestrictedWorkspaceData(ctx)) throw youtubeEgressFailure();
  }

  for (const id of valueIds(input, ['trackedPostId'])) {
    const row = await prisma.analyticsTrackedPost.findFirst({where: {organizationId, id}, select: {platform: true}});
    if (isYouTubeDataRestricted(row?.platform)) throw youtubeEgressFailure();
  }
  for (const id of sources.flatMap(source => valueIds(source, ['adaptationId', 'adaptationIds', 'derivationId']))) {
    const row = await prisma.contentDerivation.findFirst({where: {organizationId, id}, select: {platform: true, integrationId: true}});
    if (isYouTubeDataRestricted(row?.platform)) throw youtubeEgressFailure();
    if (row?.integrationId) await assertAgentChannel(ctx, row.integrationId);
  }
  for (const id of valueIds(input, ['sourceLeadId', 'leadId', 'leadIds'])) await assertAgentLead(ctx, id);
  for (const id of sources.flatMap(source => valueIds(source, ['pieceId']))) await assertAgentPiece(ctx, id);

  // Reports whose existing service cannot accept a safe channel subset are
  // refused only in mixed workspaces, before any totals or rows are produced.
  if ((capabilityId === 'analytics.release_link' ||
      (['plan.ahead', 'plan.calendar', 'plan.ready'].includes(capabilityId) && !channelIds.length)) &&
      await hasRestrictedWorkspaceData(ctx)) throw youtubeEgressFailure();

  if (capabilityId.startsWith('campaign.') || capabilityId === 'channel.discover' || capabilityId.startsWith('source.permission_')) {
    for (const id of valueIds(input, ['campaignId', 'itemId', 'findingId', 'experimentId', 'grantId', 'operationId', 'linkId', 'sourceId', 'sourceIds'])) {
      const records = await prisma.socialFactoryRecord.findMany({where: {organizationId, OR: [{id}, {parentId: id}]}, select: {payload: true}});
      for (const record of records) {
        if (containsRestrictedYoutubeData(record.payload)) throw youtubeEgressFailure();
        if (record.payload && typeof record.payload === 'object' && !Array.isArray(record.payload)) {
          for (const channel of valueIds(record.payload, ['channelId', 'channelIds'])) await assertAgentChannel(ctx, channel);
        }
      }
    }
    if (capabilityId === 'campaign.list' && !channelIds.length && await hasRestrictedWorkspaceData(ctx)) throw youtubeEgressFailure();
  }
}
