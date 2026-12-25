const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const model = loadTypeScriptModule(
  'apps/frontend/src/components/audience-comments/inbox.ts'
);
const base = {
  id: 'a',
  integrationId: 'channel',
  status: 'NEW',
  unanswered: true,
  drafts: [],
  deliveries: [],
};
const channel = {
  capabilities: {
    connected: true,
    readiness: 'supported',
    matrix: { supportsReply: true },
  },
};
const draft = {
  id: 'd',
  revision: 3,
  currentText: 'First',
  status: 'PROPOSED',
};
const thread = { ...base, drafts: [draft] };

describe('Audience inbox', () => {
  const syncChannel = (
    integrationId,
    status,
    lastErrorCode,
    readiness = 'supported'
  ) => ({
    integrationId,
    provider: 'youtube',
    intakeEnabled: true,
    capabilities: {
      readiness,
      matrix: { applicable: true, supportsRead: true },
    },
    syncHealth: { status, lastErrorCode },
  });
  test('only actual sync problems are summarized, with the selected channel scope', () => {
    const healthy = syncChannel('healthy', 'OK', null);
    const partial = syncChannel('partial', 'PARTIAL', 'post_unavailable');
    const expired = syncChannel('expired', 'OK', null, 'token_expired');
    const failed = syncChannel('failed', 'ERROR', 'temporary_failure');
    const privacy = syncChannel('privacy', 'ERROR', 'telegram_bot_privacy');
    const group = syncChannel(
      'group',
      'NOT_APPLICABLE',
      'telegram_not_channel'
    );
    const channels = [healthy, partial, expired, failed, privacy, group];
    expect(
      model.inboxSyncProblems(channels).map(({ problem }) => problem)
    ).toEqual(['token_expired', 'sync_failed', 'telegram_bot_privacy']);
    expect(model.inboxSyncProblems(channels, 'expired')).toEqual([
      { channel: expired, problem: 'token_expired' },
    ]);
    expect(model.inboxSyncProblems(channels, 'healthy')).toEqual([]);
    expect(
      model.syncProblem(syncChannel('stale', 'ERROR', 'token_expired'))
    ).toBe('token_expired');
    expect(
      model.syncProblem({
        ...expired,
        capabilities: {
          readiness: 'token_expired',
          matrix: { applicable: false, supportsRead: false },
        },
      })
    ).toBeUndefined();
    expect(model.reconnectRequired('token_expired')).toBe(true);
    expect(model.reconnectRequired('telegram_bot_privacy')).toBe(false);
  });
  test('skip metadata uses only recognized video identifiers and bot usernames in links', () => {
    expect(model.videoWatchUrl('dQw4w9WgXcQ')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    );
    expect(model.videoWatchUrl('watch?other')).toBeUndefined();
    expect(model.videoWatchUrl('https://youtube.com')).toBeUndefined();
    expect(model.telegramBotUsername('example_bot')).toBe('example_bot');
    expect(model.telegramBotUsername('bad/path')).toBeUndefined();
    expect(model.telegramBotUsername('@example_bot')).toBeUndefined();
  });
  test('turning a source off suppresses warnings until it is enabled again', () => {
    const channel = syncChannel('channel', 'ERROR', 'token_expired');
    const disabled = { ...channel, intakeEnabled: false };
    expect(model.sourceEnabled(disabled)).toBe(false);
    expect(model.inboxSyncProblems([disabled])).toEqual([]);
    expect(
      model.syncProblem({
        ...channel,
        syncHealth: { status: 'DISABLED', lastErrorCode: 'token_expired' },
      })
    ).toBeUndefined();
    const enabled = { ...disabled, intakeEnabled: true };
    expect(model.sourceEnabled(enabled)).toBe(true);
    expect(model.inboxSyncProblems([enabled])).toEqual([
      { channel: enabled, problem: 'token_expired' },
    ]);
  });
  test('overview default, preference is personal and tenant scoped, never stores replies', () => {
    const data = new Map();
    const storage = {
      getItem: (k) => data.get(k),
      setItem: (k, v) => data.set(k, v),
    };
    const mode = model.viewPreference('org', 'user', storage);
    expect(mode.get()).toBe('overview');
    mode.set('focus');
    expect(model.viewPreference('org', 'user', storage).get()).toBe('focus');
    expect(model.viewPreference('org', 'other', storage).get()).toBe(
      'overview'
    );
    expect(model.viewPreference('other', 'user', storage).get()).toBe(
      'overview'
    );
    expect([...data.values()]).toEqual(['focus']);
    expect(model.viewPreference('org', 'user', {}).get()).toBe('overview');
  });
  test('scopes, pagination, status and text use API fields, no forwarded URL parameters', () => {
    const params = new URLSearchParams(
      'campaignId=c%26d&externalPostId=p&integrationId=ch&organizationId=evil'
    );
    const scope = model.readScope(params);
    const query = model.listQuery(scope, 'review', 'a&b', 30, false);
    expect(Object.fromEntries(new URLSearchParams(query))).toMatchObject({
      campaignId: 'c&d',
      integrationId: 'ch',
      externalPostId: 'p',
      status: 'WAITING_APPROVAL',
      search: 'a&b',
      offset: '30',
    });
    expect(query).not.toContain('evil');
    expect(model.listQuery({}, 'inbox', '', 0, true)).toContain(
      'unanswered=true'
    );
  });
  test('clearing a deep link survives reload without leaking search text to the URL', () => {
    const url = new URL(
      'https://example.test/comments?integrationId=c&externalPostId=p&campaignId=a&trackedPostId=t&thread=m&lang=ru#top'
    );
    expect(model.inboxLocation(url, {})).toBe('/comments?lang=ru#top');
    expect(
      model.inboxLocation(url, {
        integrationId: 'new & one',
        search: 'private',
      })
    ).toBe('/comments?integrationId=new+%26+one&lang=ru#top');
    expect(url.searchParams.get('thread')).toBe('m');
  });
  test('requires an available channel and no outstanding delivery', () => {
    expect(model.replyState(base, channel)).toBe('reply');
    expect(model.replyState(base)).toBe('unavailable');
    expect(
      model.replyState(base, {
        capabilities: {
          ...channel.capabilities,
          matrix: { supportsReply: false },
        },
      })
    ).toBe('manual');
    for (const [status, state] of [
      ['ESCALATED', 'check'],
      ['EXTERNALLY_ANSWERED', 'external'],
      ['ANSWERED', 'answered'],
    ]) {
      expect(model.replyState({ ...base, status }, channel)).toBe(state);
    }
    for (const [status, state] of [
      ['UNCERTAIN', 'uncertain'],
      ['CLAIMED', 'busy'],
    ]) {
      expect(
        model.replyState({ ...thread, deliveries: [{ status }] }, channel)
      ).toBe(state);
    }
    expect(
      model.replyState({ ...base, deletedRemoteAt: 'today' }, channel)
    ).toBe('deleted');
    expect(model.originalUrl('javascript:alert(1)')).toBeUndefined();
    expect(model.originalUrl('https://example.com/a')).toBe(
      'https://example.com/a'
    );
  });
  test('manual reply and exact version approval use separate commands', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce({ delivery: { status: 'SENT' } });
    await model.submitReply(request, base, 'Hello', 'send', 'token');
    expect(request).toHaveBeenCalledWith('/threads/a/reply', {
      text: 'Hello',
      idempotencyKey: 'token',
      expectedCommentHash: undefined,
    });
    request
      .mockResolvedValueOnce({ ...draft, revision: 4, currentText: 'New' })
      .mockResolvedValueOnce({
        ...draft,
        revision: 4,
        status: 'APPROVED',
        approvedDigest: 'x',
        approvedText: 'New',
      })
      .mockResolvedValueOnce({ delivery: { status: 'SENT' } });
    await model.submitReply(request, thread, 'New', 'send', 'token');
    expect(request.mock.calls.slice(1)).toEqual([
      ['/drafts/d', { text: 'New', expectedRevision: 3 }, 'PATCH'],
      ['/drafts/d/approve', { expectedRevision: 4 }],
      ['/drafts/d/send', { expectedDigest: 'x' }],
    ]);
  });
  test('restricted YouTube uses a fresh manual reply even with a stale approved AI draft', async () => {
    const restricted = { ...channel, provider: 'youtube', dataRestricted: true };
    const old = {
      ...thread,
      status: 'WAITING_APPROVAL',
      isPotentialLead: true,
      escalationReason: 'old signal',
      drafts: [{ ...draft, status: 'APPROVED', scheduledSendAt: 'tomorrow' }],
    };
    expect(model.currentDraft(old, restricted)).toBeUndefined();
    expect(model.replyState(old, restricted)).toBe('reply');
    expect(
      model.replyState({ ...old, deliveries: [{ status: 'UNCERTAIN' }] }, restricted)
    ).toBe('uncertain');
    expect(model.restrictedScope([restricted])).toBe(true);
    const other = { ...restricted, provider: 'telegram' };
    expect(model.dataRestricted(other)).toBe(false);
    expect(model.telegramAllowed(other)).toBe(true);
    expect(model.restrictedScope([restricted, other])).toBe(false);
    const request = jest.fn().mockResolvedValue({ delivery: { status: 'SENT' } });
    await expect(model.submitReply(request, old, 'Approve old', 'approve', 'token', restricted))
      .rejects.toThrow('changed');
    await model.submitReply(request, old, 'Fresh text', 'send', 'token', restricted);
    expect(request.mock.calls).toEqual([
      ['/threads/a/reply', {
        text: 'Fresh text', idempotencyKey: 'token', expectedCommentHash: undefined,
      }],
    ]);
  });
  test('a current AI consent permits assisted drafts but excludes drafts predating the grant', () => {
    const channelWithConsent = {
      ...channel, provider: 'youtube', dataRestricted: true,
      aiAllowed: true, aiGrantedAt: '2026-01-02T00:00:00Z',
      telegramAllowed: true,
    };
    const old = { ...draft, createdAt: '2026-01-01T00:00:00Z' };
    const current = { ...draft, createdAt: '2026-01-03T00:00:00Z' };
    expect(model.aiAllowed(channelWithConsent)).toBe(true);
    expect(model.telegramAllowed(channelWithConsent)).toBe(false);
    expect(model.currentDraft({ ...thread, drafts: [old] }, channelWithConsent)).toBeUndefined();
    expect(model.currentDraft({ ...thread, drafts: [current] }, channelWithConsent)).toEqual(current);
    expect(model.queueAvailable([channelWithConsent], undefined, 'review')).toBe(true);
    expect(model.queueAvailable([channelWithConsent], undefined, 'leads')).toBe(false);
    expect(model.restrictedScope([channelWithConsent])).toBe(true);
    expect(model.currentDraft({ ...thread, drafts: [current] }, {
      ...channelWithConsent, aiAllowed: false,
    })).toBeUndefined();
  });
  test('approval alone never sends and a mismatched text cannot be delivered', async () => {
    const request = jest.fn().mockResolvedValue({
      status: 'APPROVED',
      approvedDigest: 'x',
      approvedText: 'First',
      revision: 3,
    });
    await model.submitReply(request, thread, 'First', 'approve', 'token');
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({
      status: 'APPROVED',
      approvedDigest: 'z',
      approvedText: 'other',
      revision: 3,
    });
    await expect(
      model.submitReply(request, thread, 'First', 'send', 'token')
    ).rejects.toThrow('changed');
    expect(request).toHaveBeenCalledTimes(2);
  });
  test.each(['UNCERTAIN', 'FAILED', 'CLAIMED', null])(
    'HTTP success alone is not delivery proof (%s)',
    async (status) => {
      await expect(
        model.submitReply(
          async () => ({ delivery: { status } }),
          base,
          'Hello',
          'send',
          'token'
        )
      ).rejects.toThrow();
    }
  );
});
