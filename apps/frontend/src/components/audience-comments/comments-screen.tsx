'use client';
import { useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import useSWR, { useSWRConfig } from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { Button } from '@contentfactory/react/form/button';
import { Input } from '@contentfactory/react/form/input';
import { Select } from '@contentfactory/react/form/select';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import {
  isOrganizationEditor,
  isOrganizationAdmin,
} from '@contentfactory/nestjs-libraries/user/organization.roles';
import { useUser } from '../layout/user.context';
import { Dialog } from '../ui/layers';
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIconSmall,
  WarningTriangleIcon,
} from '../ui/icons';
import { EmptyState, ErrorState, SkeletonRows } from '../ui/surface';
import { CommentsSettings } from './settings';
import { ArchiveThreads } from './archive-threads';
import { InboxSyncWarning } from './sync-warning';
import { CommentsInsights } from './insights';
import {
  ThreadContext,
  ThreadRow,
  type Edit,
  type ThreadAction,
} from './comment-thread';
import {
  viewPreference,
  inboxLocation,
  readScope,
  listQuery,
  queues,
  pageSize,
  submitReply,
  currentDraft,
  dataRestricted,
  aiAllowed,
  telegramAllowed,
  restrictedScope,
  queueAvailable,
  scopeAllowsAI,
  type View,
  type Channel,
  type Thread,
  type Command,
  type Detail,
  type Section,
  type Queue,
  type Scope,
} from './inbox';
import './comments.scss';

type Panel = 'menu' | 'filter' | 'details' | 'archive' | null;
type Filters = { scope: Scope; queue: Queue; search: string; oldest: boolean };
type Result = { items: Thread[]; total: number };
const initial: Filters = {
  queue: 'inbox',
  scope: {},
  search: '',
  oldest: false,
};
const base = '/audience-comments';
const options = { revalidateOnFocus: true, shouldRetryOnError: false };

export function CommentsScreen() {
  const params = useSearchParams();
  const user = useUser();
  if (!user?.orgId || !user.id) return null;
  return (
    <CommentsWorkspace
      key={JSON.stringify([user.orgId, user.id])}
      actor={user.id}
      org={user.orgId}
      canAdmin={isOrganizationAdmin(user.role)}
      canEdit={isOrganizationEditor(user.role)}
      startScope={readScope(params)}
      startThread={params.get('thread') ?? ''}
    />
  );
}

