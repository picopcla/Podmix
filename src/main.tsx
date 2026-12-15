import { Component, StrictMode } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Capacitor } from '@capacitor/core'
import './index.css'
import App from './App.tsx'
import { initializeDurableStorage } from './durableStorage'
import { getApiUrl } from './api'
import { podmixPlayer } from './nativePlayer'

class StartupErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Podmix startup render failed', error, info.componentStack)
  }

  render() {
    if (this.state.error) {
      return <pre style={{ color: '#fff', padding: 20, whiteSpace: 'pre-wrap' }}>{this.state.error.stack || this.state.error.message}</pre>
    }
    return this.props.children
  }
}

function renderApp() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <StartupErrorBoundary><App /></StartupErrorBoundary>
    </StrictMode>,
  )
}

async function start() {
  if ('serviceWorker' in navigator && Capacitor.isNativePlatform()) {
    // The APK already contains versioned web assets. Finish removing any PWA
    // worker and caches from an older APK before React starts rendering.
    try {
      const registrations = await navigator.serviceWorker.getRegistrations()
      await Promise.all(registrations.map((registration) => registration.unregister()))
      if ('caches' in window) {
        const keys = await caches.keys()
        await Promise.all(keys.map((key) => caches.delete(key)))
      }
    } catch {
      // Cache cleanup must never prevent the packaged application from opening.
    }
  } else if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      void navigator.serviceWorker.register('/sw.js')
    })
  }
  await initializeDurableStorage()
  // Adresse et jeton du serveur pour le natif (lecture du flux protégé,
  // téléchargements), avant le premier rendu, pour qu'aucune lecture ni
  // synchronisation ne parte sans elle. Sans effet sur le web, et un pont
  // absent ou en échec ne doit pas empêcher l'app de s'ouvrir.
  try {
    await podmixPlayer.configureApiAuth(getApiUrl()).catch(() => undefined)
  } catch {
    // Même une adresse illisible ne doit pas empêcher l'app de s'ouvrir.
  }
  renderApp()
}

void start()
