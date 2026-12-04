export function isVideoMediaPath(path?: string | null): boolean {
  if (!path) return false;
  const pathname = path.split(/[?#]/, 1)[0];
  return /\.(mp4|mov|webm|m4v)$/i.test(pathname);
}

/** Inherited Media rows default to image even for uploaded videos. */
export function mediaPresentationKind(media: {
  path?: string;
  name: string;
  type?: string;
}): 'image' | 'video' {
  if (isVideoMediaPath(media.path) || isVideoMediaPath(media.name)) return 'video';
  const pathname = (media.path || '').split(/[?#]/, 1)[0];
  const extension = /\.([a-z0-9]+)$/i.exec(pathname)?.[1] ||
    /\.([a-z0-9]+)$/i.exec(media.name)?.[1];
  if (extension) {
    if (/^(png|jpe?g|gif|webp|avif|svg|bmp|heic)$/i.test(extension)) return 'image';
  }
  return media.type === 'video' || media.type?.startsWith('video/') ? 'video' : 'image';
}
