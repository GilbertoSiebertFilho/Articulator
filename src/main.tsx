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

// O store fica acessivel no console do navegador como `__articulador`. Serve
// para inspecionar o caso, roteirizar tarefas repetitivas e automatizar testes
// de ponta a ponta. Exposto tambem em producao de proposito: o app e inteiramente
// local, nao ha servidor nem credencial atras dele, e os testes so valem se
// exercitarem o mesmo build que e publicado.
;(window as unknown as Record<string, unknown>).__articulador = useStore

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
