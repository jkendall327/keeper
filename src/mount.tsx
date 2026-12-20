import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './fonts.css'
import './index.css'
import { createHttpClient } from './db/db-client.ts'
import { KeeperServicesProvider } from './KeeperServicesProvider.tsx'

export function mount(page: ReactNode) {
  const rootElement = document.getElementById('root')
  if (rootElement === null) {
    throw new Error('Root element not found')
  }

  const apiFetch: typeof fetch = (...args) => globalThis.fetch(...args)
  const client = createHttpClient(apiFetch)

  createRoot(rootElement).render(
    <StrictMode>
      <KeeperServicesProvider value={{ client, apiFetch }}>
        {page}
      </KeeperServicesProvider>
    </StrictMode>,
  )

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
      console.warn('Keeper service worker', error)
    })
  }
}
