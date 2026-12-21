import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { isYouTubeDataRestricted } from '../integrations/youtube-data-policy';
import { AudienceCommentsRepository } from './audience-comments.repository';
import { CommentProviderRegistry } from './providers/comment-provider.registry';
import { YOUTUBE_AUTOMATIC_REPLY_DISABLED_REASON, YOUTUBE_COMMENT_RESTRICTION_REASON } from './providers/comment-provider.matrix';
import { syncDetails } from './audience-comments-sync-details';
import {
  DEFAULT_COMMENT_POLICY_RULES,
  mergePolicyRules,
  type CommentEffectivePolicy,
  type CommentOperatingMode,
  type CommentPolicyRules,
  type CommentPolicyScopeType,
} from './audience-comments.types';

function acceptsComments(source: { paused: boolean } | null | undefined, platform?: string) {
  return source ? !source.paused : platform !== 'telegram';
}

function restrictRules(rules: CommentPolicyRules, telegramAllowed: boolean): CommentPolicyRules {
  return {
    ...rules,
    telegramNotifications: telegramAllowed ? rules.telegramNotifications : { ...rules.telegramNotifications, mode: 'OFF' },
    learning: { captureOwnerEdits: false, enabledRuleIds: [], stylePreferences: [], confirmedFactCorrections: [] },
  };
}

function mergeExplicitRules(
  existing: Partial<CommentPolicyRules> | null,
  patch: Partial<CommentPolicyRules> | null
): Partial<CommentPolicyRules> {
  // Persist only the rules owned by this scope. Effective rules (including
  // defaults and parent layers) are calculated on read, so saving a mode
  // cannot freeze today's parent limits or notification settings.
  const result = { ...existing };
  for (const key of Object.keys(DEFAULT_COMMENT_POLICY_RULES) as Array<keyof CommentPolicyRules>) {
    const value = patch?.[key];
    if (value === undefined) continue;
    const defaultValue = DEFAULT_COMMENT_POLICY_RULES[key];
    if (key === 'operatingHours' || key === 'telegramNotifications' || key === 'learning') {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const previous = { ...result[key] } as Record<string, unknown>;
        const incoming = value as Record<string, unknown>;
        const merged = { ...previous, ...incoming };
        // Preserve the same array validation as mergePolicyRules. In
        // particular a malformed allowlist must not erase a scoped restriction.
        const arrayFields = key === 'telegramNotifications'
          ? ['allowedTelegramUserIds']
          : key === 'learning'
            ? ['enabledRuleIds', 'stylePreferences', 'confirmedFactCorrections']
            : [];
        for (const field of arrayFields) {
          if (field in incoming && !Array.isArray(incoming[field])) {
            if (field in previous) merged[field] = previous[field];
            else delete merged[field];
          }
        }
        Object.assign(result, { [key]: merged });
      }
    } else if (Array.isArray(defaultValue) ? Array.isArray(value)
      : typeof value === (key === 'toneInstructions' ? 'string' : typeof defaultValue)) {
      Object.assign(result, { [key]: value });
    }
  }
  return result;
}

export function buildPolicyScopeKey(
  scopeType: CommentPolicyScopeType,
  integrationId?: string | null,
  trackedPostId?: string | null
): string {
  if (scopeType === 'WORKSPACE_DEFAULT') return 'workspace';
  if (scopeType === 'CHANNEL') {
    if (!integrationId)
      throw new BadRequestException(
        'integrationId обязателен для политики канала.'
      );
    return `channel:${integrationId}`;
  }
  if (!trackedPostId)
    throw new BadRequestException(
      'trackedPostId обязателен для политики публикации.'
    );
  return `publication:${trackedPostId}`;
}

export function isWithinOperatingHours(
  rules: CommentPolicyRules,
  now: Date
): boolean {
  const hours = rules.operatingHours;
  if (!hours || !hours.enabled) return true;
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: hours.timeZone || 'Europe/Moscow',
      hour12: false,
      weekday: 'short',
      hour: 'numeric',
    });
    const parts = formatter.formatToParts(now);
    const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
    const hourVal =
      Number(parts.find((p) => p.type === 'hour')?.value ?? '12') % 24;
    const dayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const dayNum = dayMap[weekdayStr] ?? now.getUTCDay();
    if (Array.isArray(hours.daysOfWeek) && !hours.daysOfWeek.includes(dayNum)) {
      return false;
    }
    if (hours.startHour <= hours.endHour) {
      return hourVal >= hours.startHour && hourVal < hours.endHour;
    }
    return hourVal >= hours.startHour || hourVal < hours.endHour;
  } catch {
    return true;
  }
}

