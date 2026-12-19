import type {
  AudienceCommentDraft,
  AudienceCommentThread,
  AudienceCommentDelivery,
  AudienceCommentMessage,
} from '@prisma/client';
import type {
  ResolvedChannelCommentCapabilities,
  CommentThreadContextSnapshot,
} from '@contentfactory/nestjs-libraries/audience-comments/audience-comments.types';

export type View = 'overview' | 'focus';
export type Scope = Partial<
  Record<
    'integrationId' | 'externalPostId' | 'trackedPostId' | 'campaignId',
    string
  >
>;
export type Thread = AudienceCommentThread & {
  drafts: AudienceCommentDraft[];
  deliveries: AudienceCommentDelivery[];
};
export type Detail = {
  thread: Thread & { messages: AudienceCommentMessage[] };
  context: CommentThreadContextSnapshot;
};
export type Channel = {
  integrationId: string;
  name: string;
  provider: string;
  capabilities: ResolvedChannelCommentCapabilities;
};
export type Command = <T>(
  path: string,
  body: object,
  method?: 'PATCH' | 'POST'
) => Promise<T>;
export const pageSize = 30;
export const queues = [
  'inbox',
  'review',
  'reviewed',
  'leads',
  'unread',
  'failures',
  'skipped',
  'answered',
  'all',
] as const;
export type Queue = (typeof queues)[number];
export type Section = Queue | 'insights' | 'calibration' | 'settings';

export function viewPreference(
  org: string,
  actor: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'>
) {
  const key = 'cf:comments:view:' + JSON.stringify([org, actor]);
  return {
    get(): View {
      try {
        return (storage ?? window.localStorage).getItem(key) === 'focus'
          ? 'focus'
          : 'overview';
      } catch {
        return 'overview';
      }
    },
    set(mode: View) {
      try {
        (storage ?? window.localStorage).setItem(key, mode);
      } catch {
        /* The current session still works with storage disabled. */
      }
    },
  };
}

const scopeKeys = [
  'integrationId',
  'externalPostId',
  'trackedPostId',
  'campaignId',
] as const;

export function readScope(params: Pick<URLSearchParams, 'get'>): Scope {
  const scope: Scope = {};
  for (const key of scopeKeys) {
    const value = params.get(key);
    if (value) scope[key] = value;
  }
  return scope;
}

export function inboxLocation(current: URL, scope: Scope) {
  const next = new URL(current);
  next.searchParams.delete('thread');
  for (const key of scopeKeys) {
    const value = scope[key];
    if (value) next.searchParams.set(key, value);
    else next.searchParams.delete(key);
  }
  return next.pathname + next.search + next.hash;
}

export function listQuery(
  scope: Scope,
  queue: Queue,
  search: string,
  offset: number,
  oldest: boolean
) {
  const query = new URLSearchParams(scope);
  const filters: Record<Queue, Record<string, string>> = {
    inbox: { unanswered: 'true' },
    review: { status: 'WAITING_APPROVAL' },
    reviewed: { status: 'ESCALATED' },
    failures: { status: 'ERROR' },
    skipped: { status: 'SKIPPED' },
    answered: { unanswered: 'false' },
    leads: { isPotentialLead: 'true' },
    unread: { unread: 'true' },
    all: {},
  };
  Object.entries(filters[queue]).forEach(([key, value]) =>
    query.set(key, value)
  );
  if (search.trim()) query.set('search', search.trim());
  query.set('limit', String(pageSize));
  query.set('offset', String(offset));
  query.set('sort', oldest ? 'oldest' : 'newest');
  return query.toString();
}

export function originalUrl(value?: string | null) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url.href;
  } catch {
    /* Some native messages do not have a public permalink. */
  }
}

export function currentDraft(thread: Thread) {
  const draft = thread.drafts[0];
  return draft && ['PROPOSED', 'EDITED', 'APPROVED'].includes(draft.status)
    ? draft
    : undefined;
}

export function replyState(thread: Thread, channel?: Channel) {
  if (thread.deletedRemoteAt) return 'deleted';
  if (thread.status === 'EXTERNALLY_ANSWERED') return 'external';
  if (thread.status === 'ANSWERED') return 'answered';
  const delivery = thread.deliveries[0];
  const draft = thread.drafts[0];
  if (delivery?.status === 'UNCERTAIN' || draft?.status === 'UNCERTAIN')
    return 'uncertain';
  if (delivery?.status === 'CLAIMED' || draft?.status === 'SENDING')
    return 'busy';
  const cap = channel?.capabilities;
  if (!cap?.connected) return 'unavailable';
  if (
    !cap.matrix.supportsReply ||
    thread.externalThreadId?.startsWith('count-delta:')
  )
    return 'manual';
  if (!['supported', 'policy_restricted_auto_reply'].includes(cap.readiness))
    return 'unavailable';
  if (
    thread.status === 'ESCALATED' ||
    thread.escalationReason ||
    thread.isPotentialLead ||
    (Array.isArray(draft?.warningsJson) && draft.warningsJson.length)
  )
    return 'check';
  if (draft?.status === 'APPROVED' && draft.scheduledSendAt) return 'scheduled';
  if (thread.status === 'ERROR' || draft?.status === 'FAILED') return 'failed';
  if (draft?.status === 'INVALIDATED_STALE') return 'changed';
  return 'reply';
}

type Receipt = { delivery?: { status: string } };
export async function submitReply(
  request: Command,
  thread: Thread,
  value: string,
  intent: 'approve' | 'send',
  token: string
) {
  const text = value.trim();
  if (!text) throw new Error('changed');
  let draft = currentDraft(thread);
  let result: Receipt;
  if (!draft) {
    if (intent !== 'send') throw new Error('changed');
    result = await request<Receipt>(
      `/threads/${encodeURIComponent(thread.id)}/reply`,
      {
        text,
        idempotencyKey: token,
        expectedCommentHash: thread.latestCommentHash ?? undefined,
      }
    );
  } else {
    const path = '/drafts/' + encodeURIComponent(draft.id);
    if (text !== draft.currentText.trim()) {
      const revision = draft.revision;
      draft = await request<AudienceCommentDraft>(
        path,
        { text, expectedRevision: revision },
        'PATCH'
      );
      if (draft?.revision !== revision + 1 || draft.currentText !== text)
        throw new Error('changed');
    }
    const expectedRevision = draft.revision;
    if (draft.status !== 'APPROVED')
      draft = await request<AudienceCommentDraft>(path + '/approve', {
        expectedRevision,
      });
    if (
      draft?.status !== 'APPROVED' ||
      draft.revision !== expectedRevision ||
      draft.approvedText !== text ||
      !draft.approvedDigest
    )
      throw new Error('changed');
    if (intent === 'approve') return 'approved';
    result = await request<Receipt>(path + '/send', {
      expectedDigest: draft.approvedDigest,
    });
  }
  const status = result?.delivery?.status;
  if (status === 'SENT' || status === 'RECONCILED_SENT') return 'sent';
  throw new Error(
    status === 'FAILED' ? 'failed' : status === 'CLAIMED' ? 'busy' : 'uncertain'
  );
}
