/** Server-owned boundary for optional uses of YouTube API data.
 * Independent of reply mode, workspace policies and tool arguments.
 * Explicit opt-in deployment setting keeps self-hosted upgrades compatible. */
export function isYouTubeDataRestricted(provider?: string | null): boolean {
  return provider?.trim().toLowerCase() === 'youtube' &&
    process.env.CF_YOUTUBE_RESTRICT_API_DATA === 'true';
}
