import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRoutes } from './main';

describe('FailoverCheck UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows truthful offline/waking state when backend is unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Connection refused'));
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/']}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(
      await screen.findByText(/Verify real Patroni failover, routing, and client recovery/i)
    ).toBeTruthy();
    expect(await screen.findByText(/API OFFLINE/i)).toBeTruthy();
  });
});
