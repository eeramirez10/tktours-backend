import { randomUUID } from 'node:crypto';
import { prisma } from '../../shared/infrastructure/database/prisma.js';
import { env } from '../../shared/config/env.js';
import { ConflictAppError, NotFoundAppError, ValidationAppError } from '../../shared/domain/errors/app-error.js';
import { MetaWhatsAppClient } from '../whatsapp/infrastructure/clients/meta-whatsapp.client.js';
import { configSignature, notificationTemplate, notificationEvents, settingsSchema, templateBodies, templateExamples, type NotificationEvent, type TemplateSettings } from './notification-policy.js';

export function compatibleTemplate(value: unknown, name: string, event: NotificationEvent, language = event === 'CONVERSATION_STARTED' ? 'es_MX' : 'en'): boolean {
  const template = value as { name?: string; status?: string; language?: string; parameter_format?: string; components?: { type: string; text?: string }[] } | null;
  if (!template || template.name !== name || template.status !== 'APPROVED' || template.language !== language || template.parameter_format === 'NAMED') return false;
  const components = template.components ?? [];
  const body = components.find((component) => component.type === 'BODY');
  // Preview and sent content must agree. Reject additional dynamic components/buttons.
  return body?.text?.replace(/\r\n/g, '\n') === templateBodies[event]
    && components.every((component) => component.type === 'BODY' || (['HEADER', 'FOOTER'].includes(component.type) && !!component.text && !component.text.includes('{{')));
}

export class NotificationSettingsService {
  constructor(private readonly client = new MetaWhatsAppClient()) {}

  async get() {
    const settings = await prisma.whatsAppNotificationSettings.findUniqueOrThrow({ where: { id: 'global' }, select: { id: true, enabled: true, startedTemplate: true, startedLanguage: true, pendingTemplate: true, pendingLanguage: true, verifiedAt: true, verifiedSignature: true, updatedAt: true } });
    const recipients = await prisma.whatsAppNotificationRecipient.findMany({ where: { deletedAt: null }, orderBy: { createdAt: 'asc' } });
    const tested = await prisma.whatsAppNotificationDelivery.count({ where: { isTest: true, configSignature: configSignature(settings), status: { in: ['ACCEPTED', 'DELIVERED', 'READ'] } } });
    return { ...settings, recipients, templateBodies, templateExamples, wabaConfigured: !!env.WHATSAPP_META_WABA_ID, testSucceeded: tested > 0 };
  }

  async checkTemplates(config: TemplateSettings) {
    if (!env.WHATSAPP_META_WABA_ID) throw new ValidationAppError('Configura WHATSAPP_META_WABA_ID en el servidor para verificar las plantillas.');
    const results = await Promise.all(notificationEvents.map(async (event) => {
      const { name, language } = notificationTemplate(config, event);
      const templates = await this.client.getTemplates(name);
      const approved = templates.some((value) => compatibleTemplate(value, name, event, language));
      return { event, name, language, approved, error: approved ? null : `Se requiere una plantilla APPROVED en ${language} con el texto indicado y dos parámetros de cuerpo.` };
    }));
    return { approved: results.every((result) => result.approved), results };
  }

  async verify() {
    const settings = await prisma.whatsAppNotificationSettings.findUniqueOrThrow({ where: { id: 'global' } });
    const result = await this.checkTemplates(settings);
    await prisma.whatsAppNotificationSettings.updateMany({ where: { id: 'global', updatedAt: settings.updatedAt }, data: {
      verifiedAt: result.approved ? new Date() : null, verifiedSignature: result.approved ? configSignature(settings) : null,
      ...(!result.approved ? { enabled: false } : {}),
    } });
    return result;
  }

