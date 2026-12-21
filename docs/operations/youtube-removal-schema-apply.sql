-- CreateTable
CREATE TABLE "YouTubeRemoval" (
    "integrationId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "YouTubeRemoval_pkey" PRIMARY KEY ("integrationId")
);

-- CreateTable
CREATE TABLE "YouTubeGrantBarrier" (
    "id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "lastRemovalAt" TIMESTAMP(3),
    "lastCheckAt" TIMESTAMP(3),

    CONSTRAINT "YouTubeGrantBarrier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YouTubeAuthorization" (
    "integrationId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "authorizedBy" TEXT,
    "lastVerifiedAt" TIMESTAMP(3),
    "invalidSince" TIMESTAMP(3),

    CONSTRAINT "YouTubeAuthorization_pkey" PRIMARY KEY ("integrationId")
);

-- CreateIndex
CREATE INDEX "YouTubeRemoval_state_nextAttemptAt_idx" ON "YouTubeRemoval"("state", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "YouTubeAuthorization_authorizedBy_idx" ON "YouTubeAuthorization"("authorizedBy");
