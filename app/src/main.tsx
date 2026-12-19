import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import './styles.css';
import { AppStateProvider } from '@/lib/app-state';
import { setUnauthorizedHandler } from '@/lib/api';
import { initShare } from '@/lib/share';
import { qk } from '@/lib/queries';
import { registerBuiltins } from '@/workspaces/builtin';
import { registerDeviceTabs } from '@/workspaces/inventory/deviceTabs';
import { router } from './router';

initShare();
registerBuiltins();
registerDeviceTabs();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (n, e) => n < 2 && !(e as { status?: number }).status,
      refetchOnWindowFocus: true,
    },
  },
});
setUnauthorizedHandler(() => void queryClient.invalidateQueries({ queryKey: qk.me }));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AppStateProvider>
        <RouterProvider router={router} />
      </AppStateProvider>
    </QueryClientProvider>
  </StrictMode>,
);
