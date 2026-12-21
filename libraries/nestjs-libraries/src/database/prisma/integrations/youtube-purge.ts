import type { Prisma } from '@prisma/client';
import { purgeYouTubeAudienceData } from '../../../audience-comments/youtube-audience-retention';
import { purgeYouTubeMetrics } from '../../../analytics-results/youtube-metrics-retention';

export function youtubeChannelTombstone(id: string, deletedAt: Date): Prisma.IntegrationUpdateManyMutationInput {
  return {
    deletedAt, disabled: true, refreshNeeded: true, inBetweenSteps: false,
    internalId: 'removed:' + id, rootInternalId: null,
    token: '', refreshToken: null, tokenExpiration: null, customInstanceDetails: null,
    profile: null, picture: null, name: 'YouTube',
  };
}

export async function purgeAuthorizedData(tx: Prisma.TransactionClient, org: string, id: string) {
  if (!org || !id) throw new Error('YouTube cleanup requires a workspace and channel');
  await tx.youTubeAuthorization.deleteMany({ where: { organizationId: org, integrationId: id } });
  await purgeYouTubeAudienceData(tx, org, id);
  await purgeYouTubeMetrics(tx, org, id);
}
