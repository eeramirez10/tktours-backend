import assert from 'node:assert/strict';
import test from 'node:test';
import { prisma } from '../../../../shared/infrastructure/database/prisma.js';
import { ResourceDeliveryGuardService } from '../../../resources/application/services/resource-delivery-guard.service.js';
import { MetaWhatsAppInboundService } from './meta-whatsapp-inbound.service.js';
import { ValidationAppError } from '../../../../shared/domain/errors/app-error.js';
test('summary, two PDFs, residence question: persist independent transport IDs and resume only the failed question', async (t) => {
  const original = { read: prisma.conversation.findUniqueOrThrow, update: prisma.message.update, guard: ResourceDeliveryGuardService.prototype.prepareDelivery };
  t.after(() => { prisma.conversation.findUniqueOrThrow = original.read; prisma.message.update = original.update; ResourceDeliveryGuardService.prototype.prepareDelivery = original.guard; });
  const urls = ['https://example.com/a.pdf', 'https://example.com/b.pdf'];
  const messages: any[] = [{ id: 'main', text: 'Folletos y precios', direction: 'OUTBOUND', mediaUrl: urls[0], metadata: { mediaUrls: urls, lifecycle: { inquiryId: 'inquiry' }, sequence: 0 } },
    { id: 'follow', direction: 'OUTBOUND', text: '¿En qué país vive el estudiante?', metadata: { sequence: 1 } }];
  let cached = false; let fail = true; let modelCalls = 0;
  prisma.conversation.findUniqueOrThrow = (async () => ({ id: 'conversation', controlMode: 'AI', messages: cached ? messages : [] })) as never;
  prisma.message.update = (async ({ where, data }: any) => { Object.assign(messages.find((m) => m.id === where.id), data); }) as never;
  ResourceDeliveryGuardService.prototype.prepareDelivery = async () => ({ urls, versions: [] });
  const sent: string[] = [];
  const service = new MetaWhatsAppInboundService({ runTurn: async () => { modelCalls++; return { context: { activeInquiry: { id: 'inquiry' } }, modelResponse: { structured: { replyText: messages[0].text } }, persistedConversation: { messages }, outboundMessages: messages }; } } as never,
    undefined, undefined, { sendMessage: async ({ body, mediaUrl }: any) => { sent.push(body ?? mediaUrl); if (body === messages[1].text && fail) throw new ValidationAppError('rejected', { status: 400 }); return { messageId: `provider-${sent.length}`, status: 'ACCEPTED' }; } } as never);
  const job = { conversationId: 'conversation', messageId: 'incoming', recipientWaId: '525555000001' };
  await assert.rejects(service.processPersistedMessage(job), /rejected/);
  assert.deepEqual(sent, ['Folletos y precios', ...urls, messages[1].text]);
  assert.ok(messages[0].providerMessageId); assert.equal(messages[1].metadata.metaStatus, 'FAILED');
  cached = true; fail = false; await service.processPersistedMessage(job);
  assert.deepEqual(sent.slice(4), [messages[1].text]); assert.equal(modelCalls, 1);
  assert.ok(messages[1].providerMessageId);
});
