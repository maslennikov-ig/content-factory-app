import { Dub } from '@contentfactory/nestjs-libraries/short-linking/providers/dub';
import { Empty } from '@contentfactory/nestjs-libraries/short-linking/providers/empty';
import { ShortLinking } from '@contentfactory/nestjs-libraries/short-linking/short-linking.interface';
import { Injectable, Optional } from '@nestjs/common';
import {
  extractUrlsFromRichOrPlainTexts,
  splitTrailingUrlPunctuation,
  TrackedLinksService,
} from '@contentfactory/nestjs-libraries/analytics-results/tracked-links.service';
import { ShortIo } from './providers/short.io';
import { Kutt } from './providers/kutt';
import { LinkDrip } from './providers/linkdrip';
import { uniq } from 'lodash';
import striptags from 'striptags';

const getProvider = (): ShortLinking => {
  if (process.env.DUB_TOKEN) {
    return new Dub();
  }

  if (process.env.SHORT_IO_SECRET_KEY) {
    return new ShortIo();
  }

  if (process.env.KUTT_API_KEY) {
    return new Kutt();
  }

  if (process.env.LINK_DRIP_API_KEY) {
    return new LinkDrip();
  }

  return new Empty();
};

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

@Injectable()
export class ShortLinkService {
  static provider = getProvider();

  constructor(
    @Optional() private readonly trackedLinks?: TrackedLinksService
  ) {}

  askShortLinkedin(messages: string[]): boolean {
    if (
      ShortLinkService.provider.shortLinkDomain === 'empty' &&
      !this.trackedLinks
    ) {
      return false;
    }

    const urls = extractUrlsFromRichOrPlainTexts(messages);
    if (!urls.length) {
      return false;
    }

    const builtinPrefix = this.trackedLinks
      ? `${this.trackedLinks.builtinBaseUrl}/r/`
      : null;
    const domain = ShortLinkService.provider.shortLinkDomain;

    return urls.some((url) => {
      if (builtinPrefix && url.startsWith(builtinPrefix)) return false;
      if (domain !== 'empty' && url.includes(domain)) return false;
      return true;
    });
  }

