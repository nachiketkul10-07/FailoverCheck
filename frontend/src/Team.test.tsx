import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { TeamWorkspacePage } from './pages/TeamWorkspacePage';
import { EnvironmentsPage } from './pages/EnvironmentsPage';

describe('Team Control Plane UI', () => {
  it('renders GitHub OAuth sign-in prompt when unauthenticated', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ message: 'Authentication required' }),
      })
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TeamWorkspacePage />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(await screen.findByText(/Sign in with GitHub/i)).toBeTruthy();
  });

  it('prompts for workspace selection on EnvironmentsPage when no team is selected', () => {
    localStorage.removeItem('fc_team_id');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <EnvironmentsPage />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByText(/Select or create a team workspace first/i)).toBeTruthy();
  });
});
