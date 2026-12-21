import { z } from 'zod';
import { OnboardingController } from '@contentfactory/backend/api/routes/onboarding.controller';
import { IntegrationsController } from '@contentfactory/backend/api/routes/integrations.controller';
import { OnboardingRepository } from '@contentfactory/nestjs-libraries/database/prisma/onboarding/onboarding.repository';
import {
  ONBOARDING_STEP_KEYS,
  channelWaitsForAdmin,
  nextStepFor,
  stepIsDone,
  type OnboardingStepKey,
} from '@contentfactory/nestjs-libraries/database/prisma/onboarding/onboarding.steps';
import { IntegrationService } from '@contentfactory/nestjs-libraries/database/prisma/integrations/integration.service';
import { PieceService } from '@contentfactory/nestjs-libraries/content-intelligence/pieces/piece.service';
import { VoiceService } from '@contentfactory/nestjs-libraries/content-intelligence/brand-voice/voice.service';
import { AiUsageService } from '@contentfactory/nestjs-libraries/openai/ai.usage.service';
import { isOrganizationEditor } from '@contentfactory/nestjs-libraries/user/organization.roles';
import {
  defineCapability,
  door,
  type CapabilityRunContext,
} from '../capability.types';
import {
  channelCapabilitiesFor,
  channelCapabilitiesOptionsForRow,
  computeTokenStatusV1,
  type ChannelCapabilitiesV1,
} from './channel-capabilities.v1';
import { resolveChannelPublicProfileV1 } from '@contentfactory/nestjs-libraries/integrations/social/channel-public-profile.v1';
import { isYouTubeDataRestricted } from '../../../integrations/youtube-data-policy';
import { hasRestrictedWorkspaceData, isRestrictedAgentPiece, restrictedYoutubeEgress } from '../youtube-tool-egress';

/**
 * Overview and channels, read side (spec §5.2). Both doors carry no policy on
 * purpose — any member reads the workspace's own rows — so neither does the
 * capability; the role filter lets every role see them.
 */

/** Pieces the snapshot names; the rest are one «Контент» click away. */
const SNAPSHOT_PIECES = 10;
/** Channels and avatars the snapshot names; a workspace rarely has more. */
const SNAPSHOT_CHANNELS = 10;
const SNAPSHOT_AVATARS = 10;

type SnapshotChannel = {
  id: string;
  name: string;
  platform: string;
  disabled: boolean;
  /**
   * `draft` («Без плана») · `reserve` («Бронь») · `autopilot`; a channel whose
   * mode nobody chose reads `reserve`. `null` when it could not be read.
   */
  planMode: string | null;
  /**
   * Somebody chose the mode (the column is written), as opposed to the
   * `reserve` default; only a chosen mode closes «План» (review W3-21 P2-1).
   * `null` when it could not be read.
   */
  planModeChosen: boolean | null;
};
type SnapshotAvatar = {
  id: string;
  name: string | null;
  isDefault: boolean;
  analysed: boolean;
};
type SnapshotAllowance =
  | { mode: 'included'; remaining: number; limit: number; resetsAt: string }
  | { mode: 'unlimited' | 'workspace_key' | 'unavailable' };

export type WorkspaceSnapshot = {
  /** The onboarding counts (`GET /onboarding/progress`): what exists. */
  counts: Record<string, number>;
  /**
   * The five first steps as «С чего начать» ticks them (`kcxz.21`): the same
   * rules over the same counts (`onboarding.steps.ts`), so the agent never
   * judges a step by its own reading of the numbers. `next` is the first
   * open step this person can run now (`nextStepFor`: the role, and no
   * adaptation or reserve before a channel exists); `null` when none is.
   * `channelByAdmin`: no channel yet and this role cannot connect one — an
   * administrator must (review W3-21 P3-2).
   */
  onboarding: {
    done: OnboardingStepKey[];
    next: OnboardingStepKey | null;
    channelByAdmin: boolean;
  };
  pieces: Array<{ id: string; code: string; title: string }>;
  channels?: SnapshotChannel[];
  avatars?: SnapshotAvatar[];
  /** The avatar that writes when nobody is named; `null` when none can. */
  defaultAvatarId?: string | null;
  allowance?: SnapshotAllowance;
};

