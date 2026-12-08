const EXTERNAL_HTTP_URL_RE =
  /https?:\/\/(?:www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()-]{1,24}\b(?:[-a-zA-Z0-9()@:%_+.~#?&//=]*)/gi;

const ALREADY_BUILTIN_SHORT_PATH_RE = /\/r\/[A-Za-z0-9_-]{4,32}(?:$|[/?#])/;

export type ComposerShortlinkPreference = 'ASK' | 'YES' | 'NO';

/**
 * Returns `true` when at least one post box contains an external `http(s)://` URL
 * that is not already a built-in `/r/<code>` short link.
 */
export function hasTrackableExternalLinks(
  texts: readonly (string | null | undefined)[],
  customShortDomain?: string | null
): boolean {
  const normalizedDomain = customShortDomain?.trim().toLowerCase() || '';
  for (const raw of texts) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const plain = raw
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quest;/gi, '?')
      .replace(/&num;/gi, '#');
    const urls = plain.match(EXTERNAL_HTTP_URL_RE);
    if (!urls) continue;
    for (const candidate of urls) {
      const clean = candidate.replace(/[),.;!?]+$/, '');
      if (ALREADY_BUILTIN_SHORT_PATH_RE.test(clean)) {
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
