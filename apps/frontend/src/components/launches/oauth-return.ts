export interface OAuthConnectErrorPayload {
  code?: string;
  msg?: string;
  message?: string;
  returnURL?: string;
}

export function sanitizeReturnTo(value?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('contentfactory://')) {
    return trimmed;
  }
  if (
    trimmed.startsWith('/') &&
    !trimmed.startsWith('//') &&
    !trimmed.includes('\\')
  ) {
    return trimmed;
  }
  return undefined;
}

export function appendQueryParams(
  baseUrl: string,
  params: Record<string, string | undefined>
): string {
  const hashIndex = baseUrl.indexOf('#');
  const withoutHash = hashIndex >= 0 ? baseUrl.slice(0, hashIndex) : baseUrl;
  const hash = hashIndex >= 0 ? baseUrl.slice(hashIndex) : '';
  const queryIndex = withoutHash.indexOf('?');
  const pathPart =
    queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const search = new URLSearchParams(
    queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : ''
  );

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      search.set(key, value);
    }
  }

  const qs = search.toString();
  return `${pathPart}${qs ? `?${qs}` : ''}${hash}`;
}

export function mergePathQueryParams(
  targetUrl: string,
  sourcePathWithQuery: string
): string {
  const queryIndex = sourcePathWithQuery.indexOf('?');
  if (queryIndex < 0) return targetUrl;
  const sourceParams = new URLSearchParams(
    sourcePathWithQuery.slice(queryIndex + 1)
  );
  const record: Record<string, string> = {};
  sourceParams.forEach((value, key) => {
    record[key] = value;
  });
  return appendQueryParams(targetUrl, record);
}

export function isYoutubeBrandChannelMismatchError(
  provider: string,
  errorData?: OAuthConnectErrorPayload | null
): boolean {
  if (provider !== 'youtube' || !errorData) return false;
  if (errorData.code === 'youtube_channel_mismatch') return true;
  const raw = (errorData.msg || errorData.message || '').trim();
  return raw === 'Channel not found';
}

export function resolveConnectErrorDisplay(
  provider: string,
  errorData: OAuthConnectErrorPayload | null | undefined,
  t: (key: string, defaultValue: string) => string
): { title: string; description: string; isYoutubeMismatch: boolean } {
  if (isYoutubeBrandChannelMismatchError(provider, errorData)) {
    return {
      title: t(
        'youtube_brand_channel_mismatch',
        'Different YouTube channel selected. Choose the matching Brand Account on the Google screen.'
      ),
      description: t(
        'youtube_brand_channel_mismatch_hint',
        'Reconnect again and select the Google account or Brand Account that owns the connected YouTube channel.'
      ),
      isYoutubeMismatch: true,
    };
  }

  return {
    title: t('could_not_add_provider', 'Could not add provider'),
    description:
      errorData?.message ||
      errorData?.msg ||
      t('you_are_being_redirected_back', 'An error occurred. Please try again.'),
    isYoutubeMismatch: false,
  };
}
