import { createContext, type ReactNode } from 'react';

export interface Toast {
  message: ReactNode;
  undo?: () => Promise<unknown>;
  error?: boolean;
}

export const ToastContext = createContext<(toast: Toast) => void>(() => undefined);
