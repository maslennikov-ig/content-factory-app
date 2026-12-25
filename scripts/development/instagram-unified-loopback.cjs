'use strict';

const https = require('node:https');
const path = '/integrations/social/instagram-standalone';

// Only relay the OAuth response. Neither the dev server nor its auto-login
// session should be exposed through an externally reachable proxy.
function callbackLocation(req, host = 'localhost:4443') {
  if (
    req.method !== 'GET' ||
    req.headers.host !== host ||
    !req.url.startsWith(path + '?')
  )
    return null;
  const query = new URLSearchParams(req.url.slice(path.length + 1));
  const state = query.get('state');
  if (
    query.getAll('state').length !== 1 ||
    !/^igul_[\w-]{43}$/.test(state || '')
  )
    return null;
  const codes = query.getAll('code');
  const errors = query.getAll('error');
  if (codes.length + errors.length !== 1 || !(codes[0] || errors[0]))
    return null;
  const result = new URLSearchParams({ state });
  if (codes.length) result.set('code', codes[0]);
  else result.set('error', 'access_denied');
  return 'http://127.0.0.1:4457' + path + '?' + result;
}

function privateResponse(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; frame-ancestors 'none'"
  );
}

// A Quick Tunnel must target a dedicated loopback listener. Never proxy to
// the auto-login app. The backend still consumes the one-time verifier.
function createTunnelReceiver(host, isPending) {
  if (
    !/^[a-z0-9-]+\.trycloudflare\.com$/.test(host) ||
    typeof isPending !== 'function'
  ) {
    throw new Error('Expected the current tunnel host and a login check.');
  }
  return async (req, res) => {
    privateResponse(res);
    const location =
      req.headers['x-forwarded-proto'] === 'https' &&
      callbackLocation(req, host);
    if (location) {
      try {
        const state = new URL(location).searchParams.get('state');
        if (await isPending(state)) {
          res.writeHead(303, { Location: location });
          return res.end();
        }
      } catch {
        // Do not log grant data or disclose storage availability.
      }
    }
    res.writeHead(404);
    res.end();
  };
}

function listen({ cert, key }) {
  const server = https.createServer({ cert, key }, (req, res) => {
    privateResponse(res);
    const location = callbackLocation(req);
    if (location) res.writeHead(303, { Location: location });
    else if (
      req.headers.host === 'localhost:4443' &&
      req.url === '/health' &&
      req.method === 'GET'
    ) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('Content Factory Instagram callback ready');
    } else res.writeHead(400);
    res.end();
  });
  return server.listen(4443, '127.0.0.1');
}

module.exports = { callbackLocation, createTunnelReceiver, listen };
