import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import MacroEditorPage from './macro-editor';
import { AuthProvider } from '@/hooks/use-auth';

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

function renderCreate() {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={['/macros/new']}>
        <Routes>
          <Route path="/macros/new" element={<MacroEditorPage />} />
          <Route path="/macros/:id" element={<h1>Macro Detail</h1>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );
}

describe('MacroEditorPage', () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a macro and navigates to its detail page on success', async () => {
    const mockFetch = vi.fn(async () =>
      jsonResponse(201, {
        id: 'deploy',
        description: 'Deploy the stack',
        body: '#! /deploy Deploy the stack\n/deploy',
        scope: 'coordinator',
        createdAt: 1,
        updatedAt: 1,
      })
    );
    vi.stubGlobal('fetch', mockFetch);

    renderCreate();

    const user = userEvent.setup();
    await user.type(
      screen.getByLabelText(/Body/),
      '#! /deploy Deploy the stack\n/deploy'
    );
    await user.click(screen.getByRole('button', { name: 'Create Macro' }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Macro Detail' })
      ).toBeInTheDocument();
    });
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/macros',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('auto-fills the id from the body shebang line on blur', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(404, {}))
    );

    renderCreate();

    const user = userEvent.setup();
    await user.type(
      screen.getByLabelText(/Body/),
      '#! /deploy Deploy the stack\n/deploy'
    );
    await user.click(screen.getByLabelText(/ID/));

    await waitFor(() => {
      expect(screen.getByLabelText(/ID/)).toHaveValue('deploy');
    });
  });

  it('shows an inline error banner when the server rejects the macro', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(400, { error: 'Reserved command: /exit' }))
    );

    renderCreate();

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/ID/), 'exit');
    await user.type(screen.getByLabelText(/Body/), '#! /exit Exit\n/exit');
    await user.click(screen.getByRole('button', { name: 'Create Macro' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Reserved command: /exit');
  });
});
