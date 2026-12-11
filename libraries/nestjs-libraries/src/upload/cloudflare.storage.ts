import { openDiskUploadV1, type DiskUploadFileV1, type DiskUploadResultV1 } from './disk.upload.v1';
import {
  detectUploadedFileTypeBuffer,
  DOCX_MIME,
  XLSX_MIME,
} from './document-sniff.v1';
import { randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import 'multer';
import { makeId } from '@contentfactory/nestjs-libraries/services/make.is';
import mime from 'mime-types';
// @ts-ignore
import { getExtension } from 'mime';
import { IUploadProvider } from './upload.interface';
import axios from 'axios';
import { isSafePublicHttpsUrl } from '@contentfactory/nestjs-libraries/dtos/webhooks/webhook.url.validator';
import { ssrfSafeDispatcher } from '@contentfactory/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { parseDataUrl } from '@contentfactory/nestjs-libraries/upload/data.url';
import { readMediaSource } from '@contentfactory/helpers/utils/media.source';
import { MAX_IMAGE_UPLOAD_SIZE } from './upload.limits';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { fromBuffer } = require('file-type');

const ALLOWED_MIME_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/tiff',
  'video/mp4',
  'video/quicktime',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/vnd.wave',
  'audio/ogg',
  'audio/opus',
  'audio/webm',
  'text/vtt',
  'application/x-subrip',
  'application/pdf',
  DOCX_MIME,
  XLSX_MIME,
  'text/markdown',
  'text/plain',
  'application/zip',
]);

class CloudflareStorage implements IUploadProvider {
  private _client: S3Client;

  constructor(
    accountID: string,
    accessKey: string,
    secretKey: string,
    private region: string,
    private _bucketName: string,
    private _uploadUrl: string
  ) {
    this._client = new S3Client({
      endpoint: `https://${accountID}.r2.cloudflarestorage.com`,
      region,
      credentials: {
        accessKeyId: accessKey,
        secretAccessKey: secretKey,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });

    this._client.middlewareStack.add(
      (next) =>
        async (args): Promise<any> => {
          const request = args.request as RequestInit;

          // Remove checksum headers
          const headers = request.headers as Record<string, string>;
          delete headers['x-amz-checksum-crc32'];
          delete headers['x-amz-checksum-crc32c'];
          delete headers['x-amz-checksum-sha1'];
          delete headers['x-amz-checksum-sha256'];
          request.headers = headers;

          Object.entries(request.headers).forEach(
            // @ts-ignore
            ([key, value]: [string, string]): void => {
              if (!request.headers) {
                request.headers = {};
              }
              (request.headers as Record<string, string>)[key] = value;
            }
          );

          return next(args);
        },
      { step: 'build', name: 'customHeaders' }
    );
  }

  async uploadSimple(path: string) {
    const dataUrl = path.startsWith('data:') ? parseDataUrl(path) : null;

    let body: Buffer;
    if (dataUrl) {
      body = dataUrl.buffer;
    } else {
      const media = await readMediaSource(path, { maxBytes: MAX_IMAGE_UPLOAD_SIZE });
      try { const chunks: Buffer[] = []; for await (const chunk of media.stream) chunks.push(Buffer.from(chunk)); body = Buffer.concat(chunks); }
      finally { media.close(); }
    }
    const detected = await fromBuffer(body);
    if (!detected || !ALLOWED_MIME_TYPES.has(detected.mime)) {
      throw new Error('Unsupported file type.');
    }
    const extension = detected.ext;
    const safeContentType = detected.mime;
    const id = makeId(10);

    const params = {
      Bucket: this._bucketName,
      Key: `${id}.${extension}`,
      Body: body,
      ContentType: safeContentType,
      ChecksumMode: 'DISABLED',
    };

    const command = new PutObjectCommand({ ...params });
    await this._client.send(command);

    return `${this._uploadUrl}/${id}.${extension}`;
  }

  async uploadFile(file: Express.Multer.File): Promise<any> {
    try {
      const detected = await detectUploadedFileTypeBuffer(
        file.buffer,
        file.originalname,
        file.mimetype
      );
      if (!detected || !ALLOWED_MIME_TYPES.has(detected.mime)) {
        throw new Error('Unsupported file type.');
      }
      const id = makeId(10);
      const extension = detected.ext;
      const safeContentType = detected.mime;

      // Create the PutObjectCommand to upload the file to Cloudflare R2
      const command = new PutObjectCommand({
        Bucket: this._bucketName,
        ACL: 'public-read',
        Key: `${id}.${extension}`,
        Body: file.buffer,
        ContentType: safeContentType,
      });

      await this._client.send(command);

      return {
        filename: `${id}.${extension}`,
        mimetype: file.mimetype,
        size: file.size,
        buffer: file.buffer,
        originalname: `${id}.${extension}`,
        fieldname: 'file',
        path: `${this._uploadUrl}/${id}.${extension}`,
        destination: `${this._uploadUrl}/${id}.${extension}`,
        encoding: '7bit',
        stream: file.buffer as any,
      };
    } catch (err) {
      console.error('Error uploading file to Cloudflare R2:', err);
      throw err;
    }
  }

  async uploadFileFromDiskV1(input: DiskUploadFileV1): Promise<DiskUploadResultV1> {
    const source = await openDiskUploadV1(input);
    try {
      const filename = `${randomUUID().replace(/-/g,'')}.${source.extension}`;
      await this._client.send(new PutObjectCommand({
        Bucket:this._bucketName, ACL:'public-read', Key:filename,
        Body:source.stream, ContentLength:source.size, ContentType:source.mimetype,
      }));
      await source.assertUnchanged();
      return {filename,originalname:filename,path:`${this._uploadUrl}/${filename}`,mimetype:source.mimetype};
    } finally { await source.close(); }
  }

  async removeFile(filePath: string): Promise<void> {
    // Inspect raw paths before URL normalisation can erase ../ or encoded dot segments.
    const uploadLocation = (value: string) => {
      if (typeof value !== 'string' || /[\\\u0000-\u0020\u007f]/.test(value)) {
        throw new Error('Invalid Cloudflare upload location.');
      }
      const parts = /^https:\/\/([^/?#]+)(\/[^?#]*)?$/i.exec(value);
      const path = parts?.[2] ?? '';
      if (!parts || parts[1].includes('@') || path.includes('%') ||
          path.split('/').some(segment => segment === '.' || segment === '..')) {
        throw new Error('Invalid Cloudflare upload location.');
      }
      return { url: new URL(value), path };
    };

    if (typeof this._bucketName !== 'string' || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(this._bucketName)) {
      throw new Error('Invalid Cloudflare storage bucket.');
    }
    const base = uploadLocation(this._uploadUrl);
    const target = uploadLocation(filePath);
    // Upload methods append "/key" verbatim, including when the configured base ends in "/".
    const prefix = `${base.path}/`;
    if (target.url.origin !== base.url.origin || !target.path.startsWith(prefix)) {
      throw new Error('Cloudflare deletion target is outside the configured upload location.');
    }
    const key = target.path.slice(prefix.length);
    if (!key || key.length > 1024 || !key.split('/').every(segment => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(segment))) {
      throw new Error('Invalid Cloudflare object key.');
    }
    await this._client.send(new DeleteObjectCommand({ Bucket: this._bucketName, Key: key }));
  }
}

export { CloudflareStorage };
export default CloudflareStorage;
