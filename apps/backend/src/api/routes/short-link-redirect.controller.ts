import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { TrackedLinksService } from '@contentfactory/nestjs-libraries/analytics-results/tracked-links.service';

/**
 * First-party short/UTM link redirector (`GET /r/:code`, via `/api/r/:code` behind nginx).
 * Records ONLY an aggregated click counter + UTC day bucket on the owning organization's link:
 * - Zero IP, zero User-Agent, zero cookies, zero Referer, zero visitor fingerprint.
 */
@Controller('/r')
export class ShortLinkRedirectController {
  constructor(private readonly trackedLinks: TrackedLinksService) {}

  @Get('/:code')
  async redirectByCode(
    @Param('code') code: string,
    @Res() res: Response
  ) {
    const resolved = await this.trackedLinks.resolveAndRecordRedirect(code);
    if (!resolved) {
      throw new NotFoundException('Short link not found');
    }
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return res.redirect(302, resolved.targetUrl);
  }
}
