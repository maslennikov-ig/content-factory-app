import { randomUUID } from 'node:crypto';
import type { Integration, Prisma } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import { youtubeAvatarReference } from '../../../upload/youtube-avatar-reference';
import { admitGoogleConnection } from './youtube-grant-barrier';
import { youtubeChannelTombstone } from './youtube-purge';

export type GoogleConnection = { subject: string; startedAt: Date; actor?: string };
type Row = Pick<Integration, 'id' | 'organizationId'>;

export async function recordAuthorization(tx: Prisma.TransactionClient, row: Row, actor?: string) {
  const values: Pick<Prisma.YouTubeAuthorizationUncheckedCreateInput, 'authorizedBy'|'lastVerifiedAt'|'invalidSince'|'dataConsent'> =
    { authorizedBy: actor ?? null, lastVerifiedAt: new Date(), invalidSince: null,
      dataConsent: { issuance: randomUUID() } };
  await tx.youTubeAuthorization.upsert({
    where: { integrationId: row.id, organizationId: row.organizationId },
    create: { integrationId: row.id, organizationId: row.organizationId, ...values },
    update: values,
  });
}

/** The account picker creates a provisional row. Move its grant only while
 * both that row and the selected destination are still current. */
export async function selectYouTubeChannel(
  tx: Prisma.TransactionClient, org: string, id: string, params: Partial<Integration>,
  expectedToken: string, startedAt: Date
) {
  if (!params.internalId || !expectedToken) throw new ConflictException('Restart YouTube authorization.');
  const source = await tx.integration.findFirst({
    where: { id, organizationId: org, providerIdentifier: 'youtube', token: expectedToken,
      deletedAt: null, inBetweenSteps: true, disabled: false },
  });
  if (!source?.rootInternalId) throw new ConflictException('YouTube authorization has changed.');
  await admitGoogleConnection(tx, source.rootInternalId, startedAt);
  const existing = await tx.integration.findUnique({
    where: { organizationId_internalId: { organizationId: org, internalId: params.internalId } },
  });
  if (existing && (existing.providerIdentifier !== 'youtube' || existing.deletedAt)) {
    throw new ConflictException('The destination channel is unavailable.');
  }
  const actor = await tx.youTubeAuthorization.findUnique({ where: { integrationId: id, organizationId: org } });
  const sourceGuard: Prisma.IntegrationWhereUniqueInput = { id, organizationId: org, providerIdentifier: 'youtube', deletedAt: null,
    token: expectedToken, inBetweenSteps: true, disabled: false };
  const duplicate = existing && existing.id !== id;
  if (duplicate) {
    await tx.integration.update({ where: { ...sourceGuard, organizationId: org }, data: youtubeChannelTombstone(id, new Date()) });
    await tx.youTubeAuthorization.deleteMany({ where: { integrationId: id, organizationId: org } });
  }
  const target = await tx.integration.update({
    where: duplicate ? { id: existing.id, organizationId: org, providerIdentifier: 'youtube', deletedAt: null } : sourceGuard,
    data: {
      internalId: params.internalId, name: params.name, picture: youtubeAvatarReference(params.picture),
      profile: params.profile, rootInternalId: source.rootInternalId,
      token: source.token, refreshToken: source.refreshToken || (existing?.rootInternalId === source.rootInternalId ? existing.refreshToken : null),
      tokenExpiration: source.tokenExpiration, inBetweenSteps: false, disabled: false, refreshNeeded: false,
    },
  });
  await recordAuthorization(tx, target, actor?.authorizedBy ?? undefined);
  return target;
}

// A token refresh is never an upsert. If removal or reconnect won the race,
// the stale result cannot recreate a row or overwrite a newer credential.
export async function saveYouTubeRefresh(
  db: Pick<Prisma.TransactionClient,'integration'>, snapshot: Integration,
  auth: { accessToken: string; refreshToken?: string; expiresIn?: number; picture?: string; name?: string; username?: string }
) {
  if (!snapshot.organizationId || !snapshot.id || !snapshot.refreshToken || !snapshot.token || !auth.accessToken || !auth.expiresIn || auth.expiresIn <= 0) return false;
  const result = await db.integration.updateMany({
    where: {
      id: snapshot.id, organizationId: snapshot.organizationId, deletedAt: null, providerIdentifier: 'youtube',
      internalId: snapshot.internalId, token: snapshot.token, refreshToken: snapshot.refreshToken,
      refreshNeeded: false, disabled: false, inBetweenSteps: false,
    },
    data: {
      token: auth.accessToken, refreshToken: auth.refreshToken || snapshot.refreshToken,
      tokenExpiration: new Date(Date.now() + auth.expiresIn * 1000),
      ...(auth.picture !== undefined ? { picture: youtubeAvatarReference(auth.picture) } : {}),
      ...(auth.name ? { name: auth.name } : {}), ...(auth.username ? { profile: auth.username } : {}),
    },
  });
  return result.count === 1;
}
