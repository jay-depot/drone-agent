import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import MacrosPage from './macros';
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

function renderMacros() {
  return render(
    <ToastProvider>
      <AuthProvider>
        <MemoryRouter>
          <MacrosPage />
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

describe('MacrosPage', () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(listBody: unknown, deleteResponse: Response) {
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/macros' && (init?.method ?? 'GET') === 'GET') {
        return jsonResponse(200, listBody);
      }
      if (url === '/api/macros/deploy-macro' && init?.method === 'DELETE') {
        return deleteResponse;
      }
      return jsonResponse(404, { error: 'unexpected call' });
    });
    vi.stubGlobal('fetch', mockFetch);
    return mockFetch;
  }

  async function openDeleteDialog() {
    renderMacros();
    await screen.findByText('Deploy the stack');
    await userEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    const dialog = await screen.findByRole('dialog');
    return {
      dialogConfirm: within(dialog).getByRole('button', { name: 'Delete' }),
    };
  }

  it('renders a row for each macro', async () => {
    stubFetch([macro], jsonResponse(200, {}));

    renderMacros();

    expect(await screen.findByText('Deploy the stack')).toBeInTheDocument();
    expect(screen.getByText('deploy-macro')).toBeInTheDocument();
    expect(screen.getByText('coordinator')).toBeInTheDocument();
  });

  it('renders the empty state when the list is empty', async () => {
    stubFetch([], jsonResponse(200, {}));

    renderMacros();

    expect(await screen.findByText('No macros defined')).toBeInTheDocument();
  });

  it('shows an error toast and keeps the row when delete fails', async () => {
    stubFetch([macro], jsonResponse(409, { error: 'Macro is in use' }));
    const { dialogConfirm } = await openDeleteDialog();

    await userEvent.click(dialogConfirm);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Macro is in use');
    await waitFor(() => {
      expect(screen.getByText('Deploy the stack')).toBeInTheDocument();
    });
  });

  it('calls DELETE and removes the row when delete succeeds', async () => {
    const mockFetch = stubFetch([macro], jsonResponse(200, { success: true }));
    const { dialogConfirm } = await openDeleteDialog();

    await userEvent.click(dialogConfirm);

    await waitFor(() => {
      expect(screen.queryByText('Deploy the stack')).toBeNull();
    });
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/macros/deploy-macro',
      expect.objectContaining({ method: 'DELETE' })
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
