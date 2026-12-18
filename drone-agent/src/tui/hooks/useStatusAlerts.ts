/**
 * Hook that polls plugin-contributed status alerts.
 *
 * The alert providers read in-memory caches, so polling is cheap. A tick is
 * required because nothing else re-renders the App while the agent is idle:
 * `useStatusBar` bails out of its state update when the values do not change,
 * so a widget-style pull alone would leave a recovered alert on screen.
 */

import { useEffect, useState } from 'react';
import {
  isStatusAlertProvider,
  type StatusAlert,
  type StatusAlertProvider,
} from '../types.js';
import type { DronePluginEngine } from '../../runtime/plugin-engine.js';

/** How often the alert providers are polled. */
export const STATUS_ALERT_POLL_MS = 5_000;

type EngineSlice = Pick<DronePluginEngine, 'listPlugins' | 'getCapability'>;

/** Read every enabled plugin's alert, in plugin order. */
export function collectStatusAlerts(engine: EngineSlice): StatusAlert[] {
  const alerts: StatusAlert[] = [];
  for (const plugin of engine.listPlugins()) {
    if (!plugin.enabled) {
      continue;
    }
    const candidate = engine.getCapability<StatusAlertProvider>(plugin.id);
    if (!candidate || !isStatusAlertProvider(candidate)) {
      continue;
    }
    const alert = candidate.getStatusAlert();
    if (alert) {
      alerts.push(alert);
    }
  }
  return alerts;
}

export function useStatusAlerts(
  engine: EngineSlice,
  intervalMs: number = STATUS_ALERT_POLL_MS
): StatusAlert[] {
  const [alerts, setAlerts] = useState<StatusAlert[]>([]);

  useEffect(() => {
    const refresh = (): void => {
      setAlerts(prev => {
        const next = collectStatusAlerts(engine);
        // Identity-stable compare: without it every tick replaces the array
        // and re-renders the bar for no reason.
        if (
          prev.length === next.length &&
          prev.every(
            (a, i) =>
              a.id === next[i].id &&
              a.text === next[i].text &&
              a.severity === next[i].severity
          )
        ) {
          return prev;
        }
        return next;
      });
    };
    refresh();
    const id = setInterval(refresh, intervalMs);
    return () => clearInterval(id);
  }, [engine, intervalMs]);

  return alerts;
}
