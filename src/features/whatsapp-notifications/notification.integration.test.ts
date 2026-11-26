import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { prisma } from '../../shared/infrastructure/database/prisma.js';
import { env } from '../../shared/config/env.js';
import { createApp } from '../../app.js';
import { createAdminAccessToken } from '../auth/application/services/admin-token.service.js';
import { MetaTemplateRequestError, MetaWhatsAppClient } from '../whatsapp/infrastructure/clients/meta-whatsapp.client.js';
import { MetaWhatsAppInboundService } from '../whatsapp/application/services/meta-whatsapp-inbound.service.js';
import { MetaWhatsAppStatusService } from '../whatsapp/application/services/meta-whatsapp-status.service.js';
import { PrismaInquiryRepository } from '../inquiries/infrastructure/repositories/prisma-inquiry.repository.js';
import { PrismaConversationRepository } from '../conversations/infrastructure/repositories/prisma-conversation.repository.js';
import { SetConversationControlModeUseCase } from '../conversations/application/use-cases/set-conversation-control-mode.use-case.js';
import { NotificationSettingsService } from './notification-settings.service.js';
import { NotificationDeliveryWorker, isNotificationTeamNumber, recordNotificationCallback } from './notification-delivery.service.js';
import { enqueueNotificationEvent } from './notification-events.js';
import { templateBodies, type NotificationEvent } from './notification-policy.js';

const integration = process.env.NOTIFICATIONS_INTEGRATION_TEST === '1';
if (integration) {
  const url = new URL(env.DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname.endsWith('_test'), 'Use an isolated local *_test database');
}
function inbound(id: string, from: string, profileName?: string) {
  return { object: 'whatsapp_business_account' as const, entry: [{ id: 'business', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { phone_number_id: '123456789' },
    ...(profileName ? { contacts: [{ wa_id: from, profile: { name: profileName } }] } : {}),
    messages: [{ id, from, timestamp: '1794350000', type: 'text', text: { body: 'Hola' } }],
  } }] }] };
}

