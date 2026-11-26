import { notificationProspectData, notificationText } from './notification-prospect.js';
import type { Prisma } from '@prisma/client';
import { inquiryProgress } from '../inquiries/domain/services/inquiry-progress.js';
import { configSignature, notificationTemplate, type NotificationEvent } from './notification-policy.js';

// Always record the event, even while disabled, so activation only affects future events.
export async function enqueueNotificationEvent(tx: Prisma.TransactionClient, input: {
  key: string; event: NotificationEvent; conversationId: string; inquiryId?: string; prospect: string; details: string;
}) {
  const inserted = await tx.whatsAppNotificationEvent.createMany({ data: {
    key: input.key, event: input.event, conversationId: input.conversationId, inquiryId: input.inquiryId,
  }, skipDuplicates: true });
  if (!inserted.count) return;
  await tx.$queryRaw`SELECT "id" FROM "WhatsAppNotificationSettings" WHERE "id" = 'global' FOR SHARE`;
  const settings = await tx.whatsAppNotificationSettings.findUnique({ where: { id: 'global' } });
  if (!settings?.enabled) return;
  const recipients = await tx.whatsAppNotificationRecipient.findMany({ where: { enabled: true, deletedAt: null, events: { has: input.event } } });
  if (!recipients.length) return;
  await tx.whatsAppNotificationDelivery.createMany({ data: recipients.map((recipient) => ({
    eventKey: input.key, recipientId: recipient.id, recipientName: recipient.name, phone: recipient.phone,
    prospect: notificationText(input.prospect, 120), details: notificationText(input.details, 650),
    template: notificationTemplate(settings, input.event).name, language: notificationTemplate(settings, input.event).language,
    configSignature: configSignature(settings),
  })), skipDuplicates: true });
}

export async function enqueueLeadHandoff(tx: Prisma.TransactionClient, inquiryId: string) {
  const inquiry = await tx.inquiry.findUniqueOrThrow({ where: { id: inquiryId }, include: {
    country: true, family: true, location: true, program: true, accommodationType: true, contact: true, conversation: { include: { contact: true, inquiries: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } } },
  } });
  if (inquiry.status !== 'WAITING_HUMAN' || inquiry.conversation.channel !== 'WHATSAPP'
    || inquiry.conversation.inquiries[0]?.id !== inquiry.id
    || !inquiryProgress({ ...inquiry, qualificationJson: inquiry.qualificationJson as Record<string, unknown> | null }).captureComplete) return;
  const data = notificationProspectData(inquiry.contact ?? inquiry.conversation.contact, inquiry);
  await enqueueNotificationEvent(tx, { key: `lead:${inquiry.id}`, event: 'LEAD_PENDING', conversationId: inquiry.conversationId,
    inquiryId: inquiry.id, ...data });
}

export async function cancelPendingLeadNotifications(tx: Prisma.TransactionClient, conversationId: string, inquiryId?: string) {
  await tx.$queryRaw`SELECT "id" FROM "Conversation" WHERE "id" = ${conversationId}::uuid FOR UPDATE`;
  await tx.whatsAppNotificationDelivery.updateMany({ where: {
    isTest: false, status: { in: ['PENDING', 'RETRY', 'PROCESSING'] }, event: { event: 'LEAD_PENDING', conversationId, ...(inquiryId ? { inquiryId } : {}) },
  }, data: { status: 'CANCELLED', error: 'El lead fue cerrado, atendido o sustituido por otra solicitud.' } });
}
