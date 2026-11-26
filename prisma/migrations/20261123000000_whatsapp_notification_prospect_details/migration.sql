-- AlterTable
ALTER TABLE "WhatsAppNotificationDelivery" ADD COLUMN     "details" TEXT NOT NULL DEFAULT '',
ALTER COLUMN "link" SET DEFAULT '';


-- The second parameter now contains prospect details. Old link-based approvals/tests
-- are incompatible: require approval of both new bodies and a new explicit test.
UPDATE "WhatsAppNotificationSettings"
SET "enabled" = false, "verifiedAt" = NULL, "verifiedSignature" = NULL, "updatedAt" = NOW();

UPDATE "WhatsAppNotificationDelivery"
SET "status" = 'CANCELLED', "error" = 'El formato del aviso cambió. Verifica las nuevas plantillas sin enlace y envía una prueba.', "updatedAt" = NOW()
WHERE "status" IN ('PENDING', 'RETRY', 'PROCESSING');
