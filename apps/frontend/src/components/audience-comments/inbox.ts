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
  dataRestricted?: boolean;
  aiAllowed?: boolean;
  aiGrantedAt?: string | Date;
  telegramAllowed?: boolean;
  intakeEnabled: boolean;
  capabilities: ResolvedChannelCommentCapabilities;
  syncHealth: {
    status: string;
    lastSyncSucceededAt: string | null;
    lastSyncFailedAt: string | null;
    lastErrorCode: string | null;
    backoffUntil: string | null;
    backfillCompletedAt: string | null;
    botUsername?: string;
    historyPending?: boolean;
    skippedPosts?: {
      externalPostId: string;
      title?: string;
      reason: 'video_not_found' | 'comments_disabled' | 'private';
    }[];
  };
};

export function dataRestricted(channel?: Channel) {
  return (
    channel?.provider === 'youtube' &&
    (channel.dataRestricted === true ||
      channel.capabilities.dataRestricted === true)
  );
}

export function aiAllowed(channel?: Channel) {
  return (
    !dataRestricted(channel) ||
    (channel?.aiAllowed ?? channel?.capabilities.aiAllowed) === true
  );
}

export function telegramAllowed(channel?: Channel) {
  return (
    !dataRestricted(channel) ||
    (channel?.telegramAllowed ?? channel?.capabilities.telegramAllowed) === true
  );
}

export function restrictedScope(channels: Channel[], integrationId?: string) {
  const scoped = integrationId
    ? channels.filter((channel) => channel.integrationId === integrationId)
    : channels;
  return scoped.length > 0 && scoped.every(dataRestricted);
}

export function scopeAllowsAI(channels: Channel[], integrationId?: string) {
  const scoped = integrationId
    ? channels.filter((channel) => channel.integrationId === integrationId)
    : channels;
  return scoped.length === 0 || scoped.some(aiAllowed);
}

export function sourceEnabled(channel: Channel) {
  return (
    channel.intakeEnabled !== false && channel.syncHealth.status !== 'DISABLED'
  );
}

export type SyncProblem =
  | 'token_expired'
  | 'disconnected'
  | 'missing_permissions'
  | 'telegram_group_missing'
  | 'telegram_bot_missing'
  | 'telegram_bot_privacy'
  | 'telegram_unavailable'
  | 'telegram_not_channel'
  | 'telegram_ambiguous'
  | 'sync_failed';

export function syncProblem(channel: Channel): SyncProblem | undefined {
  const { capabilities: cap, syncHealth: health } = channel;
  if (
    !sourceEnabled(channel) ||
    !cap.matrix.applicable ||
    !cap.matrix.supportsRead ||
    cap.readiness === 'not_applicable_channel_type' ||
    health.status === 'NOT_APPLICABLE'
  )
    return;

  if (cap.readiness === 'token_expired') return 'token_expired';
  if (cap.readiness === 'disconnected') return 'disconnected';
  if (health.status !== 'ERROR') return;

  switch (health.lastErrorCode) {
    case 'token_expired':
    case 'disconnected':
    case 'missing_permissions':
    case 'telegram_group_missing':
    case 'telegram_bot_missing':
    case 'telegram_bot_privacy':
    case 'telegram_unavailable':
    case 'telegram_not_channel':
    case 'telegram_ambiguous':
      return health.lastErrorCode;
    default:
      return 'sync_failed';
  }
}

export function inboxSyncProblems(channels: Channel[], integrationId?: string) {
  return channels.flatMap((channel) => {
    if (integrationId && integrationId !== channel.integrationId) return [];
    const problem = syncProblem(channel);
    return problem ? [{ channel, problem }] : [];
  });
}

export function reconnectRequired(problem: SyncProblem) {
  return ['token_expired', 'disconnected', 'missing_permissions'].includes(
    problem
  );
}

export function videoWatchUrl(externalPostId: string) {
  return /^[\w-]{11}$/.test(externalPostId)
    ? 'https://www.youtube.com/watch?v=' + externalPostId
    : undefined;
}

export function telegramBotUsername(value?: string) {
  return value && /^[A-Za-z0-9_]{5,32}$/.test(value) ? value : undefined;
}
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

export function queueAvailable(
  channels: Channel[],
  integrationId: string | undefined,
  queue: Queue
) {
  if (queue === 'review') return scopeAllowsAI(channels, integrationId);
  if (queue === 'leads') return !restrictedScope(channels, integrationId);
  return true;
}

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

export function archiveQuery(
  scope: Scope,
  search: string,
  integrationId: string,
  date: string
) {
  if (!integrationId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const midnight = new Date(date + 'T00:00:00');
  if (midnight.getTime() > Date.now() || localDate(midnight) !== date)
    return null;
  const query = new URLSearchParams(
    listQuery({ ...scope, integrationId }, 'inbox', search, 0, true)
  );
  query.set('archiveBefore', midnight.toISOString());
  query.set('limit', '100');
  return query.toString();
}

export function localDate(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

export function archiveTargets(
  items: Thread[],
  edits: Record<string, unknown>,
  excluded: string[]
) {
  return items.flatMap(({ id, latestCommentAt, latestCommentHash }) =>
    latestCommentHash && !edits[id] && !excluded.includes(id)
      ? [{ id, latestCommentAt, latestCommentHash }]
      : []
  );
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

function eligibleDraft(thread: Thread, channel?: Channel) {
  const draft = thread.drafts[0];
  if (!dataRestricted(channel)) return draft;
  const grant = channel?.aiGrantedAt ?? channel?.capabilities.aiGrantedAt;
  if (
    aiAllowed(channel) &&
    grant &&
    draft?.createdAt &&
    new Date(draft.createdAt).getTime() >= new Date(grant).getTime()
  )
    return draft;
}

export function currentDraft(thread: Thread, channel?: Channel) {
  const draft = eligibleDraft(thread, channel);
  return draft && ['PROPOSED', 'EDITED', 'APPROVED'].includes(draft.status)
    ? draft
    : undefined;
}

export function replyState(thread: Thread, channel?: Channel) {
  if (thread.deletedRemoteAt) return 'deleted';
  if (thread.status === 'EXTERNALLY_ANSWERED') return 'external';
  if (thread.status === 'ANSWERED') return 'answered';
  const delivery = thread.deliveries[0];
  const restricted = dataRestricted(channel);
  const draft = eligibleDraft(thread, channel);
  if (delivery?.status === 'UNCERTAIN' || draft?.status === 'UNCERTAIN')
    return 'uncertain';
  if (delivery?.status === 'CLAIMED' || draft?.status === 'SENDING')
    return 'busy';
  if (thread.status === 'SKIPPED') return 'skipped';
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
    (!restricted &&
      (thread.status === 'ESCALATED' ||
        thread.escalationReason ||
        thread.isPotentialLead)) ||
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
  token: string,
  channel?: Channel
) {
  const text = value.trim();
  if (!text) throw new Error('changed');
  let draft = currentDraft(thread, channel);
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
