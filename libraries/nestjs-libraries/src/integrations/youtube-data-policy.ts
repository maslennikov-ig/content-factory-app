/**
 * YouTube API Services Developer Policies III.I.15 also cover indirect reads.
 * A deployment flag or per-channel consent cannot authorize an external API.
 * The web application keeps its own authenticated, user-directed workflows.
 */
export function isYouTubeDataRestricted(provider?: string | null): boolean {
  return typeof provider === 'string' && provider.trim().toLowerCase() === 'youtube';
}
