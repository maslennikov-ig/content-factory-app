import { PostActivityV110 } from './activities/post.activity.v110';
import { HggPilotStageActivityV1 } from './activities/hgg-pilot-stage.activity.v1';
import {LocalCompositionActivityV2} from './activities/local-composition.activity.v2';
import { VideoProductionActivityV1 } from './activities/video-production.activity.v1';
import { PostActivityV109 } from './activities/post.activity.v109';
import { SocialFactoryModule } from '@contentfactory/nestjs-libraries/content-intelligence/social-factory/social-factory.module';
import { VideoSubscriptionActivityV1 } from './activities/video-subscription.activity.v1';
import { Module } from '@nestjs/common';
import { PostActivity } from '@contentfactory/orchestrator/activities/post.activity';
import { PostActivityV106 } from '@contentfactory/orchestrator/activities/post.activity.v106';
import { PostActivityV107 } from '@contentfactory/orchestrator/activities/post.activity.v107';
import { PostActivityV108 } from '@contentfactory/orchestrator/activities/post.activity.v108';
import { getTemporalModule } from '@contentfactory/nestjs-libraries/temporal/temporal.module';
import { DatabaseModule } from '@contentfactory/nestjs-libraries/database/prisma/database.module';
import { AutopostActivity } from '@contentfactory/orchestrator/activities/autopost.activity';
import { AutopostDraftV2Activity } from '@contentfactory/orchestrator/activities/autopost-draft-v2.activity';
import { EmailActivity } from '@contentfactory/orchestrator/activities/email.activity';
import { EmailActivityV2 } from '@contentfactory/orchestrator/activities/email.activity.v2';
import { IntegrationsActivity } from '@contentfactory/orchestrator/activities/integrations.activity';
import { HealthController } from '@contentfactory/orchestrator/health.controller';
import { WorkerReadinessService } from './worker-readiness.service';
import { AnalyticsActivityV1 } from '@contentfactory/orchestrator/activities/analytics.activity.v1';
import { PostMetricsSyncActivityV1 } from './activities/post.metrics.sync.activity.v1';
import { AudienceCommentsActivityV1 } from './activities/audience-comments.activity.v1';
import { AudienceCommentsModule } from '@contentfactory/nestjs-libraries/audience-comments/audience-comments.module';
import { AnalyticsResultsModule } from '@contentfactory/nestjs-libraries/analytics-results/analytics-results.module';
import { NewsletterActivityV1 } from '@contentfactory/orchestrator/activities/newsletter.activity.v1';
import { ContentLeadCheckActivity } from '@contentfactory/orchestrator/activities/content-lead-check.activity';

import { VideoModule } from '@contentfactory/nestjs-libraries/videos/video.module';
import { VideoGenerationActivityV1 } from './activities/video-generation.activity.v1';

const activities = [
  PostActivityV110,
  LocalCompositionActivityV2,
  HggPilotStageActivityV1,
  VideoProductionActivityV1,
  PostActivityV109,
  VideoSubscriptionActivityV1,
  VideoGenerationActivityV1,
  PostActivity,
  PostActivityV106,
  PostActivityV107,
  PostActivityV108,
  AutopostActivity,
  AutopostDraftV2Activity,
  EmailActivity,
  EmailActivityV2,
  IntegrationsActivity,
  AnalyticsActivityV1,
  PostMetricsSyncActivityV1,
  AudienceCommentsActivityV1,
  NewsletterActivityV1,
  ContentLeadCheckActivity,
];
@Module({
  imports: [
    DatabaseModule,
    AnalyticsResultsModule,
    AudienceCommentsModule,
    SocialFactoryModule,
    VideoModule,
    getTemporalModule(true, require.resolve('./workflows'), activities),
  ],
  controllers: [HealthController],
  providers: [...activities, WorkerReadinessService],
  get exports() {
    return [...this.providers, ...this.imports];
  },
})
export class AppModule {}
