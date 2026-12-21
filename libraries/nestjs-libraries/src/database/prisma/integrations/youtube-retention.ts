import type { Integration, PrismaClient } from '@prisma/client';
import type { SocialProvider } from '../../../integrations/social/social.integrations.interface';
import { isInvalidGoogleGrant } from '../../../integrations/social/youtube-revoke';
import { youtubeAvatarReference } from '../../../upload/youtube-avatar-reference';
import { requestYouTubeRemoval } from './youtube-channel-revocation';

const DAY = 86_400_000;

/** Probe even disabled and reconnect-required grants. Two observations
 * prevent a single failed refresh, project outage or expired access token
 * from erasing a channel's history. */
export async function inspectYouTubeGrant(
  db: PrismaClient, row: Integration, provider: Pick<SocialProvider, 'refreshToken' | 'reConnect'>,
  now = new Date()
) {
  if (row.providerIdentifier !== 'youtube') return;
  const { id, organizationId } = row;
  const key = { integrationId: id, organizationId };
  if (row.deletedAt) {
    if (row.internalId !== 'removed:' + id) {
      await requestYouTubeRemoval(db, organizationId, id, 'LEGACY', row);
    }
    return;
  }
  const check = await db.youTubeAuthorization.findUnique({ where: { integrationId: id, organizationId } });
  const last = check?.lastVerifiedAt || row.createdAt;
  const age = now.getTime() - last.getTime();
  if (row.inBetweenSteps && age >= DAY) {
    await requestYouTubeRemoval(db, organizationId, id, 'EXPIRED', row);
    return;
  }
  if (row.inBetweenSteps || (check?.lastVerifiedAt && !check.invalidSince && age < DAY / 2)) return;
  let rejected = false;
  let refreshed: Awaited<ReturnType<SocialProvider['refreshToken']>> | undefined;
  try {
    if (row.refreshToken) refreshed = await provider.refreshToken(row.refreshToken);
  } catch (error) {
    rejected = isInvalidGoogleGrant(error);
  }
  const where = {
    id, organizationId, providerIdentifier: 'youtube', deletedAt: null as Date | null,
    internalId: row.internalId, token: row.token, refreshToken: row.refreshToken,
  };
  if (refreshed?.accessToken && refreshed.expiresIn) {
    const profile = await provider.reConnect?.(refreshed.id, row.internalId, refreshed.accessToken).catch(() => undefined);
    await db.$transaction(async tx => {
      const current = await tx.integration.updateMany({
        where: { ...where, organizationId },
        data: {
          token: refreshed.accessToken, refreshToken: refreshed.refreshToken || row.refreshToken,
          tokenExpiration: new Date(now.getTime() + refreshed.expiresIn! * 1000),
          ...(refreshed.id ? { rootInternalId: refreshed.id } : {}),
          ...(profile && profile.id === row.internalId
            ? { name: profile.name, picture: youtubeAvatarReference(profile.picture), profile: profile.username || null }
            : age >= 28 * DAY ? { name: 'YouTube', picture: null, profile: null } : {}),
        },
      });
      if (current.count !== 1) return;
      const verified = { lastVerifiedAt: profile ? now : check?.lastVerifiedAt ?? row.createdAt, invalidSince: null as Date | null };
      await tx.youTubeAuthorization.upsert({
        where: { integrationId: id, organizationId }, create: { ...key, ...verified }, update: verified,
      });
    });
    return;
  }
  if (rejected && check?.invalidSince && now.getTime() - check.invalidSince.getTime() >= DAY) {
    await requestYouTubeRemoval(db, organizationId, id, 'EXTERNAL', row);
    return;
  }
  if (!row.refreshToken && (!row.tokenExpiration || row.tokenExpiration <= now) && age >= 27 * DAY) {
    await requestYouTubeRemoval(db, organizationId, id, 'EXPIRED', row);
    return;
  }
  // An outage is not consent withdrawal. Only expire stale profile metadata.
  if (!rejected && age < 28 * DAY) return;
  await db.$transaction(async tx => {
    const current = await tx.integration.updateMany({
      where: { ...where, organizationId },
      data: {
        ...(rejected ? { refreshNeeded: true } : {}),
        ...(age >= 28 * DAY ? { picture: null, profile: null, name: 'YouTube' } : {}),
      },
    });
    if (current.count !== 1 || !rejected || check?.invalidSince) return;
    await tx.youTubeAuthorization.upsert({
      where: { integrationId: id, organizationId },
      create: { ...key, invalidSince: now }, update: { invalidSince: now },
    });
  });
}