/**
 * A part of the snapshot that could not be read is left out, never guessed:
 * the agent reads product state at the start of every turn (spec §4.6), and a
 * failed side read must not take the whole turn down with it.
 */
const settled = async <T>(read: () => Promise<T>): Promise<T | undefined> => {
  try {
    return await read();
  } catch {
    return undefined;
  }
};

export const readWorkspaceSnapshot = async (
  ctx: Pick<
    CapabilityRunContext,
    'organizationId' | 'userId' | 'role' | 'language' | 'service'
  >
): Promise<WorkspaceSnapshot> => {
  const [progress, list, channelRows, avatarList, allowance] =
    await Promise.all([
      ctx.service(OnboardingRepository).progress(ctx.organizationId),
      ctx.service(PieceService).list(ctx.organizationId, {}, ctx.language),
      settled(() =>
        ctx
          .service(IntegrationService)
          .getIntegrationsForChannelList(ctx.organizationId)
      ),
      settled(() =>
        ctx.service(VoiceService).avatars({
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          canManage: isOrganizationEditor(ctx.role),
        })
      ),
      settled(() => ctx.service(AiUsageService).readAllowance(ctx.organizationId)),
    ]);
  const counts = Object.fromEntries(
    Object.entries(progress).filter(([, value]) => typeof value === 'number')
  ) as Record<string, number>;

  const safeChannelRows = channelRows?.filter(row => !isYouTubeDataRestricted(row.providerIdentifier));
  const livePieces = (list?.pieces ?? []).filter(piece => !piece.archivedAt);
  const eligiblePieces = restrictedYoutubeEgress()
    ? (await Promise.all(livePieces.map(async piece => await isRestrictedAgentPiece(ctx, piece.id) ? null : piece))).filter((piece): piece is typeof livePieces[number] => piece !== null)
    : livePieces;
  const mixed = eligiblePieces.length !== livePieces.length || await hasRestrictedWorkspaceData(ctx);
  if (mixed) {
    // The onboarding service's totals and milestones include every channel.
    // Do not infer completion of a step from a hidden subset.
    for (const key of ['channels', 'pieces', 'drafts', 'scheduled', 'adaptations', 'planModes']) delete counts[key];
  }

  const channels = safeChannelRows
    ? await Promise.all(
        safeChannelRows.slice(0, SNAPSHOT_CHANNELS).map(async (row) => {
          const plan = await settled(() =>
            ctx
              .service(IntegrationService)
              .getPlanMode(ctx.organizationId, row.id)
          );
          return {
            id: row.id,
            name: row.name,
            platform: row.providerIdentifier,
            disabled: !!row.disabled,
            planMode: plan?.planMode ?? null,
            planModeChosen: plan ? plan.chosen : null,
          };
        })
      )
    : undefined;

  return {
    counts,
    onboarding: {
      done: mixed ? [] : ONBOARDING_STEP_KEYS.filter((step) => stepIsDone(step, progress)),
      next: mixed ? null : nextStepFor(progress, ctx.role),
      channelByAdmin: mixed ? false : channelWaitsForAdmin(progress, ctx.role),
    },
    pieces: eligiblePieces
      .slice(0, SNAPSHOT_PIECES)
      .map((piece) => ({ id: piece.id, code: piece.code, title: piece.title })),
    ...(channels ? { channels } : {}),
    ...(avatarList
      ? {
          avatars: avatarList.avatars.slice(0, SNAPSHOT_AVATARS).map((one) => ({
            id: one.id,
            name: one.name,
            isDefault: one.isDefault,
            analysed: one.analysed,
          })),
          defaultAvatarId: avatarList.defaultAvatarId,
        }
      : {}),
    ...(allowance
      ? {
          allowance:
            allowance.mode === 'included'
              ? {
                  mode: 'included' as const,
                  remaining: allowance.remaining,
                  limit: allowance.limit,
                  resetsAt: allowance.resetsAt,
                }
              : { mode: allowance.mode },
        }
      : {}),
  };
};