export function computeAutoReplyDelayDate(
  rules: CommentPolicyRules,
  now: Date = new Date()
): Date {
  const minSec = Math.max(0, rules.minResponseDelaySeconds ?? 0);
  const maxSec = Math.max(minSec, rules.maxResponseDelaySeconds ?? minSec);
  const delaySec =
    maxSec === minSec
      ? minSec
      : Math.floor(minSec + Math.random() * (maxSec - minSec));
  return new Date(now.getTime() + delaySec * 1000);
}

@Injectable()
export class AudienceCommentsPolicyService {
  constructor(
    private readonly repo: AudienceCommentsRepository,
    private readonly prisma: PrismaService,
    private readonly registry: CommentProviderRegistry
  ) {}

  async resolveEffectivePolicy(
    organizationId: string,
    params: {
      integrationId?: string | null;
      trackedPostId?: string | null;
      platform?: string;
    } = {}
  ): Promise<CommentEffectivePolicy> {
    const [workspaceRow, channelRow, publicationRow, source, integration] = await Promise.all([
      this.repo.findPolicyByScope(organizationId, 'workspace'),
      params.integrationId
        ? this.repo.findPolicyByScope(
            organizationId,
            `channel:${params.integrationId}`
          )
        : Promise.resolve(null),
      params.trackedPostId
        ? this.repo.findPolicyByScope(
            organizationId,
            `publication:${params.trackedPostId}`
          )
        : Promise.resolve(null),
      params.integrationId
        ? this.repo.findPolicyByScope(organizationId, `source:${params.integrationId}`)
        : Promise.resolve(null),
      !params.platform && params.integrationId && isYouTubeDataRestricted('youtube')
        ? this.prisma.integration.findFirst({
            where: { id: params.integrationId, organizationId },
            select: { providerIdentifier: true },
          })
        : Promise.resolve(null),
    ]);

    const platform = params.platform ?? integration?.providerIdentifier;
    const dataRestricted = isYouTubeDataRestricted(platform);
    const consent = dataRestricted && params.integrationId
      ? await this.repo.getYouTubeConsent(organizationId, params.integrationId)
      : null;
    const aiAllowed = !dataRestricted || !!consent?.ai;
    const telegramAllowed = !dataRestricted || !!consent?.telegram;

    const rules = mergePolicyRules(
      (workspaceRow?.rulesJson as Partial<CommentPolicyRules>) ?? null,
      (channelRow?.rulesJson as Partial<CommentPolicyRules>) ?? null,
      (publicationRow?.rulesJson as Partial<CommentPolicyRules>) ?? null
    );

    const activeRow = publicationRow ?? channelRow ?? workspaceRow;
    const configuredMode = (activeRow?.mode as CommentOperatingMode) ?? 'MANUAL';
    const mode = dataRestricted && (!aiAllowed || configuredMode !== 'SEMI_AUTOMATIC') ? 'MANUAL' : configuredMode;
    const globalPaused = Boolean(workspaceRow?.paused);
    const channelPaused = Boolean(channelRow?.paused);
    const publicationPaused = Boolean(publicationRow?.paused);
    const paused = globalPaused || channelPaused || publicationPaused ||
      !acceptsComments(source, platform);
    // A resume at any level also fences off already scheduled child policies.
    const boundaries = [workspaceRow, channelRow, publicationRow, source]
      .map((row) => row?.activatedAt)
      .filter((at): at is Date => !!at);
    if (consent?.aiGrantedAt) boundaries.push(consent.aiGrantedAt);

    const pauseReason =
      publicationRow?.pauseReason ??
      channelRow?.pauseReason ??
      workspaceRow?.pauseReason ??
      null;

    return {
      organizationId,
      integrationId: params.integrationId ?? undefined,
      trackedPostId: params.trackedPostId ?? undefined,
      mode,
      dataRestricted,
      aiAllowed,
      telegramAllowed,
      agentsAllowed: !dataRestricted || !!consent?.agents,
      aiGrantedAt: consent?.aiGrantedAt ?? null,
      policyRevision: activeRow?.policyRevision ?? 0,
      paused,
      globalPaused,
      channelPaused,
      publicationPaused,
      pauseReason,
      enabledForAutoReply: Boolean(
        !paused &&
          mode === 'AUTOMATIC' &&
          (publicationRow?.enabledForAutoReply ??
            channelRow?.enabledForAutoReply ??
            workspaceRow?.enabledForAutoReply ??
            false)
      ),
      activatedAt: boundaries.length
        ? new Date(Math.max(...boundaries.map((at) => at.getTime())))
        : null,
      sourceScope: publicationRow
        ? 'PUBLICATION'
        : channelRow
        ? 'CHANNEL'
        : workspaceRow
        ? 'WORKSPACE_DEFAULT'
        : 'DEFAULT',
      rules: dataRestricted ? restrictRules(rules, telegramAllowed) : rules,
    };
  }

