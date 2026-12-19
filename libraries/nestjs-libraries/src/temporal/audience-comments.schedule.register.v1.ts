import { Global, Injectable, Module, OnModuleInit } from '@nestjs/common';
import { ScheduleAlreadyRunning } from '@temporalio/client';
import { TemporalService } from 'nestjs-temporal-core';

export const audienceCommentsSyncScheduleIdV1 = 'audience-comments-sync-v1';
export const audienceCommentsDigestScheduleIdV1 = 'audience-comments-digest-v1';

const syncSpec = {
  calendars: [
    { hour: '*' as const, minute: 5 },
    { hour: '*' as const, minute: 20 },
    { hour: '*' as const, minute: 35 },
    { hour: '*' as const, minute: 50 },
  ],
  timezone: 'UTC',
};

const syncAction = {
  type: 'startWorkflow',
  workflowType: 'audienceCommentsScheduledSyncWorkflowV1',
  taskQueue: 'main',
  args: [],
} as const;

// Reuse the schedule ID to avoid duplicate timers. Each run checks the
// workspace's delivery hour, quiet hours and durable daily receipt.
const digestAction = {
  type: 'startWorkflow',
  workflowType: 'audienceCommentsDigestWorkflowV2',
  taskQueue: 'main',
  args: [],
} as const;

const schedulePolicies = {
  overlap: 'SKIP',
  catchupWindow: '6 hours',
  pauseOnFailure: false,
} as const;

@Injectable()
export class AudienceCommentsScheduleRegisterV1 implements OnModuleInit {
  constructor(private readonly temporal: TemporalService) {}

  private async ensureSchedule(
    scheduleId: string,
    spec: typeof syncSpec,
    action: typeof syncAction | typeof digestAction
  ) {
    const schedule = this.temporal.client.getRawClient().schedule;
    try {
      await schedule.create({
        scheduleId,
        spec,
        action,
        policies: schedulePolicies,
      });
      return;
    } catch (error) {
      if (!(error instanceof ScheduleAlreadyRunning)) {
        throw error;
      }
    }

    await schedule.getHandle(scheduleId).update((previous) => ({
      ...previous,
      spec,
      action,
      policies: schedulePolicies,
    }));
  }

  async onModuleInit() {
    if (process.env.RUN_CRON !== 'true' && process.env.RUN_CRON !== '1') {
      return;
    }
    await this.ensureSchedule(audienceCommentsSyncScheduleIdV1, syncSpec, syncAction);
    await this.ensureSchedule(audienceCommentsDigestScheduleIdV1, syncSpec, digestAction);
  }
}

@Global()
@Module({
  providers: [AudienceCommentsScheduleRegisterV1],
  exports: [AudienceCommentsScheduleRegisterV1],
})
export class AudienceCommentsScheduleRegisterModuleV1 {}
