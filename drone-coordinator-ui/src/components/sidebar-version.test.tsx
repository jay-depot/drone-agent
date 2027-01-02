import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { SidebarVersion } from '@/components/sidebar-version';
import { AuthProvider } from '@/hooks/use-auth';
import type { ReactNode } from 'react';

function wrapper({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

function stubHealth(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse(200, body))
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SidebarVersion', () => {
  it('renders the version from the health payload, not a hardcoded value', async () => {
    stubHealth({ status: 'ok', version: '9.9.9' });

    render(<SidebarVersion />, { wrapper });

    await waitFor(() => {
      expect(screen.getByText('v9.9.9')).toBeInTheDocument();
    });
  });

  it('renders nothing when the health payload has no version', async () => {
    stubHealth({ status: 'ok' });

    const { container } = render(<SidebarVersion />, { wrapper });

    await waitFor(() => {
      expect(screen.queryByText(/^v/)).toBeNull();
    });
    expect(container.textContent).toBe('');
  });
});
