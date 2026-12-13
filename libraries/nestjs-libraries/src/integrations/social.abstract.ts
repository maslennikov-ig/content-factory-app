import { timer } from '@contentfactory/helpers/utils/timer';
import { Integration } from '@prisma/client';
import { ApplicationFailure } from '@temporalio/activity';
import { readOrFetch } from '@contentfactory/helpers/utils/read.or.fetch';
import { getSsrfSafeDispatcher } from '@contentfactory/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import sharp from 'sharp';
import {
  attachProviderDiagnosticMetaV110,
  sanitizeDiagnosticTokenV110,
} from './social/provider-error-diagnostic';

function extractSafeProviderErrorCode(
  json: string,
  status: number
): string | undefined {
  try {
    const parsed = JSON.parse(json) as {
      data?: { fail_reason?: unknown };
      error?: { code?: unknown };
    };
    const failReason = parsed?.data?.fail_reason;
    const errorCode = parsed?.error?.code;
    const candidate =
      typeof failReason === 'string' && failReason.trim()
        ? failReason
        : typeof errorCode === 'string' &&
          errorCode.trim() &&
          errorCode.trim().toLowerCase() !== 'ok'
        ? errorCode
        : undefined;
    const sanitized = sanitizeDiagnosticTokenV110(candidate, 80);
    if (sanitized) return sanitized;
  } catch {}
  return status > 0 ? sanitizeDiagnosticTokenV110(`http_${status}`, 80) : undefined;
}

export type ValidityMedia = {
  path: string;
  thumbnail?: string;
};

// Temporal serializes the whole ApplicationFailure (message + details) into the
// workflow history and ships it over gRPC, which has a hard frame limit (4MB by
// default). Provider error messages/bodies can be huge (full HTML error pages,
// base64 media echoed back, stack traces), so we cap every string that goes into
// the failure to keep the history small and avoid "GRPC Message too large".
const MAX_FAILURE_MESSAGE = 2_000;
const MAX_FAILURE_FIELD = 4_000;

export function truncateForTemporal(value: any, max: number): string {
  if (value === null || value === undefined) {
    return '';
  }

  const str = typeof value === 'string' ? value : safeStringify(value);
  if (str.length <= max) {
    return str;
  }

  return `${str.slice(0, max)}… [truncated ${str.length - max} chars]`;
}

export class RefreshToken extends ApplicationFailure {
  constructor(identifier: string, json: string, body: BodyInit, message = '') {
    super(
      truncateForTemporal(message, MAX_FAILURE_MESSAGE),
      'refresh_token',
      true,
      [
        {
          identifier,
          json: '[provider response omitted]',
          body: '[request body omitted]',
        },
      ]
    );
  }
}

export class BadBody extends ApplicationFailure {
  constructor(identifier: string, json: string, body: BodyInit, message = '') {
    super(truncateForTemporal(message, MAX_FAILURE_MESSAGE), 'bad_body', true, [
      {
        identifier,
        json: '[provider response omitted]',
        body: '[request body omitted]',
      },
    ]);
  }
}

export class NotEnoughScopes {
  constructor(
    public message = 'Not enough scopes, when choosing a provider, please add all the scopes',
    public returnURL?: string,
    public code?: string
  ) {}
}

function safeStringify(obj: any) {
  const seen = new WeakSet();

  return JSON.stringify(obj, (key, value) => {
    if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) {
        return '[Circular]';
      }
      seen.add(value);
    }
    return value;
  });
}

export abstract class SocialAbstract {
  abstract identifier: string;
  maxConcurrentJob = 1;

  public handleErrors(
    body: string,
    status: number
  ):
    | { type: 'refresh-token' | 'bad-body' | 'retry'; value: string }
    | undefined {
    return undefined;
  }

  /**
   * Server-side replacement for the old client-side `checkValidity`.
   * Validates the media attached to a post (and its comments) against the
   * provider rules. Returns `true` when valid, or an error message string.
   *
   * `posts` mirrors the client shape: the outer array is the main post followed
   * by each comment, the inner array is the media items for that entry.
   *
   * Note: video-duration validations that used to run in the browser are not
   * re-implemented here (no ffmpeg dependency). Image-dimension checks use sharp.
   */
  async checkValidity(
    posts: Array<ValidityMedia[]>,
    settings: any,
    additionalSettings: any[]
  ): Promise<string | true> {
    return true;
  }

  protected assetBoolean(value: boolean | string) {
    if (typeof value === 'string') {
      return value.toLowerCase() === 'true';
    }
    return value || false;
  }

  /** Reads the pixel dimensions of an image via sharp (works for http or local paths). */
  protected async getImageDimensions(
    path: string
  ): Promise<{ width: number; height: number }> {
    // Stored media paths are relative (e.g. "uploads/x.png"); resolve them to a
    // fetchable URL the same way posts.service.updateMedia does.
    const url =
      path?.indexOf('http') === -1
        ? `${process.env.FRONTEND_URL}/${path}`
        : path;
    const { width = 0, height = 0 } = await sharp(
      await readOrFetch(url)
    ).metadata();
    return { width, height };
  }

  public async mention(
    token: string,
    d: { query: string },
    id: string,
    integration: Integration
  ): Promise<
    | { id: string; label: string; image: string; doNotCache?: boolean }[]
    | { none: true }
  > {
    return { none: true };
  }

