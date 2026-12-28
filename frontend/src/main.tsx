import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { apiClient } from './api/client';
import { Shell } from './components/Shell';
import { LandingPage } from './pages/LandingPage';
import { DashboardPage } from './pages/DashboardPage';
import { PlaygroundPage } from './pages/PlaygroundPage';
import { LiveRunPage } from './pages/LiveRunPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { HistoryPage } from './pages/HistoryPage';
import { ReportsPage } from './pages/ReportsPage';
import { TopologyPage } from './pages/TopologyPage';
import { DocsPage } from './pages/DocsPage';
import { SystemStatusPage } from './pages/SystemStatusPage';
import { TeamWorkspacePage } from './pages/TeamWorkspacePage';
import { EnvironmentsPage } from './pages/EnvironmentsPage';
import './style.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export function AppRoutes() {
  const statusQ = useQuery({
    queryKey: ['status'],
    queryFn: apiClient.getStatus,
    refetchInterval: (q) => (q.state.data?.ready ? 5000 : 3000),
  });

  const metricsQ = useQuery({
    queryKey: ['metrics'],
    queryFn: apiClient.getMetrics,
    refetchInterval: 8000,
  });

  return (
    <Shell
      status={statusQ.data}
      isError={statusQ.isError}
      isLoading={statusQ.isLoading}
    >
      <Routes>
        <Route
          path="/"
          element={
            <LandingPage
              status={statusQ.data}
              isError={statusQ.isError}
              isLoading={statusQ.isLoading}
            />
          }
        />
        <Route
          path="/dashboard"
          element={
            <DashboardPage
              status={statusQ.data}
              metrics={metricsQ.data}
              isError={statusQ.isError}
              isLoading={statusQ.isLoading}
              onRetry={() => {
                statusQ.refetch();
                metricsQ.refetch();
              }}
            />
          }
        />
        <Route path="/team" element={<TeamWorkspacePage />} />
        <Route path="/environments" element={<EnvironmentsPage />} />
        <Route path="/playground" element={<PlaygroundPage status={statusQ.data} />} />
        <Route path="/runs/:runId" element={<LiveRunPage />} />
        <Route path="/analytics" element={<AnalyticsPage metrics={metricsQ.data} />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/reports/:runId" element={<ReportsPage />} />
        <Route path="/topology" element={<TopologyPage status={statusQ.data} />} />
        <Route path="/docs" element={<DocsPage />} />
        <Route
          path="/system"
          element={<SystemStatusPage status={statusQ.data} isError={statusQ.isError} />}
        />
        <Route
          path="/status"
          element={<SystemStatusPage status={statusQ.data} isError={statusQ.isError} />}
        />
        <Route
          path="*"
          element={
            <LandingPage
              status={statusQ.data}
              isError={statusQ.isError}
              isLoading={statusQ.isLoading}
            />
          }
        />
      </Routes>
    </Shell>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AppRoutes />
          <Toaster position="bottom-right" richColors />
        </BrowserRouter>
      </QueryClientProvider>
    </React.StrictMode>
  );
}