  // Source consent is independent of mode inheritance, publishing and the
  // emergency pause. Telegram group messages always require an explicit opt-in.
  async getIntake(organizationId: string, integrationId: string, platform: string) {
    const source = await this.repo.findPolicyByScope(organizationId, `source:${integrationId}`);
    return {
      enabled: acceptsComments(source, platform),
      activatedAt: source?.activatedAt ?? null,
      revision: source?.policyRevision ?? 0,
    };
  }

  async setIntake(organizationId: string, actorUserId: string, integrationId: string, enabled: boolean) {
    if (!integrationId || typeof enabled !== 'boolean') {
      throw new BadRequestException('Укажите канал и включите или выключите приём комментариев.');
    }
    const channel = await this.prisma.integration.findFirst({
      where: { id: integrationId, organizationId, deletedAt: null },
      select: { providerIdentifier: true },
    });
    if (!channel) throw new BadRequestException('Канал не найден в этом рабочем пространстве.');
    const previous = await this.getIntake(organizationId, integrationId, channel.providerIdentifier);
    if (previous.enabled !== enabled) {
      await this.repo.upsertPolicy({
        organizationId, integrationId, scopeKey: `source:${integrationId}`, scopeType: 'SOURCE',
        mode: 'MANUAL', paused: !enabled, rulesJson: {}, updatedByUserId: actorUserId,
        activatedAt: enabled ? new Date() : null,
      });
      await this.repo.writeAuditLog({
        organizationId, integrationId, actorUserId, actorType: 'USER',
        action: 'COMMENT_INTAKE_CHANGED', detailsJson: { enabled },
      });
    }
    return { integrationId, enabled };
  }

