import { Injectable, NotFoundException } from '@nestjs/common';
import { MediaService } from '@contentfactory/nestjs-libraries/database/prisma/media/media.service';
import { verifyMediaPullTokenV1 } from './media-pull-url.v1';

@Injectable()
export class MediaPullUrlServiceV1 {
  constructor(private readonly media: MediaService) {}

  async openPullMedia(
    token: string,
    options: { signal?: AbortSignal; range?: string; headOnly?: boolean } = {}
  ) {
    const scope = verifyMediaPullTokenV1(token);
    if (!scope) throw new NotFoundException();
    return this.media.openOwnedMediaV1(scope.organizationId, scope.mediaId, {
      signal: options.signal,
      range: options.range,
      localMetadataOnly: options.headOnly,
    });
  }
}
