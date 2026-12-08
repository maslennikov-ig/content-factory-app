import { Global, Injectable, Module, OnModuleInit } from '@nestjs/common';
import { ScheduleAlreadyRunning } from '@temporalio/client';
import { TemporalService } from 'nestjs-temporal-core';

export const postMetricsAdaptiveSyncScheduleIdV1 =
  'post-metrics-adaptive-sync-v1';

const scheduleSpec = {
  calendars: [
    { hour: 1, minute: 30 },
    { hour: 5, minute: 30 },
    { hour: 9, minute: 30 },
    { hour: 13, minute: 30 },
    { hour: 17, minute: 30 },
    { hour: 21, minute: 30 },
  ],
  timezone: 'UTC',
};

const scheduleAction = {
  type: 'startWorkflow',
  workflowType: 'postMetricsScheduledSyncWorkflowV1',
  taskQueue: 'main',
  args: [],
} as const;

const schedulePolicies = {
  overlap: 'SKIP',
  catchupWindow: '12 hours',
  pauseOnFailure: false,
} as const;

@Injectable()
export class PostMetricsScheduleRegisterV1 implements OnModuleInit {
  constructor(private readonly temporal: TemporalService) {}

  async onModuleInit() {
    if (!process.env.RUN_CRON) return;

    const schedule = this.temporal.client.getRawClient().schedule;
    try {
      await schedule.create({
        scheduleId: postMetricsAdaptiveSyncScheduleIdV1,
        spec: scheduleSpec,
        action: scheduleAction,
        policies: schedulePolicies,
      });
      return;
    } catch (error) {
      if (!(error instanceof ScheduleAlreadyRunning)) {
        throw error;
      }
    }

    await schedule
      .getHandle(postMetricsAdaptiveSyncScheduleIdV1)
      .update((previous) => ({
        ...previous,
        spec: scheduleSpec,
        action: scheduleAction,
        policies: schedulePolicies,
      }));
  }
}

@Global()
@Module({
  providers: [PostMetricsScheduleRegisterV1],
  exports: [PostMetricsScheduleRegisterV1],
})
export class PostMetricsScheduleRegisterModuleV1 {}