  async runInConcurrent<T>(
    func: (...args: any[]) => Promise<T>,
    ignoreConcurrency?: boolean
  ) {
    let globalErr = {};
    let value: any;
    try {
      value = await func();
    } catch (err) {
      const handle = this.handleErrors(safeStringify(err), 200);
      value = { err: true, value: 'Unknown Error', ...(handle || {}) };
      globalErr = err;
    }

    if (value && value?.err && value?.value) {
      if (value.type === 'refresh-token') {
        throw new RefreshToken(
          '',
          safeStringify({}),
          {} as any,
          value.value || ''
        );
      }
      throw new BadBody(
        '',
        safeStringify(globalErr),
        {} as any,
        value.value || ''
      );
    }

    return value;
  }

  async fetch(
    url: string,
    options: RequestInit = {},
    identifier = '',
    totalRetries = 0,
    ignoreConcurrency = false,
    message = ''
  ): Promise<Response> {
    const safeRead = ['GET', 'HEAD', 'OPTIONS'].includes((options.method || 'GET').toUpperCase());
    let request: Response;
    try {
      request = await fetch(url, {
        ...options,
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
        // @ts-ignore - undici-only option, not in the lib.dom RequestInit type
        dispatcher: (options as any).dispatcher ?? getSsrfSafeDispatcher(),
      });
    } catch (err) {
      const timeout = err instanceof Error && err.name === 'TimeoutError';
      throw attachProviderDiagnosticMetaV110(
        new BadBody(
          identifier,
          '{}',
          '{}',
          safeRead
            ? 'Не удалось получить ответ площадки. Повторите чтение позже.'
            : 'Результат запроса не подтверждён. Проверьте площадку перед повторной отправкой.'
        ),
        {
          code: 'upload_failed',
          providerErrorCode: timeout ? 'http_timeout' : 'network_error',
        }
      );
    }

    if (request.status === 200 || request.status === 201) {
      return request;
    }

    let json = '{}';
    try {
      if (request.body?.getReader) {
        const reader = request.body.getReader();
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        try {
          while (bytes < 64 * 1024) {
            const chunk = await reader.read();
            if (chunk.done) break;
            chunks.push(chunk.value.subarray(0, 64 * 1024 - bytes));
            bytes += chunk.value.byteLength;
          }
          json = Buffer.concat(chunks).toString('utf8');
        } finally { await reader.cancel().catch(() => {}); }
      } else {
        json = (await request.text()).slice(0, 64 * 1024);
      }
    } catch (err) {
      json = '{}';
    }

    if (totalRetries > 2) {
      // Include the platform's actual response body so the failure is
      // diagnosable, instead of an empty '{}'.
      const providerErrorCode = extractSafeProviderErrorCode(
        json,
        request.status
      );
      throw attachProviderDiagnosticMetaV110(
        new BadBody(identifier, json, options.body || '{}', message),
        providerErrorCode ? { providerErrorCode } : {}
      );
    }

    const handleError = this.handleErrors(json || '{}', request.status);
    const providerErrorCode = extractSafeProviderErrorCode(
      json,
      request.status
    );

    // A 5xx or transport failure after a write is not evidence of rejection.
    // Repeating inside the provider would bypass the durable publication claim.
    if (!safeRead && request.status >= 500) {
      throw attachProviderDiagnosticMetaV110(
        new BadBody(
          identifier,
          '{}',
          '{}',
          'Результат запроса не подтверждён. Проверьте площадку перед повторной отправкой.'
        ),
        {
          code: 'upload_failed',
          providerErrorCode: `http_${request.status}`,
        }
      );
    }

    if (
      (request.status === 429 && (safeRead || options.body === undefined || typeof options.body === 'string')) ||
      (safeRead && request.status >= 500 && !handleError) ||
      (safeRead && (json.includes('rate_limit_exceeded') || json.includes('Rate limit')))
    ) {
      await timer(5000);
      return this.fetch(
        url,
        options,
        identifier,
        totalRetries + 1,
        ignoreConcurrency,
        handleError?.value || 'Unknown Error'
      );
    }

    if (handleError?.type === 'retry' && safeRead) {
      await timer(5000);
      return this.fetch(
        url,
        options,
        identifier,
        totalRetries + 1,
        ignoreConcurrency,
        handleError?.value || 'Unknown Error'
      );
    }

    if (
      (request.status === 401 &&
        (handleError?.type === 'refresh-token' || !handleError)) ||
      handleError?.type === 'refresh-token'
    ) {
      throw attachProviderDiagnosticMetaV110(
        new RefreshToken(
          identifier,
          json,
          options.body!,
          handleError?.value
        ),
        providerErrorCode ? { providerErrorCode } : {}
      );
    }

    throw attachProviderDiagnosticMetaV110(
      new BadBody(
        identifier,
        json,
        options.body!,
        handleError?.value || 'Unknown Error'
      ),
      providerErrorCode ? { providerErrorCode } : {}
    );
  }

  checkScopes(required: string[], got: string | string[]) {
    if (Array.isArray(got)) {
      if (!required.every((scope) => got.includes(scope))) {
        throw new NotEnoughScopes();
      }

      return true;
    }

    const newGot = decodeURIComponent(got);

    const splitType = newGot.indexOf(',') > -1 ? ',' : ' ';
    const gotArray = newGot.split(splitType);
    if (!required.every((scope) => gotArray.includes(scope))) {
      throw new NotEnoughScopes();
    }

    return true;
  }
}