  async save(raw: unknown) {
    const input = settingsSchema.parse(raw);
    const signature = configSignature(input);
    if (input.enabled) {
      if (!input.recipients.some((r) => r.enabled)) throw new ValidationAppError('Configura al menos un destinatario activo.');
      const verification = await this.checkTemplates(input);
      if (!verification.approved) throw new ValidationAppError('Verifica las dos plantillas aprobadas antes de activar los avisos.', verification.results);
      const tested = await prisma.whatsAppNotificationDelivery.count({ where: { isTest: true, configSignature: signature, status: { in: ['ACCEPTED', 'DELIVERED', 'READ'] } } });
      if (!tested) throw new ValidationAppError('Envía una prueba explícita con esta configuración antes de activar los avisos.');
    }
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "WhatsAppNotificationSettings" WHERE "id" = 'global' FOR UPDATE`;
      const current = await tx.whatsAppNotificationSettings.findUniqueOrThrow({ where: { id: 'global' } });
      const existing = await tx.whatsAppNotificationRecipient.findMany();
      const kept = input.recipients.flatMap((r) => r.id ? [r.id] : []);
      for (const recipient of input.recipients) {
        if (recipient.id && !existing.some((r) => r.id === recipient.id && !r.deletedAt)) throw new ValidationAppError('Destinatario desconocido. Vuelve a cargar la configuración.');
        if (existing.some((r) => r.id !== recipient.id && !r.deletedAt && r.metaWaIds.includes(recipient.phone))) throw new ConflictAppError('El número coincide con otro destinatario registrado por Meta.');
      }
      await tx.whatsAppNotificationRecipient.updateMany({ where: { id: { notIn: kept }, deletedAt: null }, data: { enabled: false, deletedAt: new Date() } });
      // Release phone uniqueness for edits/swaps within the same atomic update.
      for (const recipient of existing.filter((r) => kept.includes(r.id))) await tx.whatsAppNotificationRecipient.update({ where: { id: recipient.id }, data: { phone: `editing:${recipient.id}` } });
      for (const recipient of input.recipients) {
        const previous = existing.find((r) => r.id === recipient.id);
        const deleted = existing.find((r) => r.phone === recipient.phone && r.deletedAt && !kept.includes(r.id));
        if (deleted) await tx.whatsAppNotificationRecipient.update({ where: { id: deleted.id }, data: { phone: `deleted:${deleted.id}` } });
        // Removed and re-added numbers get a new stable identity; history remains intact.
        const removed = existing.find((r) => r.phone === recipient.phone && !kept.includes(r.id) && !r.deletedAt);
        if (removed) await tx.whatsAppNotificationRecipient.update({ where: { id: removed.id }, data: { phone: `deleted:${removed.id}` } });
        const data = { name: recipient.name, phone: recipient.phone, enabled: recipient.enabled, events: recipient.events,
          ...(previous && previous.phone !== recipient.phone ? { metaWaIds: [] } : {}) };
        if (recipient.id) await tx.whatsAppNotificationRecipient.update({ where: { id: recipient.id }, data });
        else await tx.whatsAppNotificationRecipient.create({ data });
      }
      await tx.whatsAppNotificationDelivery.updateMany({ where: {
        status: { in: ['PENDING', 'RETRY', 'PROCESSING'] }, OR: [
          ...(!input.enabled ? [{ isTest: false }] : []),
          { recipient: { enabled: false } }, { recipient: { deletedAt: { not: null } } },
          { configSignature: { not: signature } },
        ],
      }, data: { status: 'CANCELLED', error: 'La configuración o el destinatario cambió antes del envío.' } });
      for (const recipient of input.recipients) {
        if (!recipient.id) continue;
        await tx.whatsAppNotificationDelivery.updateMany({ where: { recipientId: recipient.id, status: { in: ['PENDING', 'RETRY', 'PROCESSING'] },
          OR: [{ phone: { not: recipient.phone } }, { event: { event: { notIn: recipient.events } } }],
        }, data: { status: 'CANCELLED', error: 'El número o los eventos seleccionados cambiaron antes del envío.' } });
      }
      await tx.whatsAppNotificationSettings.update({ where: { id: 'global' }, data: {
        enabled: input.enabled, startedTemplate: input.startedTemplate, startedLanguage: input.startedLanguage, pendingTemplate: input.pendingTemplate, pendingLanguage: input.pendingLanguage,
        ...(input.enabled ? { verifiedAt: new Date(), verifiedSignature: signature } : current.verifiedSignature !== signature ? { verifiedAt: null, verifiedSignature: null } : {}),
      } });
    });
    return this.get();
  }

  async test(recipientId: string, event: NotificationEvent) {
    const settings = await prisma.whatsAppNotificationSettings.findUniqueOrThrow({ where: { id: 'global' } });
    const verified = await this.checkTemplates(settings);
    if (!verified.approved) throw new ValidationAppError('Las dos plantillas deben estar aprobadas antes de enviar una prueba.', verified.results);
    return prisma.$transaction(async (tx) => {
      const recipient = await tx.whatsAppNotificationRecipient.findFirst({ where: { id: recipientId, enabled: true, deletedAt: null, events: { has: event } } });
      if (!recipient) throw new NotFoundAppError('El destinatario debe estar activo y tener seleccionado este evento.');
      const key = `test:${randomUUID()}`;
      // Tests use only synthetic prospect details and never create a contact or conversation.
      await tx.whatsAppNotificationEvent.create({ data: { key, event, conversationId: '00000000-0000-0000-0000-000000000000' } });
      return tx.whatsAppNotificationDelivery.create({ data: {
        eventKey: key, recipientId: recipient.id, recipientName: recipient.name, phone: recipient.phone, prospect: 'Prospecto de prueba',
        details: templateExamples[event].details, template: notificationTemplate(settings, event).name, language: notificationTemplate(settings, event).language,
        isTest: true, configSignature: configSignature(settings),
      } });
    });
  }

  async deliveries(page: number, status?: string) {
    const where = status ? { status } : {};
    const [items, total] = await prisma.$transaction([
      prisma.whatsAppNotificationDelivery.findMany({ where, include: { event: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * 20, take: 20 }),
      prisma.whatsAppNotificationDelivery.count({ where }),
    ]);
    return { items, total, page, pageSize: 20 };
  }
}
