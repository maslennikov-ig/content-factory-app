'use client';
import { useState } from 'react';
import { Button } from '@contentfactory/react/form/button';
import { Textarea } from '@contentfactory/react/form/textarea';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { ChevronRightIcon, WarningTriangleIcon } from '../ui/icons';
import { Dialog } from '../ui/layers';
import { Disclosure } from '../ui/disclosure';
import { ErrorState, SkeletonRows } from '../ui/surface';
import {
  currentDraft,
  dataRestricted,
  aiAllowed,
  telegramAllowed,
  originalUrl,
  replyState,
  type Channel,
  type Detail,
  type Thread,
} from './inbox';

export type ThreadAction =
  | 'send'
  | 'approve'
  | 'generate'
  | 'dismiss'
  | 'skip'
  | 'restore'
  | 'escalate'
  | 'read'
  | 'idea'
  | 'reconcile';
export type Edit = {
  text: string;
  revision?: number;
  draftId?: string;
  hash: string | null;
};

export function ThreadRow({
  thread,
  channel,
  focused,
  canEdit,
  canAdmin,
  busy,
  edit: savedEdit,
  change,
  open,
  onAction,
  details,
  settings,
}: {
  thread: Thread;
  channel?: Channel;
  focused: boolean;
  canEdit: boolean;
  canAdmin: boolean;
  busy: boolean;
  edit?: Edit;
  change: (edit?: Edit) => void;
  open: () => void;
  onAction: (action: ThreadAction, text: string) => void;
  details: () => void;
  settings: () => void;
}) {
  const t = useT();
  const c = (key: string) => t('audience_comments_' + key);
  const [confirm, setConfirm] = useState(false);
  const [more, setMore] = useState(false);
  const restricted = dataRestricted(channel);
  const draft = currentDraft(thread, channel);
  const edit =
    restricted && savedEdit?.draftId && savedEdit.draftId !== draft?.id
      ? undefined
      : savedEdit;
  const text = edit?.text ?? draft?.currentText ?? '';
  const stale =
    !!edit &&
    (edit.draftId !== draft?.id ||
      edit.revision !== draft?.revision ||
      edit.hash !== thread.latestCommentHash);
  const state = replyState(thread, channel);
  const review = ['check', 'failed', 'changed'].includes(state);
  const canReply =
    canEdit &&
    (state === 'reply' ||
      (focused && review && (state !== 'check' || canAdmin)));
  const author =
    thread.externalAuthorName || thread.externalAuthorHandle || c('anonymous');
  const label = channel?.capabilities.displayName ?? thread.platform;
  const url =
    originalUrl(thread.externalThreadUrl) ??
    originalUrl(thread.externalPostUrl);
  const empty = !text.trim() || stale || text.length > 4000;
  const doAction = (action: ThreadAction) => {
    setMore(false);
    onAction(action, text);
  };
  const external =
    (state === 'unavailable' || state === 'manual' || state === 'uncertain') &&
    url;
  const byline = (
    <span
      className={
        focused
          ? 'flex flex-col gap-1'
          : 'flex flex-wrap items-baseline gap-x-3 gap-y-1'
      }
    >
      <strong className={focused ? 'cf-heading-md' : 'cf-label-md'}>
        {author}
      </strong>
      <span className="cf-label-sm text-cf-ink-muted">{label}</span>
    </span>
  );
  const message = (
    <span
      dir="auto"
      className={
        focused
          ? 'block cf-heading-md md:cf-heading-lg whitespace-pre-wrap text-balance'
          : 'block cf-body-lg whitespace-pre-wrap'
      }
    >
      {thread.latestCommentText || thread.postTitle || c('unavailable')}
    </span>
  );
  const input = (
    <Textarea
      standalone
      layout="content"
      rows={focused ? 3 : 1}
      value={text}
      dir="auto"
      readOnly={stale}
      aria-label={c(draft ? 'ai_draft' : 'manual') + ' · ' + author}
      placeholder={c('reply')}
      maxLength={4000}
      disabled={busy}
      className="cf-comment-input w-full min-w-0 resize-none"
      onChange={(event) =>
        change(
          event.target.value === (draft?.currentText ?? '')
            ? undefined
            : {
                text: event.target.value,
                hash: thread.latestCommentHash,
                draftId: draft?.id,
                revision: draft?.revision,
              }
        )
      }
    />
  );
  const send = (
    <Button
      variant={focused ? 'primary' : 'quiet'}
      className="cf-comment-send shrink-0"
      disabled={empty || busy}
      aria-label={c('send') + ' · ' + author}
      onClick={() => (review ? setConfirm(true) : doAction('send'))}
    >
      {c('send')}
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      >
        <path d="M21 3 14 21l-3-10-9-2 19-6ZM11 11 21 3" />
      </svg>
    </Button>
  );
  return (
    <article
      data-thread={thread.id}
      className={
        'min-w-0 [overflow-wrap:anywhere] ' +
        (focused
          ? 'cf-comment-reader flex flex-col gap-6 py-8 md:py-16'
          : 'py-5')
      }
    >
      {focused ? (
        <>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-3">
              <span
                aria-hidden
                className="cf-label-sm bg-cf-surface-subtle text-cf-ink-muted rounded-full p-3"
              >
                {author
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((word) => Array.from(word)[0])
                  .join('')}
              </span>
              {byline}
            </div>
            <Button variant="quiet" onClick={details}>
              {c('publication')}
              <ChevronRightIcon aria-hidden />
            </Button>
          </div>
          {message}
        </>
      ) : (
        <Button
          layout="content"
          variant="quiet"
          className="w-full !px-0 text-start"
          innerClassName="justify-between gap-3"
          onClick={open}
          aria-label={c('read_more') + ' · ' + author}
        >
          <span className="flex min-w-0 flex-col gap-1 text-start text-cf-ink">
            {byline}
            {message}
          </span>
          <ChevronRightIcon
            className="shrink-0 text-cf-ink-muted"
            aria-hidden
          />
        </Button>
      )}
      {state !== 'reply' && (
        <div
          className={
            'flex flex-wrap items-center gap-2 cf-body-sm mt-2 ' +
            (review || state === 'uncertain'
              ? 'text-cf-danger'
              : 'text-cf-ink-muted')
          }
        >
          {(review || state === 'uncertain') && (
            <WarningTriangleIcon aria-hidden />
          )}
          {state === 'skipped' && canEdit && thread.unanswered ? (
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => doAction('restore')}
            >
              {c('restore')}
            </Button>
          ) : (
            !(external && state === 'manual') &&
            c(
              state === 'manual'
                ? 'unavailable'
                : state === 'unavailable'
                ? 'view_only'
                : state === 'skipped'
                ? 'skip'
                : state
            )
          )}
          {external && (
            <a
              aria-label={c('open')}
              className="underline underline-offset-4"
              href={external}
              target="_blank"
              rel="noopener noreferrer"
            >
              {c(state === 'manual' ? 'unavailable' : 'open')}
            </a>
          )}
          {state === 'uncertain' &&
            canEdit &&
            thread.deliveries[0]?.status === 'UNCERTAIN' && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => doAction('reconcile')}
              >
                {c('reconcile')}
              </Button>
            )}
        </div>
      )}
      {focused && review && (!restricted || draft) && (
        <div className="cf-body-sm text-cf-ink-muted">
          {!restricted && (thread.escalationReason || thread.leadReason)}
          {Array.isArray(draft?.warningsJson) &&
            draft.warningsJson.map((warning, i) =>
              typeof warning === 'string' ? <p key={i}>{warning}</p> : null
            )}
        </div>
      )}
      {stale && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 cf-body-sm text-cf-danger"
        >
          {c('changed')}
          <Button variant="secondary" onClick={() => change()}>
            {c('discard')}
          </Button>
        </div>
      )}
      {canReply &&
        (focused ? (
          <div className="cf-comment-composer rounded-[8px] border border-cf-border-control bg-cf-surface p-4">
            <p className="cf-body-sm text-cf-ink-muted mb-2">
              {c(
                draft?.status === 'APPROVED' && !edit
                  ? 'approved'
                  : draft
                  ? 'ai_draft'
                  : 'manual'
              )}
            </p>
            {input}
            <div className="flex items-center justify-between flex-wrap gap-2 mt-4">
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => doAction('skip')}
              >
                {c('skip')}
              </Button>
              {send}
            </div>
          </div>
        ) : (
          <div className="cf-comment-quick flex flex-wrap md:flex-nowrap gap-x-2 items-start mt-2">
            <svg
              className="text-cf-ink-muted shrink-0 mt-3"
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            >
              <path d="m9 5-6 6 6 6M3 11h10q8 0 8 8" />
            </svg>
            {input}
            <div className="ms-auto">{send}</div>
          </div>
        ))}
      {focused && canEdit && (
        <div className="flex gap-1 flex-wrap items-center">
          {aiAllowed(channel) && canReply && !edit && !draft && (
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => doAction('generate')}
            >
              {c('generate')}
            </Button>
          )}
          {canReply &&
            draft &&
            !review &&
            (edit || draft.status !== 'APPROVED') && (
              <Button
                variant="secondary"
                disabled={busy || empty}
                onClick={() => doAction('approve')}
              >
                {t('approve')}
              </Button>
            )}
          {edit && !stale && (
            <Button variant="quiet" disabled={busy} onClick={() => change()}>
              {c('discard')}
            </Button>
          )}
          {draft && (canReply || state === 'scheduled') && (
            <Button
              variant="quiet"
              disabled={busy || stale}
              onClick={() => doAction('dismiss')}
            >
              {c('dismiss')}
            </Button>
          )}
          {((!restricted && !thread.deletedRemoteAt) ||
            (telegramAllowed(channel) && canReply && !review) ||
            state === 'manual' ||
            thread.unread ||
            (canAdmin && thread.trackedPostId)) && (
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => setMore(true)}
            >
              {t('more_actions')}
              <ChevronRightIcon aria-hidden />
            </Button>
          )}
        </div>
      )}
      {more && canEdit && (
        <Dialog open onClose={() => setMore(false)} title={t('more_actions')}>
          <div className="flex flex-col gap-1 items-start">
            {telegramAllowed(channel) && canReply && !review && (
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => doAction('escalate')}
              >
                {c('escalate')}
              </Button>
            )}
            {thread.unread && (
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => doAction('read')}
              >
                {c('read')}
              </Button>
            )}
            {state === 'manual' && (
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => doAction('skip')}
              >
                {c('skip')}
              </Button>
            )}
            {!restricted && !thread.deletedRemoteAt && (
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => doAction('idea')}
              >
                {c('idea')}
              </Button>
            )}
            {canAdmin && thread.trackedPostId && (
              <Button variant="quiet" disabled={busy} onClick={settings}>
                {c('post_settings')}
              </Button>
            )}
          </div>
        </Dialog>
      )}
      {confirm && review && (
        <Dialog
          open
          onClose={() => setConfirm(false)}
          title={c('proceed')}
          footer={
            <>
              <Button variant="quiet" onClick={() => setConfirm(false)}>
                {t('cancel')}
              </Button>
              <Button
                disabled={busy || empty || !canReply}
                onClick={() => {
                  setConfirm(false);
                  doAction('send');
                }}
              >
                {c('send')}
              </Button>
            </>
          }
        >
          <strong>
            {author} · {label}
          </strong>
          <p
            dir="auto"
            className="whitespace-pre-wrap mt-3 [overflow-wrap:anywhere]"
          >
            {text}
          </p>
        </Dialog>
      )}
    </article>
  );
}

