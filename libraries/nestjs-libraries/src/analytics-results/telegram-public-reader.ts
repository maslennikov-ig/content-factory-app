import * as parse5 from 'parse5';

/**
 * Strict public Telegram `@username` check required by T1 (`honey-62s7hr`) & ADR-0009:
 * - Only public channels matching `^[a-zA-Z][a-zA-Z0-9_]{3,31}$` may be queried on `t.me`.
 * - Numeric chat IDs (`-100...`), `'undefined'`, `'null'`, or malformed strings are rejected
 *   so private channel identifiers never leave the server.
 */
const TELEGRAM_PUBLIC_USERNAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{3,31}$/;
const RESERVED_NON_USERNAMES = new Set(['undefined', 'null', 'joinchat', 'addstickers', 'share', 'iv']);

export const TELEGRAM_PUBLIC_FETCH_TIMEOUT_MS = 4_000;
export const TELEGRAM_PUBLIC_MAX_BYTES = 256 * 1024; // 256 KiB

export function normalizeTelegramPublicUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^@/, '');
  if (!trimmed || RESERVED_NON_USERNAMES.has(trimmed.toLowerCase())) {
    return null;
  }
  if (!TELEGRAM_PUBLIC_USERNAME_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export interface TelegramPublicPostEntry {
  externalPostId: string;
  externalUrl: string;
  publishedAt: Date | null;
  text: string | null;
  views: number | null;
  hasMedia: boolean;
}

export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: any[]): Promise<unknown>;
  del?(key: string): Promise<unknown>;
}

/**
 * Parses compact human counters rendered by Telegram (`"842"`, `"1.2K"`, `"14.5M"`, `"1 024"`).
 * Returns `null` when absent or unparseable — never `0` for unknown!
 */
export function parseTelegramCompactCounter(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\s+/g, '').trim();
  if (!cleaned) return null;
  const match = /^(\d+(?:[.,]\d+)?)([KkMmBb])?$/.exec(cleaned);
  if (!match) return null;
  const num = Number.parseFloat(match[1].replace(',', '.'));
  if (!Number.isFinite(num) || num < 0) return null;
  const suffix = (match[2] || '').toUpperCase();
  const multiplier =
    suffix === 'K'
      ? 1_000
      : suffix === 'M'
        ? 1_000_000
        : suffix === 'B'
          ? 1_000_000_000
          : 1;
  return Math.round(num * multiplier);
}

type Parse5Node = {
  nodeName?: string;
  tagName?: string;
  value?: string;
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: Parse5Node[];
};

function getAttr(node: Parse5Node, name: string): string | null {
  const found = node.attrs?.find((a) => a.name === name);
  return found ? found.value : null;
}

function hasClass(node: Parse5Node, className: string): boolean {
  const cls = getAttr(node, 'class');
  if (!cls) return false;
  return cls.split(/\s+/).includes(className);
}

function collectText(node: Parse5Node, parts: string[] = []): string {
  if (node.nodeName === '#text' && typeof node.value === 'string') {
    parts.push(node.value);
    return parts.join('');
  }
  if (node.tagName === 'br') {
    parts.push('\n');
    return parts.join('');
  }
  for (const child of node.childNodes ?? []) {
    collectText(child, parts);
  }
  return parts.join('');
}

function walkNodes(node: Parse5Node, visitor: (n: Parse5Node) => void): void {
  visitor(node);
  for (const child of node.childNodes ?? []) {
    walkNodes(child, visitor);
  }
}

/**
 * Parses `https://t.me/s/<username>` HTML using `parse5` and extracts only posts
 * belonging to `<expectedUsername>` (`data-post="<username>/<messageId>"`).
 */
