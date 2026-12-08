const EXTERNAL_HTTP_URL_RE =
  /https?:\/\/(?:www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()-]{1,24}\b(?:[-a-zA-Z0-9()@:%_+.~#?&//=]*)/gi;

const HTML_LINK_ATTR_RE =
  /\b(?:href|url)\s*=\s*["'](https?:\/\/[^"'\s<>]+)["']/gi;

const BUILTIN_SHORT_PATH_RE = /^(?:\/api)?\/r\/[A-Za-z0-9_-]{4,32}\/?$/;

export type ComposerShortlinkPreference = 'ASK' | 'YES' | 'NO';

function trimTrailingUrlPunctuation(rawUrl: string): string {
  let clean = rawUrl;
  while (clean.length > 0) {
    const last = clean[clean.length - 1];
    if (/[.,;:!?]/.test(last)) {
      clean = clean.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (clean.match(/\(/g) ?? []).length;
      const closes = (clean.match(/\)/g) ?? []).length;
      if (closes > opens) {
        clean = clean.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return clean;
}

function isOwnBuiltinShortUrl(
  candidateUrl: string,
  builtinBaseUrl?: string | null
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    return false;
  }
  if (!BUILTIN_SHORT_PATH_RE.test(parsed.pathname)) {
    return false;
  }
  const allowedHosts = new Set<string>();
  if (builtinBaseUrl) {
    try {
      allowedHosts.add(new URL(builtinBaseUrl).host.toLowerCase());
    } catch {
      // ignore malformed base url
    }
  }
  if (typeof window !== 'undefined' && window.location?.host) {
    allowedHosts.add(window.location.host.toLowerCase());
  }
  if (!allowedHosts.size) {
    // Fallback in non-browser tests without builtinBaseUrl: reject well-known third-party /r/ paths (e.g. reddit.com/r/<subreddit>)
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === 'reddit.com' || hostname.endsWith('.reddit.com')) {
      return false;
    }
    return /^(?:\/api)?\/r\/[A-Za-z0-9_-]{8,16}\/?$/.test(parsed.pathname);
  }
  return allowedHosts.has(parsed.host.toLowerCase());
}

/**
 * Returns `true` when at least one post box contains an external `http(s)://` URL
 * (either in `<a href="...">` / `<tg-button url="...">` attributes or in plain text)
 * that is not already a built-in `/r/<code>` or custom-domain short link.
 */
export function hasTrackableExternalLinks(
  texts: readonly (string | null | undefined)[],
  customShortDomain?: string | null,
  builtinBaseUrl?: string | null
): boolean {
  const normalizedDomain = customShortDomain?.trim().toLowerCase() || '';
  for (const raw of texts) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const decoded = raw
      .replace(/&amp;/gi, '&')
      .replace(/&quest;/gi, '?')
      .replace(/&num;/gi, '#');

    const candidates: string[] = [];
    HTML_LINK_ATTR_RE.lastIndex = 0;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = HTML_LINK_ATTR_RE.exec(decoded)) !== null) {
      candidates.push(attrMatch[1]);
    }

    const plain = decoded.replace(/<[^>]+>/g, ' ');
    const plainUrls = plain.match(EXTERNAL_HTTP_URL_RE);
    if (plainUrls) {
      candidates.push(...plainUrls);
    }
    if (!candidates.length) continue;

    for (const candidate of candidates) {
      const clean = trimTrailingUrlPunctuation(candidate);
      if (!clean) continue;
      if (isOwnBuiltinShortUrl(clean, builtinBaseUrl)) {
        continue;
      }
      if (
        normalizedDomain &&
        normalizedDomain !== 'empty' &&
        clean.toLowerCase().includes(normalizedDomain)
      ) {
        continue;
      }
      return true;
    }
  }
  return false;
}

/**
 * Resolves the active state of the composer «Shorten links and track clicks» switch:
 * - Explicit toggle interaction (`override !== null`) always wins for this draft.
 * - Otherwise initializes to `true` only when the workspace preference is `'YES'`,
 *   so external links are never silently rewritten unless requested.
 */
export function resolveInitialComposerShortLink(
  preference: ComposerShortlinkPreference | undefined | null,
  override: boolean | null
): boolean {
  if (override !== null) return override;
  return preference === 'YES';
}
