import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ActionToast } from './components/ActionToast.tsx';
import { withNoteUndo } from './hooks/note-undo.ts';
import { ToastContext, type Toast } from './hooks/toast.ts';
import { useState, type ReactNode } from 'react';
import { KeeperServicesContext, type KeeperServices } from './services.ts';

interface KeeperServicesProviderProps {
  children: ReactNode;
  value: KeeperServices;
}

export function KeeperServicesProvider({ children, value }: KeeperServicesProviderProps) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        retry: false,
      },
      mutations: {
        // Otherwise a change made offline waits silently instead of reporting a failure.
        networkMode: 'always',
        retry: false,
      },
    },
  }));

  const [notice, setNotice] = useState<{ id: number; toast: Toast } | null>(null);
  const notify = (toast: Toast) => { setNotice(previous => ({ id: (previous?.id ?? 0) + 1, toast })); };
  const client = withNoteUndo(value.client, queryClient, notify);
  return (
    <QueryClientProvider client={queryClient}>
      <KeeperServicesContext.Provider value={{ ...value, client }}>
        <ToastContext.Provider value={notify}>
          {children}
          {notice !== null && <ActionToast key={notice.id} toast={notice.toast}
            dismiss={() => { setNotice(current => current === notice ? null : current); }} />}
        </ToastContext.Provider>
      </KeeperServicesContext.Provider>
    </QueryClientProvider>
  );
}
