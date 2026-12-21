/** Keep YouTube avatars as provider references instead of mirroring their bytes. */
export function youtubeAvatarReference(picture?: string | null): string | null {
  if (!picture || !picture.startsWith('https://') || /[\\\u0000-\u0020\u007f]/.test(picture)) return null;
  try {
    const url = new URL(picture);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    if (url.hostname !== 'yt3.ggpht.com' && url.hostname !== 'yt3.googleusercontent.com' &&
        !/^lh[1-6]\.googleusercontent\.com$/.test(url.hostname)) return null;
    return picture;
  } catch {
    return null;
  }
}

/** Recognize candidates produced by historical LocalStorage.uploadSimple, without
 * normalizing a malicious path. This shape alone cannot prove storage ownership. */
export function localYoutubeAvatarKey(picture: string, frontend: string): string | null {
  if (!picture || !frontend) return null;
  const prefix = `${frontend}/uploads/`;
  if (!picture.startsWith(prefix)) return null;
  const key = picture.slice(prefix.length);
  return /^\d{4}\/(?:0[1-9]|1[0-2])\/(?:0[1-9]|[12]\d|3[01])\/[0-9a-f]{32,64}\.(?:jpg|jpeg|png|gif|webp|avif|bmp|tif|tiff)$/.test(key)
    ? key : null;
}
