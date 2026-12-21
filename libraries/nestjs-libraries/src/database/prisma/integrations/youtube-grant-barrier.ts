import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export function lockGoogleChanges(tx: Prisma.TransactionClient) {
  return tx.youTubeGrantBarrier.upsert({
    where: { id: 'google' },
    create: { id: 'google' },
    update: { revision: { increment: 1 } },
  });
}

// A callback started before removal cannot resurrect an authorization.
// Serialize admission only. A pending remote operation is visible through
// the receipt and the matching (already inaccessible) integration.
export async function admitGoogleConnection(
  tx: Prisma.TransactionClient, subject: string, startedAt: Date
) {
  const barrier = await lockGoogleChanges(tx);
  if (!subject || (barrier.lastRemovalAt && startedAt <= barrier.lastRemovalAt)) {
    throw new ConflictException('Please restart Google authorization.');
  }
  const pending = await tx.youTubeRemoval.findMany({
    where: { state: 'REVOKE' }, select: { integrationId: true, organizationId: true },
  });
  if (pending.length && await tx.integration.findFirst({
    where: {
      AND: [{ OR: pending.map(row => ({ id: row.integrationId, organizationId: row.organizationId })) }],
      OR: [{ rootInternalId: subject }, { rootInternalId: null }],
    }, select: { id: true },
  })) {
    throw new ConflictException('Google authorization is being removed. Please try again later.');
  }
}
