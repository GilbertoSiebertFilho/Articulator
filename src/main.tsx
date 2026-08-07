import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { useStore } from './state/store'
import './styles.css'

// Esc cancela a marcacao de pontos em qualquer lugar da interface.
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && useStore.getState().pickTarget) {
    useStore.getState().setPickTarget(null)
  }
})

// Em desenvolvimento, o store fica acessivel no console do navegador — util
// para inspecionar o caso e para automacao de testes de ponta a ponta.
if (import.meta.env.DEV) {
  ;(window as unknown as Record<string, unknown>).__articulador = useStore
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
