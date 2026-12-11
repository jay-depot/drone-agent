import type React from 'react';
/**
 * Persistent alert region for the TUI.
 *
 * Renders one line per alert, stacked above the input line. Returns null when
 * there are no alerts, so the region costs nothing while everything is
 * healthy. Unlike a chat-log notice, an alert stays visible until the plugin
 * stops reporting it.
 */

import { Box, Text } from 'ink';
import type { StatusAlert } from '../types.js';
import type { DroneColorScheme } from '../theme.js';

export function AlertBar({
  alerts,
  scheme,
}: {
  alerts: StatusAlert[];
  scheme: DroneColorScheme;
}): React.JSX.Element | null {
  if (alerts.length === 0) {
    return null;
  }

  return (
    <Box flexDirection="column" width="100%">
      {alerts.map(alert => (
        <Text
          key={alert.id}
          color={alert.severity === 'error' ? scheme.error : scheme.warning}
          wrap="wrap"
        >
          {`⚠ ${alert.text}`}
        </Text>
      ))}
    </Box>
  );
}