test('internal notifications: durable events, workers, settings, callbacks and protected API', { skip: !integration }, async (t) => {
  // This suite owns an explicitly isolated DB and clears only its notification fixtures.
  await prisma.whatsAppNotificationDelivery.deleteMany();
  await prisma.whatsAppNotificationEvent.deleteMany();
  await prisma.whatsAppNotificationRecipient.deleteMany();
  await prisma.whatsAppNotificationSettings.update({ where: { id: 'global' }, data: { enabled: false } });
  const oldContact = await prisma.contact.findUnique({ where: { waId: '525500000001' } });
  if (oldContact) { await prisma.conversation.deleteMany({ where: { contactId: oldContact.id } }); await prisma.contact.delete({ where: { id: oldContact.id } }); }
  const initialContacts = await prisma.contact.count();
  const oldWaba = env.WHATSAPP_META_WABA_ID;
  env.WHATSAPP_META_WABA_ID = undefined;
  t.after(async () => { env.WHATSAPP_META_WABA_ID = oldWaba; await prisma.$disconnect(); });
  const client = new MetaWhatsAppClient();
  client.getTemplates = async (name) => [{ name, status: 'APPROVED', language: name === 'started' ? 'es_MX' : 'en', components: [{ type: 'BODY', text: name === 'started' ? templateBodies.CONVERSATION_STARTED : templateBodies.LEAD_PENDING }] }];
  const settingsService = new NotificationSettingsService(client);
  const input = { enabled: false, startedTemplate: 'started', pendingTemplate: 'pending', recipients: [
    { name: 'Equipo A', phone: '+52 (55) 1111-0001', enabled: true, events: ['CONVERSATION_STARTED', 'LEAD_PENDING'] as NotificationEvent[] },
    { name: 'Equipo B', phone: '+52 (55) 1111-0002', enabled: true, events: ['LEAD_PENDING'] as NotificationEvent[] },
  ] };
  let settings = await settingsService.save(input);
  await assert.rejects(settingsService.verify(), /WHATSAPP_META_WABA_ID/);
  env.WHATSAPP_META_WABA_ID = '123456789';
  assert.equal('panelUrl' in settings, false);
  assert.equal(settings.startedLanguage, 'es_MX'); assert.equal(settings.pendingLanguage, 'en');
  const recipients = settings.recipients;
  assert.equal(recipients[0].phone, '525511110001');
  await assert.rejects(settingsService.save({ ...settings, recipients: [...recipients, { ...recipients[0], id: undefined }] }), /duplicados/);
  await assert.rejects(settingsService.save({ ...settings, enabled: true }), /prueba explícita/);
  assert.equal((await settingsService.verify()).approved, true);
  assert.equal((await settingsService.checkTemplates({ ...settings, pendingLanguage: 'es_MX' })).approved, false);

  let calls: string[] = [];
  let sentDetails: string[] = [];
  client.sendTemplate = async (params) => { assert.ok(params.details); assert.equal(JSON.stringify(params).includes('http'), false); assert.equal(params.language, params.name === 'started' ? 'es_MX' : 'en'); calls.push(params.deliveryId); sentDetails.push(params.details); return { messageId: `meta:${params.deliveryId}`, waId: params.to === recipients[0].phone ? '5215511110001' : params.to }; };
  const oldEvent = `test:${randomUUID()}`;
  await prisma.whatsAppNotificationEvent.create({ data: { key: oldEvent, event: 'CONVERSATION_STARTED', conversationId: randomUUID() } });
  const oldTest = await prisma.whatsAppNotificationDelivery.create({ data: { eventKey: oldEvent, recipientId: recipients[0].id, recipientName: recipients[0].name,
    phone: recipients[0].phone, prospect: 'Old test', link: 'https://old-panel.example.com/conversations', template: 'started', configSignature: 'old-link-format', isTest: true, status: 'ACCEPTED' } });
  await assert.rejects(settingsService.save({ ...settings, enabled: true }), /prueba explícita/);
  await prisma.whatsAppNotificationDelivery.update({ where: { id: oldTest.id }, data: { status: 'PENDING', nextAttemptAt: new Date(0) } });
  await new NotificationDeliveryWorker(client).tick();
  assert.equal((await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: oldTest.id } })).status, 'CANCELLED');
  const testJob = await settingsService.test(recipients[0].id, 'LEAD_PENDING');
  assert.equal(testJob.language, 'en');
  await prisma.whatsAppNotificationDelivery.update({ where: { id: testJob.id }, data: { nextAttemptAt: new Date(0) } });
  await new NotificationDeliveryWorker(client).tick();
  assert.equal(await prisma.contact.count(), initialContacts);
  settings = await settingsService.save({ ...settings, enabled: true });
  assert.equal(settings.testSucceeded, true);
  await assert.rejects(settingsService.save({ ...settings, enabled: true, pendingLanguage: 'es_MX' }), /plantillas aprobadas/);
  assert.equal(await isNotificationTeamNumber('+52 1 55 1111 0001'), true);
  const contactsBefore = await prisma.contact.count();
  await new MetaWhatsAppInboundService().processWebhook(inbound('team-reply', '5215511110001'));
  assert.equal(await prisma.contact.count(), contactsBefore);

  const contact = await prisma.contact.create({ data: { waId: '525500000001', firstName: 'Ana', lastName: 'García', email: 'ana@example.com' } });
  const conversation = await prisma.conversation.create({ data: { contactId: contact.id, controlMode: 'HUMAN' } });
  const inboundService = new MetaWhatsAppInboundService(undefined, { getOrCreateThread: async () => conversation } as never);
  await Promise.all([inboundService.processWebhook(inbound('first-real', contact.waId!)), inboundService.processWebhook(inbound('first-real', contact.waId!))]);
  await inboundService.processWebhook(inbound('later-real', contact.waId!));
  const started = await prisma.whatsAppNotificationDelivery.findMany({ where: { eventKey: `contact:${contact.id}` } });
  assert.equal(started.length, 1); assert.equal(started[0].recipientId, recipients[0].id);
  assert.equal(started[0].prospect, 'Ana García'); assert.equal(started[0].language, 'es_MX'); assert.equal(started[0].link, ''); assert.match(started[0].details, /WhatsApp: \+525500000001/); assert.match(started[0].details, /ana@example.com/);
  assert.equal(started[0].details.includes('http'), false);
  assert.equal(await prisma.whatsAppInboundJob.count({ where: { conversationId: conversation.id } }), 0);
  await prisma.conversation.update({ where: { id: conversation.id }, data: { controlMode: 'AI' } });
  const country = await prisma.country.upsert({ where: { code: 'CA' }, update: {}, create: { code: 'CA', name: 'Canadá' } });
  const family = await prisma.productFamily.upsert({ where: { key: 'CAMP' }, update: {}, create: { key: 'CAMP', name: 'Campamentos' } });
  const inquiry = await prisma.inquiry.findFirstOrThrow({ where: { conversationId: conversation.id } });
  const inquiries = new PrismaInquiryRepository();
  await inquiries.updateStatus({ inquiryId: inquiry.id, status: 'WAITING_HUMAN' });
  assert.equal(await prisma.whatsAppNotificationDelivery.count({ where: { eventKey: `lead:${inquiry.id}` } }), 0);
  await inquiries.updateStatus({ inquiryId: inquiry.id, status: 'QUALIFYING' });
  await prisma.inquiry.update({ where: { id: inquiry.id }, data: { countryId: country.id, familyId: family.id, studentAge: 18,
    qualificationJson: { residenceCountry: 'México', preferredStartStatus: 'UNDECIDED', weeksStatus: 'UNDECIDED' } } });
  const repository = new PrismaConversationRepository();
  const outcome = { conversationId: conversation.id, inquiryId: inquiry.id, inquiryStatus: 'WAITING_HUMAN' as const,
    nextStage: 'ESCALATED' as const, explicitlyClosed: false, contextJson: {}, replyText: 'Un asesor dará seguimiento.', mediaUrl: null,
    metadata: { lifecycle: { handoffConfirmed: true } } };
  await repository.persistConciergeOutcome(outcome);
  await repository.persistConciergeOutcome(outcome);
  assert.equal(await prisma.whatsAppNotificationDelivery.count({ where: { eventKey: `lead:${inquiry.id}` } }), 2);
  const leadNotice = await prisma.whatsAppNotificationDelivery.findFirstOrThrow({ where: { eventKey: `lead:${inquiry.id}` } });
  assert.equal(leadNotice.language, 'en');
  assert.match(leadNotice.details, /Destino: Canadá/); assert.match(leadNotice.details, /Programa: Campamentos/); assert.match(leadNotice.details, /Edad: 18 años/);
  assert.match(leadNotice.details, /Inicio: Por definir/); assert.equal(leadNotice.link, '');
  calls = []; sentDetails = [];
  await prisma.contact.update({ where: { id: contact.id }, data: { email: 'changed@example.com' } });
  await Promise.all([new NotificationDeliveryWorker(client).tick(), new NotificationDeliveryWorker(client).tick()]);
  assert.equal(calls.length, 3); assert.equal(new Set(calls).size, 3);
  assert.ok(sentDetails.every(details => details.includes('ana@example.com') && !details.includes('changed@example.com')));

  const rollbackContact = await prisma.contact.upsert({ where: { waId: '525500000002' }, update: {}, create: { waId: '525500000002' } });
  await prisma.conversation.deleteMany({ where: { contactId: rollbackContact.id } });
  const rollbackConversation = await prisma.conversation.create({ data: { contactId: rollbackContact.id, controlMode: 'HUMAN' } });
  const rollbackService = new MetaWhatsAppInboundService(undefined, { getOrCreateThread: async () => rollbackConversation } as never);
  const originalTransaction = prisma.$transaction;
  prisma.$transaction = ((fn: (tx: import('@prisma/client').Prisma.TransactionClient) => Promise<unknown>) => originalTransaction.call(prisma, (tx: import('@prisma/client').Prisma.TransactionClient) => fn(new Proxy(tx, {
    get: (target, key) => key === 'whatsAppNotificationDelivery' ? { createMany: async () => { throw new Error('Outbox unavailable'); } } : Reflect.get(target, key),
  }))) as never) as never;
  try { await assert.rejects(rollbackService.processWebhook(inbound('outbox-rollback', rollbackContact.waId!)), /Outbox unavailable/); }
  finally { prisma.$transaction = originalTransaction; }
  assert.equal(await prisma.message.count({ where: { providerMessageId: 'outbox-rollback' } }), 0);
  assert.equal(await prisma.whatsAppNotificationEvent.count({ where: { key: `contact:${rollbackContact.id}` } }), 0);
  await rollbackService.processWebhook(inbound('outbox-rollback', rollbackContact.waId!, 'Perfil de WhatsApp'));
  const firstProfile = await prisma.whatsAppNotificationDelivery.findFirstOrThrow({ where: { eventKey: `contact:${rollbackContact.id}` } });
  assert.equal(firstProfile.prospect, 'Perfil de WhatsApp'); assert.equal(firstProfile.details, 'WhatsApp: +525500000002');
  assert.equal(await prisma.whatsAppNotificationDelivery.count({ where: { eventKey: `contact:${rollbackContact.id}` } }), 1);
  await new NotificationDeliveryWorker(client).tick();

  const accepted = await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: started[0].id } });
  const statuses = new MetaWhatsAppStatusService();
  for (const status of ['read', 'sent', 'delivered', 'read']) await statuses.processStatusCallback({ id: accepted.providerMessageId!, status, timestamp: '1794350000', recipientId: '5215511110001' });
  assert.equal((await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: accepted.id } })).status, 'READ');
  assert.equal(await prisma.message.count({ where: { providerMessageId: accepted.providerMessageId } }), 0);

  // Explicit restarts of the same known request cannot generate another event.
  await inquiries.updateStatus({ inquiryId: inquiry.id, status: 'QUALIFYING' });
  await inquiries.updateStatus({ inquiryId: inquiry.id, status: 'WAITING_HUMAN' });
  assert.equal(await prisma.whatsAppNotificationDelivery.count({ where: { eventKey: `lead:${inquiry.id}` } }), 2);

  // Disabled events are ledgered but never replayed after enabling.
  await settingsService.save({ ...settings, enabled: false });
  await prisma.$transaction((tx) => enqueueNotificationEvent(tx, { key: 'disabled-event', event: 'CONVERSATION_STARTED', conversationId: conversation.id, prospect: 'Ana', details: 'WhatsApp: +525500000001' }));
  await settingsService.save(settings);
  await prisma.$transaction((tx) => enqueueNotificationEvent(tx, { key: 'disabled-event', event: 'CONVERSATION_STARTED', conversationId: conversation.id, prospect: 'Ana', details: 'WhatsApp: +525500000001' }));
  assert.equal(await prisma.whatsAppNotificationDelivery.count({ where: { eventKey: 'disabled-event' } }), 0);

  // Independent recipient outcomes, retry schedule, restart recovery and uncertain requests.
  const queue = async (key: string, event: NotificationEvent = 'CONVERSATION_STARTED') => {
    await prisma.$transaction((tx) => enqueueNotificationEvent(tx, { key, event, conversationId: conversation.id, inquiryId: inquiry.id, prospect: 'Ana', details: 'WhatsApp: +525500000001' }));
    await prisma.whatsAppNotificationDelivery.updateMany({ where: { eventKey: key }, data: { nextAttemptAt: new Date(0) } });
    return prisma.whatsAppNotificationDelivery.findFirstOrThrow({ where: { eventKey: key } });
  };
  const partial = await queue('partial', 'LEAD_PENDING');
  client.sendTemplate = async (params) => {
    if (params.to === recipients[0].phone) throw new MetaTemplateRequestError(true, 130429);
    return { messageId: `meta:${params.deliveryId}`, waId: params.to };
  };
  const beforeRetry = Date.now();
  await new NotificationDeliveryWorker(client).tick();
  let retry = await prisma.whatsAppNotificationDelivery.findFirstOrThrow({ where: { eventKey: partial.eventKey, recipientId: recipients[0].id } });
  assert.equal(retry.status, 'RETRY'); assert.equal(retry.attempts, 1);
  assert.ok(retry.nextAttemptAt.getTime() >= beforeRetry + 60_000);
  assert.equal(await prisma.whatsAppNotificationDelivery.count({ where: { eventKey: partial.eventKey, status: 'ACCEPTED' } }), 1);
  await prisma.whatsAppNotificationDelivery.update({ where: { id: retry.id }, data: { nextAttemptAt: new Date(0) } });
  await new NotificationDeliveryWorker(client).tick();
  retry = await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: retry.id } });
  assert.equal(retry.attempts, 2); assert.ok(retry.nextAttemptAt.getTime() >= Date.now() + 295_000);
  await prisma.whatsAppNotificationDelivery.update({ where: { id: retry.id }, data: { nextAttemptAt: new Date(0) } });
  await new NotificationDeliveryWorker(client).tick();
  assert.equal((await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: retry.id } })).status, 'FAILED');
  const uncertain = await queue('uncertain');
  client.sendTemplate = async () => { throw new TypeError('network timeout after accept'); };
  await new NotificationDeliveryWorker(client).tick();
  assert.equal((await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: uncertain.id } })).status, 'UNKNOWN');
  const interrupted = await queue('interrupted');
  await prisma.whatsAppNotificationDelivery.update({ where: { id: interrupted.id }, data: { status: 'PROCESSING', lockedAt: new Date(0), attempts: 1 } });
  await new NotificationDeliveryWorker(client).tick();
  assert.equal((await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: interrupted.id } })).status, 'UNKNOWN');
  await recordNotificationCallback({ id: 'late-accept', opaqueData: `internal-notification:${interrupted.id}`, status: 'delivered' });
  assert.equal((await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: interrupted.id } })).status, 'DELIVERED');

  // Callbacks may arrive before the POST response is committed.
  const racing = await queue('racing-callback');
  client.sendTemplate = async (params) => {
    await recordNotificationCallback({ id: 'racing-meta', status: 'read', opaqueData: `internal-notification:${params.deliveryId}` });
    return { messageId: 'racing-meta', waId: params.to };
  };
  await new NotificationDeliveryWorker(client).tick();
  assert.equal((await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: racing.id } })).status, 'READ');

  const waiting = await queue('takeover', 'LEAD_PENDING');
  await new SetConversationControlModeUseCase(repository).execute({ conversationId: conversation.id, controlMode: 'HUMAN' });
  await new SetConversationControlModeUseCase(repository).execute({ conversationId: conversation.id, controlMode: 'AI' });
  assert.equal(await prisma.whatsAppNotificationDelivery.count({ where: { eventKey: waiting.eventKey, status: 'CANCELLED' } }), 2);
  const superseded = await queue('superseded', 'LEAD_PENDING');
  await prisma.inquiry.create({ data: { conversationId: conversation.id, contactId: contact.id } });
  await new NotificationDeliveryWorker(client).tick();
  assert.equal((await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: superseded.id } })).status, 'CANCELLED');
  const newest = await prisma.inquiry.findFirstOrThrow({ where: { conversationId: conversation.id }, orderBy: { createdAt: 'desc' } });
  await prisma.inquiry.update({ where: { id: newest.id }, data: { countryId: country.id, familyId: family.id, studentAge: 18,
    qualificationJson: { residenceCountry: 'México', preferredStartStatus: 'UNDECIDED', weeksStatus: 'UNDECIDED' } } });
  await inquiries.updateStatus({ inquiryId: newest.id, status: 'WAITING_HUMAN' });
  assert.equal(await prisma.whatsAppNotificationDelivery.count({ where: { eventKey: `lead:${newest.id}` } }), 2);
  await repository.update({ conversationId: conversation.id, status: 'CLOSED' });
  await repository.update({ conversationId: conversation.id, status: 'OPEN' });
  assert.equal(await prisma.whatsAppNotificationDelivery.count({ where: { eventKey: `lead:${newest.id}`, status: 'CANCELLED' } }), 2);
  const inactive = await queue('inactive');
  await settingsService.save({ ...settings, recipients: recipients.map((r) => ({ ...r, enabled: false })), enabled: false });
  await new NotificationDeliveryWorker(client).tick();
  assert.equal((await prisma.whatsAppNotificationDelivery.findUniqueOrThrow({ where: { id: inactive.id } })).status, 'CANCELLED');
  settings = await settingsService.save({ ...settings, enabled: false, recipients: [recipients[0]] });
  assert.equal(settings.recipients[0].id, recipients[0].id);
  assert.equal(await prisma.whatsAppNotificationRecipient.count({ where: { deletedAt: { not: null } } }), 1);
  assert.equal((await settingsService.deliveries(1, 'CANCELLED')).items.every((item) => item.status === 'CANCELLED'), true);

  const admin = await prisma.adminUser.create({ data: { id: randomUUID(), email: `${randomUUID()}@example.com`, name: 'Test admin', passwordHash: 'unused', role: 'ADMIN' } });
  const token = await createAdminAccessToken(admin);
  const app = createApp(); const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api/settings/whatsapp-notifications`;
  for (const [path, method] of [['', 'GET'], ['', 'PUT'], ['/verify-templates', 'POST'], ['/test', 'POST'], ['/deliveries', 'GET']])
    assert.equal((await fetch(`${base}${path}`, { method })).status, 401);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(base, { headers })).status, 200);
  assert.equal((await fetch(base, { headers, method: 'PUT', body: JSON.stringify({ invalid: true }) })).status, 400);
  assert.equal((await fetch(`${base}/deliveries?status=UNKNOWN&page=1`, { headers })).status, 200);
});
