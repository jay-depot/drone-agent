import { useSessionKeyAlerts } from '@/hooks/use-session-key-alerts';

/**
 * Persistent alert bar for a session-key displacement (ADR 333). Renders at
 * the top of the main content while the coordinating WebSocket has seen a
 * `node.sessionKeyDisplaced` event; clears itself after the alert window.
 */
export function SessionKeyAlertBar() {
  const alert = useSessionKeyAlerts();
  if (!alert) {
    return null;
  }
  const reason = alert.hadLiveConnection
    ? 'a second connection claimed its identity'
    : 'its identity was replaced faster than expected';
  return (
    <div
      role="alert"
      className="mb-4 p-3 rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-sm"
    >
      ⚠ Session key displaced for <strong>{alert.identityId}</strong> — {reason}
      . This may be a stolen-identity attack.
    </div>
  );
}