  async updatePolicy(
    organizationId: string,
    actorUserId: string | null,
    actorType: 'USER' | 'MCP_AGENT' | 'TELEGRAM_USER' | 'SYSTEM',
    input: {
      scopeType: CommentPolicyScopeType;
      integrationId?: string | null;
      trackedPostId?: string | null;
      mode?: CommentOperatingMode;
      rules?: Partial<CommentPolicyRules>;
      paused?: boolean;
      pauseReason?: string | null;
    }
  ) {
    const scopeKey = buildPolicyScopeKey(
      input.scopeType,
      input.integrationId,
      input.trackedPostId
    );
    const existing = await this.repo.findPolicyByScope(
      organizationId,
      scopeKey
    );
    const parent =
      !input.mode && !existing && input.scopeType !== 'WORKSPACE_DEFAULT'
        ? await this.resolveEffectivePolicy(organizationId, {
            integrationId: input.scopeType === 'PUBLICATION' ? input.integrationId : undefined,
          })
        : null;
    let nextMode: CommentOperatingMode =
      input.mode ?? (existing?.mode as CommentOperatingMode | undefined) ?? parent?.mode ?? 'MANUAL';

    if (input.scopeType === 'PUBLICATION') {
      const post =
        input.integrationId &&
        input.trackedPostId &&
        (await this.prisma.analyticsTrackedPost.findFirst({
          where: {
            id: input.trackedPostId,
            integrationId: input.integrationId,
            organizationId,
          },
          select: { integrationId: true },
        }));
      if (!post || post.integrationId !== input.integrationId) {
        throw new BadRequestException('Публикация не найдена в этом канале.');
      }
    }

    if (input.integrationId) {
      const integration = await this.prisma.integration.findFirst({
        where: { id: input.integrationId, organizationId },
      });
      if (!integration) {
        throw new BadRequestException(
          'Канал не найден в этом рабочем пространстве.'
        );
      }
      const dataRestricted = isYouTubeDataRestricted(integration.providerIdentifier);
      const consent = dataRestricted ? await this.repo.getYouTubeConsent(organizationId, integration.id) : null;
      if (dataRestricted && (nextMode === 'AUTOMATIC' || (nextMode === 'SEMI_AUTOMATIC' && !consent?.ai))) {
        if (input.mode && input.mode !== 'MANUAL') {
          throw new BadRequestException(nextMode === 'AUTOMATIC' ? YOUTUBE_AUTOMATIC_REPLY_DISABLED_REASON : YOUTUBE_COMMENT_RESTRICTION_REASON);
        }
        nextMode = 'MANUAL';
      }
      const caps = this.registry.resolveChannelCapabilities(integration, consent ?? undefined);
      if (
        nextMode === 'AUTOMATIC' &&
        !caps.availableModes.AUTOMATIC.available
      ) {
        throw new BadRequestException(
          caps.availableModes.AUTOMATIC.reasonRu ??
            'Автоматический режим недоступен для этого канала.'
        );
      }
      if (
        nextMode === 'SEMI_AUTOMATIC' &&
        !caps.availableModes.SEMI_AUTOMATIC.available
      ) {
        throw new BadRequestException(
          caps.availableModes.SEMI_AUTOMATIC.reasonRu ??
            'Полуавтоматический режим недоступен для этого канала.'
        );
      }
    }

    const mergedRules = mergeExplicitRules(
      (existing?.rulesJson as Partial<CommentPolicyRules>) ?? null,
      input.rules ?? null
    );

    const modeChanged = existing?.mode !== nextMode;
    // CRITICAL SAFETY RULE: Changing modes sets a fresh activation timestamp so
    // previously accumulated drafts or historical comments are never auto-sent.
    const activatedAt =
      existing?.paused && input.paused === false
        ? new Date()
        : nextMode !== 'MANUAL'
        ? modeChanged || !existing?.activatedAt
          ? new Date()
          : existing.activatedAt
        : existing?.activatedAt ?? null;

    const updated = await this.repo.upsertPolicy({
      organizationId,
      scopeType: input.scopeType,
      scopeKey,
      integrationId: input.integrationId ?? null,
      trackedPostId: input.trackedPostId ?? null,
      mode: nextMode,
      paused:
        input.paused !== undefined ? input.paused : existing?.paused ?? false,
      pausedAt:
        input.paused === true
          ? new Date()
          : input.paused === false
          ? null
          : existing?.pausedAt ?? null,
      pausedByUserId:
        input.paused === true
          ? actorUserId
          : input.paused === false
          ? null
          : existing?.pausedByUserId ?? null,
      pauseReason:
        input.paused === true
          ? input.pauseReason ?? 'Поставлено на паузу'
          : input.paused === false
          ? null
          : existing?.pauseReason ?? null,
      enabledForAutoReply: nextMode === 'AUTOMATIC',
      activatedAt,
      rulesJson: mergedRules as unknown as Prisma.InputJsonValue,
      updatedByUserId: actorUserId,
    });

    await this.repo.writeAuditLog({
      organizationId,
      integrationId: input.integrationId ?? null,
      action: modeChanged ? 'POLICY_MODE_CHANGED' : 'POLICY_UPDATED',
      actorType,
      actorUserId,
      detailsJson: {
        scopeType: input.scopeType,
        scopeKey,
        previousMode: existing?.mode ?? 'MANUAL',
        newMode: nextMode,
        policyRevision: updated.policyRevision,
        activatedAt: activatedAt?.toISOString() ?? null,
        paused: updated.paused,
      },
    });

    return updated;
  }

  private async automationScope(
    organizationId: string,
    integrationId?: string | null
  ) {
    if (integrationId) {
      const channel = await this.prisma.integration.findFirst({
        where: { id: integrationId, organizationId, deletedAt: null },
        select: { id: true },
      });
      if (!channel)
        throw new BadRequestException(
          'Канал не найден в этом рабочем пространстве.'
        );
    }
    const scopeType: CommentPolicyScopeType = integrationId
      ? 'CHANNEL'
      : 'WORKSPACE_DEFAULT';
    const scopeKey = buildPolicyScopeKey(scopeType, integrationId);
    const existing = await this.repo.findPolicyByScope(
      organizationId,
      scopeKey
    );
    const inherited =
      !existing && integrationId
        ? await this.repo.findPolicyByScope(organizationId, 'workspace')
        : null;
    return { scopeType, scopeKey, existing, source: existing ?? inherited };
  }

