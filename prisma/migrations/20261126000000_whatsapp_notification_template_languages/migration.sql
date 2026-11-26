-- AlterTable
ALTER TABLE "WhatsAppNotificationSettings" ADD COLUMN     "pendingLanguage" TEXT NOT NULL DEFAULT 'en',
ADD COLUMN     "startedLanguage" TEXT NOT NULL DEFAULT 'es_MX';

-- AlterTable
ALTER TABLE "WhatsAppNotificationDelivery" ADD COLUMN     "language" TEXT NOT NULL DEFAULT 'es_MX';


-- The lead template is approved as English (en) in Meta. Historical sends used es_MX.
-- Changing the configured locale requires verification and a fresh explicit test.
UPDATE "WhatsAppNotificationSettings"
SET "enabled" = false, "verifiedAt" = NULL, "verifiedSignature" = NULL, "updatedAt" = NOW();

UPDATE "WhatsAppNotificationDelivery"
SET "status" = 'CANCELLED', "error" = 'Cambió el idioma de las plantillas. Verifica la configuración y envía una nueva prueba.', "updatedAt" = NOW()
WHERE "status" IN ('PENDING', 'RETRY', 'PROCESSING');
