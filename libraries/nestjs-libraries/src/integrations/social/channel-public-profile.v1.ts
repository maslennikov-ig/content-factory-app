export type ChannelPublicProfileV1 = {
  handle: string | null;
  profileUrl: string | null;
};

const safeHttpsUrl = (value: string): string | null => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
};

const cleanHandle = (raw: string | null | undefined): string => {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return trimmed.replace(/^@+/, '').replace(/\/+$/, '').trim();
};

const extractYouTubeHandleFromUrl = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    const match = /^\/(@[^/?#]+)/.exec(parsed.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
};

/**
 * Derive a normalized external `@handle` and safe `https:` public profile URL
 * from stored Integration fields (`providerIdentifier`, `profile`, `internalId`).
 */
export function resolveChannelPublicProfileV1(input: {
  providerIdentifier?: string | null;
  profile?: string | null;
  internalId?: string | null;
}): ChannelPublicProfileV1 {
  const provider = (input.providerIdentifier || '').trim().toLowerCase();
  const rawProfile = cleanHandle(input.profile);
  const internalId =
    typeof input.internalId === 'string' ? input.internalId.trim() : '';

  if (rawProfile && /^https?:\/\//i.test(rawProfile)) {
    const profileUrl = safeHttpsUrl(rawProfile);
    const handle =
      provider === 'youtube' && profileUrl
        ? extractYouTubeHandleFromUrl(profileUrl)
        : null;
    return { handle, profileUrl };
  }

  switch (provider) {
    case 'youtube': {
      if (rawProfile) {
        const handle = `@${rawProfile}`;
        return {
          handle,
          profileUrl: safeHttpsUrl(
            `https://www.youtube.com/@${encodeURIComponent(rawProfile)}`
          ),
        };
      }
      if (internalId && /^UC[A-Za-z0-9_-]+$/.test(internalId)) {
        return {
          handle: null,
          profileUrl: safeHttpsUrl(
            `https://www.youtube.com/channel/${encodeURIComponent(internalId)}`
          ),
        };
      }
      return { handle: null, profileUrl: null };
    }
    case 'tiktok': {
      if (!rawProfile) return { handle: null, profileUrl: null };
      return {
        handle: `@${rawProfile}`,
        profileUrl: safeHttpsUrl(
          `https://www.tiktok.com/@${encodeURIComponent(rawProfile)}`
        ),
      };
    }
    case 'telegram': {
      if (!rawProfile || /^-?\d+$/.test(rawProfile)) {
        return { handle: null, profileUrl: null };
      }
      return {
        handle: `@${rawProfile}`,
        profileUrl: safeHttpsUrl(
          `https://t.me/${encodeURIComponent(rawProfile)}`
        ),
      };
    }
    case 'instagram':
    case 'instagram-standalone': {
      if (!rawProfile) return { handle: null, profileUrl: null };
      return {
        handle: `@${rawProfile}`,
        profileUrl: safeHttpsUrl(
          `https://www.instagram.com/${encodeURIComponent(rawProfile)}/`
        ),
      };
    }
    case 'threads': {
      if (!rawProfile) return { handle: null, profileUrl: null };
      return {
        handle: `@${rawProfile}`,
        profileUrl: safeHttpsUrl(
          `https://www.threads.net/@${encodeURIComponent(rawProfile)}`
        ),
      };
    }
    case 'x': {
      if (!rawProfile) return { handle: null, profileUrl: null };
      return {
        handle: `@${rawProfile}`,
        profileUrl: safeHttpsUrl(`https://x.com/${encodeURIComponent(rawProfile)}`),
      };
    }
    case 'vk': {
      if (!rawProfile) return { handle: null, profileUrl: null };
      return {
        handle: rawProfile,
        profileUrl: safeHttpsUrl(
          `https://vk.com/${encodeURIComponent(rawProfile)}`
        ),
      };
    }
    default:
      return {
        handle: rawProfile ? `@${rawProfile}` : null,
        profileUrl: null,
      };
  }
}