function CommentsWorkspace({
  actor,
  org,
  canAdmin,
  canEdit,
  startScope,
  startThread,
}: {
  actor: string;
  org: string;
  canAdmin: boolean;
  canEdit: boolean;
  startScope: Scope;
  startThread: string;
}) {
  const t = useT();
  const c = (key: string) => t('audience_comments_' + key);
  const request = useFetch();
  const { mutate: mutateCache } = useSWRConfig();
  const pref = viewPreference(org, actor);
  const [view, setView] = useState<View>(() => pref.get());
  const [filters, setFilters] = useState<Filters>({
    ...initial,
    scope: startScope,
  });
  const [pending, setPending] = useState(filters);
  const [offset, setOffset] = useState(0);
  const [selectedSection, setSection] = useState<Section>('inbox');
  const [panel, setPanel] = useState<Panel>(null);
  const [selected, setSelected] = useState('');
  const [linked, setLinked] = useState(startThread);
  const returnTo = useRef<Section>('inbox');
  const [publication, setPublication] = useState<Scope>();
  const [busy, setBusy] = useState('');
  const lock = useRef(false);
  const [notice, setNotice] = useState<{ key: string; error?: boolean }>();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const attempts = useRef(
    new Map<string, { text: string; token: string; draftId?: string }>()
  );
  const scroll = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const restore = useRef(false);
  const scope = filters.scope;
  const config = useSWR<{ channels: Channel[]; globalPaused: boolean }>(
    [org, actor, base, 'settings'],
    () => get('/settings'),
    { ...options, refreshInterval: 60000 }
  );
  const channels = config.data?.channels ?? [];
  const restricted = restrictedScope(channels, scope.integrationId);
  const section =
    (selectedSection === 'review' || selectedSection === 'leads') &&
    !queueAvailable(channels, scope.integrationId, selectedSection)
      ? 'inbox'
      : selectedSection;
  const automationAvailable = Boolean(config.data) && !restricted;
  const reviewAvailable =
    Boolean(config.data) && scopeAllowsAI(channels, scope.integrationId);
  const restrictionKey = JSON.stringify(
    channels
      .filter(dataRestricted)
      .map((channel) => channel.integrationId)
      .sort()
  );
  const inbox =
    section !== 'settings' &&
    section !== 'insights' &&
    section !== 'calibration';
  const query = listQuery(
    scope,
    queueAvailable(channels, scope.integrationId, filters.queue)
      ? filters.queue
      : 'inbox',
    filters.search,
    offset,
    filters.oldest
  );

  async function get<T>(path: string): Promise<T> {
    const res = await request(base + path);
    if (!res.ok) throw new Error('error');
    return res.json();
  }
  const command: Command = async (path, body, method = 'POST') => {
    const res = await request(base + path, {
      method,
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(res.status === 409 ? 'changed' : 'error');
    return res.json();
  };
  const threads = useSWR<Result>(
    inbox && !linked ? [org, actor, base, query] : null,
    () => get<Result>('/threads?' + query),
    {
      ...options,
      // Another queue can change this one between two quick menu selections.
      dedupingInterval: 0,
      refreshInterval:
        busy || Object.keys(edits).length || view === 'focus' ? 0 : 60000,
    }
  );
  const items = threads.data?.items ?? [];
  const total = threads.data?.total ?? 0;
  const active =
    items.find((item) => item.id === selected) ??
    (selected === ':last' ? items.at(-1) : items[0]);
  const detailId = linked || (panel === 'details' ? active?.id : undefined);
  const detail = useSWR<Detail>(
    detailId ? [org, actor, base, 'thread', detailId] : null,
    async () => {
      if (!detailId || detailId === '.' || detailId === '..')
        throw new Error('error');
      const data = await get<Detail>(
        '/threads/' + encodeURIComponent(detailId)
      );
      if (data.thread.id !== detailId) throw new Error('error');
      return data;
    },
    options
  );
  const focused = view === 'focus' || !!linked;
  const current = linked ? detail.data?.thread : active;
  const index = items.indexOf(active);
  const scoped = !!(
    scope.integrationId ||
    scope.campaignId ||
    scope.trackedPostId ||
    scope.externalPostId ||
    filters.search ||
    filters.oldest
  );
  const refresh = async () => {
    await Promise.all([threads.mutate(), config.mutate(), detail.mutate()]);
  };
  const refreshConsent = async () => {
    await mutateCache(
      (key) =>
        Array.isArray(key) &&
        key[0] === org &&
        key[1] === actor &&
        (key[2] === base || key[2] === base + '/settings/publication'),
      undefined,
      { revalidate: true }
    );
  };
  function change(id: string, value?: Edit) {
    setEdits((prev) => {
      const next = { ...prev };
      if (value) next[id] = value;
      else delete next[id];
      return next;
    });
  }
  // A filter change must not remount the workspace and discard unsent replies.
  const locationKey = JSON.stringify([startScope, startThread]);
  const lastLocation = useRef(locationKey);
  useLayoutEffect(() => {
    if (locationKey === lastLocation.current) return;
    lastLocation.current = locationKey;
    resetList({ ...initial, scope: startScope });
    setLinked(startThread);
    setPublication(undefined);
  }, [locationKey, startScope, startThread]);

  function replaceScope(next: Scope) {
    const current = new URL(window.location.href);
    const path = inboxLocation(current, next);
    if (path === current.pathname + current.search + current.hash) return;
    lastLocation.current = JSON.stringify([
      readScope(new URLSearchParams(next)),
      '',
    ]);
    window.history.replaceState(null, '', path);
  }
  function apply(next: Filters) {
    replaceScope(next.scope);
    resetList(
      !queueAvailable(channels, next.scope.integrationId, next.queue)
        ? { ...next, queue: 'inbox' }
        : next
    );
  }
  function resetList(next: Filters) {
    setFilters(next);
    setSection(next.queue);
    setOffset(0);
    setSelected('');
    setLinked('');
    setPanel(null);
    setNotice(undefined);
    position.current = 0;
    scroll.current?.scrollTo(0, 0);
  }
  function navigate(next: Section) {
    setPanel(null);
    setLinked('');
    setPublication(undefined);
    setNotice(undefined);
    if (next === 'settings' || next === 'insights' || next === 'calibration')
      setSection(next);
    else apply({ ...filters, queue: next });
  }
  function switchView(next: View, id?: string) {
    const box = scroll.current;
    if (next === 'focus' && box) {
      position.current = box.scrollTop;
      const visible = Array.from(
        box.querySelectorAll<HTMLElement>('[data-thread]')
      ).filter(
        (el) =>
          el.getBoundingClientRect().bottom >
            box.getBoundingClientRect().top + 8 &&
          el.getBoundingClientRect().top < box.getBoundingClientRect().bottom
      );
      setSelected(
        id ??
          visible.find((el) => el.dataset.thread === selected)?.dataset
            .thread ??
          visible[0]?.dataset.thread ??
          active?.id ??
          ''
      );
    }
    if (next === 'overview') {
      replaceScope(filters.scope);
      setLinked('');
    }
    restore.current = true;
    setView(next);
    pref.set(next);
  }
  useLayoutEffect(() => {
    const box = scroll.current;
    if (!restore.current || !box || !threads.data) return;
    restore.current = false;
    box.scrollTop = focused ? 0 : position.current;
    if (!focused && selected) {
      const row = Array.from(
        box.querySelectorAll<HTMLElement>('[data-thread]')
      ).find((el) => el.dataset.thread === selected);
      if (
        row &&
        (row.getBoundingClientRect().bottom <=
          box.getBoundingClientRect().top ||
          row.getBoundingClientRect().top >= box.getBoundingClientRect().bottom)
      )
        row.scrollIntoView({ block: 'nearest' });
    }
  }, [focused, selected, threads.data]);
  function page(start: number) {
    setOffset(Math.max(0, start));
    setSelected(focused && start < offset ? ':last' : '');
    setLinked('');
    position.current = 0;
    scroll.current?.scrollTo(0, 0);
  }
  async function run(id: string, operation: () => Promise<string>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(id);
    setNotice(undefined);
    try {
      const key = await operation();
      if (key) setNotice({ key });
    } catch (error) {
      const key = error instanceof Error ? error.message : '';
      setNotice({
        key: [
          'changed',
          'failed',
          'busy',
          'uncertain',
          'not_sent',
          'no_draft',
        ].includes(key)
          ? key
          : 'error',
        error: true,
      });
    } finally {
      try {
        await refresh();
      } finally {
        setBusy('');
        lock.current = false;
      }
    }
  }
  function runAction(thread: Thread, action: ThreadAction, text: string) {
    const { id } = thread;
    const channel = channels.find(
      (ch) => ch.integrationId === thread.integrationId
    );
    if (action === 'idea' && dataRestricted(channel)) return;
    if (
      ['generate', 'approve', 'dismiss'].includes(action) &&
      !aiAllowed(channel)
    )
      return;
    if (action === 'escalate' && !telegramAllowed(channel)) return;
    const path = '/threads/' + encodeURIComponent(id);
    return run(id, async () => {
      let result = 'saved';
      if (action === 'send' || action === 'approve') {
        const last = attempts.current.get(id);
        const draftId = currentDraft(thread, channel)?.id;
        const token =
          last?.text === text && last.draftId === draftId
            ? last.token
            : crypto.randomUUID();
        attempts.current.set(id, { text, token, draftId });
        try {
          result = await submitReply(
            command,
            thread,
            text,
            action,
            token,
            channel
          );
        } catch (error) {
          if (action === 'send' && error instanceof TypeError)
            throw new Error('not_sent');
          throw error;
        }
        attempts.current.delete(id);
        change(id);
      } else if (action === 'idea') {
        await command('/ideas', { threadIds: [id] });
        result = 'created';
      } else if (action === 'dismiss') {
        await command(
          '/drafts/' +
            encodeURIComponent(currentDraft(thread, channel)!.id) +
            '/dismiss',
          {}
        );
        change(id);
      } else if (action === 'reconcile') {
        const receipt = await command<{ status: string }>(
          '/deliveries/' +
            encodeURIComponent(thread.deliveries[0].id) +
            '/reconcile',
          {}
        );
        if (receipt.status === 'RECONCILED_SENT') result = 'sent';
        else
          throw new Error(
            receipt.status === 'RECONCILED_ABSENT' ? 'failed' : 'uncertain'
          );
      } else if (action === 'generate') {
        const response = await command<{ draftCreated: boolean }>(
          path + '/draft',
          {}
        );
        if (!response?.draftCreated) throw new Error('no_draft');
      } else {
        await command(path + '/' + action, {});
        if (action === 'skip') change(id);
      }
      if (
        result === 'sent' ||
        action === 'skip' ||
        action === 'dismiss' ||
        action === 'restore'
      ) {
        if (linked) {
          setLinked('');
          setSection(returnTo.current);
        } else {
          const i = items.indexOf(thread);
          if (items.length === 1 && offset && filters.queue !== 'all')
            page(offset - pageSize);
          else setSelected(items[i + 1]?.id ?? items[i - 1]?.id ?? '');
          if (focused) scroll.current?.scrollTo(0, 0);
        }
      }
      return result;
    });
  }
  const showError = config.error || (linked ? detail.error : threads.error);
  const back = () => {
    setLinked('');
    setSection(filters.queue);
    setPublication(undefined);
  };
  const retry = (
    <Button variant="secondary" onClick={() => void refresh()}>
      {c('retry')}
    </Button>
  );
  const row = (thread: Thread) => (
    <ThreadRow
      key={thread.id}
      thread={thread}
      channel={channels.find((ch) => ch.integrationId === thread.integrationId)}
      canEdit={canEdit}
      canAdmin={canAdmin}
      focused={focused}
      busy={!!busy}
      edit={edits[thread.id]}
      change={(value) => change(thread.id, value)}
      open={() => switchView('focus', thread.id)}
      details={() => setPanel('details')}
      settings={() => {
        setPublication({
          trackedPostId: thread.trackedPostId!,
          integrationId: thread.integrationId,
        });
        setSection('settings');
      }}
      onAction={(action, text) => void runAction(thread, action, text)}
    />
  );
  return (
    <section className="cf-comments flex flex-col min-w-0 flex-1 text-cf-ink">
      <div className="flex items-center justify-between flex-wrap px-3 md:px-6 py-2 border-b border-cf-border gap-1">
        <Button
          variant="quiet"
          className="!px-2"
          onClick={() => setPanel('menu')}
        >
          {c(section)}
          <ChevronDownIcon aria-hidden />
        </Button>
        <div className="flex items-center flex-wrap gap-1">
          {automationAvailable &&
            config.data?.globalPaused &&
            section !== 'settings' && (
              <Button variant="quiet" onClick={() => navigate('settings')}>
                <WarningTriangleIcon aria-hidden />
                {c('paused')}
              </Button>
            )}
          {inbox && !linked ? (
            <>
              {total > 0 && (
                <span className="cf-label-sm text-cf-ink-muted hidden md:inline me-3">
                  {focused ? offset + index + 1 + ' / ' + total : total}
                </span>
              )}
              <Button
                iconOnly
                variant="quiet"
                aria-label={c('filter')}
                onClick={() => {
                  setPending(filters);
                  setPanel('filter');
                }}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M3 6h18M6 12h12m-9 6h6" />
                </svg>
              </Button>
              <Button
                variant="quiet"
                className="!px-2"
                disabled={!!busy}
                onClick={() => switchView(focused ? 'overview' : 'focus')}
              >
                {c(focused ? 'overview' : 'focus')}
              </Button>
            </>
          ) : (
            <Button
              variant="quiet"
              onClick={
                linked && inbox
                  ? () => {
                      setLinked('');
                      setSection(returnTo.current);
                    }
                  : back
              }
            >
              <ChevronLeftIcon aria-hidden />
              {t('back')}
            </Button>
          )}
        </div>
      </div>
      {scoped && inbox && !linked && (
        <div className="flex justify-center">
          <Button
            variant="quiet"
            onClick={() => apply(initial)}
            aria-label={c('all_scope')}
          >
            {scope.campaignId
              ? c('campaign')
              : scope.trackedPostId || scope.externalPostId
              ? c('publication')
              : channels.find((ch) => ch.integrationId === scope.integrationId)
                  ?.name ||
                filters.search ||
                c('filters')}
            <CloseIconSmall aria-hidden />
          </Button>
        </div>
      )}
      {notice && (
        <div
          role={notice.error ? 'alert' : 'status'}
          className={
            'flex gap-2 justify-center items-center flex-wrap cf-body-sm px-4 ' +
            (notice.error ? 'text-cf-danger' : 'text-cf-ink-muted')
          }
        >
          {notice.error && <WarningTriangleIcon aria-hidden />}
          {c(notice.key)}
          {notice.error && (
            <Button variant="quiet" onClick={() => void refresh()}>
              {t('refresh')}
            </Button>
          )}
          <Button
            variant="quiet"
            iconOnly
            aria-label={t('close')}
            onClick={() => setNotice(undefined)}
          >
            <CloseIconSmall aria-hidden />
          </Button>
        </div>
      )}
      <div
        ref={scroll}
        className={'cf-comment-body px-4 md:px-6 pb-8' + (inbox ? '' : ' pt-5')}
        key={section}
        aria-busy={!!busy}
      >
        {section === 'settings' ? (
          <CommentsSettings
            integrationId={publication?.integrationId ?? scope.integrationId}
            trackedPostId={publication?.trackedPostId ?? scope.trackedPostId}
            canAdmin={canAdmin}
            canEdit={canEdit}
            onChange={refresh}
            onConsentChange={refreshConsent}
          />
        ) : section === 'insights' || section === 'calibration' ? (
          config.error ? (
            <ErrorState title={c('error')} action={retry} />
          ) : !config.data ? (
            <SkeletonRows rows={3} label={t('loading')} />
          ) : restricted ? (
            <p className="cf-body-sm text-cf-ink-muted">
              {t('audience_comments_settings_data_restricted')}
            </p>
          ) : (
            <CommentsInsights
              section={section}
              integrationId={scope.integrationId}
              restrictionKey={restrictionKey}
              canEdit={canEdit}
              onThread={(id) => {
                returnTo.current = 'insights';
                setLinked(id);
                setSection(filters.queue);
              }}
            />
          )
        ) : showError ? (
          <ErrorState title={c('error')} action={retry} />
        ) : !config.data || (linked ? !detail.data : !threads.data) ? (
          <SkeletonRows rows={5} label={t('loading')} />
        ) : (
          <div className="cf-comment-list mx-auto">
            {!linked && (
              <InboxSyncWarning
                channels={channels}
                integrationId={scope.integrationId}
                onSettings={(channelId) => {
                  navigate('settings');
                  if (channelId) setPublication({ integrationId: channelId });
                }}
              />
            )}
            {!canEdit && (
              <p className="cf-body-sm text-cf-ink-muted py-3">
                {c('read_only')}
              </p>
            )}
            {!current ? (
              <EmptyState
                title={c('empty')}
                action={
                  scoped ? (
                    <Button variant="secondary" onClick={() => apply(initial)}>
                      {c('all_scope')}
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={() => navigate('settings')}
                    >
                      {c('settings')}
                    </Button>
                  )
                }
              />
            ) : focused ? (
              row(current)
            ) : (
              <div className="divide-y divide-cf-border">{items.map(row)}</div>
            )}
            {!linked &&
              (total > pageSize || offset > 0 || (focused && total > 1)) && (
                <div className="flex justify-between gap-2 py-4">
                  <Button
                    variant="quiet"
                    disabled={!!busy || (!offset && (!focused || index <= 0))}
                    onClick={() => {
                      if (focused && index > 0) {
                        setSelected(items[index - 1].id);
                        scroll.current?.scrollTo(0, 0);
                      } else page(offset - pageSize);
                    }}
                  >
                    <ChevronLeftIcon aria-hidden />
                    {c('previous')}
                  </Button>
                  <Button
                    variant="quiet"
                    disabled={
                      !!busy ||
                      offset + (focused ? index + 1 : items.length) >= total
                    }
                    onClick={() => {
                      if (focused && items[index + 1]) {
                        setSelected(items[index + 1].id);
                        scroll.current?.scrollTo(0, 0);
                      } else page(offset + pageSize);
                    }}
                  >
                    {c('next')}
                    <ChevronRightIcon aria-hidden />
                  </Button>
                </div>
              )}
          </div>
        )}
      </div>
      <Dialog
        open={panel === 'details'}
        onClose={() => setPanel(null)}
        title={c('details')}
      >
        <ThreadContext
          data={detail.data}
          error={detail.error}
          retry={() => void detail.mutate()}
        />
      </Dialog>
      <Dialog
        open={panel === 'menu'}
        onClose={() => setPanel(null)}
        title={c('title')}
      >
        <div className="flex flex-col gap-1">
          {(
            [
              'inbox',
              'review',
              'reviewed',
              'skipped',
              'insights',
              'calibration',
              'settings',
            ] as const
          )
            .filter((key) =>
              key === 'review'
                ? reviewAvailable
                : automationAvailable ||
                  !['insights', 'calibration'].includes(key)
            )
            .map((key) => (
              <Button
                key={key}
                variant="quiet"
                className="justify-start"
                onClick={() => navigate(key)}
              >
                {c(key)}
              </Button>
            ))}
          {canEdit && section === 'inbox' && !linked && (
            <Button
              variant="quiet"
              className="justify-start"
              disabled={!!busy}
              onClick={() => setPanel('archive')}
            >
              {c('archive')}
            </Button>
          )}
          {canAdmin && automationAvailable && !config.data?.globalPaused && (
            <Button
              variant="secondary"
              disabled={!!busy}
              onClick={() => {
                setPanel(null);
                void run('pause', async () => {
                  await command('/automation/pause', {});
                  return 'paused';
                });
              }}
            >
              {c('pause')}
            </Button>
          )}
        </div>
      </Dialog>
      {canEdit && panel === 'archive' && (
        <ArchiveThreads
          org={org}
          actor={actor}
          scope={scope}
          search={filters.search}
          channels={channels}
          edits={edits}
          busy={!!busy}
          onClose={() => setPanel(null)}
          onConfirm={(payload) => {
            setPanel(null);
            void run('archive', async () => {
              await command('/threads/archive', payload);
              page(0);
              return 'archived';
            });
          }}
        />
      )}
      <Dialog
        open={panel === 'filter'}
        onClose={() => setPanel(null)}
        title={c('filter')}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            apply(pending);
          }}
        >
          <Input
            standalone
            placeholder={c('search')}
            aria-label={c('search')}
            value={pending.search}
            onChange={(event) =>
              setPending({ ...pending, search: event.target.value })
            }
          />
          <Select
            standalone
            aria-label={t('status')}
            value={
              queueAvailable(
                channels,
                pending.scope.integrationId,
                pending.queue
              )
                ? pending.queue
                : 'inbox'
            }
            onChange={(event) =>
              setPending({ ...pending, queue: event.target.value as Queue })
            }
          >
            {queues
              .filter((key) =>
                queueAvailable(channels, pending.scope.integrationId, key)
              )
              .map((key) => (
                <option key={key} value={key}>
                  {c(key)}
                </option>
              ))}
          </Select>
          <Select
            standalone
            aria-label={c('channel')}
            value={pending.scope.integrationId ?? ''}
            onChange={(event) =>
              setPending({
                ...pending,
                scope: event.target.value
                  ? { integrationId: event.target.value }
                  : {},
              })
            }
          >
            <option value="">{c('channel')}</option>
            {channels.map((ch) => (
              <option key={ch.integrationId} value={ch.integrationId}>
                {ch.name} · {ch.capabilities.displayName}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            variant={pending.oldest ? 'secondary' : 'quiet'}
            aria-pressed={pending.oldest}
            onClick={() => setPending({ ...pending, oldest: !pending.oldest })}
          >
            {c('sort')}
          </Button>
          <div className="flex flex-wrap justify-between gap-2">
            <Button
              type="button"
              variant="quiet"
              onClick={() => apply(initial)}
            >
              {c('all_scope')}
            </Button>
            <Button type="submit">{t('apply')}</Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
