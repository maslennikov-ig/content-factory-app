const {
  callbackLocation,
  createTunnelReceiver,
} = require('../scripts/development/instagram-unified-loopback.cjs');
const state = 'igul_' + 's'.repeat(43);
const path = '/integrations/social/instagram-standalone';
const target = 'http://127.0.0.1:4457' + path;
const locate = (url, host = 'localhost:4443', method = 'GET') =>
  callbackLocation({ url, headers: { host }, method });
test('forwards only a valid Unified Login callback to the fixed local frontend', () => {
  expect(
    locate(path + '?code=x%2By&state=' + state + '&next=https://other.test')
  ).toBe(target + '?state=' + state + '&code=x%2By');
  expect(
    locate(
      path +
        '?state=' +
        state +
        '&error=access_denied&error_description=sensitive'
    )
  ).toBe(target + '?state=' + state + '&error=access_denied');
});
test('rejects alternate hosts, paths, methods, missing state and ambiguous responses', () => {
  const url = path + '?code=test&state=' + state;
  expect(locate(url, 'other.test')).toBeNull();
  expect(locate(url, undefined, 'POST')).toBeNull();
  for (const item of [
    '//other.test' + url,
    '/api' + url,
    '/?code=test',
    path + '?code=a',
    url + '&code=b',
    url + '&error=oops',
    url + '&state=y',
    path + '?state=' + state,
  ]) {
    expect(locate(item)).toBeNull();
  }
});

test('the isolated HTTP receiver forwards only pending grants for its pinned HTTPS host', async () => {
  const host = 'temporary-example.trycloudflare.com';
  const pending = jest.fn(async (value) => value === state);
  const receiver = createTunnelReceiver(host, pending);
  const check = async (url, name = host, proto = 'https') => {
    const res = { setHeader: jest.fn(), writeHead: jest.fn(), end: jest.fn() };
    await receiver(
      {
        method: 'GET',
        headers: { host: name, 'x-forwarded-proto': proto },
        url,
      },
      res
    );
    expect(res.end).toHaveBeenCalledTimes(1);
    return res.writeHead.mock.calls[0];
  };
  const ok = path + '?state=' + state + '&code=fake';
  for (const url of [
    '/',
    '/health',
    '/api/user/self',
    '/agents',
    path + '?code=x',
  ]) {
    expect(await check(url)).toEqual([404]);
  }
  expect(await check(ok, 'other.trycloudflare.com')).toEqual([404]);
  expect(await check(ok, host, 'http')).toEqual([404]);
  expect(pending).not.toHaveBeenCalled();
  expect(await check(ok.replace(state, 'igul_' + 't'.repeat(43)))).toEqual([
    404,
  ]);
  pending.mockRejectedValueOnce(new Error('offline'));
  expect(await check(ok)).toEqual([404]);
  expect(await check(ok)).toEqual([
    303,
    { Location: target + '?state=' + state + '&code=fake' },
  ]);
  expect(() => createTunnelReceiver('', pending)).toThrow();
  expect(() => createTunnelReceiver(host, null)).toThrow();
});
