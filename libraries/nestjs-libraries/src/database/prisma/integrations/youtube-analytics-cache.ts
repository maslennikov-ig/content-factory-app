import type { Redis } from 'ioredis';

/** Remove all cached date windows of this exact channel. SCAN does not block Redis. */
export async function purgeYouTubeAnalyticsCache(redis: Pick<Redis, 'scan' | 'del'>, org: string, id: string) {
  const globEscape = (part: string) => part.replace(/[\\*?\[\]]/g, '\\$&');
  const pattern = `integration:${globEscape(org)}:${globEscape(id)}:*`;
  // The process-only local Redis stand-in has no SCAN and uses a one-second TTL.
  if (typeof redis.scan !== 'function') return;
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
    if (keys.length) await redis.del(...keys);
    cursor = next;
  } while (cursor !== '0');
}
