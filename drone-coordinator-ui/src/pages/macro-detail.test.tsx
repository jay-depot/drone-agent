import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import MacroDetailPage from './macro-detail';
import { AuthProvider } from '@/hooks/use-auth';
import { ToastProvider } from '@/hooks/use-toast';

const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
})();

Object.defineProperty(window, 'localStorage', { value: localStorageMock });

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

function renderDetail() {
  return render(
    <ToastProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={['/macros/deploy-macro']}>
          <Routes>
            <Route path="/macros/:id" element={<MacroDetailPage />} />
            <Route path="/macros" element={<div>Macros list</div>} />
            <Route path="/macros/:id/edit" element={<div>Macro editor</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ToastProvider>
  );
}

const macro = {
  id: 'deploy-macro',
  description: 'Deploy the stack',
  body: '#! /deploy-macro Deploy the stack\n/deploy',
  scope: 'coordinator',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

describe('MacroDetailPage', () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(deleteResponse: Response) {
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (
        url === '/api/macros/deploy-macro' &&
        (init?.method ?? 'GET') === 'GET'
      ) {
        return jsonResponse(200, macro);
      }
      if (url === '/api/macros/deploy-macro' && init?.method === 'DELETE') {
        return deleteResponse;
      }
      return jsonResponse(404, { error: 'unexpected call' });
    });
    vi.stubGlobal('fetch', mockFetch);
    return mockFetch;
  }

  async function confirmDelete() {
    renderDetail();
    await screen.findByText('Deploy the stack');
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' })
    );
  }

  it('renders the body and metadata', async () => {
    stubFetch(jsonResponse(200, { success: true }));

    renderDetail();

    expect(await screen.findByText('Deploy the stack')).toBeInTheDocument();
    expect(screen.getByText('coordinator')).toBeInTheDocument();
    expect(
      screen.getByText(/#! \/deploy-macro Deploy the stack/)
    ).toBeInTheDocument();
  });

  it('opens the delete dialog and calls DELETE on confirm', async () => {
    const mockFetch = stubFetch(jsonResponse(200, { success: true }));

    await confirmDelete();

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/macros/deploy-macro',
        expect.objectContaining({ method: 'DELETE' })
      );
    });
  });

  it('shows an error toast and stays on the page when delete fails', async () => {
    stubFetch(jsonResponse(409, { error: 'Macro is in use' }));

    await confirmDelete();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Macro is in use');
    expect(screen.getByText('Deploy the stack')).toBeInTheDocument();
  });

  it('navigates to the macros list when delete succeeds', async () => {
    stubFetch(jsonResponse(200, { success: true }));

    await confirmDelete();

    await waitFor(() => {
      expect(screen.getByText('Macros list')).toBeInTheDocument();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
