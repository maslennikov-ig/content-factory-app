import type { FileHandle } from 'node:fs/promises';
import { MAX_DOCUMENT_UPLOAD_SIZE } from './upload.limits';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { fromBuffer } = require('file-type');

export const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const SNIFF_CHUNK_BYTES = 64 * 1024;
const MARKER_OVERLAP_BYTES = 16;

function requestedOoxmlKind(
  originalname?: string,
  declaredMime?: string
): { mime: string; ext: 'docx' | 'xlsx'; marker: Buffer } | undefined {
  const name = (originalname || '').split(/[?#]/, 1)[0].toLowerCase();
  if (declaredMime === DOCX_MIME || name.endsWith('.docx')) {
    return { mime: DOCX_MIME, ext: 'docx', marker: Buffer.from('word/', 'ascii') };
  }
  if (declaredMime === XLSX_MIME || name.endsWith('.xlsx')) {
    return { mime: XLSX_MIME, ext: 'xlsx', marker: Buffer.from('xl/', 'ascii') };
  }
  return undefined;
}

function requestedPlainTextKind(
  originalname?: string,
  declaredMime?: string
): { mime: 'text/markdown' | 'text/plain'; ext: 'md' | 'txt' } | undefined {
  const name = (originalname || '').split(/[?#]/, 1)[0].toLowerCase();
  const mime = (declaredMime || '').split(';')[0].trim().toLowerCase();
  if (mime === 'text/markdown' || name.endsWith('.md') || name.endsWith('.markdown')) {
    return { mime: 'text/markdown', ext: 'md' };
  }
  if (mime === 'text/plain' || name.endsWith('.txt')) {
    return { mime: 'text/plain', ext: 'txt' };
  }
  return undefined;
}

/**
 * Inspect an already-in-memory buffer for OOXML (.docx / .xlsx) ZIP markers or
 * valid UTF-8 plain-text / Markdown documents when `file-type` returns `zip` or `undefined`.
 */
export async function detectUploadedFileTypeBuffer(
  buffer: Buffer,
  originalname?: string,
  declaredMime?: string
): Promise<{ mime: string; ext: string } | undefined> {
  const detected: { mime: string; ext: string } | undefined = await fromBuffer(buffer);
  if (detected?.mime === 'application/zip') {
    const ooxml = requestedOoxmlKind(originalname, declaredMime);
    if (ooxml && buffer.includes(ooxml.marker)) {
      return { mime: ooxml.mime, ext: ooxml.ext };
    }
    return detected;
  }
  if (detected) {
    return detected;
  }
  const plain = requestedPlainTextKind(originalname, declaredMime);
  if (!plain || buffer.length === 0 || buffer.length > MAX_DOCUMENT_UPLOAD_SIZE) {
    return undefined;
  }
  if (buffer.includes(0)) {
    return undefined;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return undefined;
  }
  return plain;
}

/**
 * Streaming-safe OOXML ZIP marker check from an open FileHandle using <= 64 KiB chunks.
 */
export async function detectOoxmlFromZipHandle(
  file: FileHandle,
  size: number,
  originalname?: string,
  declaredMime?: string
): Promise<{ mime: string; ext: 'docx' | 'xlsx' } | undefined> {
  const ooxml = requestedOoxmlKind(originalname, declaredMime);
  if (!ooxml || size <= 0 || size > MAX_DOCUMENT_UPLOAD_SIZE) {
    return undefined;
  }
  const chunkBuf = Buffer.alloc(Math.min(SNIFF_CHUNK_BYTES, size));
  let tail = Buffer.alloc(0);
  let offset = 0;
  while (offset < size) {
    const toRead = Math.min(chunkBuf.length, size - offset);
    const res = await file.read(chunkBuf, 0, toRead, offset);
    if (!res.bytesRead) {
      throw new Error('DISK_UPLOAD_SIZE_MISMATCH');
    }
    const slice = chunkBuf.subarray(0, res.bytesRead);
    const windowBuf = tail.length ? Buffer.concat([tail, slice]) : slice;
    if (windowBuf.includes(ooxml.marker)) {
      return { mime: ooxml.mime, ext: ooxml.ext };
    }
    tail = windowBuf.subarray(Math.max(0, windowBuf.length - MARKER_OVERLAP_BYTES));
    offset += res.bytesRead;
  }
  return undefined;
}

/**
 * Streaming-safe UTF-8 validation for `.md` / `.txt` uploads from an open FileHandle
 * using <= 64 KiB chunks. Rejects NUL bytes and invalid UTF-8 sequences.
 */
export async function detectPlainTextDocumentHandle(
  file: FileHandle,
  size: number,
  originalname?: string,
  declaredMime?: string
): Promise<{ mime: 'text/markdown' | 'text/plain'; ext: 'md' | 'txt' } | undefined> {
  const plain = requestedPlainTextKind(originalname, declaredMime);
  if (!plain) {
    return undefined;
  }
  if (size <= 0 || size > MAX_DOCUMENT_UPLOAD_SIZE) {
    throw new Error('DISK_UPLOAD_SIZE_LIMIT');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunkBuf = Buffer.alloc(Math.min(SNIFF_CHUNK_BYTES, size));
  let offset = 0;
  while (offset < size) {
    const toRead = Math.min(chunkBuf.length, size - offset);
    const res = await file.read(chunkBuf, 0, toRead, offset);
    if (!res.bytesRead) {
      throw new Error('DISK_UPLOAD_SIZE_MISMATCH');
    }
    const slice = chunkBuf.subarray(0, res.bytesRead);
    if (slice.includes(0)) {
      throw new Error('Unsupported file type.');
    }
    try {
      decoder.decode(slice, { stream: true });
    } catch {
      throw new Error('Unsupported file type.');
    }
    offset += res.bytesRead;
  }
  try {
    decoder.decode();
  } catch {
    throw new Error('Unsupported file type.');
  }
  return plain;
}
