import assert from 'node:assert/strict';
import test from 'node:test';
import { notificationProspectData } from './notification-prospect.js';
import { templateBodies, templateExamples } from './notification-policy.js';

const contact = { firstName: 'Ana', lastName: 'García', waId: '525512345678', email: 'ana@example.com', city: 'Puebla' };
test('first-contact notices include available identity and WhatsApp without fabricating qualification data', () => {
  assert.deepEqual(notificationProspectData({ waId: contact.waId }, null, 'Ana en WhatsApp'), {
    prospect: 'Ana en WhatsApp', details: 'WhatsApp: +525512345678',
  });
  assert.equal(notificationProspectData(contact, null, 'Nombre de perfil').prospect, 'Ana García');
  assert.equal(notificationProspectData({ waId: contact.waId }).prospect, contact.waId);
  assert.deepEqual(notificationProspectData(), { prospect: 'Nuevo prospecto', details: 'Datos pendientes de captura' });
});
test('lead summaries use the captured program, destination, age, dates and accommodation', () => {
  const inquiry = { country: { name: 'Canadá' }, location: { name: 'Montreal' }, family: { name: 'Campamentos' },
    program: { name: 'Campamento de verano' }, studentAge: 16, preferredStartMonth: 7, preferredStartYear: 2027, weeks: 4,
    accommodationType: { name: 'Familia anfitriona' }, qualificationJson: { residenceCountry: 'México' } };
  const result = notificationProspectData(contact, inquiry);
  assert.equal(result.prospect, 'Ana García');
  for (const field of ['WhatsApp: +525512345678', 'Correo: ana@example.com', 'Destino: Canadá, Montreal',
    'Programa: Campamento de verano', 'Edad: 16 años', 'Inicio: julio 2027', 'Duración: 4 semanas',
    'Alojamiento: Familia anfitriona', 'Residencia: Puebla, México']) assert.ok(result.details.includes(field), field);
  assert.equal(result.details.includes('http'), false);
});
test('undecided preferences are explicit only when recorded and circuits use captured trip days', () => {
  const empty = notificationProspectData(contact, {});
  assert.equal(empty.details.includes('Inicio'), false); assert.equal(empty.details.includes('Duración'), false);
  const undecided = notificationProspectData(contact, { qualificationJson: { preferredStartStatus: 'UNDECIDED', weeksStatus: 'UNDECIDED' } });
  assert.match(undecided.details, /Inicio: Por definir/); assert.match(undecided.details, /Duración: Por definir/);
  assert.match(notificationProspectData(contact, { qualificationJson: { requestMode: 'CIRCUITS', tripDays: 12 } }).details, /Duración: 12 días/);
  assert.match(notificationProspectData(contact, { weeks: 1, qualificationJson: { tripDays: 12 } }).details, /Duración: 1 semana/);
});
test('parameters are bounded, single-line snapshots and never copy notes, arbitrary JSON or panel links', () => {
  const privateContact = { ...contact, firstName: `Ana\n${'X'.repeat(500)}`, email: 'a\tb@example.com', notes: 'https://panel.example.com/conversations?conversation=private' };
  const result = notificationProspectData(privateContact, { country: { name: 'D'.repeat(1000) }, family: { name: 'F'.repeat(1000) },
    program: { name: 'P'.repeat(1000) }, location: { name: 'L'.repeat(1000) }, accommodationType: { name: 'A'.repeat(1000) },
    cityOfResidence: 'C'.repeat(1000), qualificationJson: { internalLink: privateContact.notes } });
  assert.ok(result.prospect.length <= 120); assert.ok(result.details.length <= 650);
  assert.equal(/[\r\n\t]/.test(result.prospect + result.details), false); assert.equal(result.details.includes('http'), false);
  for (const body of Object.values(templateBodies)) {
    assert.equal(body.includes('http'), false); assert.equal(body.includes('Abre su ficha'), false);
    assert.ok(body.replace('{{1}}', result.prospect).replace('{{2}}', result.details).length < 1024);
  }
  for (const sample of Object.values(templateExamples)) assert.equal(sample.details.includes('http'), false);
});