  async convertTextToShortLinks(
    id: string,
    messagesList: string[],
    context?: { integrationId?: string | null; postId?: string | null }
  ) {
    const useTrackedBuiltin =
      Boolean(this.trackedLinks) && Boolean(id);

    if (
      ShortLinkService.provider.shortLinkDomain === 'empty' &&
      !useTrackedBuiltin
    ) {
      return messagesList;
    }

    const messages = messagesList.map((text) => {
      return text
        .replace(/&amp;/g, '&')
        .replace(/&quest;/g, '?')
        .replace(/&num;/g, '#');
    });

    const builtinPrefix = this.trackedLinks
      ? `${this.trackedLinks.builtinBaseUrl}/r/`
      : null;
    const domain = ShortLinkService.provider.shortLinkDomain;

    let wsProvider: 'BUILTIN' | 'KUTT' | null = null;
    let wsCustomDomain: string | null = null;
    const existingOwnedShorts = new Set<string>();
    if (this.trackedLinks && id) {
      const [wsSettings, ownedLinks] = await Promise.all([
        this.trackedLinks.getWorkspaceLinkSettings(id).catch(() => null),
        this.trackedLinks.getOrganizationLinksStatistics(id).catch(() => []),
      ]);
      if (wsSettings) {
        wsProvider = wsSettings.provider;
        wsCustomDomain = wsSettings.kuttDomain?.toLowerCase() ?? null;
      }
      for (const item of ownedLinks) {
        if (item.short) existingOwnedShorts.add(item.short);
      }
    }

    const urlRegex =
      /(https?:\/\/(?:www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()-]{1,24}\b(?:[-a-zA-Z0-9()@:%_\+.~#?&//=]*))/gm;
    return Promise.all(
      messages.map(async (text) => {
        const rawMatches = uniq(text.match(urlRegex));
        if (!rawMatches || !rawMatches.length) {
          return text;
        }

        const cleanUrls = uniq(
          rawMatches
            .map((m) => splitTrailingUrlPunctuation(m).cleanUrl)
            .filter(Boolean)
        );
        const replacementMap: Record<string, string> = {};

        await Promise.all(
          cleanUrls.map(async (url) => {
            const lowerUrl = url.toLowerCase();
            const alreadyShort =
              existingOwnedShorts.has(url) ||
              Boolean(builtinPrefix && url.startsWith(builtinPrefix)) ||
              Boolean(wsCustomDomain && lowerUrl.includes(wsCustomDomain)) ||
              Boolean(
                wsProvider !== 'BUILTIN' &&
                  domain !== 'empty' &&
                  url.includes(domain)
              );
            if (alreadyShort) {
              replacementMap[url] = url;
              return;
            }
            if (this.trackedLinks && id) {
              try {
                const created = await this.trackedLinks.createTrackedLink(id, {
                  targetUrl: url,
                  integrationId: context?.integrationId ?? null,
                  postId: context?.postId ?? null,
                });
                replacementMap[url] = created.shortUrl;
                return;
              } catch (err: any) {
                const errCode =
                  err?.response?.code ?? err?.code ?? '';
                // Never bypass PII/target-URL rejections or explicit workspace BUILTIN mode via static fallback.
                if (
                  errCode === 'LINK_CONTAINS_PII' ||
                  errCode === 'INVALID_TARGET_URL' ||
                  errCode === 'UNSUPPORTED_URL_PROTOCOL' ||
                  errCode === 'CREDENTIALS_IN_URL_FORBIDDEN' ||
                  wsProvider === 'BUILTIN'
                ) {
                  replacementMap[url] = url;
                  return;
                }
              }
            }
            if (domain !== 'empty' && wsProvider !== 'BUILTIN') {
              replacementMap[url] =
                await ShortLinkService.provider.convertLinkToShortLink(id, url);
            } else {
              replacementMap[url] = url;
            }
          })
        );

        return text.replace(urlRegex, (rawMatch) => {
          const { cleanUrl, trailing } = splitTrailingUrlPunctuation(rawMatch);
          const mapped = replacementMap[cleanUrl];
          return mapped ? `${mapped}${trailing}` : rawMatch;
        });
      })
    );
  }

  async bindTrackedLinksInPostTexts(
    organizationId: string,
    params: {
      postId: string;
      integrationId: string;
      texts: readonly (string | null | undefined)[];
    }
  ): Promise<number> {
    if (!this.trackedLinks) return 0;
    return this.trackedLinks.bindShortUrlsInTextsToPost(organizationId, params);
  }

  async convertShortLinksToLinks(messages: string[], organizationId?: string) {
    if (
      ShortLinkService.provider.shortLinkDomain === 'empty' &&
      !this.trackedLinks
    ) {
      return messages;
    }

    const urlRegex = /https?:\/\/[^\s/$.?#].[^\s]*/g;
    const orgOwnedMap = new Map<string, string>();
    if (this.trackedLinks && organizationId) {
      const owned = await this.trackedLinks.getOrganizationLinksStatistics(
        organizationId
      );
      for (const item of owned) {
        orgOwnedMap.set(item.short, item.original);
      }
    }

    return Promise.all(
      messages.map(async (text) => {
        const urls = text.match(urlRegex);
        if (!urls) {
          return text;
        }

        const replacementMap: Record<string, string> = {};
        await Promise.all(
          urls.map(async (url) => {
            if (orgOwnedMap.has(url)) {
              replacementMap[url] = orgOwnedMap.get(url)!;
              return;
            }
            if (
              ShortLinkService.provider.shortLinkDomain !== 'empty' &&
              url.includes(ShortLinkService.provider.shortLinkDomain)
            ) {
              const provider = ShortLinkService.provider;
              const resolved =
                provider instanceof Kutt
                  ? await provider.convertShortLinkToLink(url, organizationId)
                  : await provider.convertShortLinkToLink(url);
              replacementMap[url] = resolved || url;
            } else {
              replacementMap[url] = url;
            }
          })
        );

        return text.replace(urlRegex, (url) => replacementMap[url] ?? url);
      })
    );
  }

  async getStatistics(messages: string[], organizationId?: string) {
    const uniqueUrls = extractUrlsFromRichOrPlainTexts(messages);
    if (!uniqueUrls.length) {
      return [];
    }

    const results: Array<{ short: string; original: string; clicks: string }> =
      [];
    const seenShorts = new Set<string>();

    if (this.trackedLinks && organizationId) {
      const ownedStats = await this.trackedLinks.getOrganizationLinksStatistics(
        organizationId,
        uniqueUrls
      );
      for (const s of ownedStats) {
        seenShorts.add(s.short);
        results.push({
          short: s.short,
          original: s.original,
          clicks: String(s.clicks),
        });
      }
    }

    if (ShortLinkService.provider.shortLinkDomain !== 'empty') {
      const domainRegex = new RegExp(
        `^https?://${escapeRegExp(ShortLinkService.provider.shortLinkDomain)}/[^\\s]*$`
      );
      const remaining = uniqueUrls.filter(
        (u) => !seenShorts.has(u) && domainRegex.test(u)
      );
      if (remaining.length) {
        const provider = ShortLinkService.provider;
        // Multi-tenant fence: when organizationId is supplied, only call tenant-aware providers (`Kutt`).
        // Legacy static singletons (`Dub`, `ShortIo`, `LinkDrip`) have no tenant ownership map.
        const extStats =
          provider instanceof Kutt && organizationId
            ? await provider.linksStatisticsForTenant(organizationId, remaining)
            : !organizationId
              ? await provider.linksStatistics(remaining)
              : [];
        for (const s of extStats) {
          results.push({
            short: s.short,
            original: s.original,
            clicks: String(s.clicks ?? '0'),
          });
        }
      }
    }

    return results;
  }

  async getAllLinks(organizationId: string) {
    if (!organizationId) return [];
    const results: Array<{ short: string; original: string; clicks: string }> =
      [];
    const seen = new Set<string>();

    if (this.trackedLinks) {
      const owned = await this.trackedLinks.getOrganizationLinksStatistics(
        organizationId
      );
      for (const item of owned) {
        seen.add(item.short);
        results.push({
          short: item.short,
          original: item.original,
          clicks: item.clicks,
        });
      }
    }

    if (
      ShortLinkService.provider.shortLinkDomain !== 'empty' &&
      ShortLinkService.provider instanceof Kutt
    ) {
      const ext = await ShortLinkService.provider.getAllLinksStatistics(
        organizationId,
        1
      );
      for (const item of ext) {
        if (!seen.has(item.short)) {
          results.push({
            short: item.short,
            original: item.original,
            clicks: String(item.clicks ?? '0'),
          });
        }
      }
    }

    return results;
  }
}