export function parseTelegramChannelPreviewHtml(
  html: string,
  expectedUsername: string
): TelegramPublicPostEntry[] {
  const username = normalizeTelegramPublicUsername(expectedUsername);
  if (!username || !html) return [];
  const lowerExpected = username.toLowerCase();
  const doc = parse5.parse(html) as unknown as Parse5Node;
  const results = new Map<string, TelegramPublicPostEntry>();

  walkNodes(doc, (node) => {
    const dataPost = getAttr(node, 'data-post');
    if (!dataPost || !hasClass(node, 'tgme_widget_message')) return;
    const slashIdx = dataPost.indexOf('/');
    if (slashIdx <= 0) return;
    const postChannel = dataPost.slice(0, slashIdx).trim();
    const messageId = dataPost.slice(slashIdx + 1).trim();
    if (postChannel.toLowerCase() !== lowerExpected || !/^[1-9]\d*$/.test(messageId)) {
      return;
    }

    let text: string | null = null;
    let viewsRaw: string | null = null;
    let datetimeIso: string | null = null;
    let hasMedia = false;

    walkNodes(node, (sub) => {
      if (
        text === null &&
        hasClass(sub, 'tgme_widget_message_text') &&
        !hasClass(sub, 'js-message_reply_text')
      ) {
        const extracted = collectText(sub).replace(/\r\n/g, '\n').trim();
        if (extracted) text = extracted;
      }
      if (viewsRaw === null && hasClass(sub, 'tgme_widget_message_views')) {
        viewsRaw = collectText(sub).trim();
      }
      if (
        hasClass(sub, 'tgme_widget_message_photo_wrap') ||
        hasClass(sub, 'tgme_widget_message_video_wrap') ||
        hasClass(sub, 'tgme_widget_message_voice') ||
        hasClass(sub, 'tgme_widget_message_roundvideo_wrap')
      ) {
        hasMedia = true;
      }
      if (datetimeIso === null && sub.tagName === 'time') {
        const dt = getAttr(sub, 'datetime');
        if (dt) datetimeIso = dt;
      }
    });

    const parsedDate = datetimeIso ? new Date(datetimeIso) : null;
    const publishedAt =
      parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;

    results.set(messageId, {
      externalPostId: messageId,
      externalUrl: `https://t.me/${username}/${messageId}`,
      publishedAt,
      text,
      views: parseTelegramCompactCounter(viewsRaw),
      hasMedia,
    });
  });

  return [...results.values()].sort(
    (a, b) => Number(b.externalPostId) - Number(a.externalPostId)
  );
}

/**
 * Parses single-message embed `https://t.me/<username>/<messageId>?embed=1&mode=tme`.
 */
export function parseTelegramEmbedPostHtml(html: string): {
  views: number | null;
  text: string | null;
  publishedAt: Date | null;
} {
  if (!html) return { views: null, text: null, publishedAt: null };
  const doc = parse5.parse(html) as unknown as Parse5Node;
  let viewsRaw: string | null = null;
  let text: string | null = null;
  let datetimeIso: string | null = null;

  walkNodes(doc, (node) => {
    if (viewsRaw === null && hasClass(node, 'tgme_widget_message_views')) {
      viewsRaw = collectText(node).trim();
    }
    if (
      text === null &&
      hasClass(node, 'tgme_widget_message_text') &&
      !hasClass(node, 'js-message_reply_text')
    ) {
      const extracted = collectText(node).replace(/\r\n/g, '\n').trim();
      if (extracted) text = extracted;
    }
    if (datetimeIso === null && node.tagName === 'time') {
      const dt = getAttr(node, 'datetime');
      if (dt) datetimeIso = dt;
    }
  });

  const parsedDate = datetimeIso ? new Date(datetimeIso) : null;
  return {
    views: parseTelegramCompactCounter(viewsRaw),
    text,
    publishedAt:
      parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null,
  };
}

async function readBoundedTextResponse(
  response: Response,
  maxBytes: number
): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && Number(contentLength) > maxBytes) {
    throw new Error('TELEGRAM_PUBLIC_RESPONSE_TOO_LARGE');
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('TELEGRAM_PUBLIC_RESPONSE_TOO_LARGE');
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error('TELEGRAM_PUBLIC_RESPONSE_TOO_LARGE');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

function parseRetryAfterSeconds(headerValue: string | null): number {
  if (!headerValue) return 300;
  const numeric = Number(headerValue);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(3_600, Math.max(30, Math.ceil(numeric)));
  }
  const parsed = Date.parse(headerValue);
  if (Number.isFinite(parsed)) {
    const delta = Math.ceil((parsed - Date.now()) / 1_000);
    return Math.min(3_600, Math.max(30, delta));
  }
  return 300;
}

export interface TelegramPublicReaderOptions {
  redis?: RedisLike | null;
  requireRedis?: boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  minIntervalSeconds?: number;
}

export class TelegramPublicReader {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly minIntervalSeconds: number;

  constructor(private readonly options: TelegramPublicReaderOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = Math.min(
      TELEGRAM_PUBLIC_FETCH_TIMEOUT_MS,
      Math.max(250, options.timeoutMs ?? TELEGRAM_PUBLIC_FETCH_TIMEOUT_MS)
    );
    this.maxBytes = Math.min(
      TELEGRAM_PUBLIC_MAX_BYTES,
      Math.max(1_024, options.maxBytes ?? TELEGRAM_PUBLIC_MAX_BYTES)
    );
    this.minIntervalSeconds = Math.max(1, options.minIntervalSeconds ?? 5);
  }

  private backoffKey(username: string): string {
    return `cf:tg-public:backoff:${username.toLowerCase()}`;
  }

