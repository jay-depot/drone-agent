import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SettingsPage from '@/pages/settings';
import { AuthProvider } from '@/hooks/use-auth';
import { ToastProvider } from '@/hooks/use-toast';
import type { ReactNode } from 'react';

function wrapper({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <AuthProvider>
        <MemoryRouter>{children}</MemoryRouter>
      </AuthProvider>
    </ToastProvider>
  );
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

function renderSettings() {
  return render(<SettingsPage />, { wrapper });
}

function stubFetch(health: Response) {
  const mockFetch = vi.fn(async (url: string) => {
    if (url === '/health') {
      return health;
    }
    if (url === '/api/config') {
      return jsonResponse(200, []);
    }
    return jsonResponse(404, { error: 'unexpected call' });
  });
  vi.stubGlobal('fetch', mockFetch);
  return mockFetch;
}

describe('SettingsPage coordinator status', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the status reported by the health payload, not a hardcoded value', async () => {
    stubFetch(jsonResponse(200, { status: 'degraded', timestamp: 1 }));

    renderSettings();

    // The status must come from the payload — a hardcoded "ok" would fail.
    await waitFor(() => {
      expect(screen.getByText('degraded')).toBeInTheDocument();
    });
    expect(screen.queryByText('ok')).toBeNull();
  });

  it('shows the TLS fingerprint from the health payload when present', async () => {
    stubFetch(
      jsonResponse(200, {
        status: 'ok',
        timestamp: 1,
        tlsFingerprint: 'AA:BB:CC',
      })
    );

    renderSettings();

    await waitFor(() => {
      expect(screen.getByText('AA:BB:CC')).toBeInTheDocument();
    });
  });

  it('shows (HTTPS disabled) when the health payload omits the fingerprint', async () => {
    stubFetch(jsonResponse(200, { status: 'ok', timestamp: 1 }));

    renderSettings();

    await waitFor(() => {
      expect(screen.getByText('(HTTPS disabled)')).toBeInTheDocument();
    });
  });

  it('shows an error banner when the health request fails', async () => {
    stubFetch(jsonResponse(500, { error: 'boom' }));

    renderSettings();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
  });
});
