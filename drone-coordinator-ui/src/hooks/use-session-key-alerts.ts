import { useEffect, useState } from 'react';
import { useWebSocket } from './use-websocket';
import type { WsEventMessage } from '@/lib/types';

/** How long a displacement alert stays visible before it clears on its own. */
export const SESSION_KEY_ALERT_MS = 5 * 60_000;

export interface SessionKeyAlert {
  identityId: string;
  hadLiveConnection: boolean;
  rateExceeded: boolean;
}

/**
 * Surface `node.sessionKeyDisplaced` events (ADR 333) as a persistent alert
 * entry. A displacement means a second session key was issued for an identity
 * while the previous one was still connected, or replacements came faster than
 * the rate threshold — a possible stolen-identity attack. The alert clears
 * itself after {@link SESSION_KEY_ALERT_MS}.
 */
export function useSessionKeyAlerts(): SessionKeyAlert | null {
  const { subscribe } = useWebSocket();
  const [alert, setAlert] = useState<SessionKeyAlert | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe('event', msg => {
      const eventMsg = msg as WsEventMessage;
      if (eventMsg.eventType !== 'node.sessionKeyDisplaced') return;
      const payload =
        typeof eventMsg.payload === 'object' && eventMsg.payload !== null
          ? (eventMsg.payload as {
              identityId?: string;
              hadLiveConnection?: boolean;
              rateExceeded?: boolean;
            })
          : undefined;
      if (!payload?.identityId) return;
      setAlert({
        identityId: payload.identityId,
        hadLiveConnection: payload.hadLiveConnection === true,
        rateExceeded: payload.rateExceeded === true,
      });
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setAlert(null), SESSION_KEY_ALERT_MS);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [subscribe]);

  return alert;
}
