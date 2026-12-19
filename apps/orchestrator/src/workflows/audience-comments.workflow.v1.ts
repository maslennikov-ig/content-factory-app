import { proxyActivities } from '@temporalio/workflow';
import type { AudienceCommentsActivityV1 } from '@contentfactory/orchestrator/activities/audience-comments.activity.v1';

const {
  syncDueAudienceCommentsV1,
  syncChannelAudienceCommentsV1,
  processDueAutoRepliesV1,
  sendAudienceCommentsDigestsV1,
  sendAudienceCommentsDigestsV2,
} = proxyActivities<AudienceCommentsActivityV1>({
  startToCloseTimeout: '20 minutes',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 2,
    initialInterval: '1 minute',
  },
});

export async function audienceCommentsScheduledSyncWorkflowV1() {
  const syncResult = await syncDueAudienceCommentsV1();
  const autoReplyResult = await processDueAutoRepliesV1();
  return { syncResult, autoReplyResult };
}

export async function audienceCommentsChannelSyncWorkflowV1(input: {
  organizationId: string;
  integrationId: string;
  isBackfill?: boolean;
}) {
  return syncChannelAudienceCommentsV1(input);
}

export async function audienceCommentsDigestWorkflowV1() {
  return sendAudienceCommentsDigestsV1();
}

export async function audienceCommentsDigestWorkflowV2() {
  return sendAudienceCommentsDigestsV2();
}
