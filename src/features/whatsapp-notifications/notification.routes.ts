import { Router, type RequestHandler } from 'express';
import { z, ZodError } from 'zod';
import { ValidationAppError } from '../../shared/domain/errors/app-error.js';
import { notificationEvents } from './notification-policy.js';
import { NotificationSettingsService } from './notification-settings.service.js';

export const notificationSettingsRoutes = Router();
const service = new NotificationSettingsService();
const route = (handler: RequestHandler): RequestHandler => async (req, res, next) => {
  try { await handler(req, res, next); } catch (error) {
    next(error instanceof ZodError ? new ValidationAppError(error.issues.map((issue) => issue.message).join(' ')) : error);
  }
};
const base = '/settings/whatsapp-notifications';
notificationSettingsRoutes.get(base, route(async (_req, res) => { res.json(await service.get()); }));
notificationSettingsRoutes.put(base, route(async (req, res) => { res.json(await service.save(req.body)); }));
notificationSettingsRoutes.post(`${base}/verify-templates`, route(async (_req, res) => { res.json(await service.verify()); }));
notificationSettingsRoutes.post(`${base}/test`, route(async (req, res) => {
  const input = z.object({ recipientId: z.uuid(), event: z.enum(notificationEvents) }).parse(req.body);
  res.status(202).json(await service.test(input.recipientId, input.event));
}));
notificationSettingsRoutes.get(`${base}/deliveries`, route(async (req, res) => {
  const query = z.object({ page: z.coerce.number().int().min(1).max(1000000).default(1),
    status: z.enum(['PENDING', 'PROCESSING', 'SENDING', 'RETRY', 'ACCEPTED', 'DELIVERED', 'READ', 'FAILED', 'UNKNOWN', 'CANCELLED']).optional(),
  }).parse(req.query);
  res.json(await service.deliveries(query.page, query.status));
}));
