import { constants, createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { parseSync } from 'subtitle';
import {
  detectOoxmlFromZipHandle,
  detectPlainTextDocumentHandle,
  DOCX_MIME,
  XLSX_MIME,
} from './document-sniff.v1';
import {
  isDocumentUploadMimeType,
  MAX_SUBTITLE_UPLOAD_SIZE,
  maxUploadSizeForMimeType,
  MAX_VIDEO_UPLOAD_SIZE,
} from './upload.limits';

const { fromBuffer } = require('file-type');

/** The path is a server-owned upload receipt, never a client-supplied path. */
export type DiskUploadFileV1 = {
  path: string;
  size: number;
  originalname: string;
  mimetype?: string;
};
export type DiskUploadResultV1 = {
  originalname: string;
  filename?: string;
  path: string;
  mimetype: string;
};

const ALLOWED = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'image/avif', 'image/bmp', 'image/tiff',
  'video/mp4', 'video/quicktime',
  'audio/mpeg', 'audio/wav', 'audio/vnd.wave', 'audio/mp4', 'audio/ogg',
  'application/pdf', DOCX_MIME, XLSX_MIME, 'application/zip',
]);

async function detectSubtitleUpload(
  file: Awaited<ReturnType<typeof open>>,
  input: DiskUploadFileV1
): Promise<{ mime: 'text/vtt' | 'application/x-subrip'; ext: 'vtt' | 'srt' } | undefined> {
  const wantsVtt = input.mimetype === 'text/vtt' || /\.vtt$/i.test(input.originalname);
  const wantsSrt = input.mimetype === 'application/x-subrip' || /\.srt$/i.test(input.originalname);
  if (!wantsVtt && !wantsSrt) return undefined;
  if (input.size > MAX_SUBTITLE_UPLOAD_SIZE) throw new Error('DISK_UPLOAD_SIZE_LIMIT');

  const buf = Buffer.alloc(input.size);
  let offset = 0;
  while (offset < buf.length) {
    const res = await file.read(buf, offset, buf.length - offset, offset);
    if (!res.bytesRead) throw new Error('DISK_UPLOAD_SIZE_MISMATCH');
    offset += res.bytesRead;
  }
  if (buf.includes(0)) throw new Error('Unsupported file type.');

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new Error('Unsupported file type.');
  }
  const normalized = text.replace(/^\uFEFF/, '');
  if (wantsVtt && !/^WEBVTT(?:\s|$)/.test(normalized)) {
    throw new Error('Unsupported file type.');
  }

  let nodes: ReturnType<typeof parseSync>;
  try {
    nodes = parseSync(normalized);
  } catch {
    throw new Error('Unsupported file type.');
  }
  if (!nodes.some((node) => node.type === 'cue')) {
    throw new Error('Unsupported file type.');
  }
  return wantsVtt
    ? { mime: 'text/vtt', ext: 'vtt' }
    : { mime: 'application/x-subrip', ext: 'srt' };
}

/** Pin a single regular file, sniff <=4100 bytes, then expose bounded chunks. */
export async function openDiskUploadV1(input: DiskUploadFileV1) {
  if (!input || typeof input.path !== 'string' || !Number.isSafeInteger(input.size) ||
      input.size <= 0 || input.size > MAX_VIDEO_UPLOAD_SIZE) throw new Error('DISK_UPLOAD_SIZE_INVALID');
  const flags = process.platform === 'linux'
    ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    : constants.O_RDONLY;
  const file = await open(input.path, flags);
  try {
    const initial = await file.stat();
    if (!initial.isFile() || initial.nlink !== 1 || initial.size !== input.size) throw new Error('DISK_UPLOAD_FILE_INVALID');
    const prefix = Buffer.alloc(Math.min(4100, input.size));
    let read = 0;
    while (read < prefix.length) {
      const result = await file.read(prefix, read, prefix.length - read, read);
      if (!result.bytesRead) throw new Error('DISK_UPLOAD_SIZE_MISMATCH');
      read += result.bytesRead;
    }
    let detected: { mime: string; ext: string } | undefined = await fromBuffer(prefix);
    if (detected?.mime === 'application/zip') {
      detected =
        (await detectOoxmlFromZipHandle(file, input.size, input.originalname, input.mimetype)) ??
        detected;
    }
    if (!detected) {
      detected = await detectSubtitleUpload(file, input);
    }
    if (!detected) {
      detected = await detectPlainTextDocumentHandle(
        file,
        input.size,
        input.originalname,
        input.mimetype
      );
    }
    const limit = detected && maxUploadSizeForMimeType(detected.mime);
    const isSubtitle = detected?.mime === 'text/vtt' || detected?.mime === 'application/x-subrip';
    const isDocument = isDocumentUploadMimeType(detected?.mime);
    if (!detected || (!ALLOWED.has(detected.mime) && !isSubtitle && !isDocument) || !limit) {
      throw new Error('Unsupported file type.');
    }
    if (input.size > limit) throw new Error('DISK_UPLOAD_SIZE_LIMIT');
    const assertUnchanged = async () => {
      const current = await file.stat();
      if (!current.isFile() || current.nlink !== 1 || current.size !== initial.size ||
          current.dev !== initial.dev || current.ino !== initial.ino ||
          current.mtimeMs !== initial.mtimeMs || current.ctimeMs !== initial.ctimeMs) {
        throw new Error('DISK_UPLOAD_FILE_CHANGED');
      }
    };
    // The transfer stream owns a duplicate descriptor on Linux; on non-Linux
    // fallback keep the handle open until close() so assertUnchanged can stat it.
    const source = process.platform === 'linux'
      ? createReadStream(`/proc/self/fd/${file.fd}`, { autoClose: true, start: 0, end: input.size - 1, highWaterMark: 64 * 1024 })
      : file.createReadStream({ autoClose: false, start: 0, end: input.size - 1, highWaterMark: 64 * 1024 });
    const stream = Readable.from((async function* () {
      let bytes = 0;
      try {
        for await (const chunk of source) { bytes += chunk.length; yield chunk; }
        if (bytes !== input.size) throw new Error('DISK_UPLOAD_SIZE_MISMATCH');
        await assertUnchanged();
      } finally { source.destroy(); }
    })());
    return {
      stream, size: input.size, mimetype: detected.mime as string, extension: detected.ext as string,
      assertUnchanged,
      close: async () => { stream.destroy(); source.destroy(); await finished(source).catch(() => {}); await file.close(); },
    };
  } catch (error) { await file.close(); throw error; }
}
