import { useCoordinatorHealth } from '@/hooks/use-coordinator-health';

/**
 * Renders the running coordinator's package version, read from the /health
 * payload, so the sidebar reflects the package that is serving this UI rather
 * than a hardcoded constant. Renders nothing while the version is unknown.
 */
export function SidebarVersion() {
  const { data } = useCoordinatorHealth();
  if (!data?.version) return null;
  return <>v{data.version}</>;
}
