import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import net from 'node:net';
import { AuthService } from '@contentfactory/helpers/auth/auth.service';
import { validateProductEventProperties } from '@contentfactory/nestjs-libraries/dtos/product-events/product-event.dto';
import { getSsrfSafeDispatcher } from '@contentfactory/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import {
  isBlockedIp,
  isSafePublicHttpsUrl,
} from '@contentfactory/nestjs-libraries/dtos/webhooks/webhook.url.validator';
import { TrackedLinksRepository } from './tracked-links.repository';

const BASE62 =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function generateShortCode(length = 9): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += BASE62[bytes[i] % BASE62.length];
  }
  return out;
}

function utcDayBucket(date = new Date()): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
}

function resolveBuiltinRedirectBaseUrl(): string {
  const backend = (
    process.env.NEXT_PUBLIC_BACKEND_URL ||
    process.env.BACKEND_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  if (backend) return backend;
  const frontend = (process.env.FRONTEND_URL || 'http://localhost:4200')
    .trim()
    .replace(/\/+$/, '');
  return `${frontend}/api`;
}

export function validateSafeRedirectTargetUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new BadRequestException({
      code: 'INVALID_TARGET_URL',
      message: 'Target URL must be a valid HTTP/HTTPS address.',
    });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BadRequestException({
      code: 'UNSUPPORTED_URL_PROTOCOL',
      message: 'Only http:// and https:// destination URLs are permitted.',
    });
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException({
      code: 'CREDENTIALS_IN_URL_FORBIDDEN',
      message: 'Target URL must not contain embedded credentials.',
    });
  }
  // Ensure query params carry no email-like PII values per ProductEvent privacy standard
  const queryMap: Record<string, string> = {};
  parsed.searchParams.forEach((value, key) => {
    queryMap[key] = value;
  });
  const piiCheck = validateProductEventProperties(queryMap);
  if (!piiCheck.valid) {
    const failureReason =
      'reason' in piiCheck ? piiCheck.reason : 'personal data detected';
    throw new BadRequestException({
      code: 'LINK_CONTAINS_PII',
      message: `Tracked link parameters rejected by PII guard: ${failureReason}`,
    });
  }
  return parsed;
}

