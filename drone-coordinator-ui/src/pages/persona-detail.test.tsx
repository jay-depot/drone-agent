import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PersonaDetailPage from './persona-detail';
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
        <MemoryRouter initialEntries={['/personas/tester']}>
          <Routes>
            <Route path="/personas/:id" element={<PersonaDetailPage />} />
            <Route path="/personas" element={<div>Personas list</div>} />
            <Route path="/personas/:id/edit" element={<div>Edit page</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ToastProvider>
  );
}

const persona = {
  id: 'tester',
  name: 'Tester',
  description: 'Runs the tests',
  systemPrompt: 'You test things',
  scope: 'user',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

describe('PersonaDetailPage delete error handling', () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(deleteResponse: Response) {
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/personas/tester' && (init?.method ?? 'GET') === 'GET') {
        return jsonResponse(200, persona);
      }
      if (url === '/api/personas/tester/skills') {
        return jsonResponse(200, []);
      }
      if (url === '/api/personas/tester' && init?.method === 'DELETE') {
        return deleteResponse;
      }
      return jsonResponse(404, { error: 'unexpected call' });
    });
    vi.stubGlobal('fetch', mockFetch);
    return mockFetch;
  }

  async function confirmDelete() {
    renderDetail();
    await screen.findByText('Tester');
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' })
    );
  }

  it('shows an error toast and stays on the page when delete fails', async () => {
    stubFetch(jsonResponse(409, { error: 'Persona is in use' }));

    await confirmDelete();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Persona is in use');
    expect(screen.getByText('Tester')).toBeInTheDocument();
  });

  it('shows a generic fallback toast when the error body has no message', async () => {
    stubFetch(jsonResponse(500, {}));

    await confirmDelete();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('HTTP 500: Unknown error');
  });

  it('navigates to the personas list when delete succeeds', async () => {
    stubFetch(jsonResponse(200, {}));

    await confirmDelete();

    await waitFor(() => {
      expect(screen.getByText('Personas list')).toBeInTheDocument();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('PersonaDetailPage frontmatter display', () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubPersona(systemPrompt: string) {
    const mockFetch = vi.fn(async (url: string) => {
      if (url === '/api/personas/tester') {
        return jsonResponse(200, { ...persona, systemPrompt });
      }
      if (url === '/api/personas/tester/skills') {
        return jsonResponse(200, []);
      }
      return jsonResponse(404, { error: 'unexpected call' });
    });
    vi.stubGlobal('fetch', mockFetch);
  }

  it('flags a broken persona with a warning banner', async () => {
    stubPersona('---\nname: tester\ntools:\n  - file__*\nBody, no close');

    renderDetail();

    const banner = await screen.findByTestId('frontmatter-warning');
    expect(banner).toHaveTextContent(/NOT enforced/);
  });

  it('shows the resolved tool-call limit and allowlist count', async () => {
    stubPersona(
      '---\nname: tester\ntools:\n  - file__*\n  - git__*\ntoolCallLimit: 25\n---\nBody'
    );

    renderDetail();

    const summary = await screen.findByTestId('resolved-summary');
    expect(summary).toHaveTextContent('tool-call limit 25');
    expect(summary).toHaveTextContent('2 tools allowlisted');
    expect(screen.queryByTestId('frontmatter-warning')).toBeNull();
  });
});
