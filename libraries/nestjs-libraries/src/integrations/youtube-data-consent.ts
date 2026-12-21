import type { Prisma, PrismaClient } from '@prisma/client';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { lockGoogleChanges } from '../database/prisma/integrations/youtube-grant-barrier';
import { isYouTubeDataRestricted } from './youtube-data-policy';

export const YOUTUBE_PURPOSES = ['ai', 'telegram', 'agents'] as const;
export type YouTubePurpose = typeof YOUTUBE_PURPOSES[number];
type Db = Pick<Prisma.TransactionClient, 'integration' | 'youTubeAuthorization' | 'userOrganization'>;
type Decision = { granted: boolean; actor: string; at: string; audience: string };
type Choices = Partial<Record<YouTubePurpose, Decision>>;
const version = 'youtube-disclosure-v1';
const fingerprint = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const denied = { ai: false, telegram: false, agents: false };
type Access = {
  ai: boolean; telegram: boolean; agents: boolean;
  aiRecipient?: string; telegramChatId?: string;
  aiGrantedAt?: Date | null; telegramGrantedAt?: Date | null; agentsGrantedAt?: Date | null;
};

async function aiRecipient(org: string) {
  try {
    const { loadAiConfig } = await import('../openai/ai.provider.config');
    const { youtubeAiRecipient } = await import('./youtube-draft-provider');
    return youtubeAiRecipient(await loadAiConfig(org));
  } catch {
    return '';
  }
}

async function current(db: Db, organizationId: string, integrationId: string, actor?: string) {
  if (!organizationId || !integrationId || !isYouTubeDataRestricted('youtube')) return;
  const channel = await db.integration.findFirst({
    where: { id: integrationId, organizationId, providerIdentifier: 'youtube', deletedAt: null },
    select: { disabled: true, refreshNeeded: true, inBetweenSteps: true },
  });
  if (!channel) return;
  const auth = await db.youTubeAuthorization.findUnique({ where: { integrationId, organizationId } });
  const principal = auth?.authorizedBy;
  const membership = (userId?: string | null) => userId ? db.userOrganization.findFirst({
    where: { organizationId, userId, disabled: false, user: { activated: true, blockedAt: null } },
    select: { role: true, user: { select: { telegramChatId: true } } },
  }) : null;
  const owner = await membership(principal);
  const caller = actor && actor === principal ? owner : await membership(actor);
  const active = !!owner && !!principal && !channel.disabled && !channel.refreshNeeded &&
    !channel.inBetweenSteps && !!auth?.lastVerifiedAt && !auth.invalidSince;
  const raw = auth?.dataConsent as { issuance?: string; version?: string; choices?: Choices } | null;
  const choices = raw?.version === version && raw.choices ? raw.choices : {};
  const chat = owner?.user.telegramChatId || '';
  const telegramReady = /^[1-9]\d*$/.test(chat);
  const recipient = actor || choices.ai?.granted ? await aiRecipient(organizationId) : '';
  const destinations = {
    ai: recipient, telegram: telegramReady ? fingerprint('telegram', organizationId, chat) : '',
    agents: 'authenticated-workspace-mcp-read-only-v1',
  };
  const grantedAt = (purpose: YouTubePurpose) => {
    const receipt = choices[purpose];
    if (!active || !receipt || receipt.granted !== true || receipt.actor !== principal ||
        !destinations[purpose] || destinations[purpose] !== receipt.audience) return null;
    const at = new Date(receipt.at);
    return Number.isFinite(at.getTime()) ? at : null;
  };
  const ai = grantedAt('ai'), telegram = grantedAt('telegram'), agents = grantedAt('agents');
  const access: Access = {
    ai: !!ai, telegram: !!telegram, agents: !!agents, aiRecipient: recipient,
    aiGrantedAt: ai, telegramGrantedAt: telegram, agentsGrantedAt: agents,
    ...(telegram ? { telegramChatId: chat } : {}),
  };
  // No Telegram address, API key, Google account ID or operator credentials reach web clients.
  const snapshot = {
    enabled: true, canGrant: active && actor === principal,
    canRevoke: !!caller && (actor === principal || caller.role === 'ADMIN' || caller.role === 'SUPERADMIN'),
    needsReconnect: !active, aiRecipient: recipient, telegramReady, agentsReady: true,
    ai: !!ai, telegram: !!telegram, agents: !!agents,
    revision: fingerprint(version, organizationId, integrationId, principal, raw, destinations),
    pendingWithdrawal: YOUTUBE_PURPOSES.filter(p => choices[p]?.granted && !access[p]),
  };
  return { access, snapshot, choices, destinations, principal };
}

export async function readYouTubeConsent(db: Db, org: string, id: string): Promise<Access> {
  const resolved = await current(db, org, id);
  return resolved?.access ?? { ...denied };
}

export async function consentView(db: Db, org: string, id: string, actor: string) {
  if (!isYouTubeDataRestricted('youtube')) return { enabled: false };
  if (!actor) throw new ForbiddenException();
  const resolved = await current(db, org, id, actor);
  if (!resolved) throw new NotFoundException();
  return resolved.snapshot;
}

export async function decideYouTubeConsent(
  db: Pick<PrismaClient, '$transaction'>, org: string, id: string, actor: string,
  input: { purpose: YouTubePurpose; granted: boolean; revision: string }
) {
  if (!actor || !YOUTUBE_PURPOSES.includes(input?.purpose) || typeof input.granted !== 'boolean') {
    throw new ForbiddenException();
  }
  return db.$transaction(async tx => {
    await lockGoogleChanges(tx);
    const resolved = await current(tx, org, id, actor);
    if (!resolved) throw new NotFoundException();
    const { snapshot, destinations, choices, principal } = resolved;
    const { purpose, granted } = input;
    if (input.revision !== snapshot.revision) throw new ConflictException('STALE_YOUTUBE_CONSENT');
    if (granted ? (!snapshot.canGrant || !destinations[purpose]) : !snapshot.canRevoke) {
      throw new ForbiddenException();
    }
    const at = new Date().toISOString();
    const decision: Decision = { granted, actor, at, audience: destinations[purpose] };
    const result = await tx.youTubeAuthorization.updateMany({
      where: { integrationId: id, organizationId: org, authorizedBy: principal ?? null },
      data: { dataConsent: { version, issuance: randomUUID(), choices: { ...choices, [purpose]: decision } } },
    });
    if (result.count !== 1) throw new ConflictException('STALE_YOUTUBE_CONSENT');
    await tx.audienceCommentAuditLog.create({
      data: { organizationId: org, integrationId: id, actorUserId: actor, actorType: 'USER',
        action: granted ? 'YOUTUBE_CONSENT_GRANTED' : 'YOUTUBE_CONSENT_WITHDRAWN',
        detailsJson: { purpose, version, audience: decision.audience, at } },
    });
    return consentView(tx, org, id, actor);
  });
}
