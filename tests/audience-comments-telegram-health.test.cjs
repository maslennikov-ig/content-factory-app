'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const { TelegramCommentAdapter } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/audience-comments/providers/adapters/telegram.comment.adapter.ts'
);

describe('Telegram live discussion health', () => {
  const auth = { organizationId: 'org', integrationId: 'int', platform: 'telegram', internalId: 'publicchannel', accessToken: '-1001' };
  const channel = { id: -1001, type: 'channel', linked_chat_id: -1002 };
  let env;
  beforeEach(() => { env = jest.replaceProperty(process, 'env', { TELEGRAM_TOKEN: '12345:TEST' }); });
  afterEach(() => env.restore());

  function adapter({ chat = channel, me = { id: 12345, is_bot: true, username: 'test_bot', can_read_all_group_messages: false }, member = { status: 'administrator', user: { id: 12345 } }, memberError, memberHttpStatus } = {}) {
    const fetchImpl = jest.fn(async (url) => {
      const request = new URL(url);
      const method = request.pathname.split('/').pop();
      if (method === 'getChat') return Response.json({ ok: true, result: chat });
      if (method === 'getMe') return Response.json({ ok: true, result: me });
      if (method === 'getChatMember' && memberError) throw memberError;
      if (method === 'getChatMember' && memberHttpStatus) return Response.json({ ok: false, description: 'Bot cannot access the chat' }, { status: memberHttpStatus });
      if (method === 'getChatMember') return Response.json({ ok: true, result: member });
      throw new Error('Unexpected bot method');
    });
    return { subject: new TelegramCommentAdapter(fetchImpl), fetchImpl };
  }

  test('uses the channel ID from the token and checks the bot itself in the linked discussion', async () => {
    const { subject, fetchImpl } = adapter();
    expect(await subject.checkDiscussionAccess(auth)).toEqual({ status: 'OK', code: null, botUsername: 'test_bot' });
    const requests = fetchImpl.mock.calls.map(([url]) => new URL(url));
    expect(requests.find((url) => url.pathname.endsWith('/getChat')).searchParams.get('chat_id')).toBe('-1001');
    const membership = requests.find((url) => url.pathname.endsWith('/getChatMember'));
    expect(membership.searchParams.get('chat_id')).toBe('-1002');
    expect(membership.searchParams.get('user_id')).toBe('12345');
  });

  test.each([
    ['telegram_bot_missing', { status: 'left', user: { id: 12345 } }],
    ['telegram_bot_missing', { status: 'kicked', user: { id: 12345 } }],
    ['telegram_bot_missing', { status: 'restricted', is_member: false, user: { id: 12345 } }],
    ['telegram_bot_privacy', { status: 'member', user: { id: 12345 } }],
  ])('reports %s for the actual membership state', async (code, member) => {
    expect(await adapter({ member }).subject.checkDiscussionAccess(auth)).toMatchObject({ status: 'ERROR', code, botUsername: 'test_bot' });
  });

  test('a normal member receives comments when privacy mode is disabled', async () => {
    const { subject } = adapter({ me: { id: 12345, is_bot: true, username: 'test_bot', can_read_all_group_messages: true }, member: { status: 'member', user: { id: 12345 } } });
    expect(await subject.checkDiscussionAccess(auth)).toEqual({ status: 'OK', code: null, botUsername: 'test_bot' });
  });

  test.each([400, 403])('reports missing bot when Telegram denies the membership lookup (%s)', async (memberHttpStatus) => {
    expect(await adapter({ memberHttpStatus }).subject.checkDiscussionAccess(auth)).toMatchObject({ status: 'ERROR', code: 'telegram_bot_missing', botUsername: 'test_bot' });
  });

  test('does not expose malformed bot usernames or query Telegram without the poller token', async () => {
    const invalidName = { id: 12345, is_bot: true, username: 'https://example.test/12345:TEST' };
    expect(await adapter({ me: invalidName }).subject.checkDiscussionAccess(auth)).toEqual({ status: 'OK', code: null });
    delete process.env.TELEGRAM_TOKEN;
    const { subject, fetchImpl } = adapter();
    expect(await subject.checkDiscussionAccess(auth)).toMatchObject({ status: 'ERROR', code: 'telegram_unavailable' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('separates missing linked group, non-channel accounts and story connections', async () => {
    expect(await adapter({ chat: { id: -1001, type: 'channel' } }).subject.checkDiscussionAccess(auth)).toMatchObject({ status: 'ERROR', code: 'telegram_group_missing' });
    expect(await adapter({ chat: { id: -1001, type: 'supergroup' } }).subject.checkDiscussionAccess(auth)).toMatchObject({ status: 'NOT_APPLICABLE', code: 'telegram_not_channel' });
    const { subject, fetchImpl } = adapter();
    expect(await subject.checkDiscussionAccess({ ...auth, accessToken: 'business:story' })).toMatchObject({ status: 'NOT_APPLICABLE', code: 'telegram_not_channel' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('fails closed on conflicting stored IDs or API identity and keeps credentials out of errors', async () => {
    const { subject, fetchImpl } = adapter();
    expect(await subject.checkDiscussionAccess({ ...auth, internalId: '-1003' })).toMatchObject({ status: 'ERROR', code: 'telegram_ambiguous' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await adapter({ chat: { ...channel, id: -1003 } }).subject.checkDiscussionAccess(auth)).toMatchObject({ status: 'ERROR', code: 'telegram_ambiguous' });
    const failure = await adapter({ memberError: new Error('request https://api.telegram.org/bot12345:TEST/getChatMember') }).subject.checkDiscussionAccess(auth);
    expect(failure).toMatchObject({ status: 'ERROR', code: 'telegram_unavailable' });
    expect(JSON.stringify(failure)).not.toContain('12345:TEST');
  });
});
