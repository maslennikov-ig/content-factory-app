import { Global, Module } from '@nestjs/common';
import { AudienceCommentsRepository } from './audience-comments.repository';
import { CommentProviderRegistry } from './providers/comment-provider.registry';
import { AudienceCommentsPolicyService } from './audience-comments-policy.service';
import { AudienceCommentsContextService } from './audience-comments-context.service';
import { AudienceCommentsAiService } from './audience-comments-ai.service';
import { AudienceCommentsLearningService } from './audience-comments-learning.service';
import { AudienceCommentsInsightsService } from './audience-comments-insights.service';
import { AudienceCommentsDeliveryService } from './audience-comments-delivery.service';
import { AudienceCommentsSyncService } from './audience-comments-sync.service';
import { AudienceCommentsTelegramService } from './telegram/audience-comments-telegram.service';

@Global()
@Module({
  providers: [
    AudienceCommentsRepository,
    CommentProviderRegistry,
    AudienceCommentsPolicyService,
    AudienceCommentsContextService,
    AudienceCommentsAiService,
    AudienceCommentsLearningService,
    AudienceCommentsInsightsService,
    AudienceCommentsDeliveryService,
    AudienceCommentsSyncService,
    AudienceCommentsTelegramService,
  ],
  exports: [
    AudienceCommentsRepository,
    CommentProviderRegistry,
    AudienceCommentsPolicyService,
    AudienceCommentsContextService,
    AudienceCommentsAiService,
    AudienceCommentsLearningService,
    AudienceCommentsInsightsService,
    AudienceCommentsDeliveryService,
    AudienceCommentsSyncService,
    AudienceCommentsTelegramService,
  ],
})
export class AudienceCommentsModule {}