export const workspaceSnapshot = defineCapability({
  id: 'workspace.snapshot',
  group: 'overview',
  label: { ru: 'Что есть в пространстве', en: 'Workspace overview' },
  description:
    'Read what the workspace has now: counts of channels, avatars, voice samples, facts, pieces, drafts, adaptations and scheduled posts; the pieces in work, the channels with their plan mode (`draft` «Без плана», `reserve` «Бронь» — also what a channel reads when nobody chose — or `autopilot`; `planModeChosen` false means nobody chose it yet), the avatars with the default one, and the AI allowance left. Free. The same snapshot opens every turn; call it again only after something changed in this turn.',
  input: z.object({}),
  risk: 'read',
  door: door(OnboardingController, 'progress'),
  // Piece titles can come from a pasted foreign post, channel names from the
  // platform, avatar names from whoever typed them.
  untrusted: ['workspace-text'],
  run: async (ctx): Promise<WorkspaceSnapshot> => readWorkspaceSnapshot(ctx),
  summarize: (output) => ({ ...output }),
});

type ChannelRow = {
  id: string;
  name: string;
  platform: string;
  handle: string | null;
  profileUrl: string | null;
  disabled: boolean;
  refreshNeeded: boolean;
  posts: number;
  capabilities: ChannelCapabilitiesV1;
};

export const channelsList = defineCapability({
  id: 'channels.list',
  group: 'channels',
  label: { ru: 'Каналы', en: 'Channels' },
  description:
    'List the connected channels with their ids, platform, whether they are switched off or need reconnecting, how many published, queued or failed posts each has (the «Каналы» count; channel.open counts every post, drafts included), and per-channel capabilities/tokenStatus. Free. Use it before anything that needs a channel id.',
  input: z.object({}),
  risk: 'read',
  door: door(IntegrationsController, 'getIntegrationList'),
  // Channel names are set on the platform, by whoever owns the channel there.
  untrusted: ['workspace-text'],
  run: async (ctx): Promise<{ channels: ChannelRow[] }> => {
    const integrationService = ctx.service(IntegrationService);
    const [rows, tokenStatuses] = await Promise.all([
      integrationService.getIntegrationsForChannelList(ctx.organizationId),
      typeof integrationService.getChannelTokenStatuses === 'function'
        ? integrationService
            .getChannelTokenStatuses(ctx.organizationId)
            .catch(() => ({} as Record<string, ReturnType<typeof computeTokenStatusV1>>))
        : Promise.resolve({} as Record<string, ReturnType<typeof computeTokenStatusV1>>),
    ]);
    return {
      channels: rows.filter(row => !isYouTubeDataRestricted(row.providerIdentifier)).map((row) => {
        const tokenStatus = tokenStatuses[row.id] ?? computeTokenStatusV1({
          refreshNeeded: row.refreshNeeded,
          disabled: row.disabled,
        });
        const publicProfile = resolveChannelPublicProfileV1({
          providerIdentifier: row.providerIdentifier,
          profile: (row as { profile?: string | null }).profile,
          internalId: (row as { internalId?: string | null }).internalId,
        });
        return {
          id: row.id,
          name: row.name,
          platform: row.providerIdentifier,
          handle: publicProfile.handle,
          profileUrl: publicProfile.profileUrl,
          disabled: !!row.disabled,
          refreshNeeded: !!row.refreshNeeded,
          posts: row._count?.posts ?? 0,
          capabilities: channelCapabilitiesFor(
            row.providerIdentifier,
            tokenStatus,
            undefined,
            channelCapabilitiesOptionsForRow(row as { providerIdentifier?: string | null; additionalSettings?: string | null; token?: string | null })
          ),
        };
      }),
    };
  },
  summarize: (output) => ({ channels: output.channels }),
});
