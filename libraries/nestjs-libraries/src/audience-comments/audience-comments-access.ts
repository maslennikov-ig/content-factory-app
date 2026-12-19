import type { Integration } from '@prisma/client';
import type { RefreshIntegrationService } from '@contentfactory/nestjs-libraries/integrations/refresh.integration.service';
import { needsPrePublishTokenRefresh } from '@contentfactory/nestjs-libraries/integrations/social/oauth-refresh-capability';

/** Reuse the channel's normal OAuth renewal, never retry a social mutation. */
export class AudienceCommentsAccess {
  private readonly pending = new Map<string, Promise<string | null>>();

  constructor(private readonly sessions: RefreshIntegrationService) {}

  async tokenFor(channel: Integration): Promise<string | null> {
    if (channel.deletedAt || channel.disabled || channel.refreshNeeded || channel.inBetweenSteps) {
      return null;
    }
    if (!needsPrePublishTokenRefresh(channel)) return channel.token;
    const key = JSON.stringify([channel.organizationId, channel.id]);
    const active = this.pending.get(key);
    if (active) return active;

    const renewal = this.sessions.refresh(channel, '', { silent: true })
      .then((result) => (result && result.accessToken) || null)
      .catch(() => null)
      .finally(() => this.pending.delete(key));
    this.pending.set(key, renewal);
    return renewal;
  }
}
