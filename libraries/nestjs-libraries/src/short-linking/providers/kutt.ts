import { ShortLinking } from '@contentfactory/nestjs-libraries/short-linking/short-linking.interface';

export interface KuttProviderOptions {
  endpoint?: string;
  domain?: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
}

interface TenantKuttLinkRecord {
  tenantId: string;
  kuttId: string;
  shortUrl: string;
  originalUrl: string;
}

/**
 * Multi-tenant safe Kutt v2 adapter (`honey-6q0pkh`):
 * - Never calls global unfiltered `GET /links` on a shared API key (prevents cross-organization link leakage).
 * - Tracks `(tenantId, shortUrl) -> kuttId` ownership and refuses to read stats for links owned by another tenant.
 * - Reads lifetime `total` / `visit_count` clicks (rather than `lastDay`-only stats).
 */
export class Kutt implements ShortLinking {
  shortLinkDomain: string;
  private readonly endpoint: string;
  private readonly apiKey: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly ownedByShortUrl = new Map<string, TenantKuttLinkRecord>();

  constructor(options: KuttProviderOptions = {}) {
    this.endpoint = (
      options.endpoint ||
      process.env.KUTT_API_ENDPOINT ||
      'https://kutt.it/api/v2'
    ).replace(/\/+$/, '');
    this.shortLinkDomain = (
      options.domain ||
      process.env.KUTT_SHORT_LINK_DOMAIN ||
      'kutt.it'
    )
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '');
    this.apiKey = options.apiKey ?? process.env.KUTT_API_KEY;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private getHeaders() {
    return {
      'X-API-Key': this.apiKey || '',
      'Content-Type': 'application/json',
    };
  }

  registerOwnedLink(record: TenantKuttLinkRecord): void {
    if (!record.tenantId || !record.shortUrl) return;
    this.ownedByShortUrl.set(record.shortUrl, record);
  }

  private extractLifetimeClicks(data: any): string {
    const direct = data?.total ?? data?.visit_count;
    if (direct !== undefined && direct !== null && Number.isFinite(Number(direct))) {
      return String(Math.max(0, Math.round(Number(direct))));
    }
    if (Array.isArray(data?.allTime?.stats)) {
      const sum = data.allTime.stats.reduce(
        (acc: number, v: unknown) => acc + (Number(v) || 0),
        0
      );
      return String(Math.max(0, Math.round(sum)));
    }
    if (Array.isArray(data?.lastDay?.stats)) {
      const sum = data.lastDay.stats.reduce(
        (acc: number, v: unknown) => acc + (Number(v) || 0),
        0
      );
      return String(Math.max(0, Math.round(sum)));
    }
    return '0';
  }

  async linksStatisticsForTenant(
    tenantId: string,
    links: string[]
  ): Promise<{ short: string; original: string; clicks: string }[]> {
    if (!tenantId) return [];
    const results: Array<{ short: string; original: string; clicks: string }> = [];
    for (const link of links) {
      const owned = this.ownedByShortUrl.get(link);
      // Refuse cross-tenant reads: if owned by another tenant or unverified for this tenant, omit it!
      if (!owned || owned.tenantId !== tenantId) {
        continue;
      }
      const stat = await this.fetchSingleLinkStats(link, owned.kuttId, owned.originalUrl);
      results.push(stat);
    }
    return results;
  }

  private async fetchSingleLinkStats(
    shortUrl: string,
    kuttId: string,
    fallbackOriginal = ''
  ): Promise<{ short: string; original: string; clicks: string }> {
    try {
      const response = await this.fetchFn(
        `${this.endpoint}/links/${encodeURIComponent(kuttId)}/stats`,
        { headers: this.getHeaders() }
      );
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data: any = await response.json();
      return {
        short: shortUrl,
        original: data?.address || data?.target || fallbackOriginal,
        clicks: this.extractLifetimeClicks(data),
      };
    } catch {
      return {
        short: shortUrl,
        original: fallbackOriginal,
        clicks: '0',
      };
    }
  }

  async linksStatistics(links: string[]) {
    // Only resolve links registered in this instance without leaking unknown IDs
    const results: Array<{ short: string; original: string; clicks: string }> = [];
    for (const link of links) {
      const owned = this.ownedByShortUrl.get(link);
      if (!owned) {
        continue;
      }
      results.push(
        await this.fetchSingleLinkStats(link, owned.kuttId, owned.originalUrl)
      );
    }
    return results;
  }

  async convertLinkToShortLink(tenantId: string, link: string) {
    if (!tenantId) {
      throw new Error('Tenant organizationId is required to create a Kutt short link.');
    }
    const response = await this.fetchFn(`${this.endpoint}/links`, {
      headers: this.getHeaders(),
      method: 'POST',
      body: JSON.stringify({
        target: link,
        domain: this.shortLinkDomain,
        reuse: false,
      }),
    });

    if (!response.ok) {
      throw new Error(`Failed to create short link: HTTP ${response.status}`);
    }

    const data: any = await response.json();
    const shortUrl = String(data.link || '');
    const kuttId = String(data.id || shortUrl.split('/').pop() || '');
    if (shortUrl && kuttId) {
      this.registerOwnedLink({
        tenantId,
        kuttId,
        shortUrl,
        originalUrl: link,
      });
    }
    return shortUrl;
  }

  async convertShortLinkToLink(shortLink: string, tenantId?: string) {
    const owned = this.ownedByShortUrl.get(shortLink);
    if (!owned) return '';
    if (tenantId && owned.tenantId !== tenantId) return '';
    const stat = await this.fetchSingleLinkStats(
      shortLink,
      owned.kuttId,
      owned.originalUrl
    );
    return stat.original;
  }

  /**
   * Returns ONLY links created by `tenantId` — never queries global `GET /links` on a shared API key!
   */
  async getAllLinksStatistics(
    tenantId: string,
    page = 1
  ): Promise<{ short: string; original: string; clicks: string }[]> {
    if (!tenantId) return [];
    const tenantRecords = [...this.ownedByShortUrl.values()].filter(
      (rec) => rec.tenantId === tenantId
    );
    const pageSize = 100;
    const slice = tenantRecords.slice((page - 1) * pageSize, page * pageSize);
    return Promise.all(
      slice.map((rec) =>
        this.fetchSingleLinkStats(rec.shortUrl, rec.kuttId, rec.originalUrl)
      )
    );
  }
}