export function ThreadContext({
  data,
  error,
  retry,
}: {
  data?: Detail;
  error: unknown;
  retry: () => void;
}) {
  const t = useT();
  if (error)
    return (
      <ErrorState
        title={t('audience_comments_error')}
        action={<Button onClick={retry}>{t('audience_comments_retry')}</Button>}
      />
    );
  if (!data) return <SkeletonRows rows={3} label={t('loading')} />;
  const post = data.context.publication;
  const url = originalUrl(post.url) ?? originalUrl(data.thread.externalPostUrl);
  return (
    <div className="space-y-4 [overflow-wrap:anywhere]">
      <strong>{post.title ?? data.thread.postTitle}</strong>
      <p dir="auto" className="whitespace-pre-wrap">
        {post.caption || data.thread.postCaptionExcerpt}
      </p>
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block underline underline-offset-4"
        >
          {t('audience_comments_open')}
        </a>
      )}
      {(post.transcript || post.script) && (
        <Disclosure summary={t('details')}>
          <p dir="auto" className="whitespace-pre-wrap mt-3">
            {post.transcript || post.script}
          </p>
        </Disclosure>
      )}
      {data.thread.messages.map((item) => (
        <div key={item.id} className="border-t border-cf-border pt-3">
          <strong className="cf-label-md">
            {item.authorName ||
              item.authorHandle ||
              (item.isChannelOwner
                ? t('audience_comments_manual')
                : t('audience_comments_anonymous'))}
          </strong>
          <p dir="auto" className="whitespace-pre-wrap">
            {item.remoteState === 'DELETED'
              ? t('audience_comments_deleted')
              : item.bodyText}
          </p>
        </div>
      ))}
    </div>
  );
}
