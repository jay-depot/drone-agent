import type { FastifyInstance } from 'fastify';
import {
  isBeaconApproved,
  isCoordinatorTrusted,
} from '../coordinator-trust.js';

export default function coordinatorTrustRoutes(app: FastifyInstance) {
  // Report the current coordinator trust state (used by agents to surface
  // both gate halves to the user).
  app.get('/coordinator/trust', async () => {
    return {
      fingerprintTrusted: isCoordinatorTrusted(),
      beaconApproved: isBeaconApproved(),
    };
  });
}
