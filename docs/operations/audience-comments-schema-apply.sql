-- Аддитивные таблицы системы управления комментариями аудитории (эпик honey-lt5b6b).
-- Применять ДО переключения контейнера на новый образ с явным списком --allow-table и --single-transaction.
-- Никогда не запускать prisma db push против боевой базы (таблицы Mastra не описаны в schema.prisma).
--
-- Порядок применения:
--   1. prisma migrate diff --from-url <DATABASE_URL> --to-schema-datamodel libraries/nestjs-libraries/src/database/prisma/schema.prisma --script > /tmp/diff.sql
--   2. node scripts/operations/validate-prisma-migration-sql.cjs --mode update --diff /tmp/diff.sql --selected docs/operations/audience-comments-schema-apply.sql --allow-table AudienceCommentPolicy --allow-table AudienceCommentSyncState --allow-table AudienceCommentThread --allow-table AudienceCommentMessage --allow-table AudienceCommentDraft --allow-table AudienceCommentDelivery --allow-table AudienceCommentFeedbackEvent --allow-table AudienceCommentAuditLog
--   3. psql -v ON_ERROR_STOP=1 --single-transaction --file docs/operations/audience-comments-schema-apply.sql
CREATE TABLE "AudienceCommentPolicy" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "scopeType" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "integrationId" TEXT,
    "trackedPostId" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'MANUAL',
    "policyRevision" INTEGER NOT NULL DEFAULT 1,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "pausedAt" TIMESTAMP(3),
    "pausedByUserId" TEXT,
    "pauseReason" TEXT,
    "enabledForAutoReply" BOOLEAN NOT NULL DEFAULT false,
    "activatedAt" TIMESTAMP(3),
    "rulesJson" JSONB NOT NULL DEFAULT '{}',
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AudienceCommentPolicy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AudienceCommentSyncState" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "syncCursorJson" JSONB,
    "lastSyncStartedAt" TIMESTAMP(3),
    "lastSyncSucceededAt" TIMESTAMP(3),
    "lastSyncFailedAt" TIMESTAMP(3),
    "lastSyncStatus" TEXT NOT NULL DEFAULT 'IDLE',
    "lastErrorCode" TEXT,
    "lastErrorMessage" TEXT,
    "backoffUntil" TIMESTAMP(3),
    "backfillCompletedAt" TIMESTAMP(3),
    "initialSyncCommentCutoffAt" TIMESTAMP(3),
    "knownCommentCountByPostJson" JSONB,
    "capabilitiesJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AudienceCommentSyncState_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AudienceCommentThread" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "trackedPostId" TEXT,
    "postId" TEXT,
    "campaignId" TEXT,
    "contentPieceId" TEXT,
    "externalPostId" TEXT NOT NULL,
    "externalThreadId" TEXT NOT NULL,
    "externalPostUrl" TEXT,
    "externalThreadUrl" TEXT,
    "postTitle" TEXT,
    "postCaptionExcerpt" TEXT,
    "postThumbnailUrl" TEXT,
    "postFormat" TEXT,
    "postPublishedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "category" TEXT,
    "secondaryCategories" JSONB,
    "isPotentialLead" BOOLEAN NOT NULL DEFAULT false,
    "leadScore" DOUBLE PRECISION,
    "leadReason" TEXT,
    "sentiment" TEXT,
    "escalationReason" TEXT,
    "unread" BOOLEAN NOT NULL DEFAULT true,
    "unanswered" BOOLEAN NOT NULL DEFAULT true,
    "isHistoricalBackfill" BOOLEAN NOT NULL DEFAULT false,
    "ownerReplyCount" INTEGER NOT NULL DEFAULT 0,
    "autoReplyCount" INTEGER NOT NULL DEFAULT 0,
    "externalAuthorId" TEXT,
    "externalAuthorHandle" TEXT,
    "externalAuthorName" TEXT,
    "externalAuthorAvatarUrl" TEXT,
    "latestCommentText" TEXT,
    "latestCommentAt" TIMESTAMP(3) NOT NULL,
    "latestCommentHash" TEXT,
    "contextSnapshotJson" JSONB,
    "contextDigest" TEXT,
    "lastTriagedAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedRemoteAt" TIMESTAMP(3),
    "retentionExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AudienceCommentThread_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AudienceCommentMessage" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "externalCommentId" TEXT NOT NULL,
    "parentExternalCommentId" TEXT,
    "direction" TEXT NOT NULL,
    "authorExternalId" TEXT,
    "authorHandle" TEXT,
    "authorName" TEXT,
    "authorAvatarUrl" TEXT,
    "isChannelOwner" BOOLEAN NOT NULL DEFAULT false,
    "isBotOrAutomatedAccount" BOOLEAN NOT NULL DEFAULT false,
    "bodyText" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "language" TEXT,
    "remoteState" TEXT NOT NULL DEFAULT 'VISIBLE',
    "likeCount" INTEGER,
    "replyCount" INTEGER,
    "externalUrl" TEXT,
    "attachmentsJson" JSONB,
    "rawMetadataJson" JSONB,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "editedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AudienceCommentMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AudienceCommentDraft" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "targetExternalCommentId" TEXT NOT NULL,
    "targetCommentHash" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "suggestedText" TEXT NOT NULL,
    "currentText" TEXT NOT NULL,
    "approvedText" TEXT,
    "approvedDigest" TEXT,
    "language" TEXT,
    "triageCategory" TEXT,
    "confidence" DOUBLE PRECISION,
    "rationale" TEXT,
    "sourcesUsedJson" JSONB,
    "warningsJson" JSONB,
    "modelProvider" TEXT,
    "modelId" TEXT,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "estimatedCostUsd" DOUBLE PRECISION,
    "approvedByUserId" TEXT,
    "approvedVia" TEXT,
    "approvedAt" TIMESTAMP(3),
    "dismissedByUserId" TEXT,
    "dismissedReason" TEXT,
    "invalidatedReason" TEXT,
    "scheduledSendAt" TIMESTAMP(3),
    "telegramMessageId" TEXT,
    "telegramChatId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AudienceCommentDraft_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AudienceCommentDelivery" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "actionType" TEXT NOT NULL DEFAULT 'REPLY',
    "sentText" TEXT NOT NULL,
    "sentDigest" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "initiatedVia" TEXT NOT NULL,
    "initiatedByUserId" TEXT,
    "policyRevision" INTEGER,
    "externalReplyId" TEXT,
    "externalReplyUrl" TEXT,
    "providerErrorCode" TEXT,
    "providerErrorMessage" TEXT,
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "reconciledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AudienceCommentDelivery_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AudienceCommentFeedbackEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "draftId" TEXT,
    "eventType" TEXT NOT NULL,
    "suggestedText" TEXT,
    "finalText" TEXT,
    "editDiffSummary" TEXT,
    "editShare" DOUBLE PRECISION,
    "reason" TEXT,
    "appliedToLearning" BOOLEAN NOT NULL DEFAULT false,
    "revertedAt" TIMESTAMP(3),
    "learningRuleJson" JSONB,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AudienceCommentFeedbackEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AudienceCommentAuditLog" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "integrationId" TEXT,
    "threadId" TEXT,
    "draftId" TEXT,
    "deliveryId" TEXT,
    "action" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorUserId" TEXT,
    "detailsJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AudienceCommentAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AudienceCommentPolicy_organizationId_integrationId_idx" ON "AudienceCommentPolicy"("organizationId", "integrationId");

