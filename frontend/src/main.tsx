import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { registerChimeWorker } from '@/lib/serviceWorker'

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void registerChimeWorker().catch(() => console.error("Could not install the offline app shell"))
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
