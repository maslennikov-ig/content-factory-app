'use strict';

const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const { parseHttpStatusToError } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/audience-comments/providers/comment-provider.types.ts'
);

test.each([
  [404, 'videoNotFound'],
  [403, 'commentsDisabled'],
])('unavailable YouTube post (%i) does not block the rest of the channel', (status, reason) => {
  const body = JSON.stringify({ error: {
    message: 'private details'.repeat(60),
    errors: [{ reason }],
  } });
  const error = parseHttpStatusToError('youtube', status, body);
  expect(error.options).toMatchObject({
    providerErrorCode: 'POST_UNAVAILABLE', httpStatus: status, retryable: false,
  });
  expect(error.message).not.toContain('private details');
});

test.each([
  ['youtube', 403, 'quotaExceeded', 'rate_limited'],
  ['youtube', 403, 'forbidden', 'missing_permissions'],
  ['youtube', 404, 'commentNotFound', 'temporary_failure'],
  ['youtube', 401, 'videoNotFound', 'token_expired'],
  ['youtube', 503, 'videoNotFound', 'temporary_failure'],
  ['other', 404, 'videoNotFound', 'temporary_failure'],
])('other provider failures stay visible without raw upstream data (%s, %i, %s)', (provider, status, reason, code) => {
  const body = JSON.stringify({ error: { message: 'private details', errors: [{ reason }] } });
  const error = parseHttpStatusToError(provider, status, body);
  expect(error.code).toBe(code);
  expect(error.options.providerErrorCode).not.toBe('POST_UNAVAILABLE');
  expect(error.message).not.toContain('private details');
});
