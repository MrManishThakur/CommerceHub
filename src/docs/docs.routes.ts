import { Router } from 'express';
import { serve, setup } from 'swagger-ui-express';
import { buildOpenApi } from './openapi';

const document = buildOpenApi(); // the same for every request

/** Public: it describes the API, but contains no data. */
export const docsRoutes = Router();
docsRoutes.get('/openapi.json', (_req, res) => {
  res.json(document);
});
docsRoutes.use('/', serve, setup(document, { customSiteTitle: 'CommerceHub API' }));
