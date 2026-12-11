import type { FastifyInstance } from 'fastify';
import { getCoordinatorFingerprint } from '../coordinator-tls.js';

export default function healthRoutes(app: FastifyInstance) {
  app.get('/health', async () => {
    const fingerprint = getCoordinatorFingerprint();
    return {
      status: 'ok',
      timestamp: Date.now(),
      ...(fingerprint ? { tlsFingerprint: fingerprint } : {}),
    };
  });
}
