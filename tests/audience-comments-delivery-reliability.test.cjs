'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const ROOT = 'libraries/nestjs-libraries/src/audience-comments';
const types = loadTypeScriptModule(`${ROOT}/providers/comment-provider.types.ts`);
const matrix = loadTypeScriptModule(`${ROOT}/providers/comment-provider.matrix.ts`);
const adapterImports = {
  '../comment-provider.types': types,
  '../comment-provider.matrix': matrix,
  '@contentfactory/nestjs-libraries/integrations/social/meta.constants': { META_GRAPH_API_VERSION: 'v25.0' },
};
const { YoutubeCommentAdapter } = loadTypeScriptModule(`${ROOT}/providers/adapters/youtube.comment.adapter.ts`, adapterImports);
const { InstagramCommentAdapter } = loadTypeScriptModule(`${ROOT}/providers/adapters/instagram.comment.adapter.ts`, adapterImports);
const { AudienceCommentsRepository } = loadTypeScriptModule(`${ROOT}/audience-comments.repository.ts`);

const fetchJson = (body) => async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify(body) });
const auth = { organizationId: 'org', integrationId: 'channel', internalId: 'owner', accessToken: 'test-token', platform: 'youtube' };
const post = { externalPostId: 'post' };

describe('thread reads carry the provider page boundary', () => {
  test.each([
    ['YouTube next page', new YoutubeCommentAdapter(fetchJson({ items: [], nextPageToken: 'next-page' })), 'next-page'],
    ['Instagram next page', new InstagramCommentAdapter('instagram', fetchJson({ data: [], paging: { next: 'https://example.test/next', cursors: { after: 'next-page' } } })), 'next-page'],
    ['Instagram next page without cursor', new InstagramCommentAdapter('instagram-standalone', fetchJson({ data: [], paging: { next: 'https://example.test/next' } })), null],
    ['YouTube malformed page', new YoutubeCommentAdapter(fetchJson({})), null],
    ['Instagram malformed page', new InstagramCommentAdapter('instagram', fetchJson({})), null],
  ])('%s never claims an empty partial response is complete', async (_label, adapter, nextCursor) => {
    expect(await adapter.listThread(auth, post, 'thread')).toMatchObject({ comments: [], hasMore: true, nextCursor });
  });

  test.each([
    ['YouTube', new YoutubeCommentAdapter(fetchJson({ items: [] }))],
    ['Instagram', new InstagramCommentAdapter('instagram', fetchJson({ data: [], paging: { cursors: { after: 'final-item' } } }))],
  ])('%s can confirm a genuinely complete empty thread page', async (_label, adapter) => {
    expect(await adapter.listThread(auth, post, 'thread')).toMatchObject({ comments: [], hasMore: false, nextCursor: null });
  });
});

describe('delivery claims retry serializable write conflicts', () => {
  const now = new Date('2030-01-01T10:00:00Z');
  const request = {
    organizationId: 'org', threadId: 'thread', draftId: 'draft', integrationId: 'channel', platform: 'youtube',
    actionType: 'REPLY', idempotencyKey: 'key', sentText: 'answer', sentDigest: 'digest', draftRevision: 3, initiatedVia: 'WEB_UI',
  };
  const thread = {
    id: 'thread', organizationId: 'org', unanswered: true, latestCommentAt: now, latestCommentHash: 'hash', deletedRemoteAt: null,
    messages: [{ direction: 'INBOUND_VIEWER', remoteState: 'VISIBLE', externalCommentId: 'comment', bodyHash: 'hash', publishedAt: now }],
    drafts: [{ id: 'draft', revision: 3, source: 'AI_ON_DEMAND', status: 'APPROVED', approvedDigest: 'digest', targetExternalCommentId: 'comment', targetCommentHash: 'hash' }],
    deliveries: [],
  };

  const conflict = () => Object.assign(new Error('Serializable write conflict'), { code: 'P2034' });

  test('a retry rereads the current conversation and refuses a competing pending claim', async () => {
    const lock = jest.fn();
    const create = jest.fn();
    const client = {
      integration: { findFirst: async () => ({ providerIdentifier: 'youtube' }), updateMany: async () => ({ count: 1 }) },
      audienceCommentThread: { findFirst: jest.fn(async () => ({ ...thread, deliveries: [{ id: 'other-claim', draftId: 'other-draft', status: 'CLAIMED' }] })) },
      audienceCommentDraft: { updateMany: lock },
      audienceCommentDelivery: { findUnique: jest.fn(async () => null), create },
    };
    const transaction = jest.fn()
      .mockRejectedValueOnce(conflict())
      .mockImplementationOnce((work) => work(client));
    const repo = new AudienceCommentsRepository({ $transaction: transaction });
    expect(await repo.claimDelivery(request)).toEqual({ outcome: 'pending' });
    expect(transaction).toHaveBeenCalledTimes(2);
    for (const [, options] of transaction.mock.calls) expect(options).toEqual({ isolationLevel: 'Serializable' });
    expect(lock).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  test('no second delivery is created for the same draft after a serializable retry', async () => {
    const prior = { id: 'delivery', draftId: 'draft', status: 'SENT' };
    const create = jest.fn();
    const client = { integration: { findFirst: async () => ({ providerIdentifier: 'youtube' }), updateMany: async () => ({ count: 1 }) }, audienceCommentDelivery: { findUnique: jest.fn(async () => prior), create } };
    const transaction = jest.fn()
      .mockRejectedValueOnce(conflict())
      .mockImplementationOnce((work) => work(client));
    const repo = new AudienceCommentsRepository({ $transaction: transaction });
    expect(await repo.claimDelivery(request)).toEqual({ outcome: 'duplicate', delivery: prior });
    expect(create).not.toHaveBeenCalled();
  });
});
