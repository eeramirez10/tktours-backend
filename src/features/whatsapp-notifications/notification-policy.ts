import { createHash } from 'node:crypto';
import { z } from 'zod';

export const notificationEvents = ['CONVERSATION_STARTED', 'LEAD_PENDING'] as const;
export type NotificationEvent = typeof notificationEvents[number];
export const templateBodies: Record<NotificationEvent, string> = {
  CONVERSATION_STARTED: '👋 TKTours: nuevo prospecto por WhatsApp.\nProspecto: {{1}}\nInformación disponible: {{2}}\nConversación iniciada.',
  LEAD_PENDING: '🔔 TKTours: nuevo lead pendiente de atención.\nProspecto: {{1}}\nInformación del prospecto: {{2}}\nCaptura completa. En espera de asesor',
};

export const templateExamples: Record<NotificationEvent, { prospect: string; details: string }> = {
  CONVERSATION_STARTED: { prospect: 'Ana García', details: 'WhatsApp: +525512345678' },
  LEAD_PENDING: { prospect: 'Ana García', details: 'WhatsApp: +525512345678 · Correo: ana@example.com · Destino: Canadá · Programa: Campamentos · Edad: 16 años · Inicio: julio 2027 · Duración: 4 semanas' },
};

export function notificationPhone(value: string): string {
  let phone = value.replace(/[\s()+.\-]/g, '').replace(/^00/, '');
  // Meta can return the historical Mexican mobile prefix 521 for a +52 number.
  if (/^521\d{10}$/.test(phone)) phone = `52${phone.slice(3)}`;
  if (!/^[1-9]\d{7,14}$/.test(phone)) throw new Error('Usa un número internacional válido con código de país.');
  return phone;
}
const phoneSchema = z.string().transform((value, ctx) => {
  try { return notificationPhone(value); } catch (error) {
    ctx.addIssue({ code: 'custom', message: (error as Error).message }); return z.NEVER;
  }
});
const templateName = z.string().trim().regex(/^[a-z0-9_]{1,512}$/);
const templateLanguage = z.enum(['es_MX', 'es', 'en', 'en_US', 'en_GB']);
export const settingsSchema = z.object({
  enabled: z.boolean(),
  startedTemplate: templateName,
  startedLanguage: templateLanguage.default('es_MX'),
  pendingTemplate: templateName,
  pendingLanguage: templateLanguage.default('en'),
  recipients: z.array(z.object({
    id: z.uuid().optional(), name: z.string().trim().min(1).max(100), phone: phoneSchema,
    enabled: z.boolean(), events: z.array(z.enum(notificationEvents)).min(1).max(2).refine((events) => new Set(events).size === events.length),
  })).max(100),
}).superRefine((input, ctx) => {
  if (new Set(input.recipients.map((recipient) => recipient.phone)).size !== input.recipients.length)
    ctx.addIssue({ code: 'custom', path: ['recipients'], message: 'Hay números duplicados, aunque tengan formatos diferentes.' });
  const ids = input.recipients.flatMap((r) => r.id ? [r.id] : []);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: ['recipients'], message: 'Hay identificadores duplicados.' });
});
export type NotificationSettingsInput = z.infer<typeof settingsSchema>;
export type TemplateSettings = Pick<NotificationSettingsInput, 'startedTemplate' | 'pendingTemplate'> & { startedLanguage: string; pendingLanguage: string };
export function notificationTemplate(config: TemplateSettings, event: NotificationEvent) {
  return event === 'CONVERSATION_STARTED'
    ? { name: config.startedTemplate, language: config.startedLanguage }
    : { name: config.pendingTemplate, language: config.pendingLanguage };
}
export function configSignature(config: TemplateSettings): string {
  return createHash('sha256').update(JSON.stringify([config.startedTemplate, config.startedLanguage, config.pendingTemplate, config.pendingLanguage, templateBodies])).digest('hex');
}
export function callbackStatus(current: string, incoming: string): string {
  const status = ({ sent: 'ACCEPTED', delivered: 'DELIVERED', read: 'READ', failed: 'FAILED' } as Record<string, string>)[incoming];
  if (!status || current === 'READ' || (current === 'DELIVERED' && status !== 'READ')) return current;
  if (current === 'FAILED' && status === 'ACCEPTED') return current;
  return status;
}
