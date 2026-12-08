import { proxyActivities } from '@temporalio/workflow';
import type { PostMetricsSyncActivityV1 } from '@contentfactory/orchestrator/activities/post.metrics.sync.activity.v1';

const { syncDuePostMetricsV1, backfillChannelPostsV1 } =
  proxyActivities<PostMetricsSyncActivityV1>({
    startToCloseTimeout: '25 minutes',
    retry: {
      maximumAttempts: 3,
      backoffCoefficient: 2,
      initialInterval: '1 minute',
    },
  });

/**
 * Scheduled adaptive post metrics & external post import workflow (ADR-0003 versioned contract).
 * Does not replace or mutate `integrationAnalyticsSnapshotWorkflowV1`.
 */
export async function postMetricsScheduledSyncWorkflowV1() {
  return syncDuePostMetricsV1();
}

/**
 * Triggered when a workspace connects a social channel so the user sees live post analytics immediately.
 */
export async function channelInitialBackfillWorkflowV1(input: {
  organizationId: string;
  integrationId: string;
}) {
  return backfillChannelPostsV1(input);
}