CREATE INDEX "AudienceCommentPolicy_organizationId_scopeType_idx" ON "AudienceCommentPolicy"("organizationId", "scopeType");

CREATE UNIQUE INDEX "AudienceCommentPolicy_organizationId_scopeKey_key" ON "AudienceCommentPolicy"("organizationId", "scopeKey");

CREATE INDEX "AudienceCommentSyncState_organizationId_platform_idx" ON "AudienceCommentSyncState"("organizationId", "platform");

CREATE INDEX "AudienceCommentSyncState_organizationId_lastSyncStatus_idx" ON "AudienceCommentSyncState"("organizationId", "lastSyncStatus");

CREATE UNIQUE INDEX "AudienceCommentSyncState_organizationId_integrationId_key" ON "AudienceCommentSyncState"("organizationId", "integrationId");

CREATE INDEX "AudienceCommentThread_organizationId_status_latestCommentAt_idx" ON "AudienceCommentThread"("organizationId", "status", "latestCommentAt");

CREATE INDEX "AudienceCommentThread_organizationId_integrationId_status_l_idx" ON "AudienceCommentThread"("organizationId", "integrationId", "status", "latestCommentAt");

CREATE INDEX "AudienceCommentThread_organizationId_platform_latestComment_idx" ON "AudienceCommentThread"("organizationId", "platform", "latestCommentAt");

CREATE INDEX "AudienceCommentThread_organizationId_isPotentialLead_latest_idx" ON "AudienceCommentThread"("organizationId", "isPotentialLead", "latestCommentAt");

CREATE INDEX "AudienceCommentThread_organizationId_unread_latestCommentAt_idx" ON "AudienceCommentThread"("organizationId", "unread", "latestCommentAt");

CREATE INDEX "AudienceCommentThread_organizationId_unanswered_latestComme_idx" ON "AudienceCommentThread"("organizationId", "unanswered", "latestCommentAt");

CREATE INDEX "AudienceCommentThread_organizationId_campaignId_idx" ON "AudienceCommentThread"("organizationId", "campaignId");

CREATE INDEX "AudienceCommentThread_organizationId_trackedPostId_idx" ON "AudienceCommentThread"("organizationId", "trackedPostId");

CREATE INDEX "AudienceCommentThread_organizationId_postId_idx" ON "AudienceCommentThread"("organizationId", "postId");

CREATE UNIQUE INDEX "AudienceCommentThread_organizationId_id_key" ON "AudienceCommentThread"("organizationId", "id");

