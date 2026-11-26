import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationalStyle } from './conversation-style.js';
import { travelOptions } from './travel-options.js';
import { ConciergeOrchestratorService } from '../application/services/concierge-orchestrator.service.js';
import { interpretation } from '../../../scripts/fixtures/concierge-interpretation.js';
const resources = [
  { resourceTitle: 'ELI', year: 2027, validFrom: '2027-07-04', validUntil: '2027-08-01', minWeeks: 2, maxWeeks: 4 },
  { resourceTitle: 'FLAP', year: 2027, validFrom: '2027-06-20', validUntil: '2027-08-14', minWeeks: 2, maxWeeks: 8 },
];
test('months and weeks belong to each brochure and fit the full requested stay', () => {
  const months = travelOptions(resources, 'preferredStartMonth', null, 3, null);
  assert.match(months, /ELI: julio/); assert.match(months, /FLAP: junio, julio/); assert.doesNotMatch(months, /agosto/);
  const durations = travelOptions(resources, 'weeks', 7, null, null);
  assert.match(durations, /ELI: 2, 3, 4 semanas/); assert.match(durations, /FLAP: 2, 3, 4, 5, 6 semanas/);
  assert.doesNotMatch(durations, /7, 8/); assert.match(durations, /no lo tienes definido/);
  assert.match(travelOptions([], 'weeks', 1, null, null), /requieren confirmación/);
});
test('acknowledgements vary without altering resource titles or confirmed amounts', () => {
  const text = conversationalStyle('¡Perfecto! 😊\n• Programa Perfecto: 2,700 CAD\n\nPerfecto, ¿en qué país vive?', ['Claro']);
  assert.match(text, /^Muy bien/); assert.match(text, /Programa Perfecto: 2,700 CAD/);
  assert.notEqual(conversationalStyle('Perfecto, gracias', ['Claro']), conversationalStyle('Perfecto, gracias', ['Muy bien']));
});
const parsed = { replyText: 'Texto del modelo', missingFields: [], nextStage: 'START', shouldAskFollowUp: false, detectedNeed: 'UNKNOWN' };
test('first greeting requests the full name before any menu; a known name sees the verified menu', async () => {
  const service: any = new ConciergeOrchestratorService();
  const context: any = { interpretation: interpretation({ intent: 'GREETING' }), conversation: { messages: [], contact: null }, availableCourseTypes: [{ familyKey: 'CAMP', name: 'Campamentos' }] };
  const first = await service.applyReplyPolicy(parsed, context, {});
  assert.match(first.structured.replyText, /¡Holaaa! 👋😃/);
  assert.match(first.structured.replyText, /🌎✈️💙/);
  assert.match(first.structured.replyText, /🤩✨/);
  assert.match(first.structured.replyText, /nombre completo/); assert.doesNotMatch(first.structured.replyText, /1\)/);
  context.conversation.contact = { firstName: 'Luz de María', lastName: 'Leon' };
  const known = await service.applyReplyPolicy(parsed, context, {});
  assert.match(known.structured.replyText, /Hola, Luz de María/); assert.match(known.structured.replyText, /1\) Campamentos/);
});
