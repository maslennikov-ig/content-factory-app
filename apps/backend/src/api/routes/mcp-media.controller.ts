import { BadRequestException, CallHandler, Controller, ExecutionContext, Get, Head, HttpException, Injectable, NestInterceptor, NotFoundException, Optional, Param, Post, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import type { Request, Response } from 'express';
import { defer, lastValueFrom } from 'rxjs';
import { pipeline } from 'node:stream/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import multer, { diskStorage } from 'multer';
import { McpMediaUploadServiceV1 } from '@contentfactory/nestjs-libraries/chat/media/mcp-media-upload.service.v1';
import { MediaPullUrlServiceV1 } from '@contentfactory/nestjs-libraries/chat/media/media-pull-url.service.v1';
import { UnsatisfiableLocalMediaRange } from '@contentfactory/helpers/utils/media.source';

type Bound = Awaited<ReturnType<McpMediaUploadServiceV1['claim']>>;
type UploadRequest = Request & { mcpUpload?: Bound };

const firstHeaderValue = (value: string | string[] | undefined): string =>
  (Array.isArray(value) ? value[0] : value || '').trim();

/**
 * Extract the upload ticket proof from dedicated headers (`cf-upload-ticket` /
 * `x-cf-upload-ticket`) or the CORS-safelisted `Accept` parameter
 * (`Accept: application/json; cf-upload-ticket=<proof>`).
 */
export function extractUploadTicketFromHeaders(
  headers: Record<string, string | string[] | undefined>
): string | undefined {
  const direct =
    firstHeaderValue(headers['cf-upload-ticket']) ||
    firstHeaderValue(headers['x-cf-upload-ticket']);
  if (direct) return direct;

  const accept = firstHeaderValue(headers['accept']);
  if (!accept) return undefined;
  const match = /(?:^|;)\s*cf-upload-ticket=(?:"([^"]*)"|([^;,]*))(?:\s*(?:;|,|$))/i.exec(
    accept
  );
  const fromAccept = (match?.[1] || match?.[2] || '').trim();
  return fromAccept || undefined;
}

@Injectable()
export class McpMediaTicketInterceptorV1 implements NestInterceptor {
  constructor(private readonly uploads: McpMediaUploadServiceV1) {}
  async intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest<UploadRequest>();
    const res = context.switchToHttp().getResponse<Response>();
    req.setTimeout?.(610_000);
    res.setTimeout?.(610_000);
    // Accept is CORS-safelisted; dedicated cf-upload-ticket / X-CF-Upload-Ticket
    // headers are also supported for non-browser CLI/MCP upload clients.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'private, no-store');
    const ticket = extractUploadTicketFromHeaders(req.headers);
    const bound = await this.uploads.claim(ticket);
    req.mcpUpload = bound;
    let directory: string;
    try { directory = await mkdtemp(join(tmpdir(), 'cf-mcp-upload-')); }
    catch (error) { await this.uploads.failed(bound); throw error; }
    const cleanup = () => rm(directory, { recursive: true, force: true });
    const aborted = () => {
      void this.uploads.failed(bound).catch(() => undefined);
      void cleanup().catch(() => undefined);
    };
    req.once('aborted', aborted);
    // Private disk spool, with a parser ceiling bound to this selected file.
    // The browser never supplies this path; no complete video enters memory.
    const parse = multer({
      storage: diskStorage({ destination: directory, filename: (_req, _file, callback) => callback(null, 'incoming') }),
      limits: { fileSize: bound.file.size, files: 1, fields: 0, parts: 2 },
    }).single('file');
    return defer(async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          if (req.aborted) return reject(new BadRequestException('Upload interrupted'));
          const interrupted = () => reject(new BadRequestException('Upload interrupted'));
          req.once('aborted', interrupted);
          parse(req, res, error => {
            req.off('aborted', interrupted);
            error ? reject(error) : resolve();
          });
        });
        return await lastValueFrom(next.handle());
      } catch (error) {
        await this.uploads.failed(bound);
        if (error instanceof multer.MulterError) throw new BadRequestException('Invalid file upload');
        throw error;
      } finally {
        req.off('aborted', aborted);
        await cleanup();
      }
    });
  }
}

/** Ticket transport: shared capability admission plus live membership checks. */
@Controller('/mcp-media')
export class McpMediaControllerV1 {
  constructor(
    private readonly uploads: McpMediaUploadServiceV1,
    @Optional() private readonly pullUrls?: MediaPullUrlServiceV1
  ) {}

  @Post('/upload')
  @UseInterceptors(McpMediaTicketInterceptorV1)
  upload(@Req() req: UploadRequest, @UploadedFile() file: Express.Multer.File) {
    return this.uploads.upload(req.mcpUpload!, file);
  }

  @Head('/pull/:token/:filename')
  async pullHead(@Param('token') token: string, @Res() res: Response, @Req() req: Request) {
    if (!this.pullUrls) throw new NotFoundException();
    const abort = new AbortController();
    const onAbort = () => { if (!res.writableFinished) abort.abort(); };
    req.once('aborted', onAbort);
    res.once('close', onAbort);
    let source: Awaited<ReturnType<MediaPullUrlServiceV1['openPullMedia']>> | undefined;
    try {
      source = await this.pullUrls.openPullMedia(token, { signal: abort.signal, headOnly: true });
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', source.contentType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Accept-Ranges', 'bytes');
      if (source.size !== undefined) res.setHeader('Content-Length', source.size);
      res.status(200).end();
    } finally {
      await source?.close();
      req.off('aborted', onAbort);
      res.off('close', onAbort);
    }
  }

  @Get('/pull/:token/:filename')
  async pull(@Param('token') token: string, @Res() res: Response, @Req() req: Request) {
    if (!this.pullUrls) throw new NotFoundException();
    await this.streamOwnedSource(
      res,
      req,
      (signal, range) => this.pullUrls!.openPullMedia(token, { signal, range })
    );
  }

  @Get('/preview/:token')
  async preview(@Param('token') token: string, @Res() res: Response, @Req() req: Request) {
    await this.streamOwnedSource(
      res,
      req,
      (signal, range) => this.uploads.preview(token, { signal, range })
    );
  }

  private async streamOwnedSource(
    res: Response,
    req: Request,
    open: (signal: AbortSignal, range?: string) => Promise<Awaited<ReturnType<McpMediaUploadServiceV1['preview']>>>
  ) {
    const abort = new AbortController();
    const onAbort = () => { if (!res.writableFinished) abort.abort(); };
    req.once('aborted', onAbort);
    res.once('close', onAbort);
    let source: Awaited<ReturnType<McpMediaUploadServiceV1['preview']>> | undefined;
    try {
      source = await open(abort.signal, req.headers.range);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', source.contentType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Accept-Ranges', 'bytes');
      if (source.status === 206) res.status(206);
      if (source.contentRange) res.setHeader('Content-Range', source.contentRange);
      if (source.size !== undefined) res.setHeader('Content-Length', source.size);
      await pipeline(source.stream, res, { signal: abort.signal });
    } catch (error) {
      if (error instanceof Error && error.message === 'MEDIA_RANGE_INVALID' && !res.headersSent) {
        res.setHeader('Cache-Control', 'private, no-store');
        if (error instanceof UnsatisfiableLocalMediaRange) {
          res.setHeader('Content-Range', `bytes */${error.size}`);
        }
        throw new HttpException({ code: 'media_range_invalid', message: 'Requested range is not satisfiable' }, 416);
      }
      throw error;
    } finally {
      await source?.close();
      req.off('aborted', onAbort);
      res.off('close', onAbort);
    }
  }
}
