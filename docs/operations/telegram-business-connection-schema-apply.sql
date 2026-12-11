-- Аддитивная таблица TelegramBusinessConnection для официальных Telegram Business Stories (`honey-bnphun`).
-- Применять ДО переключения контейнера на новый образ через --allow-table TelegramBusinessConnection и --single-transaction.
-- Никогда не запускать prisma db push против боевой базы (таблицы Mastra не описаны в schema.prisma).
--
-- Порядок применения:
--   1. prisma migrate diff --from-url <DATABASE_URL> --to-schema-datamodel libraries/nestjs-libraries/src/database/prisma/schema.prisma --script > /tmp/diff.sql
--   2. node scripts/operations/validate-prisma-migration-sql.cjs --mode update --allow-table TelegramBusinessConnection --diff /tmp/diff.sql --selected docs/operations/telegram-business-connection-schema-apply.sql
--   3. psql -v ON_ERROR_STOP=1 --single-transaction --file docs/operations/telegram-business-connection-schema-apply.sql

CREATE TABLE "TelegramBusinessConnection" (
    "businessConnectionId" TEXT NOT NULL,
    "telegramUserId" TEXT NOT NULL,
    "userChatId" TEXT NOT NULL,
    "telegramUsername" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "canManageStories" BOOLEAN NOT NULL DEFAULT false,
    "canReply" BOOLEAN NOT NULL DEFAULT false,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "rightsJson" JSONB,
    "organizationId" TEXT,
    "integrationId" TEXT,
    "connectedAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelegramBusinessConnection_pkey" PRIMARY KEY ("businessConnectionId")
);

CREATE INDEX "TelegramBusinessConnection_userChatId_isEnabled_idx" ON "TelegramBusinessConnection"("userChatId", "isEnabled");

CREATE INDEX "TelegramBusinessConnection_telegramUserId_isEnabled_idx" ON "TelegramBusinessConnection"("telegramUserId", "isEnabled");

CREATE INDEX "TelegramBusinessConnection_organizationId_isEnabled_idx" ON "TelegramBusinessConnection"("organizationId", "isEnabled");