export function splitTrailingUrlPunctuation(rawUrl: string): {
  cleanUrl: string;
  trailing: string;
} {
  let clean = rawUrl;
  let trailing = '';
  while (clean.length > 0) {
    const last = clean[clean.length - 1];
    if (/[.,;:!?]/.test(last)) {
      trailing = last + trailing;
      clean = clean.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (clean.match(/\(/g) ?? []).length;
      const closes = (clean.match(/\)/g) ?? []).length;
      if (closes > opens) {
        trailing = ')' + trailing;
        clean = clean.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return { cleanUrl: clean, trailing };
}

export function extractUrlsFromRichOrPlainTexts(
  texts: readonly (string | null | undefined)[]
): string[] {
  const found = new Set<string>();
  const attrRegex = /\b(?:href|url)\s*=\s*["'](https?:\/\/[^"'\s<>]+)["']/gi;
  const plainRegex = /https?:\/\/[^\s"'<>]+/gi;

  for (const raw of texts) {
    if (typeof raw !== 'string' || !raw) continue;
    const decoded = raw
      .replace(/&amp;/gi, '&')
      .replace(/&quest;/gi, '?')
      .replace(/&num;/gi, '#');
    let match: RegExpExecArray | null;
    attrRegex.lastIndex = 0;
    while ((match = attrRegex.exec(decoded)) !== null) {
      const { cleanUrl } = splitTrailingUrlPunctuation(match[1]);
      if (cleanUrl) found.add(cleanUrl);
    }
    const stripped = decoded.replace(/<[^>]+>/g, ' ');
    const plainMatches = stripped.match(plainRegex) ?? [];
    for (const candidate of plainMatches) {
      const { cleanUrl } = splitTrailingUrlPunctuation(candidate);
      if (cleanUrl) found.add(cleanUrl);
    }
  }
  return [...found];
}

async function validateSafeKuttEndpoint(
  rawEndpoint: string,
  options?: { skipDnsLookup?: boolean }
): Promise<string> {
  const parsed = validateSafeRedirectTargetUrl(rawEndpoint);
  if (process.env.DISABLE_SSRF_PROTECTION !== 'true') {
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const unsafeStatic =
      parsed.protocol !== 'https:' ||
      !hostname ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.internal') ||
      (net.isIP(hostname) !== 0 && isBlockedIp(hostname));
    if (unsafeStatic) {
      throw new BadRequestException({
        code: 'UNSAFE_KUTT_ENDPOINT',
        message:
          'Custom Kutt endpoint must be a public HTTPS URL and must not resolve to localhost, private, or link-local addresses.',
      });
    }
    if (!options?.skipDnsLookup) {
      const safePublic = await isSafePublicHttpsUrl(parsed.toString());
      if (!safePublic) {
        throw new BadRequestException({
          code: 'UNSAFE_KUTT_ENDPOINT',
          message:
            'Custom Kutt endpoint must be a public HTTPS URL and must not resolve to localhost, private, or link-local addresses.',
        });
      }
    }
  }
  return parsed.toString().replace(/\/+$/, '');
}

export interface CreateTrackedLinkInput {
  targetUrl: string;
  integrationId?: string | null;
  postId?: string | null;
  trackedPostId?: string | null;
  releaseGroupId?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
}

export interface WorkspaceKuttConfigInput {
  provider: 'BUILTIN' | 'KUTT';
  kuttEndpoint?: string | null;
  kuttDomain?: string | null;
  kuttApiKey?: string | null;
  clearApiKey?: boolean;
}

@Injectable()
export class TrackedLinksService {
  private customFetch?: typeof fetch;

  constructor(private readonly repo: TrackedLinksRepository) {}

  setFetchForTest(fn: typeof fetch): void {
    this.customFetch = fn;
  }

  private get fetchFn(): typeof fetch {
    return this.customFetch ?? fetch;
  }

  get builtinBaseUrl(): string {
    return resolveBuiltinRedirectBaseUrl();
  }

  async getWorkspaceLinkSettings(organizationId: string): Promise<{
    provider: 'BUILTIN' | 'KUTT';
    kuttEndpoint: string | null;
    kuttDomain: string | null;
    hasKuttApiKey: boolean;
    builtinBaseUrl: string;
  }> {
    const row = await this.repo.findWorkspaceSettings(organizationId);
    if (row) {
      const hasWorkspaceKey = Boolean(row.encryptedKuttApiKey);
      // Never pair instance process.env.KUTT_API_KEY with a custom workspace kuttEndpoint or kuttDomain.
      const hasEnvFallback =
        row.provider === 'KUTT' &&
        !row.kuttEndpoint &&
        !row.kuttDomain &&
        Boolean(process.env.KUTT_API_KEY);
      return {
        provider:
          row.provider === 'KUTT' && (hasWorkspaceKey || hasEnvFallback)
            ? 'KUTT'
            : 'BUILTIN',
        kuttEndpoint: row.kuttEndpoint ?? null,
        kuttDomain: row.kuttDomain ?? null,
        hasKuttApiKey: hasWorkspaceKey || hasEnvFallback,
        builtinBaseUrl: this.builtinBaseUrl,
      };
    }
    const envHasKutt = Boolean(process.env.KUTT_API_KEY);
    return {
      provider: envHasKutt ? 'KUTT' : 'BUILTIN',
      kuttEndpoint: null,
      kuttDomain: null,
      hasKuttApiKey: envHasKutt,
      builtinBaseUrl: this.builtinBaseUrl,
    };
  }

  async updateWorkspaceLinkSettings(
    organizationId: string,
    input: WorkspaceKuttConfigInput
  ) {
    const existing = await this.repo.findWorkspaceSettings(organizationId);

    let kuttEndpoint =
      input.kuttEndpoint !== undefined
        ? input.kuttEndpoint?.trim() || null
        : existing?.kuttEndpoint ?? null;
    if (kuttEndpoint) {
      kuttEndpoint = await validateSafeKuttEndpoint(kuttEndpoint, {
        skipDnsLookup: Boolean(this.customFetch),
      });
    }

    const kuttDomain =
      input.kuttDomain !== undefined
        ? input.kuttDomain
            ?.trim()
            .replace(/^https?:\/\//i, '')
            .replace(/\/+$/, '') || null
        : existing?.kuttDomain ?? null;

    let encryptedKuttApiKey = existing?.encryptedKuttApiKey ?? null;
    if (input.clearApiKey) {
      encryptedKuttApiKey = null;
    } else if (typeof input.kuttApiKey === 'string' && input.kuttApiKey.trim()) {
      encryptedKuttApiKey = AuthService.fixedEncryption(input.kuttApiKey.trim());
    }

    if (
      input.provider === 'KUTT' &&
      (kuttEndpoint || kuttDomain) &&
      !encryptedKuttApiKey
    ) {
      throw new BadRequestException({
        code: 'KUTT_API_KEY_REQUIRED',
        message:
          'A workspace Kutt API key is required when configuring a custom Kutt endpoint or domain.',
      });
    }

    const canUseKutt =
      Boolean(encryptedKuttApiKey) ||
      (!input.clearApiKey &&
        !kuttEndpoint &&
        !kuttDomain &&
        Boolean(process.env.KUTT_API_KEY));
    const provider: 'BUILTIN' | 'KUTT' =
      input.provider === 'KUTT' && canUseKutt ? 'KUTT' : 'BUILTIN';

    await this.repo.upsertWorkspaceSettings(organizationId, {
      provider,
      kuttEndpoint,
      kuttDomain,
      encryptedKuttApiKey,
    });

    return this.getWorkspaceLinkSettings(organizationId);
  }

  private async resolveKuttCredentials(organizationId: string): Promise<{
    endpoint: string;
    domain: string | null;
    apiKey: string;
  } | null> {
    const ws = await this.repo.findWorkspaceSettings(organizationId);

    // An explicit workspace setting of BUILTIN overrides any instance-wide KUTT_API_KEY default.
    if (ws) {
      if (ws.provider !== 'KUTT') {
        return null;
      }
      if (ws.encryptedKuttApiKey) {
        const apiKey = AuthService.fixedDecryption(ws.encryptedKuttApiKey);
        if (apiKey) {
          if (ws.kuttEndpoint) {
            await validateSafeKuttEndpoint(ws.kuttEndpoint, {
              skipDnsLookup: Boolean(this.customFetch),
            });
          }
          return {
            endpoint: (
              ws.kuttEndpoint ||
              process.env.KUTT_API_ENDPOINT ||
              'https://kutt.it/api/v2'
            ).replace(/\/+$/, ''),
            domain: ws.kuttDomain || process.env.KUTT_SHORT_LINK_DOMAIN || null,
            apiKey,
          };
        }
      }
      // Security fence: NEVER send instance process.env.KUTT_API_KEY to a tenant-configured custom endpoint or domain.
      if (!ws.kuttEndpoint && !ws.kuttDomain && process.env.KUTT_API_KEY) {
        return {
          endpoint: (
            process.env.KUTT_API_ENDPOINT || 'https://kutt.it/api/v2'
          ).replace(/\/+$/, ''),
          domain: process.env.KUTT_SHORT_LINK_DOMAIN || 'kutt.it',
          apiKey: process.env.KUTT_API_KEY,
        };
      }
      return null;
    }

    if (process.env.KUTT_API_KEY) {
      return {
        endpoint: (
          process.env.KUTT_API_ENDPOINT || 'https://kutt.it/api/v2'
        ).replace(/\/+$/, ''),
        domain: process.env.KUTT_SHORT_LINK_DOMAIN || 'kutt.it',
        apiKey: process.env.KUTT_API_KEY,
      };
    }

    return null;
  }

  /**
   * Creates a strictly tenant-isolated short/UTM link for `organizationId`.
   * Verifies every referenced `integrationId`, `postId`, `trackedPostId`, `releaseGroupId` belongs to `organizationId`.
   */
  async createTrackedLink(
    organizationId: string,
    input: CreateTrackedLinkInput
  ) {
    if (!organizationId) {
      throw new BadRequestException({
        code: 'ORGANIZATION_REQUIRED',
        message: 'Organization context is required.',
      });
    }
    const url = validateSafeRedirectTargetUrl(input.targetUrl);

    if (input.utmSource?.trim()) {
      url.searchParams.set('utm_source', input.utmSource.trim());
    }
    if (input.utmMedium?.trim()) {
      url.searchParams.set('utm_medium', input.utmMedium.trim());
    }
    if (input.utmCampaign?.trim()) {
      url.searchParams.set('utm_campaign', input.utmCampaign.trim());
    }
    if (input.utmContent?.trim()) {
      url.searchParams.set('utm_content', input.utmContent.trim());
    }

    // Re-verify PII absence after adding UTM fields
    const finalUrl = validateSafeRedirectTargetUrl(url.toString()).toString();

    if (input.integrationId) {
      const ok = await this.repo.hasOwnedIntegration(
        organizationId,
        input.integrationId
      );
      if (!ok) throw new NotFoundException({ code: 'CHANNEL_NOT_FOUND' });
    }
    if (input.postId) {
      const ok = await this.repo.hasOwnedPost(organizationId, input.postId);
      if (!ok) throw new NotFoundException({ code: 'POST_NOT_FOUND' });
    }

    let resolvedTrackedPostId = input.trackedPostId ?? null;
    let resolvedReleaseGroupId = input.releaseGroupId ?? null;

    if (resolvedTrackedPostId) {
      const tp = await this.repo.findOwnedTrackedPost(
        organizationId,
        resolvedTrackedPostId
      );
      if (!tp) throw new NotFoundException({ code: 'TRACKED_POST_NOT_FOUND' });
      if (!resolvedReleaseGroupId && tp.releaseGroupId) {
        resolvedReleaseGroupId = tp.releaseGroupId;
      }
    } else if (input.postId) {
      const tp = await this.repo.findTrackedPostByNativePostId(
        organizationId,
        input.postId
      );
      if (tp) {
        resolvedTrackedPostId = tp.id;
        if (!resolvedReleaseGroupId && tp.releaseGroupId) {
          resolvedReleaseGroupId = tp.releaseGroupId;
        }
      }
    }

    if (resolvedReleaseGroupId) {
      const ok = await this.repo.hasOwnedReleaseGroup(
        organizationId,
        resolvedReleaseGroupId
      );
      if (!ok) throw new NotFoundException({ code: 'RELEASE_NOT_FOUND' });
    }

    const code = generateShortCode(9);
    const kuttCreds = await this.resolveKuttCredentials(organizationId);

    let provider = 'BUILTIN';
    let shortUrl = `${this.builtinBaseUrl}/r/${code}`;
    let externalLinkId: string | null = null;

    if (kuttCreds) {
      const dispatcher = this.customFetch ? undefined : getSsrfSafeDispatcher();
      const response = await this.fetchFn(`${kuttCreds.endpoint}/links`, {
        method: 'POST',
        headers: {
          'X-API-Key': kuttCreds.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          target: finalUrl,
          ...(kuttCreds.domain ? { domain: kuttCreds.domain } : {}),
          reuse: false,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
        ...(dispatcher ? ({ dispatcher } as any) : {}),
      });
      if (!response.ok) {
        throw new BadRequestException({
          code: 'KUTT_SHORTEN_FAILED',
          message: 'Kutt short-link provider rejected the request.',
        });
      }
      const data: any = await response.json();
      if (typeof data?.link === 'string' && data.link.trim()) {
        provider = 'KUTT';
        shortUrl = data.link.trim();
        externalLinkId = typeof data?.id === 'string' ? data.id : null;
      }
    }

    return this.repo.createTrackedLink({
      organizationId,
      code,
      targetUrl: finalUrl,
      shortUrl,
      provider,
      externalLinkId,
      integrationId: input.integrationId ?? null,
      postId: input.postId ?? null,
      trackedPostId: resolvedTrackedPostId,
      releaseGroupId: resolvedReleaseGroupId,
      utmSource: input.utmSource?.trim() || null,
      utmMedium: input.utmMedium?.trim() || null,
      utmCampaign: input.utmCampaign?.trim() || null,
      utmContent: input.utmContent?.trim() || null,
    });
  }

  /**
   * Attaches workspace-owned tracked short links appearing in a saved post's body
   * to `postId` and `integrationId` (plus `trackedPostId` and `releaseGroupId` when indexed).
   */
  async bindShortUrlsInTextsToPost(
    organizationId: string,
    params: {
      postId: string;
      integrationId: string;
      texts: readonly (string | null | undefined)[];
    }
  ): Promise<number> {
    if (!organizationId || !params.postId || !params.integrationId) return 0;
    const found = extractUrlsFromRichOrPlainTexts(params.texts);
    if (!found.length) return 0;
    return this.repo.bindShortUrlsToPost(organizationId, {
      shortUrls: found,
      postId: params.postId,
      integrationId: params.integrationId,
    });
  }

  /**
   * First-party public redirect handler (`GET /r/:code`).
   * Records ONLY an aggregated integer click increment and UTC day bucket —
   * zero IP address, zero User-Agent, zero cookies, zero headers, zero visitor fingerprint!
   */
  async resolveAndRecordRedirect(
    code: string,
    now = new Date()
  ): Promise<{ targetUrl: string } | null> {
    if (!code || !/^[A-Za-z0-9_-]{4,32}$/.test(code)) {
      return null;
    }
    const bucket = utcDayBucket(now);
    return this.repo.resolveAndIncrementRedirectClick(code, bucket, now);
  }

  /**
   * Refreshes Kutt click counter for a single workspace-owned Kutt link using its stored `externalLinkId`
   * (never calling global unfiltered `GET /links`).
   */
  private async refreshOwnedKuttLinkClicks(
    organizationId: string,
    link: {
      id: string;
      shortUrl: string;
      targetUrl: string;
      totalClicks: number;
      externalLinkId: string | null;
    },
    now = new Date()
  ): Promise<number> {
    if (!link.externalLinkId) return link.totalClicks;
    const creds = await this.resolveKuttCredentials(organizationId);
    if (!creds) return link.totalClicks;
    try {
      const dispatcher = this.customFetch ? undefined : getSsrfSafeDispatcher();
      const response = await this.fetchFn(
        `${creds.endpoint}/links/${encodeURIComponent(link.externalLinkId)}/stats`,
        {
          headers: {
            'X-API-Key': creds.apiKey,
            'Content-Type': 'application/json',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
          ...(dispatcher ? ({ dispatcher } as any) : {}),
        }
      );
      if (!response.ok) return link.totalClicks;
      const data: any = await response.json();
      const rawTotal =
        data?.total ??
        data?.visit_count ??
        (Array.isArray(data?.allTime?.stats)
          ? data.allTime.stats.reduce(
              (s: number, v: any) => s + (Number(v) || 0),
              0
            )
          : null);
      const parsed = Number(rawTotal);
      if (Number.isFinite(parsed) && parsed >= 0) {
        const clicks = Math.round(parsed);
        if (clicks !== link.totalClicks) {
          const delta = Math.max(0, clicks - link.totalClicks);
          await this.repo.updateTotalClicks(
            organizationId,
            link.id,
            clicks,
            delta > 0
              ? { dayBucket: utcDayBucket(now), delta, now }
              : undefined
          );
        }
        return clicks;
      }
    } catch {
      // Keep last persisted count on transient Kutt unavailability
    }
    return link.totalClicks;
  }

  /**
   * Background/throttled refresh for workspace Kutt links so Results dashboard & MCP
   * always reflect Kutt clicks without requiring manual `GET /analytics/links` polling.
   */
  async refreshWorkspaceKuttLinks(
    organizationId: string,
    options: { now?: Date; minStaleMs?: number } = {}
  ): Promise<number> {
    if (!organizationId) return 0;
    const now = options.now ?? new Date();
    const minStaleMs = options.minStaleMs ?? 5 * 60 * 1_000;
    const staleBefore = new Date(now.getTime() - minStaleMs);
    const links = await this.repo.listWorkspaceKuttLinksForRefresh(
      organizationId,
      staleBefore,
      50
    );
    if (!links.length) return 0;
    let refreshed = 0;
    for (const link of links) {
      await this.refreshOwnedKuttLinkClicks(organizationId, link, now);
      refreshed += 1;
    }
    return refreshed;
  }

  /**
   * Returns statistics ONLY for links owned by `organizationId`.
   * Any short URL belonging to another workspace is completely invisible even if a shared Kutt host is used.
   */
  async getOrganizationLinksStatistics(
    organizationId: string,
    shortUrls?: readonly string[]
  ): Promise<
    Array<{
      id: string;
      short: string;
      original: string;
      clicks: string;
      provider: string;
      postId: string | null;
      trackedPostId: string | null;
      releaseGroupId: string | null;
      integrationId: string | null;
    }>
  > {
    if (!organizationId) return [];
    const rows = await this.repo.listOrganizationLinks(
      organizationId,
      shortUrls
    );

    const out = [];
    for (const row of rows) {
      const clicks =
        row.provider === 'KUTT'
          ? await this.refreshOwnedKuttLinkClicks(organizationId, row)
          : row.totalClicks;
      out.push({
        id: row.id,
        short: row.shortUrl,
        original: row.targetUrl,
        clicks: String(clicks),
        provider: row.provider,
        postId: row.postId,
        trackedPostId: row.trackedPostId,
        releaseGroupId: row.releaseGroupId,
        integrationId: row.integrationId,
      });
    }
    return out;
  }
}
