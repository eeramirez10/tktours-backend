import type { WhatsAppNotificationDelivery } from '@prisma/client';
import { prisma } from '../../shared/infrastructure/database/prisma.js';
import { logger } from '../../shared/config/logger.js';
import { MetaTemplateRequestError, MetaWhatsAppClient } from '../whatsapp/infrastructure/clients/meta-whatsapp.client.js';
import { callbackStatus, configSignature, notificationPhone } from './notification-policy.js';

export async function isNotificationTeamNumber(phone: string): Promise<boolean> {
  const normalized = notificationPhone(phone);
  return !!await prisma.whatsAppNotificationRecipient.findFirst({ where: {
    enabled: true, deletedAt: null, OR: [{ phone: normalized }, { metaWaIds: { has: normalized } }],
  }, select: { id: true } });
}

export async function recordNotificationCallback(payload: { id: string; status: string; recipientId?: string; errors?: unknown[]; opaqueData?: string }): Promise<boolean> {
  const opaqueId = payload.opaqueData?.match(/^internal-notification:([0-9a-f-]{36})$/i)?.[1];
  const found = await prisma.whatsAppNotificationDelivery.findFirst({ where: { OR: [
    { providerMessageId: payload.id }, ...(opaqueId ? [{ id: opaqueId }] : []),
  ] } });
  if (!found) return false;
  if (!['sent', 'delivered', 'read', 'failed'].includes(payload.status)) return true;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "WhatsAppNotificationRecipient" WHERE "id" = ${found.recipientId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "WhatsAppNotificationDelivery" WHERE "id" = ${found.id}::uuid FOR UPDATE`;
    const delivery = await tx.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: found.id } });
    if (delivery.providerMessageId && delivery.providerMessageId !== payload.id) return;
    const status = callbackStatus(delivery.status, payload.status);
    await tx.whatsAppNotificationDelivery.update({ where: { id: found.id }, data: {
      providerMessageId: payload.id, status, error: status === 'FAILED' ? JSON.stringify(payload.errors ?? []).slice(0, 2000) : null,
    } });
    if (payload.recipientId) {
      const waId = notificationPhone(payload.recipientId);
      const recipient = await tx.whatsAppNotificationRecipient.findUniqueOrThrow({ where: { id: delivery.recipientId } });
      if (recipient.phone === delivery.phone && !recipient.metaWaIds.includes(waId)) await tx.whatsAppNotificationRecipient.update({ where: { id: recipient.id }, data: { metaWaIds: { push: waId } } });
    }
  });
  return true;
}

export class NotificationDeliveryWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  constructor(private readonly client = new MetaWhatsAppClient()) {}
  start() {
    this.stopped = false;
    this.timer = setInterval(() => { void this.tick(); }, 1000);
    this.timer.unref();
    void this.tick();
  }
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); }

  async tick() {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      // Crash between the network request and commit cannot be retried safely.
      await prisma.whatsAppNotificationDelivery.updateMany({ where: { status: { in: ['PROCESSING', 'SENDING'] }, lockedAt: { lt: new Date(Date.now() - 120_000) } }, data: {
        status: 'UNKNOWN', error: 'El envío se interrumpió. Revisa el resultado en Meta antes de reenviar.',
      } });
      // Bound each sweep so shutdown and other timers get a turn even with a large backlog.
      for (let i = 0; i < 50 && !this.stopped; i++) {
        const jobs = await prisma.$queryRaw<WhatsAppNotificationDelivery[]>`
          UPDATE "WhatsAppNotificationDelivery" SET "status" = 'PROCESSING', "lockedAt" = NOW(), "updatedAt" = NOW(), "attempts" = "attempts" + 1
          WHERE "id" = (SELECT "id" FROM "WhatsAppNotificationDelivery" WHERE "status" IN ('PENDING', 'RETRY') AND "nextAttemptAt" <= NOW()
            ORDER BY "nextAttemptAt", "createdAt", "id" FOR UPDATE SKIP LOCKED LIMIT 1)
          RETURNING *
        `;
        if (!jobs[0]) break;
        await this.deliver(jobs[0]);
      }
    } catch (error) {
      logger.error({ err: error }, 'internal WhatsApp notification worker failed; jobs retained');
    } finally { this.running = false; }
  }

  private async deliver(job: WhatsAppNotificationDelivery) {
    const ready = await prisma.$transaction(async (tx) => {
      // Serialize the final eligibility check with settings changes and human takeover.
      await tx.$queryRaw`SELECT "id" FROM "WhatsAppNotificationSettings" WHERE "id" = 'global' FOR SHARE`;
      await tx.$queryRaw`SELECT "id" FROM "WhatsAppNotificationRecipient" WHERE "id" = ${job.recipientId}::uuid FOR SHARE`;
      const delivery = await tx.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: job.id }, include: { recipient: true, event: true } });
      const settings = await tx.whatsAppNotificationSettings.findUniqueOrThrow({ where: { id: 'global' } });
      let cancelled = !delivery.recipient.enabled || !!delivery.recipient.deletedAt || delivery.recipient.phone !== delivery.phone
        || !delivery.recipient.events.includes(delivery.event.event) || (!delivery.isTest && !settings.enabled)
        || delivery.configSignature !== configSignature(settings) || !delivery.details.trim();
      if (!delivery.isTest) {
        await tx.$queryRaw`SELECT "id" FROM "Conversation" WHERE "id" = ${delivery.event.conversationId}::uuid FOR SHARE`;
        const conversation = await tx.conversation.findUnique({ where: { id: delivery.event.conversationId }, include: { inquiries: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } } });
        if (!conversation || ['CLOSED', 'ARCHIVED'].includes(conversation.status)) cancelled = true;
        if (delivery.event.event === 'LEAD_PENDING' && (conversation?.controlMode === 'HUMAN'
          || conversation?.inquiries[0]?.id !== delivery.event.inquiryId || conversation?.inquiries[0]?.status !== 'WAITING_HUMAN')) cancelled = true;
      }
      const changed = await tx.whatsAppNotificationDelivery.updateMany({ where: { id: job.id, status: 'PROCESSING', lockedAt: job.lockedAt }, data: {
        status: cancelled ? 'CANCELLED' : 'SENDING', error: cancelled ? 'Aviso cancelado: el destinatario o el lead ya no cumple las condiciones.' : null,
      } });
      return changed.count > 0 && !cancelled;
    });
    if (!ready) return;
    try {
      const result = await this.client.sendTemplate({ to: job.phone, name: job.template, language: job.language, prospect: job.prospect, details: job.details, deliveryId: job.id });
      await prisma.whatsAppNotificationDelivery.updateMany({ where: { id: job.id, status: 'SENDING' }, data: {
        providerMessageId: result.messageId, status: result.messageId ? 'ACCEPTED' : 'UNKNOWN',
        error: result.messageId ? null : 'Meta respondió sin identificador. Requiere revisión; no se reenviará automáticamente.',
      } });
      if (result.waId) {
        const waId = notificationPhone(result.waId);
        await prisma.whatsAppNotificationRecipient.updateMany({ where: { id: job.recipientId, phone: job.phone, NOT: { metaWaIds: { has: waId } } }, data: { metaWaIds: { push: waId } } });
      }
    } catch (error) {
      const rejected = error instanceof MetaTemplateRequestError;
      const retry = rejected && error.transient && job.attempts < 3;
      await prisma.whatsAppNotificationDelivery.updateMany({ where: { id: job.id, status: 'SENDING' }, data: {
        status: retry ? 'RETRY' : rejected ? 'FAILED' : 'UNKNOWN',
        nextAttemptAt: new Date(Date.now() + (job.attempts === 1 ? 60_000 : 300_000)),
        error: rejected ? error.message : 'No se pudo confirmar si Meta aceptó el mensaje. Requiere revisión; no se reenviará automáticamente.',
      } });
    }
  }
}
