'use client';
import { useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { Button } from '@contentfactory/react/form/button';
import { CheckboxField } from '@contentfactory/react/form/checkbox.field';
import { Input } from '@contentfactory/react/form/input';
import { Select } from '@contentfactory/react/form/select';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { Dialog } from '../ui/layers';
import { SkeletonRows, ErrorState } from '../ui/surface';
import {
  archiveQuery,
  archiveTargets,
  localDate,
  type Channel,
  type Scope,
  type Thread,
} from './inbox';

export function ArchiveThreads({
  org,
  actor,
  scope,
  search,
  channels,
  edits,
  busy,
  onClose,
  onConfirm,
}: {
  org: string;
  actor: string;
  scope: Scope;
  search: string;
  channels: Channel[];
  edits: Record<string, unknown>;
  busy: boolean;
  onClose: () => void;
  onConfirm: (data: {
    integrationId: string;
    before: string;
    threads: ReturnType<typeof archiveTargets>;
  }) => void;
}) {
  const t = useT();
  const c = (key: string) => t('audience_comments_' + key);
  const request = useFetch();
  const [channel, setChannel] = useState(scope.integrationId ?? '');
  const [date, setDate] = useState('');
  const [excluded, setExcluded] = useState<string[]>([]);
  const query = channels.some((ch) => ch.integrationId === channel)
    ? archiveQuery(scope, search, channel, date)
    : null;
  const { data, error, mutate, isValidating } = useSWR<{
    items: Thread[];
    total: number;
  }>(
    query ? [org, actor, '/audience-comments', 'archive', query] : null,
    async () => {
      const response = await request('/audience-comments/threads?' + query);
      if (!response.ok) throw new Error('error');
      return response.json();
    },
    {
      revalidateOnMount: true,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      dedupingInterval: 0,
      shouldRetryOnError: false,
      keepPreviousData: false,
    }
  );
  const items = (data?.items ?? []).filter(
    (item) =>
      item.integrationId === channel &&
      !edits[item.id] &&
      item.latestCommentHash &&
      item.status === 'NEW' &&
      item.unanswered &&
      !item.drafts.length &&
      !item.deliveries.length
  );
  const targets = archiveTargets(items, edits, excluded);
  return (
    <Dialog open title={c('archive')} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="cf-body-sm text-cf-ink-muted">{c('archive_hint')}</p>
        <Select
          standalone
          aria-label={t('select_channel_first')}
          value={channel}
          disabled={!!scope.integrationId}
          onChange={(event) => {
            setChannel(event.target.value);
            setExcluded([]);
          }}
        >
          <option value="">{t('select_channel_first')}</option>
          {channels.map((ch) => (
            <option key={ch.integrationId} value={ch.integrationId}>
              {ch.name} · {ch.capabilities.displayName}
            </option>
          ))}
        </Select>
        <Input
          standalone
          type="date"
          label={c('archive_before')}
          max={localDate(new Date())}
          aria-label={c('archive_before')}
          value={date}
          onChange={(event) => {
            setDate(event.target.value);
            setExcluded([]);
          }}
        />
        {query &&
          (error ? (
            <ErrorState
              title={c('error')}
              action={
                <Button variant="quiet" onClick={() => void mutate()}>
                  {c('retry')}
                </Button>
              }
            />
          ) : isValidating || !data ? (
            <SkeletonRows rows={2} label={t('loading')} />
          ) : items.length === 0 ? (
            <p role="status" className="cf-body-sm text-cf-ink-muted">
              {c('archive_empty')}
            </p>
          ) : (
            <>
              <div className="max-h-[28dvh] overflow-y-auto p-1">
                {items.map((item) => (
                  <CheckboxField
                    key={item.id}
                    checked={!excluded.includes(item.id)}
                    onChange={(event) =>
                      setExcluded(
                        event.target.checked
                          ? excluded.filter((id) => id !== item.id)
                          : [...excluded, item.id]
                      )
                    }
                    label={
                      <span className="block cf-body-sm [overflow-wrap:anywhere]">
                        <span className="block text-cf-ink-muted">
                          {new Date(item.latestCommentAt).toLocaleDateString()}{' '}
                          · {item.externalAuthorName || c('anonymous')}
                        </span>
                        <span dir="auto">
                          {item.latestCommentText ||
                            item.postTitle ||
                            c('unavailable')}
                        </span>
                      </span>
                    }
                  />
                ))}
              </div>
              {data.total > data.items.length && (
                <p className="cf-body-sm text-cf-ink-muted">
                  {c('archive_limit')}
                </p>
              )}
              <Button
                disabled={busy || !targets.length}
                onClick={() =>
                  onConfirm({
                    integrationId: channel,
                    before: new URLSearchParams(query).get('archiveBefore')!,
                    threads: targets,
                  })
                }
              >
                {c('archive_confirm')} ({targets.length})
              </Button>
            </>
          ))}
      </div>
    </Dialog>
  );
}