CREATE UNIQUE INDEX "AudienceCommentThread_organizationId_integrationId_external_key" ON "AudienceCommentThread"("organizationId", "integrationId", "externalThreadId");

CREATE INDEX "AudienceCommentMessage_organizationId_threadId_publishedAt_idx" ON "AudienceCommentMessage"("organizationId", "threadId", "publishedAt");

CREATE INDEX "AudienceCommentMessage_organizationId_direction_publishedAt_idx" ON "AudienceCommentMessage"("organizationId", "direction", "publishedAt");

CREATE UNIQUE INDEX "AudienceCommentMessage_organizationId_integrationId_externa_key" ON "AudienceCommentMessage"("organizationId", "integrationId", "externalCommentId");

CREATE INDEX "AudienceCommentDraft_organizationId_threadId_status_idx" ON "AudienceCommentDraft"("organizationId", "threadId", "status");

CREATE INDEX "AudienceCommentDraft_organizationId_status_createdAt_idx" ON "AudienceCommentDraft"("organizationId", "status", "createdAt");

CREATE INDEX "AudienceCommentDraft_organizationId_integrationId_status_idx" ON "AudienceCommentDraft"("organizationId", "integrationId", "status");

CREATE INDEX "AudienceCommentDraft_organizationId_scheduledSendAt_idx" ON "AudienceCommentDraft"("organizationId", "scheduledSendAt");

CREATE UNIQUE INDEX "AudienceCommentDraft_organizationId_id_key" ON "AudienceCommentDraft"("organizationId", "id");

CREATE INDEX "AudienceCommentDelivery_organizationId_status_createdAt_idx" ON "AudienceCommentDelivery"("organizationId", "status", "createdAt");

CREATE INDEX "AudienceCommentDelivery_organizationId_threadId_createdAt_idx" ON "AudienceCommentDelivery"("organizationId", "threadId", "createdAt");

CREATE UNIQUE INDEX "AudienceCommentDelivery_organizationId_idempotencyKey_key" ON "AudienceCommentDelivery"("organizationId", "idempotencyKey");

CREATE UNIQUE INDEX "AudienceCommentDelivery_organizationId_draftId_actionType_key" ON "AudienceCommentDelivery"("organizationId", "draftId", "actionType");

CREATE INDEX "AudienceCommentFeedbackEvent_organizationId_integrationId_c_idx" ON "AudienceCommentFeedbackEvent"("organizationId", "integrationId", "createdAt");

CREATE INDEX "AudienceCommentFeedbackEvent_organizationId_eventType_creat_idx" ON "AudienceCommentFeedbackEvent"("organizationId", "eventType", "createdAt");

CREATE INDEX "AudienceCommentFeedbackEvent_organizationId_appliedToLearni_idx" ON "AudienceCommentFeedbackEvent"("organizationId", "appliedToLearning");

CREATE INDEX "AudienceCommentAuditLog_organizationId_createdAt_idx" ON "AudienceCommentAuditLog"("organizationId", "createdAt");

CREATE INDEX "AudienceCommentAuditLog_organizationId_threadId_createdAt_idx" ON "AudienceCommentAuditLog"("organizationId", "threadId", "createdAt");

CREATE INDEX "AudienceCommentAuditLog_organizationId_integrationId_create_idx" ON "AudienceCommentAuditLog"("organizationId", "integrationId", "createdAt");

CREATE INDEX "AudienceCommentAuditLog_organizationId_action_createdAt_idx" ON "AudienceCommentAuditLog"("organizationId", "action", "createdAt");

ALTER TABLE "AudienceCommentPolicy" ADD CONSTRAINT "AudienceCommentPolicy_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentSyncState" ADD CONSTRAINT "AudienceCommentSyncState_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentThread" ADD CONSTRAINT "AudienceCommentThread_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentMessage" ADD CONSTRAINT "AudienceCommentMessage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentMessage" ADD CONSTRAINT "AudienceCommentMessage_organizationId_threadId_fkey" FOREIGN KEY ("organizationId", "threadId") REFERENCES "AudienceCommentThread"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentDraft" ADD CONSTRAINT "AudienceCommentDraft_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentDraft" ADD CONSTRAINT "AudienceCommentDraft_organizationId_threadId_fkey" FOREIGN KEY ("organizationId", "threadId") REFERENCES "AudienceCommentThread"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentDelivery" ADD CONSTRAINT "AudienceCommentDelivery_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentDelivery" ADD CONSTRAINT "AudienceCommentDelivery_organizationId_threadId_fkey" FOREIGN KEY ("organizationId", "threadId") REFERENCES "AudienceCommentThread"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentDelivery" ADD CONSTRAINT "AudienceCommentDelivery_organizationId_draftId_fkey" FOREIGN KEY ("organizationId", "draftId") REFERENCES "AudienceCommentDraft"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentFeedbackEvent" ADD CONSTRAINT "AudienceCommentFeedbackEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AudienceCommentAuditLog" ADD CONSTRAINT "AudienceCommentAuditLog_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
