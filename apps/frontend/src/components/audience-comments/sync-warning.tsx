'use client';

import { Button } from '@contentfactory/react/form/button';
import { ButtonLink } from '@contentfactory/react/form/button-link';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { WarningTriangleIcon } from '../ui/icons';
import {
  inboxSyncProblems,
  reconnectRequired,
  type Channel,
  type SyncProblem,
} from './inbox';

export function useSyncHealthCopy() {
  const t = useT();
  return {
    token_expired: {
      title: t('audience_comments_settings_token_expired'),
      action: t('audience_comments_sync_reconnect_hint'),
    },
    disconnected: {
      title: t('audience_comments_settings_disconnected'),
      action: t('audience_comments_sync_reconnect_hint'),
    },
    missing_permissions: {
      title: t('audience_comments_settings_missing_permissions'),
      action: t('audience_comments_sync_permissions_hint'),
    },
    telegram_group_missing: {
      title: t('audience_comments_sync_group_missing'),
      action: t('audience_comments_sync_group_hint'),
    },
    telegram_bot_missing: {
      title: t('audience_comments_sync_bot_missing'),
      action: t('audience_comments_sync_bot_hint'),
    },
    telegram_bot_privacy: {
      title: t('audience_comments_sync_bot_privacy'),
      action: t('audience_comments_sync_privacy_hint'),
    },
    telegram_unavailable: {
      title: t('audience_comments_sync_telegram_unavailable'),
      action: t('audience_comments_sync_telegram_hint'),
    },
    telegram_not_channel: {
      title: t('audience_comments_settings_not_applicable'),
      action: t('audience_comments_sync_not_channel_hint'),
    },
    telegram_ambiguous: {
      title: t('audience_comments_sync_ambiguous'),
      action: t('audience_comments_sync_ambiguous_hint'),
    },
    sync_failed: {
      title: t('audience_comments_settings_sync_error'),
      action: t('audience_comments_sync_try_again_hint'),
    },
  } satisfies Record<SyncProblem, { title: string; action: string }>;
}

export function ReconnectLink({ channel }: { channel: Channel }) {
  const t = useT();
  return (
    <ButtonLink
      href={'/channels/' + encodeURIComponent(channel.integrationId)}
      target="_blank"
      rel="noopener noreferrer"
      variant="quiet"
    >
      {t('audience_comments_sync_open_channel')}
    </ButtonLink>
  );
}

export function InboxSyncWarning({
  channels,
  integrationId,
  onSettings,
}: {
  channels: Channel[];
  integrationId?: string;
  onSettings: (channelId?: string) => void;
}) {
  const t = useT();
  const copy = useSyncHealthCopy();
  const issues = inboxSyncProblems(channels, integrationId);
  if (!issues.length) return null;
  const single = issues.length === 1 ? issues[0] : undefined;
  return (
    <div
      role="status"
      className="my-3 flex flex-col items-start justify-between gap-2 rounded-lg border border-cf-border bg-cf-surface-subtle px-3 py-2 sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <WarningTriangleIcon aria-hidden className="shrink-0 text-cf-warning" />
        <div className="min-w-0 cf-body-sm break-words">
          {single ? (
            <>
              <p className="cf-label-md">
                {single.channel.name} · {copy[single.problem].title}
              </p>
              <p className="mt-1 text-cf-ink-muted">
                {copy[single.problem].action}
              </p>
            </>
          ) : (
            <p>{t('audience_comments_sync_multiple')}</p>
          )}
        </div>
      </div>
      {single && reconnectRequired(single.problem) ? (
        <ReconnectLink channel={single.channel} />
      ) : (
        <Button
          variant="quiet"
          onClick={() => onSettings(single?.channel.integrationId)}
        >
          {t('audience_comments_sync_open_settings')}
        </Button>
      )}
    </div>
  );
}
