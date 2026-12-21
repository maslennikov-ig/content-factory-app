import { ConflictException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';

type Store = Pick<PrismaClient, '$transaction'>;
const unavailable = () => new ConflictException('This channel can no longer accept this update.');

/** Take the same row lock as deletion. Keep provider calls outside this transaction. */
export async function assertYouTubeWriteFence(
  tx: Prisma.TransactionClient, org: string, id: string
) {
  if (!org || !id) throw unavailable();
  const channel = await tx.integration.findFirst({
    where: { id, organizationId: org }, select: { providerIdentifier: true },
  });
  if (!channel) throw unavailable();
  if (channel.providerIdentifier !== 'youtube') return;
  const lock = await tx.integration.updateMany({
    where: {
      id, organizationId: org, providerIdentifier: 'youtube', deletedAt: null,
      disabled: false, refreshNeeded: false, inBetweenSteps: false, token: { not: '' },
    },
    data: { disabled: false },
  });
  if (lock.count !== 1) throw unavailable();
}

export function withYouTubeWriteFence<T>(
  db: Store, org: string, id: string, operation: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return db.$transaction(async tx => {
    await assertYouTubeWriteFence(tx, org, id);
    return operation(tx);
  });
}
