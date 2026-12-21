import { useApi } from './use-api';

/** The payload served by the coordinator's GET /health endpoint. */
export interface CoordinatorHealth {
  status?: string;
  version?: string;
  tlsFingerprint?: string;
}

/**
 * Fetch the coordinator's /health payload. The sidebar version footer and the
 * settings page both read it, so the endpoint and the payload shape live here
 * once.
 */
export function useCoordinatorHealth() {
  return useApi<CoordinatorHealth>('/health');
}
