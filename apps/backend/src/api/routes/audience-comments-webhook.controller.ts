import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  Body,
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Logger,
  Optional,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { TemporalService } from 'nestjs-temporal-core';
import { PrismaService } from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';

export function verifyMetaWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  appSecret: string | undefined
): boolean {
  if (!appSecret || typeof signatureHeader !== 'string' || !signatureHeader)
    return false;
  const expected = `sha256=${createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex')}`;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function verifyVkWebhookSecret(
  receivedSecret: string | undefined,
  expectedSecret: string | undefined
): boolean {
  if (!expectedSecret || typeof receivedSecret !== 'string' || !receivedSecret)
    return false;
  const a = Buffer.from(expectedSecret, 'utf8');
  const b = Buffer.from(receivedSecret, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const VK_COMMENT_EVENTS = new Set([
  'wall_reply_new',
  'wall_reply_edit',
  'wall_reply_delete',
  'wall_reply_restore',
  'video_comment_new',
  'video_comment_edit',
  'video_comment_delete',
  'video_comment_restore',
]);

type WebhookCommentProvider =
  | 'facebook'
  | 'instagram'
  | 'instagram-standalone'
  | 'vk';

function parseAccountId(value: unknown): string | null {
  if (
    typeof value !== 'string' &&
    !(typeof value === 'number' && Number.isSafeInteger(value))
  )
    return null;
  const id = String(value);
  return /^[1-9]\d{0,31}$/.test(id) ? id : null;
}

/**
 * Unauthenticated inbound webhooks for provider-native comment events (Meta + VK).
 * Mounted OUTSIDE AuthMiddleware; every POST verifies provider cryptographic signatures/secrets.
 */
@ApiTags('Audience Comments Webhooks')
@Controller('/webhooks/comments')
export class AudienceCommentsWebhookController {
  private readonly logger = new Logger(AudienceCommentsWebhookController.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly temporal?: TemporalService
  ) {}

  private async enqueueChannelSync(
    providerIdentifiers: WebhookCommentProvider[],
    internalIds: string[]
  ): Promise<void> {
    if (!providerIdentifiers.length || !internalIds.length) return;
    try {
      const client = this.temporal?.client.getRawClient();
      if (!client?.workflow) return;

      // This verified provider account lookup resolves the workspaces from our
      // own connected integrations. A webhook never carries a trusted tenant,
      // an integration ID, a credential, or any data to insert into the inbox.
      const channels = await this.prisma.integration.findMany({
        where: {
          providerIdentifier: { in: providerIdentifiers },
          internalId: { in: [...new Set(internalIds)] },
          deletedAt: null,
          disabled: false,
          refreshNeeded: false,
          inBetweenSteps: false,
          token: { not: '' },
        },
        select: { id: true, organizationId: true },
      });

      const now = Date.now();
      // Use Temporal's shared identity to collapse repeated notifications even
      // when different backend replicas receive the same provider burst.
      const minute = Math.floor(now / 60_000);
      await client.withDeadline(now + 3_000, async () => {
        await Promise.all(
          channels.map(async ({ organizationId, id }) => {
            try {
              await client.workflow.start(
                'audienceCommentsChannelSyncWorkflowV1',
                {
                  workflowId: `audience-comments-webhook-v1:${organizationId}:${id}:${minute}`,
                  taskQueue: 'main',
                  args: [{ organizationId, integrationId: id }],
                  workflowIdConflictPolicy: 'USE_EXISTING',
                  workflowIdReusePolicy: 'REJECT_DUPLICATE',
                }
              );
            } catch (error) {
              if (!(error instanceof WorkflowExecutionAlreadyStartedError)) {
                this.logger.warn(
                  'Audience comments webhook sync dispatch unavailable; polling will recover.'
                );
              }
            }
          })
        );
      });
    } catch {
      // A verified callback is just a wake-up hint. Never persist or expose
      // its payload on this public route, and leave recovery to normal polling.
      this.logger.warn(
        'Audience comments webhook sync unavailable; polling will recover.'
      );
    }
  }

  @Get('/meta')
  verifyMetaChallenge(
    @Query('hub.mode') mode?: string,
    @Query('hub.verify_token') token?: string,
    @Query('hub.challenge') challenge?: string
  ) {
    const expected = process.env.META_WEBHOOK_VERIFY_TOKEN;
    if (!expected || mode !== 'subscribe' || token !== expected) {
      throw new ForbiddenException('Неверный verify_token вебхука Meta.');
    }
    return challenge ?? '';
  }

  @Post('/meta')
  @HttpCode(200)
  async handleMetaEvent(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-hub-signature-256') signature: string | undefined
  ) {
    const payload = req.rawBody;
    if (!Buffer.isBuffer(payload)) {
      throw new ForbiddenException('Отсутствует исходное тело вебхука Meta.');
    }
    const facebookVerified = verifyMetaWebhookSignature(
      payload,
      signature,
      process.env.FACEBOOK_APP_SECRET
    );
    const instagramVerified = verifyMetaWebhookSignature(
      payload,
      signature,
      process.env.INSTAGRAM_APP_SECRET
    );
    const unifiedVerified = verifyMetaWebhookSignature(
      payload,
      signature,
      process.env.INSTAGRAM_UNIFIED_APP_SECRET
    );
    if (!facebookVerified && !instagramVerified && !unifiedVerified) {
      throw new ForbiddenException('Неверная подпись X-Hub-Signature-256.');
    }

    // Parse the signed bytes, not a second representation of the payload.
    let body: any;
    try {
      body = JSON.parse(payload.toString('utf8'));
    } catch {
      throw new BadRequestException('Неверное тело вебхука Meta.');
    }
    const entries = Array.isArray(body?.entry) ? body.entry : [];
    const providers: WebhookCommentProvider[] = [];
    if (body?.object === 'page') {
      if (!facebookVerified) {
        throw new ForbiddenException(
          'Неверная подпись вебхука Facebook Pages.'
        );
      }
      providers.push('facebook');
    }
    if (body?.object === 'instagram') {
      if (facebookVerified || unifiedVerified) providers.push('instagram');
      if (instagramVerified) providers.push('instagram-standalone');
    }
    const internalIds = entries.flatMap((entry: any) => {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      const hasComment = changes.some(
        (change: any) =>
          (body.object === 'page' &&
            change?.field === 'feed' &&
            change?.value?.item === 'comment') ||
          (body.object === 'instagram' && change?.field === 'comments')
      );
      const accountId = parseAccountId(entry?.id);
      return hasComment && accountId ? [accountId] : [];
    });
    await this.enqueueChannelSync(providers, internalIds);
    this.logger.log(
      `Accepted verified Meta comment webhook (${entries.length} entries).`
    );
    return { accepted: true, entries: entries.length };
  }

  @Post('/vk')
  @HttpCode(200)
  async handleVkEvent(@Body() body: any) {
    const expectedSecret = process.env.VK_CALLBACK_SECRET;
    if (!verifyVkWebhookSecret(body?.secret, expectedSecret)) {
      throw new ForbiddenException('Неверный secret для VK Callback API.');
    }
    if (body?.type === 'confirmation') {
      return process.env.VK_CALLBACK_CONFIRMATION_CODE ?? '';
    }
    const groupId = parseAccountId(body?.group_id);
    if (groupId && VK_COMMENT_EVENTS.has(body?.type)) {
      // VK community owners are negative IDs. An equally numbered personal
      // account must never be treated as the group receiving the callback.
      await this.enqueueChannelSync(['vk'], [`-${groupId}`]);
    }
    return 'ok';
  }
}