  async pauseAutomation(
    organizationId: string,
    actorUserId: string | null,
    actorType: 'USER' | 'MCP_AGENT' | 'TELEGRAM_USER' | 'SYSTEM',
    params: { integrationId?: string | null; reason?: string | null } = {}
  ) {
    const { scopeType, scopeKey, existing, source } =
      await this.automationScope(organizationId, params.integrationId);

    const updated = await this.repo.upsertPolicy({
      organizationId,
      scopeType,
      scopeKey,
      integrationId: params.integrationId ?? null,
      mode: (source?.mode as CommentOperatingMode) ?? 'MANUAL',
      paused: true,
      pausedAt: new Date(),
      pausedByUserId: actorUserId,
      pauseReason: params.reason ?? 'Экстренная пауза автоматических ответов',
      enabledForAutoReply: source?.enabledForAutoReply ?? false,
      activatedAt: source?.activatedAt ?? null,
      rulesJson: (existing?.rulesJson ?? {}) as Prisma.InputJsonValue,
      updatedByUserId: actorUserId,
    });

    await this.repo.writeAuditLog({
      organizationId,
      integrationId: params.integrationId ?? null,
      action: params.integrationId
        ? 'CHANNEL_PAUSED'
        : 'GLOBAL_EMERGENCY_PAUSE',
      actorType,
      actorUserId,
      detailsJson: { reason: params.reason ?? null, scopeKey },
    });

    return updated;
  }

  async resumeAutomation(
    organizationId: string,
    actorUserId: string | null,
    actorType: 'USER' | 'MCP_AGENT' | 'TELEGRAM_USER' | 'SYSTEM',
    params: { integrationId?: string | null } = {}
  ) {
    const { scopeType, scopeKey, existing, source } =
      await this.automationScope(organizationId, params.integrationId);

    const updated = await this.repo.upsertPolicy({
      organizationId,
      scopeType,
      scopeKey,
      integrationId: params.integrationId ?? null,
      mode: (source?.mode as CommentOperatingMode) ?? 'MANUAL',
      paused: false,
      pausedAt: null,
      pausedByUserId: null,
      pauseReason: null,
      enabledForAutoReply: source?.enabledForAutoReply ?? false,
      // Reset activation boundary on resume so nothing queued during pause fires blindly.
      activatedAt: new Date(),
      rulesJson: (existing?.rulesJson ?? {}) as Prisma.InputJsonValue,
      updatedByUserId: actorUserId,
    });

    await this.repo.writeAuditLog({
      organizationId,
      integrationId: params.integrationId ?? null,
      action: params.integrationId ? 'CHANNEL_RESUMED' : 'GLOBAL_PAUSE_RESUMED',
      actorType,
      actorUserId,
      detailsJson: { scopeKey },
    });

    return updated;
  }

