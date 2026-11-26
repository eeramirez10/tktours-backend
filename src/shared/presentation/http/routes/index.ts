import { notificationSettingsRoutes } from '../../../../features/whatsapp-notifications/notification.routes.js';
import { Router } from 'express';

import { catalogRoutes } from '../../../../features/catalog/presentation/http/routes/catalog.routes.js';
import { adminAuthRoutes } from '../../../../features/auth/presentation/http/routes/admin-auth.routes.js';
import { conversationsRoutes } from '../../../../features/conversations/presentation/http/routes/conversations.routes.js';
import { inquiriesRoutes } from '../../../../features/inquiries/presentation/http/routes/inquiries.routes.js';
import {
  publicResourceDownloadRoutes,
  resourcesRoutes,
} from '../../../../features/resources/presentation/http/routes/resources.routes.js';
import { requireAdminAuth } from '../../../../features/auth/presentation/http/middlewares/require-admin-auth.middleware.js';
import { healthRoute } from './health.route.js';
import { conciergeRoutes } from '../../../../features/concierge/presentation/http/routes/concierge.routes.js';
import { metaWhatsAppRoutes } from '../../../../features/whatsapp/presentation/http/routes/meta-whatsapp.routes.js';
import { whatsappAccountRoutes } from '../../../../features/whatsapp/presentation/http/routes/whatsapp-account.routes.js';

export const apiRouter = Router();

apiRouter.use(healthRoute);
apiRouter.use(metaWhatsAppRoutes);
apiRouter.use('/api/auth', adminAuthRoutes);
apiRouter.use('/api', publicResourceDownloadRoutes);
apiRouter.use('/api', requireAdminAuth);
apiRouter.use('/api', whatsappAccountRoutes);
apiRouter.use('/api', catalogRoutes);
apiRouter.use('/api', resourcesRoutes);
apiRouter.use('/api', inquiriesRoutes);
apiRouter.use('/api', conversationsRoutes);
apiRouter.use('/api', conciergeRoutes);

apiRouter.use('/api', notificationSettingsRoutes);
