export function isVideoMediaPath(path?: string | null): boolean {
  if (!path) return false;
  const pathname = path.split(/[?#]/, 1)[0];
  return /\.(mp4|mov|webm|m4v)$/i.test(pathname);
}

export function isDocumentMediaPath(path?: string | null): boolean {
  if (!path) return false;
  const pathname = path.split(/[?#]/, 1)[0];
  return /\.(pdf|docx|xlsx|md|txt|zip)$/i.test(pathname);
}

/** Inherited Media rows default to image even for uploaded videos or documents. */
export function mediaPresentationKind(media: {
  path?: string;
  name: string;
  type?: string;
}): 'image' | 'video' | 'document' {
  const pathname = (media.path || '').split(/[?#]/, 1)[0];
  const extension = /\.([a-z0-9]+)$/i.exec(pathname)?.[1] ||
    /\.([a-z0-9]+)$/i.exec(media.name)?.[1];
  if (extension) {
    if (isVideoMediaPath(`a.${extension}`)) return 'video';
    if (isDocumentMediaPath(`a.${extension}`)) return 'document';
    if (/^(png|jpe?g|gif|webp|avif|svg|bmp|heic)$/i.test(extension)) return 'image';
  }
  if (media.type === 'document' || media.type === 'application/pdf') return 'document';
  return media.type === 'video' || media.type?.startsWith('video/') ? 'video' : 'image';
}
