'use client';

import { useId, useRef, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { Button } from '@contentfactory/react/form/button';
import { Select } from '@contentfactory/react/form/select';
import { CheckboxField } from '@contentfactory/react/form/checkbox.field';
import { PlatformBadge } from '@contentfactory/react/platform/platform.badge';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { useVariables } from '@contentfactory/react/helpers/variable.context';
import type {
  CommentCapabilityMatrixEntry,
  CommentEffectivePolicy,
  CommentOperatingMode,
  CommentPolicyRules,
  CommentPolicyScopeType,
  ResolvedChannelCommentCapabilities,
} from '@contentfactory/nestjs-libraries/audience-comments/audience-comments.types';
import { Disclosure } from '../ui/disclosure';
import { useUser } from '../layout/user.context';
import { Dialog } from '../ui/layers';
import { EmptyState, ErrorState, SkeletonRows } from '../ui/surface';
import { WarningTriangleIcon } from '../ui/icons';
import {
  reconnectRequired,
  sourceEnabled,
  syncProblem,
  telegramBotUsername,
  videoWatchUrl,
  type Channel,
} from './inbox';
import { ReconnectLink, useSyncHealthCopy } from './sync-warning';

type ChannelSettings = Channel & {
  mode: CommentOperatingMode;
  paused: boolean;
  channelPaused: boolean;
  pauseReason: string | null;
  policyRevision: number;
  rules: CommentPolicyRules;
};

type SettingsOverview = {
  globalPaused: boolean;
  workspaceDefaults: {
    mode: CommentOperatingMode;
    pauseReason: string | null;
    rules: CommentPolicyRules;
  };
  channels: ChannelSettings[];
};

type PublicationSettings = {
  thread: { integrationId: string; trackedPostId: string; postTitle?: string };
  policy: CommentEffectivePolicy;
};

type Mutation = {
  path: string;
  method: 'PATCH' | 'POST';
  body: object;
  title: string;
  explanation?: string;
  destructive?: boolean;
};

const MODES: CommentOperatingMode[] = ['MANUAL', 'SEMI_AUTOMATIC', 'AUTOMATIC'];

function useSettingsCopy() {
  const t = useT();
  return {
    modes: {
      MANUAL: t('audience_comments_settings_manual', 'Manual'),
      SEMI_AUTOMATIC: t(
        'audience_comments_settings_semi',
        'Review before sending'
      ),
      AUTOMATIC: t('audience_comments_settings_auto', 'Automatic replies'),
    },
    readiness: {
      supported: t('audience_comments_settings_supported', 'API supported'),
      unsupported_by_provider_api: t(
        'audience_comments_settings_manual_platform',
        'Reply on the platform'
      ),
      missing_permissions: t(
        'audience_comments_settings_missing_permissions',
        'Missing permissions'
      ),
      pending_provider_approval: t(
        'audience_comments_settings_pending_approval',
        'Provider approval required'
      ),
      disconnected: t(
        'audience_comments_settings_disconnected',
        'Disconnected'
      ),
      token_expired: t(
        'audience_comments_settings_token_expired',
        'Reconnect channel'
      ),
      rate_limited: t(
        'audience_comments_settings_rate_limited',
        'API rate limit'
      ),
      temporary_failure: t(
        'audience_comments_settings_sync_error',
        'Sync failed'
      ),
      policy_restricted_auto_reply: t(
        'audience_comments_settings_restricted_auto',
        'Automatic replies restricted'
      ),
      not_applicable_channel_type: t(
        'audience_comments_settings_not_applicable',
        'Not applicable'
      ),
    },
    sync: {
      IDLE: t('audience_comments_settings_idle', 'No sync recorded'),
      SYNCING: t('audience_comments_settings_syncing', 'Syncing'),
      OK: t('audience_comments_settings_sync_ok', 'Last sync succeeded'),
      ERROR: t('audience_comments_settings_sync_error', 'Sync failed'),
      MANUAL_ASSIST: t(
        'audience_comments_settings_manual_platform',
        'Reply on the platform'
      ),
      NOT_APPLICABLE: t(
        'audience_comments_settings_not_applicable',
        'Not applicable'
      ),
    },
    transport: {
      WEBHOOK_AND_POLL: t(
        'audience_comments_settings_webhook_poll',
        'Webhooks and polling'
      ),
      POLL: t('audience_comments_settings_poll', 'Periodic polling'),
      BOT_UPDATES: t('audience_comments_settings_bot_updates', 'Bot updates'),
      MANUAL_ONLY: t(
        'audience_comments_settings_manual_platform',
        'Reply on the platform'
      ),
      NONE: t('audience_comments_settings_not_applicable', 'Not applicable'),
    },
  };
}

function ModeControl({
  mode,
  onChange,
  disabled,
  capabilities,
  inherited,
  blockedModes = [],
}: {
  mode: CommentOperatingMode;
  onChange: (mode: CommentOperatingMode) => void;
  disabled: boolean;
  capabilities?: ResolvedChannelCommentCapabilities;
  inherited?: boolean;
  blockedModes?: CommentOperatingMode[];
}) {
  const id = useId();
  const t = useT();
  const words = useSettingsCopy();
  const unavailable =
    blockedModes.includes(mode) ||
    (capabilities && !capabilities.availableModes[mode].available);

  return (
    <div className="flex min-w-0 flex-col gap-[8px]">
      <label htmlFor={id} className="cf-label-md text-cf-ink">
        {t('audience_comments_settings_mode', 'Reply mode')}
      </label>
      <Select
        standalone
        id={id}
        className="w-full"
        value={mode}
        disabled={disabled || (capabilities && !capabilities.matrix.applicable)}
        onChange={(event) =>
          onChange(event.target.value as CommentOperatingMode)
        }
      >
        {MODES.map((value) => (
          <option
            key={value}
            value={value}
            disabled={
              blockedModes.includes(value) ||
              (capabilities && !capabilities.availableModes[value].available)
            }
          >
            {words.modes[value]}
          </option>
        ))}
      </Select>
      {inherited && (
        <div className="flex flex-wrap items-center justify-between gap-[8px]">
          <p className="cf-body-sm text-cf-ink-muted">
            {t(
              'audience_comments_settings_inherited',
              'Inherited from the parent settings'
            )}
          </p>
          <Button
            variant="quiet"
            disabled={disabled || unavailable}
            onClick={() => onChange(mode)}
          >
            {t('audience_comments_settings_keep_mode', 'Set separately')}
          </Button>
        </div>
      )}
      {unavailable && (
        <p className="cf-body-sm text-cf-warning">
          {t(
            'audience_comments_settings_configured_unavailable',
            'The configured mode is unavailable for this channel.'
          )}
        </p>
      )}
      {blockedModes.length > 0 && (
        <p className="cf-body-sm text-cf-ink-muted">
          {t(
            'audience_comments_settings_workspace_blocked',
            'Some inheriting channels do not support this mode. Configure them separately first.'
          )}
        </p>
      )}
    </div>
  );
}

function CapabilityDetails({
  matrix,
}: {
  matrix: CommentCapabilityMatrixEntry;
}) {
  const t = useT();
  const words = useSettingsCopy();
  const availableModes = [
    matrix.supportsManualMode && words.modes.MANUAL,
    matrix.supportsSemiAutoMode && words.modes.SEMI_AUTOMATIC,
    matrix.supportsAutoMode && words.modes.AUTOMATIC,
  ].filter(Boolean);
  const fields: [string, boolean][] = [
    [
      t('audience_comments_settings_read', 'Read comments'),
      matrix.supportsRead,
    ],
    [
      t('audience_comments_settings_reply', 'Send replies'),
      matrix.supportsReply,
    ],
    [
      t('audience_comments_settings_history', 'Import history'),
      matrix.supportsHistoricalBackfill,
    ],
    [
      t('audience_comments_settings_threads', 'Threaded conversations'),
      matrix.supportsThreads,
    ],
    [
      t('audience_comments_settings_edit_reply', 'Edit own replies'),
      matrix.supportsEditOwn,
    ],
    [
      t('audience_comments_settings_delete_reply', 'Delete own replies'),
      matrix.supportsDeleteOwn,
    ],
    [
      t('audience_comments_settings_moderate', 'Moderate comments'),
      matrix.supportsHideOrModerate,
    ],
    [
      t('audience_comments_settings_author', 'Comment author identity'),
      matrix.supportsAuthorIdentity,
    ],
  ];
  return (
    <div className="flex flex-col gap-[12px] cf-body-sm text-cf-ink-muted">
      <dl className="grid gap-[8px] sm:grid-cols-2">
        {fields.map(([name, value]) => (
          <div className="flex justify-between gap-[12px]" key={name}>
            <dt>{name}</dt>
            <dd className="shrink-0 text-cf-ink">
              {value
                ? t('audience_comments_settings_yes', 'Yes')
                : t('audience_comments_settings_no', 'No')}
            </dd>
          </div>
        ))}
        <div className="sm:col-span-2">
          <dt>
            {t('audience_comments_settings_available_modes', 'Supported modes')}
          </dt>
          <dd className="text-cf-ink">
            {availableModes.join(' · ') ||
              words.readiness.not_applicable_channel_type}
          </dd>
        </div>
        <div>
          <dt>{t('audience_comments_settings_sync_method', 'Sync method')}</dt>
          <dd className="text-cf-ink">
            {words.transport[matrix.syncTransport]}
          </dd>
        </div>
        <div>
          <dt>
            {t(
              'audience_comments_settings_required_permissions',
              'Required permissions'
            )}
          </dt>
          <dd className="break-all text-cf-ink">
            {matrix.requiredPermissions.join(', ') || '—'}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt>
            {t('audience_comments_settings_formats', 'Publication formats')}
          </dt>
          <dd className="text-cf-ink">{matrix.contentFormats.join(' · ')}</dd>
        </div>
      </dl>
      <div className="flex flex-col gap-[4px] break-words">
        <p>{matrix.statusLabelRu}</p>
        {matrix.autoModePolicyNote && <p>{matrix.autoModePolicyNote}</p>}
        {matrix.limitations.map((limitation) => (
          <p key={limitation}>{limitation}</p>
        ))}
        <p>
          {matrix.reviewRequirement} · {matrix.quotaNotes}
        </p>
        <p>{matrix.fallbackWorkflow}</p>
      </div>
    </div>
  );
}

function ChannelHealth({
  channel,
  summary,
}: {
  channel: ChannelSettings;
  summary: string[];
}) {
  const words = useSettingsCopy();
  const issues = useSyncHealthCopy();
  const t = useT();
  const { language } = useVariables();
  const health = channel.syncHealth;
  const capabilities = channel.capabilities;
  const date = (value: string) =>
    new Date(value).toLocaleString(language?.replace('_', '-'));
  const problem = syncProblem(channel);
  const historyPending =
    health.historyPending ||
    (health.status === 'PARTIAL' &&
      health.lastErrorCode === 'pagination_incomplete');
  const skippedPosts = health.skippedPosts ?? [];
  const bot = telegramBotUsername(health.botUsername);
  const skippedReasons = {
    video_not_found: t('audience_comments_sync_video_not_found'),
    comments_disabled: t('audience_comments_sync_comments_disabled'),
    private: t('audience_comments_sync_video_private'),
  };
  const details = new Set([
    !problem && capabilities.readiness !== 'supported'
      ? words.readiness[capabilities.readiness]
      : null,
    !problem &&
    (!capabilities.matrix.applicable || capabilities.readiness !== 'supported')
      ? capabilities.readinessReasonRu
      : null,
  ]);
  for (const label of summary) details.delete(label);
  return (
    <div className="flex flex-col gap-[8px] cf-body-sm text-cf-ink-muted">
      {problem && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-cf-ink">{issues[problem].action}</p>
          {reconnectRequired(problem) && <ReconnectLink channel={channel} />}
          {problem.startsWith('telegram_') && bot && (
            <a
              href={'https://t.me/' + bot}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4 text-cf-ink"
            >
              @{bot}
            </a>
          )}
        </div>
      )}
      {!problem &&
        health.status === 'NOT_APPLICABLE' &&
        health.lastErrorCode === 'telegram_not_channel' && (
          <p>{issues.telegram_not_channel.action}</p>
        )}
      {historyPending && <p>{t('audience_comments_sync_history_pending')}</p>}
      {skippedPosts.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="cf-label-md text-cf-ink">
            {t('audience_comments_sync_skipped_videos')}
          </p>
          <ul className="flex flex-col gap-2">
            {skippedPosts.map((post) => {
              const href =
                channel.provider === 'youtube'
                  ? videoWatchUrl(post.externalPostId)
                  : undefined;
              return (
                <li key={post.externalPostId} className="break-words">
                  {href ? (
                    <a
                      className="text-cf-ink underline underline-offset-4"
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {post.title || post.externalPostId}
                    </a>
                  ) : (
                    <span className="text-cf-ink">
                      {post.title || post.externalPostId}
                    </span>
                  )}
                  {post.title && post.title !== post.externalPostId && (
                    <span className="ms-2">{post.externalPostId}</span>
                  )}
                  <p>{skippedReasons[post.reason]}</p>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {Array.from(details).map((label) => label && <p key={label}>{label}</p>)}
      {health.lastSyncSucceededAt && (
        <p>
          {t('audience_comments_settings_last_sync', 'Last successful sync')} ·{' '}
          {date(health.lastSyncSucceededAt)}
        </p>
      )}
      {health.lastSyncFailedAt && health.status === 'ERROR' && (
        <p>
          {words.sync.ERROR} · {date(health.lastSyncFailedAt)}
        </p>
      )}
      {health.backoffUntil &&
        new Date(health.backoffUntil).getTime() > Date.now() && (
          <p>
            {t('audience_comments_settings_retry_after', 'Next attempt after')}{' '}
            · {date(health.backoffUntil)}
          </p>
        )}
      {MODES.filter((mode) => !capabilities.availableModes[mode].available).map(
        (mode) => (
          <p key={mode}>
            {words.modes[mode]} · {capabilities.availableModes[mode].reasonRu}
          </p>
        )
      )}
    </div>
  );
}

function RulesDetails({ rules }: { rules: CommentPolicyRules }) {
  const t = useT();
  const budget = (amount: number) =>
    amount > 0
      ? amount
      : t('audience_comments_settings_unlimited', 'Unlimited');
  return (
    <Disclosure
      className="cf-body-sm text-cf-ink-muted"
      summary={t('audience_comments_settings_limits', 'Automation limits')}
    >
      <dl className="mt-[12px] grid gap-[8px] sm:grid-cols-2">
        <div>
          <dt>
            {t(
              'audience_comments_settings_reply_limits',
              'Replies per hour / day / thread'
            )}
          </dt>
          <dd className="text-cf-ink">
            {rules.maxAutoRepliesPerHour} / {rules.maxAutoRepliesPerDay} /{' '}
            {rules.maxAutoRepliesPerThread}
          </dd>
        </div>
        <div>
          <dt>
            {t(
              'audience_comments_settings_ai_limits',
              'AI budget per day / month (USD)'
            )}
          </dt>
          <dd className="text-cf-ink">
            {budget(rules.dailyAiBudgetUsd)} /{' '}
            {budget(rules.monthlyAiBudgetUsd)}
          </dd>
        </div>
      </dl>
    </Disclosure>
  );
}

export function CommentsSettings({
  integrationId,
  trackedPostId,
  canAdmin,
  canEdit,
  onChange,
}: {
  integrationId?: string;
  trackedPostId?: string;
  canAdmin: boolean;
  canEdit: boolean;
  onChange: () => void;
}) {
  const fetch = useFetch();
  const t = useT();
  const words = useSettingsCopy();
  const issues = useSyncHealthCopy();
  const [pending, setPending] = useState<Mutation | null>(null);
  const [busy, setBusy] = useState(false);
  const mutationLock = useRef(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const get = async (path: string) => {
    const response = await fetch(path);
    if (!response.ok) throw new Error('Comments settings request failed');
    return response.json();
  };
  const user = useUser();
  const overview = useSWR<SettingsOverview>(
    [user?.orgId, user?.id, '/audience-comments', 'settings'],
    () => get('/audience-comments/settings'),
    {
      revalidateOnFocus: true,
      refreshInterval: 60000,
      shouldRetryOnError: false,
    }
  );
  const matrix = useSWR<{ matrix: CommentCapabilityMatrixEntry[] }>(
    '/audience-comments/capabilities',
    get
  );
  const publication = useSWR<PublicationSettings | null>(
    trackedPostId
      ? [
          user?.orgId,
          user?.id,
          '/audience-comments/settings/publication',
          trackedPostId,
          integrationId,
        ]
      : null,
    async () => {
      const params = new URLSearchParams({
        trackedPostId: trackedPostId!,
        limit: '1',
      });
      if (integrationId) params.set('integrationId', integrationId);
      const { items } = await get('/audience-comments/threads?' + params);
      if (!items.length) return null;
      return get(
        '/audience-comments/threads/' + encodeURIComponent(items[0].id)
      );
    }
  );
  const run = async (command: Mutation) => {
    if (mutationLock.current) return;
    if (command.path === '/audience-comments/sync' ? !canEdit : !canAdmin)
      return;
    mutationLock.current = true;
    setBusy(true);
    setSaved(false);
    setError(false);
    try {
      const result = await fetch(command.path, {
        method: command.method,
        body: JSON.stringify(command.body),
      });
      if (!result.ok) throw new Error('Comments settings update failed');
      const body = await result.json();
      // The per-channel summary below shows why this sync was partial.
      if (
        command.path === '/audience-comments/sync' &&
        (body.incompletePostsCount > 0 || body.skippedPostsCount > 0)
      )
        return;
      if (body.ok === false) throw new Error('Comments sync failed');
      setSaved(true);
    } catch {
      setError(true);
    } finally {
      setPending(null);
      await Promise.allSettled([
        overview.mutate(),
        matrix.mutate(),
        publication.mutate(),
      ]);
      mutationLock.current = false;
      setBusy(false);
      onChange();
    }
  };
  const request = (command: Mutation) => {
    if (busy) return;
    setSaved(false);
    setError(false);
    if (command.explanation) setPending(command);
    else void run(command);
  };
  const sourceChange = (channel: ChannelSettings, enabled: boolean) => {
    request({
      path: '/audience-comments/sources',
      method: 'PATCH',
      body: { integrationId: channel.integrationId, enabled },
      title: t('audience_comments_source_receive'),
      explanation:
        enabled && channel.mode !== 'MANUAL'
          ? channel.name +
            ' · ' +
            (channel.mode === 'AUTOMATIC'
              ? t('audience_comments_settings_confirm_auto')
              : t('audience_comments_settings_confirm_semi'))
          : undefined,
    });
  };
  const modeChange = (
    mode: CommentOperatingMode,
    scopeType: CommentPolicyScopeType,
    channelId?: string,
    postId?: string
  ) =>
    request({
      path: '/audience-comments/settings',
      method: 'PATCH',
      body: {
        mode,
        scopeType,
        integrationId: channelId,
        trackedPostId: postId,
      },
      title: words.modes[mode],
      explanation:
        mode === 'AUTOMATIC'
          ? t(
              'audience_comments_settings_confirm_auto',
              'Eligible comments may receive AI replies without review. Enable automatic replies?'
            )
          : mode === 'SEMI_AUTOMATIC'
          ? t(
              'audience_comments_settings_confirm_semi',
              'AI will prepare drafts for eligible new comments. Sending requires review.'
            )
          : t(
              'audience_comments_settings_confirm_manual',
              'Manual mode stops automatic drafts and replies for this scope.'
            ),
    });
  const pauseChange = (paused: boolean, channel?: ChannelSettings) => {
    const title = paused
      ? t('audience_comments_settings_resume', 'Resume automation')
      : t('audience_comments_settings_pause', 'Pause automation');
    const explanation = paused
      ? t(
          'audience_comments_settings_confirm_resume',
          'Automation may resume sending replies where automatic mode is configured.'
        )
      : t(
          'audience_comments_settings_confirm_pause',
          'This stops automated replies. You can continue handling comments manually.'
        );
    // Pausing an inherited channel via the dedicated endpoint would create a
    // MANUAL row. Preserve its effective mode with the scoped settings endpoint.
    const preserveInheritedMode =
      channel && !paused && channel.policyRevision === 0;
    request({
      path: preserveInheritedMode
        ? '/audience-comments/settings'
        : '/audience-comments/automation/' + (paused ? 'resume' : 'pause'),
      method: preserveInheritedMode ? 'PATCH' : 'POST',
      body: preserveInheritedMode
        ? {
            scopeType: 'CHANNEL',
            integrationId: channel.integrationId,
            mode: channel.mode,
            paused: true,
          }
        : { integrationId: channel?.integrationId },
      title,
      explanation: [
        channel?.name,
        explanation,
        preserveInheritedMode &&
          t(
            'audience_comments_settings_channel_override',
            'This creates separate settings for the channel.'
          ),
      ]
        .filter(Boolean)
        .join(' '),
      destructive: !paused,
    });
  };
  const retry = () => {
    void overview.mutate();
  };
  if (overview.error)
    return (
      <ErrorState
        title={t(
          'audience_comments_settings_load_error',
          'Could not load settings'
        )}
        action={
          <Button variant="secondary" onClick={retry}>
            {t('audience_comments_settings_retry', 'Retry')}
          </Button>
        }
      />
    );
  if (!overview.data)
    return (
      <SkeletonRows
        rows={3}
        label={t('audience_comments_settings_loading', 'Loading settings')}
      />
    );

  const data = overview.data;
  const channels = [...data.channels].sort(
    (a, b) =>
      Number(b.integrationId === integrationId) -
      Number(a.integrationId === integrationId)
  );
  const scopedPublication = publication.data;
  const publicationChannel = data.channels.find(
    (channel) =>
      channel.integrationId === scopedPublication?.thread.integrationId
  );
  const prevented = busy || Boolean(pending);
  const blockedWorkspaceModes = MODES.filter(
    (mode) =>
      mode !== 'MANUAL' &&
      channels.some(
        (channel) =>
          channel.policyRevision === 0 &&
          channel.capabilities.matrix.applicable &&
          !channel.capabilities.availableModes[mode].available
      )
  );
  return (
    <div className="flex min-w-0 flex-col gap-[24px] text-cf-ink">
      {!canAdmin && (
        <p className="cf-body-sm text-cf-ink-muted">
          {t(
            'audience_comments_settings_read_only',
            'Only workspace administrators can change reply settings.'
          )}
        </p>
      )}
      {error && (
        <ErrorState
          title={t(
            'audience_comments_settings_save_error',
            'The operation failed. Check the current state and try again.'
          )}
        />
      )}
      {saved && (
        <p role="status" className="cf-body-sm text-cf-accent">
          {t('audience_comments_settings_saved', 'Updated')}
        </p>
      )}

      <section className="flex flex-col gap-[12px] border-b border-cf-border pb-[20px]">
        <div className="flex flex-wrap items-start justify-between gap-[12px]">
          <div className="flex min-w-0 flex-col gap-[4px]">
            <h2 className="cf-heading-md">
              {t('audience_comments_settings_emergency', 'Emergency pause')}
            </h2>
            <p
              className={
                data.globalPaused
                  ? 'cf-body-sm text-cf-warning'
                  : 'cf-body-sm text-cf-ink-muted'
              }
            >
              {data.globalPaused
                ? t(
                    'audience_comments_settings_paused_globally',
                    'Automation is paused across the workspace.'
                  )
                : t(
                    'audience_comments_settings_pause_hint',
                    'Pause automated replies across all channels.'
                  )}
            </p>
          </div>
          {canAdmin && (
            <Button
              variant="secondary"
              disabled={prevented}
              onClick={() => pauseChange(data.globalPaused)}
            >
              {data.globalPaused
                ? t('audience_comments_settings_resume', 'Resume automation')
                : t('audience_comments_settings_pause', 'Pause automation')}
            </Button>
          )}
        </div>
      </section>
      <section className="flex flex-col gap-[12px] border-b border-cf-border pb-[20px]">
        <h2 className="cf-heading-md">
          {t('audience_comments_settings_workspace', 'Workspace defaults')}
        </h2>
        <ModeControl
          mode={data.workspaceDefaults.mode}
          blockedModes={blockedWorkspaceModes}
          disabled={!canAdmin || prevented}
          onChange={(mode) => modeChange(mode, 'WORKSPACE_DEFAULT')}
        />
        <RulesDetails rules={data.workspaceDefaults.rules} />
      </section>

      {trackedPostId && (
        <section className="flex flex-col gap-[12px] border-b border-cf-border pb-[20px]">
          <h2 className="cf-heading-md">
            {t(
              'audience_comments_settings_publication',
              'Publication settings'
            )}
          </h2>
          {publication.error ? (
            <ErrorState
              title={t(
                'audience_comments_settings_load_error',
                'Could not load settings'
              )}
              action={
                <Button
                  variant="secondary"
                  onClick={() => void publication.mutate()}
                >
                  {t('audience_comments_settings_retry', 'Retry')}
                </Button>
              }
            />
          ) : publication.isLoading ? (
            <SkeletonRows
              rows={1}
              label={t(
                'audience_comments_settings_loading',
                'Loading settings'
              )}
            />
          ) : scopedPublication && publicationChannel ? (
            <>
              {scopedPublication.thread.postTitle && (
                <p className="cf-label-md break-words">
                  {scopedPublication.thread.postTitle}
                </p>
              )}
              {scopedPublication.policy.paused && (
                <p className="cf-body-sm text-cf-warning">
                  {t('audience_comments_settings_paused', 'Automation paused')}
                </p>
              )}
              <ModeControl
                mode={scopedPublication.policy.mode}
                inherited={
                  scopedPublication.policy.sourceScope !== 'PUBLICATION'
                }
                capabilities={publicationChannel.capabilities}
                disabled={
                  !canAdmin || prevented || !sourceEnabled(publicationChannel)
                }
                onChange={(mode) =>
                  modeChange(
                    mode,
                    'PUBLICATION',
                    publicationChannel.integrationId,
                    scopedPublication.thread.trackedPostId
                  )
                }
              />
              <RulesDetails rules={scopedPublication.policy.rules} />
            </>
          ) : (
            <p className="cf-body-sm text-cf-ink-muted">
              {t(
                'audience_comments_settings_publication_unavailable',
                'The publication settings are available after a comment has been collected.'
              )}
            </p>
          )}
        </section>
      )}

      <section className="flex flex-col gap-[12px]">
        <h2 className="cf-heading-md">
          {t('audience_comments_settings_channels', 'Channels')}
        </h2>
        <p className="cf-body-sm text-cf-ink-muted">
          {t('audience_comments_source_hint')}
        </p>
        {!channels.length && (
          <EmptyState
            title={t(
              'audience_comments_settings_no_channels',
              'No channels connected'
            )}
          />
        )}
        {channels.map((channel) => {
          const cap = channel.capabilities;
          const enabled = sourceEnabled(channel);
          const problem = syncProblem(channel);
          const readiness = channel.paused
            ? t('audience_comments_settings_paused', 'Automation paused')
            : !problem && cap.readiness !== 'supported'
            ? words.readiness[cap.readiness]
            : undefined;
          const health = channel.syncHealth;
          const sync = problem
            ? issues[problem].title
            : health.status === 'PARTIAL'
            ? health.lastErrorCode === 'post_unavailable'
              ? t(
                  'audience_comments_settings_post_unavailable',
                  'Some posts are unavailable'
                )
              : t(
                  'audience_comments_settings_sync_incomplete',
                  'Not all comments have loaded'
                )
            : ['SYNCING', 'MANUAL_ASSIST', 'NOT_APPLICABLE'].includes(
                health.status
              )
            ? words.sync[health.status as keyof typeof words.sync]
            : undefined;
          const summary = !enabled
            ? [t('audience_comments_source_disabled')]
            : Array.from(
                new Set(
                  [words.modes[channel.mode], readiness, sync].filter(Boolean)
                )
              );
          const canPause =
            channel.policyRevision > 0 ||
            cap.availableModes[channel.mode].available;
          const backoff =
            channel.syncHealth.backoffUntil &&
            new Date(channel.syncHealth.backoffUntil).getTime() > Date.now();
          return (
            <div
              key={channel.integrationId}
              className="border-b border-cf-border pb-[12px]"
            >
              <Disclosure
                defaultOpen={
                  (integrationId === channel.integrationId && !trackedPostId) ||
                  (!integrationId && Boolean(problem))
                }
                summary={
                  <>
                    <span className="inline-flex max-w-full items-center gap-[8px] align-middle">
                      <PlatformBadge identifier={channel.provider} />
                      <span className="cf-label-md min-w-0 break-words">
                        {channel.name}
                      </span>
                    </span>
                    <span className="block ms-[32px] mt-[4px] cf-body-sm text-cf-ink-muted break-words">
                      {problem && (
                        <WarningTriangleIcon
                          aria-hidden
                          className="inline-block me-1 text-cf-warning"
                        />
                      )}
                      {summary.join(' · ')}
                    </span>
                  </>
                }
              >
                <div className="flex flex-col gap-[16px] py-[12px]">
                  <p className="cf-label-md">{cap.displayName}</p>
                  {enabled && (
                    <>
                      <ModeControl
                        mode={channel.mode}
                        inherited={channel.policyRevision === 0}
                        capabilities={cap}
                        disabled={!canAdmin || prevented}
                        onChange={(mode) =>
                          modeChange(mode, 'CHANNEL', channel.integrationId)
                        }
                      />
                      <ChannelHealth channel={channel} summary={summary} />
                      <div className="flex flex-wrap gap-[8px]">
                        {canAdmin && (channel.channelPaused || canPause) && (
                          <Button
                            variant="secondary"
                            disabled={prevented}
                            onClick={() =>
                              pauseChange(channel.channelPaused, channel)
                            }
                          >
                            {channel.channelPaused
                              ? t(
                                  'audience_comments_settings_resume',
                                  'Resume automation'
                                )
                              : t(
                                  'audience_comments_settings_pause',
                                  'Pause automation'
                                )}
                          </Button>
                        )}
                        {canEdit &&
                          cap.matrix.applicable &&
                          cap.matrix.supportsRead && (
                            <Button
                              variant="quiet"
                              disabled={
                                prevented ||
                                !cap.connected ||
                                (problem !== undefined &&
                                  reconnectRequired(problem)) ||
                                !!backoff ||
                                channel.syncHealth.status === 'SYNCING'
                              }
                              onClick={() =>
                                request({
                                  path: '/audience-comments/sync',
                                  method: 'POST',
                                  body: {
                                    integrationId: channel.integrationId,
                                  },
                                  title: t(
                                    'audience_comments_settings_sync',
                                    'Sync comments'
                                  ),
                                })
                              }
                            >
                              {t(
                                'audience_comments_settings_sync',
                                'Sync comments'
                              )}
                            </Button>
                          )}
                      </div>
                      <RulesDetails rules={channel.rules} />
                    </>
                  )}
                </div>
              </Disclosure>
              {cap.matrix.applicable && (
                <CheckboxField
                  className="ms-2"
                  label={t(
                    cap.matrix.supportsRead
                      ? 'audience_comments_source_receive'
                      : 'audience_comments_source_notifications'
                  )}
                  aria-label={
                    channel.name +
                    ' · ' +
                    t(
                      cap.matrix.supportsRead
                        ? 'audience_comments_source_receive'
                        : 'audience_comments_source_notifications'
                    )
                  }
                  checked={enabled}
                  disabled={!canAdmin || prevented}
                  onChange={(event) =>
                    sourceChange(channel, event.target.checked)
                  }
                />
              )}
            </div>
          );
        })}
      </section>

      <Disclosure
        className="border-b border-cf-border pb-[16px]"
        summary={t(
          'audience_comments_settings_all_platforms',
          'All platform capabilities'
        )}
      >
        <div className="flex flex-col gap-[12px] mt-[16px]">
          {matrix.error ? (
            <ErrorState
              title={t(
                'audience_comments_settings_load_error',
                'Could not load settings'
              )}
              action={
                <Button
                  variant="secondary"
                  onClick={() => void matrix.mutate()}
                >
                  {t('audience_comments_settings_retry', 'Retry')}
                </Button>
              }
            />
          ) : !matrix.data ? (
            <SkeletonRows
              label={t(
                'audience_comments_settings_loading',
                'Loading settings'
              )}
            />
          ) : (
            matrix.data.matrix.map((entry) => (
              <Disclosure
                key={entry.provider}
                className="border-b border-cf-border pb-[12px] last:border-b-0"
                summary={
                  <>
                    <span className="inline-flex max-w-full items-center gap-[8px] align-middle">
                      <PlatformBadge identifier={entry.provider} />
                      <span className="cf-label-md min-w-0 break-words">
                        {entry.displayName}
                      </span>
                    </span>
                    <span className="block ms-[32px] mt-[4px] cf-body-sm text-cf-ink-muted break-words">
                      {words.readiness[entry.defaultBlocker]}
                    </span>
                  </>
                }
              >
                <div className="py-[12px]">
                  <CapabilityDetails matrix={entry} />
                </div>
              </Disclosure>
            ))
          )}
        </div>
      </Disclosure>

      {busy && (
        <p role="status" className="cf-body-sm text-cf-ink-muted">
          {t('audience_comments_settings_updating', 'Updating…')}
        </p>
      )}
      <Dialog
        open={Boolean(pending)}
        title={pending?.title}
        onClose={() => {
          if (!busy) setPending(null);
        }}
        footer={
          <>
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => setPending(null)}
            >
              {t('audience_comments_settings_cancel', 'Cancel')}
            </Button>
            <Button
              variant={pending?.destructive ? 'destructive' : 'primary'}
              disabled={busy || !canAdmin}
              loading={busy}
              onClick={() => {
                if (pending) void run(pending);
              }}
            >
              {t('audience_comments_settings_confirm', 'Confirm')}
            </Button>
          </>
        }
      >
        <p>{pending?.explanation}</p>
      </Dialog>
    </div>
  );
}