  private leaseKey(username: string, scope = 'preview'): string {
    return `cf:tg-public:lease:${scope}:${username.toLowerCase()}`;
  }

  private async acquireGate(username: string, scope = 'preview'): Promise<boolean> {
    const redis = this.options.redis;
    if (!redis) {
      return this.options.requireRedis ? false : true;
    }
    try {
      const blocked = await redis.get(this.backoffKey(username));
      if (blocked) return false;
      const acquired = await redis.set(
        this.leaseKey(username, scope),
        '1',
        'EX',
        this.minIntervalSeconds,
        'NX'
      );
      return acquired === 'OK' || acquired === ('1' as any) || acquired === (true as any);
    } catch {
      return false;
    }
  }

  private async recordBackoff(username: string, seconds: number): Promise<void> {
    const redis = this.options.redis;
    if (!redis) return;
    try {
      await redis.set(
        this.backoffKey(username),
        String(Date.now() + seconds * 1_000),
        'EX',
        seconds
      );
    } catch {
      // Fail-closed handled on read.
    }
  }

  private async fetchSafeHtml(
    username: string,
    url: string,
    leaseScope = 'preview'
  ): Promise<{ ok: true; html: string } | { ok: false; reason: string }> {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== 't.me') {
      return { ok: false, reason: 'invalid_host' };
    }
    const allowed = await this.acquireGate(username, leaseScope);
    if (!allowed) {
      return { ok: false, reason: 'rate_limited' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchFn(url, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        headers: {
          Accept: 'text/html',
          'Accept-Language': 'en',
        },
        signal: controller.signal,
      });

      if (response.status === 429) {
        await this.recordBackoff(
          username,
          parseRetryAfterSeconds(response.headers.get('retry-after'))
        );
        return { ok: false, reason: 'http_429' };
      }
      if (response.status >= 500) {
        await this.recordBackoff(username, 120);
        return { ok: false, reason: `http_${response.status}` };
      }
      if (response.status >= 300 && response.status < 400) {
        // t.me redirects unknown/private channels to homepage; never follow redirects or infer 0 views.
        return { ok: false, reason: 'redirected_or_private' };
      }
      if (!response.ok) {
        return { ok: false, reason: `http_${response.status}` };
      }

      const html = await readBoundedTextResponse(response, this.maxBytes);
      return { ok: true, html };
    } catch (err: any) {
      if (err?.message === 'TELEGRAM_PUBLIC_RESPONSE_TOO_LARGE') {
        return { ok: false, reason: 'response_too_large' };
      }
      if (err?.name === 'AbortError') {
        return { ok: false, reason: 'timeout' };
      }
      return { ok: false, reason: 'network_error' };
    } finally {
      clearTimeout(timer);
    }
  }

  async readRecentChannelPosts(
    rawUsername: unknown,
    limit = 40
  ): Promise<{
    isPublic: boolean;
    reason?: string;
    posts: TelegramPublicPostEntry[];
  }> {
    const username = normalizeTelegramPublicUsername(rawUsername);
    if (!username) {
      return { isPublic: false, reason: 'private_channel', posts: [] };
    }
    const fetched = await this.fetchSafeHtml(
      username,
      `https://t.me/s/${encodeURIComponent(username)}`
    );
    if (fetched.ok === false) {
      return {
        isPublic: true,
        reason: (fetched as { ok: false; reason: string }).reason,
        posts: [],
      };
    }
    const posts = parseTelegramChannelPreviewHtml(fetched.html, username).slice(
      0,
      Math.max(1, Math.min(50, limit))
    );
    return { isPublic: true, posts };
  }

  async readSinglePostViews(
    rawUsername: unknown,
    messageId: string
  ): Promise<{ isPublic: boolean; views: number | null; reason?: string }> {
    const username = normalizeTelegramPublicUsername(rawUsername);
    if (!username) {
      return { isPublic: false, views: null, reason: 'private_channel' };
    }
    if (!/^[1-9]\d*$/.test(String(messageId).trim())) {
      return { isPublic: true, views: null, reason: 'invalid_message_id' };
    }
    const fetched = await this.fetchSafeHtml(
      username,
      `https://t.me/${encodeURIComponent(username)}/${encodeURIComponent(messageId.trim())}?embed=1&mode=tme`,
      `embed:${messageId.trim()}`
    );
    if (fetched.ok === false) {
      return {
        isPublic: true,
        views: null,
        reason: (fetched as { ok: false; reason: string }).reason,
      };
    }
    const parsed = parseTelegramEmbedPostHtml(fetched.html);
    return { isPublic: true, views: parsed.views };
  }
}
