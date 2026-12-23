import type { FastifyInstance } from 'fastify';
import { getCoordinatorFingerprint } from '../coordinator-tls.js';
import { readCoordinatorVersion } from '../version.js';

export default function healthRoutes(app: FastifyInstance) {
  app.get('/health', async () => {
    const fingerprint = getCoordinatorFingerprint();
    return {
      status: 'ok',
      version: await readCoordinatorVersion(),
      timestamp: Date.now(),
      ...(fingerprint ? { tlsFingerprint: fingerprint } : {}),
    };
  });
}