  async listSettingsOverview(organizationId: string) {
    const [workspaceRow, integrations, policies, syncStates] =
      await Promise.all([
        this.repo.findPolicyByScope(organizationId, 'workspace'),
        this.prisma.integration.findMany({
          where: { organizationId, deletedAt: null },
          orderBy: { name: 'asc' },
        }),
        this.repo.findPolicies(organizationId),
        this.repo.findSyncStates(organizationId),
      ]);

    const policyByChannel = new Map(
      policies
        .filter((p) => p.scopeType === 'CHANNEL' && p.integrationId)
        .map((p) => [p.integrationId!, p])
    );
    const syncByChannel = new Map(syncStates.map((s) => [s.integrationId, s]));
    const sources = new Map(policies.filter(p => p.scopeType === 'SOURCE')
      .map(p => [p.integrationId, p]));

    const workspaceDefaults = {
      mode: (workspaceRow?.mode as CommentOperatingMode) ?? 'MANUAL',
      paused: Boolean(workspaceRow?.paused),
      pauseReason: workspaceRow?.pauseReason ?? null,
      policyRevision: workspaceRow?.policyRevision ?? 0,
      rules: mergePolicyRules(
        (workspaceRow?.rulesJson as Partial<CommentPolicyRules>) ?? null
      ),
    };

    const channels = await Promise.all(integrations.map(async (integration) => {
      const dataRestricted = isYouTubeDataRestricted(integration.providerIdentifier);
      const consent = dataRestricted ? await this.repo.getYouTubeConsent(organizationId, integration.id) : null;
      const aiAllowed = !dataRestricted || !!consent?.ai;
      const telegramAllowed = !dataRestricted || !!consent?.telegram;
      const channelPolicy = policyByChannel.get(integration.id);
      const syncState = syncByChannel.get(integration.id);
      const capabilities =
        this.registry.resolveChannelCapabilities(integration, consent ?? undefined);
      const source = sources.get(integration.id);
      const intakeEnabled = acceptsComments(source, integration.providerIdentifier);
      const expired = capabilities.readiness === 'token_expired';
      const stale = source?.activatedAt && (!syncState?.lastSyncStartedAt ||
        syncState.lastSyncStartedAt < source.activatedAt);
      const current = intakeEnabled && !stale ? syncState : null;
      const rules = mergePolicyRules(
        workspaceDefaults.rules,
        (channelPolicy?.rulesJson as Partial<CommentPolicyRules>) ?? null
      );
      const configuredMode = (channelPolicy?.mode as CommentOperatingMode) ?? workspaceDefaults.mode;
      return {
        integrationId: integration.id,
        intakeEnabled,
        name: integration.name,
        provider: integration.providerIdentifier,
        dataRestricted,
        aiAllowed,
        telegramAllowed,
        agentsAllowed: !dataRestricted || !!consent?.agents,
        aiGrantedAt: consent?.aiGrantedAt ?? null,
        picture: integration.picture,
        mode: dataRestricted && (!aiAllowed || configuredMode !== 'SEMI_AUTOMATIC') ? 'MANUAL' as const : configuredMode,
        paused: Boolean(workspaceDefaults.paused || channelPolicy?.paused),
        channelPaused: Boolean(channelPolicy?.paused),
        pauseReason:
          channelPolicy?.pauseReason ?? workspaceDefaults.pauseReason,
        policyRevision: channelPolicy?.policyRevision ?? 0,
        rules: dataRestricted ? restrictRules(rules, telegramAllowed) : rules,
        capabilities,
        syncHealth: {
          ...syncDetails(current?.syncCursorJson),
          status: !intakeEnabled ? 'DISABLED' : expired ? 'ERROR' : current?.lastSyncStatus ?? 'IDLE',
          lastSyncSucceededAt: current?.lastSyncSucceededAt ?? null,
          lastSyncFailedAt: current?.lastSyncFailedAt ?? null,
          lastErrorCode: intakeEnabled && expired ? 'token_expired' : current?.lastErrorCode ?? null,
          lastErrorMessage: intakeEnabled && expired ? capabilities.readinessReasonRu : current?.lastErrorMessage ?? null,
          backoffUntil: current?.backoffUntil ?? null,
          backfillCompletedAt: current?.backfillCompletedAt ?? null,
        },
      };
    }));

    return {
      workspaceDefaults,
      globalPaused: workspaceDefaults.paused,
      channels,
    };
  }

  async checkAiBudget(
    organizationId: string,
    rules: CommentPolicyRules,
    now: Date = new Date()
  ): Promise<{
    allowed: boolean;
    dailySpent: number;
    monthlySpent: number;
    reason?: string;
  }> {
    const startOfDay = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );
    const startOfMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
    );
    const [daily, monthly] = await Promise.all([
      this.repo.sumEstimatedAiSpend(organizationId, startOfDay),
      this.repo.sumEstimatedAiSpend(organizationId, startOfMonth),
    ]);
    const dailySpent = daily.spent;
    const monthlySpent = monthly.spent;

    if (rules.dailyAiBudgetUsd > 0 && dailySpent >= rules.dailyAiBudgetUsd) {
      return {
        allowed: false,
        dailySpent,
        monthlySpent,
        reason: `Достигнут дневной лимит расходов на ИИ-ответы ($${dailySpent.toFixed(
          2
        )} / $${rules.dailyAiBudgetUsd.toFixed(2)}).`,
      };
    }
    if (
      rules.monthlyAiBudgetUsd > 0 &&
      monthlySpent >= rules.monthlyAiBudgetUsd
    ) {
      return {
        allowed: false,
        dailySpent,
        monthlySpent,
        reason: `Достигнут месячный лимит расходов на ИИ-ответы ($${monthlySpent.toFixed(
          2
        )} / $${rules.monthlyAiBudgetUsd.toFixed(2)}).`,
      };
    }
    if (
      (rules.dailyAiBudgetUsd > 0 && daily.unknownCost) ||
      (rules.monthlyAiBudgetUsd > 0 && monthly.unknownCost)
    ) {
      return {
        allowed: false,
        dailySpent,
        monthlySpent,
        reason:
          'Провайдер ИИ не сообщил полную стоимость предыдущей генерации. Нельзя подтвердить остаток установленного лимита расходов.',
      };
    }
    return { allowed: true, dailySpent, monthlySpent };
  }
}
