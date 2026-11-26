-- CreateTable
CREATE TABLE "WhatsAppNotificationSettings" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "panelUrl" TEXT NOT NULL DEFAULT '',
    "startedTemplate" TEXT NOT NULL DEFAULT 'tktours_aviso_conversacion_iniciada',
    "pendingTemplate" TEXT NOT NULL DEFAULT 'tktours_aviso_lead_pendiente',
    "verifiedAt" TIMESTAMP(3),
    "verifiedSignature" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppNotificationSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppNotificationRecipient" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "events" TEXT[],
    "metaWaIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppNotificationRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppNotificationEvent" (
    "key" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "conversationId" UUID NOT NULL,
    "inquiryId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppNotificationEvent_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "WhatsAppNotificationDelivery" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "eventKey" TEXT NOT NULL,
    "recipientId" UUID NOT NULL,
    "recipientName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "prospect" TEXT NOT NULL,
    "link" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "configSignature" TEXT NOT NULL,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppNotificationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppNotificationRecipient_phone_key" ON "WhatsAppNotificationRecipient"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppNotificationDelivery_providerMessageId_key" ON "WhatsAppNotificationDelivery"("providerMessageId");

-- CreateIndex
CREATE INDEX "WhatsAppNotificationDelivery_status_nextAttemptAt_idx" ON "WhatsAppNotificationDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "WhatsAppNotificationDelivery_createdAt_id_idx" ON "WhatsAppNotificationDelivery"("createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppNotificationDelivery_eventKey_recipientId_key" ON "WhatsAppNotificationDelivery"("eventKey", "recipientId");

-- AddForeignKey
ALTER TABLE "WhatsAppNotificationDelivery" ADD CONSTRAINT "WhatsAppNotificationDelivery_eventKey_fkey" FOREIGN KEY ("eventKey") REFERENCES "WhatsAppNotificationEvent"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppNotificationDelivery" ADD CONSTRAINT "WhatsAppNotificationDelivery_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "WhatsAppNotificationRecipient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


INSERT INTO "WhatsAppNotificationSettings" ("id", "updatedAt") VALUES ('global', NOW());

-- Seed only the deduplication ledger. Existing contacts/requests never create deliveries.
INSERT INTO "WhatsAppNotificationEvent" ("key", "event", "conversationId")
SELECT DISTINCT ON (c."contactId") 'contact:' || c."contactId", 'CONVERSATION_STARTED', c."id"
FROM "Conversation" c JOIN "Message" m ON m."conversationId" = c."id"
WHERE c."channel" = 'WHATSAPP' AND c."contactId" IS NOT NULL AND m."direction" = 'INBOUND'
ORDER BY c."contactId", m."createdAt";

INSERT INTO "WhatsAppNotificationEvent" ("key", "event", "conversationId", "inquiryId")
SELECT 'lead:' || "id", 'LEAD_PENDING', "conversationId", "id" FROM "Inquiry" WHERE "status" = 'WAITING_HUMAN';
