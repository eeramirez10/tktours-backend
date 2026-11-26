import assert from 'node:assert/strict';
import test from 'node:test';
import { callbackStatus, configSignature, notificationPhone, settingsSchema, templateBodies } from './notification-policy.js';
import { compatibleTemplate } from './notification-settings.service.js';
import { MetaTemplateRequestError, MetaWhatsAppClient } from '../whatsapp/infrastructure/clients/meta-whatsapp.client.js';

const config = { enabled: false, startedTemplate: 'started', startedLanguage: 'es_MX', pendingTemplate: 'pending', pendingLanguage: 'en', recipients: [] };
test('international normalization rejects invalid numbers and formatting/Mexican legacy duplicates', () => {
  assert.equal(notificationPhone('+52 (55) 1234-5678'), '525512345678');
  assert.equal(notificationPhone('0052 55 1234 5678'), '525512345678');
  assert.equal(notificationPhone('5215512345678'), '525512345678');
  for (const phone of ['555', '000555123456', '+52abc5512345678']) assert.throws(() => notificationPhone(phone));
  assert.equal(settingsSchema.safeParse({ ...config, recipients: ['+52 55 1234 5678', '5215512345678'].map((phone) => ({ phone, name: 'Equipo', enabled: true, events: ['LEAD_PENDING'] })) }).success, false);
  assert.equal(settingsSchema.safeParse(config).success, true);
  assert.equal(configSignature(config), configSignature({ ...config, panelUrl: 'https://unused.example.com' } as typeof config));
});
test('approval requires the correct language, positional body and compatible static components', () => {
  const template = { name: 'started', status: 'APPROVED', language: 'es_MX', components: [{ type: 'BODY', text: templateBodies.CONVERSATION_STARTED }] };
  assert.equal(compatibleTemplate(template, 'started', 'CONVERSATION_STARTED'), true);
  assert.equal(compatibleTemplate({ ...template, components: [{ type: 'BODY', text: '👋 TKTours: {{1}} inició una conversación.\nAbre su ficha: {{2}}\nIngresa al sistema para revisarla.' }] }, 'started', 'CONVERSATION_STARTED'), false);
  for (const patch of [{ language: 'es' }, { status: 'PENDING' }, { parameter_format: 'NAMED' }, { name: 'other' },
    { components: [{ type: 'BODY', text: '{{1}} {{3}}' }] },
    { components: [...template.components, { type: 'HEADER', format: 'IMAGE' }] },
    { components: [...template.components, { type: 'BUTTONS' }] },
  ]) assert.equal(compatibleTemplate({ ...template, ...patch }, 'started', 'CONVERSATION_STARTED'), false);
});
test('each template verifies its registered locale independently and locale changes invalidate prior tests', () => {
  const lead = { name: 'pending', status: 'APPROVED', language: 'en', parameter_format: 'POSITIONAL', components: [{ type: 'BODY', text: templateBodies.LEAD_PENDING }] };
  assert.equal(compatibleTemplate(lead, 'pending', 'LEAD_PENDING', 'en'), true);
  assert.equal(compatibleTemplate(lead, 'pending', 'LEAD_PENDING', 'es_MX'), false);
  assert.equal(compatibleTemplate(lead, 'pending', 'LEAD_PENDING', 'en_US'), false);
  assert.notEqual(configSignature(config), configSignature({ ...config, pendingLanguage: 'es_MX' }));
  assert.equal(settingsSchema.parse({ ...config, startedLanguage: undefined, pendingLanguage: undefined }).pendingLanguage, 'en');
  assert.equal(settingsSchema.safeParse({ ...config, pendingLanguage: 'not-a-locale' }).success, false);
});
test('repeated and out-of-order callbacks never regress delivered/read state', () => {
  assert.equal(callbackStatus('PROCESSING', 'read'), 'READ');
  assert.equal(callbackStatus('READ', 'sent'), 'READ');
  assert.equal(callbackStatus('DELIVERED', 'failed'), 'DELIVERED');
  assert.equal(callbackStatus('FAILED', 'delivered'), 'DELIVERED');
  assert.equal(callbackStatus('UNKNOWN', 'delivered'), 'DELIVERED');
});
test('template transport uses existing credentials and classifies only explicit rejections as retryable', async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const client = new MetaWhatsAppClient();
  const input = { to: '+525512345678', name: 'started', language: 'es_MX', prospect: 'Ana García', details: 'WhatsApp: +525512345678 · Destino: Canadá', deliveryId: 'delivery' };
  globalThis.fetch = async (_url, options) => {
    const payload = JSON.parse(String(options?.body));
    assert.equal(payload.type, 'template'); assert.equal(payload.template.language.code, input.language);
    assert.deepEqual(payload.template.components[0].parameters.map((p: { text: string }) => p.text), [input.prospect, input.details]);
    assert.equal(JSON.stringify(payload.template).includes('http'), false);
    assert.equal(payload.biz_opaque_callback_data, 'internal-notification:delivery');
    return Response.json({ messages: [{ id: 'meta-id' }], contacts: [{ wa_id: '5215512345678' }] });
  };
  assert.deepEqual(await client.sendTemplate(input), { messageId: 'meta-id', waId: '5215512345678' });
  input.language = 'en';
  assert.deepEqual(await client.sendTemplate(input), { messageId: 'meta-id', waId: '5215512345678' });
  globalThis.fetch = async () => Response.json({ error: { code: 130429 } }, { status: 429 });
  await assert.rejects(client.sendTemplate(input), (error) => error instanceof MetaTemplateRequestError && error.transient);
  globalThis.fetch = async () => Response.json({ error: { code: 132001 } }, { status: 400 });
  await assert.rejects(client.sendTemplate(input), (error) => error instanceof MetaTemplateRequestError && !error.transient);
  globalThis.fetch = async () => { throw new TypeError('network lost'); };
  await assert.rejects(client.sendTemplate(input), (error) => !(error instanceof MetaTemplateRequestError));
});
