import { z } from 'zod';
import { MediaController } from '@contentfactory/backend/api/routes/media.controller';
import { McpMediaUploadServiceV1 } from '@contentfactory/nestjs-libraries/chat/media/mcp-media-upload.service.v1';
import {
  MAX_IMAGE_UPLOAD_SIZE,
  MAX_VIDEO_UPLOAD_SIZE,
  MCP_UPLOAD_KIND_MIMES,
  maxUploadSizeForMimeType,
  type McpUploadKindV1,
} from '@contentfactory/nestjs-libraries/upload/upload.limits';
import { defineCapability, door, type CapabilityRunContext } from '../capability.types';
import { codedFailure } from './selection';
import { UPLOAD_WIDGET_URI_V1 } from '../../ui/media-upload.widget.v1';

const localPhoto = z.object({
  name: z.string().min(1).max(255).regex(/^[^\x00-\x1f/\\]+$/),
  size: z.number().int().positive().max(MAX_IMAGE_UPLOAD_SIZE),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  uploadProofSha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

const ALL_UPLOAD_MIMES = [
  'video/mp4',
  'video/quicktime',
  'image/png',
  'image/jpeg',
  'image/webp',
  'audio/mpeg',
  'audio/wav',
  'text/vtt',
  'application/x-subrip',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/markdown',
  'text/plain',
  'application/zip',
] as const;

const localUploadFile = z.object({
  name: z.string().min(1).max(255).regex(/^[^\x00-\x1f/\\]+$/),
  size: z.number().int().positive().max(MAX_VIDEO_UPLOAD_SIZE),
  mimeType: z.enum(ALL_UPLOAD_MIMES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  uploadProofSha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

function prepareLocalPhoto(ctx: CapabilityRunContext, photo: z.infer<typeof localPhoto>) {
  const { name, size, sha256, uploadProofSha256 } = photo;
  if (!name || !size || !sha256 || !uploadProofSha256) {
    throw codedFailure('MEDIA_UPLOAD_INVALID', 'Supply the photo name, size and both digests.');
  }
  return ctx.service(McpMediaUploadServiceV1).preparePhoto(ctx, { name, size, sha256, uploadProofSha256 });
}

function prepareLocalUpload(
  ctx: CapabilityRunContext,
  kind: McpUploadKindV1,
  file: z.infer<typeof localUploadFile>
) {
  const { name, size, mimeType, sha256, uploadProofSha256 } = file;
  if (!name || !size || !mimeType || !sha256 || !uploadProofSha256) {
    throw codedFailure('MEDIA_UPLOAD_INVALID', 'Supply the file name, size, MIME type, and both digests.');
  }
  const allowed = MCP_UPLOAD_KIND_MIMES[kind];
  const limit = maxUploadSizeForMimeType(mimeType);
  if (!allowed?.includes(mimeType) || !limit || size > limit) {
    throw codedFailure(
      'MEDIA_UPLOAD_INVALID',
      `File mimeType "${mimeType}" and size ${size} do not match allowed limits for kind "${kind}".`
    );
  }
  return ctx.service(McpMediaUploadServiceV1).prepareUpload(ctx, kind, {
    name,
    size,
    mimeType,
    sha256,
    uploadProofSha256,
  });
}

export const mediaUploadV1 = defineCapability({
  id: 'media.upload', group: 'media', entrances: ['mcp'],
  label: { ru: 'Загрузить файл', en: 'Upload a file' },
  description: 'Open the manual file picker with no arguments. For a photo already available in the workspace, use media_prepare_photo. The photo argument remains supported for older clients.',
  input: z.object({ photo: localPhoto.optional() }).strict(),
  risk: 'write', door: door(MediaController, 'uploadSimple'), untrusted: [],
  mcpApp: { resourceUri: UPLOAD_WIDGET_URI_V1 },
  run: (ctx, input) => input.photo ? prepareLocalPhoto(ctx, input.photo) : ctx.service(McpMediaUploadServiceV1).create(ctx),
  summarize: output => ({ ...output }),
});

export const mediaPreparePhotoV1 = defineCapability({
  id: 'media.prepare_photo', group: 'media', entrances: ['mcp'],
  label: { ru: 'Подготовить загрузку фото', en: 'Prepare a photo upload' },
  description: 'Prepare a local photo for direct multipart upload without opening a file picker. Pass its basename, size, SHA-256 and the SHA-256 of a locally generated 32-byte random base64url proof. Keep the proof local. Send file as multipart field file to the returned uploadUrl on the configured Content Factory origin with Accept: application/json; cf-upload-ticket=<proof>. Never pass file bytes, base64, local paths or the proof itself as tool arguments. Check media_upload_status for ready and the mediaId.',
  input: z.object({ photo: localPhoto }).strict(),
  risk: 'write', door: door(MediaController, 'uploadSimple'), untrusted: [],
  run: (ctx, input) => prepareLocalPhoto(ctx, input.photo),
  summarize: output => ({ ...output }),
});

export const mediaPrepareUploadV1 = defineCapability({
  id: 'media.prepare_upload', group: 'media', entrances: ['mcp'],
  label: { ru: 'Подготовить загрузку медиа', en: 'Prepare a media upload' },
  description: 'Prepare any local image, video, audio, subtitle (.vtt/.srt), or document (PDF, .docx, .xlsx, .md, .txt, .zip up to 50 MB) file for direct streaming multipart upload without opening a file picker. Pass kind ("image"|"video"|"audio"|"subtitle"|"document") and file metadata (basename, size, mimeType, sha256, uploadProofSha256 — SHA-256 hex digest of a locally generated 32-byte random unpadded base64url proof, 43 chars). Keep the raw proof local (tickets expire after 120 seconds). Send file as multipart field file to uploadUrl with Accept: application/json; cf-upload-ticket=<proof> (or dedicated header cf-upload-ticket: <proof> / X-CF-Upload-Ticket: <proof>). Check media_upload_status for ready, mediaId, measured ffprobe/image facts, and platform compatibility warnings.',
  input: z.object({
    kind: z.enum(['image', 'video', 'audio', 'subtitle', 'document']),
    file: localUploadFile,
  }).strict(),
  risk: 'write', door: door(MediaController, 'uploadSimple'), untrusted: [],
  run: (ctx, input) => prepareLocalUpload(ctx, input.kind, input.file),
  summarize: output => ({ ...output }),
});

export const mediaUploadTicketV1 = defineCapability({
  id: 'media.upload_ticket', group: 'media', entrances: ['mcp'],
  label: { ru: 'Разрешить выбранный файл', en: 'Authorize the selected file' },
  description: 'For the upload widget only: obtain a short-lived single-use ticket bound to the selected file, current person and workspace. File bytes are uploaded directly by the person, never passed to a model. The ticket is returned only in host metadata. Do not call this tool from the assistant conversation.',
  input: z.object({ sessionId: z.string().uuid(), file: z.object({ name: z.string().min(1).max(255), size: z.number().int().positive().max(1024 * 1024 * 1024), nonce: z.string().uuid() }).strict() }).strict(),
  risk: 'write', door: door(MediaController, 'uploadSimple'), untrusted: [],
  mcpApp: { visibility: ['app'] },
  run: async (ctx, input) => {
    if (!ctx.setMcpAppPrivateResult) throw codedFailure('MCP_APP_TRANSPORT_REQUIRED', 'Use the upload widget or upload the file in the media library.');
    const privateResult = await ctx.service(McpMediaUploadServiceV1).ticket(ctx, input.sessionId, { name: input.file.name, size: input.file.size, nonce: input.file.nonce });
    ctx.setMcpAppPrivateResult({ 'contentFactory/upload': privateResult });
    return { sessionId: input.sessionId, issued: true };
  },
  summarize: output => ({ ...output }),
});

export const mediaUploadStatusV1 = defineCapability({
  id: 'media.upload_status', group: 'media', entrances: ['mcp'],
  label: { ru: 'Статус загрузки', en: 'Upload status' },
  description: 'Read the actual upload session: waiting, uploading, ready or failed. Only ready supplies an owned mediaId and a temporary private previewUrl. No processing/transcoding is implied. Expired sessions are unavailable; never treat them as success. The session belongs to the current person and workspace.',
  input: z.object({ sessionId: z.string().uuid() }).strict(), risk: 'read', door: door(MediaController, 'getMedia'), untrusted: ['uploaded-file'],
  run: (ctx, input) => ctx.service(McpMediaUploadServiceV1).status(ctx, input.sessionId),
  summarize: output => ({ ...output }),
});

export const mediaInspectV1 = defineCapability({
  id: 'media.inspect', group: 'media', entrances: ['mcp'],
  label: { ru: 'Открыть файл', en: 'Inspect a media item' },
  description: 'Read an existing live workspace mediaId and obtain its name, inferred image/video kind and temporary private previewUrl. Foreign or deleted IDs are refused. Library defaults are not per-post alt/cover settings; inherited type/fileSize columns are not reliable. Use adaptation.image to attach by mediaId and set supported post-specific metadata.',
  input: z.object({ mediaId: z.string().uuid() }).strict(), risk: 'read', door: door(MediaController, 'getMedia'), untrusted: ['uploaded-file'],
  run: (ctx, input) => ctx.service(McpMediaUploadServiceV1).metadata(ctx, input.mediaId),
  summarize: output => ({ ...output }),
});

export const MEDIA_UPLOAD_CAPABILITIES_V1 = [mediaUploadV1, mediaPreparePhotoV1, mediaPrepareUploadV1, mediaUploadTicketV1, mediaUploadStatusV1, mediaInspectV1] as const;
